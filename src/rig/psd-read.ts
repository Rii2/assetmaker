// PSD をレイヤー 1 枚ずつ読んで RigSource にする。先に構造だけを読み、1 枚を展開 → 切り詰め → 整える → 縮める、を終えてから次へ進む
// （全部を同時に展開すると、画面いっぱいの 33 枚で 3 GB を超える）。契約: docs/assetmaker/pro-contract.md §6.1。DOM は触らない。
import { getLayerImageData, getLayerMaskImageData, initializeCanvas, readPsd, type Layer, type Psd } from 'ag-psd';
import type { RGBAImage } from '../core/types.ts';
import { colorViewOf } from '../delivery/doc-color.ts';
import { blendFor, blendInto, type BlendFn } from '../export/psd-composite.ts';
import { isSeeThrough } from '../see-through/names.ts';
import { flatten as pile } from '../see-through/pixels.ts';
import { applyPlane, planeOf, removeStray, scaleLayerImage, trimImage, type AlphaPlane } from './layer-image.ts';
import { isPaperName, isRoleName, matchSlotName, slotKind } from './slot-names.ts';
import { RIG_MAX_SIDE, RigError } from './types.ts';
import type { RigSource, RigSourceLayer } from './types.ts';

// ag-psd は 8bit の画素を canvas の工場で作る。Node でも worker でも canvas は要らないので、素のバッファを渡す。
initializeCanvas(
  () => { throw new Error('canvas is not available (rig/psd-read.ts works on imageData only)'); },
  (width, height) => ({ data: new Uint8ClampedArray(width * height * 4), width, height, colorSpace: 'srgb' }) as ImageData,
);

type Pixels = { data: ArrayLike<number>; width: number; height: number };

/** 8bit の RGBA にそろえる。16bit（Uint16Array・0〜65535）と 32bit（Float32Array・0〜1）の PSD は、そのまま写すと 255 で頭打ちになるので割り戻す。 */
export function asRGBA(p: Pixels): RGBAImage {
  const { data: d, width, height } = p;
  if (d instanceof Uint8ClampedArray) return { data: d, width, height };
  const k = d instanceof Uint16Array ? 1 / 257 : d instanceof Float32Array ? 255 : 1;
  const data = new Uint8ClampedArray(d.length);
  for (let i = 0; i < d.length; i++) data[i] = d[i] * k;
  return { data, width, height };
}

/** RigSource に、合成モードが通常でないレイヤーの数を添えた物（types.ts は変えない。assign.ts の notes が読む）。 */
export interface RigSourceX extends RigSource { nonNormalBlend?: number }

/** 切り詰めて持つ画素の合計の上限（4 億）・レイヤー数の上限・1 枚が宣言できる画素の上限（2.7 億 = 16384 角）。 */
export const PSD_MAX_PIXELS = 400_000_000;
export const PSD_MAX_LAYERS = 2000;
export const PSD_MAX_LAYER_PIXELS = 270_000_000;

/** レイヤーを展開する関数。試験では数を数える物に差し替える。 */
export interface PsdDecoder {
  /** レイヤーの画素。絵が無ければ undefined。 */
  image(l: Layer): Pixels | undefined;
  /** マスクの画素（R が値）。無ければ undefined。 */
  mask(l: Layer): Pixels | undefined;
  /** 展開した画素を使い終わった（次を展開する前に必ず呼ぶ）。 */
  done?(l: Layer): void;
}
const DECODER: PsdDecoder = { image: (l) => getLayerImageData(l), mask: (l) => getLayerMaskImageData(l) };
export interface PsdReadOptions {
  /** 長辺の上限（既定 RIG_MAX_SIDE）。超える PSD は、1 枚ごとに縮めてから持つ。 */
  maxSide?: number;
  decoder?: PsdDecoder;
}
export interface PsdStep { done: number; total: number }

/** 切り詰めた 1 枚（元の大きさのまま）。 */
interface Art { image: RGBAImage; x: number; y: number }
/** 外側のグループから受け継ぐ物。 */
interface Ctx {
  path: string[]; hidden: boolean; op: number;
  masks: readonly AlphaPlane[];
  /** クリッピングの土台の α（土台の外は出ない）。 */
  clip: AlphaPlane | null;
  /** グループにクリッピングした絵（中の 1 枚ずつに重ねる）。 */
  over: readonly Layer[];
}
/** クリッピングの 1 組: 土台と、その上に乗る絵（下 → 上）。 */
interface ClipUnit { base: Layer; clips: Layer[] }

