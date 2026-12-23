// Run with: node --experimental-strip-types --no-warnings tests/rig-char.test.ts
// IMPORT-B: キャラクターの編集（character.ts）・履歴 store・包み（package.ts）・PSD 書き出し（psd-out.ts）・unzip の試験。
import { deflateRawSync } from 'node:zlib';
import { readPsd } from 'ag-psd';
import sharp from 'sharp';
import type { RGBAImage } from '../src/core/types.ts';
import {
  addCustomSlot, addSkin, addVariant, applySkin, assignLoose, characterBytes, contentBounds, emptyCharacter, moveSlot, moveVariant,
  removeAttachment, removeCustomSlot, removeSkin, renameCharacter, renameSkin, renameVariant, setActive, setJoint, setJoints,
  setPoseMatch, shiftZ, unassign, updateSkin,
} from '../src/rig/character.ts';
import { drawSlots, slotsBackToFront } from '../src/rig/family.ts';
import { MAX_LOOSE, packCharacter, parseTemplate, serializeTemplate, templateFromCharacter, unpackCharacter } from '../src/rig/package.ts';
import { buildRigPsd } from '../src/rig/psd-out.ts';
import { createRigStore } from '../src/rig/store.ts';
import { BUILTIN_TEMPLATES } from '../src/rig/templates.ts';
import { HUMANOID_BONES, HUMANOID_SLOTS, RIG_MAX_SKINS, RIG_MAX_SLOTS, RIG_MAX_VARIANTS, RIG_NAME_MAX, RigError } from '../src/rig/types.ts';
import type { Attachment, PngCodec, RigCharacter, RigStoreEvent, RigTemplate, Vec2 } from '../src/rig/types.ts';
import { UnzipLimitError, unzip } from '../src/util/unzip.ts';
import { crc32, zipStore } from '../src/util/zip.ts';

let passes = 0;
let failures = 0;
function check(name: string, ok: boolean, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
  if (ok) passes++; else failures++;
}
async function rejects(p: Promise<unknown>): Promise<unknown> {
  try { await p; } catch (e) { return e; }
  return null;
}

// ---- 試験用の物 ----
const W = 200, H = 300;
const NSLOTS = HUMANOID_SLOTS.length;
function tmpl(): RigTemplate {
  const joints: Record<string, Vec2> = {};
  HUMANOID_BONES.forEach((b, i) => { joints[b.id] = { x: 20 + (i % 10) * 15, y: 20 + Math.floor(i / 10) * 40 }; });
  return { version: 1, id: 'test-front', name: '試験', family: 'humanoid', view: 'front', width: W, height: H, joints, builtin: true };
}
function img(w: number, h: number, rgba: [number, number, number, number]): RGBAImage {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) data.set(rgba, i * 4);
  return { data, width: w, height: h };
}
const T = tmpl();
let C0 = emptyCharacter(T, '  試験くん  ', W, H);
C0 = addVariant(C0, 'head', '基本', img(20, 20, [255, 0, 0, 255]), 10, 10);
C0 = addVariant(C0, 'head', '笑顔', img(20, 20, [255, 128, 0, 255]), 10, 10);
C0 = addVariant(C0, 'body', '基本', img(30, 40, [0, 255, 0, 255]), 5, 50);
C0 = addVariant(C0, 'armUpperL', '基本', img(10, 30, [0, 0, 255, 255]), 40, 60);
const snap = (c: RigCharacter) => JSON.stringify(c, (_k, v) => (v instanceof Uint8ClampedArray ? Array.from(v.slice(0, 8)) : v));
const frozen = snap(C0);
const att = (c: RigCharacter, slot: string, i: number): Attachment => c.slots[slot].variants[i];

// ---- character.ts ----
{
  check('emptyCharacter: 名前は前後の空白を落とす・関節は全部の骨', C0.name === '試験くん' && Object.keys(C0.joints).length === HUMANOID_BONES.length);
  check('emptyCharacter: 空の名前は既定名', emptyCharacter(T, '   ', W, H).name === 'キャラクター');
  const bigC = emptyCharacter(T, 'x', W * 2, H * 2);
  check('emptyCharacter: 大きさに合わせて関節を写す', bigC.joints.hip.x === T.joints.hip.x * 2 && bigC.width === W * 2);
  check('addVariant: 最初の絵は active 0・次は active を変えない・id が振られる', C0.slots.head.active === 0 && C0.slots.head.variants.length === 2 && att(C0, 'head', 0).id === 'a1' && att(C0, 'head', 1).id === 'a2' && C0.nextId === 5);
  check('addVariant: 無いスロットは何もしない', addVariant(C0, 'nope', 'x', img(2, 2, [0, 0, 0, 255]), 0, 0) === C0);

  const loose1: Attachment = { id: 'a9', name: '余り', image: img(8, 8, [9, 9, 9, 255]), x: 100, y: 100 };
  const withLoose: RigCharacter = { ...C0, loose: [loose1], nextId: 10 };
  const before = snap(withLoose);
  const a1 = assignLoose(withLoose, 'a9', 'nose', '鼻');
  check('assignLoose: loose から減りスロットに入る・名前を付けられる', a1.loose.length === 0 && a1.slots.nose.variants[0].name === '鼻' && a1.slots.nose.active === 0);
  check('assignLoose: 画像は共有・引数は不変', a1.slots.nose.variants[0].image === loose1.image && snap(withLoose) === before);
  check('assignLoose: 変わらないスロットは同じ物', a1.slots.head === withLoose.slots.head);
  check('assignLoose: 名前を省くと元の名前', assignLoose(withLoose, 'a9', 'nose').slots.nose.variants[0].name === '余り');
  check('assignLoose: 無い絵・無いスロットは同じ物', assignLoose(withLoose, 'zz', 'nose') === withLoose && assignLoose(withLoose, 'a9', 'zz') === withLoose);
  const a2 = assignLoose(withLoose, 'a9', 'head');
  check('assignLoose: 既にあるスロットには最後のバリエーション・active は変わらない', a2.slots.head.variants.length === 3 && a2.slots.head.active === 0 && a2.slots.head.variants[2].id === 'a9');

  const u = unassign(a2, 'head', 'a9');
  check('unassign: loose へ戻る', u.loose.length === 1 && u.loose[0].id === 'a9' && u.slots.head.variants.length === 2);
  const u2 = unassign(C0, 'body', 'a3');
  check('unassign: 最後の 1 枚ならスロットごと消える', !('body' in u2.slots) && u2.loose.length === 1 && u2.loose[0].image === att(C0, 'body', 0).image);
  check('unassign: 無い id は同じ物', unassign(C0, 'body', 'zz') === C0 && unassign(C0, 'zz', 'a3') === C0);

  const mv = moveVariant(C0, 'armUpperL', 'a4', 'armUpperR');
  check('moveVariant: 別スロットへ', !('armUpperL' in mv.slots) && mv.slots.armUpperR.variants[0].id === 'a4' && mv.slots.armUpperR.variants[0].image === att(C0, 'armUpperL', 0).image);
  check('moveVariant: 同じスロット・無い id・無い行き先は同じ物', moveVariant(C0, 'head', 'a1', 'head') === C0 && moveVariant(C0, 'head', 'zz', 'body') === C0 && moveVariant(C0, 'head', 'a1', 'zz') === C0);

  const r = removeAttachment(setActive(C0, 'head', 1), 'a1');
  check('removeAttachment: active より前を消すと active が 1 つ詰まる', r.slots.head.variants.length === 1 && r.slots.head.active === 0 && att(r, 'head', 0).id === 'a2');
  const r2 = removeAttachment(setActive(C0, 'head', 1), 'a2');
  check('removeAttachment: active を消すと 0', r2.slots.head.active === 0 && r2.slots.head.variants.length === 1);
  check('removeAttachment: active より後ろを消しても active は変わらない', removeAttachment(C0, 'a2').slots.head.active === 0);
  check('removeAttachment: 空になればスロットごと消える', !('armUpperL' in removeAttachment(C0, 'a4').slots));
  check('removeAttachment: loose からも消える', removeAttachment(withLoose, 'a9').loose.length === 0);
  check('removeAttachment: 無い id は同じ物', removeAttachment(C0, 'zz') === C0);
  check('removeAttachment: active -1 は -1 のまま', removeAttachment(setActive(C0, 'head', -1), 'a2').slots.head.active === -1);
  const skinned = addSkin(C0, '素');
  const rs = removeAttachment(skinned, 'a1');
  check('removeAttachment: スキンの pick がその絵を指していれば項目が消える', skinned.skins[0].pick.head === 'a1' && !('head' in rs.skins[0].pick) && rs.skins[0].pick.body === 'a3');
  check('removeAttachment: 引数は不変', snap(C0) === frozen);

  const rn = renameVariant(C0, 'head', 'a2', '  泣き顔 ');
  check('renameVariant: 名前を変える（画像は共有・他は同じ物）', att(rn, 'head', 1).name === '泣き顔' && att(rn, 'head', 1).image === att(C0, 'head', 1).image && rn.slots.body === C0.slots.body);
  check('renameVariant: 空・無い id は同じ物', renameVariant(C0, 'head', 'a2', '  ') === C0 && renameVariant(C0, 'head', 'zz', 'x') === C0);
  check('setActive: 変える・-1 も可', setActive(C0, 'head', 1).slots.head.active === 1 && setActive(C0, 'head', -1).slots.head.active === -1);
  check('setActive: 範囲外・同じ値・無いスロットは同じ物', setActive(C0, 'head', 2) === C0 && setActive(C0, 'head', -2) === C0 && setActive(C0, 'head', 0) === C0 && setActive(C0, 'zz', 0) === C0 && setActive(C0, 'head', 0.5) === C0);

  // 上限
  let full = C0;
  for (let i = 0; i < RIG_MAX_VARIANTS + 3; i++) full = addVariant(full, 'body', `v${i}`, img(2, 2, [1, 2, 3, 255]), 0, 0);
  check('上限: バリエーションは RIG_MAX_VARIANTS まで', full.slots.body.variants.length === RIG_MAX_VARIANTS);
  const fullL = { ...full, loose: [loose1] };
  check('上限: 満杯のスロットへの assign・move は同じ物', assignLoose(fullL, 'a9', 'body') === fullL && moveVariant(full, 'head', 'a1', 'body') === full);
  let manySkins = C0;
  for (let i = 0; i < RIG_MAX_SKINS + 2; i++) manySkins = addSkin(manySkins, `s${i}`);
  check('上限: スキンは RIG_MAX_SKINS まで・超えたら同じ物', manySkins.skins.length === RIG_MAX_SKINS && addSkin(manySkins, 'x') === manySkins);
  let manySlots = C0;
  for (let i = 0; i < RIG_MAX_SLOTS + 5; i++) manySlots = addCustomSlot(manySlots, `c${i}`, 'head').character;
  const over = addCustomSlot(manySlots, 'x', 'head');
  check('上限: スロットは RIG_MAX_SLOTS まで（標準 + 自由）・超えたら同じ物', manySlots.customSlots.length === RIG_MAX_SLOTS - NSLOTS && over.character === manySlots && over.slotId === '');
  // slots の個数の上限（絵の入るスロット数）
  let packed = emptyCharacter(T, 'x', W, H);
  for (let i = 0; i < 30; i++) packed = addCustomSlot(packed, `c${i}`, 'head').character;
  for (const s of packed.customSlots) packed = addVariant(packed, s.id, 'b', img(1, 1, [1, 1, 1, 255]), 0, 0);
  check('上限: 絵の入るスロットも RIG_MAX_SLOTS を超えない', Object.keys(packed.slots).length <= RIG_MAX_SLOTS);
}

