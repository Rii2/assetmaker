// プリセットを書くための小さな道具。キーの時刻は秒に直して持つ（types.ts の Key）。
import type { BoneProp, BoneTrack, Ease, Key, MotionGroup, RigAnimation, RigFamily, RigView, SlotTrack, VariantTag } from '../types.ts';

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

export interface MakeOpts { group?: MotionGroup; family?: RigFamily; /** 一番低い点を地面にそろえる。 */ lock?: boolean }
export function make(id: string, name: string, views: readonly RigView[], duration: number, isLoop: boolean,
  tracks: BoneTrack[], slotTracks?: SlotTrack[], o: MakeOpts = {}): RigAnimation {
  const a: RigAnimation = { version: 1, id, name, family: o.family ?? 'humanoid', views, duration, loop: isLoop, builtin: true, tracks };
  if (slotTracks && slotTracks.length) a.slotTracks = slotTracks;
  if (o.group) a.group = o.group;
  if (o.lock) a.ground = 'lock';
  return a;
}

/** 同じ骨・同じ項目のトラックを 1 本にまとめる（同じキーの時刻の前提）。 */
export function derive(src: BoneTrack, bone: string, prop: BoneProp, f: (v: number) => number): BoneTrack {
  return { bone, prop, keys: src.keys.map((k) => ({ ...k, v: round(f(k.v)) })) };
}

// ---- 姿勢の並びで書く（演技・バトルなど、後から足した動き）------------------------------------------------

/** 1 コマの姿勢の書き方。数だけなら rot。書かない骨は、そのコマにはキーを打たない（前後のキーの間がつながる）。 */
export type PoseSpec = Readonly<Record<string, number | Partial<Readonly<Record<BoneProp, number>>>>>;
/** [秒, 姿勢, 次のキーまでの変わり方?]。 */
export type PoseKey = readonly [number, PoseSpec] | readonly [number, PoseSpec, Ease];
/** 出てくる全部の骨を基準へ戻す印（最初と最後のコマに使う）。 */
export const REST: PoseSpec = {};

/**
 * 姿勢の並びからトラックを作る。最初のコマに無い骨は、最初に基準のキーを打つ。REST（空）のコマは、出てくる全部の骨を基準にする。
 * loop なら、最後（長さの時刻）に最初と同じ値のキーを足す。1 回きりで戻る動きは、最後に [秒, REST] を書く。
 */
export function posed(duration: number, isLoop: boolean, keys: readonly PoseKey[]): BoneTrack[] {
  const props = new Map<string, { bone: string; prop: BoneProp }>();
  const valueOf = (s: PoseSpec, bone: string, prop: BoneProp): number | undefined => {
    const v = s[bone];
    if (v === undefined) return undefined;
    return typeof v === 'number' ? (prop === 'rot' ? v : undefined) : v[prop];
  };
  for (const [, s] of keys) {
    for (const [bone, v] of Object.entries(s)) {
      for (const prop of typeof v === 'number' ? ['rot' as BoneProp] : (Object.keys(v) as BoneProp[])) props.set(`${bone}.${prop}`, { bone, prop });
    }
  }
  const out: BoneTrack[] = [];
  for (const { bone, prop } of props.values()) {
    const list: Key[] = [];
    for (const [t, s, ease] of keys) {
      const v = Object.keys(s).length === 0 ? BASE[prop] : valueOf(s, bone, prop);
      if (v === undefined) continue;
      list.push(ease ? { t: round(t), v: round(v), ease } : { t: round(t), v: round(v) });
    }
    if (list[0].t > 0) list.unshift({ t: 0, v: isLoop ? list[0].v : BASE[prop] });
    if (isLoop && list[list.length - 1].t < duration) list.push({ t: duration, v: list[0].v });
    if (list.some((k) => k.v !== BASE[prop])) out.push({ bone, prop, keys: list });
  }
  return out;
}

