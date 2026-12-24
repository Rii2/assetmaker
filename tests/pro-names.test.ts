// Run with: node --experimental-strip-types --no-warnings tests/pro-names.test.ts
// NAMES: 絵の名前を変えた後に、名前で指している動きを直す計算（rig/rename-refs.ts）と store.commitMotions。
// 絵の名前の付け方（rig/character.ts）: 同じスロットに同じ名前を作らない・元の絵の名前を変えたら色違いの写しの名前も変える。
import type { RGBAImage } from '../src/core/types.ts';
import { validateAnimation } from '../src/rig/anim.ts';
import { addCustomSlot, addSkin, addVariant, applySkin, assignLoose, emptyCharacter, moveSlot, moveVariant, removeAttachment, renameSkin, renameVariant, setActive, updateSkin } from '../src/rig/character.ts';
import { addParts, kindOf } from '../src/rig/face/variant.ts';
import type { VariantPlan } from '../src/rig/face/variant.ts';
import { mouthName, pickAttachment, variantTag, wornAlts } from '../src/rig/family.ts';
import { duplicateMotion, newMotion } from '../src/rig/motion-edit.ts';
import { packCharacter, unpackCharacter } from '../src/rig/package.ts';
import { addPngVariant } from '../src/rig/panel-model.ts';
import { makeColorSkins } from '../src/rig/recolor.ts';
import type { RGB } from '../src/rig/recolor.ts';
import { renameRefs } from '../src/rig/rename-refs.ts';
import { solve } from '../src/rig/skeleton.ts';
import { createRigStore } from '../src/rig/store.ts';
import { BUILTIN_TEMPLATES } from '../src/rig/templates.ts';
import type { PngCodec, RigAnimation, RigCharacter, RigStoreEvent, RigView, SlotTrack, SwapKey } from '../src/rig/types.ts';
import { ownMotionsFor } from '../src/rig/ui-motion-model.ts';

let passes = 0;
let failures = 0;
function check(name: string, ok: boolean, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
  if (ok) passes++; else failures++;
}

const T = BUILTIN_TEMPLATES[0];
const img = { data: new Uint8ClampedArray(4), width: 1, height: 1 };
const add = (c: RigCharacter, slot: string, ...names: string[]): RigCharacter => names.reduce((x, n) => addVariant(x, slot, n, img, 0, 0), c);
const vid = (c: RigCharacter, slot: string, i: number): string => c.slots[slot].variants[i].id;
/** 番号を付けずに、そのままの名前にする。同じ名前の絵が 2 枚あるキャラクター（.amchar から開いた物・前の版で作った物にだけ在る）を組む。 */
const named = (c: RigCharacter, slot: string, id: string, name: string): RigCharacter =>
  ({ ...c, slots: { ...c.slots, [slot]: { ...c.slots[slot], variants: c.slots[slot].variants.map((v) => (v.id === id ? { ...v, name } : v)) } } });
const addRaw = (c: RigCharacter, slot: string, ...names: string[]): RigCharacter =>
  names.reduce((x, n) => { const y = addVariant(x, slot, '仮', img, 0, 0); return named(y, slot, y.slots[slot].variants.at(-1)!.id, n); }, c);
const listed = (c: RigCharacter, slot = 'eyeL'): string => c.slots[slot].variants.map((v) => v.name).join();
const key = (t: number, pick?: string | null): SwapKey => ({ t, tag: null, ...(pick !== undefined ? { pick } : {}) });
const motion = (id: string, tracks: SlotTrack[], extra: Partial<RigAnimation> = {}): RigAnimation =>
  ({ ...newMotion('front', { name: id, duration: 1, loop: false, id: `user-${id}` }), slotTracks: tracks, ...extra });
const picks = (a: RigAnimation | undefined, i = 0): string => JSON.stringify(a?.slotTracks?.[i].tags?.map((k) => k.pick) ?? null);
/** キーが指す絵の id（出さない = null）。行の名前のスロット（自分のパーツは id）で引く。 */
const shown = (c: RigCharacter, slotId: string, k: SwapKey): string | null => pickAttachment(slotId, c.slots[slotId], k)?.id ?? null;

const base = add(add(emptyCharacter(T, 'a', 100, 100), 'eyeL', '基本', '笑い目', 'Wink'), 'eyeR', '基本', '笑い目');
const walk = motion('a', [{ slot: 'eyeL', tags: [key(0, '笑い目'), key(0.5, 'ｗｉｎｋ'), key(0.7, null), key(0.8), key(1, 'ない名前')] }, { slot: 'eyeR', tags: [key(0, '笑い目')] }]);
const keep = JSON.stringify(walk);