// setJoint
{
  const before = snap(C0);
  const p = setJoint(C0, 'head', { x: 5000, y: -50 });
  check('setJoint: キャンバスの中に収める', p.joints.head.x === W && p.joints.head.y === 0);
  const o = C0.joints.neck, ch = C0.joints.head, ey = C0.joints.eyeL;
  const m = setJoint(C0, 'neck', { x: o.x + 7, y: o.y + 9 });
  check('setJoint: withChildren なしは自分だけ', m.joints.neck.x === o.x + 7 && m.joints.head.x === ch.x && m.joints.eyeL.x === ey.x);
  const mc = setJoint(C0, 'neck', { x: o.x + 7, y: o.y + 9 }, { withChildren: true });
  check('setJoint: withChildren は先の骨も同じだけ', mc.joints.head.x === ch.x + 7 && mc.joints.head.y === ch.y + 9 && mc.joints.eyeL.x === ey.x + 7 && mc.joints.hairFront.y === C0.joints.hairFront.y + 9);
  check('setJoint: 先でない骨は動かない', mc.joints.chest.x === C0.joints.chest.x && mc.joints.hip.y === C0.joints.hip.y && mc.joints.armUpperL.x === C0.joints.armUpperL.x);
  check('setJoint: 引数は不変・変わらない・無い骨・数でない値は同じ物', snap(C0) === before && setJoint(C0, 'head', C0.joints.head) === C0 && setJoint(C0, 'nope', { x: 1, y: 1 }) === C0 && setJoint(C0, 'head', { x: NaN, y: 1 }) === C0);
  const js = setJoints(C0, { head: { x: 1, y: 2 }, nope: { x: 3, y: 3 }, hip: { x: 9999, y: 9999 } });
  check('setJoints: まとめて・知らない骨は無視・外は収める', js.joints.head.x === 1 && !('nope' in js.joints) && js.joints.hip.x === W && js.joints.hip.y === H && js.slots === C0.slots);
  check('setJoints: 変化なしは同じ物', setJoints(C0, {}) === C0 && setJoints(C0, { head: C0.joints.head }) === C0);
}

// shiftZ
{
  const has = (c: RigCharacter, t: RigTemplate) => slotsBackToFront(c, t).map((s) => s.id).filter((id) => id in C0.slots).join();
  check('shiftZ 前提: 奥 → 手前は body → armUpperL → head', has(C0, T) === 'body,armUpperL,head', has(C0, T));
  const f = shiftZ(C0, T, 'body', 'front');
  check('shiftZ front: 1 つ手前の隣と入れ替わる', has(f, T) === 'armUpperL,body,head', has(f, T));
  check('shiftZ back: 1 つ奥の隣と入れ替わる', has(shiftZ(C0, T, 'head', 'back'), T) === 'body,head,armUpperL');
  check('shiftZ: 端・絵のないスロットは同じ物', shiftZ(C0, T, 'head', 'front') === C0 && shiftZ(C0, T, 'body', 'back') === C0 && shiftZ(C0, T, 'nose', 'front') === C0);
  const zs = slotsBackToFront(f, T).map((s) => f.z[s.id]);
  check('shiftZ: 絵のないスロットも含め全体が整列して z が振り直される', zs.every((z, i) => z !== undefined && (i === 0 || z > zs[i - 1])));
  check('shiftZ: 引数は不変', snap(C0) === frozen && Object.keys(C0.z).length === 0);
  const f2 = shiftZ(f, T, 'body', 'front');
  check('shiftZ: 続けて動かせる', has(f2, T) === 'armUpperL,head,body', has(f2, T));
}

// 自由なパーツ
{
  const r = addCustomSlot(C0, '  剣  ', 'handR');
  const def = r.character.customSlots[0];
  const maxZ = Math.max(...HUMANOID_SLOTS.map((s) => s.z));
  check('addCustomSlot: custom1・group other・custom・名前は trim', r.slotId === 'custom1' && def.group === 'other' && def.custom === true && def.name === '剣' && def.bone === 'handR');
  check('addCustomSlot: z は今のいちばん手前 + 10', def.z === maxZ + 10, `${def.z} / ${maxZ}`);
  const r2 = addCustomSlot(r.character, '盾', 'handL');
  check('addCustomSlot: 2 つ目は custom2・z はさらに手前', r2.slotId === 'custom2' && r2.character.customSlots[1].z === def.z + 10);
  check('addCustomSlot: 無い骨は何もしない', addCustomSlot(C0, 'x', 'nope').character === C0 && addCustomSlot(C0, 'x', 'nope').slotId === '');
  const filled = addVariant(r.character, 'custom1', '剣', img(5, 20, [200, 200, 200, 255]), 50, 50);
  check('自由なパーツにも絵を入れられる', filled.slots.custom1.variants.length === 1);
  const sk = addSkin(filled, 'あり');
  const rm = removeCustomSlot(sk, 'custom1');
  check('removeCustomSlot: 中の絵は loose へ・スロット・スキン項目も消える', rm.customSlots.length === 0 && !('custom1' in rm.slots) && rm.loose.length === 1 && rm.loose[0].image === att(filled, 'custom1', 0).image && !('custom1' in rm.skins[0].pick));
  check('removeCustomSlot: 標準スロット・無い id は同じ物', removeCustomSlot(C0, 'head') === C0 && removeCustomSlot(C0, 'zz') === C0);
  let m = addCustomSlot(addCustomSlot(C0, 'a', 'head').character, 'b', 'head').character;
  m = removeCustomSlot(m, 'custom1');
  const m2 = addCustomSlot(m, 'c', 'head');
  check('addCustomSlot: 消した後も id が重ならない', new Set(m2.character.customSlots.map((s) => s.id)).size === m2.character.customSlots.length);
}

