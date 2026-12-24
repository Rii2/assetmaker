// Run with: node --experimental-strip-types --no-warnings tests/rig-stage-pro.test.ts
// ステージの足した所（docs/assetmaker/pro-ui-spec.md §2）の、画面の無い部分: 状態の表・範囲の時計・演じる姿勢・通り道・音の時計・写し先の収め方。
import { sampleAnimation } from '../src/rig/anim.ts';
import { createAuto, stepAuto } from '../src/rig/auto.ts';
import { setDeform } from '../src/rig/deform/plan.ts';
import { createGuidePlayer, lapSound, lapTime, samePcm } from '../src/rig/guide-player.ts';
import { createGuideStore } from '../src/rig/guide-store.ts';
import { buildMannequin } from '../src/rig/mannequin.ts';
import { jointWorld } from '../src/rig/pose-edit.ts';
import { KEY_SNAP } from '../src/rig/pose-types.ts';
import { solveBones } from '../src/rig/skeleton.ts';
import { advanceInRange, boneKeyTimes, createActing, enterSpan, frameStepTime, overlayPose, rangeIn, stageMode } from '../src/rig/stage-live.ts';
import { createMirrors, mirrorFit } from '../src/rig/stage-mirror.ts';
import { createStageSound } from '../src/rig/stage-sound.ts';
import { createTrail, hitTrail, trailOf, trailTimes } from '../src/rig/stage-trail.ts';
import { BUILTIN_TEMPLATES } from '../src/rig/templates.ts';
import type { GuidePlayer } from '../src/rig/guide-player.ts';
import type { MirrorHost } from '../src/rig/stage-mirror.ts';
import type { Clock } from '../src/rig/stage-model.ts';
import type { RigGuide, RigGuideStore, RigLiveSource } from '../src/rig/ui-types.ts';
import type { AutoMotion, BonePose, FramePose, RigAnimation, SlotPose } from '../src/rig/types.ts';

let passes = 0;
let failures = 0;
function check(name: string, ok: boolean, detail = ''): void {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
  if (ok) passes++; else failures++;
}
const near = (a: number, b: number, e = 1e-6): boolean => Math.abs(a - b) <= e;
const bone = (p: Partial<BonePose>): BonePose => ({ rot: 0, tx: 0, ty: 0, sx: 1, sy: 1, ...p });
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
const tpl = BUILTIN_TEMPLATES[0];
const man = buildMannequin(tpl);
const motion = (id: string, o: Partial<RigAnimation> = {}): RigAnimation => ({
  version: 1, id, name: id, family: 'humanoid', views: ['front'], duration: 1, loop: false, tracks: [], builtin: false, ...o,
});
const rotTrack = (b: string, keys: [number, number][]) => ({ bone: b, prop: 'rot' as const, keys: keys.map(([t, v]) => ({ t, v })) });
const OFF: AutoMotion = { breath: 0, blink: 0, sway: 0 };
const FULL: AutoMotion = { breath: 1, blink: 1, sway: 1 };

// ---- 状態の表 ----
{
  const all: string[] = [];
  for (const live of [true, false]) for (const step of [1, 2, 3, 4]) for (const studio of [true, false]) for (const finish of [true, false]) {
    const m = stageMode({ live, step, studio, finish });
    const want = live ? 'live' : step === 2 ? 'frozen' : studio ? (finish ? 'finish' : 'pose') : 'play';
    if (m !== want) all.push(`${live}/${step}/${studio}/${finish} → ${m}`);
  }
  check('stageMode: 演じる → ② → スタジオ（仕上がり・ポーズ）→ ふつう の順に、いつでも 1 つ（32 通り）', all.length === 0, all.join(' '));
}

// ---- 範囲 ----
{
  check('rangeIn: 中ならそのまま・長さをはみ出す分は切る', same(rangeIn([0.25, 0.75], 1), { from: 0.25, to: 0.75 }) && same(rangeIn([-1, 9], 1), { from: 0, to: 1 }));
  check('rangeIn: 長さの外・逆さ・短すぎ・数でない・無し・長さ 0 は「範囲は無い」', [
    rangeIn([1.5, 2], 1), rangeIn([0.8, 0.2], 1), rangeIn([0.5, 0.51], 1), rangeIn([NaN, 1], 1), rangeIn([0, Infinity - Infinity], 1), rangeIn(null, 1), rangeIn(undefined, 1), rangeIn([0, 1], 0),
  ].every((r) => r === null));
  const r = { from: 0.25, to: 0.75 };
  check('advanceInRange: 中では進む', near(advanceInRange({ t: 0.3, hold: 0 }, 0.1, r).t, 0.4));
  check('advanceInRange: 終わりに来たら始めへ（はみ出した分は次の周へ持ち越す）', near(advanceInRange({ t: 0.7, hold: 0 }, 0.1, r).t, 0.3));
  check('advanceInRange: 外（前・後ろ・終わりちょうど）からは始めへ', [0, 0.2, 0.75, 0.9].every((t) => advanceInRange({ t, hold: 0 }, 0.05, r).t === 0.25));
  check('advanceInRange: 1 回きりの動きの終わりで止まっていても、始めから繰り返す', same(advanceInRange({ t: 1, hold: 0.4 }, 0.05, r), { t: 0.25, hold: 0 }));
  check('advanceInRange: 1 コマが長くても範囲の中（数周ぶん）', (() => { const t = advanceInRange({ t: 0.3, hold: 0 }, 1.6, r).t; return near(t, 0.4) && t < r.to; })());
  check('advanceInRange: dt が 0・負・数でない時は進まない', [0, -1, NaN].every((dt) => advanceInRange({ t: 0.5, hold: 0 }, dt, r).t === 0.5));
  let c: Clock = { t: 0.25, hold: 0 };
  let total = 0; let wraps = 0; let out = false;
  for (let i = 0; i < 6000; i++) { const n = advanceInRange(c, 1 / 60, r); if (n.t < c.t) wraps++; total += 1 / 60; if (n.t < r.from || n.t >= r.to) out = true; c = n; }
  const lag = Math.abs((c.t - r.from) - (total % 0.5));
  check('advanceInRange: 100 秒回して 200 周・いつも範囲の中・ずれが溜まらない', (wraps === 200 || wraps === 199) && !out && Math.min(lag, 0.5 - lag) < 1e-6, `${wraps} 周 t=${c.t}`);
  check('enterSpan: 中ならそのままの物・外なら始め', enterSpan(c, r) === c && enterSpan({ t: 2, hold: 0 }, r).t === 0.25);
}

// ---- 1 コマ・キーの時刻 ----
{
  const f = KEY_SNAP;
  check('frameStepTime: 格子の上から 1 コマ前・次', near(frameStepTime(5 * f, 1, 1), 6 * f) && near(frameStepTime(5 * f, -1, 1), 4 * f));
  check('frameStepTime: 格子の外からは、向いた側のすぐ隣の格子へ（必ず動く）', near(frameStepTime(5.4 * f, 1, 1), 6 * f) && near(frameStepTime(5.4 * f, -1, 1), 5 * f));
  check('frameStepTime: 端で止まる・長さが格子に乗らない時は長さで止まる', frameStepTime(0, -1, 1) === 0 && frameStepTime(1, 1, 1) === 1 && near(frameStepTime(21 * f, 1, 0.9), 0.9));
  let t = 0; let n = 0;
  while (t < 1 && n < 99) { t = frameStepTime(t, 1, 1); n++; }
  check('frameStepTime: 1 秒の動きを 24 回で渡り切る（小数の誤差で同じ所に止まらない）', n === 24 && t === 1, `${n}`);
  const a = motion('k', { tracks: [rotTrack('head', [[0, 0], [0.5, 10]]), rotTrack('armUpperL', [[0.25, 0], [1, 5]])] });
  check('boneKeyTimes: 選んだ骨のキー・選んでいないか、その骨にキーが無ければ全部の骨', same(boneKeyTimes(a, 'head'), [0, 0.5]) && same(boneKeyTimes(a, null), [0, 0.25, 0.5, 1]) && same(boneKeyTimes(a, 'handL'), [0, 0.25, 0.5, 1]));
}

