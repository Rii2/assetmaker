// 色のパネル（panel.ts）と main.ts が使う、DOM に依存しない部分。試験は tests/color-ui.test.ts。
import type { ColorProtect, QuantizerId, RGB, RGBAImage } from '../core/types.ts';
import { normalizeHex } from './palette-io.ts';
import { BATCH_MAX_PIXELS, MAX_COLORS, PROTECT_KEYS, QUANTIZER_IDS, type ReduceResult } from './types.ts';

/** 色数の seg に並べる値（0 = 自動）。 */
export const COUNT_SEG: readonly number[] = [0, 4, 8, 16, 32, 64, 128, 256];
/** 色の編集の円を上位だけに絞る境目（色数の下の 1 行を出す条件）。 */
export const CIRCLE_NOTE_FROM = 128;
/** 「4 つを比べる」で縮める長辺。 */
export const COMPARE_SIDE = 512;
/** 「自動」の色数のとき、比べる色数の下限・既定。 */
export const COMPARE_DEFAULT_COLORS = 16;

/** 設定に持つ色まわりの値（VectorizeOptions の一部 + 当てているパレットの名前）。 */
export interface ColorSettings {
  /** 0 = 自動。2..256。 */
  colors: number;
  quantizer: QuantizerId;
  protect: ColorProtect;
  fixedPalette?: RGB[];
  paletteName?: string;
}

/** 色数: 0（自動）か 2..256 の整数。だめな値は 0。 */
export function sanitizeColors(v: unknown): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) return 0;
  const n = Math.round(v);
  if (n <= 1) return 0;
  return Math.min(MAX_COLORS, n);
}

/** 「ほかの数」の欄の入力。空・数でない値は null（無視）。1 以下は 2、256 超は 256 にそろえる。 */
export function parseColorsInput(s: string): number | null {
  const t = s.trim().replace(/[０-９]/g, (c) => String(c.charCodeAt(0) - 0xff10));
  if (!/^\d{1,5}$/.test(t)) return null;
  return Math.max(2, Math.min(MAX_COLORS, Number(t)));
}

/** seg で選ばれている値。seg に無い数（24 など）は null。 */
export function segValueFor(colors: number): number | null {
  return COUNT_SEG.includes(colors) ? colors : null;
}

export function sanitizeQuantizer(v: unknown): QuantizerId {
  return typeof v === 'string' && (QUANTIZER_IDS as readonly string[]).includes(v) ? (v as QuantizerId) : 'kmeans';
}

/** 知っている鍵の true だけを残す。1 つも無ければ空のオブジェクト。 */
export function sanitizeProtect(v: unknown): ColorProtect {
  const out: ColorProtect = {};
  if (v && typeof v === 'object') for (const k of PROTECT_KEYS) if ((v as Record<string, unknown>)[k] === true) out[k] = true;
  return out;
}

export function protectCount(p?: ColorProtect): number {
  return p ? PROTECT_KEYS.reduce((n, k) => n + (p[k] === true ? 1 : 0), 0) : 0;
}

/** 方式の見出しの右・保護の見出しの右に出す言葉。 */
export function protectSummary(p?: ColorProtect): string {
  const n = protectCount(p);
  return n ? `${n} つ` : 'なし';
}

/** 2..256 色の { r, g, b }（0..255 の整数）。だめなら undefined。 */
export function sanitizeFixedPalette(v: unknown): RGB[] | undefined {
  if (!Array.isArray(v) || v.length < 2 || v.length > MAX_COLORS) return undefined;
  const out: RGB[] = [];
  for (const c of v) {
    if (!c || typeof c !== 'object') return undefined;
    const { r, g, b } = c as Record<string, unknown>;
    for (const x of [r, g, b]) if (typeof x !== 'number' || !Number.isInteger(x) || x < 0 || x > 255) return undefined;
    out.push({ r: r as number, g: g as number, b: b as number });
  }
  return out;
}

/**
 * 保存された設定（古い物は quantizer などが無い）から、色まわりの値を安全に取り出す。
 * 既定（kmeans・保護なし・パレットなし）のときは、opts にその鍵を作らない（ベクター化の入力が今までと変わらない）。
 */
