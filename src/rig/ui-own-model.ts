// ③ 自分の動きの `…`・重ねる・始まりをずらす・音を敷く の純粋な部分（DOM・CSS を読まない。Node で試験する）。docs/assetmaker/pro-ui-spec.md §6.2・§6.3。
import { extendMotion, maskBones, maskSlots } from './compose.ts';
import { setDuration } from './motion-edit.ts';
import { MOTION_MAX_SECONDS } from './pose-types.ts';
import type { ComposeMask, ComposeOptions } from './pose-types.ts';
import { RIG_NAME_MAX } from './types.ts';
import type { RigAnimation } from './types.ts';

// ---- `…` の項目 ----------------------------------------------------------------------------------

export type OwnAct = 'edit' | 'rename' | 'copy' | 'export' | 'mirror' | 'compose' | 'pin' | 'shift' | 'sound' | 'sound-save' | 'sound-off' | 'remove';
export interface OwnItem { act: OwnAct; label: string; danger?: boolean }
const item = (act: OwnAct, label: string): OwnItem => ({ act, label });
/** 並び（null = 区切り線）。「始まりをずらす…」は、頭と終わりがつながる繰り返しの動きだけ。 */
export function ownMenu(m: { readonly loop: boolean }, hasSound: boolean): (OwnItem | null)[] {
  return [
    item('edit', '直す'), item('rename', '名前を変える'), item('copy', '複製'), item('export', '書き出す'),
    null,
    item('mirror', '左右を入れ替えた動きを作る'), item('compose', '別の動きを重ねる…'), item('pin', '足がすべらないようにする'),
    ...(m.loop ? [item('shift', '始まりをずらす…')] : []),
    null,
    ...(hasSound ? [item('sound-save', '音を WAV で保存'), item('sound-off', '音を外す')] : [item('sound', '音を敷く…')]),
    null,
    { ...item('remove', '消す'), danger: true },
  ];
}

// ---- 名前 ----------------------------------------------------------------------------------------

/** 名前を max 字まで（絵文字を割らない）。 */
function clip(s: string, max: number): string {
  let out = '';
  for (const c of s) { if (out.length + c.length > max) break; out += c; }
  return out;
}
const MIRROR_TAIL = '（左右）';
/** 「歩き」→「歩き（左右）」。もう付いていれば外す（2 回で元の動きに戻るので、名前も戻す）。 */
export function mirrorName(name: string): string {
  if (name.endsWith(MIRROR_TAIL) && name.length > MIRROR_TAIL.length) return name.slice(0, -MIRROR_TAIL.length);
  return clip(name, RIG_NAME_MAX - MIRROR_TAIL.length) + MIRROR_TAIL;
}
/** 「歩き」と「手を振る」→「歩き＋手を振る」。長ければ、重ねる方の名前を切る（元の名前は半分までは残す）。 */
export function composeName(base: string, over: string): string {
  const head = clip(base, Math.max(RIG_NAME_MAX - 1 - over.length, RIG_NAME_MAX / 2));
  return clip(`${head}＋${over}`, RIG_NAME_MAX);
}

// ---- 知らせ --------------------------------------------------------------------------------------

export const PIN_NONE_TEXT = '地面に付いている所が見つかりませんでした';
export const PIN_SAME_TEXT = '足は、もうすべっていません';
export const pinnedText = (n: number): string => `足が付いている ${n} か所を止めました`;
export const COMPOSE_SAME_TEXT = 'この組み合わせでは変わりません。ほかの動きか、体のほかの所を選びます';
export const COMPOSE_ZERO_TEXT = '効きが 0% なので変わりません';
/** 重ねても変わらない時の 1 行。 */
export const composeSameText = (amount: number): string => (amount > 0 ? COMPOSE_SAME_TEXT : COMPOSE_ZERO_TEXT);

// ---- 重ねる所 ------------------------------------------------------------------------------------

/** 重ねる動きに合わせた、初めの「体のどこに」。口だけの動き（口パク）は口だけ・腕が動けば両腕・首から先だけなら頭と顔・ほかは全部。 */
export function maskFor(over: RigAnimation): ComposeMask {
  const rows = [
    ...over.tracks.filter((t) => t.keys.some((k) => k.v !== (t.prop === 'sx' || t.prop === 'sy' ? 1 : 0))).map((t) => (m: ComposeMask) => maskBones(m, over.family).has(t.bone)),
    ...(over.slotTracks ?? []).map((t) => (m: ComposeMask) => maskSlots(m).has(t.slot)),
  ];
  const some = (m: ComposeMask): boolean => rows.some((r) => r(m));
  if (rows.length > 0 && rows.every((r) => r('mouth'))) return 'mouth';
  return some('arms') ? 'arms' : some('head') ? 'head' : 'all';
}