// スキン
{
  let c = setActive(C0, 'head', 1);
  c = addSkin(c, '正装');
  check('addSkin: 今の見た目を写す（絵のある全スロット）', c.skins[0].pick.head === 'a2' && c.skins[0].pick.body === 'a3' && c.skins[0].pick.armUpperL === 'a4' && Object.keys(c.skins[0].pick).length === 3);
  c = setActive(c, 'head', -1);
  c = addSkin(c, '正装');
  check('addSkin: 同名は「名前 2」・-1 は null', c.skins[1].name === '正装 2' && c.skins[1].pick.head === null);
  c = addSkin(c, '正装');
  check('addSkin: 3 つ目は「名前 3」・id は重ならない', c.skins[2].name === '正装 3' && new Set(c.skins.map((s) => s.id)).size === 3);
  let t = setActive(c, 'head', 0);
  t = setActive(t, 'body', -1);
  const ap = applySkin(t, c.skins[0].id);
  check('applySkin: pick のスロットを変える', ap.slots.head.active === 1 && ap.slots.body.active === 0);
  check('applySkin: null は出さない', applySkin(t, c.skins[1].id).slots.head.active === -1);
  const broken: RigCharacter = { ...t, skins: [{ id: 'sx', name: 'x', pick: { head: 'a999', body: 'a3', ghost: 'a1' } }] };
  const ap3 = applySkin(broken, 'sx');
  check('applySkin: 絵が見つからないスロットは変えない・無いスロットは無視', ap3.slots.head.active === 0 && ap3.slots.body.active === 0 && !('ghost' in ap3.slots));
  check('applySkin: pick に無いスロットは同じ物を共有・無い id は同じ物', ap.slots.armUpperL === t.slots.armUpperL && applySkin(t, 'zz') === t);
  check('applySkin: 変化なしは同じ物・引数は不変', applySkin(ap, c.skins[0].id) === ap && t.slots.head.active === 0);
  {
    const before2 = snap(c);
    const moved = setActive(setActive(c, 'head', 0), 'body', -1);
    const up = updateSkin(moved, c.skins[0].id);
    const back = applySkin(setActive(setActive(up, 'head', 1), 'body', 0), c.skins[0].id);
    check('updateSkin: 上書き後に applySkin すると今の見た目に戻る', back.slots.head.active === 0 && back.slots.body.active === -1 && up.skins[0].pick.body === null);
    check('updateSkin: 名前・id・並び・ほかのスキンは変わらない', up.skins.map((k) => k.id + k.name).join() === c.skins.map((k) => k.id + k.name).join() && up.skins[1] === moved.skins[1] && up.skins[2] === moved.skins[2]);
    check('updateSkin: 無い id は同じ物・元は不変', updateSkin(c, 'zz') === c && snap(c) === before2 && c.skins[0].pick.head === 'a2');
  }
  {
    const evil: RigCharacter = { ...t, skins: [{ id: 'sv', name: 'e', pick: { constructor: null, __proto__: null, toString: 'a1', head: 5 as unknown as string, ghost: 'a1' } as Record<string, string | null> }] };
    let thrown = false;
    let r: RigCharacter = evil;
    try { r = applySkin(evil, 'sv'); } catch { thrown = true; }
    check('applySkin: constructor・toString・数の id・無いスロットでも落ちず、スロットを作らない', !thrown && !Object.hasOwn(r.slots, 'constructor') && !Object.hasOwn(r.slots, 'toString') && !Object.hasOwn(r.slots, 'ghost') && r.slots.head.active === t.slots.head.active);
  }
  check('renameSkin', renameSkin(c, c.skins[0].id, ' 新 ').skins[0].name === '新' && renameSkin(c, c.skins[0].id, '') === c && renameSkin(c, 'zz', 'x') === c);
  check('removeSkin', removeSkin(c, c.skins[0].id).skins.length === 2 && removeSkin(c, 'zz') === c);
}

// そのほか
{
  check('setPoseMatch: 0〜1 に収める', setPoseMatch(C0, 0.3).poseMatch === 0.3 && setPoseMatch(C0, 9).poseMatch === 1 && setPoseMatch(C0, -2).poseMatch === 0 && setPoseMatch(C0, NaN) === C0 && setPoseMatch(C0, 1) === C0);
  check('renameCharacter: 空白を落とす・長さの上限・空なら変えない', renameCharacter(C0, '  新  ').name === '新' && renameCharacter(C0, 'あ'.repeat(100)).name.length === RIG_NAME_MAX && renameCharacter(C0, '   ') === C0);
  const shared = img(10, 10, [1, 1, 1, 255]);
  let c = emptyCharacter(T, 'x', W, H);
  c = addVariant(c, 'head', 'a', shared, 0, 0);
  c = addVariant(c, 'face', 'b', shared, 0, 0);
  c = addVariant(c, 'body', 'c', img(5, 5, [1, 1, 1, 255]), 0, 0);
  check('characterBytes: 同じ画像は 1 回だけ数える', characterBytes(c) === 400 + 100, String(characterBytes(c)));
  check('characterBytes: loose も数える', characterBytes({ ...c, loose: [{ id: 'z', name: 'z', image: img(2, 2, [0, 0, 0, 0]), x: 0, y: 0 }] }) === 516);
  const bb = contentBounds(C0);
  check('contentBounds: 出している絵の外接', bb !== null && bb.x === 5 && bb.y === 10 && bb.w === 45 && bb.h === 80, JSON.stringify(bb));
  check('contentBounds: active -1 は含めない・絵が無ければ null', contentBounds(setActive(C0, 'body', -1))!.y === 10 && contentBounds(emptyCharacter(T, 'x', W, H)) === null);
}