const nameOf = (l: Layer): string => l.name ?? '';
const kidsOf = (l: Layer): Layer[] | null => (Array.isArray(l.children) ? l.children : null);
const clamp01 = (v: number | undefined): number => (typeof v === 'number' ? Math.min(1, Math.max(0, v)) : 1);
const opacityOf = (l: Layer): number => clamp01(l.opacity) * clamp01(l.fillOpacity);

function leavesOf(list: readonly Layer[] | undefined, out: Layer[] = []): Layer[] {
  for (const l of list ?? []) { const kids = kidsOf(l); if (kids) leavesOf(kids, out); else out.push(l); }
  return out;
}
function clipUnits(children: readonly Layer[]): ClipUnit[] {
  const out: ClipUnit[] = [];
  for (const l of children) { if (l.clipping && out.length) out[out.length - 1].clips.push(l); else out.push({ base: l, clips: [] }); }
  return out;
}
/** 名前が、base とは別のスロットと読めるか。 */
function otherSlot(l: Layer, base: Layer): boolean {
  const m = matchSlotName(nameOf(l), 'front');
  if (!m) return false;
  const b = matchSlotName(nameOf(base), 'front');
  return !b || slotKind(b.slot) !== slotKind(m.slot);
}
/** 中に別のスロットの名前がある物（グループは中まで見る）。 */
const holdsOther = (l: Layer, base: Layer): boolean => otherSlot(l, base) || (kidsOf(l) ?? []).some((k) => holdsOther(k, base));
/** 線と塗りに分かれたグループか: 役割だけの名前の子が 2 枚以上で、子の過半。 */
function isRoleGroup(l: Layer): boolean {
  const kids = kidsOf(l) ?? [];
  const n = kids.filter((k) => isRoleName(nameOf(k))).length;
  return n >= 2 && n * 2 > kids.length;
}

/** 画面の 98% 以上を 1 色の不透明で覆うか（背景の紙）。色は真ん中か左上の画素と比べる（±2 まで同じ色）。 */
function coversAll(img: RGBAImage, x: number, y: number, W: number, H: number): boolean {
  const x0 = Math.max(0, x), y0 = Math.max(0, y), x1 = Math.min(W, x + img.width), y1 = Math.min(H, y + img.height);
  const need = W * H * 0.98, d = img.data;
  if ((x1 - x0) * (y1 - y0) < need) return false;
  for (const [cx, cy] of [[(x0 + x1) >> 1, (y0 + y1) >> 1], [x0, y0]]) {
    const c = ((cy - y) * img.width + (cx - x)) * 4;
    let n = 0;
    for (let v = y0; v < y1; v++) for (let u = x0, k = ((v - y) * img.width + (x0 - x)) * 4; u < x1; u++, k += 4) {
      if (d[k + 3] === 255 && Math.abs(d[k] - d[c]) <= 2 && Math.abs(d[k + 1] - d[c + 1]) <= 2 && Math.abs(d[k + 2] - d[c + 2]) <= 2) n++;
    }
    if (n >= need) return true;
  }
  return false;
}

/** 2 画素四方の平均で半分にする（色は α の重みを付けて平均）。とても大きな絵を縮める前に使う: 縮める計算の控えは、絵の 4 倍のメモリを使うため。 */
function halve(a: Art): Art {
  const { data: s, width: w, height: h } = a.image;
  const ox = a.x & 1, oy = a.y & 1; // キャンバスの偶数の線にそろえる
  const nw = (w + ox + 1) >> 1, nh = (h + oy + 1) >> 1;
  const out = new Uint8ClampedArray(nw * nh * 4);
  for (let y = 0; y < nh; y++) for (let x = 0; x < nw; x++) {
    let r = 0, g = 0, b = 0, sum = 0;
    for (let j = 0; j < 2; j++) for (let i = 0; i < 2; i++) {
      const sx = x * 2 + i - ox, sy = y * 2 + j - oy;
      if (sx < 0 || sy < 0 || sx >= w || sy >= h) continue;
      const k = (sy * w + sx) * 4, al = s[k + 3];
      r += s[k] * al; g += s[k + 1] * al; b += s[k + 2] * al; sum += al;
    }
    if (sum === 0) continue;
    const d = (y * nw + x) * 4;
    out[d] = r / sum; out[d + 1] = g / sum; out[d + 2] = b / sum; out[d + 3] = sum / 4;
  }
  return { image: { data: out, width: nw, height: nh }, x: (a.x - ox) / 2, y: (a.y - oy) / 2 };
}
const HALVE_PIXELS = 64_000_000;
function shrink(a: Art, f: number): Art {
  let art = a, k = f;
  while (k <= 0.5 && art.image.width * art.image.height > HALVE_PIXELS) { art = halve(art); k *= 2; }
  return scaleLayerImage(art.image, art.x, art.y, k);
}

