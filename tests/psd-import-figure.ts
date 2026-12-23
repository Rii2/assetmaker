// 試験の道具（試験ではない）: 名前の整っていない「斜めの SD」の PSD を、その場で描く（契約 docs/assetmaker/pro-contract.md §6.8 の作り）。
// 利用者の絵は使わない。体つきは素体の人形より少し大きな頭・ずれた手足にして、人形そのものを読み直すだけの試験にならないようにしてある。
import { writePsdUint8Array, type Layer } from 'ag-psd';
import type { RGBAImage } from '../src/core/types.ts';
import { capsule, clip, ellipse, paint, polygon, stroke, trap, tri, union, type Rgb, type Shape } from '../src/rig/mannequin-shapes.ts';
import { trimImage } from '../src/rig/layer-image.ts';
import { renderFrame } from '../src/rig/raster.ts';
import { solveStill } from '../src/rig/skeleton.ts';
import type { RigCharacter, RigSource, RigSourceLayer, RigTemplate } from '../src/rig/types.ts';

/** 描いた 1 枚（キャンバスの位置つき）。 */
export interface Art { image: RGBAImage; x: number; y: number }

export function draw(...shapes: Shape[]): Art {
  const p = paint(shapes);
  if (!p) throw new Error('絵が空です');
  return p;
}
/** 1 色で塗った四角。 */
export function box(x: number, y: number, w: number, h: number, c: Rgb, a = 255): Art {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < data.length; i += 4) data.set([c[0], c[1], c[2], a], i);
  return { image: { data, width: w, height: h }, x, y };
}
/** 1 色の楕円（輪郭線なし）。 */
export const round = (cx: number, cy: number, rx: number, ry: number, c: Rgb = [40, 60, 210]): Art => draw(ellipse(cx, cy, rx, ry, c, null));
/** PSD のレイヤー。 */
export const lay = (name: string, art: Art, more: Partial<Layer> = {}): Layer => ({ name, left: art.x, top: art.y, imageData: { data: art.image.data, width: art.image.width, height: art.image.height }, ...more });
/** PSD のグループ。children は上（手前）から順に渡す。 */
export const group = (name: string, topFirst: Layer[], more: Partial<Layer> = {}): Layer => ({ name, opened: true, children: [...topFirst].reverse(), ...more });
/** PSD のバイト。レイヤーは上（手前）から順に渡す。 */
export const psd = (width: number, height: number, topFirst: Layer[]): Uint8Array => writePsdUint8Array({ width, height, children: [...topFirst].reverse() }, { noBackground: true });

/** 読んだ後のレイヤーと、その全体（PSD を通さずに組む時）。 */
export const raw = (name: string, a: Art, more: Partial<RigSourceLayer> = {}): RigSourceLayer => ({ name, path: [], image: a.image, x: a.x, y: a.y, hidden: false, ...more });
export const source = (width: number, height: number, layers: RigSourceLayer[]): RigSource => ({ name: '試験', width, height, layers, scale: 1, skipped: 0 });

const SKIN: Rgb = [255, 226, 204], SKIN_L: Rgb = [150, 96, 74], HAIR: Rgb = [236, 236, 244], HAIR_L: Rgb = [96, 92, 130];
const COAT: Rgb = [60, 96, 168], COAT_L: Rgb = [24, 40, 84], PANTS: Rgb = [70, 74, 92], PANTS_L: Rgb = [28, 30, 44], SHOE: Rgb = [150, 88, 52], SHOE_L: Rgb = [70, 36, 20];
const RED: Rgb = [204, 58, 60], RED_L: Rgb = [110, 20, 28], INK: Rgb = [44, 34, 52], STICK: Rgb = [92, 60, 44], STICK_L: Rgb = [40, 24, 18];

/** 描いた絵の名札（どこに入るはずか）。値は、入るはずのスロット（左右 1 組・足先つきは 2 つ）か、付くはずの骨。 */
export interface Expect { name: string; art: Art; slots: string[]; own?: string[] }
export interface Figure {
  width: number; height: number;
  /** PSD のレイヤー（上から順）。 */
  layers: Layer[];
  /** 見えている 1 枚ごとの、入るはずの所。 */
  expect: Expect[];
}