// ---- store ----
{
  const mem = (init: Record<string, string> = {}) => {
    const m = new Map(Object.entries(init));
    return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v); }, m };
  };
  const side: RigTemplate = { ...T, id: 'test-side', name: '横', view: 'side', builtin: true };
  const log = (s: ReturnType<typeof createRigStore>) => { const ev: RigStoreEvent[] = []; s.subscribe((w) => ev.push(w)); return ev; };
  const user: RigTemplate = { ...T, id: 'user-1', name: '自分', builtin: false };

  const s = createRigStore({ templates: [T, side] });
  const ev = log(s);
  check('store: 初期は character null・template は先頭・履歴なし', s.character === null && s.template.id === 'test-front' && !s.canUndo && !s.canRedo && s.undoLabel === null);
  s.load(C0);
  check('store: load は character を出す・履歴を空にする', s.character === C0 && !s.canUndo && ev.join() === 'character', ev.join());
  const C1 = setActive(C0, 'head', 1);
  const C2 = setJoint(C1, 'head', { x: 99, y: 99 });
  ev.length = 0;
  s.commit(C1, '見た目を変える');
  s.commit(C2, '関節を動かす');
  check('store: commit は character 合図 1 回ずつ・undoLabel は次に戻す手', ev.join() === 'character,character' && s.canUndo && s.undoLabel === '関節を動かす' && s.character === C2);
  s.undo();
  check('store: undo で戻る・undoLabel は 1 つ前の手・redo できる', s.character === C1 && s.undoLabel === '見た目を変える' && s.canRedo);
  s.undo();
  check('store: 最初まで戻ると undoLabel null', s.character === C0 && s.undoLabel === null && !s.canUndo);
  s.undo();
  s.redo(); s.redo();
  check('store: redo で進む・余分な undo は何もしない', s.character === C2 && !s.canRedo);
  ev.length = 0;
  s.undo(); s.undo(); s.undo(); s.redo(); s.redo(); s.redo();
  check('store: 動かない undo/redo は合図しない', ev.length === 4, String(ev.length));
  s.undo();
  const C3 = setActive(C0, 'body', -1);
  s.commit(C3, '別の手');
  check('store: undo の後の commit で redo が消える', !s.canRedo && s.character === C3);
  ev.length = 0;
  const P = setJoint(C3, 'head', { x: 1, y: 1 });
  s.preview(P);
  s.preview(setJoint(C3, 'head', { x: 2, y: 2 }));
  check('store: preview は履歴に積まず character 合図', ev.join() === 'character,character' && s.character!.joints.head.x === 2 && s.undoLabel === '別の手');
  s.commit(P, 'ドラッグ');
  s.undo();
  check('store: preview → commit → undo は preview 前の姿に戻る', s.character === C3);
  s.commit(C3, 'x');
  check('store: 同じ物の commit は積まない', s.character === C3 && s.undoLabel === '別の手');

  {
    const sp1 = createRigStore({ templates: [T] });
    sp1.load(C0);
    sp1.commit(C1, '一手');
    const e1 = log(sp1);
    sp1.preview(setJoint(C1, 'head', { x: 3, y: 3 }));
    sp1.commit(C1, 'ドラッグして元の位置で離す');
    check('store: preview の前と同じ物の commit は積まず preview を解くだけ', sp1.character === C1 && sp1.undoLabel === '一手' && e1.join() === 'character,character');
    sp1.undo();
    check('store: その後 undo すると 1 手前（余分な手が無い）', sp1.character === C0 && !sp1.canUndo);
    const sp2 = createRigStore({ templates: [T] });
    sp2.load(C0);
    const pv = setJoint(C0, 'head', { x: 4, y: 4 });
    sp2.preview(pv);
    sp2.commit(pv, '移動');
    check('store: preview と同じ参照の commit は今までどおり 1 手', sp2.character === pv && sp2.undoLabel === '移動' && sp2.canUndo);
  }
  ev.length = 0;
  s.setView({ step: 2 });
  s.setView({ step: 2 });
  s.setView({});
  check('store: setView は変わったときだけ合図', ev.join() === 'view' && s.view.step === 2, ev.join());
  s.setView({ auto: { breath: 1, blink: 1, sway: 1 } });
  check('store: auto が同じ値なら合図しない', ev.length === 1);
  s.setView({ speed: 9 });
  check('store: speed は 0.25〜2 に収める', s.view.speed === 2);

  ev.length = 0;
  s.setTemplate('test-side');
  check('store: キャラクターが居ると templateId が勝つ（template 合図なし）', ev.length === 0 && s.template.id === 'test-front', ev.join());
  const s2 = createRigStore({ templates: [T, side] });
  const ev2 = log(s2);
  s2.setTemplate('test-side');
  s2.setTemplate('test-side');
  s2.setTemplate('zz');
  check('store: キャラクター無しなら setTemplate で template が変わる（1 回だけ合図）', s2.template.id === 'test-side' && ev2.join() === 'template');
  ev2.length = 0;
  s2.load({ ...C0, templateId: 'test-front' });
  check('store: load で template が変わると character と template の合図', ev2.join() === 'character,template' && s2.template.id === 'test-front', ev2.join());
  ev2.length = 0;
  s2.addTemplate(user);
  check('store: addTemplate / templates', ev2.join() === 'template' && s2.templates.length === 3);
  s2.removeTemplate('user-1');
  s2.removeTemplate('test-front');
  check('store: removeTemplate は自分の物だけ', s2.templates.length === 2 && ev2.join() === 'template,template');
  s2.addTemplate({ ...T, builtin: false });
  check('store: 組み込みと同じ id は足さない', s2.templates.length === 2);
  const s2b = createRigStore({ templates: [T, side] });
  s2b.addTemplate(user);
  s2b.setTemplate('user-1');
  s2b.removeTemplate('user-1');
  check('store: 選んでいた自分のテンプレートを消すと先頭に戻る', s2b.template.id === 'test-front');

  // 上限: 手数
  const sm = createRigStore({ templates: [T], maxSteps: 3 });
  sm.load(C0);
  const chain: RigCharacter[] = [C0];
  for (let i = 0; i < 8; i++) { const n = setJoint(chain[i], 'head', { x: i + 1, y: 0 }); chain.push(n); sm.commit(n, `手${i}`); }
  let steps = 0;
  while (sm.canUndo) { sm.undo(); steps++; }
  check('store: 手数の上限（maxSteps 3 → 3 回しか戻れない）', steps === 3 && sm.character === chain[5], `${steps}`);
  // 上限: 画像の量
  const big = (n: number) => addVariant(emptyCharacter(T, 'x', W, H), 'head', 'b', img(n, n, [n % 255, 0, 0, 255]), 0, 0);
  const sb = createRigStore({ templates: [T], maxBytes: 4 * 100 * 100 * 2.5 });
  sb.load(big(100));
  [big(101), big(102), big(103), big(104), big(105)].forEach((b, i) => sb.commit(b, `b${i}`));
  let back = 0;
  while (sb.canUndo) { sb.undo(); back++; }
  check('store: 画像の量の上限（古い手から捨てる・今と 1 つ前は残る）', back >= 1 && back < 5, `${back} 手`);
  const sc = createRigStore({ templates: [T], maxBytes: 4 * 100 * 100 * 3 });
  let cur = addVariant(emptyCharacter(T, 'x', W, H), 'head', 's', img(100, 100, [5, 5, 5, 255]), 0, 0);
  sc.load(cur);
  for (let i = 0; i < 10; i++) { cur = setJoint(cur, 'head', { x: i + 1, y: 1 }); sc.commit(cur, `j${i}`); }
  let back2 = 0;
  while (sc.canUndo) { sc.undo(); back2++; }
  check('store: 同じ画像を共有する履歴は量に数えない（10 手とも残る）', back2 === 10, `${back2}`);

  // 保存と読み戻し
  const st = mem();
  const sp = createRigStore({ templates: [T, side], storage: st });
  sp.addTemplate(user);
  sp.setView({ speed: 1.5, bg: 'green', showBones: true, auto: { breath: 0, blink: 2, sway: 1 }, step: 3 });
  const sq = createRigStore({ templates: [T, side], storage: st });
  check('store: 自分のテンプレートが戻る', sq.templates.length === 3 && sq.templates[2].id === 'user-1' && sq.templates[2].builtin === false);
  check('store: view の一部（speed・auto・bg・showBones）が戻り、step は戻らない', sq.view.speed === 1.5 && sq.view.bg === 'green' && sq.view.showBones === true && sq.view.auto.blink === 2 && sq.view.step === 1);
  check('store: 保存キー', st.m.has('assetmaker.rig.templates') && st.m.has('assetmaker.rig.view'));
  const bad1 = createRigStore({ templates: [T], storage: mem({ 'assetmaker.rig.templates': '{{{', 'assetmaker.rig.view': 'xx' }) });
  check('store: 壊れた保存（JSON でない）は無視', bad1.templates.length === 1 && bad1.view.speed === 1);
  const bad2 = createRigStore({ templates: [T], storage: mem({ 'assetmaker.rig.templates': JSON.stringify([{ id: 'u' }, 5, null, { ...user }, { ...T }]), 'assetmaker.rig.view': JSON.stringify({ speed: 'fast', bg: 'pink', showBones: 3, auto: { breath: 'x' } }) }) });
  check('store: 壊れた項目・組み込みと重なる項目・不正な view は捨てる', bad2.templates.length === 2 && bad2.templates[1].id === 'user-1' && bad2.view.bg === 'checker' && bad2.view.speed === 1);
  const thrower = { getItem: () => { throw new Error('denied'); }, setItem: () => { throw new Error('quota'); } };
  let threw = false;
  let sxOk = false;
  try {
    const sx = createRigStore({ templates: [T], storage: thrower });
    sx.addTemplate(user); sx.setView({ bg: 'dark' }); sx.removeTemplate('user-1');
    sxOk = sx.view.bg === 'dark' && sx.templates.length === 1;
  } catch { threw = true; }
  check('store: storage が例外を投げても落ちずに動く', !threw && sxOk);
  const sn = createRigStore({ templates: [T], storage: null });
  sn.addTemplate(user); sn.setView({ bg: 'dark' });
  check('store: storage null でも動く', sn.templates.length === 2 && sn.view.bg === 'dark');
  const off = createRigStore({ templates: [T] });
  let n = 0;
  const unsub = off.subscribe(() => n++);
  off.setView({ step: 2 }); unsub(); off.setView({ step: 3 });
  check('store: subscribe の解除', n === 1);
}

