// 通り道: スタジオで選んだ骨の関節が、動きの初めから終わりまでにたどる道（純粋。Node で試験する）。仕様は docs/assetmaker/pro-ui-spec.md §2.5。
import { sampleAnimation } from './anim.ts';
import { boneDef, unitOf } from './family.ts';
import { applyMat, mul, rotate, scale, translate } from './math.ts';
import { KEY_SNAP } from './pose-types.ts';
import { localMotions } from './skeleton.ts';
import { boneKeyTimes } from './stage-live.ts';
import { toScreen } from './stage-model.ts';
import type { ViewXform } from './stage-model.ts';
import type { BoneDef, Mat, RigAnimation, RigCharacter, RigTemplate, Vec2 } from './types.ts';

/** 通り道の 1 点（絵の座標）。key = そこにキーがある（大きい点）。 */
export interface TrailPoint { readonly t: number; readonly x: number; readonly y: number; readonly key: boolean }

/** 点を押したとみなす、画面での近さ（画素）。 */
export const TRAIL_HIT_R = 10;

/** 点を置く時刻: 0 から 1/24 秒ごとと、長さ。格子の外にあるキーの時刻も足す（大きい点が、キーのある所に正しく乗る）。 */
export function trailTimes(dur: number, keys: readonly number[]): { t: number; key: boolean }[] {
  if (!(dur > 0) || !Number.isFinite(dur)) return [];
  const n = Math.round(1 / KEY_SNAP);
  const out: { t: number; key: boolean }[] = [];
  for (let i = 0; i / n < dur - 1e-6; i++) out.push({ t: i / n, key: false });
  out.push({ t: dur, key: false });
  for (const k of keys) {
    if (!(k >= -1e-6 && k <= dur + 1e-6)) continue;
    const at = out.find((p) => Math.abs(p.t - k) <= 1e-6);
    if (at) at.key = true; else out.push({ t: k, key: true });
  }
  return out.sort((a, b) => a.t - b.t);
}

/** 足もとから bone までの骨（親が先）。 */
function lineTo(bone: string): readonly BoneDef[] {
  const out: BoneDef[] = [];
  for (let b = boneDef(bone); b; b = b.parent ? boneDef(b.parent) : null) out.unshift(b);
  return out;
}

/**
 * 骨 bone の関節の通り道。骨だけを解く（絵は作らない）。自動の動きと接地は掛けない（スタジオの姿勢と同じ）。
 * 動きを直している間は毎コマ引き直すので、bone とその先祖だけを読んで解く（20 秒の動きは 480 点。全部の骨を解くと、それだけで 1 コマを使い切る）。
 * 式も計算の順も solveBones と同じにして、値を 1 ビットも変えない（ずれると、点が関節の丸から外れて tests/rig-stage-pro.test.ts の「通り道」が落ちる）。
 */
export function trailOf(c: RigCharacter, t: RigTemplate, anim: RigAnimation, bone: string): TrailPoint[] {
  const joint = (id: string): Vec2 | undefined => c.joints[id] ?? t.joints[id];
  const tip = joint(bone);
  const line = lineTo(bone);
  if (!tip || !line.length) return [];
  const on = new Set(line.map((b) => b.id));
  const part: RigAnimation = { ...anim, tracks: anim.tracks.filter((tr) => on.has(tr.bone)), slotTracks: [] };
  // 動きに依らない所は 1 回だけ: 寄せの角度・長さの単位・親の関節から見た置き場所
  const still = localMotions(c, t, { bones: {}, slots: {} });
  const u = unitOf(c.joints);
  const seats = line.map((b): Mat => {
    const j = joint(b.id) ?? { x: 0, y: 0 };
    const pj = b.parent ? joint(b.parent) ?? { x: 0, y: 0 } : null;
    return pj ? translate(j.x - pj.x, j.y - pj.y) : translate(j.x, j.y);
  });
  const home = translate(-tip.x, -tip.y);
  return trailTimes(anim.duration, boneKeyTimes(anim, bone)).map(({ t: at, key }) => {
    const pose = sampleAnimation(part, at);
    let w: Mat = seats[0];
    for (let i = 0; i < line.length; i++) {
      const id = line[i].id;
      const p = pose.bones[id];
      const m = mul(seats[i], mul(translate((p?.tx ?? 0) * u, (p?.ty ?? 0) * u), mul(rotate((p?.rot ?? 0) + (still[id]?.rot ?? 0)), scale(p?.sx ?? 1, p?.sy ?? 1))));
      w = i ? mul(w, m) : m;
    }
    const q = applyMat(mul(w, home), tip);
    return { t: at, x: q.x, y: q.y, key };
  });
}

/** 通り道の控え。キャラクター・素体・動きの中身・骨のどれかが変わった時だけ計算し直す。 */
export function createTrail(): { get(c: RigCharacter, t: RigTemplate, anim: RigAnimation, bone: string): readonly TrailPoint[] } {
  let last: { c: RigCharacter; t: RigTemplate; anim: RigAnimation; bone: string; points: readonly TrailPoint[] } | null = null;
  return {
    get(c, t, anim, bone) {
      if (!last || last.c !== c || last.t !== t || last.anim !== anim || last.bone !== bone) last = { c, t, anim, bone, points: trailOf(c, t, anim, bone) };
      return last.points;
    },
  };
}

/**
 * 画面の点 (sx, sy) で押した通り道の点。無ければ null。
 * 止まっている間は何点も同じ所に重なるので、ほぼ同じ近さ（1.5 画素以内）なら、キーのある点 → 今の時刻 now に近い点の順に選ぶ。今の時刻の点は最後（押しても動かないため）。
 */
export function hitTrail(points: readonly TrailPoint[], v: ViewXform, sx: number, sy: number, now: number, hit = TRAIL_HIT_R): TrailPoint | null {
  const near: { p: TrailPoint; d: number }[] = [];
  for (const p of points) {
    const q = toScreen(v, p.x, p.y);
    const d = Math.hypot(q.x - sx, q.y - sy);
    if (d <= hit) near.push({ p, d });
  }
  if (!near.length) return null;
  const best = Math.min(...near.map((n) => n.d));
  const rank = (p: TrailPoint): number => {
    const away = Math.abs(p.t - now);
    return away <= 1e-6 ? 1e9 : (p.key ? 0 : 1e6) + away;
  };
  return near.filter((n) => n.d <= best + 1.5).reduce((a, b) => (rank(b.p) < rank(a.p) ? b : a)).p;
}
