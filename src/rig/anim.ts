// アニメーションの読み取り。キーの間は curve（自由な曲線）、無ければ ease（既定 inOut）。
import { bezierEase, CURVE_Y_MAX, CURVE_Y_MIN } from './curve.ts';
import { boneDef, isSlotKey } from './family.ts';
import { MOUTH_SHAPES, REST_BONE, RIG_FAMILIES, RIG_NAME_MAX } from './types.ts';
import type { BonePose, BoneProp, Ease, EaseCurve, FramePose, Key, RigAnimation, SlotPose, SwapKey } from './types.ts';

const PROPS: readonly BoneProp[] = ['rot', 'tx', 'ty', 'sx', 'sy'];
const EASES: readonly Ease[] = ['linear', 'in', 'out', 'inOut', 'step'];
const TAGS: readonly string[] = ['closed', 'open'];

function easeU(u: number, e: Ease): number {
  switch (e) {
    case 'linear': return u;
    case 'in': return u * u;
    case 'out': return 1 - (1 - u) * (1 - u);
    case 'step': return 0;
    default: return u * u * (3 - 2 * u);
  }
}

/** 倍率（sx・sy）を、曲線の行き過ぎで下げてよい所。0 を越えて負になると、その間だけ絵が裏返る。 */
export const SCALE_LOW = 0.01;

/**
 * keys（時刻の昇順）の time での値。端の外は端の値。
 * low を渡すと、両端の値がどちらも 0 より大きい区間では、曲線が行き過ぎても low（端の値がそれより小さければ端の値）より下げない。
 */
export function sampleKeys(keys: readonly Key[], time: number, low = -Infinity): number {
  const n = keys.length;
  if (n === 0) return 0;
  if (time <= keys[0].t) return keys[0].v;
  if (time >= keys[n - 1].t) return keys[n - 1].v;
  let i = 0;
  while (i < n - 2 && time >= keys[i + 1].t) i++;
  const a = keys[i];
  const b = keys[i + 1];
  const span = b.t - a.t;
  if (!(span > 0)) return b.v;
  if (a.curve) {
    const v = a.v + (b.v - a.v) * bezierEase(a.curve, (time - a.t) / span);
    return v < low && a.v > 0 && b.v > 0 ? Math.max(v, Math.min(low, a.v, b.v)) : v;
  }
  const e = a.ease ?? 'inOut';
  if (e === 'step') return a.v;
  return a.v + (b.v - a.v) * easeU((time - a.t) / span, e);
}

/** 差し替えのキーの指し方（印・形・開き具合・名前）を写す。前に入っていた物は、キーに無い項目も残さない。 */
function putWant(sp: SlotPose, g: SwapKey): void {
  sp.tag = g.tag;
  if (g.shape !== undefined) sp.shape = g.shape; else if (sp.shape !== undefined) delete sp.shape;
  if (g.level !== undefined) sp.level = g.level; else if (sp.level !== undefined) delete sp.level;
  if (g.pick !== undefined) sp.pick = g.pick; else if (sp.pick !== undefined) delete sp.pick;
}

/** loop は duration で折り返す・loop でなければ端で止める。 */
export function sampleAnimation(a: RigAnimation, t: number): FramePose {
  const d = a.duration > 0 ? a.duration : 0;
  let time = Number.isFinite(t) ? t : 0;
  if (d > 0) {
    if (a.loop) {
      // 正の時刻に d を足して引くと端数が落ちて、キーの時刻をわずかに下回る（step・タグ・描く順が 1 コマ遅れる）。負のときだけ足す
      time %= d;
      if (time < 0) time = (time + d) % d;
    }
    else time = Math.min(Math.max(time, 0), d);
  } else time = 0;
  const bones: Record<string, BonePose> = {};
  for (const tr of a.tracks) {
    if (!tr.keys.length) continue;
    const bp = bones[tr.bone] ?? (bones[tr.bone] = { ...REST_BONE });
    bp[tr.prop] = sampleKeys(tr.keys, time, tr.prop === 'sx' || tr.prop === 'sy' ? SCALE_LOW : undefined);
  }
  const slots: Record<string, SlotPose> = {};
  for (const st of a.slotTracks ?? []) {
    const sp = slots[st.slot] ?? (slots[st.slot] = {});
    if (st.alpha && st.alpha.length) sp.alpha = Math.min(1, Math.max(0, sampleKeys(st.alpha, time)));
    if (st.z && st.z.length) {
      let cur: { t: number; z: number } | null = null;
      for (const g of st.z) if (g.t <= time && (!cur || g.t >= cur.t)) cur = g;
      if (cur) sp.z = cur.z;
    }
    if (st.tags && st.tags.length) {
      let cur: SwapKey | null = null;
      for (const g of st.tags) if (g.t <= time && (!cur || g.t >= cur.t)) cur = g;
      if (cur) putWant(sp, cur);
    }
  }
  const pose: FramePose = { bones, slots };
  if (a.ground === 'lock') pose.ground = true;
  return pose;
}

