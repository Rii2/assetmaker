// Run with: node --experimental-strip-types --no-warnings tests/pose-store.test.ts
// KEYS: 自分のポーズ集の置き場（pose-store.ts）。ブラウザの代わりに、Map の置き場を渡して確かめる。
import { sampleAnimation, validateAnimation } from '../src/rig/anim.ts';
import { applyPoseAt, newMotion } from '../src/rig/motion-edit.ts';
import { createPoseStore, POSES_KEY } from '../src/rig/pose-store.ts';
import { POSE_MAX } from '../src/rig/pose-types.ts';
import type { SavedPose } from '../src/rig/pose-types.ts';
import { PRESET_ANIMATIONS } from '../src/rig/presets/index.ts';
import { POSE_LIBRARY } from '../src/rig/presets/poses.ts';
import { setZ } from '../src/rig/slot-keys.ts';
import type { FramePose, RigAnimation } from '../src/rig/types.ts';
import { applyAll } from '../src/rig/ui-timeline-poses.ts';
import { createKit, far } from './key-kit.ts';

const { check, done } = createKit();
type Box = Pick<Storage, 'getItem' | 'setItem'> & { map: Map<string, string>; full: boolean };
function box(text?: string): Box {
  const map = new Map<string, string>(text === undefined ? [] : [[POSES_KEY, text]]);
  const b: Box = { map, full: false, getItem: (k) => map.get(k) ?? null, setItem: (k, v) => { if (b.full) throw new Error('quota'); map.set(k, v); } };
  return b;
}
const pose = (rot = 10): FramePose => ({ bones: { armUpperL: { rot, tx: 0, ty: 0.1, sx: 1, sy: 0.9 } }, slots: { mouth: { tag: 'open', shape: 'a', level: 0.5 }, eyeL: { tag: null, pick: '笑い', alpha: 0.4, z: -20 } } });
const entry = (name: string, rot?: number): Omit<SavedPose, 'id'> => ({ name, family: 'humanoid', view: 'front', pose: pose(rot) });
const names = (l: readonly SavedPose[]): string => l.map((p) => p.name).join();

// ---- 足す・並び・名前 ----
{
  const b = box(), s = createPoseStore(b), one = s.add(entry('手を上げる')), two = s.add({ ...entry('すわる'), family: 'quadruped', view: 'side' });
  check('置き場の名前は assetmaker.rig.poses・空なら 0 件・足した順に並ぶ', POSES_KEY === 'assetmaker.rig.poses' && createPoseStore(box()).list().length === 0 && names(s.list()) === '手を上げる,すわる' && s.list()[0] === one && s.list()[1] === two);
  check('id は 1 つずつ違う・型と向きも覚える', !!one && !!two && one.id !== two.id && /^pose-[0-9a-f]{8}$/.test(one.id) && two.family === 'quadruped' && two.view === 'side');
  const again = createPoseStore(b).list();
  check('別の窓（置き場を作り直す）で、姿勢まで同じ物が読める', JSON.stringify(again) === JSON.stringify(s.list()) && far(again[0].pose, pose()) === 0 && JSON.stringify(again[0].pose) === JSON.stringify(pose()));
  check('変わっていなければ、同じ列を返す', s.list() === s.list());
  const emoji = s.add(entry('あ'.repeat(39) + '😀'))!, long = s.add(entry('い'.repeat(60)))!, blank = s.add(entry('  \n '))!;
  check('名前は 40 字まで・絵文字の途中で切らない・空なら「ポーズ」', emoji.name === 'あ'.repeat(39) && long.name === 'い'.repeat(40) && blank.name === 'ポーズ', `${emoji.name.length}・${long.name.length}・${blank.name}`);
  check('同じ名前も足せる', s.add(entry('すわる')) !== null && s.list().filter((p) => p.name === 'すわる').length === 2);
}
{
  const s = createPoseStore(box()), mine = pose(), saved = s.add({ ...entry('写し'), pose: mine })!;
  mine.bones.armUpperL.rot = 99;
  check('渡した姿勢を後で書き換えても、覚えた物は変わらない', s.list()[0].pose.bones.armUpperL.rot === 10 && saved.pose.bones.armUpperL.rot === 10);
}

