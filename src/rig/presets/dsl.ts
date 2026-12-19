// プリセットを書くための小さな道具。キーの時刻は秒に直して持つ（types.ts の Key）。
import type { BoneProp, BoneTrack, Ease, Key, RigAnimation, RigView, SlotTrack, VariantTag } from '../types.ts';

/** 脚の長さ ÷ 腰から首の長さ（標準 1.39・SD 1.68 の間）。腰が下がった分だけ脚を縮めて足を地面に残す計算に使う。 */
export const LEG_RATIO = 1.5;
/** 1 回きりのアニメーションで、最後のキーを置く位置（長さに対する割合）。最後のコマの時刻は必ず長さ（anim.ts の frameTime）なので、基準へ戻る物は最後のコマで基準に一致する。残りの時間は基準のまま。 */
export const ONCE_END = 0.8;

/**
 * 描く順（z）の目安。スロットの既定の z は並びの番号 × 10（types.ts の HUMANOID_SLOTS）:
 *   後ろ髪 10・脚 40〜90・首 100・腰 110・胴体 120・スカート 130・上腕（左）150・前腕（左）160・手（左）170
 *   ・上腕（右）190・前腕（右）200・手（右）210・頭 250・顔 260・口 270・目 290/300・眉 310/320・横髪 330/340・前髪 350・頭の飾り 360。
 * 動きの中で足す「足し分」: 手を全部の絵より前に出す = Z_FRONT（+400）。頭・顔・口の前だけなら手（左 170・右 210）に +100 以上、
 * 目・眉・横髪・前髪の前までなら +200 以上。後ろへ回すなら負の値（-200 で胴の後ろ）。同じ z の絵は既定の並びのまま。
 */
export const Z_FRONT = 400;

export const deg = (d: number): number => (d * Math.PI) / 180;
export const TAU = Math.PI * 2;

/** 点 [進み 0..1, 値, ease?]。 */
export type Pt = readonly [number, number] | readonly [number, number, Ease];

/** 繰り返し: 位相 0..1 の関数を等間隔に写す（最後のキー = 最初のキー）。 */
export function loop(bone: string, prop: BoneProp, duration: number, fn: (p: number) => number, n = 24): BoneTrack {
  const keys: Key[] = [];
  for (let i = 0; i < n; i++) keys.push({ t: (duration * i) / n, v: round(fn(i / n)), ease: 'linear' });
  keys.push({ t: duration, v: keys[0].v });
  return { bone, prop, keys };
}

const round = (v: number): number => Math.round(v * 1e5) / 1e5;
const BASE: Record<BoneProp, number> = { rot: 0, tx: 0, ty: 0, sx: 1, sy: 1 };

/**
 * 1 回きり: 点の「進み」は 0..1（= 長さの 0..ONCE_END に写す）。最初に基準・最後に基準のキーを足す
 * （最初の点が 0・最後の点が 1 ならそれを使う）。残りの時間は基準のまま。
 */
export function once(bone: string, prop: BoneProp, duration: number, pts: readonly Pt[], opt?: { hold?: boolean }): BoneTrack {
  const list: Pt[] = [...pts];
  if (list[0][0] > 0) list.unshift([0, BASE[prop]]);
  if (!opt?.hold && list[list.length - 1][0] < 1) list.push([1, BASE[prop]]);
  const keys: Key[] = list.map((p) => {
    const k: Key = { t: round(p[0] * ONCE_END * duration), v: round(p[1]) };
    if (p[2]) k.ease = p[2];
    return k;
  });
  return { bone, prop, keys };
}

/** 1 回きりの印（目・口）。from〜to（進み）の間だけ tag・その後は元へ。 */
export function tagSpan(slot: string, duration: number, tag: VariantTag, from: number, to: number | null): SlotTrack {
  const tags: { t: number; tag: VariantTag | null }[] = [{ t: round(from * ONCE_END * duration), tag }];
  if (to !== null) tags.push({ t: round(to * ONCE_END * duration), tag: null });
  return { slot, tags };
}

/** 描く順の足し分のキー。[[秒, 足し分], …]（補間しない・前のキーの値が次のキーまで続く）。例: zAt('handL', [[0, 0], [0.3, Z_FRONT], [0.9, 0]])。 */
export function zAt(slot: string, pts: readonly (readonly [number, number])[]): SlotTrack {
  return { slot, z: pts.map(([t, z]) => ({ t, z })) };
}

/** 1 回きりの印の z 版。from〜to（進み 0..1）の間だけ足し分 z・その後は 0（to が null ならそのまま）。 */
export function zSpan(slot: string, duration: number, z: number, from: number, to: number | null): SlotTrack {
  const keys: { t: number; z: number }[] = [{ t: 0, z: 0 }, { t: round(from * ONCE_END * duration), z }];
  if (to !== null) keys.push({ t: round(to * ONCE_END * duration), z: 0 });
  return { slot, z: keys.filter((k, i) => i === 0 || k.t > keys[i - 1].t) };
}

/** 繰り返す間ずっと tag（最初から）。 */
export function tagAlways(slot: string, tag: VariantTag): SlotTrack {
  return { slot, tags: [{ t: 0, tag }] };
}

export function make(id: string, name: string, views: readonly RigView[], duration: number, isLoop: boolean,
  tracks: BoneTrack[], slotTracks?: SlotTrack[]): RigAnimation {
  const a: RigAnimation = { version: 1, id, name, family: 'humanoid', views, duration, loop: isLoop, builtin: true, tracks };
  if (slotTracks && slotTracks.length) a.slotTracks = slotTracks;
  return a;
}

/** 同じ骨・同じ項目のトラックを 1 本にまとめる（同じキーの時刻の前提）。 */
export function derive(src: BoneTrack, bone: string, prop: BoneProp, f: (v: number) => number): BoneTrack {
  return { bone, prop, keys: src.keys.map((k) => ({ ...k, v: round(f(k.v)) })) };
}