// ---- 包み ----
const png: PngCodec = {
  async encode(im) {
    const buf = await sharp(Buffer.from(im.data.buffer, im.data.byteOffset, im.data.byteLength), { raw: { width: im.width, height: im.height, channels: 4 } }).png().toBuffer();
    return new Uint8Array(buf);
  },
  async decode(bytes) {
    const { data, info } = await sharp(Buffer.from(bytes)).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    return { data: new Uint8ClampedArray(data.buffer, data.byteOffset, data.byteLength), width: info.width, height: info.height };
  },
};
const same = (a: Uint8ClampedArray, b: Uint8ClampedArray) => a.length === b.length && a.every((v, i) => v === b[i]);
function richChar(): RigCharacter {
  let c = C0;
  c = addCustomSlot(c, '剣', 'handR').character;
  c = addVariant(c, 'custom1', '剣', img(4, 16, [10, 20, 30, 128]), 70, 80);
  c = setActive(c, 'head', 1);
  c = addSkin(c, '通常');
  c = setActive(c, 'head', 0);
  c = addSkin(c, '別');
  c = shiftZ(c, T, 'body', 'front');
  c = setPoseMatch(c, 0.4);
  const lo: Attachment = { id: 'a50', name: '余り', image: img(6, 6, [0, 99, 0, 255]), x: 3, y: 4 };
  return { ...c, loose: [lo], nextId: 51 };
}
{
  const c = richChar();
  const bytes = await packCharacter(c, T, png);
  const files = await unzip(bytes);
  const names = files.map((f) => f.name);
  check('包み: character.json・template.json・parts/*.png', names[0] === 'character.json' && names[1] === 'template.json' && names.filter((x) => x.startsWith('parts/')).length === 6, names.join());
  const { character: d, template } = await unpackCharacter(bytes, png);
  check('包み: 名前・大きさ・関節・poseMatch・nextId・z・templateId が戻る', d.name === c.name && d.width === W && d.height === H && JSON.stringify(d.joints) === JSON.stringify(c.joints) && d.poseMatch === 0.4 && d.nextId === 51 && Object.keys(c.z).length > 0 && Object.keys(c.z).every((k) => d.z[k] === c.z[k]) && Object.keys(d.z).length === Object.keys(c.z).length && d.templateId === c.templateId && d.view === 'front');
  check('包み: スロット・バリエーション・active・名前・位置が戻る', Object.keys(d.slots).sort().join() === Object.keys(c.slots).sort().join() && Object.entries(c.slots).every(([k, v]) => d.slots[k].active === v.active && d.slots[k].variants.every((a, i) => a.id === v.variants[i].id && a.name === v.variants[i].name && a.x === v.variants[i].x && a.y === v.variants[i].y)));
  check('包み: 絵の画素が同じ', Object.entries(c.slots).every(([k, v]) => v.variants.every((a, i) => { const b = d.slots[k].variants[i]; return a.image.width === b.image.width && same(a.image.data, b.image.data); })));
  check('包み: 自由なパーツ・スキン・未割り当てが戻る', JSON.stringify(d.customSlots) === JSON.stringify(c.customSlots) && JSON.stringify(d.skins) === JSON.stringify(c.skins) && d.loose.length === 1 && d.loose[0].id === 'a50' && same(d.loose[0].image.data, c.loose[0].image.data));
  check('包み: template.json も戻る', template !== null && template.id === T.id && JSON.stringify(template.joints) === JSON.stringify(T.joints));
  const shared = img(10, 10, [7, 7, 7, 255]);
  const sc = addVariant(addVariant(emptyCharacter(T, 'x', W, H), 'head', 'a', shared, 0, 0), 'face', 'b', shared, 0, 0);
  const fl = await unzip(await packCharacter(sc, T, png));
  check('包み: 同じ画像は 1 つのファイルにまとめる', fl.filter((f) => f.name.startsWith('parts/')).length === 1);
  const again = await unpackCharacter(await packCharacter(d, T, png), png);
  check('包み: 2 往復しても同じ', JSON.stringify(again.character.skins) === JSON.stringify(d.skins) && again.character.nextId === d.nextId);

  const enc = new TextEncoder();
  const base = JSON.parse(new TextDecoder().decode(files[0].data));
  const rest = files.slice(1);
  const withDoc = (doc: unknown) => zipStore([{ name: 'character.json', data: enc.encode(JSON.stringify(doc)) }, ...rest]);
  const code = async (b: Uint8Array) => { const e = await rejects(unpackCharacter(b, png)); return e instanceof RigError ? e.code : e === null ? 'ok' : 'other'; };
  check('壊れた包み: 知らない版は unsupported', await code(withDoc({ ...base, version: 2 })) === 'unsupported');
  check('壊れた包み: version が無い・数でない → bad_file', await code(withDoc({ ...base, version: undefined })) === 'bad_file' && await code(withDoc({ ...base, version: '1' })) === 'bad_file');
  check('壊れた包み: ZIP でない → bad_file', await code(new Uint8Array([1, 2, 3, 4, 5])) === 'bad_file' && await code(new Uint8Array(100)) === 'bad_file');
  check('壊れた包み: character.json が無い', await code(zipStore(rest)) === 'bad_file');
  check('壊れた包み: JSON でない', await code(zipStore([{ name: 'character.json', data: enc.encode('{{') }, ...rest])) === 'bad_file');
  check('壊れた包み: 画像が無い', await code(zipStore([files[0], files[1]])) === 'bad_file');
  check('壊れた包み: 画像が PNG でない', await code(zipStore([files[0], files[1], ...rest.slice(1).map((f) => ({ name: f.name, data: enc.encode('not png') }))])) === 'bad_file');
  const clone = () => JSON.parse(JSON.stringify(base));
  const mut = async (f: (d: any) => void) => { const d = clone(); f(d); return code(withDoc(d)); };
  check('壊れた包み: width が数でない・null', await mut((d) => { d.width = 'x'; }) === 'bad_file' && await mut((d) => { d.width = null; }) === 'bad_file');
  check('壊れた包み: 関節の座標が数でない', await mut((d) => { d.joints.head.x = 'a'; }) === 'bad_file');
  check('壊れた包み: 関節が足りない', await mut((d) => { delete d.joints.hip; }) === 'bad_file');
  check('壊れた包み: 知らないスロット', await mut((d) => { d.slots.ghost = d.slots.head; }) === 'bad_file');
  check('壊れた包み: active が範囲外', await mut((d) => { d.slots.head.active = 9; }) === 'bad_file');
  check('壊れた包み: variants が空', await mut((d) => { d.slots.head.variants = []; }) === 'bad_file');
  check('壊れた包み: name が文字でない', await mut((d) => { d.name = 5; }) === 'bad_file');
  check('壊れた包み: view が不正', await mut((d) => { d.view = 'up'; }) === 'bad_file');
  check('壊れた包み: スキンの pick が不正', await mut((d) => { d.skins[0].pick.head = 7; }) === 'bad_file');
  check('壊れた包み: 自由なパーツの骨が不正', await mut((d) => { d.customSlots[0].bone = 'nope'; }) === 'bad_file');
  check('壊れた包み: x が文字', await mut((d) => { d.slots.head.variants[0].x = 'q'; }) === 'bad_file');
  check('壊れた包み: 絵の id が重なる', await mut((d) => { d.slots.head.variants[1].id = d.slots.head.variants[0].id; }) === 'bad_file');
  const ok = async (f: (d: any) => void) => { const d = clone(); f(d); return unpackCharacter(withDoc(d), png); };
  for (const [nm, w] of [['0', 0], ['小数', 100.5], ['巨大', 100000], ['負', -5]] as const) {
    check(`敵対的: width ${nm} → bad_file`, await mut((d) => { d.width = w; }) === 'bad_file' && await mut((d) => { d.height = w; }) === 'bad_file');
  }
  check('敵対的: 絵の位置がキャンバスから大きく外れている（±50 万画素を超える）→ bad_file', await mut((d) => { d.slots.head.variants[0].x = 1e6; }) === 'bad_file' && await mut((d) => { d.slots.head.variants[0].y = -1e6; }) === 'bad_file');
  check('敵対的: 位置が NaN 相当・文字 → bad_file', await mut((d) => { d.slots.head.variants[0].x = null; }) === 'bad_file');
  check('敵対的: NaN の関節（JSON の null）→ bad_file・巨大な関節はキャンバスに収める', await mut((d) => { d.joints.hip.y = null; }) === 'bad_file' && (await ok((d) => { d.joints.hip.y = 1e12; d.joints.hip.x = -5; })).character.joints.hip.y === H);
  check('敵対的: 数でない z・poseMatch → bad_file、巨大な poseMatch は丸める', await mut((d) => { d.z = { body: 'x' }; }) === 'bad_file' && await mut((d) => { d.poseMatch = null; }) === 'bad_file' && (await ok((d) => { d.poseMatch = 99; })).character.poseMatch === 1);
  const longName = 'あ'.repeat(41);
  const named = await ok((d) => {
    d.name = longName + '\u0007'; d.slots.head.variants[0].name = longName; d.skins[0].name = '\u0001' + longName; d.customSlots[0].name = longName;
  });
  check('敵対的: 41 字の名前は 40 字に切る・制御文字は落とす（キャラクター・バリエーション・スキン・自由なパーツ）', named.character.name.length === 40 && named.character.slots.head.variants[0].name.length === 40 && named.character.skins[0].name.length === 40 && named.character.customSlots[0].name.length === 40 && !/[\u0000-\u001f]/.test(named.character.name + named.character.skins[0].name));
  const evilPick = await ok((d) => {
    d.skins[0].pick = JSON.parse('{"constructor":null,"__proto__":"a1","toString":null,"ghost":"a1","head":"nope","body":"a3","armUpperL":null}');
  });
  const pk = evilPick.character.skins[0].pick;
  check('敵対的: pick は実在するスロットの実在する絵 id か null だけ残す', Object.keys(pk).sort().join() === 'armUpperL,body' && pk.body === 'a3' && pk.armUpperL === null && Object.getPrototypeOf(pk) === Object.prototype);
  const evilSlots = await mut((d) => { d.slots = JSON.parse('{"constructor":{"active":0,"variants":[]}}'); });
  check('敵対的: slots に constructor → bad_file', evilSlots === 'bad_file');
  check('敵対的: joints / z に __proto__ があっても落ちない・汚れない', await (async () => {
    const r2 = await ok((d) => { d.joints = { ...JSON.parse('{"__proto__":{"x":1,"y":1}}'), ...d.joints }; d.z = JSON.parse('{"__proto__":5}'); });
    return Object.keys(r2.character.joints).length === HUMANOID_BONES.length && Object.keys(r2.character.z).length === 0 && ({} as any).x === undefined;
  })());
  const bigPng = new Uint8Array(await sharp({ create: { width: 5000, height: 1, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 1 } } }).png().toBuffer());
  const bigFiles = zipStore([files[0], files[1], ...rest.slice(1).map((f) => ({ name: f.name, data: bigPng }))]);
  check('敵対的: PNG の長辺が 4096 超 → bad_file（復号の前に見る）', await code(bigFiles) === 'bad_file');
  let decoded = 0;
  const spyPng: PngCodec = { encode: png.encode, decode: async (b) => { decoded++; return png.decode(b); } };
  await rejects(unpackCharacter(bigFiles, spyPng));
  check('敵対的: 大きすぎる PNG は decode を呼ばない', decoded === 0);
  check('壊れていない包みは通る（試験の土台の確認）', await code(withDoc(base)) === 'ok');
  const noTpl = await unpackCharacter(zipStore([files[0], ...rest.filter((f) => f.name.startsWith('parts/'))]), png);
  check('包み: template.json が無ければ null', noTpl.template === null);
  const badTpl = await unpackCharacter(zipStore([files[0], { name: 'template.json', data: enc.encode('[') }, ...rest]), png);
  check('包み: template.json が壊れていれば null（キャラクターは読める）', badTpl.template === null && badTpl.character.name === c.name);
}