// ---- overlayPose ----
{
  const base: FramePose = { bones: { head: bone({ rot: 20, tx: 0.1, ty: -0.2, sx: 2, sy: 0.5 }), hip: bone({ rot: 3 }) }, slots: { mouth: { tag: 'closed', alpha: 0.5, z: 3 }, eyeL: { tag: 'closed' } } };
  const top: FramePose = { bones: { head: bone({ rot: 40, tx: 0.2, ty: 0.1, sx: 1.5, sy: 0.5 }), neck: bone({ rot: 7, sx: 1.1 }) }, slots: { mouth: { tag: 'open' } } };
  const keep = JSON.stringify([base, top]);
  const o = overlayPose(base, top);
  check('overlayPose: rot・tx・ty は足し算', near(o.bones.head.rot, 60) && near(o.bones.head.tx, 0.3) && near(o.bones.head.ty, -0.1));
  check('overlayPose: sx・sy は掛け算', near(o.bones.head.sx, 3) && near(o.bones.head.sy, 0.25));
  check('overlayPose: 片方にしか無い骨は、その値のまま', o.bones.hip.rot === 3 && o.bones.neck.rot === 7 && near(o.bones.neck.sx, 1.1));
  check('overlayPose: スロットは、上に在る項目だけ入れ替え（alpha・z は下のまま・上に無いスロットも下のまま）', same(o.slots.mouth, { alpha: 0.5, z: 3, tag: 'open' }) && o.slots.eyeL.tag === 'closed', JSON.stringify(o.slots));
  check('overlayPose: 引数を書き換えない', JSON.stringify([base, top]) === keep);
  check('overlayPose: 上が無ければ下のまま・下が無ければ上のまま・両方無ければ基準の姿勢', same(overlayPose(base, null), base) && same(overlayPose(null, top), top) && same(overlayPose(null, null), { bones: {}, slots: {} }));
  check('overlayPose: 値が undefined の項目は「無い」とみなす・null（印を外す）は在る', (() => {
    const p = overlayPose({ bones: {}, slots: { mouth: { tag: 'closed', alpha: 0.4 } } }, { bones: {}, slots: { mouth: { alpha: undefined, tag: null } } });
    return p.slots.mouth.alpha === 0.4 && p.slots.mouth.tag === null;
  })());
  const picky = { pick: 'smile', shape: 'a', level: 0.9, alpha: 0.7 } as SlotPose;
  const p1 = overlayPose({ bones: {}, slots: { mouth: picky } }, { bones: {}, slots: { mouth: { tag: 'open', shape: 'o', level: 0.3 } as SlotPose } });
  check('overlayPose: 上が絵を選んでいれば、下の名指し（pick）が残って負けない', same(p1.slots.mouth, { alpha: 0.7, tag: 'open', shape: 'o', level: 0.3 }), JSON.stringify(p1.slots.mouth));
  const p2 = overlayPose({ bones: {}, slots: { mouth: picky } }, { bones: {}, slots: { mouth: { alpha: 0.2 } } });
  check('overlayPose: 上が絵を選んでいなければ、下の選び方はそのまま', same(p2.slots.mouth, { ...picky, alpha: 0.2 }));
  check('overlayPose: 接地はどちらかにあれば掛ける', overlayPose({ ...base, ground: true }, top).ground === true && overlayPose(base, { ...top, ground: true }).ground === true && overlayPose(base, top).ground === undefined);
  const a = solveBones(man, tpl, overlayPose({ bones: { head: bone({ rot: 20 }) }, slots: {} }, { bones: { head: bone({ rot: 15 }) }, slots: {} }));
  const b = solveBones(man, tpl, { bones: { head: bone({ rot: 35 }) }, slots: {} });
  check('overlayPose: 20 度の上に 15 度 = 35 度と同じ骨の行列', same(a, b));
}

// ---- 演じる ----
{
  const calls: number[] = [];
  let blinks = true;
  const src = (rot: number, over?: 'rest' | 'motion'): RigLiveSource => ({ pose(dt) { calls.push(dt); return { bones: { head: bone({ rot }) }, slots: {} }; }, blink: () => blinks, ...(over ? { over: () => over } : {}) });
  const step = { c: man, t: tpl, anim: motion('m', { duration: 0.5, tracks: [rotTrack('head', [[0, 0], [0.5, 10]])] }), auto: OFF, playing: true, speed: 1 };
  const a = createActing();
  const stageAuto = createAuto(1); stageAuto.time = 5;
  const kept = JSON.stringify(stageAuto);
  check('演じる: つなぐ前は on = false', !a.on && !a.over);
  a.connect(src(30), { t: 0.4, auto: stageAuto });
  const p = a.step(1 / 60, step);
  check('演じる: 出どころの姿勢がそのまま出る（over なし = 動きは混ざらない）・dt が渡る', a.on && !a.over && p.bones.head.rot === 30 && calls[0] === 1 / 60);
  check('演じる: ステージの自動の動きを書き換えない', JSON.stringify(stageAuto) === kept);
  a.connect(src(30, 'motion'), { t: 0, auto: stageAuto });
  check('演じる: つなぎ替えでは、時刻は続きから（渡した時刻に戻らない）', a.over && near(a.time, 0.4));
  const q = a.step(0.05, step);
  check('演じる over: 時刻が進み、動きの上に足される', near(a.time, 0.45) && near(q.bones.head.rot, 30 + sampleAnimation(step.anim, 0.45).bones.head.rot, 1e-9), `${a.time} ${q.bones.head.rot}`);
  a.step(0.1, step);
  check('演じる over: 1 回きりの動きも、終わりまで行ったら頭へ（終わりで止まらない）', near(a.time, 0.05), String(a.time));
  {
    // 録っている間は、1 回きりの動きは 1 回だけ（録った物は、終わりの姿勢のまま伸びる）。繰り返す動きは、今までどおり回る
    const r = createActing(), rec = { on: true }, live: RigLiveSource = { ...src(0, 'motion'), once: () => rec.on }, loops = { ...step, anim: { ...step.anim, loop: true } };
    r.connect(live, { t: 0, auto: createAuto(1) });
    for (let i = 0; i < 8; i++) r.step(0.1, step);
    const held = r.time, end = r.step(0.1, step);
    check('演じる once: 録っている間、1 回きりの動きは終わりの姿勢で止まる', near(held, 0.5) && near(r.time, 0.5) && near(end.bones.head.rot, 10, 1e-9), `${held} ${end.bones.head.rot}`);
    rec.on = false;
    r.step(0.1, step);
    check('演じる once: 録り終わったら、また頭から', r.time < 0.5, String(r.time));
    rec.on = true;
    const l = createActing(); l.connect(live, { t: 0, auto: createAuto(1) });
    for (let i = 0; i < 6; i++) l.step(0.1, loops);
    check('演じる once: 繰り返す動きは、録っている間も回る', near(l.time, 0.1, 1e-6), String(l.time));
  }
  a.step(0.1, { ...step, playing: false });
  check('演じる over: 再生を止めている間は、動きの時刻だけ止まる', near(a.time, 0.05));
  a.step(0.1, { ...step, speed: 0.5 });
  check('演じる over: 速さが効く', near(a.time, 0.1));
  a.seek(0.3);
  check('演じる over: 時刻を動かせる', near(a.time, 0.3));
  a.step(0.01, { ...step, anim: motion('other', { duration: 0.5 }) });
  check('演じる over: 別の動きに替わったら頭から', near(a.time, 0.01), String(a.time));
  a.step(0.01, { ...step, anim: null });
  check('演じる over: 動きが無ければ、出どころだけになる', !a.over);
  a.connect(null, { t: 0, auto: stageAuto });
  check('演じる: null で外れる', !a.on && !a.over);

  // 自動の動きの続き（息 = 胸の sy）
  const breath: AutoMotion = { breath: 1, blink: 1, sway: 0 };
  const b = createActing();
  const from = createAuto(1); from.time = 0.8;
  b.connect(src(0), { t: 0, auto: from });
  const first = b.step(1 / 60, { ...step, anim: null, auto: breath });
  const cont = createAuto(1); cont.time = 0.8;
  const want = stepAuto(cont, man, tpl, { bones: {}, slots: {} }, 1 / 60, breath);
  check('演じる: 初めてつないだ時、息は今までの続きから', near(first.bones.chest.sy, want.bones.chest.sy, 1e-12));
  let last = first.bones.chest.sy; let jump = 0;
  for (let i = 0; i < 40; i++) { if (i === 20) b.connect(src(5), { t: 0, auto: createAuto(1) }); const s = b.step(1 / 60, { ...step, anim: null, auto: breath }).bones.chest.sy; jump = Math.max(jump, Math.abs(s - last)); last = s; }
  check('演じる: つなぎ替えで息が飛ばない（1 コマの差が 0.0005 以内）', jump < 5e-4, jump.toExponential(2));
  const lidMax = (on: boolean): number => {
    blinks = on; const z = createActing(); z.connect(src(0), { t: 0, auto: createAuto(1) }); let m = 0;
    for (let i = 0; i < 600; i++) { const s = z.step(1 / 60, { ...step, anim: null, auto: breath }); m = Math.max(m, s.bones.lidL?.ty ?? 0, s.slots.eyeL?.tag === 'closed' ? 1 : 0); }
    return m;
  };
  check('演じる: まばたきは source.blink() が true の時だけ', lidMax(true) > 0.4 && lidMax(false) === 0);
  blinks = true;

  // なめらかな変形のあるキャラクター（サンプルと同じ）。先の決まっていない動きなので、揺れは 1 コマずつ積む
  const soft = setDeform(man, { enabled: true });
  const w = createActing();
  let k = 0; let top = 0; let broken = false;
  w.connect({ pose() { k++; return { bones: { head: bone({ rot: Math.sin(k / 8) * 25 }) }, slots: {} }; }, blink: () => true }, { t: 0, auto: createAuto(1) });
  for (let i = 0; i < 240; i++) {
    const p2 = w.step(1 / 60, { ...step, c: soft, anim: null, auto: FULL });
    for (const v of Object.values(p2.soft ?? {})) for (const x of v) { top = Math.max(top, Math.abs(x)); if (!Number.isFinite(x)) broken = true; }
  }
  check('演じる: なめらかな変形のあるキャラクターでも、頭を振ると髪などが揺れる', top > 2 && !broken, `最大 ${top.toFixed(1)} 度`);

  // 出どころが投げても止まらない
  const err = console.error; const said: unknown[] = []; console.error = (...x: unknown[]) => { said.push(x[0]); };
  const bad = createActing();
  bad.connect({ pose() { throw new Error('だめ'); }, blink() { throw new Error('だめ'); }, over() { throw new Error('だめ'); } }, { t: 0, auto: createAuto(1) });
  let threw = false; let posed: FramePose | null = null;
  try { for (let i = 0; i < 5; i++) posed = bad.step(1 / 60, step); } catch { threw = true; }
  console.error = err;
  check('演じる: 出どころが投げても、そのコマは基準の姿勢で続く・知らせは 1 回だけ', !threw && posed !== null && said.length === 1, `${said.length}`);
}

