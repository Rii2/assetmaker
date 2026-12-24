// 「顔の動き」の欄の計算（DOM なし。Node で試験する）。docs/assetmaker/face-contract.md §6。
import { sampleAnimation } from '../anim.ts';
import { keepStart, setKeysAt, snapMotionTime } from '../motion-edit.ts';
import { FACE_BONES, FACE_KEYS, FACE_REST, browRise, faceOfPose, fullFace, withFace } from './params.ts';
import type { FaceState } from './params.ts';
import { headShape } from './warp.ts';
import type { RigAnimation, RigCharacter, RigTemplate } from '../types.ts';

export const FACE_HELP = '今の絵のまま、顔の向き・視線・まぶた・まゆを動かします。ここで決めた顔は「いつもの顔」になり、どの動きにも足されます。スタジオの間は、今の時刻のキーになります';
export const MODE_TEXT = { still: 'いつもの顔: どの動きにも足されます', studio: 'スタジオ: 今の時刻にキーを打ちます' } as const;

export const pct = (v: number): string => `${Math.round(v * 100)}%`;
export const lidText = (v: number): string => (v < 0 ? `見開く ${pct(-v)}` : v === 0 ? '描いたまま' : v >= 0.995 ? '閉じる' : `閉じ ${pct(v)}`);
export const tiltText = (v: number): string => (v === 0 ? '描いたまま' : `${v > 0 ? '怒り' : '困り'} ${pct(Math.abs(v))}`);
export const browText = (v: number): string => (v === 0 ? '描いたまま' : `${v > 0 ? '上' : '下'} ${pct(Math.abs(v))}`);
/** 向きと視線の読み上げ・表示。 */
export function dirText(x: number, y: number): string {
  const a = Math.abs(x) < 0.05 ? '' : `${x > 0 ? '右' : '左'} ${pct(Math.abs(x))}`;
  const b = Math.abs(y) < 0.05 ? '' : `${y > 0 ? '下' : '上'} ${pct(Math.abs(y))}`;
  return a && b ? `${a}・${b}` : a || b || '正面';
}
/** 丸い盤の中の場所 → 値（-1〜1）。真ん中の近くは 0 に吸い付く。 */
export function padValue(px: number, py: number, w: number, h: number): { x: number; y: number } {
  const f = (p: number, size: number): number => { const v = Math.min(1, Math.max(-1, (p / Math.max(1, size)) * 2 - 1)) / 0.86; const c = Math.min(1, Math.max(-1, v)); return Math.abs(c) < 0.06 ? 0 : Math.round(c * 100) / 100; };
  return { x: f(px, w), y: f(py, h) };
}
export const padLeft = (v: number): string => `${50 + v * 43}%`;
/** 矢印キーで動かした先。関係ないキーは null。 */
export function padKey(key: string, x: number, y: number, big: boolean): { x: number; y: number } | null {
  const d = big ? 0.25 : 0.05; const c = (v: number): number => Math.round(Math.min(1, Math.max(-1, v)) * 100) / 100 || 0;
  switch (key) {
    case 'ArrowLeft': return { x: c(x - d), y }; case 'ArrowRight': return { x: c(x + d), y };
    case 'ArrowUp': return { x, y: c(y - d) }; case 'ArrowDown': return { x, y: c(y + d) };
    case 'Home': case '0': return { x: 0, y: 0 };
    default: return null;
  }
}

/** 今見せる値。スタジオの間はその時刻のキー・そうでなければいつもの顔。 */
export function shownFace(c: RigCharacter, t: RigTemplate, motion: RigAnimation | null, time: number): FaceState {
  if (!motion) return fullFace(c.face);
  return faceOfPose(sampleAnimation(motion, time), browRise(c, headShape(c, t).ry));
}
/** スタジオ: 今の時刻に顔のキーを打った動き。 */
export function keyFace(c: RigCharacter, t: RigTemplate, motion: RigAnimation, time: number, patch: Partial<FaceState>): RigAnimation {
  const at = snapMotionTime(motion, time);
  const cur = sampleAnimation(motion, at);
  const pose = withFace(cur, patch, browRise(c, headShape(c, t).ry));
  const bones = [...new Set(FACE_KEYS.filter((k) => patch[k] !== undefined).flatMap((k) => FACE_BONES[k]))];
  return keepStart(motion, setKeysAt(motion, at, pose, bones, { props: ['tx', 'ty', 'rot'] })); // 初めて打つ時は、直す前の顔を 0 秒に残す
}
/** 全部を描いたままへ戻す値。 */
export const FACE_ZERO: Partial<FaceState> = { ...FACE_REST };
