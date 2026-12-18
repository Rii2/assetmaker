// 背景を除く: 縁に一番多い色を背景とみなして透明にする。
import { rgbToOklab } from '../../core/color.ts';
import { ALPHA_EMPTY, bleed } from '../../restore/alpha.ts';
import type { LayerPixels, OpContext, OpOutput, RemoveBgParams } from '../types.ts';
import { checkCancel, dilateMask, gaussBlur, hex, isEmptyImage, refillTransparent } from './util.ts';

export async function removeBg(p: RemoveBgParams, src: LayerPixels, ctx: OpContext): Promise<OpOutput> {
  const { width: w, height: h, data: sd } = src;
  const skip = (why: string): OpOutput => ({ image: src, left: src.left, top: src.top, skipped: why });
  if (isEmptyImage(src)) return skip('画素がありません');
  const n = w * h;

  // 1. 外周 1px の不透明な画素で一番多い色
  const ring: number[] = [];
  for (let x = 0; x < w; x++) { ring.push(x); if (h > 1) ring.push((h - 1) * w + x); }
  for (let y = 1; y < h - 1; y++) { ring.push(y * w); if (w > 1) ring.push(y * w + w - 1); }
  let transparentRing = 0;
  const hist = new Map<number, { c: number; r: number; g: number; b: number }>();
  for (const i of ring) {
    const o = i * 4;
    if (sd[o + 3] < ALPHA_EMPTY) { transparentRing++; continue; }
    const k = ((sd[o] >> 3) << 10) | ((sd[o + 1] >> 3) << 5) | (sd[o + 2] >> 3);
    const e = hist.get(k);
    if (e) { e.c++; e.r += sd[o]; e.g += sd[o + 1]; e.b += sd[o + 2]; } else hist.set(k, { c: 1, r: sd[o], g: sd[o + 1], b: sd[o + 2] });
  }
  if (transparentRing * 2 >= ring.length || hist.size === 0) return skip('背景は既に透明です');
  let top = null as { c: number; r: number; g: number; b: number } | null;
  for (const e of hist.values()) if (!top || e.c > top.c) top = e;
  const bg = [Math.round(top!.r / top!.c), Math.round(top!.g / top!.c), Math.round(top!.b / top!.c)];
  checkCancel(ctx);

  // 2. OKLab の距離からなだらかな alpha 係数 f（1 = 残す）
  const T = Math.max(1e-6, (Math.max(0, Math.min(100, p.tolerance)) / 100) * 0.35);
  const lab = new Float32Array(3), bgLab = new Float32Array(3);
  rgbToOklab(bg[0], bg[1], bg[2], bgLab, 0);
  const f = new Float32Array(n).fill(1);
  const near = new Uint8Array(n); // d < 1.5T（背景らしい。既に透明も含む）
  let pk = -1, pd = 0;
  for (let i = 0; i < n; i++) {
    const o = i * 4;
    if (sd[o + 3] < ALPHA_EMPTY) { near[i] = 1; f[i] = 0; continue; }
    const k = (sd[o] << 16) | (sd[o + 1] << 8) | sd[o + 2];
    if (k !== pk) { rgbToOklab(sd[o], sd[o + 1], sd[o + 2], lab, 0); pd = Math.hypot(lab[0] - bgLab[0], lab[1] - bgLab[1], lab[2] - bgLab[2]); pk = k; }
    if (pd < 1.5 * T) { near[i] = 1; f[i] = pd < T ? 0 : (pd - T) / (0.5 * T); }
  }
  // 3. contiguous: 外周から 4 近傍でつながる物だけ
  if (p.contiguous) {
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
  checkCancel(ctx);

  // 4. 縁のにじみ: 切り口の近くで、背景と内側の色を結ぶ線上にある画素は、混ざり具合を alpha にする
  const removed = new Uint8Array(n);
  let anyRemoved = false;
  for (let i = 0; i < n; i++) if (f[i] < 0.5) { removed[i] = 1; anyRemoved = true; }
  // 内側の色（切り口から 3px 以上離れた残す画素の色を、外へにじませた物）
  let fg: Uint8ClampedArray | null = null;
  let zone: Uint8Array | null = null;
  if (anyRemoved) {
    zone = dilateMask(removed, w, h, 2);
    const far = dilateMask(removed, w, h, 3);
    const t = new Uint8ClampedArray(sd.length);
    let cnt = 0;
    for (let i = 0; i < n; i++) {
      if (f[i] >= 1 && !far[i] && sd[i * 4 + 3] >= ALPHA_EMPTY) {
        t[i * 4] = sd[i * 4]; t[i * 4 + 1] = sd[i * 4 + 1]; t[i * 4 + 2] = sd[i * 4 + 2]; t[i * 4 + 3] = 255; cnt++;
      }
    }
    if (cnt > 0) fg = bleed({ data: t, width: w, height: h }).data;
  }
  const A = new Float32Array(n); // 新しい alpha（0..255）
  const col = new Uint8ClampedArray(sd);
  for (let i = 0; i < n; i++) {
    const o = i * 4;
    const sa = sd[o + 3];
    let fi = f[i];
    if (sa < ALPHA_EMPTY) { A[i] = sa; continue; }
    if (fi >= 1 && !(zone && zone[i])) { A[i] = sa; continue; }
    if (fi > 0 && fg) {
      const fr = fg[o], fgc = fg[o + 1], fb = fg[o + 2];
      const vr = fr - bg[0], vg = fgc - bg[1], vb = fb - bg[2];
      const len2 = vr * vr + vg * vg + vb * vb;
      if (zone && zone[i] && len2 > 900) {
        const cr = sd[o] - bg[0], cg = sd[o + 1] - bg[1], cb = sd[o + 2] - bg[2];
        const t = Math.max(0, Math.min(1, (cr * vr + cg * vg + cb * vb) / len2));
        const er = cr - t * vr, eg = cg - t * vg, eb = cb - t * vb;
        if (Math.hypot(er, eg, eb) < 24 && t < fi) fi = t;
      }
      if (fi < 0.25) { col[o] = fr; col[o + 1] = fgc; col[o + 2] = fb; }
      else if (fi < 1) {
        col[o] = (sd[o] - (1 - fi) * bg[0]) / fi;
        col[o + 1] = (sd[o + 1] - (1 - fi) * bg[1]) / fi;
        col[o + 2] = (sd[o + 2] - (1 - fi) * bg[2]) / fi;
      }
    } else if (fi > 0 && fi < 1) {
      col[o] = (sd[o] - (1 - fi) * bg[0]) / fi;
      col[o + 1] = (sd[o + 1] - (1 - fi) * bg[1]) / fi;
      col[o + 2] = (sd[o + 2] - (1 - fi) * bg[2]) / fi;
    }
    A[i] = sa * fi;
  }
  // 5. 切り口のぼかし（alpha は増やさない）
  const feather = Math.max(0, Math.min(3, p.feather || 0));
  let Af = A;
  if (feather > 0 && anyRemoved) {
    const gate = dilateMask(removed, w, h, Math.ceil(feather) + 1);
    const blur = gaussBlur(A, w, h, feather * 0.6);
    Af = new Float32Array(A);
    for (let i = 0; i < n; i++) if (gate[i] && blur[i] < Af[i]) Af[i] = blur[i];
  }
  const out = new Uint8ClampedArray(col);
  let content = 0, gone = 0;
  for (let i = 0; i < n; i++) {
    const a = Math.round(Af[i]);
    out[i * 4 + 3] = a;
    if (sd[i * 4 + 3] >= ALPHA_EMPTY) { content++; if (a < ALPHA_EMPTY) gone++; }
  }
  const image = refillTransparent({ data: out, width: w, height: h });
  const ratio = content ? gone / content : 0;
  const name = hex(bg[0], bg[1], bg[2]);
  if (ratio < 0.005) return { image, left: src.left, top: src.top, note: '背景らしい色がほとんどありません', warn: true };
  return { image, left: src.left, top: src.top, note: `背景 ${name} を除きました（${Math.round(ratio * 100)}%）` };
}
