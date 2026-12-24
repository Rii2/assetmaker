// Web ゲーム用の書き出し（*.amrig.json + ページの PNG + 再生プログラム + 試すページ）。形式は docs/assetmaker/game-contract.md。
// 動きはコマに焼かず、骨のキーのまま渡す（容量が小さい・なめらか・動きを混ぜられる・髪や服はゲームの中で揺れる）。
import { boneOrder, mouthName, slotKey, slotLabel, slotsBackToFront, slotZ, unitOf, wornAlts } from '../family.ts';
import { angleOf, normDeg } from '../math.ts';
import { applySkin } from '../character.ts';
import { bakeFrames } from '../auto.ts';
import { itemsBounds } from '../raster.ts';
import { opaqueHull, solve, solveBones } from '../skeleton.ts';
import { sampleAnimation } from '../anim.ts';
import { rigidFaceMotion } from '../face/warp.ts';
import type { Attachment, BoneDef, Key, RigAnimation, RigCharacter, RigExportJob, RigTemplate, Rect, SwapKey, VariantTag, Vec2 } from '../types.ts';
import type { RigDoc, RigDocBone, RigDocImage, RigDocMotion, RigDocSlot, RigKey, RigTagKey } from '../web/amrig-player.js';
import { EDGE, namesImage, swapKeys, tagOf, TAGS, wearLook } from './look.ts';
import type { Atlas, Look, LookSlot } from './look.ts';
import { motionLabels } from './names.ts';

export const WEB_FORMAT = 'assetmaker-rig';
export const WEB_VERSION = 1;

const rnd = (v: number, d = 4): number => { const k = 10 ** d; const r = Math.round(v * k) / k; return r === 0 ? 0 : r; };

/** 基準の姿勢の寄せ（poseMatch）を、骨ごとの「いつも足す角度」にする。skeleton.ts の alignAngles と同じ値を、解いた行列から読む。 */
export function restRotation(c: RigCharacter, t: RigTemplate): Record<string, number> {
  const mats = solveBones(c, t, { bones: {}, slots: {} });
  const out: Record<string, number> = {};
  const deg = (id: string): number => angleOf({ x: 0, y: 0 }, { x: mats[id][0], y: mats[id][1] });
  for (const b of boneOrder()) out[b.id] = normDeg(deg(b.id) - (b.parent ? deg(b.parent) : 0));
  return out;
}

const REST: Record<string, number> = { rot: 0, tx: 0, ty: 0, sx: 1, sy: 1 };
function keysOf(keys: readonly Key[]): RigKey[] {
  return keys.map((k): RigKey => (k.curve ? [rnd(k.t, 5), rnd(k.v, 5), [...k.curve] as [number, number, number, number]]
    : k.ease && k.ease !== 'inOut' ? [rnd(k.t, 5), rnd(k.v, 5), k.ease] : [rnd(k.t, 5), rnd(k.v, 5)]));
}
/** 差し替えのキー → [t, tag, shape, level, pick]。後ろの省略できる物は省く（pick の false = 何も出さない・無し = 決めない）。 */
export function tagKeyOf(g: SwapKey): RigTagKey {
  const out: unknown[] = [rnd(g.t, 5), g.tag, g.shape ?? null, g.level === undefined ? null : rnd(g.level, 3)];
  if (g.pick !== undefined) out.push(g.pick === null ? false : g.pick);
  else while (out.length > 2 && out[out.length - 1] === null) out.pop();
  return out as RigTagKey;
}
/** ずっと同じ値のトラックは 1 つのキーに・ずっと基準のままなら落とす（null）。 */
function slim(keys: RigKey[], base: number): RigKey[] | null {
  if (keys.length === 0) return null;
  if (keys.every((k) => k[1] === keys[0][1])) return keys[0][1] === base ? null : [[0, keys[0][1]]];
  return keys;
}

// ---- 合図 ------------------------------------------------------------------------------------

const FEET = ['footL', 'footR'];
const ENDS = ['handL', 'handR', 'footL', 'footR'];

/**
 * 動きから読む合図。付けた合図（RigAnimation.events）があれば、それだけを使う。
 *   step = 足が地面に着いた（歩き・走りなど、足が上がって下りる動き）・land = 両足がいっしょに着いた（ジャンプ）
 *   hit  = 攻撃の振り抜き（id に attack を含む動きで、手足の先がいちばん速い時刻）
 */
