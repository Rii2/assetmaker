// 顔の動きを描く物（DrawItem）へ掛ける。ステージも書き出しも skeleton.ts の solve からここを通るので、同じ絵になる。
// 顔の向きは、頭のパーツ全部を 1 つのなだらかなふくらみに乗せて回し、平らに戻す（Anime2.5DRig〔MIT〕の deformer.js の考え方。
// 顔の部品がばらばらに滑らない）。DOM も時刻も持たない。契約は docs/assetmaker/face-contract.md。
import { allSlots, boneOrder, pickAttachment, pickHolds, slotDef, unitOf, variantTag, wornAlts } from '../family.ts';
import { opaqueBox } from './box.ts';
import { eyeShape, eyeWarp } from './eye.ts';
import { BROW_RISE, BROW_TILT, LID_SHUT, faceAt, isRestFace } from './params.ts';
import type { FaceState } from './params.ts';
import { sampleAnimation } from '../anim.ts';
import { FACE_CONTROLS, REST_BONE } from '../types.ts';
import { applyMat, invert, mul, rotate, translate } from '../math.ts';
import { buildMesh, cellFor } from '../deform/mesh.ts';
import type { RGBAImage } from '../../core/types.ts';
import type { Attachment, BoneTrack, DrawItem, FramePose, Key, Mat, Rect, RestMesh, RigAnimation, RigCharacter, RigTemplate, SlotDef, SlotTrack, SwapKey, Vec2, VariantTag } from '../types.ts';

/** 向き 1 のときの角度（ラジアン）と、頭ごとずれる量（頭の幅・高さの半分の比）。 */
const YAW = 0.36; const PITCH = 0.3; const SLIDE_X = 0.05; const SLIDE_Y = 0.03;
/** ふくらみの高さ（頭の幅の半分の比）と、0 になる所（中心からの距離の 2 乗）。広く取って、輪郭の形を崩さない。 */
const DOME = 0.66; const REACH = 2.2;
/** 輪郭から手前・奥へ離れている量（頭の幅の半分の比）。 */
const DEPTH: Readonly<Record<string, number>> = {
  hairFront: 0.14, hairSideL: 0.02, hairSideR: 0.02, hairBack: -0.36, earL: -0.1, earR: -0.1, animalEarL: -0.08, animalEarR: -0.08, nose: 0.08, muzzle: 0.2, headAcc: 0.1,
};
const ON_MUZZLE: ReadonlySet<string> = new Set(['nose', 'mouth', 'jaw']);
const CROWN = 0.1; // 頭のてっぺんでは、前髪も後ろ髪も同じ面

const HEAD_BONES: ReadonlySet<string> = new Set(boneOrder().filter((b) => {
  for (let p: string | null = b.id; p; p = boneOrder().find((x) => x.id === p)?.parent ?? null) if (p === 'head') return true;
  return false;
}).map((b) => b.id));
const smooth = (v: number): number => { const t = Math.min(1, Math.max(0, v)); return t * t * (3 - 2 * t); };
const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;

const shown = (c: RigCharacter, slotId: string): Attachment | null => {
  const s = c.slots[slotId];
  return s && s.active >= 0 ? s.variants[s.active] ?? null : null;
};

export interface HeadShape { cx: number; cy: number; rx: number; ry: number; crown: number; neck: Vec2; chin: number }
const heads = new WeakMap<RigCharacter, HeadShape>();
/** 頭の形（キャンバスの座標）。頭の絵が無ければ関節から見積もる。 */
export function headShape(c: RigCharacter, t: RigTemplate): HeadShape {
  const hit = heads.get(c);
  if (hit) return hit;
  const joint = (id: string): Vec2 => c.joints[id] ?? t.joints[id] ?? { x: 0, y: 0 };
  const boxOf = (id: string): Rect | null => { const a = shown(c, id); const b = a && opaqueBox(a.image); return a && b ? { x: b.x + a.x, y: b.y + a.y, w: b.w, h: b.h } : null; };
  const u = unitOf(c.joints); const base = joint('head');
  const b = boxOf('head') ?? boxOf('face') ?? { x: base.x - u * 0.45, y: base.y - u * 1.05, w: u * 0.9, h: u * 1.1 };
  const eyes = (joint('eyeL').x + joint('eyeR').x) / 2;
  const mid = b.x + b.w / 2;
  let crown = b.y;
  for (const id of ['hairFront', 'hairBack']) { const q = boxOf(id); if (q) crown = Math.min(crown, q.y); }
  const v: HeadShape = {
    cx: c.view === 'quarter' ? lerp(mid, eyes, 0.6) : mid, cy: b.y + b.h / 2, rx: Math.max(4, b.w / 2), ry: Math.max(4, b.h / 2), crown, neck: joint('neck'), chin: b.y + b.h,
  };
  heads.set(c, v);
  return v;
}

