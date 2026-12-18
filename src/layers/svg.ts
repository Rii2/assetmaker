// レイヤー構造つき SVG の組み立て（純粋関数・DOM なし）。
// キャンバスの大きさの 1 つの SVG。レイヤーごとに <g id data-name>・グループは入れ子・位置は translate・
// 不透明度は opacity・非表示は display="none"・描画モードは CSS の mix-blend-mode にあるものだけ。
import type { VectorShape } from '../core/types.ts';
import { svgPathData } from '../export/vector.ts';
import type { LayerKey } from './types.ts';

export interface SvgNode {
  key: LayerKey;
  name: string;
  hidden: boolean;
  opacity: number;
  blendMode: string | null;
  /** 画素レイヤーの位置（キャンバス上）。グループは 0。 */
  left: number;
  top: number;
  /** 画素レイヤー: ベクター化した図形（座標はレイヤー内の画素）。 */
  shapes?: VectorShape[];
  /** グループ: 子（下 → 上の順 = 描く順）。 */
  children?: SvgNode[];
  /** 図形が作れなかったときの理由（コメントに残す）。 */
  note?: string;
}

/** Photoshop の描画モード → CSS mix-blend-mode。CSS に無いものは入れない。 */
export const CSS_BLEND: Readonly<Record<string, string>> = {
  multiply: 'multiply',
  screen: 'screen',
  overlay: 'overlay',
  darken: 'darken',
  lighten: 'lighten',
  'color dodge': 'color-dodge',
  'color burn': 'color-burn',
  'hard light': 'hard-light',
  'soft light': 'soft-light',
  difference: 'difference',
  exclusion: 'exclusion',
  hue: 'hue',
  saturation: 'saturation',
  color: 'color',
  luminosity: 'luminosity',
};

/** XML 1.0 に書けない制御文字（レイヤー名に混ざると SVG 全体が読めなくなる）。 */
const XML_BAD = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g;
const esc = (s: string) => s.replace(XML_BAD, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
/** XML コメントに入れてよい文字列（-- を含められない）。 */
const comment = (s: string) => s.replace(XML_BAD, '').replace(/-{2,}/g, '-').replace(/-$/, '');
const num = (v: number) => String(Math.round(v * 1000) / 1000);
const hex = (s: VectorShape) => '#' + [s.r, s.g, s.b].map((v) => v.toString(16).padStart(2, '0')).join('');

/** key "0/3/1" → id "layer-0-3-1"。 */
export const svgIdOf = (key: LayerKey): string => 'layer-' + key.replace(/\//g, '-');

function nodeSvg(n: SvgNode, pad: string, out: string[]): void {
  const a = [`id="${svgIdOf(n.key)}"`, `data-name="${esc(n.name)}"`];
  if (n.hidden) a.push('display="none"');
  if (n.opacity < 1) a.push(`opacity="${num(Math.max(0, n.opacity))}"`);
  const css = n.blendMode ? CSS_BLEND[n.blendMode] : undefined;
  if (css) a.push(`style="mix-blend-mode:${css}"`);
  if (n.shapes && (n.left || n.top)) a.push(`transform="translate(${num(n.left)} ${num(n.top)})"`);
  const head = `${pad}<g ${a.join(' ')}`;
  if (n.children) {
    out.push(`${head}>`);
    for (const c of n.children) nodeSvg(c, pad + '  ', out);
    out.push(`${pad}</g>`);
    return;
  }
  const shapes = n.shapes ?? [];
  if (!shapes.length) {
    out.push(n.note ? `${head}><!-- ${comment(n.note)} --></g>` : `${head}/>`);
    return;
  }
  out.push(`${head}>`);
  for (const s of shapes) {
    const c = hex(s);
    // 図形どうしの継ぎ目を隠す細い線（vector.ts の toSVG の gapFiller と同じ）
    out.push(`${pad}  <path fill="${c}" stroke="${c}" stroke-width=".5" stroke-linejoin="round" d="${svgPathData(s.path)}"/>`);
  }
  out.push(`${pad}</g>`);
}

/** nodes は下 → 上の順（SVG は後に書いた物が上に描かれる）。 */
export function buildLayersSvg(width: number, height: number, nodes: SvgNode[]): string {
  const out = [`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}">`];
  for (const n of nodes) nodeSvg(n, '  ', out);
  out.push('</svg>');
  return out.join('\n') + '\n';
}