// ---- 名前を変える ----
const r1 = renameVariant(base, 'eyeL', vid(base, 'eyeL', 1), 'にっこり');
check('直す前の形: 名前を変えると、古い名前のキーは別の絵になる', shown(r1, 'eyeL', key(0, '笑い目')) === vid(base, 'eyeL', 0));
const f1 = renameRefs(base, r1, [walk]);
check('完全に同じ名前: 当たるキーだけ新しい名前・別のスロットの同じ名前はそのまま', f1.length === 1 && picks(f1[0]) === '["にっこり","ｗｉｎｋ",null,null,"ない名前"]' && picks(f1[0], 1) === '["笑い目"]', picks(f1[0]) + picks(f1[0], 1));
check('pick を持たないキーに pick を足さない', !Object.hasOwn(f1[0].slotTracks![0].tags![3], 'pick'));
check('元の動きは書き換えない', JSON.stringify(walk) === keep);
check('pick 以外・行の順・キーの順は同じ', JSON.stringify(f1[0]).replace('にっこり', '笑い目') === keep);
check('直した動きは validateAnimation に通る', validateAnimation(f1[0]).length === 0, validateAnimation(f1[0]).join(' / '));
const r2 = renameVariant(base, 'eyeL', vid(base, 'eyeL', 2), 'ウインク');
check('全角半角・大小だけ違う指し方も直す', picks(renameRefs(base, r2, [walk])[0]) === '["笑い目","ウインク",null,null,"ない名前"]', picks(renameRefs(base, r2, [walk])[0]));
const r3 = renameVariant(base, 'eyeL', vid(base, 'eyeL', 2), 'WINK');
check('大小だけの名前の変え方でも、新しい名前に替える', renameRefs(base, r3, [walk])[0]?.slotTracks![0].tags![1].pick === 'WINK');
check('名前を変えていなければ返さない', renameRefs(base, base, [walk]).length === 0);
const hidden = setActive(base, 'eyeL', -1);
check('出さない（active -1）スロットでも指し先の名前は直す', renameRefs(hidden, renameVariant(hidden, 'eyeL', vid(base, 'eyeL', 1), 'にっこり'), [walk])[0]?.slotTracks![0].tags![0].pick === 'にっこり');

// ---- 同じ名前の絵が 2 枚 ----
const two = addRaw(emptyCharacter(T, 'b', 100, 100), 'eyeL', '基本', '笑', '笑');
const one = motion('b', [{ slot: 'eyeL', tags: [key(0, '笑')] }]);
check('同じ名前が 2 枚: 後の方の名前が変わっても直さない', renameRefs(two, renameVariant(two, 'eyeL', vid(two, 'eyeL', 2), '泣'), [one]).length === 0);
check('同じ名前が 2 枚: 先に当たる方の名前が変われば直す', picks(renameRefs(two, renameVariant(two, 'eyeL', vid(two, 'eyeL', 1), '泣'), [one])[0]) === '["泣"]');
// 新しい名前と同じ名前の絵が先に在ると、名前ではその絵を指せない（替えると先の絵に変わり、名前を戻しても戻らない）
const wink = motion('w', [{ slot: 'eyeL', tags: [key(0, 'Wink')] }]);
const clash = named(base, 'eyeL', vid(base, 'eyeL', 2), '笑い目');
const w1 = renameRefs(base, clash, [wink]);
check('新しい名前の絵が先に在る: 替えない（別の絵を指させない）', w1.length === 0, picks(w1[0]));
const unclash = renameVariant(clash, 'eyeL', vid(base, 'eyeL', 2), 'Wink');
const w2 = renameRefs(clash, unclash, [w1[0] ?? wink])[0] ?? w1[0] ?? wink;
check('新しい名前の絵が先に在る: 名前を戻せば、また同じ絵に当たる', shown(unclash, 'eyeL', w2.slotTracks![0].tags![0]) === vid(base, 'eyeL', 2));
check('新しい名前の絵が後に在る: 名前で指せるので直す', picks(renameRefs(base, named(base, 'eyeL', vid(base, 'eyeL', 1), 'Wink'), [motion('l', [{ slot: 'eyeL', tags: [key(0, '笑い目')] }])])[0]) === '["Wink"]');

// ---- 合わない動き ----
const others = [
  motion('side', walk.slotTracks!, { views: ['side'] }),
  motion('quad', walk.slotTracks!, { family: 'quadruped' }),
  motion('built', walk.slotTracks!, { builtin: true }),
  { ...motion('none', []), slotTracks: undefined },
];
check('向き・骨格の型が合わない動き・組み込みの動き・絵の行の無い動きは返さない', renameRefs(base, r1, others).length === 0);
check('合う動きだけを返す', renameRefs(base, r1, [...others, walk]).map((m) => m.id).join() === walk.id);
/** 素体 t のキャラクターで「笑い目」の名前を変えた時に、list の中で直る動きの id。 */
const fixedOn = (t: typeof T, list: readonly RigAnimation[]): string => {
  const c = add(emptyCharacter(t, 'v', 100, 100), 'eyeL', '基本', '笑い目');
  return renameRefs(c, renameVariant(c, 'eyeL', vid(c, 'eyeL', 1), 'にっこり'), list).map((m) => m.id).join();
};
check('斜めのキャラクター: 正面で作った動きも使えるので直す（横向きの物は使えない）', fixedOn(BUILTIN_TEMPLATES.find((t) => t.view === 'quarter')!, [walk, others[0]]) === walk.id);
const VIEWS: RigView[][] = [['front'], ['side'], ['quarter'], ['front', 'side'], ['front', 'quarter'], ['side', 'quarter'], ['front', 'side', 'quarter']];
const made = (['humanoid', 'quadruped'] as const).flatMap((family) => VIEWS.map((views) => motion(`${family}-${views.join('-')}`, walk.slotTracks!, { family, views })));
const apart = BUILTIN_TEMPLATES.filter((t) => fixedOn(t, made) !== ownMotionsFor(made, t.view, t.family).map((m) => m.id).join());
check('どの素体でも、画面の「自分の動き」に出る物を全部直し、出ない物は直さない', BUILTIN_TEMPLATES.length >= 11 && apart.length === 0, apart.map((t) => t.id).join());