/** 左（L）で書いた姿勢を左右対称にする（正面用: rot・tx は符号が逆）。中央の骨はそのまま。 */
export function sym(s: PoseSpec): PoseSpec {
  const out: Record<string, number | Partial<Record<BoneProp, number>>> = {};
  for (const [bone, v] of Object.entries(s)) {
    out[bone] = v;
    if (!bone.endsWith('L')) continue;
    const r = bone.slice(0, -1) + 'R';
    if (typeof v === 'number') out[r] = v === 0 ? 0 : -v;
    else out[r] = Object.fromEntries(Object.entries(v).map(([p, x]) => [p, (p === 'rot' || p === 'tx') && x !== 0 ? -x : x]));
  }
  return out;
}
/** 横向き・四足: 名前の L・R を付けない骨（'armUpper' など）を、両方に同じ値で入れる。far = 奥（L）の値に足す角度。 */
export function both(s: PoseSpec, far = 0): PoseSpec {
  const out: Record<string, number | Partial<Record<BoneProp, number>>> = {};
  for (const [bone, v] of Object.entries(s)) {
    if (!/^(armUpper|armLower|hand|legUpper|legLower|foot|ear)$/.test(bone)) { out[bone] = v; continue; }
    out[bone + 'R'] = v;
    out[bone + 'L'] = typeof v === 'number' ? v + (bone.endsWith('Upper') ? far : 0) : v;
  }
  return out;
}

const DEG = 180 / Math.PI;
/** 2 本の骨（長さ a・b）で点 (x, y) へ届かせる。角度は「まっすぐ下」から x の正の向きへ。bend = 途中の関節を出す側（+1 = x の負の側）。届かなければ伸ばし切る。 */
function twoBone(a: number, b: number, x: number, y: number, bend: 1 | -1): [upper: number, lower: number] {
  const d = Math.min(a + b - 1e-4, Math.max(Math.abs(a - b) + 1e-4, Math.hypot(x, y)));
  const dir = Math.atan2(x, y);
  const A = Math.acos(Math.min(1, Math.max(-1, (a * a + d * d - b * b) / (2 * a * d))));
  const up = dir - bend * A;
  const ex = Math.sin(up) * a; const ey = Math.cos(up) * a;
  const tx = Math.sin(dir) * d; const ty = Math.cos(dir) * d;
  const lo = Math.atan2(tx - ex, ty - ey);
  return [up * DEG, lo * DEG];
}
const near180 = (v: number): number => ((v + 540) % 360) - 180;

/** 人型の手足の長さ（腰 → 首の長さの比）。組み込みの素体の間の値。 */
const ARM_U = 0.58; const ARM_L = 0.53;
const LEG_U = 0.67; const LEG_L = 0.6;

/**
 * 正面・斜めの腕: 肩から見て、内側へ x・下へ y（腰 → 首の長さの比）の所へ手首を持っていく（左の腕の値。右は sym か flip で）。
 * elbow = 'out' はひじを外へ・'in' は内（下）へ出す（手を外へ広げるときは 'in' = ひじが下がった自然な形）。
 * k = 上腕の縮み。ひじを手前へ突き出して見せる（手を顔へ持っていくとき 0.4〜0.6）。前腕は縮みと傾きを打ち消した長さと角度にする。
 */
export function reach(x: number, y: number, elbow: 'out' | 'in' = 'out', k = 1): { armUpperL: { rot: number; sy: number }; armLowerL: { rot: number; sy: number } } {
  // 内側 = 角度の正。ひじを外へ = x の負の側
  const [u, l] = twoBone(ARM_U * k, ARM_L, x, y, elbow === 'out' ? 1 : -1);
  // 左の腕は、時計回り（正）が外。基準の姿勢で上腕 7 度・前腕 5 度だけ外へ開いている
  let up = -u - 7;
  if (up < -100) up += 360;
  const rel = ((l - u) * Math.PI) / 180;
  // 親が縦に k 倍なので、前腕の向きは (sin, k·cos) に傾いて長さも変わる。その逆を入れる
  const phi = Math.atan2(Math.sin(rel), Math.cos(rel) / k);
  const len = Math.hypot(Math.sin(phi), k * Math.cos(phi));
  // 前腕は、曲げる側へ続けて測る（180 度を越えても反対側へ回り込まない）
  let lo = near180(-phi * DEG + 2);
  if (elbow === 'out' && lo > 90) lo -= 360;
  if (elbow === 'in' && lo < -90) lo += 360;
  return { armUpperL: { rot: up, sy: k }, armLowerL: { rot: lo, sy: Math.min(1.6, 1 / len) } };
}
/** 左の値を右の値にする（正面用）。 */
export function flip(s: PoseSpec): PoseSpec {
  const all = sym(s);
  return Object.fromEntries(Object.entries(all).filter(([b]) => !b.endsWith('L')));
}