export function normalizeColorSettings(opts: { colors?: unknown; quantizer?: unknown; protect?: unknown; fixedPalette?: unknown }, paletteName?: unknown): ColorSettings {
  const fixedPalette = sanitizeFixedPalette(opts.fixedPalette);
  const name = typeof paletteName === 'string' ? paletteName.trim().slice(0, 60) : '';
  return {
    colors: sanitizeColors(opts.colors),
    quantizer: sanitizeQuantizer(opts.quantizer),
    protect: sanitizeProtect(opts.protect),
    ...(fixedPalette ? { fixedPalette, paletteName: name || 'パレット' } : {}),
  };
}

/** VectorizeOptions へ書き戻すときの値。既定の値は undefined にして鍵を残さない。 */
export function colorOptsOf(c: ColorSettings): { colors: number; quantizer: QuantizerId | undefined; protect: ColorProtect | undefined; fixedPalette: RGB[] | undefined } {
  return {
    colors: c.colors,
    quantizer: c.quantizer === 'kmeans' ? undefined : c.quantizer,
    protect: protectCount(c.protect) ? { ...c.protect } : undefined,
    fixedPalette: c.fixedPalette && c.fixedPalette.length >= 2 ? c.fixedPalette.map((x) => ({ ...x })) : undefined,
  };
}

/** 色の編集の指紋に足す部分（方式・保護・当てているパレット）。既定のときは固定の文字列。 */
export function colorFingerprint(o: { quantizer?: QuantizerId; protect?: ColorProtect; fixedPalette?: RGB[] }): string {
  const q = o.quantizer && o.quantizer !== 'kmeans' ? o.quantizer : '';
  const p = PROTECT_KEYS.filter((k) => o.protect?.[k] === true).join(',');
  const f = o.fixedPalette?.length ? o.fixedPalette.map((c) => hexOf(c)).join('') : '';
  return `${q}|${p}|${f}`;
}

export const hexOf = (c: RGB): string => '#' + [c.r, c.g, c.b].map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('');
export function rgbOfHex(hex: string): RGB | null {
  const h = normalizeHex(hex);
  return h ? { r: parseInt(h.slice(1, 3), 16), g: parseInt(h.slice(3, 5), 16), b: parseInt(h.slice(5, 7), 16) } : null;
}

/**
 * 今の結果のパレット（share の多い順）から「今の色」の #rrggbb を取り出す。同じ色は 1 つ。
 * 色の編集（まだ再ベクター化されていない分も）を反映する: merges は元 → 先へ寄せ（連鎖は先まで追う）、
 * removes は（寄せた先で）消し、recolors は変えた色にする。
 */
export function currentColors(palette: { r: number; g: number; b: number }[], recolors?: [RGB, RGB][], merges?: [RGB, RGB][], removes?: RGB[]): string[] {
  const recolor = new Map<string, string>();
  for (const [a, b] of recolors ?? []) recolor.set(hexOf(a), hexOf(b));
  const into = new Map<string, string>();
  for (const [a, b] of merges ?? []) into.set(hexOf(a), hexOf(b));
  const gone = new Set((removes ?? []).map(hexOf));
  const dest = (h: string): string => {
    for (let i = 0; i < 64; i++) {
      const n = into.get(h);
      if (n === undefined || n === h) break;
      h = n;
    }
    return h;
  };
  const seen = new Set<string>();
  const out: string[] = [];
  for (const c of palette) {
    const top = dest(hexOf(c));
    if (gone.has(top)) continue;
    const h = recolor.get(top) ?? top;
    if (seen.has(h)) continue;
    seen.add(h);
    out.push(h);
  }
  return out.slice(0, MAX_COLORS);
}

/** 重複を除く（順は保つ。#rrggbb にそろえてから比べる）。 */
export function uniqueHexes(colors: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const c of colors) {
    const h = normalizeHex(c) ?? c;
    if (seen.has(h)) continue;
    seen.add(h);
    out.push(h);
  }
  return out;
}

/** 「ほかの数」の欄に出す文字: seg にある数（自動を含む）は空、無い数はその数。 */
export const otherInputText = (colors: number): string => (segValueFor(colors) === null && colors ? String(colors) : '');

/** 保存したパレットは 50 件まで（library と同じ数）。 */
export const PALETTE_LIMIT = 50;
export const paletteLimitReached = (n: number): boolean => n >= PALETTE_LIMIT;
export const PALETTE_LIMIT_MESSAGE = `保存は ${PALETTE_LIMIT} 件までです。使わない物を消してください`;

export const appliedLabel = (name: string, n: number): string => `パレット『${name}』を適用中（${n} 色）`;

