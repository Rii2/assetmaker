// Run with: node --experimental-strip-types --no-warnings tests/rig-base.test.ts
// 10 アニメの土台（src/rig/math.ts・family.ts）の試験。
import {
  IDENTITY, angleOf, applyMat, dist, invert, mul, normDeg, rotate, scale, translate,
} from '../src/rig/math.ts';
import {
  activeAttachment, allSlots, boneDef, boneDir, boneOrder, childrenOf, familyOf, labelFor, slotDef, slotLabel,
  slotsBackToFront, slotZ, unitOf, usedBones, variantTag,
} from '../src/rig/family.ts';
import { HUMANOID, HUMANOID_BONES, HUMANOID_SLOTS } from '../src/rig/types.ts';
import type { Attachment, Mat, RigCharacter, RigTemplate, SlotContent, SlotDef, Vec2 } from '../src/rig/types.ts';

let passes = 0;
let failures = 0;
function check(name: string, ok: boolean, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
  if (ok) passes++; else failures++;
}
const near = (a: number, b: number, e = 1e-9) => Math.abs(a - b) <= e;
const nearP = (p: Vec2, x: number, y: number, e = 1e-9) => near(p.x, x, e) && near(p.y, y, e);
const nearM = (a: Mat, b: Mat, e = 1e-9) => a.every((v, i) => near(v, b[i], e));

// ---- math ----
{
  const a = mul(translate(10, 5), rotate(30));
  check('mul: IDENTITY は左右どちらでも変えない', nearM(mul(IDENTITY, a), a) && nearM(mul(a, IDENTITY), a));
  // 点には b が先に掛かる: translate(10,0)·scale(2,2) で (1,0) → (2,0) → (12,0)
  check('mul: 点には右の行列が先に掛かる', nearP(applyMat(mul(translate(10, 0), scale(2, 2)), { x: 1, y: 0 }), 12, 0));
  check('mul: 順を替えると結果が変わる', nearP(applyMat(mul(scale(2, 2), translate(10, 0)), { x: 1, y: 0 }), 22, 0));
  const m = mul(translate(7, -3), mul(rotate(37), scale(1.5, 0.8)));
  check('invert: m·m⁻¹ = 単位', nearM(mul(m, invert(m)), IDENTITY) && nearM(mul(invert(m), m), IDENTITY));
  const p = { x: 12.5, y: -4 };
  check('invert: 点が元に戻る', nearP(applyMat(invert(m), applyMat(m, p)), p.x, p.y));
  check('invert: 潰れた行列は IDENTITY', nearM(invert(scale(0, 1)), IDENTITY) && nearM(invert([0, 0, 0, 0, 5, 5]), IDENTITY));
  check('rotate(90): (1,0) → (0,1)（時計回り・y 下向き）', nearP(applyMat(rotate(90), { x: 1, y: 0 }), 0, 1));
  check('rotate(-90): (1,0) → (0,-1)', nearP(applyMat(rotate(-90), { x: 1, y: 0 }), 0, -1));
  check('rotate(180)・rotate(360)', nearP(applyMat(rotate(180), { x: 1, y: 0 }), -1, 0) && nearM(rotate(360), IDENTITY));
  check('rotate(45) は斜め', nearP(applyMat(rotate(45), { x: 1, y: 0 }), Math.SQRT1_2, Math.SQRT1_2));
  check('translate・scale', nearP(applyMat(translate(3, 4), { x: 1, y: 1 }), 4, 5) && nearP(applyMat(scale(2, 3), { x: 1, y: 1 }), 2, 3));
  check('rotate(a)·rotate(b) = rotate(a+b)', nearM(mul(rotate(20), rotate(25)), rotate(45)));
  const r = rotate(30);
  check('新しい値を返す（IDENTITY を使い回して壊さない）', rotate(0) !== IDENTITY && nearM(IDENTITY, [1, 0, 0, 1, 0, 0]) && r !== rotate(30));
  check('angleOf: 右 0・下 90・左 180・上 -90',
    near(angleOf({ x: 0, y: 0 }, { x: 5, y: 0 }), 0) && near(angleOf({ x: 0, y: 0 }, { x: 0, y: 5 }), 90)
    && near(angleOf({ x: 0, y: 0 }, { x: -5, y: 0 }), 180) && near(angleOf({ x: 0, y: 0 }, { x: 0, y: -5 }), -90));
  check('normDeg: 端は (−180, 180]', normDeg(180) === 180 && normDeg(-180) === 180 && normDeg(181) === -179 && normDeg(-181) === 179
    && normDeg(360) === 0 && normDeg(540) === 180 && normDeg(-540) === 180 && normDeg(0) === 0 && near(normDeg(720 + 45), 45));
  check('dist', near(dist({ x: 0, y: 0 }, { x: 3, y: 4 }), 5));
}