/**
 * コマ数。繰り返す物は round(長さ × fps)（最後のコマの次が最初のコマに等間隔で続く）。
 * 1 回きりは、最後のコマの時刻が必ず長さになる数（floor(長さ × fps) + 1・最後が長さの手前なら 1 コマ足す）。
 */
export function frameCount(a: RigAnimation, fps: number): number {
  if (a.loop) return Math.max(1, Math.round(a.duration * fps));
  const n = Math.floor(a.duration * fps + 1e-6) + 1;
  return (n - 1) / fps < a.duration - 1e-6 ? n + 1 : n;
}

/** i コマ目の時刻（秒）。繰り返す物は i × 長さ / n・1 回きりは i / fps で、最後のコマだけ長さ。 */
export function frameTime(a: RigAnimation, fps: number, i: number): number {
  const n = frameCount(a, fps);
  if (a.loop) return (i * a.duration) / n;
  return i >= n - 1 ? Math.max(0, a.duration) : i / fps;
}

/** 書き出しのコマの絵を読む時刻に足す秒（動画の側の pose-track.ts と同じ）。 */
const NUDGE = 1e-6;
/**
 * 書き出しのコマの絵を読むための写し。コマの頭ちょうどに在る絵の替わり（口・目・重なり順・step のキー）が、割り算の端数で 1 コマ遅れるのを防ぐ。
 * 時刻のほうに足すと骨の値もわずかに動くので、コマの時刻と同じ所（前後 NUDGE 以内）に在る替わりだけを、NUDGE だけ早める。そういう替わりが無ければ、渡した物をそのまま返す。
 */
export function readAhead(a: RigAnimation, fps: number): RigAnimation {
  const n = frameCount(a, fps); let moved = false;
  const due = (t: number): boolean => {
    const i = a.loop ? Math.round((t * n) / a.duration) : t >= a.duration ? n - 1 : Math.round(t * fps);
    const hit = t > 0 && Math.abs(t - frameTime(a, fps, i)) <= NUDGE; // 折り返しの足し引きでも端数が落ちるので、ごくわずかに前の物も
    if (hit) moved = true;
    return hit;
  };
  const swaps = <T extends { t: number }>(keys: readonly T[]): T[] => keys.map((k, i) => (due(k.t) ? { ...k, t: Math.max(k.t - NUDGE, keys[i - 1]?.t ?? 0) } : k));
  // step の後のキーは、同じ値を先に置くだけ（そのキーから先のなめらかな動きは変えない）
  const steps = (keys: readonly Key[]): Key[] => keys.flatMap((k, i) => {
    const p = keys[i - 1];
    return p?.ease === 'step' && !p.curve && k.t - NUDGE > p.t && due(k.t) ? [{ t: k.t - NUDGE, v: k.v, ease: 'step' as const }, k] : [k];
  });
  const tracks = a.tracks.map((tr) => ({ ...tr, keys: steps(tr.keys) }));
  const slotTracks = a.slotTracks?.map((s) => ({ ...s, ...(s.alpha && { alpha: steps(s.alpha) }), ...(s.z && { z: swaps(s.z) }), ...(s.tags && { tags: swaps(s.tags) }) }));
  return moved ? { ...a, tracks, ...(slotTracks && { slotTracks }) } : a;
}

/** 曲線の問題（無ければ null）。 */
function curveProblem(c: EaseCurve): string | null {
  if (!Array.isArray(c) || c.length !== 4 || !c.every((x) => Number.isFinite(x))) return '曲線が 4 つの数ではありません';
  return [c[0], c[2]].every((x) => x >= 0 && x <= 1) && [c[1], c[3]].every((y) => y >= CURVE_Y_MIN && y <= CURVE_Y_MAX) ? null : `曲線 ${c.join(', ')} が範囲外です`;
}