export function motionEvents(c: RigCharacter, t: RigTemplate, a: RigAnimation): { t: number; name: string }[] {
  const end = rnd(a.duration, 5); // 書き出す長さ。丸めで合図が終わりの外へ出ないように
  if (a.events) return a.events.filter((e) => e.t >= 0 && e.t <= a.duration && e.name).map((e) => ({ t: Math.min(rnd(e.t, 4), end), name: e.name })).sort((x, y) => x.t - y.t);
  const n = Math.max(8, Math.round(a.duration * 60));
  const u = unitOf(c.joints);
  const pos: Record<string, Vec2[]> = {};
  for (const id of ENDS) pos[id] = [];
  for (let i = 0; i <= n; i++) {
    const m = solveBones(c, t, sampleAnimation({ ...a, loop: false }, (a.duration * i) / n));
    for (const id of ENDS) {
      const j = c.joints[id] ?? t.joints[id];
      if (j) pos[id].push({ x: m[id][0] * j.x + m[id][2] * j.y + m[id][4], y: m[id][1] * j.x + m[id][3] * j.y + m[id][5] });
    }
  }
  const out: { t: number; name: string }[] = [];
  const time = (i: number): number => Math.min(rnd((a.duration * i) / n, 4), end);
  const down: number[] = [];
  for (const id of FEET) {
    const ys = pos[id].map((p) => p.y);
    if (ys.length === 0) continue;
    const low = Math.max(...ys), range = low - Math.min(...ys);
    if (range < u * 0.06) continue;
    // 「はっきり上がった」（範囲の 4 割）足が、「地面の高さ」（1 割）へ戻った時刻。間の小さな揺れは数えない
    const lifted = low - range * 0.4, near = low - range * 0.1;
    // 繰り返す動きは、前の周の終わりの状態から始める
    let up = a.loop && ys.some((y) => y < lifted) ? (() => { for (let i = n; i >= 0; i--) { if (ys[i] >= near) return false; if (ys[i] < lifted) return true; } return false; })() : false;
    const hits = new Set<number>();
    for (let i = a.loop ? 0 : 1; i <= n; i++) {
      if (ys[i] < lifted) up = true;
      else if (up && ys[i] >= near) { up = false; hits.add(a.loop && i === n ? 0 : i); }
    }
    down.push(...hits);
  }
  down.sort((x, y) => x - y);
  if (!a.ground) for (let k = 0; k < down.length; k++) {
    const both = k + 1 < down.length && down[k + 1] - down[k] <= 2;
    out.push({ t: time(down[k]), name: both ? 'land' : 'step' });
    if (both) k++;
  }
  if (/attack/i.test(a.id) || /attack/i.test(a.baseId ?? '')) { // 複製して作った攻撃（id は別）も、当たりを持つ
    let best = 0, at = 0;
    for (const id of ENDS) for (let i = 1; i < pos[id].length; i++) {
      const d = Math.hypot(pos[id][i].x - pos[id][i - 1].x, pos[id][i].y - pos[id][i - 1].y);
      if (d > best) { best = d; at = i; }
    }
    if (best > 0) out.push({ t: time(at), name: 'hit' });
  }
  return out.sort((x, y) => x.t - y.t);
}

/**
 * いつもの顔が半目・見開きのキャラクターか、まぶたを動かす動きの、目の sy の内訳（lid = まぶたの分・sy = それを除いた、動きの分。ずっと 1 なら省く）。どちらでもなければ空。
 * 「閉じ」の絵には、まぶたの分を掛けない（faceItems と同じ）。自動のまばたき・混ぜ・着せ替えで出る絵は player にしか分からないので、内訳を渡して掛け分ける。
 */
function lidRows(c: RigCharacter, t: RigTemplate, a: RigAnimation, bones: RigDocMotion['bones']): NonNullable<RigDocMotion['lids']> {
  const out: NonNullable<RigDocMotion['lids']> = {};
  if (!c.face?.lidL && !c.face?.lidR) {
    // ふつうの顔: 焼き込んだ目の sy が、そのまま、まぶたの分（開いた絵の見え方は変わらない）。目を自分でも伸び縮みさせる動きは、分けられないので付けない
    for (const [eye, lid] of [['eyeL', 'lidL'], ['eyeR', 'lidR']]) {
      const row = bones[eye]?.sy;
      if (row && a.tracks.some((x) => x.bone === lid && x.keys.some((k) => k.v !== 0)) && !a.tracks.some((x) => x.bone === eye && x.prop === 'sy')) out[eye] = { lid: row };
    }
    return out;
  }
  // まぶただけの動き（目は「開き」の印のまま）を、いつもの焼き込みに通して読む
  const none = { variants: [], active: 0 }; // 目の絵は外して読む（着ている絵そのものが「閉じ」でも、まぶたの分を落とさない）
  const lids = rigidFaceMotion({ ...c, slots: { ...c.slots, eyeL: none, eyeR: none } }, t, { ...a, tracks: a.tracks.filter((x) => x.bone === 'lidL' || x.bone === 'lidR'), slotTracks: ['eyeL', 'eyeR'].map((slot) => ({ slot, tags: [{ t: 0, tag: 'open' as const }] })) });
  for (const eye of ['eyeL', 'eyeR']) {
    const read = (x: RigAnimation): RigKey[] | null => slim(keysOf(x.tracks.find((k) => k.bone === eye && k.prop === 'sy')?.keys ?? []), 1);
    const lid = read(lids), sy = lid && read(a);
    if (lid) out[eye] = { lid, ...(sy ? { sy } : {}) };
  }
  return out;
}