// ---- 仕上がり・renderAt の「頭から進め直し」 ----
{
  // stage.ts の poseFromStart は、使わない途中のコマの接地を省く（20 秒の動きで 1/3 の時間）。接地が揺れの続きに効かない事が前提なので、ここで見張る
  const legs = motion('g', { loop: true, ground: 'lock', tracks: [rotTrack('legUpperL', [[0, 0], [0.5, 50], [1, 0]]), rotTrack('legUpperR', [[0, 0], [0.5, -50], [1, 0]]), rotTrack('head', [[0, 0], [0.5, 30], [1, 0]])] });
  const run = (skip: boolean): FramePose => {
    const s = createAuto(1);
    let p = stepAuto(s, man, tpl, sampleAnimation(legs, 0), 0, FULL);
    for (let i = 1; i <= 80; i++) { const b = sampleAnimation(legs, i / 60); if (skip && i < 80) delete b.ground; p = stepAuto(s, man, tpl, b, 1 / 60, FULL); }
    return p;
  };
  const all = run(false);
  check('頭から進め直す時、途中の接地を省いても、最後の姿勢は同じ（接地は最後に 1 回掛ければよい）', same(run(true), all) && Math.abs(all.bones.root.ty) > 1e-3, `root.ty ${all.bones.root.ty.toFixed(4)}`);
}