// ---- 自分で足したパーツ ----
const p1 = addCustomSlot(base, '羽', 'chest');
const wings = add(p1.character, p1.slotId, '閉じた羽', '広げた羽');
const flap = motion('c', [{ slot: '@羽', tags: [key(0, '広げた羽')] }, { slot: '@尾', tags: [key(0, '広げた羽')] }]);
const fw = renameRefs(wings, renameVariant(wings, p1.slotId, vid(wings, p1.slotId, 1), '大きい羽'), [flap]);
check('自分のパーツの行（@名前）を直す・持っていないパーツの行はそのまま', picks(fw[0]) === '["大きい羽"]' && picks(fw[0], 1) === '["広げた羽"]');
const p2 = addCustomSlot(wings, '羽', 'chest');
const pair = add(p2.character, p2.slotId, '広げた羽');
const only = renameVariant(pair, p1.slotId, vid(pair, p1.slotId, 1), '大きい羽');
check('同じ名前のパーツが 2 つ: 片方だけ変えた時は、行を共用するので直さない', renameRefs(pair, only, [flap]).length === 0);
const both = renameVariant(only, p2.slotId, vid(pair, p2.slotId, 0), '大きい羽');
check('同じ名前のパーツが 2 つ: 両方を同じ名前にすれば直す', picks(renameRefs(pair, both, [flap])[0]) === '["大きい羽"]');
const half = add(p2.character, p2.slotId, '閉じた羽');
check('同じ名前のパーツが 2 つ: 指した絵が片方にだけ在る時も直す', picks(renameRefs(half, renameVariant(half, p1.slotId, vid(half, p1.slotId, 1), '大きい羽'), [flap])[0]) === '["大きい羽"]');

// ---- 乱数 300 通り ----
let seed = 12345;
const rnd = (n: number): number => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor((seed / 2147483648) * n); };
const WORDS = ['笑', '笑い目', 'Smile', 'smile', 'ｓｍｉｌｅ', 'S mile', '閉じ', '開き', 'あ', 'A', '基本', '怒り'];
const word = (): string => WORDS[rnd(WORDS.length)];
for (const [label, put, rename] of [['開いた物（同じ名前もある）', addRaw, named], ['足して名前を変えた物', add, renameVariant]] as const) {
let changedN = 0; let unreachable = 0; let stolen = 0; const bad: string[] = [];
for (let n = 0; n < 300; n++) {
  const slot = rnd(2) ? 'mouth' : 'eyeL';
  let before = put(emptyCharacter(T, 'r', 100, 100), slot, ...Array.from({ length: 2 + rnd(4) }, word));
  if (rnd(5) === 0) before = setActive(before, slot, -1);
  const vs = before.slots[slot].variants;
  const target = vs[rnd(vs.length)];
  const after = rename(before, slot, target.id, word());
  const renamed = after.slots[slot].variants.find((v) => v.id === target.id)!.name;
  const m = motion('r', [{ slot, tags: [0, 0.25, 0.5, 0.75, 1].map((t) => (rnd(8) === 0 ? key(t, null) : key(t, word()))) }]);
  const got = renameRefs(before, after, [m]);
  const fixed = got[0] ?? m;
  if (got.length) changedN++;
  if (got.length && validateAnimation(fixed).length) bad.push(`${n}: validate`);
  if (got.length && JSON.stringify(got[0]) === JSON.stringify(m)) bad.push(`${n}: 変わっていないのに返した`);
  // 絵の差は active を出した状態で比べる（出さないスロットは全部 null になる）
  const on = (c: RigCharacter): RigCharacter => (c.slots[slot].active < 0 ? setActive(c, slot, 0) : c);
  m.slotTracks![0].tags!.forEach((k, i) => {
    const k2 = fixed.slotTracks![0].tags![i];
    const was = shown(on(before), slot, k);
    const now = shown(on(after), slot, k2);
    // 当たっていたか: pick がある時と無い時で同じ絵でも、名前そのもの（そろえた形）が在るかで見る
    const fold = (s: string): string => s.normalize('NFKC').toLowerCase().replace(/\s+/g, '');
    const held = typeof k.pick === 'string' && vs.some((v) => fold(v.name) === fold(k.pick as string));
    const hitTarget = held && was === target.id;
    const list = after.slots[slot].variants;
    const taken = list.findIndex((v) => v.name === renamed) < list.findIndex((v) => v.id === target.id); // 新しい名前の絵が先に在る（名前では指せないので、替えない）
    if (k2.pick !== (hitTarget && renamed !== target.name && !taken ? renamed : k.pick)) bad.push(`${n}.${i}: pick ${k.pick} → ${k2.pick}（${target.name} → ${renamed}）`);
    if (was === now) return;
    // 名前では指し切れない 2 通りだけは、絵が変わってよい（報告する限り）
    if (hitTarget && taken) unreachable++;
    else if (held && !hitTarget && fold(renamed) === fold(k.pick as string)) stolen++;
    else if (!held && typeof k.pick === 'string' && fold(renamed) === fold(k.pick)) stolen++; // 無かった名前が、名前を変えた絵に当たり始めた
    else bad.push(`${n}.${i}: 絵が変わった ${k.pick} → ${k2.pick}（${target.name} → ${renamed}）`);
  });
}
check(`乱数 300 通り・${label}: 直した後も同じ絵（指し切れない形を除く）`, bad.length === 0, bad.slice(0, 3).join(' / '));
check(`乱数 300 通り・${label}: 直す形が十分に出ている・除いた形は少数`, changedN >= 30 && unreachable + stolen < 200 && (rename === named || unreachable === 0), `直した ${changedN}・同じ名前が先に在る ${unreachable}・新しい名前が、ほかの絵を指していた（または外れていた）キーの指し方に当たった ${stolen}`);
}