/** 保存名の既定: 画像の名前（拡張子なし）。 */
export function defaultPaletteName(imageName: string | undefined): string {
  const base = (imageName ?? '').replace(/\.[^.\\/]{1,5}$/, '').trim().slice(0, 60);
  return base || 'パレット';
}

/** ファイル名に使えない文字を _ にする。 */
export const fileSafe = (s: string, fallback = 'palette'): string => s.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').trim().replace(/[. ]+$/, '').slice(0, 80) || fallback;

/** 一括の出力名: `<元の名前>.png`（拡張子を .png に替える）。 */
export function batchOutName(fileName: string): string {
  const base = fileName.replace(/^.*[\\/]/, '').replace(/\.[^.]{1,6}$/, '');
  return `${fileSafe(base, 'image')}.png`;
}
export const batchZipName = (paletteName: string): string => `${fileSafe(paletteName, 'palette')}-reduced.zip`;

/** 一括で当てる前に省く画像の理由（大きすぎる）。使えるなら null。 */
export function batchSkipReason(width: number, height: number): string | null {
  if (!(width > 0) || !(height > 0)) return '大きさが読み取れません';
  if (width * height > BATCH_MAX_PIXELS) return `大きすぎます（${(Math.round((width * height) / 1e5) / 10).toLocaleString('en-US')} M 画素。上限は ${BATCH_MAX_PIXELS / 1e6} M 画素）`;
  return null;
}

/** 一括の 1 枚のデコードを待つ上限（ms）。 */
export const BATCH_DECODE_TIMEOUT_MS = 30000;
export const BATCH_DECODE_TIMEOUT_REASON = '読み込みに時間が掛かりすぎました';

/**
 * 1 枚のデコード（open）を ms で打ち切る。打ち切ったら「失敗」(fail) として返し、後から届いた物は close で捨てる。
 * 開けなかった（壊れている・未対応）ときは fail ではなく「省く」。時間は引数なので、試験は短い時間で確かめられる。
 */
export async function openLimited<B>(open: () => Promise<B>, ms: number, close: (b: B) => void): Promise<{ bitmap?: B; reason?: string; fail?: boolean }> {
  const pending = open();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const TIMED_OUT = Symbol('timeout'); // decode 側の例外と取り違えない
  try {
    const bitmap = await Promise.race([pending, new Promise<never>((_, rej) => { timer = setTimeout(() => rej(TIMED_OUT), ms); })]);
    return { bitmap };
  } catch (e) {
    if (e === TIMED_OUT) {
      pending.then((late) => close(late), () => { /* 失敗は無視 */ });
      return { reason: BATCH_DECODE_TIMEOUT_REASON, fail: true };
    }
    return { reason: '読み込めません（壊れているか、未対応の形式です）' };
  } finally { clearTimeout(timer); }
}

/** デコードの結果 → 一覧の行の状態。画が無くて fail なら「失敗」、そうでなければ「省く」。 */
export const batchStateOf = (dec: { image?: unknown; fail?: boolean }): 'ok' | 'fail' | 'skip' => (dec.image ? 'ok' : dec.fail ? 'fail' : 'skip');

/** 一括で受ける形式（拡張子か MIME）。 */
export function isBatchImage(name: string, type: string): boolean {
  return /^image\/(png|jpeg|webp)$/.test(type) || /\.(png|jpe?g|webp)$/i.test(name);
}