// ---- 骨 ----
{
  const order = boneOrder();
  check('boneOrder: 29 本・親が先', order.length === 29 && order.every((b, i) => b.parent === null || order.findIndex((x) => x.id === b.parent) < i));
  check('boneOrder: root が先頭', order[0].id === 'root');
  check('boneDef', boneDef('chest')?.parent === 'hip' && boneDef('nope') === null);
  check('childrenOf(head) に目・眉・口・前髪', (() => { const k = childrenOf('head'); return ['eyeL', 'eyeR', 'browL', 'browR', 'mouth', 'hairBack', 'hairFront'].every((i) => k.includes(i)); })());
  check('childrenOf: 葉は空・root は hip だけ', childrenOf('handL').length === 0 && childrenOf('root').join() === 'hip');
  check('childrenOf: 全部の子の合計 = 骨の数 - 1', HUMANOID_BONES.reduce((n, b) => n + childrenOf(b.id).length, 0) === HUMANOID_BONES.length - 1);
  check('familyOf(humanoid)', familyOf('humanoid') === HUMANOID);
}

// ---- スロット ----
const emptyChar = (over: Partial<RigCharacter> = {}): RigCharacter => ({
  version: 1, name: 't', family: 'humanoid', templateId: 'front-standard', view: 'front', width: 100, height: 200,
  joints: {}, slots: {}, customSlots: [], z: {}, skins: [], loose: [], poseMatch: 1, nextId: 1, ...over,
});
const tpl = (over: Partial<RigTemplate> = {}): RigTemplate => ({
  version: 1, id: 'front-standard', name: 't', family: 'humanoid', view: 'front', width: 100, height: 200, joints: {}, builtin: true, ...over,
});
const att = (id: string, name: string): Attachment => ({ id, name, image: { data: new Uint8ClampedArray(4), width: 1, height: 1 }, x: 0, y: 0 });
const custom: SlotDef = { id: 'c1', name: 'リボン', bone: 'hairFront', group: 'other', z: 5, custom: true };
{
  check('allSlots(null) は標準のみ', allSlots(null).length === HUMANOID_SLOTS.length);
  const c = emptyChar({ customSlots: [custom] });
  const s = allSlots(c);
  check('allSlots: 標準 + 自由なパーツ（後ろ）', s.length === HUMANOID_SLOTS.length + 1 && s[s.length - 1].id === 'c1');
  check('allSlots: 標準の配列を壊さない', HUMANOID_SLOTS.length === allSlots(null).length && allSlots(null) !== (HUMANOID_SLOTS as unknown));
  check('slotDef: 標準・自由・無い', slotDef(null, 'body')?.bone === 'chest' && slotDef(c, 'c1')?.name === 'リボン' && slotDef(null, 'c1') === null && slotDef(c, 'zz') === null);

  const body = HUMANOID_SLOTS.find((x) => x.id === 'body')!;
  check('slotZ: 既定', slotZ(emptyChar(), tpl(), 'body') === body.z);
  check('slotZ: t.z が既定に勝つ', slotZ(emptyChar(), tpl({ z: { body: 999 } }), 'body') === 999);
  check('slotZ: c.z が t.z に勝つ', slotZ(emptyChar({ z: { body: -5 } }), tpl({ z: { body: 999 } }), 'body') === -5);
  check('slotZ: c.z = 0 も有効', slotZ(emptyChar({ z: { body: 0 } }), tpl({ z: { body: 999 } }), 'body') === 0);
  check('slotZ: 自由なパーツ', slotZ(c, tpl(), 'c1') === 5);

  const back = slotsBackToFront(emptyChar(), tpl());
  check('slotsBackToFront: 既定は標準の並び', back.map((x) => x.id).join() === HUMANOID_SLOTS.map((x) => x.id).join());
  const back2 = slotsBackToFront(emptyChar({ z: { hairBack: 9999 } }), tpl());
  check('slotsBackToFront: z を上書きすると最前へ', back2[back2.length - 1].id === 'hairBack' && back2.length === HUMANOID_SLOTS.length);
  const back3 = slotsBackToFront(c, tpl());
  check('slotsBackToFront: 自由なパーツ（z 5）が最奥', back3[0].id === 'c1');
  const tie = slotsBackToFront(emptyChar({ z: { body: 10, hairBack: 10 } }), tpl());
  const ids = tie.map((x) => x.id);
  check('slotsBackToFront: z が同じなら既定の順（hairBack が body より先）', ids.indexOf('hairBack') < ids.indexOf('body') && tie.slice(0, 2).map((x) => x.id).join() === 'hairBack,body');
  check('slotsBackToFront: 横向きの t.z', (() => { const r = slotsBackToFront(emptyChar(), tpl({ view: 'side', z: { armUpperL: 1 } })); return r[0].id === 'armUpperL'; })());
}

