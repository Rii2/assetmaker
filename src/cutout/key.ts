// 色で抜く（Phase 5・契約 §5.1）。DOM なし・Node でも動く。
// 規則は Phase 2 の「背景を除く」（src/layers/ops/remove-bg.ts）と同じ。remove-bg.ts は keyField をここから呼ぶ。
import { rgbToOklab } from '../core/color.ts';
import type { RGB, RGBAImage } from '../core/types.ts';
import { ALPHA_EMPTY } from '../restore/alpha.ts';
import type { KeyOptions, Mask } from './types.ts';

/** 色の指定は先頭 4 色まで（契約 §5.1）。 */
const MAX_PICK = 4;

const hex2 = (r: number, g: number, b: number): string =>
  '#' + [r, g, b].map((v) => Math.round(v).toString(16).padStart(2, '0')).join('');

/** 外周 1 画素の添字（重複あり・remove-bg.ts と同じ順）。 */
function ringIndices(w: number, h: number): number[] {
  const ring: number[] = [];
  for (let x = 0; x < w; x++) { ring.push(x); if (h > 1) ring.push((h - 1) * w + x); }
  for (let y = 1; y < h - 1; y++) { ring.push(y * w); if (w > 1) ring.push(y * w + w - 1); }
  return ring;
}

interface BorderInfo { color: [number, number, number] | null; transparentMajority: boolean }

function scanBorder(img: RGBAImage, ring: number[]): BorderInfo {
  const sd = img.data;
  let transparentRing = 0;
  const hist = new Map<number, { c: number; r: number; g: number; b: number }>();
  for (const i of ring) {
    const o = i * 4;
    if (sd[o + 3] < ALPHA_EMPTY) { transparentRing++; continue; }
    const k = ((sd[o] >> 3) << 10) | ((sd[o + 1] >> 3) << 5) | (sd[o + 2] >> 3);
    const e = hist.get(k);
    if (e) { e.c++; e.r += sd[o]; e.g += sd[o + 1]; e.b += sd[o + 2]; } else hist.set(k, { c: 1, r: sd[o], g: sd[o + 1], b: sd[o + 2] });
  }
  if (ring.length === 0 || transparentRing * 2 >= ring.length || hist.size === 0) return { color: null, transparentMajority: true };
  let top: { c: number; r: number; g: number; b: number } | null = null;
  for (const e of hist.values()) if (!top || e.c > top.c) top = e;
  return { color: [Math.round(top!.r / top!.c), Math.round(top!.g / top!.c), Math.round(top!.b / top!.c)], transparentMajority: false };
}

/** 四辺（外周 1 画素）で一番多い色。外周の半分以上が透明・画像が空なら null。 */
export function borderColor(img: RGBAImage): RGB | null {
  const { width: w, height: h } = img;
  if (w <= 0 || h <= 0) return null;
  const c = scanBorder(img, ringIndices(w, h)).color;
  return c ? { r: c[0], g: c[1], b: c[2] } : null;
}

export interface KeyField {
  /** 1 = 残す・0 = 消す（なだらか）。元から透明な画素は 0。 */
  f: Float32Array;
  /** 'border' のときの背景色。 */
  bg: [number, number, number] | null;
  /** 何も除けない理由（'border' で外周が透明）。 */
  skipped?: string;
}