// ---- テンプレート ----
{
  const c = richChar();
  const t = templateFromCharacter(c, '  私の素体 ');
  check('templateFromCharacter: 名前・大きさ・関節・builtin false・user- の id', t.name === '私の素体' && t.width === W && t.height === H && t.builtin === false && /^user-[0-9a-f]{8}$/.test(t.id) && Object.keys(t.joints).length === HUMANOID_BONES.length && t.joints.head.x === c.joints.head.x && t.view === 'front');
  check('templateFromCharacter: 重なり順（z）を引き継ぐ', t.z !== undefined && t.z.body === c.z.body);
  check('templateFromCharacter: 同じ物は同じ id・名前か関節が違えば違う id', templateFromCharacter(c, '私の素体').id === t.id && templateFromCharacter(c, '別').id !== t.id && templateFromCharacter(setJoint(c, 'head', { x: 1, y: 1 }), '私の素体').id !== t.id);
  check('templateFromCharacter: 引数は不変・関節は別の物', snap(c) === snap(richChar()) && t.joints.head !== c.joints.head);
  check('templateFromCharacter: 空の名前は既定名', templateFromCharacter(c, ' ').name === 'マイ素体');
  const json = serializeTemplate({ ...t, slotNames: { armUpperL: '腕（手前）' } });
  const back = parseTemplate(json);
  check('parse/serialize: 往復で同じ', back.id === t.id && back.slotNames?.armUpperL === '腕（手前）' && JSON.stringify(back.joints) === JSON.stringify(t.joints) && back.z!.body === t.z!.body && back.builtin === false);
  const perr = (s: string) => { try { parseTemplate(s); return 'ok'; } catch (e) { return e instanceof RigError ? e.code : 'other'; } };
  check('parseTemplate: JSON でない・オブジェクトでない → bad_file', perr('{{') === 'bad_file' && perr('') === 'bad_file' && perr('null') === 'bad_file' && perr('[]') === 'bad_file');
  const mutate = (f: (d: any) => void) => { const d = JSON.parse(json); f(d); return perr(JSON.stringify(d)); };
  check('parseTemplate: 足りない・型が違う → bad_file', mutate((d) => { delete d.joints.hip; }) === 'bad_file' && mutate((d) => { delete d.name; }) === 'bad_file' && mutate((d) => { d.width = 'x'; }) === 'bad_file' && mutate((d) => { d.joints.head = { x: 'a', y: 1 }; }) === 'bad_file' && mutate((d) => { d.view = 'top'; }) === 'bad_file' && mutate((d) => { d.id = ''; }) === 'bad_file' && mutate((d) => { d.z = { a: 'x' }; }) === 'bad_file' && mutate((d) => { d.family = 'quad'; }) === 'bad_file' && mutate((d) => { d.width = 0; }) === 'bad_file');
  check('parseTemplate: 知らない版 → unsupported', mutate((d) => { d.version = 9; }) === 'unsupported');
  check('parseTemplate: 数でない座標（JSON の null）→ bad_file', mutate((d) => { d.joints.head.x = null; }) === 'bad_file');
}