/** a = 顔の動きを骨のキーに直した物・src = 直す前の物。 */
function motionDoc(c: RigCharacter, t: RigTemplate, a: RigAnimation, src: RigAnimation, id: string, boneIds: ReadonlySet<string>, targets: ReadonlyMap<string, readonly string[]>): RigDocMotion {
  const bones: RigDocMotion['bones'] = {};
  for (const tr of a.tracks) {
    if (!boneIds.has(tr.bone)) continue;
    const keys = slim(keysOf(tr.keys), REST[tr.prop]);
    if (keys) (bones[tr.bone] ??= {})[tr.prop] = keys;
  }
  const lids = lidRows(c, t, src, bones);
  const slots: NonNullable<RigDocMotion['slots']> = {};
  const own = new Set((a.slotTracks ?? []).map((s) => s.slot));
  for (const s of a.slotTracks ?? []) {
    // 「@ 名前」の行は、その名前のパーツのスロットへ直して渡す（id の行があるスロットには入れない）
    const to = (targets.get(s.slot) ?? []).filter((k) => k === s.slot || !own.has(k));
    if (to.length === 0) continue;
    const o: NonNullable<RigDocMotion['slots']>[string] = {};
    const alpha = s.alpha?.length ? slim(keysOf(s.alpha), 1) : null;
    if (alpha) o.alpha = alpha;
    if (s.tags?.length) o.tag = [...s.tags].sort((x, y) => x.t - y.t).map(tagKeyOf);
    if (s.z?.length) o.z = [...s.z].sort((x, y) => x.t - y.t).map((g) => [rnd(g.t, 5), g.z]);
    if (Object.keys(o).length) for (const k of to) slots[k] = { ...slots[k], ...o }; // 同じスロットの行が 2 本に分かれていても、項目ごとに合わせる（sampleAnimation と同じ）
  }
  const events = motionEvents(c, t, a);
  return {
    id, name: a.name, duration: rnd(a.duration, 5), loop: a.loop, ...(a.ground === 'lock' ? { ground: true } : {}),
    bones, ...(Object.keys(lids).length ? { lids } : {}), ...(Object.keys(slots).length ? { slots } : {}), ...(events.length ? { events } : {}),
  };
}

// ---- 凸包 ------------------------------------------------------------------------------------

/** 凸包の頂点を、形が 0.1 画素より変わらない範囲で減らす。 */
function thinHull(h: readonly (readonly [number, number])[]): (readonly [number, number])[] {
  let pts = [...h];
  for (let again = true; again && pts.length > 8;) {
    again = false;
    const next: (readonly [number, number])[] = [];
    for (let i = 0; i < pts.length; i++) {
      const a = next[next.length - 1] ?? pts[pts.length - 1], p = pts[i], b = pts[(i + 1) % pts.length];
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      const d = len > 0 ? Math.abs((b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0])) / len : 1;
      if (d < 0.1) { again = true; if (i + 1 < pts.length) next.push(b); i++; } else next.push(p);
    }
    if (next.length < 4) break;
    pts = next;
  }
  return pts;
}

// ---- 全体 ------------------------------------------------------------------------------------