// ---- 通り道 ----
{
  check('通り道の点: 1 秒 = 0 から 1/24 秒ごとに 25 点', trailTimes(1, []).length === 25 && near(trailTimes(1, [])[24].t, 1));
  check('通り道の点: 長さが格子に乗らない時は、最後の点が長さ', (() => { const p = trailTimes(0.9, []); return p.length === 23 && p[22].t === 0.9; })());
  check('通り道の点: キーのある所が大きい点・格子の外のキーは点を足す・長さの外は入れない', (() => {
    const p = trailTimes(1, [0, 0.5, 0.51, 3]);
    return p.length === 26 && same(p.filter((x) => x.key).map((x) => x.t), [0, 0.5, 0.51]) && p.every((x, i) => i === 0 || x.t > p[i - 1].t);
  })());
  check('通り道の点: 長さ 0・数でない長さは空', trailTimes(0, [0]).length === 0 && trailTimes(NaN, [0]).length === 0);
  const a = motion('t', { tracks: [rotTrack('armUpperL', [[0, 0], [0.5, -60], [1, 0]])] });
  const p = trailOf(man, tpl, a, 'handL');
  const off = Math.max(...p.map((q) => { const w = jointWorld(man, tpl, sampleAnimation(a, q.t), man.poseMatch).handL; return Math.hypot(w.x - q.x, w.y - q.y); }));
  check('通り道: どの点も、その時刻の関節の位置と同じ', p.length === 25 && off < 1e-9, `${p.length} 点・差 ${off}`);
  check('通り道: 動かした骨の先は動き、動かしていない骨は同じ所に重なる', Math.hypot(p[12].x - p[0].x, p[12].y - p[0].y) > 20 && trailOf(man, tpl, a, 'footL').every((q, _i, all) => q.x === all[0].x && q.y === all[0].y));
  const tr = createTrail();
  const p1 = tr.get(man, tpl, a, 'handL');
  check('通り道の控え: 同じ物なら計算し直さない・動きの中身か骨が変わったら作り直す', tr.get(man, tpl, a, 'handL') === p1 && tr.get(man, tpl, { ...a }, 'handL') !== p1 && tr.get(man, tpl, a, 'handR') !== p1);
  const v = { zoom: 2, ox: 10, oy: 20 };
  const at = (i: number) => ({ x: p[i].x * 2 + 10, y: p[i].y * 2 + 20 });
  check('通り道を押す: 一番近い点・離れていれば null', hitTrail(p, v, at(6).x + 1, at(6).y, 0)?.t === p[6].t && hitTrail(p, v, -500, -500, 0) === null);
  const pile = [0, 1, 2, 3, 4].map((i) => ({ t: i / 24, x: 5, y: 5, key: i === 0 || i === 3 }));
  check('通り道を押す: 重なった点は キー → 今に近い点・今の時刻の点は選ばない', hitTrail(pile, v, 20, 30, 0)?.t === 3 / 24 && hitTrail(pile, v, 20, 30, 3 / 24)?.t === 0 && hitTrail(pile.map((q) => ({ ...q, key: false })), v, 20, 30, 2 / 24)?.t !== 2 / 24);

  // 通り道は、選んだ骨と先祖だけを解く（全部の骨を解くと、20 秒の動きで 1 コマを使い切る）。全部を解いた関節の位置（ステージが丸を描く所）と、1 ビットも違わない事を固定する
  const move = (b: string, prop: 'rot' | 'tx' | 'ty' | 'sx' | 'sy', keys: [number, number][]) => ({ bone: b, prop, keys: keys.map(([t, v2]) => ({ t, v: v2 })) });
  const odd: string[] = []; let points = 0;
  for (const tp of BUILTIN_TEMPLATES) {
    const base = buildMannequin(tp);
    const ids = Object.keys(base.joints);
    // 素体どおりの体つきだと寄せ（poseMatch）が効かないので、関節をずらす
    const joints = Object.fromEntries(ids.map((k, i) => [k, { x: base.joints[k].x + ((i * 37) % 23) - 11, y: base.joints[k].y + ((i * 53) % 29) - 14 }]));
    const all = motion('all', { family: tp.family, duration: 0.7, tracks: ids.flatMap((b, i) => [
      move(b, 'rot', [[0, ((i * 31) % 40) - 20], [0.4, ((i * 17) % 60) - 30], [0.7, 5]]),
      ...(i % 3 === 0 ? [move(b, 'tx', [[0.2, 0.01 * i], [0.6, -0.02 * i]]), move(b, 'ty', [[0, 0.03], [0.7, -0.05]])] : []),
      ...(i % 4 === 0 ? [move(b, 'sx', [[0, 1], [0.5, 1.4]]), move(b, 'sy', [[0.1, 0.7], [0.7, 1.2]])] : []),
    ]) });
    for (const poseMatch of [0, 0.5, 1]) {
      const c = { ...base, joints, poseMatch };
      const full = new Map<number, ReturnType<typeof jointWorld>>();
      for (const b of ids) for (const q of trailOf(c, tp, all, b)) {
        if (!full.has(q.t)) full.set(q.t, jointWorld(c, tp, sampleAnimation(all, q.t), poseMatch));
        const w = full.get(q.t)![b];
        points++;
        if (w.x !== q.x || w.y !== q.y) odd.push(`${tp.id}/${poseMatch}/${b}@${q.t}`);
      }
    }
  }
  check('通り道: 全部の素体・寄せ 0〜1・全部の骨で、全部の骨を解いた関節の位置と、値がそのまま同じ', odd.length === 0 && points > 10000, `${points} 点・違い ${odd.length} ${odd.slice(0, 3).join(' ')}`);
  const reads: Record<string, number> = {};
  const spied = (b: string) => ({ bone: b, prop: 'rot' as const, get keys() { reads[b] = (reads[b] ?? 0) + 1; return [{ t: 0, v: 0 }, { t: 1, v: 40 }]; } });
  const cheap = trailOf(man, tpl, motion('s', { tracks: ['chest', 'armLowerL', 'handL', 'armLowerR', 'handR', 'legUpperL', 'footR', 'hairBack'].map(spied) }), 'handL');
  check('通り道: 読むのは、選んだ骨と先祖のキーだけ（関わらない骨は 1 度も読まない）', cheap.length === 25 && ['chest', 'armLowerL', 'handL'].every((b) => reads[b] > 0) && ['armLowerR', 'handR', 'legUpperL', 'footR', 'hairBack'].every((b) => !reads[b]), JSON.stringify(reads));
  check('通り道: 知らない骨・関節の無い骨では空（落ちない）', trailOf(man, tpl, a, 'nazo').length === 0 && trailOf({ ...man, joints: {} }, { ...tpl, joints: {} }, a, 'handL').length === 0);
}

// ---- 写し先の収め方 ----
{
  const fits = [[600, 900, 1280, 720], [600, 900, 300, 900], [1200, 400, 720, 720]].every(([cw, ch, w, h]) => {
    const m = mirrorFit(cw, ch, w, h);
    const l = m[4], t = m[5], r = m[4] + cw * m[0], b = m[5] + ch * m[3];
    return m[0] === m[3] && m[1] === 0 && m[2] === 0 && l >= w * 0.04 - 1e-9 && t >= h * 0.04 - 1e-9 && near(l, w - r) && near(t, h - b) && (near(l, w * 0.04) || near(t, h * 0.04));
  });
  check('写し先: 縦横の比はそのまま・真ん中・余白 4%（どちらかの向きがちょうど 4%）', fits);
  check('写し先: 大きさ 0 でも数が壊れない', mirrorFit(0, 0, 10, 10).every(Number.isFinite) && mirrorFit(10, 10, 0, 0).every(Number.isFinite));
}

// ---- 写し先の窓（偽の窓）: 主の窓が隠れた時、ステージは outside を見て、進める窓が無くなったら音を止める ----
{
  const g = globalThis as unknown as Record<string, unknown>;
  const makeWindow = () => {
    const queue: (() => void)[] = [];
    const win = Object.assign(new EventTarget(), { closed: false, devicePixelRatio: 1, requestAnimationFrame: (f: () => void) => queue.push(f), cancelAnimationFrame(n: number) { queue[n - 1] = () => undefined; } });
    const doc = Object.assign(new EventTarget(), { hidden: false, defaultView: win });
    const hide = (on: boolean): void => { doc.hidden = on; doc.dispatchEvent(new Event('visibilitychange')); };
    /** この窓の 1 コマ（隠れた窓にはコマが来ない）。 */
    const frame = (): number => { const l = queue.splice(0); for (const f of l) f(); return l.length; };
    const canvas = (): HTMLCanvasElement => ({ clientWidth: 0, clientHeight: 0, width: 0, height: 0, ownerDocument: doc, getContext: () => ({}) }) as unknown as HTMLCanvasElement;
    return { win, doc, hide, frame, canvas };
  };
  const main = makeWindow(); const other = makeWindow();
  g.window = main.win;
  let told = 0; let drove = 0; let run = true;
  const host: MirrorHost = { picture: () => ({ solved: null, w: 1, h: 1 }), cache: null as unknown as MirrorHost['cache'], drive: () => { drove++; }, running: () => run, changed: () => { told++; } };
  // ステージも、同じ知らせで主の窓を見張っている
  main.doc.addEventListener('visibilitychange', host.changed);
  const m = createMirrors(host);
  const inner = m.add(main.canvas(), null);
  check('写し先の窓: 同じ窓の写し先は、外の窓に数えない・自分ではコマを頼まない', m.size === 1 && !m.outside && main.frame() === 0);
  inner();
  told = 0;
  main.hide(true);
  check('写し先の窓: 同じ窓の写し先を外しても、ステージの「隠れた」の見張りは残る', told === 1 && m.size === 0, `${told} 回`);
  const a = m.add(other.canvas(), null);
  const b = m.add(other.canvas(), '#00b140');
  check('写し先の窓: 別の窓が見えていれば outside・その窓のコマで進める', m.outside && other.frame() === 2 && drove === 2);
  told = 0;
  other.hide(true);
  const dark = [m.outside, told];
  other.hide(false);
  check('写し先の窓: 別の窓が隠れたら outside ではない・隠れた時と戻った時に知らせる', same(dark, [false, 2]) && m.outside && told === 4, `${JSON.stringify(dark)} ${told}`);
  told = 0;
  a(); a();
  const once = told;
  other.hide(true); other.hide(false);
  check('写し先の窓: 片方を外すと 1 回だけ知らせる・同じ窓のもう片方の見張りは残る', once === 1 && told === 3 && m.size === 1 && m.outside, `${once} → ${told}`);
  told = 0;
  other.win.closed = true;
  const shut = m.outside;
  other.win.dispatchEvent(new Event('pagehide'));
  const gone = told;
  other.hide(true); b();
  drove = 0;
  other.frame();
  check('写し先の窓: 閉じたら outside ではない・自分で外れて知らせる・見張りもコマも残らない', !shut && gone === 1 && told === 1 && m.size === 0 && drove === 0 && other.frame() === 0, JSON.stringify({ shut, gone, told, drove }));
  const back = makeWindow();
  m.add(back.canvas(), null);
  run = false; drove = 0;
  back.frame();
  const idle = [back.frame(), drove];
  run = true; m.wake();
  const awake = [back.frame(), drove];
  check('写し先の窓: 10 を離れている間はコマを頼まない・戻ると続ける', same(idle, [0, 0]) && same(awake, [1, 1]), JSON.stringify([idle, awake]));
  m.dispose();
  back.frame();
  check('写し先の窓: 片付けると何も残らない', m.size === 0 && !m.outside && back.frame() === 0 && drove === 1);
  delete g.window;
}