// ---- 名前を変える・消す・知らせる ----
{
  const s = createPoseStore(box()), a = s.add(entry('一'))!, b = s.add(entry('二'))!;
  let n = 0;
  const stop = s.subscribe(() => { n++; });
  s.rename(a.id, ' 三 '); const renamed = names(s.list()), after = n;
  s.rename(a.id, '三'); s.rename(a.id, '  '); s.rename('pose-none', '四'); s.remove('pose-none');
  check('rename: 前後の空白は落とす・同じ名前／空の名前／無い id では何も起きない（知らせも来ない）', renamed === '三,二' && after === 1 && n === 1 && names(s.list()) === '三,二');
  s.remove(b.id);
  check('remove: その 1 件だけ消えて、知らせが来る', names(s.list()) === '三' && n === 2);
  stop(); s.add(entry('五'));
  check('subscribe: 返り値で止まる', n === 2 && names(s.list()) === '三,五');
}
{
  const s = createPoseStore(box()), seen: string[] = [];
  s.subscribe(() => { seen.push(names(s.list())); });
  s.add(entry('一')); s.add(entry('二'));
  check('知らせが来た時には、もう新しい中身が読める', seen.join(' / ') === '一 / 一,二', seen.join(' / '));
}

// ---- 100 件まで ----
{
  const b = box(), s = createPoseStore(b);
  for (let i = 0; i < POSE_MAX; i++) if (!s.add(entry(`${i}`, i))) check(`${i} 件目が足せない`, false);
  let n = 0;
  s.subscribe(() => { n++; });
  const before = b.map.get(POSES_KEY), over = s.add(entry('あふれ'));
  check('100 件まで。あふれた分は null で、何も変わらない・知らせも来ない', POSE_MAX === 100 && s.list().length === 100 && over === null && b.map.get(POSES_KEY) === before && n === 0);
  s.remove(s.list()[0].id);
  check('1 件消せば、また足せる', s.add(entry('次')) !== null && s.list().length === 100 && s.list()[99].name === '次' && s.list()[0].name === '1');
  check('100 件の保存の大きさ（1 件に骨 1 本）', (b.map.get(POSES_KEY) ?? '').length < 60_000, `${(b.map.get(POSES_KEY) ?? '').length} 字`);
}

// ---- 壊れた記録 ----
{
  const good = { id: 'pose-0000000a', ...entry('よい') };
  for (const [name, raw] of [['途中で切れた字', '[{"id":'], ['列でない', '{"a":1}'], ['null', 'null'], ['空の字', '']] as const) {
    const s = createPoseStore(box(raw));
    check(`壊れた記録（${name}）: 0 件として読み、また足せる`, s.list().length === 0 && s.add(entry('新')) !== null && s.list().length === 1);
  }
  const bad: unknown[] = [null, 5, 'x', [], {}, { ...good, id: 7 }, { ...good, id: '' }, { ...good, name: 3 }, { ...good, family: 'bird' }, { ...good, view: 'back' }, { ...good, pose: null }, { ...good, pose: { slots: {} } }, { ...good, pose: { bones: [] } }];
  const s = createPoseStore(box(JSON.stringify([...bad, good, { ...good, name: '同じ id の 2 つ目' }, { ...good, id: 'pose-0000000b', name: '' }])));
  check('壊れた 1 件ずつを捨てて、残りを生かす・同じ id は先の 1 件・空の名前は「ポーズ」', names(s.list()) === 'よい,ポーズ', names(s.list()));
  const many = createPoseStore(box(JSON.stringify(Array.from({ length: 130 }, (_, i) => ({ ...good, id: `pose-${i}`, name: `${i}` })))));
  check('100 件より多い記録は、先の 100 件だけ読む', many.list().length === 100 && many.list()[99].name === '99');
}
{
  const dirty = {
    bones: { armUpperL: { rot: 12, tx: 'x', ty: null, sx: -1, sy: 0 }, notABone: { rot: 5 }, head: 7, __proto__x: { rot: 1 } },
    slots: { mouth: { tag: 'wide', shape: 'z', level: 9, alpha: -2, z: Number.NaN }, handR: { z: 400 }, eyeL: { tag: 'closed', shape: 'a', pick: '', extra: 1 }, notASlot: { alpha: 0.5 }, hairBack: {}, '@剣': { alpha: 0.5, pick: null } },
    ground: true, soft: { hairBack: [1, 2] },
  };
  const s = createPoseStore(box()), p = s.add({ name: '汚れ', family: 'humanoid', view: 'front', pose: dirty as unknown as FramePose })!.pose;
  check('骨: 知らない骨は落とす・数でない値は 0・倍率は 0 以下なら 1', JSON.stringify(p.bones) === '{"armUpperL":{"rot":12,"tx":0,"ty":0,"sx":1,"sy":1}}', JSON.stringify(p.bones));
  check('絵: 知らないスロットと印は落とす・開き具合と透明度は 0〜1・口の形は口だけ・小物（@名前）と描く順（組み込みの動きは 400 も使う）は残す', JSON.stringify(p.slots) === '{"mouth":{"level":1,"alpha":0},"handR":{"z":400},"eyeL":{"tag":"closed"},"@剣":{"pick":null,"alpha":0.5}}', JSON.stringify(p.slots));
  check('接地の印と、揺れの途中の値は覚えない', !('ground' in p) && !('soft' in p));
  check('姿勢として読めない物は null', s.add({ ...entry('x'), pose: null as unknown as FramePose }) === null && s.add({ ...entry('x'), family: 'bird' as 'humanoid' }) === null && s.list().length === 1);
}