/** 斜めの SD。k = 素体の座標（640×648）に掛ける倍率。 */
export function figure(k = 1.5): Figure {
  const s = (...v: number[]): number[] => v.map((n) => n * k);
  const cap = (ax: number, ay: number, bx: number, by: number, r1: number, r2: number, f: Rgb, l: Rgb): Shape => { const [a, b, c, d, e, g] = s(ax, ay, bx, by, r1, r2); return capsule(a, b, c, d, e, g, f, l); };
  const ell = (cx: number, cy: number, rx: number, ry: number, f: Rgb, l: Rgb | null): Shape => { const [a, b, c, d] = s(cx, cy, rx, ry); return ellipse(a, b, c, d, f, l); };
  const pt = (x: number, y: number): [number, number] => [x * k, y * k];

  const width = Math.round(640 * k), height = Math.round(648 * k);
  const expect: Expect[] = [];
  /** 見えている絵を 1 枚足す。slots = 入るはずのスロット・own = 付くはずの骨（どれか）。 */
  const see = (name: string, art: Art, slots: string[], own?: string[]): Layer => { expect.push({ name, art, slots, ...(own ? { own } : {}) }); return lay(name, art); };

  const eye = (cx: number, w: number): Shape[] => [ell(cx, 250, w, 24, [255, 255, 255], INK), ell(cx + 5, 253, w * 0.62, 17, [196, 60, 72], null), ell(cx + 5, 254, w * 0.3, 9, INK, null), ell(cx, 245, w * 0.16, 4, [255, 255, 255], null)];
  const lid = (cx: number, w: number): Shape[] => stroke([pt(cx - w * 0.7, 254), pt(cx, 262), pt(cx + w * 0.7, 254)], 2.4 * k, INK);
  /** 口の形: 幅と高さ。 */
  const mouth = (w: number, h: number): Art => draw(ell(357, 298, w, h, [150, 44, 56], INK), ell(357, 298 + h * 0.45, w * 0.55, h * 0.35, [236, 126, 132], null));
  const shoe = (x: number, y: number): Shape => ell(x + 8, y + 15, 34, 20, SHOE, SHOE_L);
  /** すね＋靴の 1 枚。 */
  const shin = (ax: number, ay: number, bx: number, by: number): Art => draw(cap(ax, ay, bx, by, 21, 17, PANTS, PANTS_L), shoe(bx, by));

  const cranium = ell(347, 206, 128, 116, HAIR, HAIR_L);
  const spike = (x: number, tip: number, y: number): Shape => tri(pt(x - 34, 172), pt(x + 34, 172), pt(tip, y), HAIR, HAIR_L);

  const layers: Layer[] = [
    see('左手', draw(ell(257, 459, 17, 17, SKIN, SKIN_L)), ['handL']),
    see('左腕', draw(cap(279, 408, 263, 443, 17, 14, COAT, COAT_L)), ['armLowerL']),
    see('左肩', draw(cap(299, 356, 279, 408, 21, 18, COAT, COAT_L)), ['armUpperL']),
    see('ひたいあて', draw(cap(236, 160, 462, 166, 10, 10, RED, RED_L)), ['headAcc']),
    see('前髪', draw(clip(cranium, (_x, y) => y - 170 * k), spike(270, 262, 236), spike(330, 338, 228), spike(396, 404, 232), spike(438, 446, 216)), ['hairFront']),
    see('右もみあげ', draw(cap(462, 196, 456, 286, 15, 8, HAIR, HAIR_L)), ['hairSideR']),
    see('左もみあげ', draw(cap(236, 192, 246, 296, 19, 10, HAIR, HAIR_L)), ['hairSideL']),
    see('髪', draw(union([tri(pt(318, 104), pt(352, 104), pt(300, 48), HAIR, HAIR_L), tri(pt(340, 104), pt(374, 104), pt(392, 44), HAIR, HAIR_L)])), [], ['head']),
    see('眉', draw(cap(296, 214, 336, 210, 3.4, 3.4, HAIR_L, HAIR_L), cap(384, 211, 416, 216, 3.2, 3.2, HAIR_L, HAIR_L)), ['browL', 'browR']),
    group('口', [
      see('挿入されたイメージ', draw(...stroke([pt(342, 296), pt(350, 301), pt(364, 301), pt(372, 296)], 2 * k, [170, 70, 78])), ['mouth']),
      ...([['a', 13, 13], ['I', 16, 6], ['U', 7, 8], ['E', 14, 9], ['O', 10, 13]] as const).map(([n, w, h]) => lay(n, mouth(w, h), { hidden: true })),
      lay('挿入されたイメージ', mouth(19, 5), { hidden: true }),
    ]),
    group('目', [
      see('選択部分から', draw(...eye(316, 24), ...eye(397, 20)), ['eyeL', 'eyeR']),
      lay('閉じる', draw(...lid(316, 24), ...lid(397, 20))),
    ]),
    see('顔', draw(ell(347, 212, 122, 106, SKIN, SKIN_L)), ['head']),
    lay('選択部分から', draw(ell(300, 300, 22, 14, RED, null)), { hidden: true }),
    see('選択部分から', draw(cap(311, 462, 299, 520, 29, 23, PANTS, PANTS_L)), ['legUpperL']),
    see('選択部分から', shin(299, 520, 288, 590), ['legLowerL', 'footL']),
    see('選択部分から', draw(trap(340 * k, 338 * k, 474 * k, 42 * k, 48 * k, 12 * k, COAT, COAT_L), cap(300, 440, 378, 440, 7, 7, RED, RED_L)), ['body']),
    see('選択部分から', draw(cap(364, 454, 356, 508, 28, 22, PANTS, PANTS_L)), ['legUpperR']),
    see('選択部分から', shin(356, 508, 353, 580), ['legLowerR', 'footR']),
    see('選択部分から', draw(ell(334, 204, 158, 142, HAIR, HAIR_L), cap(300, 300, 260, 372, 46, 14, HAIR, HAIR_L), cap(372, 300, 418, 366, 46, 14, HAIR, HAIR_L)), ['hairBack']),
    see('右手', draw(ell(404, 460, 16, 16, SKIN, SKIN_L)), ['handR']),
    see('右腕', draw(cap(383, 410, 398, 446, 16, 13, COAT, COAT_L)), ['armLowerR']),
    see('右肩', draw(cap(364, 357, 383, 410, 20, 17, COAT, COAT_L)), ['armUpperR']),
    see('挿入されたイメージ', draw(polygon([pt(226, 420), pt(232, 408), pt(560, 548), pt(554, 562)], STICK, STICK_L)), [], ['hip', 'chest', 'legUpperL', 'legUpperR']),
    lay('背景', box(0, 0, width, height, [244, 236, 214])),
  ];
  return { width, height, layers, expect };
}