/** clip（下の絵の α の中だけ）を守って src を base の上に重ねる。base の形（α）は変えない。fn = 合成モードの式（null = 通常）。 */
function overlay(base: Art, src: Art, fn: BlendFn | null): void {
  const d = base.image.data, keep = planeOf(base.image, base.x, base.y);
  const inside = keep.data.map((v) => (v > 0 ? 255 : 0));
  for (let i = 0; i < inside.length; i++) if (inside[i]) d[i * 4 + 3] = 255;
  blendInto(d, base.image.width, base.image.height, src.image.data, src.image.width, src.image.height, src.x - base.x, src.y - base.y,
    { alpha: 1, fn, mask: null, clip: inside });
  for (let i = 0; i < inside.length; i++) if (inside[i]) d[i * 4 + 3] = keep.data[i];
}
/** src を acc の上に重ねる（形も広がる）。acc を書き換えるか、広げた新しい物を返す。 */
function stack(acc: Art | null, src: Art, fn: BlendFn | null): Art {
  if (!acc) return src;
  const x0 = Math.min(acc.x, src.x), y0 = Math.min(acc.y, src.y);
  const w = Math.max(acc.x + acc.image.width, src.x + src.image.width) - x0, h = Math.max(acc.y + acc.image.height, src.y + src.image.height) - y0;
  let out = acc;
  if (w !== acc.image.width || h !== acc.image.height) {
    const data = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < acc.image.height; y++) data.set(acc.image.data.subarray(y * acc.image.width * 4, (y + 1) * acc.image.width * 4), ((acc.y - y0 + y) * w + acc.x - x0) * 4);
    out = { image: { data, width: w, height: h }, x: x0, y: y0 };
  }
  blendInto(out.image.data, w, h, src.image.data, src.image.width, src.image.height, src.x - x0, src.y - y0,
    { alpha: 1, fn, mask: null, clip: null });
  return out;
}
/** グループの中身を重ねた形（見えている物が在れば、その分だけ）。 */
function shapeOf(list: readonly RigSourceLayer[]): AlphaPlane {
  const seen = list.filter((l) => !l.hidden), all = pile([...(seen.length ? seen : list)].reverse()); // 奥 → 手前
  return all ? planeOf(all.image, all.x, all.y) : { data: new Uint8Array(0), width: 0, height: 0, x: 0, y: 0, def: 0 };
}
function fade(a: Art, op: number): void {
  if (op < 1) for (let k = 3, d = a.image.data; k < d.length; k += 4) d[k] = Math.round(d[k] * op);
}

/**
 * PSD を読む。layers は上（手前）から順。グループは出さず、入っているグループの名前を path に持つ。
 * 絵の無いレイヤー・調整レイヤー・全部透明なレイヤーは読み飛ばして skipped に数える。非表示のグループの中身は hidden。
 * 1 枚読むごとに進みを出すので、呼ぶ側はその間に手放したり、途中でやめたりできる。
 */