type Field = (x: number, y: number) => [number, number];
/** 顔の向きで動く先（基準の姿勢の座標）。depth = 手前への離れ・hair = 垂れる物（あごより下は、付け根に付いて行くだけ）。 */
export function turnField(g: HeadShape, turnX: number, turnY: number, depth: number, hair: boolean): Field {
  const cy = Math.cos(turnX * YAW); const sy = Math.sin(turnX * YAW); const cp = Math.cos(turnY * PITCH); const sp = Math.sin(turnY * PITCH);
  const hang = g.chin - g.ry * 0.12;
  return (x, y) => {
    const yy = hair && y > hang ? hang : y;
    const X = x - g.cx; const Y = yy - g.cy; const u = X / g.rx; const v = Y / g.ry;
    const q = (u * u + (v > 0 ? 0.8 : 0.45) * v * v) / REACH; // あご先は、首とつながるので動きを抑える
    const r = q < 1 ? (1 - q) * (1 - q) : 0;
    let d = depth; let top = 1;
    if (hair) { const k = (y - g.crown) / g.ry; d = lerp(CROWN, depth, smooth(k * 0.85)); top = lerp(0.35, 1, smooth(k * 0.9)); }
    const z = (DOME * r + d) * g.rx * top;
    let px = g.cx + (X * (1 + cy)) / 2 + z * sy + turnX * SLIDE_X * g.rx;
    let py = g.cy + (Y * (1 + cp)) / 2 + z * sp + turnY * SLIDE_Y * g.ry;
    if (yy !== y) {
      const follow = 1 - 0.7 * smooth((y - hang) / (g.ry * 4));
      px = x + (px - x) * follow; py = y + (py - yy) * follow;
    }
    return [px, py];
  };
}

/** 向きを付けられるか（真横の絵には、顔の正面が描かれていない）。 */
export const canTurn = (c: Pick<RigCharacter, 'view'>): boolean => c.view !== 'side';

/** 顔の動かせる所。why = 動かせない訳（動かせるなら null）。 */
export interface FaceSupport { turn: string | null; gaze: string | null; lid: string | null; brow: string | null }
export function faceSupport(c: RigCharacter): FaceSupport {
  const eye = shown(c, 'eyeL') || shown(c, 'eyeR') ? null : '目のパーツがありません。② で「目」に絵を入れると動きます';
  return {
    turn: !canTurn(c) ? '真横の絵では使えません。スタジオで頭の骨を回すと、上下を向きます' : shown(c, 'head') || shown(c, 'face') ? null : '頭のパーツがありません',
    gaze: eye, lid: eye,
    brow: shown(c, 'browL') || shown(c, 'browR') ? null : 'まゆのパーツがありません。② で「眉」に絵を入れると動きます',
  };
}

const grids = new WeakMap<RGBAImage, { sig: string; grid: RestMesh | null }[]>();
function gridOf(att: Attachment, want: number, down: boolean): RestMesh | null {
  const cell = cellFor(att.image, want);
  const sig = `${att.x},${att.y},${cell},${down ? 1 : 0}`;
  const list = grids.get(att.image) ?? [];
  const hit = list.find((e) => e.sig === sig);
  if (hit) return hit.grid;
  // 目は、上の所（まつ毛）ほど後に描く = 手前
  const grid = buildMesh(att.image, att.x, att.y, cell, down ? (_x, y) => -y : () => 0);
  grids.set(att.image, [{ sig, grid }, ...list].slice(0, 4));
  return grid;
}