// ---- ほかの窓・書けない時・置き場が無い時 ----
{
  const b = box(), one = createPoseStore(b), two = createPoseStore(b);
  one.add(entry('窓 1')); two.add(entry('窓 2')); one.add(entry('窓 1 の 2 つ目'));
  check('2 つの窓で交互に足しても、互いの分を消さない', names(one.list()) === '窓 1,窓 2,窓 1 の 2 つ目' && names(two.list()) === names(one.list()));
  two.remove(two.list()[0].id);
  check('ほかの窓で消した分も、次に触った時に見える', names(one.list()) === '窓 2,窓 1 の 2 つ目');
}
{
  const b = box(), s = createPoseStore(b), a = s.add(entry('一'))!, c = s.add(entry('二'))!;
  let n = 0;
  s.subscribe(() => { n++; });
  b.full = true;
  check('いっぱいで書けない時の add は null で、何も変わらない', s.add(entry('三')) === null && names(s.list()) === '一,二' && n === 0);
  s.rename(a.id, '新しい名前'); s.remove(c.id);
  check('書けない時の rename・remove は、開いている間は効いている（知らせも来る）', names(s.list()) === '新しい名前' && n === 2 && names(createPoseStore(b).list()) === '一,二');
  b.full = false;
  s.add(entry('四'));
  check('書けるようになったら、その後の 1 回で全部が残る', names(createPoseStore(b).list()) === '新しい名前,四');
}
{
  const s = createPoseStore({ getItem: () => { throw new Error('denied'); }, setItem: () => { throw new Error('denied'); } });
  check('触ると投げる置き場でも落ちない（足せない事は null で分かる）', s.list().length === 0 && s.add(entry('一')) === null && s.list().length === 0);
  const alone = createPoseStore(), had = alone.add(entry('一'));
  check('localStorage の無い所では、開いている間だけ覚える', typeof localStorage === 'undefined' && had !== null && names(alone.list()) === '一' && createPoseStore().list().length === 0);

  // 本物のブラウザは、保存を禁じた設定だと、localStorage という名前に触っただけで投げる（中の関数を呼ぶ前）。引数を渡さない使い方が、画面と同じ通り道
  let touched = 0, real = true;
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, get: () => { touched++; throw new Error('SecurityError'); } });
  try { const t = createPoseStore(); real = t.add(entry('二')) !== null && names(t.list()) === '二'; } catch { real = false; }
  // 使える設定なら、引数を渡さなくても、決めた名前（POSES_KEY）でブラウザへ残り、次に開いた時に読める
  const b = box();
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: b });
  createPoseStore().add(entry('三'));
  const again = names(createPoseStore().list()), kept = [...b.map.keys()].join();
  delete (globalThis as { localStorage?: unknown }).localStorage;
  check('引数なし（ブラウザの localStorage）: 触っただけで投げる設定でも落ちない・使える設定なら assetmaker.rig.poses に残る', real && touched > 0 && again === '三' && kept === 'assetmaker.rig.poses' && typeof localStorage === 'undefined', `${touched} 回触った・${again}・${kept}`);
}