// ---- 音の時計（計算） ----
{
  check('lapSound: 音が動きの頭から', same(lapSound(0, 2, 0, 1), { delay: 0, skip: 0, dur: 1 }));
  check('lapSound: 音が後から始まる（正のずれ）', same(lapSound(0, 2, 0.5, 1), { delay: 0.5, skip: 0, dur: 1 }));
  check('lapSound: 音の途中から始まる（負のずれ）', same(lapSound(0, 2, -0.25, 1), { delay: 0, skip: 0.25, dur: 0.75 }));
  check('lapSound: 途中の時刻から・区間の終わりで切る・掛からなければ null', same(lapSound(1, 1.5, 0.5, 2), { delay: 0, skip: 0.5, dur: 0.5 }) && lapSound(0, 0.5, 0.5, 1) === null && lapSound(2, 3, 0, 1) === null);
  check('lapSound: 繰り返さない時（終わり = 無限）は、音の終わりまで', same(lapSound(0.25, Infinity, 0, 1), { delay: 0, skip: 0.25, dur: 0.75 }));
  const laps = [{ at: 10, from: 0.5, to: 1 }, { at: 10.5, from: 0, to: 1 }, { at: 11.5, from: 0, to: 1 }];
  const at = (c: number, rate = 1): number | undefined => lapTime(laps, c, rate)?.t;
  check('lapTime: 始まる前は最初の時刻・周の中・継ぎ目・次の周', at(9) === 0.5 && near(at(10.2)!, 0.7) && at(10.5) === 0 && near(at(11.7)!, 0.2) && lapTime([], 1, 1) === null);
  check('lapTime: 速さが効く・周の終わりを超えない', near(at(10.1, 2)!, 0.7) && at(10.4, 2) === 1);
}

// ---- 音（偽の出口） ----
interface Started { when: number; skip: number; dur: number; rate: number; stopAt: number | null }
function fakeAudio(o: { state?: string; latency?: number } = {}) {
  const started: Started[] = [];
  const log = { resumes: 0, copies: 0, closed: 0, suspends: 0 };
  /** 休ませた出口は、頼んでもすぐには起きない（本物は 0.1 秒ほど）。wakeUp を呼ぶと起きる。 */
  let wakeUp = (): void => undefined;
  const param = (v: number) => ({ value: v, setValueAtTime() { /* 記録しない */ }, linearRampToValueAtTime() { /* 記録しない */ }, cancelScheduledValues() { /* 記録しない */ } });
  /** 作られた順の音量のつまみ（初めの 1 つが、全体の大きさ）。 */
  const gains: { value: number }[] = [];
  const ac = {
    state: o.state ?? 'running', currentTime: 100, outputLatency: o.latency ?? 0, baseLatency: 0, destination: {},
    createGain: () => { const gain = param(1); gains.push(gain); return { gain, connect() { /* 偽 */ }, disconnect() { /* 偽 */ } }; },
    createBuffer: (n: number, length: number, sampleRate: number) => ({ numberOfChannels: n, length, sampleRate, copyToChannel() { log.copies++; } }),
    createBufferSource: () => {
      let rec: Started | null = null;
      const src = {
        buffer: null, playbackRate: param(1), onended: null, connect() { /* 偽 */ },
        start(when: number, skip: number, dur: number) { rec = { when, skip, dur, rate: src.playbackRate.value, stopAt: null }; started.push(rec); },
        stop(at?: number) { if (rec) rec.stopAt = at ?? ac.currentTime; },
      };
      return src;
    },
    resume() { log.resumes++; return log.suspends ? new Promise<void>((res) => { wakeUp = () => { ac.state = 'running'; res(); }; }) : Promise.resolve(); },
    suspend() { log.suspends++; ac.state = 'suspended'; return Promise.resolve(); },
    close() { log.closed++; ac.state = 'closed'; return Promise.resolve(); },
  };
  return { ac, started, log, gains, wakeUp: () => wakeUp(), make: () => ac as unknown as AudioContext };
}
/** 手で進めるタイマー。left = まだ残っている予約の数。 */
function fakeTimer() {
  const list: { f: () => void; at: number; done: boolean }[] = [];
  let now = 0;
  return {
    later(f: () => void, ms: number) { const x = { f, at: now + ms, done: false }; list.push(x); return () => { x.done = true; }; },
    go(ms: number) { now += ms; for (const x of [...list]) if (!x.done && x.at <= now) { x.done = true; x.f(); } },
    get left() { return list.filter((x) => !x.done).length; },
  };
}
/** 鳴る予定の区間（音の時計）。止めた物はそこまで。 */
const spans = (list: Started[]): { a: number; b: number; s: Started }[] => list
  .map((s) => ({ a: s.when, b: Math.min(s.when + s.dur / s.rate, s.stopAt ?? Infinity), s })).filter((x) => x.b - x.a > 0.005).sort((x, y) => x.a - y.a);