function lazy(grid: RestMesh, make: () => Float32Array): NonNullable<DrawItem['mesh']> {
  let ref: WeakRef<Float32Array> | null = null;
  return { grid, get xy(): Float32Array { const hit = ref?.deref(); if (hit) return hit; const v = make(); ref = new WeakRef(v); return v; } };
}

/** いつもの顔の、まゆの動き（基準の姿勢の中）。 */
function browMat(c: RigCharacter, t: RigTemplate, side: 'L' | 'R', f: FaceState): Mat | null {
  const rise = side === 'L' ? f.browL : f.browR;
  if (Math.abs(rise) < 1e-4 && Math.abs(f.browTilt) < 1e-4) return null;
  const j = c.joints[`brow${side}`] ?? t.joints[`brow${side}`] ?? { x: 0, y: 0 };
  return mul(translate(j.x, j.y - rise * BROW_RISE * headShape(c, t).ry), mul(rotate(f.browTilt * BROW_TILT * (side === 'L' ? 1 : -1)), translate(-j.x, -j.y)));
}

const depthOf = (c: RigCharacter, def: SlotDef): number =>
  (ON_MUZZLE.has(def.id) && shown(c, 'muzzle') ? DEPTH.muzzle : DEPTH[def.id] ?? (def.custom ? (def.bone === 'head' ? 0.06 : DEPTH[def.bone] ?? 0) : 0));
const isHair = (def: SlotDef): boolean => /^hair/.test(def.bone);

/** items に顔の動きを掛ける（書き換える）。描いたままの顔なら何もしない（画素が今までと同じ）。 */
export function faceItems(c: RigCharacter, t: RigTemplate, pose: FramePose, bones: Record<string, Mat>, items: DrawItem[]): void {
  const f = faceAt(c, pose);
  if (isRestFace(f)) return;
  const g = headShape(c, t);
  const turn = canTurn(c) && (Math.abs(f.turnX) > 1e-4 || Math.abs(f.turnY) > 1e-4);
  const D = bones.head; const Di = turn && D ? invert(D) : null;
  for (const it of items) {
    const def = slotDef(c, it.slot);
    if (!def) continue;
    if (def.bone === 'browL' || def.bone === 'browR') {
      const b = def.custom ? null : browMat(c, t, def.bone === 'browL' ? 'L' : 'R', f);
      if (b) it.m = mul(it.m, b);
    }
    // 目: 視線とまぶた（閉じた絵を出している間は掛けない）
    let local: Field | null = null;
    if ((def.id === 'eyeL' || def.id === 'eyeR') && variantTag(it.attachment.name) !== 'closed') {
      const lid = def.id === 'eyeL' ? f.lidL : f.lidR;
      const s = Math.abs(f.gazeX) > 1e-4 || Math.abs(f.gazeY) > 1e-4 || Math.abs(lid) > 1e-4 ? eyeShape(it.attachment.image) : null;
      if (s) { const w = eyeWarp(s, f.gazeX, f.gazeY, lid); const { x: ax, y: ay } = it.attachment; local = (x, y) => { const p = w(x - ax, y - ay); return [p[0] + ax, p[1] + ay]; }; }
    }
    const neck = turn && def.id === 'neck';
    const field = turn && (HEAD_BONES.has(def.bone) || neck) ? turnField(g, f.turnX, f.turnY, neck ? 0 : depthOf(c, def), isHair(def)) : null;
    if (!local && !field) continue;
    const old = it.mesh;
    const grid = old && !local ? old.grid : gridOf(it.attachment, local ? it.attachment.image.height / 26 : g.rx / 12, !!local);
    if (!grid) continue;
    const m = it.m;
    // 首は、付け根では動かず、あごの下で頭に付いて行く
    const neckTop = Math.min(g.chin, g.neck.y - 1);
    const share = (y: number): number => 0.9 * smooth((g.neck.y - y) / (g.neck.y - neckTop));
    const place = (x: number, y: number, k: number, base: Float32Array | null): [number, number] => {
      if (neck && field) {
        const p = field(x, y); const s = share(y);
        return at(m, x + (p[0] - x) * s, y + (p[1] - y) * s);
      }
      let q: [number, number];
      if (base) q = [base[k * 2], base[k * 2 + 1]];
      else { const p = local ? local(x, y) : [x, y]; q = at(m, p[0], p[1]); }
      if (!field || !Di || !D) return q;
      const r = at(Di, q[0], q[1]); const w = field(r[0], r[1]);
      return at(D, w[0], w[1]);
    };
    it.mesh = lazy(grid, () => {
      const base = old && !local ? old.xy : null;
      const n = grid.rest.length / 2; const xy = new Float32Array(n * 2);
      for (let k = 0; k < n; k++) { const p = place(grid.rest[k * 2], grid.rest[k * 2 + 1], k, base); xy[k * 2] = p[0]; xy[k * 2 + 1] = p[1]; }
      return xy;
    });
    // 網を扱えない描き手のための近似: 絵の真ん中のずれ
    const { image, x: ax, y: ay } = it.attachment;
    const mx = ax + image.width / 2; const my = ay + image.height / 2;
    const p0 = applyMat(m, { x: mx, y: my }); const p1 = neck || !field || !Di || !D ? null : field(...at(Di, p0.x, p0.y));
    if (p1 && D) { const e = at(D, p1[0], p1[1]); it.m = mul(translate(e[0] - p0.x, e[1] - p0.y), m); }
  }
}
const at = (m: Mat, x: number, y: number): [number, number] => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];