export function* psdSteps(bytes: Uint8Array, name: string, opt: PsdReadOptions = {}): Generator<PsdStep, RigSourceX, void> {
  let psd: Psd;
  try {
    psd = readPsd(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes), { useRawData: true, skipThumbnail: true, skipCompositeImageData: true });
  } catch (e) {
    throw new RigError('bad_file', 'PSD として読めませんでした' + (e instanceof Error && e.message ? `（${e.message}）` : ''));
  }
  const W = psd.width, H = psd.height;
  if (!(W > 0) || !(H > 0)) throw new RigError('bad_file', 'PSD の大きさが読めませんでした');
  const leaves = leavesOf(psd.children);
  const total = leaves.length;
  if (total > PSD_MAX_LAYERS) throw new RigError('too_large', `レイヤーが多すぎます（${total} 枚・上限 ${PSD_MAX_LAYERS} 枚）。結合して減らしてから開いてください`);
  const dec = opt.decoder ?? DECODER;
  const maxSide = opt.maxSide !== undefined && opt.maxSide >= 1 ? opt.maxSide : RIG_MAX_SIDE;
  const f = Math.max(W, H) > maxSide ? maxSide / Math.max(W, H) : 1;
  // PSD の色の設定が sRGB でなければ、骨に付ける絵は sRGB に直す（書き出す PNG・動画は sRGB なので）
  const color = colorViewOf(psd);
  // AI の自動パーツ分け（See-through）の出力は、組み替える側が端の点まで見て決めるので、点や背景を片づけない
  const tidy = !isSeeThrough({ layers: leaves.map((l) => ({ name: nameOf(l) })) as RigSourceLayer[] });
  let done = 0, held = 0, skipped = 0, nonNormal = 0;
  const n = { masks: 0, roles: 0, strays: 0, papers: 0 };
  const clipped = new Set<Layer>(), rough = new Set<Layer>();
  /** 合成モードの式。計算できないモードは通常（null）で重ね、知らせに数える。 */
  const modeOf = (l: Layer): BlendFn | null => { const odd: string[] = [], fn = blendFor(l.blendMode, '', odd, new Set()); if (odd.length) rough.add(l); return fn; };

  /** 1 枚を展開して切り詰める。次を展開する前に、展開した大きな画素は手放す。 */
  const decode = (l: Layer): Art | null => {
    done++;
    const w = Math.max(0, (l.right ?? 0) - (l.left ?? 0)), h = Math.max(0, (l.bottom ?? 0) - (l.top ?? 0));
    if (w * h > PSD_MAX_LAYER_PIXELS) throw new RigError('too_large', `レイヤー「${nameOf(l)}」が大きすぎます（${w}×${h}・1 枚の上限は 2.7 億画素）。PSD を小さくしてから開いてください`);
    if (l.adjustment) return null;
    let art: Art | null = null;
    try {
      const px = dec.image(l);
      if (px && px.width > 0 && px.height > 0) {
        const full = asRGBA(px), x = l.left ?? 0, y = l.top ?? 0;
        if (tidy && isPaperName(nameOf(l)) && coversAll(full, x, y, W, H)) { n.papers++; skipped--; /* 知らせは「背景を外しました」だけ */ } else art = trimImage(full, x, y);
      }
    } catch (e) {
      if (e instanceof RangeError && /alloc|memory/i.test(e.message)) throw new RigError('too_large', 'メモリが足りず、PSD を読めませんでした。PSD を小さくしてから開いてください');
      art = null; // 壊れた 1 枚は、絵の無いレイヤーと同じに扱う
    } finally { dec.done?.(l); }
    if (!art) return null;
    if (tidy) {
      const gone = removeStray(art.image, art.x, art.y, W, H);
      if (gone > 0) { n.strays += gone; art = trimImage(art.image, art.x, art.y); }
    }
    return art;
  };
  /** 有効なラスターのマスク。画素の無いマスクは既定の色 1 色。 */
  const maskOf = (l: Layer): AlphaPlane | null => {
    const m = l.mask;
    if (!m || m.disabled) return null;
    const def = m.defaultColor ?? 0;
    try {
      const px = dec.mask(l);
      if (!px || !(px.width > 0) || !(px.height > 0)) return def >= 255 ? null : { data: new Uint8Array(0), width: 0, height: 0, x: 0, y: 0, def };
      const d = px.data, k = d instanceof Uint16Array ? 1 / 257 : d instanceof Float32Array ? 255 : 1;
      const data = new Uint8Array(px.width * px.height);
      for (let i = 0; i < data.length; i++) data[i] = Math.min(255, Math.max(0, Math.round(d[i * 4] * k)));
      return { data, width: px.width, height: px.height, x: m.left ?? 0, y: m.top ?? 0, def };
    } catch { return null; } finally { dec.done?.(l); } // 壊れたマスクは無い物とする
  };
  const masked = (a: Art, planes: readonly (AlphaPlane | null)[], count: boolean): Art | null => {
    let hit = false;
    for (const p of planes) if (p && applyPlane(a.image, a.x, a.y, p)) hit = true;
    if (!hit) return a;
    if (count) n.masks++;
    return trimImage(a.image, a.x, a.y);
  };

  /** レイヤー 1 枚（上に乗るクリッピングの絵を重ねた物）。色は sRGB・不透明度は α に掛けてある。 */
  function* leaf(l: Layer, ctx: Ctx, clips: readonly Layer[]): Generator<PsdStep, Art | null, void> {
    const op = ctx.op * opacityOf(l);
    let a = op > 0 ? decode(l) : (done++, null);
    yield { done: Math.min(done, total), total };
    if (a) a = masked(a, l.mask ? [...ctx.masks, maskOf(l)] : ctx.masks, true);
    if (a && ctx.clip) a = masked(a, [ctx.clip], false);
    const on = [...clips, ...ctx.over];
    if (!a) { skipped += 1 + leavesOf(clips).length; done += leavesOf(clips).length; return null; }
    a = { ...a, image: color.show(a.image) };
    for (const c of on) {
      const s = yield* art(c, { path: [], hidden: false, op: 1, masks: [], clip: null, over: [] });
      if (s) { overlay(a, s, modeOf(c)); clipped.add(c); }
    }
    fade(a, op);
    return a;
  }
  /** レイヤーかグループを 1 枚にする。 */
  function* art(l: Layer, ctx: Ctx): Generator<PsdStep, Art | null, void> {
    const kids = kidsOf(l);
    return kids ? yield* flatten(l, clipUnits(kids), ctx) : yield* leaf(l, ctx, []);
  }
  /** グループ g の中の組（下 → 上）を 1 枚に重ねる。見えていない物は入れない。 */
  function* flatten(g: Layer, units: readonly ClipUnit[], ctx: Ctx): Generator<PsdStep, Art | null, void> {
    let acc: Art | null = null;
    const inner: Ctx = { path: [], hidden: false, op: 1, masks: [], clip: null, over: [] };
    for (const { base, clips } of units) {
      const shown = clips.filter((c) => !c.hidden);
      if (base.hidden) { const k = leavesOf([base, ...clips]).length; skipped += k; done += k; continue; }
      const kids = kidsOf(base);
      const a: Art | null = kids ? yield* flatten(base, clipUnits(kids), { ...inner, over: shown }) : yield* leaf(base, inner, shown);
      const lost = leavesOf(clips).length - leavesOf(shown).length;
      skipped += lost; done += lost;
      if (a) acc = stack(acc, a, modeOf(base));
    }
    if (acc && ctx.over.length) for (const c of ctx.over) { const s = yield* art(c, inner); if (s) { overlay(acc, s, modeOf(c)); clipped.add(c); } }
    if (acc) acc = masked(acc, [...ctx.masks, g.mask ? maskOf(g) : null], true);
    if (acc && ctx.clip) acc = masked(acc, [ctx.clip], false);
    if (acc) fade(acc, ctx.op * opacityOf(g));
    return acc;
  }

  /** 縮めて持つ。 */
  const hold = (a: Art, l: Layer, ctx: Ctx, hidden: boolean): RigSourceLayer => {
    const s = f === 1 ? a : shrink(a, f);
    held += s.image.width * s.image.height;
    if (held > PSD_MAX_PIXELS) throw new RigError('too_large', 'レイヤーの画素の合計が大きすぎます（上限 4 億画素）。PSD を小さくしてから開いてください');
    return { name: nameOf(l), path: ctx.path, image: s.image, x: s.x, y: s.y, hidden };
  };
  /** グループ g の中へ入る時に受け継がせる物。merge = g にクリッピングした絵。 */
  const inside = (g: Layer, ctx: Ctx, hidden: boolean, merge: readonly Layer[]): Ctx => {
    const mask = g.mask ? maskOf(g) : null;
    return { path: [...ctx.path, nameOf(g)], hidden, op: ctx.op * opacityOf(g), masks: mask ? [...ctx.masks, mask] : ctx.masks, clip: ctx.clip, over: [...merge, ...ctx.over] };
  };
  /** 並び（下 → 上）を、上から順の RigSourceLayer にする。 */
  function* walk(units: readonly ClipUnit[], ctx: Ctx): Generator<PsdStep, RigSourceLayer[], void> {
    const out: RigSourceLayer[] = [];
    for (let i = units.length - 1; i >= 0; i--) {
      const { base, clips } = units[i];
      const hidden = ctx.hidden || !!base.hidden;
      // 見えていない絵と、別のスロットの名前の絵は 1 枚のまま残す（形は下の絵の中だけ）。ほかは下の絵に合成する
      const apart = clips.filter((c) => c.hidden || holdsOther(c, base));
      const merge = clips.filter((c) => !apart.includes(c));
      const kids = kidsOf(base);
      let below: RigSourceLayer[] = [];
      let shape: AlphaPlane | null = null;
      let gone = false;
      if (kids && isRoleGroup(base)) {
        // 線と塗りに分かれたグループ: 1 枚にする。見えていない替え絵と、別のスロットの名前の子は残す（1 枚にした物より奥に在った子は、奥のまま）
        const all = clipUnits(kids);
        const lone = (u: ClipUnit): boolean => holdsOther(u.base, base) || (!!u.base.hidden && !isRoleName(nameOf(u.base)));
        const lowest = all.findIndex((u) => !lone(u)), front = all.filter((u, k) => k > lowest && lone(u)), back = all.slice(0, Math.max(0, lowest));
        const into = front.length + back.length > 0 ? inside(base, ctx, hidden, merge) : ctx;
        if (front.length) below.push(...(yield* walk(front, into)));
        const a = yield* flatten(base, all.filter((u) => !lone(u)), { ...ctx, over: [...merge, ...ctx.over] });
        if (a) { n.roles++; below.push(hold(a, base, ctx, hidden)); }
        if (back.length) below.push(...(yield* walk(back, into)));
      } else if (kids) {
        below = yield* walk(clipUnits(kids), inside(base, ctx, hidden, merge));
      } else {
        const a = yield* leaf(base, ctx, merge);
        if (a) {
          if (apart.length) shape = planeOf(a.image, a.x, a.y);
          if (base.blendMode && base.blendMode !== 'normal') nonNormal++;
          below = [hold(a, base, ctx, hidden)];
        }
      }
      if (below.length === 0) gone = true;
      // 土台がグループなら、読んだ絵（縮めた後）を重ねた形で切る
      const cover = kids && apart.length > 0 && !gone ? shapeOf(below) : null;
      for (let k = apart.length - 1; k >= 0; k--) {
        const c = apart[k], above = merge.filter((m) => clips.indexOf(m) > clips.indexOf(c)); // 上に乗る影などは、この絵にも掛かる
        if (gone) { const lost = leavesOf([c]).length; skipped += lost; done += lost; continue; } // 土台に絵が無ければ、乗っている絵も出ない
        for (const l of yield* walk([{ base: c, clips: [] }], { ...ctx, hidden: below.every((b) => b.hidden), clip: shape ?? ctx.clip, over: [...above, ...ctx.over] })) {
          const cut = cover && applyPlane(l.image, l.x, l.y, cover) ? trimImage(l.image, l.x, l.y) : l;
          if (cut) out.push({ ...l, ...cut }); else skipped++;
        }
      }
      out.push(...below);
    }
    return out;
  }

  const layers = yield* walk(clipUnits(psd.children ?? []), { path: [], hidden: false, op: 1, masks: [], clip: null, over: [] });
  const width = f === 1 ? W : Math.max(1, Math.round(W * f)), height = f === 1 ? H : Math.max(1, Math.round(H * f));
  const out: RigSourceX = { name, width, height, layers, scale: f, skipped };
  if (nonNormal + rough.size > 0) out.nonNormalBlend = nonNormal + rough.size;
  const notes: string[] = [];
  if (f !== 1) notes.push(`絵が大きいので、${W}×${H} から ${width}×${height} に縮めました`);
  if (n.papers > 0) notes.push('背景を外しました');
  if (n.masks > 0) notes.push(`マスクを ${n.masks} 枚に反映しました`);
  if (clipped.size > 0) notes.push(`クリッピングの絵を ${clipped.size} 枚、下の絵に重ねました`);
  if (n.roles > 0) notes.push(`線と塗りに分かれたグループを ${n.roles} 個、1 枚に重ねました`);
  if (n.strays > 0) notes.push(`絵から離れた小さな点や線を ${n.strays} 個消しました`);
  if (notes.length > 0) out.notes = notes;
  return out;
}

/** PSD を最後まで一気に読む（進みの要らない時）。 */
export function sourceFromPsd(bytes: Uint8Array, name: string, opt?: PsdReadOptions): RigSourceX {
  const it = psdSteps(bytes, name, opt);
  for (;;) { const r = it.next(); if (r.done) return r.value; }
}