// ---- 同じスロットに、同じ名前の絵を作らない ----
{
  const [smile, winkId] = [vid(base, 'eyeL', 1), vid(base, 'eyeL', 2)];
  const late = renameVariant(base, 'eyeL', winkId, '笑い目'); const early = renameVariant(base, 'eyeL', smile, 'Wink');
  check('名前を変えて重なる: 後から来た方が「笑い目 2」。前からの名前は、前からの絵のまま（並びが先でも後でも）', listed(late) === '基本,笑い目,笑い目 2' && shown(late, 'eyeL', key(0, '笑い目')) === smile && listed(early) === '基本,Wink 2,Wink' && shown(early, 'eyeL', key(0, 'Wink')) === winkId, `${listed(late)} / ${listed(early)}`);
  check('名前を変えて重なる: 名前を変えた絵を指していたキーは、番号の付いた名前に直る', picks(renameRefs(base, late, [wink])[0]) === '["笑い目 2"]' && shown(late, 'eyeL', key(0, '笑い目 2')) === winkId);
  const more = add(base, 'eyeL', '笑い目', '笑い目', 'ＷＩＮＫ', 'wink', '笑い 目');
  check('続けて足す: 2・3・…（全角半角・大小の違いは同じ名前・空白の有無は別の名前）', listed(more) === '基本,笑い目,Wink,笑い目 2,笑い目 3,ＷＩＮＫ 2,wink 3,笑い 目', listed(more));
  check('別のスロットの同じ名前・自分自身は、重なりに数えない', listed(add(base, 'eyeR', 'Wink'), 'eyeR') === '基本,笑い目,Wink' && listed(renameVariant(base, 'eyeL', winkId, 'ｗｉｎｋ')) === '基本,笑い目,ｗｉｎｋ');
  check('変わらない時は何もしない（今と同じ名前・番号を付けると今と同じ名前・同じ名前が 2 枚ある開いた物）', renameVariant(base, 'eyeL', smile, ' 笑い目 ') === base && renameVariant(more, 'eyeL', vid(more, 'eyeL', 3), '笑い目') === more && renameVariant(two, 'eyeL', vid(two, 'eyeL', 2), '笑') === two);
  const thrice = (name: string): string[] => add(emptyCharacter(T, 'n', 100, 100), 'eyeL', name, name, name).slots.eyeL.variants.map((v) => v.name);
  check('40 字を超える時は頭の側を詰める（絵文字の途中で切らない・空白を重ねない）', thrice('あ'.repeat(40)).join() === [40, 38, 38].map((n, i) => 'あ'.repeat(n) + ['', ' 2', ' 3'][i]).join() && thrice(`x${'👍'.repeat(19)}y`)[1] === `x${'👍'.repeat(18)} 2` && thrice(`${'あ'.repeat(37)} い`)[2] === `${'あ'.repeat(37)} 3`, thrice(`x${'👍'.repeat(19)}y`)[1]);
  // 足す入り口: PNG・AI の差分・未割り当て・別のスロットから
  const dot: RGBAImage = { data: new Uint8ClampedArray(16).fill(255), width: 2, height: 2 };
  const twice = (f: (c: RigCharacter) => RigCharacter): RigCharacter => f(f(base));
  const png2 = twice((c) => { const r = addPngVariant(c, 'eyeL', '夏', dot); return 'character' in r ? r.character : c; });
  const ai = (id: 'eyesSmile' | 'eyesClosed'): RigCharacter => twice((c) => addParts(c, { kind: kindOf(id) } as VariantPlan, [{ slot: 'eyeL', image: dot, x: 0, y: 0 }]));
  check('PNG を同じ名前で 2 回・差分を AI で 2 回', listed(png2) === '基本,笑い目,Wink,夏,夏 2' && listed(ai('eyesSmile')) === '基本,笑い目,Wink,笑い目（AI）,笑い目（AI） 2', `${listed(png2)} / ${listed(ai('eyesSmile'))}`);
  check('AI の「閉じ」を 2 回: 番号が付いても、今までどおり後から足した方が印で選ばれる', listed(ai('eyesClosed')) === '基本,笑い目,Wink,閉じ（AI） 2,閉じ（AI）' && pickAttachment('eyeL', ai('eyesClosed').slots.eyeL, { tag: 'closed' })?.name === '閉じ（AI） 2');
  const stray: RigCharacter = { ...base, loose: [{ id: 'a90', name: 'WINK', image: img, x: 0, y: 0 }], nextId: 91 };
  check('未割り当てから入れる・別のスロットから移す・スロットごと移す', listed(assignLoose(stray, 'a90', 'eyeL')) === '基本,笑い目,Wink,WINK 2' && listed(assignLoose(stray, 'a90', 'eyeL', '基本')) === '基本,笑い目,Wink,基本 2'
    && listed(moveVariant(base, 'eyeR', vid(base, 'eyeR', 1), 'eyeL')) === '基本,笑い目,Wink,笑い目 2' && listed(moveSlot(base, 'eyeR', 'eyeL')) === '基本,笑い目,Wink,基本 2,笑い目 2' && listed(moveSlot(base, 'eyeR', 'mouth'), 'mouth') === '基本,笑い目');
  check('重ならない絵は、同じ物のまま入る', assignLoose(stray, 'a90', 'eyeR').slots.eyeR.variants[2] === stray.loose[0] && moveVariant(base, 'eyeL', winkId, 'eyeR').slots.eyeR.variants[2] === base.slots.eyeL.variants[2]);
  const codec: PngCodec = { async encode() { return new Uint8Array([1]); }, async decode() { return img; } };
  check('同じ名前が 2 枚ある .amchar を開いても、名前を直さない', listed((await unpackCharacter(await packCharacter(two, T, codec), codec)).character) === '基本,笑,笑');
}