/** 顔の動きが掛かる標準の骨（部品のまま渡す形式で、硬い動きに直すときに使う）。 */
const PART_BONES: readonly string[] = ['eyeL', 'eyeR', 'browL', 'browR', 'mouth', 'jaw', 'earL', 'earR', 'hairFront', 'hairSideL', 'hairSideR', 'hairBack'];
/** 顔の動きを、骨のずれと伸び縮みに直した姿勢。網を持てない形式（DragonBones・Web）のための近似。 */
export function rigidFace(c: RigCharacter, t: RigTemplate, pose: FramePose): FramePose {
  const f = faceAt(c, pose);
  if (isRestFace(f)) return pose;
  const g = headShape(c, t); const u = unitOf(c.joints); const bones = { ...pose.bones }; const tags = { ...pose.slots };
  const turn = canTurn(c); const slots = allSlots(c);
  for (const id of PART_BONES) {
    const j = c.joints[id] ?? t.joints[id];
    const def = slots.find((s) => s.bone === id);
    if (!j || !def) continue;
    const b = { ...(bones[id] ?? { rot: 0, tx: 0, ty: 0, sx: 1, sy: 1 }) };
    if (turn) { const p = turnField(g, f.turnX, f.turnY, depthOf(c, def), isHair(def))(j.x, j.y); b.tx += (p[0] - j.x) / u; b.ty += (p[1] - j.y) / u; }
    if (id === 'eyeL' || id === 'eyeR') {
      const lid = id === 'eyeL' ? f.lidL : f.lidR; const a = shown(c, id);
      const w = a ? a.image.width : 0;
      b.tx += (f.gazeX * w * 0.05) / u; b.ty += (f.gazeY * w * 0.04) / u;
      // 名前で選んだ絵（「笑い目」など）が出ている間は、まぶたで絵を替えない（skeleton.ts の solve と同じ）
      const content = c.slots[id]; const owned = wornAlts(c.skins, id, content);
      const shut = lid >= LID_SHUT && !pickHolds(content, tags[id], owned) && content?.variants.some((v) => variantTag(v.name) === 'closed');
      if (shut && !tags[id]?.tag) tags[id] = { ...tags[id], tag: 'closed' };
      // つぶすかは、印ではなく、出ている絵で決める（faceItems と同じ）: 今の絵そのものが「閉じ」ならつぶさず、「閉じ」の絵の無い目は印があってもつぶす。何も出ていない時だけ、印で決める
      const art = pickAttachment(id, content, tags[id], owned);
      if (art ? variantTag(art.name) !== 'closed' : tags[id]?.tag !== 'closed') b.sy *= lid > 0 ? 1 - 0.88 * lid : 1 - 0.14 * lid;
    }
    if (id === 'browL' || id === 'browR') {
      b.ty -= ((id === 'browL' ? f.browL : f.browR) * BROW_RISE * g.ry) / u;
      b.rot += f.browTilt * BROW_TILT * (id === 'browL' ? 1 : -1);
    }
    bones[id] = b;
  }
  for (const id of ['faceTurn', 'gaze', 'lidL', 'lidR']) delete bones[id];
  return { ...pose, bones, slots: tags };
}