// ---- unzip ----
{
  const enc = new TextEncoder();
  const files = [
    { name: 'a.txt', data: enc.encode('hello') },
    { name: 'dir/日本語.bin', data: new Uint8Array(1000).map((_, i) => i * 7) },
    { name: 'empty', data: new Uint8Array(0) },
  ];
  const out = await unzip(zipStore(files));
  check('unzip: zipStore の無圧縮を読める（名前・中身・UTF-8 名）', out.length === 3 && out[1].name === 'dir/日本語.bin' && out[1].data.every((v, i) => v === files[1].data[i]) && new TextDecoder().decode(out[0].data) === 'hello' && out[2].data.length === 0);

  function zipManual(items: { name: string; data: Uint8Array; method?: 0 | 8; crcOverride?: number; folder?: boolean }[]): Uint8Array {
    const parts: Uint8Array[] = [];
    const cd: Uint8Array[] = [];
    let pos = 0;
    for (const it of items) {
      const nm = enc.encode(it.name);
      const method = it.method ?? 8;
      const body = it.folder ? new Uint8Array(0) : method === 8 ? new Uint8Array(deflateRawSync(it.data)) : it.data;
      const crc = it.crcOverride ?? crc32(it.data);
      const lh = new Uint8Array(30 + nm.length);
      const dv = new DataView(lh.buffer);
      dv.setUint32(0, 0x04034b50, true); dv.setUint16(4, 20, true); dv.setUint16(6, 0x0800, true); dv.setUint16(8, method, true);
      dv.setUint32(14, crc, true); dv.setUint32(18, body.length, true); dv.setUint32(22, it.data.length, true); dv.setUint16(26, nm.length, true);
      lh.set(nm, 30);
      const ch = new Uint8Array(46 + nm.length);
      const cv = new DataView(ch.buffer);
      cv.setUint32(0, 0x02014b50, true); cv.setUint16(4, 20, true); cv.setUint16(6, 20, true); cv.setUint16(8, 0x0800, true); cv.setUint16(10, method, true);
      cv.setUint32(16, crc, true); cv.setUint32(20, body.length, true); cv.setUint32(24, it.data.length, true); cv.setUint16(28, nm.length, true); cv.setUint32(42, pos, true);
      ch.set(nm, 46);
      parts.push(lh, body); cd.push(ch);
      pos += lh.length + body.length;
    }
    const cdSize = cd.reduce((s, x) => s + x.length, 0);
    const eo = new Uint8Array(22);
    const ev = new DataView(eo.buffer);
    ev.setUint32(0, 0x06054b50, true); ev.setUint16(8, items.length, true); ev.setUint16(10, items.length, true); ev.setUint32(12, cdSize, true); ev.setUint32(16, pos, true);
    const all = [...parts, ...cd, eo];
    const res = new Uint8Array(all.reduce((s, x) => s + x.length, 0));
    let p = 0;
    for (const x of all) { res.set(x, p); p += x.length; }
    return res;
  }
  const text = enc.encode('abcabcabc'.repeat(2000));
  const mixed = await unzip(zipManual([{ name: 'z.txt', data: text }, { name: '日本.txt', data: enc.encode('こんにちは'), method: 0 }, { name: 'sub/', data: new Uint8Array(0), folder: true, method: 0 }]));
  check('unzip: deflate を読める・無圧縮との混在・フォルダの項目は飛ばす', mixed.length === 2 && mixed[0].data.length === text.length && mixed[0].data.every((v, i) => v === text[i]) && mixed[1].name === '日本.txt' && new TextDecoder().decode(mixed[1].data) === 'こんにちは', mixed.map((m) => m.name).join());
  const rnd = new Uint8Array(5000).map((_, i) => Math.imul(i + 1, 2654435761) >>> 24);
  const bigZ = await unzip(zipManual([{ name: 'r.bin', data: rnd }]));
  check('unzip: deflate（ほぼ乱数）', bigZ[0].data.length === 5000 && bigZ[0].data.every((v, i) => v === rnd[i]));
  const e1 = await rejects(unzip(zipManual([{ name: 'a', data: text, crcOverride: 123 }])));
  const zs = zipStore([{ name: 'a', data: enc.encode('hello') }]);
  zs[30 + 1] ^= 1; // 本体の 1 字目（名前 'a' の次）を変える
  const e2 = await rejects(unzip(zs));
  check('unzip: CRC 違いは Error（deflate・無圧縮とも）', e1 instanceof Error && /CRC/.test(e1.message) && e2 instanceof Error && /CRC/.test(e2.message), `${(e1 as Error)?.message} / ${(e2 as Error)?.message}`);
  const z = zipStore([{ name: 'a', data: enc.encode('hello world') }]);
  check('unzip: 途中で切れた・小さすぎる・でたらめは Error', (await rejects(unzip(z.subarray(0, z.length - 5)))) instanceof Error && (await rejects(unzip(new Uint8Array(3)))) instanceof Error && (await rejects(unzip(new Uint8Array(500).fill(7)))) instanceof Error);
  const trash = zipManual([{ name: 'a', data: text }]);
  for (let i = 31; i < 41; i++) trash[i] = 0xff; // deflate 本体を壊す
  check('unzip: deflate 本体の破損は Error', (await rejects(unzip(trash))) instanceof Error);
  const lie = zipManual([{ name: 'a', data: text }]);
  const cdPos = lie.length - 22 - (46 + 1);
  new DataView(lie.buffer).setUint32(cdPos + 24, 10, true); // 宣言した展開後の大きさを小さくする
  check('unzip: 展開後の大きさが宣言と違えば Error', (await rejects(unzip(lie))) instanceof Error);
  const m3 = zipStore([{ name: 'a', data: enc.encode('x') }]);
  new DataView(m3.buffer).setUint16(m3.length - 22 - 47 + 10, 14, true);
  check('unzip: 知らない圧縮方式は Error', (await rejects(unzip(m3))) instanceof Error);
  {
    const zeros = new Uint8Array(5 * 1024 * 1024);
    const zz = zipManual([{ name: 'z.bin', data: zeros, crcOverride: 0 }]);
    check('unzip: 小さい ZIP が大きく展開される（zip 爆弾）— 合計の上限で打ち切る', zz.length < 20000 && (await rejects(unzip(zz, { maxTotal: 1024 * 1024 }))) instanceof UnzipLimitError);
    check('unzip: 1 項目の上限（申告の大きさ）', (await rejects(unzip(zz, { maxEntry: 1024 * 1024 }))) instanceof UnzipLimitError);
    const two = zipManual([{ name: 'a', data: zeros.subarray(0, 700000) }, { name: 'b', data: zeros.subarray(0, 700000) }]);
    check('unzip: 1 項目は収まっても、合計で超えたら打ち切る', (await rejects(unzip(two, { maxTotal: 1000000 }))) instanceof UnzipLimitError);
    check('unzip: 数えるのは展開した分だけ（filter で外した項目は数えない）', (await unzip(two, { maxTotal: 1000000, filter: (n) => n === 'a' })).length === 1);
    const lieSize = zipManual([{ name: 'a', data: zeros }]);
    new DataView(lieSize.buffer).setUint32(lieSize.length - 22 - 47 + 24, 100, true);
    check('unzip: 申告の大きさを信じない（実際に出た分で切る）', (await rejects(unzip(lieSize, { maxTotal: 1024 * 1024 * 1024 }))) instanceof Error);
    const many = zipStore(Array.from({ length: 5000 }, (_, i) => ({ name: 'f' + i, data: new Uint8Array(0) })));
    check('unzip: 項目数の上限（既定 4,096）', (await rejects(unzip(many))) instanceof UnzipLimitError && (await unzip(many, { maxEntries: 6000 })).length === 5000);

    // .amchar に、指されていない巨大な項目
    const c = richChar();
    const fl = await unzip(await packCharacter(c, T, png));
    const junk = zipManual([
      ...fl.map((f2) => ({ name: f2.name, data: f2.data, method: 0 as const })),
      { name: 'junk.bin', data: new Uint8Array(1), crcOverride: 0 },
    ]);
    check('包み: 指されていない項目は展開されない（壊れた junk があっても開ける）', (await unpackCharacter(junk, png)).character.name === c.name);
    const bigJunk = new Uint8Array(300 * 1024 * 1024);
    const junk2 = zipManual([...fl.map((f2) => ({ name: f2.name, data: f2.data, method: 0 as const })), { name: 'junk.bin', data: bigJunk, crcOverride: 0 }]);
    check('包み: 展開すると 300MB の項目があっても開ける（指されていないので展開しない）', junk2.length < 1024 * 1024 && (await unpackCharacter(junk2, png)).character.name === c.name);
    const junk3 = zipManual(fl.map((f2) => ({ name: f2.name, data: f2.data, method: 0 as const })).concat(Array.from({ length: 5000 }, (_, i) => ({ name: 'j' + i, data: new Uint8Array(0), method: 0 as const }))));
    const e3 = await rejects(unpackCharacter(junk3, png));
    check('包み: 項目が多すぎる → too_large', e3 instanceof RigError && e3.code === 'too_large');
    const refBig = JSON.parse(new TextDecoder().decode(fl[0].data));
    refBig.loose = Array.from({ length: MAX_LOOSE + 1 }, (_, i) => ({ id: 'q' + i, name: 'q', file: 'parts/a1.png', x: 0, y: 0 }));
    const e4 = await rejects(unpackCharacter(zipStore([{ name: 'character.json', data: enc.encode(JSON.stringify(refBig)) }, ...fl.slice(1)]), png));
    check('包み: 未割り当てが上限を超える → bad_file', e4 instanceof RigError && e4.code === 'bad_file');
  }
  check('unzip: 空の ZIP は []', (await unzip(zipStore([]))).length === 0);
}