/** keyMask の本体。remove-bg.ts も使う（同じ規則で同じ f になる）。 */
export function keyField(img: RGBAImage, o: KeyOptions): KeyField {
  const { width: w, height: h, data: sd } = img;
  const n = w * h;
  const f = new Float32Array(n).fill(1);
  const ring = ringIndices(w, h);
  let bg: [number, number, number] | null = null;
  let targets: [number, number, number][];
  if (o.colors === 'border') {
    const b = scanBorder(img, ring);
    if (!b.color) {
      for (let i = 0; i < n; i++) if (sd[i * 4 + 3] < ALPHA_EMPTY) f[i] = 0;
      return { f, bg: null, skipped: '背景は既に透明です' };
    }
    bg = b.color;
    targets = [bg];
  } else {
    targets = o.colors.slice(0, MAX_PICK).map((c) => [c.r, c.g, c.b] as [number, number, number]);
    if (targets.length === 0) {
      for (let i = 0; i < n; i++) if (sd[i * 4 + 3] < ALPHA_EMPTY) f[i] = 0;
      return { f, bg: null, skipped: '除く色が選ばれていません' };
    }
  }
  const T = Math.max(1e-6, (Math.max(0, Math.min(100, o.tolerance)) / 100) * 0.35);
  const lab = new Float32Array(3);
  const tLab = new Float32Array(3 * targets.length);
  targets.forEach((c, k) => rgbToOklab(c[0], c[1], c[2], tLab, k * 3));
  const near = new Uint8Array(n);
  let pk = -1, pd = 0;
  for (let i = 0; i < n; i++) {
    const p = i * 4;
    if (sd[p + 3] < ALPHA_EMPTY) { near[i] = 1; f[i] = 0; continue; }
    const k = (sd[p] << 16) | (sd[p + 1] << 8) | sd[p + 2];
    if (k !== pk) {
      rgbToOklab(sd[p], sd[p + 1], sd[p + 2], lab, 0);
      pd = Infinity;
      for (let t = 0; t < targets.length; t++) {
        const d = Math.hypot(lab[0] - tLab[t * 3], lab[1] - tLab[t * 3 + 1], lab[2] - tLab[t * 3 + 2]);
        if (d < pd) pd = d;
      }
      pk = k;
    }
    if (pd < 1.5 * T) { near[i] = 1; f[i] = pd < T ? 0 : (pd - T) / (0.5 * T); }
  }
  if (o.contiguous) {
    const vis = new Uint8Array(n);
    const stack = new Int32Array(n);
    let sp = 0;
    for (const i of ring) if (near[i] && !vis[i]) { vis[i] = 1; stack[sp++] = i; }
    while (sp > 0) {
      const i = stack[--sp];
      const x = i % w;
      if (x > 0 && near[i - 1] && !vis[i - 1]) { vis[i - 1] = 1; stack[sp++] = i - 1; }
      if (x < w - 1 && near[i + 1] && !vis[i + 1]) { vis[i + 1] = 1; stack[sp++] = i + 1; }
      if (i >= w && near[i - w] && !vis[i - w]) { vis[i - w] = 1; stack[sp++] = i - w; }
      if (i < n - w && near[i + w] && !vis[i + w]) { vis[i + w] = 1; stack[sp++] = i + w; }
    }
    for (let i = 0; i < n; i++) if (!vis[i]) f[i] = 1;
  }
  return { f, bg };
}

/**
 * 色で抜いたマスク。255 = 残す・0 = 消す。元から透明な所は 0 のまま（透明を増やすだけ）。
 * colors 'border' は remove-bg.ts と同じ規則（四辺で一番多い色・OKLab のしきい値・つながった所だけ）。
 */
export function keyMask(img: RGBAImage, o: KeyOptions): { mask: Mask; note: string; removed: number } {
  const { width: w, height: h, data: sd } = img;
  const n = w * h;
  const mask: Mask = { data: new Uint8Array(n), width: w, height: h };
  if (n === 0) return { mask, note: '画素がありません', removed: 0 };
  const { f, bg, skipped } = keyField(img, o);
  let content = 0, gone = 0;
  for (let i = 0; i < n; i++) {
    const v = Math.round(f[i] * 255);
    mask.data[i] = v;
    if (sd[i * 4 + 3] >= ALPHA_EMPTY) { content++; if (v < 128) gone++; }
  }
  if (skipped) return { mask, note: skipped, removed: 0 };
  if (content === 0) return { mask, note: '画素がありません', removed: 0 };
  const removed = gone / content;
  if (gone === 0) return { mask, note: '除く色が見つかりませんでした', removed: 0 };
  const pct = Math.round(removed * 100);
  if (bg) return { mask, note: `背景 ${hex2(bg[0], bg[1], bg[2])} を除きました（${pct}%）`, removed };
  const cols = (o.colors as RGB[]).slice(0, MAX_PICK);
  const label = cols.length === 1 ? hex2(cols[0].r, cols[0].g, cols[0].b) : `${cols.length} 色`;
  const extra = (o.colors as RGB[]).length > MAX_PICK ? '（5 色目以降は使いません）' : '';
  return { mask, note: `選んだ色 ${label} を除きました（${pct}%）${extra}`, removed };
}