/** 網を持てない形式へ渡す動き。顔の動きがあれば、骨のキーへ焼き込む（1/15 秒ごと）。無ければ同じ物。 */
export function rigidFaceMotion(c: RigCharacter, t: RigTemplate, a: RigAnimation): RigAnimation {
  const ids: readonly string[] = FACE_CONTROLS.map((b) => b.id);
  if (!c.face && !a.tracks.some((x) => ids.includes(x.bone))) return a;
  const keep = new Set(PART_BONES);
  const n = Math.max(1, Math.ceil(a.duration * 15));
  const rows = Array.from({ length: n + 1 }, (_, i) => {
    const at = (a.duration * i) / n;
    // 繰り返す動きの最後は、最初と同じ
    return { at, pose: rigidFace(c, t, sampleAnimation(a, a.loop && i === n ? 0 : at)) };
  });
  const tracks: BoneTrack[] = a.tracks.filter((x) => !ids.includes(x.bone) && !keep.has(x.bone));
  for (const bone of PART_BONES) for (const prop of ['rot', 'tx', 'ty', 'sx', 'sy'] as const) {
    const rest = REST_BONE[prop];
    const keys = rows.map((r): Key => ({ t: r.at, v: Math.round((r.pose.bones[bone]?.[prop] ?? rest) * 1e5) / 1e5, ease: 'linear' }));
    if (keys.some((k) => Math.abs(k.v - rest) > 1e-5)) tracks.push({ bone, prop, keys });
  }
  // まぶたで閉じた目は、閉じた絵の印にする。ほかの指し方（名前・開き具合）は、元のまま写す
  const slotTracks: SlotTrack[] = [...(a.slotTracks ?? [])];
  for (const slot of ['eyeL', 'eyeR']) {
    const plain = sampleTags(a, slot);
    // 印だけでないキーがある行は、元のキーの時刻でも読む（1/15 秒の格子だけだと、名指しの切り替わりが遅れ、短い物は落ちる）
    const own = (a.slotTracks ?? []).flatMap((s) => (s.slot === slot ? s.tags ?? [] : []));
    const more = own.some((g) => g.pick !== undefined || g.shape !== undefined || g.level !== undefined)
      ? own.filter((g) => (!a.loop || g.t < a.duration) && !rows.some((r) => r.at === g.t)).map((g) => ({ at: g.t, pose: rigidFace(c, t, sampleAnimation(a, g.t)) })) : [];
    const list = more.length ? [...rows, ...more].sort((x, y) => x.at - y.at) : rows;
    if (!list.some((r) => r.pose.slots[slot]?.tag === 'closed' && plain(r.at) !== 'closed')) continue;
    const tags: SwapKey[] = [];
    for (const r of list) {
      const { tag = null, shape, level, pick } = r.pose.slots[slot] ?? {}; const last = tags[tags.length - 1];
      if (last && last.tag === tag && last.shape === shape && last.level === level && last.pick === pick) continue;
      tags.push({ t: r.at, tag, ...(shape !== undefined ? { shape } : {}), ...(level !== undefined ? { level } : {}), ...(pick !== undefined ? { pick } : {}) });
    }
    const i = slotTracks.findIndex((s) => s.slot === slot);
    if (i >= 0) slotTracks[i] = { ...slotTracks[i], tags }; else slotTracks.push({ slot, tags });
  }
  const flat: RigAnimation = { ...a, tracks, ...(slotTracks.length ? { slotTracks } : {}) };
  for (const slot of ['eyeL', 'eyeR']) holdLid(c, t, a, flat, slot, rows.map((r) => r.at));
  return flat;
}
/**
 * 「閉じ」の絵に替わる所と戻る所で、まぶたのつぶれ（目の sy）をつながない。閉じた絵はつぶさないので、直線でつなぐと、閉じる手前で目が開いて見え、開く手前で閉じた絵がつぶれる。
 * 絵が替わる時刻まで前の値で止めて、替わった所から次の値にする（その時刻にキーが無ければ足す）。flat の目の行は rigidFaceMotion が作った物なので、書き換えてよい。
 */