// ---- 名前 ----
{
  check('labelFor: 正面は変えない', labelFor('front', '目（左）') === '目（左）');
  check('labelFor: 横向きは 左 → 奥・右 → 手前', labelFor('side', '目（左）') === '目（奥）' && labelFor('side', '上腕（右）') === '上腕（手前）');
  check('labelFor: 左右が無い名前はそのまま', labelFor('side', '胴体') === '胴体');
  check('labelFor: 両方入っていても', labelFor('side', '左（左）と右（右）') === '左（奥）と右（手前）');
  const d = HUMANOID_SLOTS.find((x) => x.id === 'handL')!;
  check('slotLabel: 既定は labelFor', slotLabel(tpl(), d) === '手（左）' && slotLabel(tpl({ view: 'side' }), d) === '手（奥）');
  check('slotLabel: t.slotNames が勝つ', slotLabel(tpl({ view: 'side', slotNames: { handL: '手前の手' } }), d) === '手前の手');
}

// ---- usedBones ----
{
  const sc = (v: string): SlotContent => ({ variants: [att('a', v)], active: 0 });
  check('usedBones: 空は空', usedBones(emptyChar()).size === 0);
  const u = usedBones(emptyChar({ slots: { eyeL: sc('基本') } }));
  check('usedBones: 目 → eyeL と親すべて（head・neck・chest・hip・root）', ['eyeL', 'head', 'neck', 'chest', 'hip', 'root'].every((b) => u.has(b)) && u.size === 6);
  const u2 = usedBones(emptyChar({ slots: { handL: sc('基本'), footR: sc('基本') } }));
  check('usedBones: 手と足', ['handL', 'armLowerL', 'armUpperL', 'footR', 'legLowerR', 'legUpperR', 'chest', 'hip', 'root'].every((b) => u2.has(b)) && !u2.has('head') && !u2.has('footL'));
  check('usedBones: バリエーションが空のスロットは数えない', usedBones(emptyChar({ slots: { eyeL: { variants: [], active: -1 } } })).size === 0);
  check('usedBones: active -1 でも絵があれば数える', usedBones(emptyChar({ slots: { mouth: { variants: [att('a', 'x')], active: -1 } } })).has('mouth'));
  check('usedBones: 自由なパーツの骨', usedBones(emptyChar({ customSlots: [custom], slots: { c1: sc('基本') } })).has('hairFront'));
  check('usedBones: 同じ骨の複数スロット（body・bodyAcc）', usedBones(emptyChar({ slots: { body: sc('a'), bodyAcc: sc('b') } })).size === 3);
}