// ---- 動きの 1 コマを覚えて、別の動きへ当てる（画面での使い方）----
{
  const s = createPoseStore(box());
  let worst = 0, n = 0, bad = '';
  const base = PRESET_ANIMATIONS.find((a) => a.id === 'idle' || (a.family === 'humanoid' && a.views.includes('front') && a.loop))!;
  for (const a of PRESET_ANIMATIONS) {
    if (a.family !== 'humanoid' || !a.views.includes('front')) continue;
    const p = sampleAnimation(a, a.duration * 0.4), saved = s.add({ name: a.name, family: a.family, view: 'front', pose: p });
    if (!saved) { s.list().slice(0, 50).forEach((x) => s.remove(x.id)); continue; }
    n++;
    worst = Math.max(worst, far(saved.pose, p));
    const next = applyPoseAt(base, base.duration / 2, saved.pose), wrong = next ? validateAnimation(next) : ['当てられない'];
    if (wrong.length) bad ||= `${a.id}: ${wrong[0]}`;
  }
  check('組み込みの動き（正面）の 1 コマを覚えると、元の姿勢と同じ・別の動きへ当てても検査が空', n > 30 && worst < 1e-12 && !bad, `${n} 件・最大の差 ${worst} ${bad}`);
}

// ---- 当てる: ポーズの描く順を、次のポーズに残さない ----
{
  const lib = (name: string): FramePose => POSE_LIBRARY.find((p) => p.name === name && p.views.includes('quarter'))!.pose;
  const zs = (a: RigAnimation, slot: string): string => (a.slotTracks?.find((x) => x.slot === slot)?.z ?? []).map((k) => `${k.t}:${k.z}`).join(' ');
  const arms = ['armLowerL', 'armLowerR', 'handL', 'handR'], all = (a: RigAnimation): string => [...new Set(arms.map((x) => zs(a, x)))].join('|');
  const once = newMotion('quarter', { name: 'x', duration: 2, loop: false }), up = applyAll(once, 0, lib('両手を上げる'))!;
  const point = applyAll(up, 1, lib('指さす'))!, stand = applyAll(up, 1, lib('立つ'))!;
  check('斜めの「両手を上げる」の後に別のポーズを当てると、腕と手の描く順が戻る', all(up) === '0:400' && all(point) === '0:400 1:0' && all(stand) === '0:400 1:0' && sampleAnimation(point, 1.5).slots.handL?.z === 0 && validateAnimation(point).length === 0, `${all(point)} / ${all(stand)}`);
  check('もう一度「両手を上げる」なら手前のまま・描く順の無い所には足さない', all(applyAll(point, 2, lib('両手を上げる'))!) === '0:400 1:0 2:400' && !applyAll(once, 1, lib('指さす'))!.slotTracks);
  const mine = setZ(setZ(up, 'hairFront', 0, 100), 'mouth', 0, -50), next = applyAll(mine, 1, lib('指さす'))!;
  check('自分で決めたほかの絵の描く順は、そのまま', zs(next, 'hairFront') === '0:100' && zs(next, 'mouth') === '0:-50' && all(next) === '0:400 1:0');
  const s = createPoseStore(box()), own = (p: FramePose): FramePose => s.add({ name: 'a', family: 'humanoid', view: 'quarter', pose: p })!.pose;
  check('覚えたポーズ: 描く順の在る物は手前のまま・無い物は戻す', all(applyAll(point, 2, own(sampleAnimation(up, 0)))!) === '0:400 1:0 2:400' && all(applyAll(up, 1, own({ bones: { handL: { rot: 5, tx: 0, ty: 0, sx: 1, sy: 1 } }, slots: {} }))!) === '0:400 1:0');
}

done();