/** 一覧に出す大きさ。 */
export const fmtBytes = (n: number): string => (n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(1)} MB`);

/** 「4 つを比べる」の結果から、いちばん差が小さい方式（同点は並びの早い方）。 */
export function compareWinner(entries: { quantizer: QuantizerId; result: Pick<ReduceResult, 'error'> }[]): QuantizerId | null {
  let best: QuantizerId | null = null;
  let e = Infinity;
  for (const x of entries) if (x.result.error < e) { e = x.result.error; best = x.quantizer; }
  return best;
}

/** 比べる色数: 自動のときは今の結果の色数（無ければ 16）。2..256。 */
export function compareColors(colors: number, resultColors: number): number {
  const n = colors || resultColors || COMPARE_DEFAULT_COLORS;
  return Math.max(2, Math.min(MAX_COLORS, n));
}

/** 長辺を maxSide 以下に縮める（箱で平均・透明は重みつき）。小さければそのまま返す。 */
export function downscaleTo(img: RGBAImage, maxSide: number): RGBAImage {
  const { width: w, height: h, data: s } = img;
  const k = Math.max(w, h) / maxSide;
  if (k <= 1) return img;
  const nw = Math.max(1, Math.round(w / k)), nh = Math.max(1, Math.round(h / k));
  const out = new Uint8ClampedArray(nw * nh * 4);
  for (let y = 0; y < nh; y++) {
    const y0 = Math.floor((y * h) / nh), y1 = Math.max(y0 + 1, Math.floor(((y + 1) * h) / nh));
    for (let x = 0; x < nw; x++) {
      const x0 = Math.floor((x * w) / nw), x1 = Math.max(x0 + 1, Math.floor(((x + 1) * w) / nw));
      let r = 0, g = 0, b = 0, a = 0, n = 0;
      for (let yy = y0; yy < y1; yy++) {
        let i = (yy * w + x0) * 4;
        for (let xx = x0; xx < x1; xx++, i += 4) {
          const al = s[i + 3];
          r += s[i] * al; g += s[i + 1] * al; b += s[i + 2] * al; a += al; n++;
        }
      }
      const o = (y * nw + x) * 4;
      if (a > 0) { out[o] = Math.round(r / a); out[o + 1] = Math.round(g / a); out[o + 2] = Math.round(b / a); }
      out[o + 3] = Math.round(a / n);
    }
  }
  return { data: out, width: nw, height: nh };
}

// ---- 画像ファイルのヘッダだけから寸法を読む（一括で、大きすぎる絵をデコードせずに省くため）---------------------------

/** 先頭の bytes から幅・高さを読む。PNG（IHDR）・JPEG（SOF0〜15。DHT=C4・JPG=C8・DAC=CC は寸法が無いので飛ばす）・WebP（VP8・VP8L・VP8X）。読めない・途中で切れている・知らない形式は null。 */
export function readImageSize(b: Uint8Array): { width: number; height: number } | null {
  const n = b.length;
  const u16 = (o: number) => (b[o] << 8) | b[o + 1];
  const u32 = (o: number) => ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;
  const ok = (w: number, h: number) => (w > 0 && h > 0 ? { width: w, height: h } : null);
  const tag = (o: number, s: string) => { for (let i = 0; i < s.length; i++) if (b[o + i] !== s.charCodeAt(i)) return false; return true; };
  // PNG
  if (n >= 24 && b[0] === 0x89 && tag(1, 'PNG') && b[4] === 0x0d && b[5] === 0x0a && b[6] === 0x1a && b[7] === 0x0a) return tag(12, 'IHDR') ? ok(u32(16), u32(20)) : null;
  // JPEG
  if (n >= 4 && b[0] === 0xff && b[1] === 0xd8) {
    let o = 2;
    while (o + 4 <= n) {
      if (b[o] !== 0xff) return null; // マーカーの境目がずれた（壊れている）
      let m = b[o + 1];
      while (m === 0xff && o + 2 < n) { o++; m = b[o + 1]; } // 詰め物の 0xFF
      if (m === 0xd9 || m === 0xda) return null; // 寸法より先に画像データ・終わり
      if (m === 0x01 || (m >= 0xd0 && m <= 0xd8) || m === 0x00) { o += 2; continue; } // 長さの無いマーカー
      const len = u16(o + 2);
      if (len < 2) return null;
      if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) {
        if (o + 9 > n) return null;
        return ok(u16(o + 7), u16(o + 5));
      }
      o += 2 + len;
    }
    return null;
  }
  // WebP
  if (n >= 30 && tag(0, 'RIFF') && tag(8, 'WEBP')) {
    if (tag(12, 'VP8 ')) return b[23] === 0x9d && b[24] === 0x01 && b[25] === 0x2a ? ok((b[26] | (b[27] << 8)) & 0x3fff, (b[28] | (b[29] << 8)) & 0x3fff) : null;
    if (tag(12, 'VP8L')) return b[20] === 0x2f ? ok(1 + (b[21] | ((b[22] & 0x3f) << 8)), 1 + ((b[22] >> 6) | (b[23] << 2) | ((b[24] & 0x0f) << 10))) : null;
    if (tag(12, 'VP8X')) return ok(1 + (b[24] | (b[25] << 8) | (b[26] << 16)), 1 + (b[27] | (b[28] << 8) | (b[29] << 16)));
  }
  return null;
}