function holdLid(c: RigCharacter, t: RigTemplate, a: RigAnimation, flat: RigAnimation, slot: string, times: readonly number[]): void {
  const lid = slot === 'eyeL' ? 'lidL' : 'lidR';
  if (!c.face?.[lid] && !a.tracks.some((x) => x.bone === lid)) return; // まぶたを使わない目は、元のまま
  const made = flat.tracks.find((x) => x.bone === slot && x.prop === 'sy'); const content = c.slots[slot];
  if (!content?.variants.some((v) => variantTag(v.name) === 'closed')) return;
  // 格子（times）のどの時刻でも閉じていると、行が無い。格子の間だけ開く所があれば、最後に足す
  const line: BoneTrack = made ?? { bone: slot, prop: 'sy', keys: times.map((at): Key => ({ t: at, v: 1, ease: 'linear' })) };
  const owned = wornAlts(c.skins, slot, content);
  /** その指し方の間、まぶたの分だけつぶすか（rigidFace と同じ決まり）。 */
  const soft = (g?: SwapKey): boolean => {
    const named = pickHolds(content, g, owned) ? pickAttachment(slot, content, g, owned) : undefined;
    return named ? variantTag(named.name) !== 'closed' : g?.tag !== 'closed';
  };
  const own = (at: number): number => sampleAnimation(a, at).bones[slot]?.sy ?? 1;
  const tags = (flat.slotTracks ?? []).flatMap((s) => (s.slot === slot ? s.tags ?? [] : [])).filter((g) => !a.loop || g.t < a.duration - NEAR).sort((x, y) => x.t - y.t);
  const first = tags.find((g) => g.t <= 0);
  const marks: { at: number; g?: SwapKey }[] = tags.map((g) => ({ at: g.t, g }));
  if (a.loop) marks.push({ at: a.duration, g: first }); // 繰り返しの継ぎ目では、0 秒の絵へ戻る
  let was = soft(first);
  for (const { at, g } of marks) {
    const now = soft(g);
    if (now === was) continue;
    was = now;
    const i = line.keys.findIndex((k) => k.t > at - NEAR); const prev = line.keys[i - 1];
    if (!prev) continue;
    // つぶす絵に替わる時は、まぶたが深くても（印の終わりが格子の外で、閉じた絵に替わらない所）つぶした値にする
    const pose = sampleAnimation(a, at);
    const v = now ? rigidFace(c, t, { ...pose, slots: { ...pose.slots, [slot]: { tag: 'open' } } }).bones[slot]?.sy ?? 1 : own(at);
    if ([prev, { t: at, v }, line.keys[i]].every((k) => Math.abs(k.v - own(k.t)) <= 1e-5)) continue; // 前後のどこでも、まぶたでつぶれていない（値は跳ばない）
    line.keys.splice(i, line.keys[i].t < at + NEAR ? 1 : 0, { t: at, v: Math.round(v * 1e5) / 1e5, ease: 'linear' });
    prev.ease = 'step';
  }
  if (!made && line.keys.some((k) => Math.abs(k.v - 1) > 1e-5)) flat.tracks.push(line);
}
/** 同じ時刻と見る差（秒。書き出しの時刻は 1e-5 きざみ）。 */
const NEAR = 1e-5;
const sampleTags = (a: RigAnimation, slot: string) => (t: number): VariantTag | null => sampleAnimation(a, t).slots[slot]?.tag ?? null;