// ---- 元の絵の名前を変えたら、色違いの写しの名前も ----
{
  const RED: RGB = [220, 40, 40]; const GREEN: RGB = [40, 200, 60]; const BLUE: RGB = [40, 60, 210];
  const block = (w: number, h: number, rgb: RGB): RGBAImage => { const data = new Uint8ClampedArray(w * h * 4); for (let i = 0; i < data.length; i += 4) data.set([...rgb, 255], i); return { data, width: w, height: h }; };
  /** 赤い絵を足す（1 枚ごとに場所と大きさが違う）。 */
  const paint = (c: RigCharacter, slot: string, ...names: string[]): RigCharacter => names.reduce((x, n) => addVariant(x, slot, n, block(3 + (x.nextId % 4), 3 + x.nextId, RED), x.nextId, x.nextId), c);
  const blank = emptyCharacter(T, '写し', 200, 200);
  const dye = (c: RigCharacter, name: string, from = RED, to = GREEN): RigCharacter => makeColorSkins(c, [{ name, sources: [from], targets: [to] }]).character;
  /** 最後に作ったスキンを着る。 */
  const wear = (c: RigCharacter): RigCharacter => applySkin(c, c.skins[c.skins.length - 1].id);
  const rename = (c: RigCharacter, slot: string, from: string, to: string): RigCharacter => renameVariant(c, slot, c.slots[slot].variants.find((v) => v.name === from)!.id, to);
  /** 名指しした時に、画面に出る絵の名前。 */
  const drawn = (c: RigCharacter, slot: string, pick: string): string | undefined => solve(c, T, { bones: {}, slots: { [slot]: { tag: null, pick } } }).items.find((i) => i.slot === slot)?.attachment.name;
  // 「い 大」は手で作ったスキン「大」の絵。「基本 2」「服 汚れ」は名前の頭が同じだけの別の絵
  let c = paint(paint(paint(paint(blank, 'mouth', '基本', 'い', 'い 大', '開き'), 'eyeL', '基本', '閉じ'), 'hairBack', '基本', '基本 2'), 'body', '服', '服 汚れ');
  c = setActive(addSkin(setActive(c, 'mouth', 2), '大'), 'mouth', 0);
  const green = wear(dye(c, '緑'));
  const g1 = rename(green, 'mouth', 'い', 'いー');
  check('「い」→「いー」: 写し「い 緑」も「いー 緑」。着て再生しても緑のまま', drawn(green, 'mouth', 'い') === 'い 緑' && listed(g1, 'mouth') === '基本,いー,い 大,開き,基本 緑,開き 緑,いー 緑' && drawn(g1, 'mouth', 'いー') === 'いー 緑', `${listed(g1, 'mouth')} → ${drawn(g1, 'mouth', 'いー')}`);
  const talk = motion('t', [{ slot: 'mouth', tags: [key(0, 'い'), key(0.5, 'い 緑'), key(0.8, 'い 大')] }]);
  check('動きは renameRefs で直る（写しを直に指したキーも）', picks(renameRefs(green, g1, [talk])[0]) === '["いー","いー 緑","い 大"]', picks(renameRefs(green, g1, [talk])[0]));
  const spots = [['mouth', '基本'], ['mouth', '開き'], ['eyeL', '基本'], ['eyeL', '閉じ'], ['hairBack', '基本'], ['body', '服']] as const;
  const lost = spots.filter(([slot, name]) => drawn(green, slot, name) !== `${name} 緑` || drawn(rename(green, slot, name, '新しい'), slot, '新しい') !== '新しい 緑');
  check('スキンの今の絵（pick）の写しも・印の絵の無い髪や体も', lost.length === 0 && !green.skins[1].alts?.hairBack, lost.join(' / '));
  check('写しでない絵の名前は変えない（名前の頭が同じ別の絵・手で作ったスキンの絵）', listed(rename(green, 'hairBack', '基本', '髪'), 'hairBack') === '髪,基本 2,髪 緑' && listed(rename(green, 'body', '服', '制服'), 'body') === '制服,服 汚れ,制服 緑' && g1.slots.eyeL === green.slots.eyeL && g1.skins === green.skins);
  const second = wear(dye(setActive(c, 'hairBack', 1), '緑'));
  check('「基本 2 緑」は「基本 2」の写し（「基本」の名前を変えても動かない）', listed(rename(second, 'hairBack', '基本', '髪'), 'hairBack') === '髪,基本 2,基本 2 緑' && listed(rename(second, 'hairBack', '基本 2', '短い'), 'hairBack') === '基本,短い,短い 緑' && drawn(rename(second, 'hairBack', '基本 2', '短い'), 'hairBack', '短い') === '短い 緑');
  check('写しの名前だけを変えた時は、その 1 枚だけ', listed(rename(green, 'mouth', 'い 緑', 'みどり'), 'mouth') === '基本,い,い 大,開き,基本 緑,開き 緑,みどり');
  const blue = wear(dye(green, '青', GREEN, BLUE));
  check('写しの写しも、元の絵の名前と一緒に変わる。間の写しだけを変えた時は 1 枚だけ', listed(rename(blue, 'mouth', 'い', 'いー'), 'mouth').endsWith('いー 緑,基本 緑 青,開き 緑 青,いー 緑 青') && drawn(rename(blue, 'mouth', 'い', 'いー'), 'mouth', 'いー') === 'いー 緑 青' && listed(rename(blue, 'mouth', 'い 緑', 'みどり'), 'mouth').endsWith('みどり,基本 緑 青,開き 緑 青,い 緑 青'), listed(rename(blue, 'mouth', 'い', 'いー'), 'mouth'));
  // 印の足し（「あ（開き） 緑」）は、新しい名前の読みに合わせて付け直す
  const aa = wear(dye(paint(blank, 'mouth', 'にっこり', 'あ'), '緑'));
  check('印の足しは付け直す: 「あ（開き） 緑」→「ああ 緑」・「にっこり 緑」→「あ（開き） 緑」', listed(aa, 'mouth') === 'にっこり,あ,にっこり 緑,あ（開き） 緑' && listed(rename(aa, 'mouth', 'あ', 'ああ'), 'mouth') === 'にっこり,ああ,にっこり 緑,ああ 緑' && drawn(rename(aa, 'mouth', 'あ', 'ああ'), 'mouth', 'ああ') === 'ああ 緑'
    && drawn(rename(rename(aa, 'mouth', 'あ', '大きく'), 'mouth', 'にっこり', 'あ'), 'mouth', 'あ') === 'あ（開き） 緑');
  // 40 字
  const LONG = 'ながい名前'.repeat(8); const g2 = rename(green, 'mouth', 'い', LONG);
  check('40 字を超える写し: 色の名前を残して、元の名前の側を詰める。それでも着ている色で出る・短い名前に戻せば元どおり', g2.slots.mouth.variants[1].name === LONG && g2.slots.mouth.variants[6].name === `${LONG.slice(0, 38)} 緑` && drawn(g2, 'mouth', LONG) === `${LONG.slice(0, 38)} 緑` && listed(rename(g2, 'mouth', LONG, 'い'), 'mouth') === listed(green, 'mouth'), listed(g2, 'mouth'));
  const shut = `${'x'.repeat(33)}_closed`; const g3 = wear(dye(paint(blank, 'eyeL', '基本', shut), '赤→緑'));
  check('40 字の名前の絵の色違い: 同じ名前にならず、印も色の名前も残り、着ている色で出る', g3.slots.eyeL.variants[3].name === `${'x'.repeat(32)}（閉じ） 赤→緑` && pickAttachment('eyeL', g3.slots.eyeL, { tag: 'closed' }, wornAlts(g3.skins, 'eyeL', g3.slots.eyeL)) === g3.slots.eyeL.variants[3] && drawn(g3, 'eyeL', shut) === g3.slots.eyeL.variants[3].name, listed(g3));
  // 印の絵が 1 枚も無いキャラクターの色違い（スキンに alts が無い）。手で作ったスキンの同じ形の別の絵は、写しと見なさない
  const hair = wear(dye(paint(blank, 'hairBack', '基本'), '緑'));
  const own = addSkin(setActive(['夏', '夏 夜'].reduce((x, n, i) => addVariant(x, 'body', n, block(4, 4, i ? BLUE : RED), 5, 5), blank), 'body', 1), '手作り');
  check('alts の無いスキンでも。手で作ったスキンの、同じ形の別の絵は変えない', !hair.skins[0].alts && listed(rename(hair, 'hairBack', '基本', '髪'), 'hairBack') === '髪,髪 緑' && listed(rename(own, 'body', '夏', '冬'), 'body') === '冬,夏 夜', `${listed(rename(hair, 'hairBack', '基本', '髪'), 'hairBack')} / ${listed(rename(own, 'body', '夏', '冬'), 'body')}`);
  // 名指しで出る絵も、同じ見分け方（family.ts の dyedBy）。alts の無いスキン・写しを消した後・スロットを移した後・スキンの名前を変えた後も、着ている色
  const now = (x: RigCharacter, slot: string): string => x.slots[slot].variants[x.slots[slot].active].name;
  const bare = paint(paint(blank, 'hairBack', '基本'), 'body', '基本'); const eyes = wear(dye(paint(bare, 'eyeL', '基本', '閉じ'), '緑'));
  const looks: Readonly<Record<string, RigCharacter>> = {
    '印の絵が無い': wear(dye(bare, '緑')), '番号の付いた色': wear(dye(bare, '色違い 1 2')), '同じ色の名前で 2 回': wear(dye(dye(bare, '緑'), '緑', RED, BLUE)), '印に読める色': wear(dye(bare, 'とじ色')), '着たまま作った 2 つ目': wear(dye(wear(dye(bare, '緑')), '青', GREEN, BLUE)),
    '色違い 1 のスキンの名前を変えた': renameSkin(wear(dye(bare, '色違い 1')), 'skin1', '夏服'), '緑のスキンの名前を変えた（印の絵あり）': renameSkin(eyes, 'skin1', '夏服'), '印の写しを消した': removeAttachment(eyes, eyes.skins[0].alts!.eyeL[0]), '髪を移した': moveSlot(eyes, 'hairBack', 'hairFront'), '目を移した': moveSlot(eyes, 'eyeL', 'eyeR'),
  };
  const pale = Object.entries(looks).flatMap(([k, x]) => Object.keys(x.slots).filter((slot) => now(x, slot) === '基本' || drawn(x, slot, '基本') !== now(x, slot) || drawn({ ...x, slots: { ...x.slots, [slot]: { ...x.slots[slot], active: 0 } } }, slot, '基本') !== '基本').map((slot) => `${k} ${slot} ${drawn(x, slot, '基本')}`));
  check(`名指しで、着ている色の絵（着ていなければ元の絵）: ${Object.keys(looks).join('・')}`, pale.length === 0, pale.join(' / '));
  // 場所も大きさも同じで、名前の頭が同じ別の絵: 色違いを作る直前に足した物（id が写しと続き番号）も、後から足してスキンを上書きした物も、写しに数えない
  const hairs = (x: RigCharacter, name: string): RigCharacter => { const y = addVariant(x, 'hairBack', name, block(4, 4, BLUE), 5, 5); return setActive(y, 'hairBack', y.slots.hairBack.variants.length - 1); };
  const face = paint(hairs(blank, '前髪'), 'eyeL', '基本', '閉じ'); const just = wear(dye(hairs(face, '前髪'), '緑')); const late = hairs(wear(dye(face, '緑')), '前髪 汚れ'); const kept = updateSkin(late, 'skin1');
  check('塗っていない別の絵は、着ていても写しに数えない（名指しも、名前を変えた時も）', [just, kept].every((x) => x.skins[0].alts?.eyeL && x.skins[0].pick.hairBack === x.slots.hairBack.variants[1].id && drawn(x, 'hairBack', '前髪') === '前髪') && listed(rename(just, 'hairBack', '前髪', '髪'), 'hairBack') === '髪,前髪 2' && listed(rename(kept, 'hairBack', '前髪', '髪'), 'hairBack') === '髪,前髪 汚れ',
    [just, kept].map((x) => `${drawn(x, 'hairBack', '前髪')}・${listed(rename(x, 'hairBack', '前髪', '髪'), 'hairBack')}`).join(' / '));
  // 重なり
  const taken = rename(paint(green, 'mouth', 'いー 緑'), 'mouth', 'い', 'いー');
  check('写しの新しい名前も、在る名前と重ならない', listed(taken, 'mouth').endsWith('いー 緑 2,いー 緑') && drawn(taken, 'mouth', 'いー') === 'いー 緑 2', listed(taken, 'mouth'));
  const twin = paint(blank, 'mouth', '基本', 'い', 'もう 1 枚'); const twins = wear(dye(named(twin, 'mouth', vid(twin, 'mouth', 2), 'い'), '緑'));
  check('同じ名前が 2 枚ある開いた物: 写しを作った方の名前を変えた時だけ、写しも変わる', listed(renameVariant(twins, 'mouth', vid(twins, 'mouth', 2), 'う'), 'mouth') === '基本,い,う,基本 緑,い 緑' && listed(renameVariant(twins, 'mouth', vid(twins, 'mouth', 1), 'う'), 'mouth') === '基本,う,い,基本 緑,う 緑');
  // 元の絵だけ描き直した（形の違う前の絵の）写しも、スキンの一覧に在れば写し
  const redrawn = { ...green, slots: { ...green.slots, mouth: { ...green.slots.mouth, variants: green.slots.mouth.variants.map((v) => (v.name === 'い' ? { ...v, x: 90, image: block(20, 9, BLUE) } : v)) } } };
  check('元の絵を描き直した後でも', drawn(rename(redrawn, 'mouth', 'い', 'いー'), 'mouth', 'いー') === 'いー 緑');
  // 1 手で元に戻る
  const st = createRigStore({ templates: [T], storage: { getItem: () => null, setItem: () => undefined } });
  st.load(green); st.commit(rename(st.character!, 'mouth', 'い', 'いー'), 'バリエーション名を変える');
  const [done, undone] = [listed(st.character!, 'mouth'), (st.undo(), st.character)];
  check('1 手で、元の絵と写しの両方の名前が戻る', done === listed(g1, 'mouth') && undone === green && (st.redo(), listed(st.character!, 'mouth')) === done);

  // 乱数: 元の絵を名指しして写しが出ていたら、名前を何に変えても、新しい名前で同じ写しが出る
  const WORD = ['基本', '閉じ', '閉じ 大', '開き', '半開き', 'あ', 'あ（小）', 'い', 'う', 'ん', 'にっこり', '笑い', '笑い 2', '笑い 2 大', '服（冬）', '服 汚れ', 'Wink', 'ｗｉｎｋ', '基本 緑', 'mouth.a', LONG, shut, '👍'.repeat(20), `${'長'.repeat(37)}（小）`];
  const COLOR = ['緑', '赤→緑', 'とじ色', '小', 'あ', '薄い 緑', '色違い 1'];
  const any = <V>(list: readonly V[]): V => list[rnd(list.length)];
  let held = 0; const off: string[] = [];
  for (let n = 0; n < 1500; n++) {
    const slot = any(['mouth', 'eyeL', 'hairBack']); const own1 = Array.from({ length: 2 + rnd(5) }, () => any(WORD));
    let x = setActive(paint(rnd(3) ? paint(blank, 'eyeR', '基本', '閉じ') : blank, slot, ...own1), slot, rnd(own1.length));
    x = dye(x, any(COLOR)); if (rnd(2)) x = dye(rnd(2) ? wear(x) : x, any(COLOR), rnd(2) ? GREEN : RED, BLUE);
    if (!x.skins.length) continue;
    x = applySkin(x, any(x.skins).id);
    const list = x.slots[slot].variants; const me = list[rnd(own1.length)];
    const show = (y: RigCharacter, name: string) => pickAttachment(slot, y.slots[slot], { pick: name }, wornAlts(y.skins, slot, y.slots[slot]))!;
    const was = show(x, me.name); const y = renameVariant(x, slot, me.id, any(WORD)); const after = y.slots[slot].variants; const mine = after.find((v) => v.id === me.id)!;
    const text = `${n} ${slot} [${list.map((v) => v.name).join('|')}] ${me.name} → [${after.map((v) => v.name).join('|')}]`;
    if (new Set(after.map((v) => v.name.normalize('NFKC').toLowerCase())).size !== after.length || after.some((v) => v.name.length > 40 || v.name !== v.name.trim() || /[\ud800-\udbff](?![\udc00-\udfff])/.test(v.name))) off.push(`名前: ${text}`);
    if (after.some((v, i) => i < own1.length && v !== mine && v.name !== list[i].name)) off.push(`写しでない絵: ${text}`);
    if (was.id === me.id || was.x !== me.x) continue; // 写しの無い絵（元の色のまま出る）
    held++;
    const now = show(y, mine.name); const same = (a: string, b: string): boolean => variantTag(a) === variantTag(b) && (slot !== 'mouth' || mouthName(a).shape === mouthName(b).shape);
    if (now.id !== was.id || !same(now.name, mine.name)) off.push(`写し: ${text} ${was.name} → ${now.name}`);
  }
  check(`乱数 1500 通り: 名前を変えても、着ている色の写しが出る・名前が重ならない・写しでない絵の名前は変わらない（写しの出ていた組 ${held}）`, off.length === 0 && held > 200, off.slice(0, 3).join(' / '));
}