/** 横向きの腕: 肩から見て、前へ x・下へ y の所へ手首を持っていく。ひじは後ろ・下へ出る。side を付けて返す。 */
export function reachSide(side: 'L' | 'R', x: number, y: number): PoseSpec {
  const [u, l] = twoBone(ARM_U, ARM_L, x, y, 1);
  return { ['armUpper' + side]: -u, ['armLower' + side]: near180(-(l - u)) };
}
/**
 * 横向きの脚: 腰が (tx, ty) だけ動き rot だけ傾いたときに、足首を基準の位置から前へ x・上へ up の所に置く（ひざは前へ出る）。
 * keep = 足の裏を地面と平らに保つ強さ（1 = 平ら・0 = すねのまま）。pitch = 足先を上げる角度（負 = つま先が上がる）。
 */
export function stand(side: 'L' | 'R', o: { x?: number; up?: number; tx?: number; ty?: number; rot?: number; keep?: number; pitch?: number }): PoseSpec {
  const { x = 0, up = 0, tx = 0, ty = 0, rot = 0, keep = 1, pitch = 0 } = o;
  const rest = LEG_U + LEG_L - 0.012;
  const [u, l] = twoBone(LEG_U, LEG_L, x - tx, rest - up - ty, -1);
  const thigh = -u - rot; const knee = near180(u - l);
  return { ['legUpper' + side]: thigh, ['legLower' + side]: knee, ['foot' + side]: -keep * (thigh + knee + rot) + pitch };
}

/** 口の開け閉め（話す）。times = 開く時刻と閉じる時刻の並び [開, 閉, 開, 閉, …]。下あごも一緒に動かす（下あごの絵が無ければ何も起きない）。 */
export function mouthFlap(views: 'front' | 'side', duration: number, times: readonly number[], amount = 1): { tracks: BoneTrack[]; slotTracks: SlotTrack[] } {
  const tags: { t: number; tag: VariantTag | null }[] = [];
  const keys: Key[] = [];
  const open = (views === 'side' ? 13 : 0.035) * amount;
  const RAMP = 0.045;
  const put = (t: number, v: number): void => { const last = keys[keys.length - 1]; if (last && t <= last.t + 1e-6) last.v = v; else keys.push({ t: round(t), v: round(v), ease: 'linear' }); };
  if ((times[0] ?? 1) > 0) { tags.push({ t: 0, tag: null }); put(0, 0); }
  times.forEach((t, i) => {
    const o = i % 2 === 0;
    tags.push({ t: round(t), tag: o ? 'open' : null });
    if (t > 0) put(t, o ? 0 : open);
    put(Math.min(duration, t + RAMP), o ? open * (1 - 0.35 * ((i / 2) % 2)) : 0);
  });
  if (keys[keys.length - 1].t < duration) put(duration, keys[0].v);
  return { tracks: [{ bone: 'jaw', prop: views === 'side' ? 'rot' : 'ty', keys }], slotTracks: [{ slot: 'mouth', tags }] };
}

/** ずっと口を開けておく（喜ぶ・驚くなど）ときの下あご。 */
export function jawOpen(views: 'front' | 'side', keys: readonly Key[] | number): BoneTrack {
  return { bone: 'jaw', prop: views === 'side' ? 'rot' : 'ty', keys: typeof keys === 'number' ? [{ t: 0, v: keys }] : [...keys] };
}

/** トラックを足した写し（同じ骨・同じ項目が前にあれば、前の物を残す）。 */
export function withTracks(a: RigAnimation, extra: readonly BoneTrack[]): RigAnimation {
  const have = new Set(a.tracks.map((t) => `${t.bone}.${t.prop}`));
  return { ...a, tracks: [...a.tracks, ...extra.filter((t) => !have.has(`${t.bone}.${t.prop}`))] };
}

/** 同じ動きの別の形: 同じ骨・同じ項目のトラックと、同じスロットの行を替えた写し（id・名前・長さ・ほかの骨は元のまま）。 */
export function reshaped(a: RigAnimation, tracks: readonly BoneTrack[], slotTracks: readonly SlotTrack[]): RigAnimation {
  const slots = new Set(slotTracks.map((s) => s.slot));
  return { ...withTracks({ ...a, tracks: [...tracks] }, a.tracks), slotTracks: [...(a.slotTracks ?? []).filter((s) => !slots.has(s.slot)), ...slotTracks] };
}

/** 前腕と手のスロット（sides = 'L'・'R'・'LR'）。上げた手を頭より手前に描くときに使う。 */
export const handSlots = (sides: string): string[] => [...sides].flatMap((s) => ['armLower' + s, 'hand' + s]);