const guide = (seconds: number, offset = 0, volume = 1): RigGuide => { const n = Math.round(seconds * 48000); return { name: 'g', pcm: { channels: [new Float32Array(n)], length: n }, offset, volume }; };
{
  // 画面のコマ（1/60 秒）で now() を聞きながら、10 秒ぶん回す
  const run = (f: ReturnType<typeof fakeAudio>, p: GuidePlayer, seconds: number, dt = 1 / 60): number[] => {
    const out: number[] = [];
    for (let i = 0; i < Math.round(seconds / dt); i++) { f.ac.currentTime += dt; out.push(p.now() ?? NaN); }
    return out;
  };
  /** 時刻 x に鳴っている音が、動きの時刻の音と同じ所を指しているか（ずれの最大）。 */
  const soundGap = (f: ReturnType<typeof fakeAudio>, t0: number, x0: number, loop: { from: number; to: number }, rate: number, offset: number, seconds: number, until: number): number => {
    let worst = 0;
    for (let x = x0; x < until; x += 0.0137) {
      const m = loop.from + ((((t0 - loop.from) + (x - x0) * rate) % (loop.to - loop.from)));
      const want = m - offset;
      const on = spans(f.started).filter((s) => x >= s.a && x < s.b);
      const should = want >= 0 && want < seconds;
      if (on.length > 1) return 99; // 2 重
      if (should && !on.length || !should && on.length) { if (Math.min(Math.abs(want), Math.abs(want - seconds), Math.abs(m - loop.from), Math.abs(loop.to - m)) > 0.002) return 98; continue; }
      if (on.length) worst = Math.max(worst, Math.abs(on[0].s.skip + (x - on[0].a) * rate - want));
    }
    return worst;
  };
  {
    const f = fakeAudio();
    const p = createGuidePlayer(f.make);
    const g = guide(1);
    const loop = { from: 0, to: 1 };
    check('音: 鳴らすと true・始まる前の時刻は、頼んだ時刻のまま', p.start(g, 0.25, 1, loop) && p.now() === 0.25);
    const x0 = f.started[0].when;
    const ts = run(f, p, 10);
    check('音: 繰り返しで時刻が 0〜長さの中を回り、進む量がいつも画面のコマと同じ', ts.every((t) => t >= 0 && t < 1 + 1e-9) && ts.slice(4).every((t, i) => near(((t - ts[i + 3]) + 1) % 1, 1 / 60, 1e-6)), `${ts.slice(0, 6).map((t) => t.toFixed(3)).join(' ')}`);
    const gap = soundGap(f, 0.25, x0, loop, 1, 0, 1, f.ac.currentTime);
    check('音: 10 周の継ぎ目で、途切れ・2 重が 1 度も無い（音の位置のずれ 0.001 ms 以内）', gap < 1e-6, String(gap));
    check('音: 時計の時刻と、鳴っている音の所が同じ', near(ts[ts.length - 1], (0.25 + (f.ac.currentTime - x0)) % 1, 1e-6));
    check('音: 長い音は 1 回だけ変換する（鳴らし直しても写さない）', p.start(g, 0.5, 1, loop) && f.log.copies === 1);
    const n = f.started.length;
    p.stop();
    check('音: 止めると、鳴っている物も先に並べた物も全部止まる・時計は null', f.started.slice(0, n).every((s) => s.stopAt !== null || s.when + s.dur / s.rate <= f.ac.currentTime + 1e-9) && p.now() === null);
  }
  for (const [name, t0, loop, rate, offset, seconds] of [
    ['範囲 0.3〜0.55 秒・音は長い', 0.4, { from: 0.3, to: 0.55 }, 1, 0, 3],
    ['速さ 2 倍・音が後から始まる', 0, { from: 0, to: 2 }, 2, 0.5, 1],
    ['速さ 0.25 倍・音の途中から', 0.1, { from: 0, to: 0.8 }, 0.25, -0.4, 1],
    ['先に並べる長さより短い範囲', 0, { from: 0, to: 0.1 }, 1, 0, 1],
  ] as const) {
    const f = fakeAudio();
    const p = createGuidePlayer(f.make);
    p.start(guide(seconds, offset), t0, rate, loop);
    const x0 = 100.03;
    const ts = run(f, p, 6);
    const gap = soundGap(f, t0, x0, loop, rate, offset, seconds, f.ac.currentTime);
    check(`音: ${name} でも、継ぎ目がつながる・時刻は区間の中`, gap < 1e-6 && ts.every((t) => t >= loop.from - 1e-9 && t <= loop.to + 1e-9), `ずれ ${gap}`);
  }
  {
    const f = fakeAudio();
    const p = createGuidePlayer(f.make);
    p.start(guide(3), 0.9, 1, { from: 0.2, to: 0.6 });
    check('音: 範囲の外から鳴らすと始めから', p.now() === 0.2);
    p.start(guide(1), 0.2, 1);
    const ts = run(f, p, 1.5);
    check('音: 繰り返さない時は、時刻が先へ進み続ける（終わりを決めるのはステージ）', near(ts[ts.length - 1], 0.2 + 1.5 - 0.03, 1e-6) && spans(f.started.slice(-1)).length === 1);
  }
  {
    // 画面のコマが 0.8 秒来なかった（先に並べた分より長い）
    const f = fakeAudio();
    const p = createGuidePlayer(f.make);
    const loop = { from: 0, to: 0.3 };
    p.start(guide(2), 0, 1, loop);
    run(f, p, 1);
    const n = f.started.length;
    f.ac.currentTime += 0.8;
    const t = p.now()!;
    const after = f.started.slice(n);
    const on = spans(after).filter((s) => f.ac.currentTime >= s.a && f.ac.currentTime < s.b);
    check('音: コマが 0.8 秒止まっても、遅れた分は頭を飛ばして、動きの時刻と同じ所から鳴る', on.length === 1 && near(on[0].s.skip, t, 1e-6) && on[0].a >= f.ac.currentTime - 1e-9, JSON.stringify({ t, on: on[0]?.s }));
  }
  {
    // 1 時間呼ばれなかった（窓が全部隠れていた）
    const f = fakeAudio();
    const p = createGuidePlayer(f.make);
    p.start(guide(2), 0, 1, { from: 0, to: 0.3 });
    p.now();
    const n = f.started.length;
    f.ac.currentTime += 3600;
    const t = p.now()!;
    const want = (f.ac.currentTime - 100.03) % 0.3;
    check('音: 1 時間呼ばれなくても、過ぎた周を並べ直さない・時刻は合っている', f.started.length - n <= 4 && near(t, want, 1e-6), `足した音 ${f.started.length - n}・${t}`);
  }
  {
    const f = fakeAudio({ latency: 0.08 });
    const p = createGuidePlayer(f.make);
    p.start(guide(5), 0, 1, { from: 0, to: 5 });
    f.ac.currentTime += 0.5;
    const t = p.now()!;
    check('音: 出力の遅れ（0.08 秒）だけ、絵を待たせる', near(t, 0.5 - 0.03 - 0.08, 1e-9), String(t));
    f.ac.outputLatency = 0.2; f.ac.currentTime += 0.01;
    check('音: 遅れの値が途中で大きくなっても、時刻は戻らない', p.now() === t);
    f.ac.outputLatency = 9; f.ac.currentTime += 1;
    check('音: ありえない遅れの値は信じない（0.3 秒まで）', near(p.now()!, 1.51 - 0.03 - 0.3, 1e-9));
  }
  {
    // まだ鳴らせない（利用者が何も押していない）
    let wall = 0;
    const f = fakeAudio({ state: 'suspended' });
    const p = createGuidePlayer(f.make, () => wall);
    const g = guide(1);
    const first = p.start(g, 0, 1);
    for (let i = 0; i < 60; i++) { wall += 16; p.start(g, 0, 1); }
    check('音: 鳴らせない間は false・時計は null・許しの聞き直しは 0.3 秒に 1 回まで', !first && p.now() === null && f.started.length === 0 && f.log.resumes >= 2 && f.log.resumes <= 5, `${f.log.resumes} 回`);
    f.ac.state = 'running';
    check('音: 鳴らせるようになったら、次に呼んだ時に鳴る', p.start(g, 0.4, 1) && p.now() === 0.4);
    f.ac.state = 'suspended';
    check('音: 途中で出口が止まったら null（画面の時計に戻れる）', p.now() === null);
    f.ac.state = 'running';
    p.start(g, 0, 1); p.now();
    wall += 600;
    check('音: 音の時計が 0.5 秒止まったら null・動き出すまで鳴らそうとしない', p.now() === null && !p.start(g, 0, 1));
    f.ac.currentTime += 0.01;
    check('音: 時計がまた動き出したら鳴る', p.start(g, 0, 1));
    let tries = 0;
    const none = createGuidePlayer(() => { tries++; return null; });
    check('音: 出口をまだ作れない時は false・次もまた試す', !none.start(g, 0, 1) && !none.start(g, 0, 1) && tries === 2);
    tries = 0;
    const broke = createGuidePlayer(() => { tries++; throw new Error('出口が無い'); });
    check('音: 出口の作れない機械では落ちずに false・何度も試さない', !broke.start(g, 0, 1) && !broke.start(g, 0, 1) && tries === 1);
  }
  {
    const f = fakeAudio();
    const p = createGuidePlayer(f.make);
    const g = guide(1, 0.5);
    p.scrub(g, 0.75);
    check('音 scrub: その 1 コマ（1/24 秒）だけ鳴る・位置が合う', f.started.length === 1 && near(f.started[0].dur, KEY_SNAP, 1e-9) && near(f.started[0].skip, 0.25, 1e-9) && p.now() === null);
    f.ac.currentTime += 0.01;
    p.scrub(g, 0.8);
    check('音 scrub: 続けて引くと、前の 1 コマを止めてから鳴る（重ならない）', f.started.length === 2 && f.started[0].stopAt !== null);
    p.scrub(g, 0.1);
    check('音 scrub: 音の無い所では鳴らない', f.started.length === 2);
    p.muted = true;
    p.scrub(g, 0.75);
    check('音: 消している間は、鳴らさない・引いても鳴らない・時計は null', !p.start(g, 0.75, 1) && f.started.length === 2 && p.now() === null);
    p.muted = false;
    p.start(g, 0.75, 1);
    p.muted = true;
    check('音: 鳴っている時に消すと、すぐ止まる', f.started[2].stopAt !== null && p.now() === null);
    const zero = createGuidePlayer(f.make);
    check('音: 中身の無い音では鳴らさない（落ちない）', !zero.start({ ...g, pcm: { channels: [], length: 0 } }, 0, 1));
    p.dispose();
    check('音: 片付けると出口を閉じ、その後は鳴らない', f.log.closed === 1 && !p.start(g, 0, 1));
  }
  {
    // 出口の居眠り: 使っていない出口は、無音でも計算を使い続けるので、3 秒で休ませる
    const f = fakeAudio(); const tm = fakeTimer(); let w = 0;
    const p = createGuidePlayer(f.make, () => w, tm.later);
    const g = guide(2);
    const loop = { from: 0, to: 2 };
    /** 音の時計と実時間を ms 進める（出口が動いている間だけ、音の時計も進む）。 */
    const pass = (ms: number): number | null => { w += ms; if (f.ac.state === 'running') f.ac.currentTime += ms / 1000; tm.go(ms); return p.now(); };
    p.start(g, 0, 1, loop);
    for (let i = 0; i < 80; i++) pass(100);
    check('音の出口: 鳴っている間は、何秒たっても休ませない', f.log.suspends === 0 && p.now() !== null);
    p.stop();
    pass(2900);
    const early = f.log.suspends;
    pass(200);
    check('音の出口: 止めてから 3 秒で休ませる（それより前は起きたまま・予約も残らない）', early === 0 && f.log.suspends === 1 && f.ac.state === 'suspended' && tm.left === 0);
    const n = f.started.length;
    const ok = p.start(g, 0.5, 1, loop);
    const held = [p.now(), pass(50), pass(50)];
    check('音の出口: 休んでいても、鳴らすと true・起きるまでは頼んだ時刻のまま待つ（絵も待つ）', ok && f.log.resumes === 1 && same(held, [0.5, 0.5, 0.5]), JSON.stringify(held));
    f.wakeUp(); await Promise.resolve();
    const x0 = f.ac.currentTime;
    pass(530);
    check('音の出口: 起きたら、音の頭を飛ばさずに鳴り、時刻が付いてくる', f.started[n].when > x0 && f.started[n].skip === 0.5 && near(p.now()!, 0.5 + 0.53 - (f.started[n].when - x0), 1e-9), JSON.stringify({ first: f.started[n], now: p.now() }));
    p.stop(); pass(3100);
    p.start(g, 0, 1, loop); p.now();
    pass(400);
    const wait = p.now();
    pass(200);
    check('音の出口: 0.5 秒待っても起きなければ諦める（画面の時計で進める）・許しの聞き直しに戻る', wait === 0 && p.now() === null && !p.start(g, 0, 1, loop) && f.log.resumes === 3, `${wait} ${f.log.resumes} 回`);
    f.wakeUp(); await Promise.resolve();
    f.ac.currentTime += 0.01; // 起きた後で、時計が動いた
    check('音の出口: 後から起きたら、また鳴る', p.start(g, 0.25, 1, loop) && p.now() === 0.25);
    p.stop(); pass(3100);
    const m0 = f.started.length; const x1 = f.ac.currentTime;
    p.scrub(g, 1);
    const bit = f.started.slice(m0);
    f.wakeUp(); await Promise.resolve();
    pass(2000); p.scrub(g, 1.1); pass(2000);
    const still = f.ac.state;
    pass(1100);
    check('音の出口: 休んでいる時に目盛りを引いても、その 1 コマが鳴る・引き終わって 3 秒でまた休む', bit.length === 1 && bit[0].when === x1 && bit[0].skip === 1 && near(bit[0].dur, KEY_SNAP, 1e-9) && still === 'running' && f.ac.state === 'suspended', `${still} → ${f.ac.state}`);
    p.start(g, 0, 1, loop); f.wakeUp(); await Promise.resolve(); p.stop();
    const left = tm.left;
    p.dispose();
    check('音の出口: 片付けると、休ませる予約も残らない', left === 1 && tm.left === 0 && f.log.closed === 1);
  }
  {
    // 音の機械が外れて時計が止まった出口（state は running のまま）
    const f = fakeAudio(); const tm = fakeTimer(); let w = 0;
    const p = createGuidePlayer(f.make, () => w, tm.later);
    const g = guide(1);
    p.start(g, 0, 1); p.now(); w += 600;
    const lost = p.now();
    tm.go(5000); w += 5000;
    check('音の出口: 時計の止まった出口は休ませない（次に鳴らす時に、また 0.5 秒待たない）', lost === null && f.log.suspends === 0 && !p.start(g, 0, 1) && p.now() === null);
  }
}

