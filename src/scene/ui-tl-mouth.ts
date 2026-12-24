// 口を手で直す計算: 印の列 ↔ 塊・境目を動かす・形を替える・分ける・消す。DOM なし・Node で試験できる。仕様は docs/assetmaker/pro-ui-spec.md §10.2。
// 時刻はどれもセリフの頭からの秒。できない時は null（形と大きさは、変わらなければ同じ物）。書き込むのは edit.ts の setLineMouth。
import { swapLabel } from '../rig/slot-keys.ts';
import { MOUTH_SHAPES } from '../rig/types.ts';
import type { MouthShape } from '../rig/types.ts';
import { snapSec } from './edit.ts';
import { SCENE_MAX_MOUTH } from './types.ts';
import type { Line, MouthKey } from './types.ts';

/** 「小さく」の開き具合（0.5 未満が「小」の絵。slot-keys.ts の呼び名とそろう）。 */
const SMALL = 0.35;
const EPS = 1e-6;

export interface MouthSpan { i: number; start: number; end: number; label: string; shut: boolean }
/** 印の列を、次の印（か、セリフの終わり）まで続く塊にする。セリフの外だけの印は出さない。 */
export function mouthSpans(l: Pick<Line, 'mouth' | 'duration'>): MouthSpan[] {
  return l.mouth.map((k, i) => ({ i, start: k.t, end: Math.min(l.duration, l.mouth[i + 1]?.t ?? l.duration), label: swapLabel(k), shut: k.tag === 'closed' })).filter((s) => s.end > s.start + EPS);
}

/** 境目（i 番目の塊の始まり）を動かせるか。頭から始まっている最初の塊には、境目が無い。 */
export const canMoveEdge = (mouth: readonly MouthKey[], i: number): boolean => i > 0 ? i < mouth.length : i === 0 && (mouth[0]?.t ?? 0) > EPS;
/** 境目を t へ。コマの頭にそろえ、隣の塊を 1 コマより短くしない（もう 1 コマずつしか無ければ null）。 */
export function moveEdge(mouth: readonly MouthKey[], i: number, t: number, seconds: number, fps: number): MouthKey[] | null {
  if (!canMoveEdge(mouth, i)) return null;
  const f = (s: number): number => s * fps;
  const lo = i > 0 ? Math.ceil(f(mouth[i - 1].t) + 1 - EPS) : 0; const hi = Math.floor(f(Math.min(seconds, mouth[i + 1]?.t ?? seconds)) - 1 + EPS);
  if (hi < lo) return null;
  const to = Math.min(hi, Math.max(lo, Math.round(f(t)))) / fps;
  return mouth.map((k, n) => (n === i ? { ...k, t: to } : k));
}

/** 口の形を替える（n = 閉じ）。小さく開いていた口は、小さいまま。 */
export function setShape(mouth: readonly MouthKey[], i: number, shape: MouthShape): readonly MouthKey[] {
  const k = mouth[i];
  if (!k || !MOUTH_SHAPES.includes(shape) || k.shape === shape) return mouth;
  const level = shape !== 'n' && k.tag === 'open' && k.level !== undefined ? { level: k.level } : {};
  return mouth.map((x, n) => (n === i ? { t: k.t, tag: shape === 'n' ? 'closed' : 'open', shape, ...level } : x));
}
export const isSmall = (k: MouthKey | undefined): boolean => !!k && k.tag === 'open' && !!k.shape && k.level !== undefined && k.level < 0.5;
/** 小さく開く・ふつうに開くを替える（形の決まっている、開いた口だけ）。 */
export function setSmall(mouth: readonly MouthKey[], i: number, small: boolean): readonly MouthKey[] {
  const k = mouth[i];
  if (!k || k.tag !== 'open' || !k.shape || isSmall(k) === small) return mouth;
  const { level: _l, ...rest } = k;
  return mouth.map((x, n) => (n === i ? { ...rest, ...(small ? { level: SMALL } : {}) } : x));
}

/** t の所で塊を分ける。後ろの塊の番号も返す。塊の外・もう分かれている所・1 コマに満たない切れ端ができる所では null。 */
export function splitMouth(mouth: readonly MouthKey[], t: number, seconds: number, fps: number): { mouth: MouthKey[]; i: number } | null {
  const at = snapSec(t, fps); const one = 1 / fps - EPS;
  let i = -1;
  for (const [n, k] of mouth.entries()) if (k.t <= at + EPS) i = n;
  const k = mouth[i]; const end = Math.min(seconds, mouth[i + 1]?.t ?? seconds);
  if (!k || at - k.t < one || end - at < one || mouth.length >= SCENE_MAX_MOUTH) return null;
  return { mouth: [...mouth.slice(0, i + 1), { ...k, t: at }, ...mouth.slice(i + 1)], i: i + 1 };
}
/** 塊を消す。前の塊がそこまで延びる（最初の塊なら、次の塊が頭まで延びる）。続けて選ぶ塊の番号も返す。最後の 1 つは消せない。 */
export function dropMouth(mouth: readonly MouthKey[], i: number): { mouth: MouthKey[]; i: number } | null {
  if (!mouth[i] || mouth.length < 2) return null;
  const rest = mouth.filter((_, n) => n !== i);
  return i > 0 ? { mouth: rest, i: i - 1 } : { mouth: rest.map((k, n) => (n === 0 ? { ...k, t: mouth[0].t } : k)), i: 0 };
}

/** 塊に出す字。細い塊では短くし、入らない時は出さない（w = 塊の画素）。 */
export function mouthText(label: string, w: number): string {
  const short = label.replace('（小）', '');
  return w >= label.length * 11 + 4 ? label : w >= short.length * 11 + 3 ? short : w >= 14 ? short[0] : '';
}