// ---- buildRigPsd ----
{
  const readBack = (b: Uint8Array) => readPsd(b, { useImageData: true, skipThumbnail: true });
  const cc = addVariant(richChar(), 'body', '赤い服', img(30, 40, [255, 0, 255, 255]), 5, 50);
  const psd = readBack(buildRigPsd(cc, T));
  const groups = psd.children ?? [];
  const names = groups.map((g) => g.name);
  check('PSD: 大きさ', psd.width === W && psd.height === H);
  const expectNames = slotsBackToFront(cc, T).filter((s) => cc.slots[s.id]).map((s) => s.name);
  check('PSD: 奥 → 手前の順（配列の後ろほど手前）・名前は slotLabel', names.filter((x) => x !== '未割り当て').join() === expectNames.join(), names.join());
  check('PSD: 未割り当てのグループは非表示でまとめる', groups.some((g) => g.name === '未割り当て' && g.hidden === true && g.children?.length === 1 && g.children[0].name === '余り'));
  const g = (nm: string) => groups.find((x) => x.name === nm)!;
  check('PSD: バリエーション 1 枚でもグループ', g('胴体').children!.length === 2 && g('上腕（左）').children!.length === 1 && g('上腕（左）').children![0].name === '基本');
  const head = g('頭').children!;
  check('PSD: variants[0] が一番上・active 以外は非表示', head[head.length - 1].name === '基本' && head[0].name === '笑顔' && head[0].hidden === true && !head[head.length - 1].hidden, head.map((x) => `${x.name}:${x.hidden}`).join());
  check('PSD: active を変えると表示が変わる', (() => { const h = readBack(buildRigPsd(setActive(cc, 'head', 1), T)).children!.find((x) => x.name === '頭')!.children!; return h[0].hidden !== true && h[h.length - 1].hidden === true; })());
  check('PSD: active -1 は全部非表示', readBack(buildRigPsd(setActive(cc, 'head', -1), T)).children!.find((x) => x.name === '頭')!.children!.every((x) => x.hidden === true));
  const body = g('胴体').children![1];
  check('PSD: 位置と画素', body.left === 5 && body.top === 50 && body.imageData!.width === 30 && body.imageData!.data[0] === 0 && body.imageData!.data[1] === 255);
  const sw = g('剣');
  check('PSD: 自由なパーツも出す', sw.children!.length === 1 && sw.children![0].left === 70);
  const one = readBack(buildRigPsd(C0, T));
  check('PSD: loose が無ければ「未割り当て」は出ない', !(one.children ?? []).some((x) => x.name === '未割り当て'));
  const sidePsd = readBack(buildRigPsd(C0, { ...T, view: 'side', slotNames: { head: '頭だよ' } }));
  check('PSD: slotLabel（slotNames）を使う', (sidePsd.children ?? []).some((x) => x.name === '頭だよ'));
  const withGuide = readBack(buildRigPsd(C0, T, { guide: img(W, H, [0, 0, 255, 255]) }));
  const gl = withGuide.children![0];
  check('PSD: guide は一番下・「ガイド」・不透明度 40%', gl.name === 'ガイド' && Math.abs((gl.opacity ?? 1) - 0.4) < 0.01 && withGuide.children!.length === one.children!.length + 1, `${gl.name} ${gl.opacity}`);
  const NDRAW = drawSlots(T).length;
  const emptyPsd = readBack(buildRigPsd(C0, T, { empty: true, guide: img(W, H, [0, 0, 255, 255]) }));
  const eg = emptyPsd.children!.filter((x) => x.name !== 'ガイド');
  check('PSD: empty はその体つきで描く全スロットのグループに空の「基本」を入れる（絵は入れない）', eg.length === NDRAW && eg.every((x) => x.children!.length === 1 && x.children![0].name === '基本' && !x.children![0].imageData) && emptyPsd.children![0].name === 'ガイド', String(eg.length));
  const emptyCustom = readBack(buildRigPsd(richChar(), T, { empty: true }));
  check('PSD: empty に自由なパーツも入る', emptyCustom.children!.some((x) => x.name === '剣') && emptyCustom.children!.length === NDRAW + 1, emptyCustom.children!.length + ' ' + NDRAW);
  const noPic = readBack(buildRigPsd(emptyCharacter(T, 'x', W, H), T));
  check('PSD: 絵が 1 枚も無くても書ける', (noPic.children ?? []).every((x) => !x.children) && noPic.width === W);
  const comp = psd.imageData!;
  const px = (x: number, y: number) => Array.from(comp.data.slice((y * comp.width + x) * 4, (y * comp.width + x) * 4 + 4));
  check('PSD: 合成画像は出している絵を重ねた物（頭が赤・胴が緑・外は透明）', px(15, 15).join() === '255,0,0,255' && px(30, 80).join() === '0,255,0,255' && px(190, 290)[3] === 0, `${px(15, 15)} ${px(30, 80)} ${px(190, 290)}`);
  check('PSD: 引数は不変', snap(C0) === frozen);
}

// ---- スロットごと移す（② の「別のスロットへ…」）----
{
  let c = emptyCharacter(T, '移す', W, H);
  for (const n of ['基本', '怒り', '笑顔']) c = addVariant(c, 'mouth', n, img(4, 4, [1, 2, 3, 255]), 5, 5);
  c = addSkin(setActive(c, 'mouth', 1), '怒り');
  c = addSkin(setActive(c, 'mouth', -1), 'なし');
  c = setActive(c, 'mouth', 2);
  c = { ...c, skins: c.skins.map((s, i) => (i === 0 ? { ...s, alts: { mouth: ['a3'] } } : s)) };
  const m = moveSlot(c, 'mouth', 'face');
  check('moveSlot: 空のスロットへは、出している絵のまま移る', !('mouth' in m.slots) && m.slots.face.active === 2 && m.slots.face.variants.map((v) => v.name).join() === '基本,怒り,笑顔');
  check('moveSlot: スキンの選び（null も）と色の写しも移る', applySkin(m, m.skins[0].id).slots.face.active === 1 && applySkin(m, m.skins[1].id).slots.face.active === -1 && m.skins[0].alts?.face?.join() === 'a3' && !('mouth' in m.skins[0].pick));
  const hid = moveSlot(setActive(c, 'mouth', -1), 'mouth', 'face');
  check('moveSlot: 出していないスロットは、移しても出さないまま', hid.slots.face.active === -1);
  const on = moveSlot(addVariant(c, 'face', '元', img(4, 4, [9, 9, 9, 255]), 0, 0), 'mouth', 'face');
  check('moveSlot: 絵のあるスロットへは後ろに足し、移し先の出している絵を保つ', on.slots.face.active === 0 && on.slots.face.variants.map((v) => v.name).join() === '元,基本,怒り,笑顔' && !('mouth' in on.slots));
  let full = c;
  for (let i = 0; i < RIG_MAX_VARIANTS - 2; i++) full = addVariant(full, 'face', `f${i}`, img(2, 2, [0, 0, 0, 255]), 0, 0);
  check('moveSlot: 全部入らなければ何もしない（途中まで移さない）', moveSlot(full, 'mouth', 'face') === full && moveSlot(c, 'mouth', 'mouth') === c && moveSlot(c, 'mouth', 'nazo') === c);
}

// ---- 横向きの素体から作った自分の素体 ----
{
  const side = BUILTIN_TEMPLATES.find((t) => t.view === 'side')!;
  const c = emptyCharacter(side, '横', side.width, side.height);
  const order = (t: RigTemplate) => slotsBackToFront(emptyCharacter(t, 'x', 10, 10), t).map((s) => s.id).join();
  const mine = templateFromCharacter(c, '私の横', { ...side, limits: { head: [-5, 5] } });
  check('templateFromCharacter: 素体の重なり（奥の腕・手前の脚）・名前・可動域を引き継ぐ', order(mine) === order(side) && JSON.stringify(mine.slotNames) === JSON.stringify(side.slotNames) && mine.limits?.head[1] === 5);
  check('templateFromCharacter: キャラクターで替えた重なりが勝つ', templateFromCharacter({ ...c, z: { armUpperL: 999 } }, 'x', side).z?.armUpperL === 999);
  check('templateFromCharacter: 向きの違う素体は使わない', templateFromCharacter(c, 'x', BUILTIN_TEMPLATES[0]).id === templateFromCharacter(c, 'x').id);
  check('素体の JSON: 可動域（limits）が往復で残る', JSON.stringify(parseTemplate(serializeTemplate(mine)).limits) === '{"head":[-5,5]}');
  let bad = '';
  try { parseTemplate(serializeTemplate({ ...mine, limits: { head: [5, -5] } })); } catch (e) { bad = e instanceof RigError ? e.code : 'other'; }
  check('素体の JSON: 上下が逆の可動域は bad_file', bad === 'bad_file');
}

console.log(`\n${passes} passed, ${failures} failed`);
process.exit(failures ? 1 : 0);