// ---- 重ねる長さをそろえる ------------------------------------------------------------------------

/** 重ねる動きの速さを変えてよい割合（自然対数。0.15 = およそ 15%）と、1 秒長くするごとの重み（周が合う長さのうち、なるべく短い物を選ぶ）。 */
const STRETCH_MAX = 0.15;
const PER_SECOND = 0.03;
/** total 秒の中に、1 周 q 秒の動きを何回入れると、速さの変わり方が一番小さいか。off = 変わり方（自然対数の大きさ）。 */
function timesIn(total: number, q: number): { m: number; off: number } {
  const off = (m: number): number => Math.abs(Math.log(total / (m * q)));
  const lo = Math.max(1, Math.floor(total / q + 1e-9));
  return off(lo) <= off(lo + 1) ? { m: lo, off: off(lo) } : { m: lo + 1, off: off(lo + 1) };
}
/** 元の動き 1 周 p 秒を何周並べると、重ねる動き 1 周 q 秒が、ほとんど速さを変えずに整数回で収まるか。無ければ null。 */
function lapsFor(p: number, q: number): number | null {
  let best: number | null = null, least = Infinity;
  for (let n = 1; n * p <= MOTION_MAX_SECONDS + 1e-6; n++) {
    const { off } = timesIn(n * p, q);
    const cost = off + PER_SECOND * (n - 1) * p;
    if (off <= STRETCH_MAX && cost < least - 1e-9) { least = cost; best = n; }
  }
  return best;
}
export interface ComposeFit { readonly base: RigAnimation; readonly over: RigAnimation; /** 元の動きを並べた周の数（1 = そのまま）。 */ readonly laps: number }
/**
 * 重ねる前に長さをそろえる。繰り返す動き（歩き 0.9 秒）に、それより長い動き（手を振る 1.2 秒）を重ねると、1 周ごとに途中で切れるため。
 * 元が繰り返す動きの時だけ、周を並べて長くする（姿勢の移り変わりは同じ・20 秒まで）。頭から終わりまで繰り返して重ねる時は、重ねる動きの速さを 15% までの範囲で
 * 変えて、ちょうど整数回で収める（継ぎ目がつながる）。
 */
export function fitCompose(base: RigAnimation, over: RigAnimation, o: Pick<ComposeOptions, 'start' | 'repeat'>): ComposeFit {
  const p = base.duration, q = over.duration;
  if (!base.loop || !(p > 0) || !(q > 0) || base.family !== over.family) return { base, over, laps: 1 };
  const whole = o.repeat && o.start <= 0;
  const laps = (whole ? lapsFor(p, q) : null) ?? Math.max(1, Math.ceil((Math.max(0, o.start) + q) / p - 1e-6));
  const long = laps > 1 ? extendMotion(base, (laps - 0.5) * p) : base; // 切り上げで laps 周になる（上限に当たれば、入る周まで）
  const got = Math.max(1, Math.round(long.duration / p));
  if (!whole) return { base: long, over, laps: got };
  const { m, off } = timesIn(long.duration, q), len = long.duration / m;
  return { base: long, over: off <= STRETCH_MAX && Math.abs(len - q) > 1e-6 ? setDuration(over, len, 'scale') : over, laps: got };
}
/** 並べて長くした時の 1 行。 */
export const lapsText = (name: string, laps: number, duration: number): string => `「${name}」を ${laps} 周ぶん並べて、${seconds(duration)} 秒の動きになります`;

// ---- 音を敷く ------------------------------------------------------------------------------------

/** 秒の表示（小数 2 桁まで・終わりの 0 は出さない）。 */
export const seconds = (s: number): string => String(Math.round(s * 100) / 100);
/** 音が動きより長い時に、音に合わせて伸ばした動き（20 秒まで）。伸ばさなくてよければ null。繰り返す動きは周を並べる・1 回きりは終わりの姿勢のまま延ばす。 */
export function fitToSound(a: RigAnimation, sound: number): RigAnimation | null {
  if (!(sound > a.duration + 0.05) || a.duration >= MOTION_MAX_SECONDS) return null;
  const want = Math.min(MOTION_MAX_SECONDS, Math.ceil(sound * 100 - 1e-6) / 100);
  const next = a.loop ? extendMotion(a, want) : setDuration(a, want, 'trim');
  return next.duration > a.duration + 1e-6 ? next : null;
}
export const fitQuestion = (from: number, to: number): string => `動きの長さを音に合わせますか（${seconds(from)} 秒 → ${seconds(to)} 秒）`;