// ---- 動きの時刻と音をつなぐ所（帯のボタンは偽の要素で） ----
{
  const memory = new Map<string, string>();
  const g = globalThis as unknown as Record<string, unknown>;
  const clicks: (() => void)[] = [];
  g.localStorage = { getItem: (k: string) => memory.get(k) ?? null, setItem: (k: string, v: string) => { memory.set(k, v); } };
  g.document = { createElement: () => ({ hidden: false, disabled: false, attrs: {} as Record<string, string>, classList: { toggle() { /* 偽 */ } }, parentElement: null, setAttribute(k: string, v: string) { this.attrs[k] = v; }, addEventListener(_t: string, f: () => void) { clicks.push(f); } }) };
  const log: string[] = [];
  let t = 0; let can = true;
  const player: GuidePlayer = {
    muted: false,
    start(_g, at, rate, loop) { if (!can) return false; t = at; log.push(`start ${at} x${rate} ${loop ? `${loop.from}-${loop.to}` : '-'}`); return true; },
    stop() { log.push('stop'); }, now: () => t, scrub(_g, at) { log.push(`scrub ${at}`); }, volume(v) { log.push(`vol ${v}`); }, dispose() { log.push('dispose'); },
  };
  const subs = new Set<(id: string) => void>();
  const songs = new Map<string, RigGuide>([['m', guide(1)]]);
  const store: RigGuideStore = { get: (id) => songs.get(id) ?? null, set: (id, v) => { if (v) songs.set(id, v); else songs.delete(id); for (const s of subs) s(id); }, copy() { /* 使わない */ }, subscribe: (cb) => { subs.add(cb); return () => { subs.delete(cb); }; } };
  const changed: (string | null)[] = [];
  let wall = 0;
  const s = createStageSound(store, (id) => changed.push(id), player, () => wall);
  const btn = s.button as unknown as { hidden: boolean; disabled: boolean; attrs: Record<string, string> };
  s.show('none');
  const hid = btn.hidden;
  s.show('m');
  check('音のボタン: 音のある動きの時だけ見える・名前と入切が付く', hid && !btn.hidden && btn.attrs['aria-pressed'] === 'true' && !!btn.attrs['aria-label'] && !!btn.attrs['data-tip']);
  s.show('m', true);
  const locked = [btn.disabled, btn.attrs['data-tip'], btn.attrs['aria-pressed']];
  s.show('m');
  check('音のボタン: 演じている間は押せない・わけを出す・終わると元の文に戻る', same(locked, [true, '演じている間は鳴りません', 'true']) && !btn.disabled && btn.attrs['data-tip'] === '音を消す');
  const all = { from: 0, to: 1 };
  const t1 = s.follow('m', 0.2, 1, all);
  t = 0.25;
  const t2 = s.follow('m', t1!, 1, all);
  t = 0.3;
  const t3 = s.follow('m', t2!, 1, all);
  check('音: 続けて再生している間は鳴らし直さない・返す時刻は音の時計', same([t1, t2, t3], [0.2, 0.25, 0.3]) && log.length === 1, log.join(' / '));
  s.follow('m', 0.7, 1, all);
  check('音: 時刻を動かしたら、そこから鳴らし直す', log[log.length - 1] === 'start 0.7 x1 0-1');
  s.follow('m', 0.7, 2, all);
  check('音: 速さが変わったら、すぐ鳴らし直す', log[log.length - 1] === 'start 0.7 x2 0-1');
  // 範囲と音のずらしは、引いている間は毎コマ変わる。変わるたびに鳴らし直していた時は、鳴り始め（0.03 秒先）を待ち続けて、引いている間じゅう音も絵も止まっていた。
  // そこで「変わったらすぐ」を「引いている間は今のまま進め、手が 0.12 秒止まったら 1 回」に改めた（範囲の外へ出た時だけ、すぐ）
  const half = { from: 0.5, to: 0.9 };
  let n = log.length;
  for (const to of [0.99, 0.95, 0.9]) { wall += 16; s.follow('m', 0.7, 2, { from: 0.5, to }); }
  wall += 100;
  s.follow('m', 0.7, 2, half);
  const waited = log.length === n;
  wall += 30;
  s.follow('m', 0.7, 2, half);
  s.follow('m', 0.7, 2, half);
  check('音: 範囲を引いている間は鳴らしたまま・手が止まったら、新しい範囲で 1 回だけ鳴らし直す', waited && same(log.slice(n), ['start 0.7 x2 0.5-0.9']), log.slice(n).join(' / '));
  n = log.length;
  const again = songs.get('m')!;
  store.set('m', { ...again, pcm: { ...again.pcm }, volume: 0.5 }); // 本物の置き場と同じに、pcm の入れ物を作り直す
  s.follow('m', 0.7, 2, half);
  check('音: 大きさだけの変更では、鳴らしたまま変える・変更の知らせが来る', same(log.slice(n), ['vol 0.5']) && changed.includes('m'));
  store.set('m', { ...songs.get('m')!, offset: 0.1 });
  n = log.length;
  s.follow('m', 0.7, 2, half);
  wall += 130;
  s.follow('m', 0.7, 2, half);
  check('音: 音のずらしが変わったら、手が止まってから鳴らし直す', same(log.slice(n), ['start 0.7 x2 0.5-0.9']), log.slice(n).join(' / '));
  n = log.length;
  s.follow('m', 0.7, 2, { from: 0.1, to: 0.4 });
  check('音: 今の所が新しい範囲の外なら、待たずに鳴らし直す', same(log.slice(n), ['start 0.7 x2 0.1-0.4']), log.slice(n).join(' / '));
  s.rest(); s.rest();
  check('音: 止めるのは 1 回だけ', log.filter((x) => x === 'stop').length === 1 && !s.playing);
  can = false;
  check('音: まだ鳴らせない時は null（画面の時計で進める）・鳴らせたら続きから', s.follow('m', 0.1, 1, null) === null && !s.playing && (() => { can = true; return s.follow('m', 0.15, 1, null) === 0.15 && s.playing; })());
  store.set('m', null);
  check('音: 敷いた音を外したら止まる', s.follow('m', 0.15, 1, null) === null && !s.playing && log[log.length - 1] === 'stop');
  store.set('m', guide(1));
  s.scrub('m', 0.4); s.scrub(null, 0.4); s.scrub('none', 0.4);
  check('音 scrub: 音のある動きだけ', log.filter((x) => x.startsWith('scrub')).length === 1);
  clicks[0]();
  check('音のボタン: 押すと消える・覚える・次に開いた時も消えたまま', player.muted && btn.attrs['aria-pressed'] === 'false' && s.follow('m', 0, 1, null) === null && (() => {
    const next: GuidePlayer = { ...player, muted: false };
    createStageSound(store, () => undefined, next);
    return next.muted;
  })());
  s.dispose();
  check('音: 片付けると、知らせの受け取りも外れる', log[log.length - 1] === 'dispose' && subs.size === 1);

  // 本物の置き場（set のたびに pcm の入れ物を作り直す）と本物の鳴らす側で、4 秒の輪を再生しながら 1 秒引いて、0.5 秒手を止める
  {
    memory.clear();
    const pull = (patch: (u: number) => { offset?: number; volume?: number; to?: number }) => {
      const f = fakeAudio();
      const real = createGuideStore({ backend: null });
      real.set('m', guide(2));
      let w = 0; let to = 4; let at = 0;
      const p = createStageSound(real, () => undefined, createGuidePlayer(f.make, () => w), () => w);
      const frame = (): number => { f.ac.currentTime += 1 / 60; w += 1000 / 60; const was = at; at = p.follow('m', at, 1, { from: 0, to }) ?? NaN; return at - was; };
      for (let i = 0; i < 30; i++) frame();
      const n0 = f.started.length;
      let went = 0; let slow = Infinity;
      for (let i = 1; i <= 60; i++) {
        const q = patch(i / 60);
        if (q.to !== undefined) to = q.to; else real.set('m', { ...real.get('m')!, ...q });
        const d = frame(); went += d; slow = Math.min(slow, d);
      }
      const during = f.started.length - n0;
      for (let i = 0; i < 30; i++) frame();
      const on = spans(f.started).filter((x) => f.ac.currentTime >= x.a && f.ac.currentTime < x.b);
      return { went, slow, during, after: f.started.length - n0 - during, copies: f.log.copies, volume: f.gains[0].value, two: on.length > 1, heard: on.length ? on[0].s.skip + (f.ac.currentTime - on[0].a) + real.get('m')!.offset : NaN, at, end: on.length ? on[0].b + (at - f.ac.currentTime) : NaN };
    };
    const kept = (r: ReturnType<typeof pull>): boolean => near(r.went, 1, 1e-6) && r.slow > 0.016 && r.during === 0 && r.copies === 1;
    const v = pull((u) => ({ volume: 1 - u / 2 }));
    check('音: 再生しながら大きさを引いても、絵は止まらず・鳴らし直さず・音を写し直さない', kept(v) && v.after === 0 && v.volume === 0.5, JSON.stringify(v));
    const o = pull((u) => ({ offset: u * 0.3 }));
    check('音: 再生しながら音をずらしても、絵は止まらない・手を止めると新しい位置で鳴り直す', kept(o) && o.after === 1 && !o.two && near(o.heard, o.at, 1e-6), JSON.stringify(o));
    const e = pull((u) => ({ to: 4 - u * 2 }));
    check('音: 再生しながら範囲の終わりを引いても、絵は止まらない・手を止めると新しい終わりまで鳴る', kept(e) && e.after >= 1 && !e.two && near(e.heard, e.at, 1e-6) && near(e.end, 2, 1e-6), JSON.stringify(e));
    const x = guide(1).pcm;
    check('samePcm: 入れ物を作り直しても、中の波形が同じなら同じ音・波形・長さ・本数が違えば別の音', samePcm(x, { ...x, channels: [...x.channels] }) && !samePcm(x, guide(1).pcm) && !samePcm(x, { ...x, length: 10 }) && !samePcm(x, { ...x, channels: [x.channels[0], x.channels[0]] }));
  }
  delete g.document; delete g.localStorage;
}

console.log(`\n${passes} passed, ${failures} failed`);
process.exit(failures ? 1 : 0); // 出口を休ませる予約（3 秒）を待たない