// ---- variantTag ----
{
  check('variantTag: 閉じ目・とじ目・closed・blink', variantTag('閉じ目') === 'closed' && variantTag('とじ目') === 'closed' && variantTag('closed') === 'closed' && variantTag('blink') === 'closed');
  check('variantTag: 開き口・開け・open', variantTag('開き口') === 'open' && variantTag('口 開け') === 'open' && variantTag('open') === 'open');
  check('variantTag: 大小・全角半角をそろえる', variantTag('CLOSED') === 'closed' && variantTag('Ｏｐｅｎ') === 'open' && variantTag('Ｂｌｉｎｋ') === 'closed' && variantTag('目_Close') === 'closed');
  check('variantTag: 「あ」だけの名前は open', variantTag('あ') === 'open' && variantTag(' あ ') === 'open' && variantTag('ａ') === null);
  check('variantTag: 「あたま」「あんず」は open にしない', variantTag('あたま') === null && variantTag('あんず') === null && variantTag('口あ') === null);
  check('variantTag: 無印は null', variantTag('基本') === null && variantTag('') === null && variantTag('笑顔') === null);
  check('variantTag: 両方に当たれば closed を優先', variantTag('open と closed') === 'closed' && variantTag('開き閉じ') === 'closed');
  check('variantTag: 語を含むか', variantTag('目（閉じ）') === 'closed' && variantTag('mouth_open_2') === 'open');
}

// ---- activeAttachment ----
{
  const v = [att('a', '基本'), att('b', '閉じ目'), att('c', '開き')];
  const c0: SlotContent = { variants: v, active: 0 };
  check('activeAttachment: content なし → null', activeAttachment(undefined) === null && activeAttachment(undefined, 'closed') === null);
  check('activeAttachment: active -1 → null（tag があっても）', activeAttachment({ variants: v, active: -1 }) === null && activeAttachment({ variants: v, active: -1 }, 'closed') === null);
  check('activeAttachment: tag なし → active', activeAttachment(c0)?.id === 'a' && activeAttachment({ variants: v, active: 2 })?.id === 'c' && activeAttachment(c0, null)?.id === 'a');
  check('activeAttachment: tag があり印のバリエーションがあればそれ', activeAttachment(c0, 'closed')?.id === 'b' && activeAttachment(c0, 'open')?.id === 'c');
  check('activeAttachment: 印のバリエーションが無ければ active', activeAttachment({ variants: [att('a', '基本'), att('c', '開き')], active: 0 }, 'closed')?.id === 'a');
  check('activeAttachment: 範囲外 → null', activeAttachment({ variants: v, active: 5 }) === null && activeAttachment({ variants: [], active: 0 }) === null && activeAttachment({ variants: [], active: 0 }, 'open') === null);
}

// ---- unitOf・boneDir ----
{
  const j = { hip: { x: 50, y: 150 }, neck: { x: 50, y: 70 }, chest: { x: 50, y: 100 }, armUpperL: { x: 40, y: 80 }, armLowerL: { x: 40, y: 120 }, handL: { x: 40, y: 150 } };
  check('unitOf: 腰 → 首', near(unitOf(j), 80));
  check('unitOf: 1 未満・欠けは 1', unitOf({ hip: { x: 0, y: 0 }, neck: { x: 0.2, y: 0 } }) === 1 && unitOf({}) === 1);
  check('boneDir: 上腕（左）→ 前腕 = 下向き 90 度', near(boneDir(j, 'armUpperL')!, 90));
  check('boneDir: hip → chest = 真上 -90', near(boneDir(j, 'hip')!, -90));
  check('boneDir: aim が無い骨・関節が欠けた骨は null', boneDir(j, 'handL') === null && boneDir(j, 'head') === null && boneDir(j, 'legUpperL') === null && boneDir(j, 'zzz') === null);
}

console.log(`\n${passes} 件成功・${failures} 件失敗`);
process.exit(failures ? 1 : 0);