// ---- 見比べる ------------------------------------------------------------------------------------

/** 見えているレイヤーを、白の上に「通常」で重ねた絵（浮動小数で足す）。 */
export function stackOnWhite(s: Pick<RigSource, 'width' | 'height' | 'layers'>): RGBAImage {
  const { width: W, height: H } = s, acc = new Float32Array(W * H * 3).fill(255);
  for (let n = s.layers.length - 1; n >= 0; n--) {
    const l = s.layers[n], { width: w, height: h, data } = l.image;
    if (l.hidden) continue;
    for (let y = Math.max(0, -l.y); y < h && l.y + y < H; y++) for (let x = Math.max(0, -l.x); x < w && l.x + x < W; x++) {
      const k = (y * w + x) * 4, a = data[k + 3] / 255, d = ((l.y + y) * W + l.x + x) * 3;
      if (a > 0) for (let c = 0; c < 3; c++) acc[d + c] = data[k + c] * a + acc[d + c] * (1 - a);
    }
  }
  const out = new Uint8ClampedArray(W * H * 4).fill(255);
  for (let i = 0; i < W * H; i++) for (let c = 0; c < 3; c++) out[i * 4 + c] = acc[i * 3 + c];
  return { data: out, width: W, height: H };
}
/** 基準の姿勢のキャラクターを、白の上に描いた絵。 */
export const restOnWhite = (c: RigCharacter, t: RigTemplate): RGBAImage => renderFrame(solveStill(c, t).items, { x: 0, y: 0, w: c.width, h: c.height }, { scale: 1, background: [255, 255, 255] });
/** 差が 2 を超える画素の割合（%）。 */
export function diffRate(a: RGBAImage, b: RGBAImage): number {
  let n = 0;
  for (let i = 0; i < a.data.length; i += 4) if (Math.abs(a.data[i] - b.data[i]) > 2 || Math.abs(a.data[i + 1] - b.data[i + 1]) > 2 || Math.abs(a.data[i + 2] - b.data[i + 2]) > 2) n++;
  return (n / (a.width * a.height)) * 100;
}
export const sameImage = (a: RGBAImage, b: RGBAImage): boolean => a.width === b.width && a.height === b.height && a.data.every((v, i) => v === b.data[i]);
/** 透明な縁を切り詰めた絵。 */
export const trim = (a: Art): Art => trimImage(a.image, a.x, a.y)!;
/** スロットに出ている絵 a が、描いた絵 b（縁は切り詰めて比べる）と、場所も画素も同じか。 */
export const sameArt = (a: Art | null, b: Art): boolean => { const t = trim(b); return !!a && a.x === t.x && a.y === t.y && sameImage(a.image, t.image); };
/** スロットに出している絵。無ければ null。 */
export const shown = (c: RigCharacter, slot: string): Art | null => { const s = c.slots[slot]; return s && s.active >= 0 ? s.variants[s.active] : null; };
/** 絵の点 (x, y)（キャンバスの座標）の RGBA。外は透明。 */
export function at(a: Pick<Art, 'image' | 'x' | 'y'>, x: number, y: number): number[] {
  const i = x - a.x, j = y - a.y, { width: w, height: h, data } = a.image;
  return i < 0 || j < 0 || i >= w || j >= h ? [0, 0, 0, 0] : [...data.subarray((j * w + i) * 4, (j * w + i) * 4 + 4)];
}