/** 選んだ動きとスキンの全部で、絵が届く範囲（足もとが 0,0）。 */
export function reach(job: RigExportJob, c: RigCharacter, t: RigTemplate, anims: readonly RigAnimation[], look: Look, origin: Vec2): Rect {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  const add = (b: Rect | null): void => { if (b) { x0 = Math.min(x0, b.x); y0 = Math.min(y0, b.y); x1 = Math.max(x1, b.x + b.w); y1 = Math.max(y1, b.y + b.h); } };
  const views = [c, ...look.skins.map((s) => applySkin(c, s.id))];
  for (const v of views) add(itemsBounds(solve(v, t, null).items));
  for (const a of anims) {
    const poses = bakeFrames(c, t, a, 12, job.auto);
    for (const v of views) for (const p of poses) add(itemsBounds(solve(v, t, p).items));
  }
  if (!(x1 > x0)) return { x: 0, y: 0, w: 1, h: 1 };
  return { x: rnd(x0 - origin.x, 1), y: rnd(y0 - origin.y, 1), w: rnd(x1 - x0, 1), h: rnd(y1 - y0, 1) };
}

export function buildWebDoc(o: {
  job: RigExportJob; character: RigCharacter; template: RigTemplate; anims: readonly RigAnimation[]; look: Look; atlas: Atlas; pageNames: readonly string[];
}): RigDoc {
  const { job, template: t, look, atlas } = o;
  const c = wearLook(o.character, look);
  const anims = o.anims.map((a) => rigidFaceMotion(c, t, a)); // 顔の動きは、骨のキーに直して渡す
  const s = atlas.scale;
  const joint = (id: string): Vec2 => c.joints[id] ?? t.joints[id] ?? { x: 0, y: 0 };
  const rot = restRotation(c, t);
  const origin = joint('root');
  const grounded = anims.some((a) => a.ground === 'lock');
  const order: readonly BoneDef[] = boneOrder();

  // 使う骨だけ（絵の付いた骨・動きと自動の動きが触る骨と、その親）。root と chest は必ず入れる
  const used = new Set<string>();
  const use = (id: string): void => { for (let b = order.find((x) => x.id === id); b && !used.has(b.id); b = order.find((x) => x.id === b!.parent)) used.add(b.id); };
  use('root'); use('chest');
  // 絵の無いスロットも名前と位置だけは入れる（ゲームの中であとから武器や帽子を持たせられる。player の addImage）
  const inLook = new Map(look.slots.map((x) => [x.def.id, x]));
  const slots = slotsBackToFront(c, t).map((def) => inLook.get(def.id) ?? { def, label: slotLabel(t, def), z: slotZ(c, t, def.id), images: [], use: null });
  for (const x of slots) use(x.def.bone);
  for (const id of ENDS) use(id); // 手足の先は、絵が無くても効果を出す目印に使える
  const bones = order.filter((b) => used.has(b.id)).map((b): RigDocBone => {
    const j = joint(b.id);
    const r = rnd(rot[b.id]);
    return { id: b.id, name: b.name, parent: b.parent, x: rnd(j.x, 3), y: rnd(j.y, 3), ...(r !== 0 ? { rot: r } : {}), ...(b.sway ? { sway: { ...b.sway } } : {}) };
  });

  // 口の形の印（shape・half）は、要る書き出しにだけ付ける（要らない時は、前と同じ中身）:
  // 動きが形か名前で絵を指す・または、口に「開き」か「閉じ」の印の絵が無くて、母音の絵が代わりに出る（family.ts の pickAttachment）
  const mouth = look.slots.find((x) => x.def.id === 'mouth')?.images ?? [];
  const lends = (tag: VariantTag): boolean => !mouth.some((v) => tagOf(v) === tag)
    && mouth.some((v) => { const n = mouthName(v.name).shape; return n !== null && (n === 'n') === (tag === 'closed'); });
  const shapes = anims.some((a) => a.slotTracks?.some((s) => s.tags?.some((g) => g.shape !== undefined || g.pick !== undefined))) || TAGS.some(lends);
  const marks = (name: string): Pick<RigDocImage, 'shape' | 'half'> => {
    if (!shapes) return {};
    const m = mouthName(name);
    return { ...(m.shape ? { shape: m.shape } : {}), ...(m.half ? { half: true } : {}) };
  };

  // 色違いを着たまま、そのスキンを入れずに書き出す時: 形や名前で絵を指す動きがあるスロットにだけ、着ている色の写しを添える
  // （写しの名前には色が付くので、添えないと player が名指しの絵を見つけられない）
  const altsOf = (x: LookSlot): Pick<RigDocSlot, 'alts'> => {
    const id = x.def.id;
    if (x.use === null || look.skins.some((k) => k.pick[id] === x.use && k.alts?.[id])) return {};
    if (!anims.some((a) => swapKeys(a, x.def).some((g) => g.shape !== undefined || g.pick !== undefined))) return {};
    const alts = wornAlts(c.skins, id, c.slots[id])?.filter((k) => x.images.some((v) => v.id === k));
    return alts?.length || (alts && namesImage(anims, x.def)) ? { alts } : {};
  };

  const images: RigDocImage[] = [];
  const hullOf = (v: Attachment): number[] => thinHull(opaqueHull(v.image)).flatMap(([x, y]) => [rnd(v.x + x, 2), rnd(v.y + y, 2)]);
  for (const slot of look.slots) for (const v of slot.images) {
    const k = atlas.of.get(v.id)!;
    const e = atlas.entries[k], p = atlas.layout.places[k];
    images.push({
      id: v.id, name: v.name, tag: tagOf(v), ...marks(v.name), page: p.page,
      src: [p.x, p.y, e.w, e.h],
      at: [rnd(v.x - EDGE / s, 3), rnd(v.y - EDGE / s, 3), rnd(e.w / s, 3), rnd(e.h / s, 3)],
      ...(grounded ? { hull: hullOf(v) } : {}),
    });
  }

  const labels = motionLabels(anims);
  const slotIds = new Set(slots.map((x) => x.def.id));
  /** 絵の行の名前（SlotTrack.slot） → 効くスロットの id。 */
  const targets = new Map<string, string[]>();
  for (const x of slots) for (const key of new Set([x.def.id, slotKey(x.def)])) targets.set(key, [...(targets.get(key) ?? []), x.def.id]);
  const brace: Record<string, number> = {};
  if ((t.family as string) === 'quadruped') {
    // 四足の呼吸: 前脚は胸の伸び縮みを打ち消す（auto.ts）
    for (const id of ['armUpperL', 'armUpperR']) if (used.has(id)) brace[id] = rnd((joint(id).y - joint('chest').y) / unitOf(c.joints), 6);
  }
  // 接地の測り方（skeleton.ts の applyGround と同じ）。しっぽ（しっぽに付けた自由なパーツも）を数えないのは、しっぽの骨が 3 つに分かれた版から・頭を分けるのは四足だけ
  const ground: NonNullable<RigDoc['ground']> = {}, tails = ['tail', 'tailMid', 'tailTip'];
  if (order.some((b) => b.id === 'tailMid')) ground.skip = [...new Set([...tails.filter((id) => slotIds.has(id)), ...slots.filter((x) => tails.includes(x.def.bone)).map((x) => x.def.id)])];
  if ((t.family as string) === 'quadruped') {
    const neck = new Set(['neck']);
    for (const b of order) if (b.parent && neck.has(b.parent)) neck.add(b.id);
    ground.lift = { bone: 'neck', slots: slots.filter((x) => neck.has(x.def.bone)).map((x) => x.def.id), max: 90 };
  }
  return {
    format: WEB_FORMAT,
    version: WEB_VERSION,
    name: c.name,
    view: c.view,
    size: { w: c.width, h: c.height },
    origin: { x: rnd(origin.x, 3), y: rnd(origin.y, 3) },
    unit: rnd(unitOf(c.joints), 5),
    scale: s,
    bounds: reach(job, c, t, anims, look, origin),
    pages: atlas.layout.pages.map((p, i) => ({ image: o.pageNames[i], w: p.w, h: p.h })),
    bones,
    slots: slots.map((x) => ({ id: x.def.id, name: x.label, bone: x.def.bone, z: x.z, images: x.images.map((v) => v.id), use: x.use, ...altsOf(x) })),
    images,
    skins: look.skins,
    ...(grounded && Object.keys(ground).length ? { ground } : {}),
    motions: anims.map((a, i) => motionDoc(c, t, a, o.anims[i], labels.get(a.id) ?? a.id, used, targets)),
    auto: {
      ...job.auto,
      eyes: [{ slot: 'eyeL', bone: 'eyeL' }, { slot: 'eyeR', bone: 'eyeR' }].filter((e) => used.has(e.bone)),
      ...(Object.keys(brace).length ? { brace } : {}),
    },
  };
}

/** 1 行に 1 要素の JSON（人が読めて、差分も小さい）。 */
export function webJson(d: RigDoc): string {
  const head: string[] = [];
  for (const [k, v] of Object.entries(d)) {
    if (Array.isArray(v) && v.length && typeof v[0] === 'object') head.push(`${JSON.stringify(k)}: [\n  ${v.map((x) => JSON.stringify(x)).join(',\n  ')}\n ]`);
    else head.push(`${JSON.stringify(k)}: ${JSON.stringify(v)}`);
  }
  return `{\n ${head.join(',\n ')}\n}\n`;
}