function checkKeys(label: string, keys: readonly Key[], duration: number, loop: boolean, out: string[], range?: [number, number]): void {
  if (!keys.length) { out.push(`${label}: キーがありません`); return; }
  let prev = -Infinity;
  for (const k of keys) {
    if (!Number.isFinite(k.t) || !Number.isFinite(k.v)) { out.push(`${label}: 数でない値があります`); return; }
    if (k.t < 0 || k.t > duration + 1e-9) out.push(`${label}: 時刻 ${k.t} が長さの外です`);
    if (k.t <= prev) out.push(`${label}: 時刻が昇順ではありません（${k.t}）`);
    if (k.ease !== undefined && !EASES.includes(k.ease)) out.push(`${label}: 知らない ease「${k.ease}」`);
    const bent = k.curve !== undefined ? curveProblem(k.curve) : null;
    if (bent) out.push(`${label}: ${bent}`);
    if (range && (k.v < range[0] || k.v > range[1])) out.push(`${label}: 値 ${k.v} が範囲外です`);
    prev = k.t;
  }
  if (loop && keys.length > 1 && Math.abs(keys[0].v - keys[keys.length - 1].v) > 1e-6) out.push(`${label}: 繰り返すのに最初と最後の値が違います`);
}

/** 問題の文の一覧（空 = 良い）。 */
export function validateAnimation(a: RigAnimation): string[] {
  const out: string[] = [];
  if (!a.id) out.push('id が空です');
  if (!a.name) out.push('名前が空です');
  if (!RIG_FAMILIES.includes(a.family)) out.push(`知らない骨格「${String(a.family)}」`);
  if (!a.views || !a.views.length) out.push('使える向きがありません');
  if (!(Number.isFinite(a.duration) && a.duration > 0)) out.push('長さが 0 以下です');
  if (a.ground !== undefined && a.ground !== 'lock') out.push(`知らない ground「${String(a.ground)}」`);
  const dur = Number.isFinite(a.duration) ? a.duration : 0;
  const seen = new Set<string>();
  for (const tr of a.tracks) {
    const label = `${tr.bone}.${tr.prop}`;
    if (!boneDef(tr.bone)) { out.push(`${label}: 骨「${tr.bone}」がありません`); continue; }
    if (!PROPS.includes(tr.prop)) { out.push(`${label}: 知らない項目`); continue; }
    if (seen.has(label)) out.push(`${label}: 同じトラックが 2 つあります`);
    seen.add(label);
    checkKeys(label, tr.keys, dur, a.loop, out);
    if ((tr.prop === 'sx' || tr.prop === 'sy') && tr.keys.some((k) => !(k.v > 0))) out.push(`${label}: 倍率が 0 以下です`);
  }
  for (const st of a.slotTracks ?? []) {
    const label = `slot ${st.slot}`;
    if (!isSlotKey(st.slot)) { out.push(`${label}: スロットがありません`); continue; }
    if (st.alpha) checkKeys(`${label}.alpha`, st.alpha, dur, a.loop, out, [0, 1]);
    let prevZ = -Infinity;
    for (const g of st.z ?? []) {
      if (!Number.isFinite(g.t) || !Number.isFinite(g.z)) { out.push(`${label}.z: 数でない値があります`); continue; }
      if (g.t < 0 || g.t > dur + 1e-9) out.push(`${label}.z: 時刻 ${g.t} が長さの外です`);
      if (g.t <= prevZ) out.push(`${label}.z: 時刻が昇順ではありません（${g.t}）`);
      prevZ = g.t;
    }
    for (const g of st.tags ?? []) {
      if (!Number.isFinite(g.t) || g.t < 0 || g.t > dur + 1e-9) out.push(`${label}.tags: 時刻 ${g.t} が長さの外です`);
      if (g.tag !== null && !TAGS.includes(g.tag)) out.push(`${label}.tags: 知らない印「${String(g.tag)}」`);
      if (g.shape !== undefined && !MOUTH_SHAPES.includes(g.shape)) out.push(`${label}.tags: 知らない口の形「${String(g.shape)}」`);
      else if (g.shape !== undefined && st.slot !== 'mouth') out.push(`${label}.tags: 口の形は「口」だけで使えます`);
      if (g.level !== undefined && !(Number.isFinite(g.level) && g.level >= 0 && g.level <= 1)) out.push(`${label}.tags: 開き具合 ${g.level} が範囲外です`);
      if (g.pick !== undefined && g.pick !== null && !(typeof g.pick === 'string' && g.pick !== '' && g.pick.length <= RIG_NAME_MAX)) out.push(`${label}.tags: 絵の名前が ${RIG_NAME_MAX} 字までの文字ではありません`);
    }
  }
  for (const e of a.events ?? []) {
    if (!Number.isFinite(e.t) || e.t < 0 || e.t > dur + 1e-9) out.push(`events: 時刻 ${e.t} が長さの外です`);
    if (typeof e.name !== 'string' || !e.name.trim()) out.push('events: 名前が空です');
  }
  return out;
}
