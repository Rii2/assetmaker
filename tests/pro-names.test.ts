// Run with: node --experimental-strip-types --no-warnings tests/pro-names.test.ts
// NAMES: 絵の名前を変えた後に、名前で指している動きを直す計算（rig/rename-refs.ts）と store.commitMotions。
import { validateAnimation } from '../src/rig/anim.ts';
import { addCustomSlot, addVariant, emptyCharacter, renameVariant, setActive } from '../src/rig/character.ts';
import { pickAttachment } from '../src/rig/family.ts';
import { duplicateMotion, newMotion } from '../src/rig/motion-edit.ts';
import { renameRefs } from '../src/rig/rename-refs.ts';
import { createRigStore } from '../src/rig/store.ts';
import { BUILTIN_TEMPLATES } from '../src/rig/templates.ts';
import type { RigAnimation, RigCharacter, RigStoreEvent, RigView, SlotTrack, SwapKey } from '../src/rig/types.ts';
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
const two = add(emptyCharacter(T, 'b', 100, 100), 'eyeL', '基本', '笑', '笑');
const one = motion('b', [{ slot: 'eyeL', tags: [key(0, '笑')] }]);
check('同じ名前が 2 枚: 後の方の名前が変わっても直さない', renameRefs(two, renameVariant(two, 'eyeL', vid(two, 'eyeL', 2), '泣'), [one]).length === 0);
check('同じ名前が 2 枚: 先に当たる方の名前が変われば直す', picks(renameRefs(two, renameVariant(two, 'eyeL', vid(two, 'eyeL', 1), '泣'), [one])[0]) === '["泣"]');
// 新しい名前と同じ名前の絵が先に在ると、名前ではその絵を指せない（替えると先の絵に変わり、名前を戻しても戻らない）
const wink = motion('w', [{ slot: 'eyeL', tags: [key(0, 'Wink')] }]);
const clash = renameVariant(base, 'eyeL', vid(base, 'eyeL', 2), '笑い目');
const w1 = renameRefs(base, clash, [wink]);
check('新しい名前の絵が先に在る: 替えない（別の絵を指させない）', w1.length === 0, picks(w1[0]));
const unclash = renameVariant(clash, 'eyeL', vid(base, 'eyeL', 2), 'Wink');
const w2 = renameRefs(clash, unclash, [w1[0] ?? wink])[0] ?? w1[0] ?? wink;
check('新しい名前の絵が先に在る: 名前を戻せば、また同じ絵に当たる', shown(unclash, 'eyeL', w2.slotTracks![0].tags![0]) === vid(base, 'eyeL', 2));
check('新しい名前の絵が後に在る: 名前で指せるので直す', picks(renameRefs(base, renameVariant(base, 'eyeL', vid(base, 'eyeL', 1), 'Wink'), [motion('l', [{ slot: 'eyeL', tags: [key(0, '笑い目')] }])])[0]) === '["Wink"]');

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
let changedN = 0; let unreachable = 0; let stolen = 0; const bad: string[] = [];
for (let n = 0; n < 300; n++) {
  const slot = rnd(2) ? 'mouth' : 'eyeL';
  let before = add(emptyCharacter(T, 'r', 100, 100), slot, ...Array.from({ length: 2 + rnd(4) }, word));
  if (rnd(5) === 0) before = setActive(before, slot, -1);
  const vs = before.slots[slot].variants;
  const target = vs[rnd(vs.length)];
  const after = renameVariant(before, slot, target.id, word());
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
check('乱数 300 通り: 直した後も同じ絵（指し切れない形を除く）', bad.length === 0, bad.slice(0, 3).join(' / '));
check('乱数 300 通り: 直す形が十分に出ている・除いた形は少数', changedN >= 30 && unreachable + stolen < 200, `直した ${changedN}・同じ名前が先に在る ${unreachable}・新しい名前が、ほかの絵を指していた（または外れていた）キーの指し方に当たった ${stolen}`);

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