// ---- store.commitMotions ----
const mem = new Map<string, string>();
let writes = 0;
const storage = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => { if (k === 'assetmaker.rig.motions') writes++; mem.set(k, v); } };
const s = createRigStore({ templates: [T], storage });
const A = motion('s1', walk.slotTracks!);
const B = motion('s2', [{ slot: 'eyeL', tags: [key(0, '笑い目')] }]);
const C = duplicateMotion(walk, { name: 'C' });
for (const m of [A, B, C]) s.addMotion(m, 'add');
const events: RigStoreEvent[] = [];
s.subscribe((w) => events.push(w));
const names = (list: readonly RigAnimation[]): string => list.map((m) => m.slotTracks![0].tags![0].pick).join();
const fixedAB = renameRefs(base, r1, [A, B]);
writes = 0;
s.previewMotion({ ...C, name: '引いている途中' });
events.length = 0;
const count = s.commitMotions([...fixedAB, motion('nothing', [])], '名前を直す');
check('commitMotions: 変えた数を返す（無い id は飛ばす）・増えも並び替えもしない', count === 2 && s.motions.map((m) => m.id).join() === [A.id, B.id, C.id].join(), String(count));
check('commitMotions: motions 合図 1 回・書くのも 1 回', events.join() === 'motions' && writes === 1, `${events.join()} / ${writes}`);
check('commitMotions: 引いている途中の姿が残らない', !s.previewing && s.motions[2].name === C.name);
check('commitMotions: 1 手の名前・中身', s.undoLabel === '名前を直す' && names(s.motions) === 'にっこり,にっこり,笑い目', names(s.motions));
const saved = (): string => names(createRigStore({ templates: [T], storage }).motions);
check('commitMotions: 保存される', saved() === 'にっこり,にっこり,笑い目', saved());
s.undo();
check('commitMotions: 元に戻すで全部戻る・保存も', names(s.motions) === '笑い目,笑い目,笑い目' && saved() === '笑い目,笑い目,笑い目', names(s.motions));
s.redo();
check('commitMotions: やり直す', names(s.motions) === 'にっこり,にっこり,笑い目' && saved() === 'にっこり,にっこり,笑い目');
const label = s.undoLabel;
events.length = 0;
writes = 0;
const same = s.motions.map((m) => JSON.parse(JSON.stringify(m)) as RigAnimation);
check('commitMotions: 変わっていない物・無い id だけなら 0・積まない・書かない・合図なし', s.commitMotions([...same, motion('nothing', [])], 'x') === 0 && s.commitMotions([], 'x') === 0 && s.undoLabel === label && events.length === 0 && writes === 0);
s.previewMotion({ ...C, name: '引いている途中' });
check('commitMotions: 0 の時も引いている途中の姿は残らない', s.commitMotions([], 'x') === 0 && !s.previewing && s.motions[2].name === C.name);

console.log(`\n${passes} PASS / ${failures} FAIL`);
process.exit(failures ? 1 : 0);
