// Run with: node --experimental-strip-types --no-warnings tests/scene-model.test.ts
// 11 動画の土台の試験: 時刻（timeline）・カメラと置き場所（view）・編集（edit）・字幕の折り返し（text）・履歴（store）。
import { applyMat, invert } from '../src/rig/math.ts';
import type { RigAnimation, RigDeform } from '../src/rig/types.ts';
import * as E from '../src/scene/edit.ts';
import { PoseTrack, castMotions, motionPose } from '../src/scene/pose-track.ts';
import { addMannequin, sampleProject } from '../src/scene/sample.ts';
import { createSceneStore } from '../src/scene/store.ts';
import type { SceneEvent, SceneStore } from '../src/scene/store.ts';
import { chunks, guessMouth, readSeconds, typedCount, wrapText } from '../src/scene/text.ts';
import { clockText, cutFrames, frameOf, layoutOf, planFrame, spanAt, spanOfCut } from '../src/scene/timeline.ts';
import {
  CUT_MAX, CUT_MIN, FRAME_MAX, FRAME_MIN, SCENE_MAX_CAST, SCENE_MAX_CLIPS, SCENE_MAX_CUTS, SCENE_MAX_ITEMS, SCENE_MAX_KEYS, SCENE_MAX_LINES, SCENE_MAX_SECONDS,
  SCENE_NAME_MAX, SCENE_TEXT_MAX, TRANSITIONS,
} from '../src/scene/types.ts';
import type { ActorItem, Background, CameraKey, Cut, Line, SceneProject, Shake, SoundAsset } from '../src/scene/types.ts';
import { actorMat, backgroundMat, cutView, drawOrder, imageMat, parallax, sampleCamera, samplePlace, sampleShake, viewMat } from '../src/scene/view.ts';
import { mouthFromText } from '../src/voice/index.ts';
import type { MouthOptions } from '../src/voice/types.ts';
import { removePresetHands } from './without-hands.ts';

// 手の形を外して比べる: 分けたカットは時刻の引き算の端数が変わり、移り変わりのちょうど真ん中（blendPose が絵の指し方を替える所）の 1 コマは
// どちらの動きの指し方になるかが端数で決まる（目や口の印でも同じ・前から）。手の形そのものは rig-hands.test.ts で見る。
removePresetHands();

let passes = 0;
let failures = 0;
function check(name: string, ok: boolean, detail = ''): void {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
  if (ok) passes++; else failures++;
}
const near = (a: number, b: number, e = 1e-9): boolean => Math.abs(a - b) <= e;
/** 決まった並びの乱数（0〜1）。 */
function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => { s = (s + 0x6d2b79f5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
/** 中まで凍らせる（書き換えたら例外になる）。大きな画素やファイルの中身は凍らせられないので飛ばす。 */
function freeze<T>(v: T, seen = new Set<unknown>()): T {
  if (typeof v !== 'object' || v === null || ArrayBuffer.isView(v) || seen.has(v)) return v;
  seen.add(v);
  for (const x of Object.values(v)) freeze(x, seen);
  return Object.freeze(v);
}
const cutAt = (p: SceneProject, i: number): Cut => p.cuts[i];
const must = (r: E.Added): { p: SceneProject; id: string } => { if (r.id === null) throw new Error('足せませんでした'); return { p: r.p, id: r.id }; };
const sound = (duration: number, voice?: SoundAsset['voice']): Omit<SoundAsset, 'id'> => ({ name: '音', mime: 'audio/wav', bytes: new Uint8Array(4), duration, ...(voice ? { voice } : {}) });
/** 長さだけを決めたカットの並び。 */
function timed(seconds: readonly number[], fps = 30): SceneProject {
  let p = E.newProject({ fps });
  while (p.cuts.length < seconds.length) p = must(E.addCut(p, null)).p;
  return { ...p, cuts: p.cuts.map((c, i) => ({ ...c, duration: seconds[i] })) };
}

// ---- timeline ----
{
  const p = timed([2, 0.5, 1.03, 3]);
  const l = layoutOf(p);
  check('並び: 前のカットの終わりが次の頭・合計が全体', l.spans.every((s, i) => s.start === l.spans.slice(0, i).reduce((n, x) => n + x.frames, 0)) && l.frames === l.spans.reduce((n, s) => n + s.frames, 0) && near(l.seconds, l.frames / 30));
  check('コマの数は四捨五入・いちばん短くても 1 コマ', cutFrames({ duration: 1.03 }, 30) === 31 && cutFrames({ duration: 0.0001 }, 30) === 1);
  let ok = true;
  for (let f = 0; f < l.frames; f++) { const s = spanAt(l, f); if (f < s.start || f >= s.start + s.frames) ok = false; }
  check('どのコマも、そのコマを含むカットが見つかる', ok);
  check('範囲の外のコマは端のカット', spanAt(l, -5).index === 0 && spanAt(l, 1e9).index === 3);
  ok = true;
  for (const fps of [12, 24, 30, 60]) { const k = layoutOf({ ...p, fps }); for (let f = 0; f < k.frames; f++) if (frameOf(k, f / fps) !== f) ok = false; }
  check('コマ → 秒 → コマが往復する（12・24・30・60）', ok);
  check('秒 → コマは 0〜最後', frameOf(l, -3) === 0 && frameOf(l, 999) === l.frames - 1);
  check('カットの id で引ける・無い id は null', spanOfCut(l, p.cuts[2].id)?.index === 2 && spanOfCut(l, 'zzz') === null);
  check('分:秒の文（繰り上がりも）', clockText(65.3) === '1:05.3' && clockText(59.96) === '1:00.0' && clockText(-1) === '0:00.0');
}
{
  const base = timed([2, 1, 2]);
  const plain = layoutOf(base).frames;
  for (const { id: kind, name } of TRANSITIONS) {
    let p = base;
    for (const c of base.cuts) p = E.setCut(p, c.id, { transition: { kind, duration: 0.5 } });
    const l = layoutOf(p);
    const plans = Array.from({ length: l.frames }, (_, f) => planFrame(p, f));
    const inside = plans.map((x, f) => ({ x, local: f - spanAt(l, f).start, index: spanAt(l, f).index }));
    const mainOk = inside.every((e) => e.x.main.index === e.index && e.x.main.local === e.local);
    const n = kind === 'cut' ? 0 : 15;
    const only = inside.every((e) => (e.x.transition !== null) === (e.local < n) && (!e.x.transition || e.x.transition.kind === kind));
    const ks = inside.filter((e) => e.index === 1 && e.x.transition).map((e) => e.x.transition!);
    const rising = ks.every((t, i) => t.k > (i ? ks[i - 1].k : 0) && t.k < 1);
    const prev = ks.every((t, i) => t.from?.index === 0 && t.from.local === 60 + i);
    const first = inside.filter((e) => e.index === 0 && e.x.transition).every((e) => e.x.transition!.from === null);
    check(`切り替え「${name}」: 長さは変わらず、頭の ${n} コマだけ・前のカットは続きから動く`, l.frames === plain && mainOk && only && rising && prev && first && ks.length === n);
  }
  let p = E.setCut(base, base.cuts[1].id, { transition: { kind: 'fade', duration: 5 } });
  const t = Array.from({ length: 150 }, (_, f) => planFrame(p, f).transition);
  check('カットより長い切り替えは、そのカットの長さまで', t.filter(Boolean).length === 30 && layoutOf(p).frames === plain);
  p = E.setCut(base, base.cuts[1].id, { transition: { kind: 'fade', duration: 0 } });
  check('切り替えの長さ 0 は、いちばん短い長さに直る', p.cuts[1].transition.duration === 0.1);
}
{
  const base = timed([1, 1]);
  check('終わりなし: 最後のコマまで何も掛からない', Array.from({ length: 60 }, (_, f) => planFrame(base, f).ending).every((e) => e === null));
  const p = E.setProject(base, { ending: { kind: 'black', duration: 0.5 } });
  const e = Array.from({ length: 60 }, (_, f) => planFrame(p, f).ending);
  const on = e.filter((x) => x !== null);
  check('終わりの暗転: 最後の 15 コマだけ・だんだん濃くなり最後は 1', on.length === 15 && e.slice(0, 45).every((x) => x === null) && on.every((x, i) => x!.k > (i ? on[i - 1]!.k : 0)) && near(on.at(-1)!.k, 1) && on[0]!.kind === 'black');
  check('終わりを付けても全体の長さは同じ', layoutOf(p).frames === layoutOf(base).frames);
  const long = E.setProject(base, { ending: { kind: 'white', duration: 10 } });
  const all = Array.from({ length: 60 }, (_, f) => planFrame(long, f).ending);
  check('全体より長い終わり: 頭から掛かり、1 を越えない', all.every((x) => x !== null && x.k > 0 && x.k <= 1) && near(all[59]!.k, 1));
}

// ---- view ----
const F = { width: 1080, height: 1920 };
const blank = E.newProject().cuts[0];
const withCam = (k: Partial<CameraKey>, shakes: Shake[] = []): Cut => ({ ...blank, camera: [{ ...E.CAMERA_DEFAULT, ...k }], shakes });
{
  const id = viewMat(cutView(blank, 0, F), 0, F);
  check('動かさないカメラは、画面をそのまま写す', [1, 0, 0, 1, 0, 0].every((v, i) => near(id[i], v, 1e-9)));
  let ok = true; const r = rng(1);
  for (let i = 0; i < 200; i++) {
    const cut = withCam({ x: r() * 2 - 0.5, y: r() * 2 - 0.5, zoom: 0.4 + r() * 4, rot: r() * 360 - 180 });
    const c = cut.camera[0]; const q = applyMat(viewMat(cutView(cut, 0, F), 0, F), { x: c.x * F.width, y: c.y * F.height });
    if (!near(q.x, F.width / 2, 1e-6) || !near(q.y, F.height / 2, 1e-6)) ok = false;
  }
  check('カメラの見ている所が、画面の中央に来る', ok);
  const m = viewMat(cutView(withCam({ zoom: 2 }), 0, F), 0, F);
  const a = applyMat(m, { x: 0, y: 0 }); const b = applyMat(m, { x: 100, y: 0 });
  check('寄り 2 倍で、標準の奥行きの物はちょうど 2 倍に見える', near(Math.hypot(b.x - a.x, b.y - a.y), 200, 1e-9));
  const tilt = applyMat(viewMat(cutView(withCam({ rot: 90 }), 0, F), 0, F), { x: F.width / 2 + 100, y: F.height / 2 });
  check('カメラを時計回りに傾けると、絵は反時計回りに回る', near(tilt.x, F.width / 2, 1e-6) && near(tilt.y, F.height / 2 - 100, 1e-6));
}
{
  const depths = [-0.5, -0.2, 0, 0.3, 0.7, 1];
  const shift = depths.map((d) => { const at = (x: number): number => applyMat(viewMat(cutView(withCam({ x }), 0, F), d, F), { x: 540, y: 960 }).x; return Math.abs(at(0.7) - at(0.5)); });
  check('奥の物ほどカメラの動きが小さく見える', shift.every((v, i) => i === 0 || v < shift[i - 1]) && shift.at(-1)! > 0, shift.map((v) => v.toFixed(0)).join());
  const grow = depths.map((d) => viewMat(cutView(withCam({ zoom: 2 }), 0, F), d, F)[0]);
  check('奥の物ほど寄っても大きくならない', grow.every((v, i) => i === 0 || v < grow[i - 1]) && grow.at(-1)! >= 1);
  check('奥行きの効きは、範囲の外でも 0 より大きい', parallax(99) > 0 && parallax(-99) === parallax(-0.5));
}
{
  // 画面の 4 隅を絵の中へ戻して、絵の外に出ないこと
  const r = rng(7); let worst = 0; let bad = '';
  const sizes = [[1080, 1920], [1920, 1080], [800, 800], [64, 2000], [3000, 90], [1, 1]] as const;
  for (let i = 0; i < 6000; i++) {
    const [iw, ih] = sizes[i % sizes.length];
    const f = i % 2 ? F : { width: 1920, height: 1080 };
    const wild = i % 3 === 0;
    const bg: Background = { ...E.BG_DEFAULT, kind: 'image', fit: 'cover', scale: 0.5 + r() * 2.5, x: r(), y: r(), depth: r() * 1.5 - 0.5 };
    const cut = withCam({ x: r() * (wild ? 3 : 1) - (wild ? 1 : 0), y: r() * (wild ? 3 : 1) - (wild ? 1 : 0), zoom: 0.3 + r() * (wild ? 5.7 : 1.5), rot: (r() - 0.5) * (wild ? 720 : 40) },
      [{ id: 'k1', start: 0, duration: 1, amp: r() * 0.2, freq: 1 + r() * 29 }, { id: 'k2', start: 0.1, duration: 2, amp: r() * 0.2, freq: 14 }]);
    const margin = i % 5 === 0 ? r() * 200 : 0;
    const m = backgroundMat(bg, iw, ih, cutView(cut, r() * 1.2, f), f, margin);
    const inv = invert(m); const k = Math.hypot(m[0], m[1]);
    for (const [x, y] of [[0, 0], [f.width, 0], [0, f.height], [f.width, f.height]]) {
      const q = applyMat(inv, { x, y });
      // はみ出しを画面の画素で測る。margin の分だけ内側にあるはず
      const over = Math.max(-q.x, -q.y, q.x - iw, q.y - ih) * k + margin;
      if (over > worst) { worst = over; if (over > 1e-3) bad = `絵 ${iw}×${ih} ${(over).toFixed(3)} px`; }
    }
  }
  check('枠を埋める背景: カメラ・揺れ・傾きをでたらめに 6000 通り動かしても端が出ない', worst <= 1e-3, bad);
  const m = backgroundMat({ ...E.BG_DEFAULT, kind: 'image', fit: 'contain', scale: 1 }, 1000, 500, cutView(blank, 0, F), F);
  const a = applyMat(m, { x: 0, y: 0 }); const b = applyMat(m, { x: 1000, y: 500 });
  check('全体を見せる背景: 絵が全部入り、幅にぴったり・上下の中央', near(a.x, 0, 1e-6) && near(b.x, 1080, 1e-6) && near(a.y + b.y, 1920, 1e-6) && near(b.y - a.y, 540, 1e-6));
}
{
  const c = must(addMannequin(E.newProject())).p.cast[0].character;
  const pl = { x: 0.3, y: 0.8, size: 0.5, rot: 25, alpha: 1, flip: false };
  const root = c.joints.root;
  let ok = true;
  for (const flip of [false, true]) for (const rot of [0, 25, -190]) for (const size of [0.1, 2]) {
    const q = applyMat(actorMat(c, { ...pl, flip, rot, size }, F), root);
    if (!near(q.x, 0.3 * 1080, 1e-6) || !near(q.y, 0.8 * 1920, 1e-6)) ok = false;
  }
  check('キャラの足もとが、置いた所に来る（反転・回転・大きさによらない）', ok);
  const n = actorMat(c, { ...pl, rot: 0 }, F); const m = actorMat(c, { ...pl, rot: 0, flip: true }, F);
  const pt = { x: root.x + 40, y: root.y - 70 }; const u = applyMat(n, pt); const v = applyMat(m, pt);
  check('左右反転は、足もとを軸にした鏡', near(u.x - 324, -(v.x - 324), 1e-6) && near(u.y, v.y, 1e-6));
  const im = imageMat(200, 100, { ...pl, rot: 0 }, F);
  const mid = applyMat(im, { x: 100, y: 50 }); const top = applyMat(im, { x: 100, y: 0 }); const bot = applyMat(im, { x: 100, y: 100 });
  check('絵は中心が置いた所・高さは枠の比', near(mid.x, 324, 1e-6) && near(mid.y, 1536, 1e-6) && near(bot.y - top.y, 960, 1e-6));
}
{
  const s: Shake = { id: 'k', start: 1, duration: 0.5, amp: 0.05, freq: 14 };
  const amp = (t: number): number => { const v = sampleShake([s], t); return Math.max(Math.abs(v.dx), Math.abs(v.dy)); };
  let head = 0; let tail = 0; let peak = 0;
  for (let i = 0; i < 100; i++) { const u = i / 200; const v = amp(1 + u); peak = Math.max(peak, v); if (u < 0.15) head = Math.max(head, v); if (u > 0.35) tail = Math.max(tail, v); }
  check('揺れ: 始まる前と終わった後は 0・振れ幅を越えない・終わりに向けて弱まる', amp(0.99) === 0 && amp(1.5) === 0 && peak <= 0.05 && peak > 0.01 && tail < head);
  check('揺れ: 同じ時刻なら必ず同じ', JSON.stringify(sampleShake([s], 1.234)) === JSON.stringify(sampleShake([{ ...s }], 1.234)));
}
{
  const keys = [{ t: 0, x: 0, y: 0, size: 1, rot: 0, alpha: 1, flip: false }, { t: 1, x: 1, y: 0, size: 1, rot: 0, alpha: 0, flip: true }, { t: 2, x: 1, y: 1, size: 1, rot: 0, alpha: 0, flip: false }];
  check('置き場所: キーの時刻ではキーの値・間は間の値・端の外は端の値', samplePlace(keys, 1).x === 1 && near(samplePlace(keys, 0.5).x, 0.5) && samplePlace(keys, 9).y === 1 && samplePlace(keys, -1).x === 0);
  check('反転は次のキーまで続き、混ざらない', !samplePlace(keys, 0.999).flip && samplePlace(keys, 1).flip && samplePlace(keys, 1.99).flip && !samplePlace(keys, 2).flip);
  const it = (id: string, depth: number) => ({ kind: 'image' as const, id, name: id, imageId: 'i', depth, hidden: false, keys: [keys[0]] });
  check('描く順: 奥から手前・同じ奥行きは足した順', drawOrder([it('a', 0), it('b', 1), it('c', -0.5), it('d', 0)]).map((x) => x.id).join('') === 'badc');
}

// ---- edit ----
const S = freeze(sampleProject());
const [c1, c2, c3] = S.cuts.map((c) => c.id);
const a2 = S.cuts[1].items[0].id; const b2 = S.cuts[1].items[1].id;
const line2 = S.cuts[1].lines[0].id;
const WITH = freeze((() => {
  let p = must(E.addImage(S, { name: '絵', mime: 'image/png', bytes: new Uint8Array(3), width: 400, height: 300 })).p;
  p = must(E.addSound(p, sound(1.5))).p;
  p = must(E.addShake(p, c2, 1)).p;
  p = must(E.addImageItem(p, c2, p.images[0].id)).p;
  p = E.setCut(p, c1, { bg: { kind: 'image', imageId: p.images[0].id } });
  p = must(E.addClip(p, c2, p.sounds[0].id, 0.5)).p;
  p = must(E.addClip(p, null, p.sounds[0].id, 0)).p;
  return E.setLine(p, c2, line2, { soundId: p.sounds[0].id });
})());
const img = WITH.images[0].id; const snd = WITH.sounds[0].id;
{
  // 凍らせた作品にひととおりの操作をする。書き換えれば例外になる
  const clip = WITH.cuts[1].sounds[0].id; const shake = WITH.cuts[1].shakes[0].id; const mo = (WITH.cuts[1].items[0] as ActorItem).motions[0].id;
  const inCut2: [string, (p: SceneProject) => SceneProject][] = [
    ['カットの名前', (p) => E.setCut(p, c2, { name: 'x' })], ['長さ', (p) => E.setCutDuration(p, c2, 9)], ['置く', (p) => E.place(p, c2, a2, 1, { x: 0.1 }, true)],
    ['カメラ', (p) => E.camera(p, c2, 1, { zoom: 2 }, true)], ['カメラの動き', (p) => E.applyCameraMove(p, c2, 'punch')], ['寄る', (p) => E.cameraToItem(p, c2, a2, 0)],
    ['動き', (p) => E.putMotion(p, c2, a2, 3, null).p], ['動きを直す', (p) => E.setMotion(p, c2, a2, mo, { speed: 2 })], ['動きを消す', (p) => E.removeMotion(p, c2, a2, mo)],
    ['物を直す', (p) => E.setItem(p, c2, a2, { depth: 0.3 })], ['前後', (p) => E.shiftItem(p, c2, a2, 1)], ['物を消す', (p) => E.removeItem(p, c2, a2)],
    ['揺れ', (p) => E.setShake(p, c2, shake, { amp: 0.1 })], ['揺れを消す', (p) => E.removeShake(p, c2, shake)], ['セリフを足す', (p) => E.addLine(p, c2, 1, { text: 'あ' }).p],
    ['セリフを直す', (p) => E.setLine(p, c2, line2, { start: 1 })], ['セリフを消す', (p) => E.removeLine(p, c2, line2)], ['効果音', (p) => E.setClip(p, c2, clip, { volume: 0.2 })],
    ['効果音を消す', (p) => E.removeClip(p, c2, clip)], ['人を足す', (p) => E.addActor(p, c2, p.cast[0].id).p], ['キーを消す', (p) => E.clearKeys(p, c2, null, 1)],
  ];
  const before = JSON.stringify(WITH.cuts); const bad: string[] = []; const share: string[] = [];
  for (const [name, f] of inCut2) {
    try {
      const q = f(WITH);
      if (q === WITH || q.cuts[1] === WITH.cuts[1]) bad.push(`${name}（変わらない）`);
      if (q.cuts[0] !== WITH.cuts[0] || q.cuts[2] !== WITH.cuts[2] || q.cast !== WITH.cast || q.images !== WITH.images || q.sounds !== WITH.sounds || q.music !== WITH.music) share.push(name);
    } catch (e) { bad.push(`${name}（${e instanceof Error ? e.message : String(e)}）`); }
  }
  check(`${inCut2.length} 種の操作: 元の作品を書き換えない・新しい作品が返る`, bad.length === 0 && JSON.stringify(WITH.cuts) === before, bad.join(' / '));
  check('触っていないカット・素材は同じ物のまま（履歴が軽い）', share.length === 0, share.join(' / '));
  const q = E.place(WITH, c2, a2, 1, { x: 0.1 }, true).cuts[1];
  check('同じカットの中でも、触っていない人・セリフは同じ物のまま', q.items[1] === WITH.cuts[1].items[1] && q.lines === WITH.cuts[1].lines && q.camera === WITH.cuts[1].camera);
}
{
  const same: [string, (p: SceneProject) => SceneProject][] = [
    ['無いカットの長さ', (p) => E.setCutDuration(p, 'zz', 3)], ['同じ長さ', (p) => E.setCutDuration(p, c2, p.cuts[1].duration)], ['無いカットを消す', (p) => E.removeCut(p, 'zz')],
    ['同じ所へ動かす', (p) => E.moveCut(p, c2, 1)], ['無い物を置く', (p) => E.place(p, c2, 'zz', 0, { x: 0 })], ['無い物を消す', (p) => E.removeItem(p, c2, 'zz')],
    ['無いセリフ', (p) => E.setLine(p, c2, 'zz', { text: 'a' })], ['無いセリフを消す', (p) => E.removeLine(p, c2, 'zz')], ['無い動き', (p) => E.setMotion(p, c2, a2, 'zz', { speed: 2 })],
    ['無い揺れを消す', (p) => E.removeShake(p, c2, 'zz')], ['無い効果音', (p) => E.setClip(p, c2, 'zz', { volume: 0 })], ['無い BGM を消す', (p) => E.removeClip(p, null, 'zz')],
    ['無い出演者を消す', (p) => E.removeCast(p, 'zz')], ['無い絵を消す', (p) => E.removeImage(p, 'zz')], ['無い音を消す', (p) => E.removeSound(p, 'zz')],
    ['いちばん前の物をさらに前へ', (p) => E.shiftItem(p, c2, p.cuts[1].items.at(-1)!.id, 1)], ['最後の 1 つのキーは消えない', (p) => E.removeKey(p, c2, a2, 0)],
    ['無いカットを分ける', (p) => E.splitCut(p, 'zz', 1).p], ['短すぎる所で分ける', (p) => E.splitCut(p, c2, 0.05).p], ['無い出演者を置く', (p) => E.addActor(p, c2, 'zz').p],
    ['無い音を置く', (p) => E.addClip(p, null, 'zz', 0).p], ['同じカットへ移す', (p) => E.moveLineToCut(p, c2, line2, c2, 0)], ['セリフの無いカットを合わせる', (p) => E.fitCut({ ...p }, 'zz') && p],
  ];
  const bad = same.filter(([, f]) => f(WITH) !== WITH).map(([n]) => n);
  check('できない操作・変わらない操作は、同じ作品をそのまま返す', bad.length === 0, bad.join(' / '));
}
{
  const p = E.setProject(S, { width: 641, height: 1e9, fps: 25, ducking: 9, name: '  \n ' });
  check('作品の設定: 辺は偶数・上限まで、速さは決まった物、名前が空なら前のまま', p.width === 642 && p.height === FRAME_MAX && p.fps === 30 && p.ducking === 1 && p.name === S.name);
  check('数でない大きさは、いちばん小さい大きさ', E.setProject(S, { width: NaN }).width === FRAME_MIN);
  check('カットの長さは上限・下限の間', cutAt(E.setCutDuration(S, c1, 1e9), 0).duration === CUT_MAX && near(cutAt(E.setCutDuration(S, c1, -1), 0).duration, CUT_MIN));
  let q: SceneProject = E.newProject(); const five = q.cuts[0].id;
  for (let i = 0; i < 4; i++) q = must(E.addCut(q, null)).p;
  for (const c of q.cuts) q = E.setCutDuration(q, c.id, 120);
  check('全体の長さの上限: 600 秒いっぱいなら足せない・写せない・伸ばせない', E.addCut(q, null).id === null && E.duplicateCut(q, five).id === null && layoutOf(E.setCutDuration(E.setCutDuration(q, five, 100), q.cuts[1].id, 120)).seconds <= SCENE_MAX_SECONDS);
  q = E.setCutDuration(q, five, 50);
  q = E.setCutDuration(must(E.addCut(q, null)).p, q.cuts[0].id, 120);
  check('伸ばすときも、全体の上限で止まる', near(layoutOf(q).seconds, SCENE_MAX_SECONDS, 1e-6) && near(q.cuts[0].duration, 117, 1e-6), String(q.cuts[0].duration));
  const fill = (f: (p: SceneProject) => E.Added, max: number): boolean => { let x = S; let n = 0; for (;;) { const r = f(x); if (r.id === null) return r.p === x && n >= max - 3 && n <= max; x = r.p; if (++n > max) return false; } };
  check('数の上限: カット・置く物・セリフ・揺れ・動き・出演者は、いっぱいになったら同じ作品と null', fill((x) => { const r = E.addCut(x, null); return r.id ? { p: E.setCutDuration(r.p, r.id, 0.2), id: r.id } : r; }, SCENE_MAX_CUTS)
    && fill((x) => E.addActor(x, c2, x.cast[0].id), SCENE_MAX_ITEMS) && fill((x) => E.addLine(x, c2, 1), SCENE_MAX_LINES) && fill((x) => E.addShake(x, c2, 1), SCENE_MAX_CLIPS)
    && fill((x) => { const n = (x.cuts[1].items[0] as ActorItem).motions.length; return E.putMotion(x, c2, a2, 10 + n / 30, null); }, SCENE_MAX_CLIPS) && fill((x) => E.addCast(x, { character: x.cast[0].character, template: x.cast[0].template }), SCENE_MAX_CAST));
  let k = S; for (let i = 0; i < SCENE_MAX_KEYS + 20; i++) k = E.place(k, c2, a2, i / 30, { x: 0.5 }, true);
  check('キーの数も上限まで', cutAt(k, 1).items[0].keys.length === SCENE_MAX_KEYS);
  const lim = E.place(S, c2, a2, 0, { x: 99, y: -99, size: 0, alpha: 5, rot: NaN }).cuts[1].items[0].keys[0];
  check('置き場所の値は範囲の中に収まる', lim.x === 3 && lim.y === -2 && lim.size === 0.02 && lim.alpha === 1 && Number.isFinite(lim.rot));
  const l = must(E.addLine(S, c2, 99, { text: 'あ'.repeat(1000) }));
  const ln = l.p.cuts[1].lines.find((x) => x.id === l.id)!;
  check('長すぎる文は切る・時刻はカットの中', [...ln.text].length === SCENE_TEXT_MAX && ln.start < S.cuts[1].duration);
  check('長すぎる名前は切る（絵文字を半分に割らない）', E.renameCast(S, S.cast[0].id, '😀'.repeat(99)).cast[0].name === '😀'.repeat(SCENE_NAME_MAX));
}
{
  const r = must(E.addCut(S, c1));
  check('カットを足す: 指した所の後ろ・背景は前と同じ・ほかの順は変わらない', r.p.cuts.map((c) => c.id).join() === [c1, r.id, c2, c3].join() && r.p.cuts[1].bg === S.cuts[0].bg);
  check('カットを動かす: 前へ・後ろへ・行きすぎても端まで', E.moveCut(S, c3, 0).cuts.map((c) => c.id).join() === [c3, c1, c2].join() && E.moveCut(S, c1, 99).cuts.map((c) => c.id).join() === [c2, c3, c1].join());
  let q = S; for (const c of S.cuts) q = E.removeCut(q, c.id);
  check('最後の 1 カットは消せない', q.cuts.length === 1 && q.cuts[0].id === c3);
  const names = new Set<string>(); let p: SceneProject = E.newProject();
  for (let i = 0; i < 6; i++) { const x = must(E.addCut(p, null)); p = i % 2 ? E.removeCut(x.p, x.p.cuts[1].id) : x.p; }
  for (const c of p.cuts) names.add(c.name);
  check('足したり消したりしても、カットの名前が重ならない', names.size === p.cuts.length);
}
/** 作品の中の id を全部集める。 */
const idsOf = (p: SceneProject): string[] => [...p.cast, ...p.images, ...p.sounds, ...p.music].map((x) => x.id)
  .concat(p.cuts.flatMap((c) => [c.id, ...c.shakes.map((x) => x.id), ...c.lines.map((x) => x.id), ...c.sounds.map((x) => x.id), ...c.items.flatMap((i) => [i.id, ...(i.kind === 'actor' ? i.motions.map((m) => m.id) : [])])]));
const unique = (p: SceneProject): boolean => { const x = idsOf(p); return new Set(x).size === x.length && x.every((id) => Number(/\d+$/.exec(id)![0]) < p.nextId); };
{
  const d = must(E.duplicateCut(WITH, c2)); const copy = d.p.cuts[2]; const src = WITH.cuts[1];
  check('カットの写し: 中の id は全部新しい・次の番号より小さい', d.id === copy.id && unique(d.p));
  const strip = (c: Cut): string => JSON.stringify({ ...c, name: '', id: '' }, (k, v) => (k === 'id' || k === 'actorId' ? undefined : v));
  check('カットの写し: 中身は元と同じ・元のカットはそのまま', strip(copy) === strip(src) && d.p.cuts[1] === src);
  check('カットの写し: セリフの話し手は、写した方の人を指す', copy.lines.every((l, i) => l.actorId === (src.lines[i].actorId ? copy.items[src.items.findIndex((x) => x.id === src.lines[i].actorId)].id : null)));
  const twice = must(E.duplicateCut(must(E.duplicateCut(d.p, copy.id)).p, c2)).p;
  check('写しを重ねても id が重ならない', unique(twice) && twice.cuts.length === 6);
}
{
  const cast = WITH.cast[0].id;
  const p = E.removeCast(WITH, cast);
  const gone = p.cuts.every((c) => c.items.every((i) => i.kind !== 'actor' || i.castId !== cast));
  const dangling = p.cuts.some((c) => c.lines.some((l) => l.actorId !== null && !c.items.some((i) => i.id === l.actorId)));
  check('出演者を消す: どのカットからも居なくなる・セリフは残って話し手だけ外れる', gone && !dangling && p.cuts.map((c) => c.lines.length).join() === WITH.cuts.map((c) => c.lines.length).join() && E.castUses(p, cast) === 0 && E.castUses(WITH, cast) === 1);
  check('出演者を消す: 出ていないカットは同じ物のまま', p.cuts[0] === WITH.cuts[0] && p.cuts[2] === WITH.cuts[2]);
  const q = E.removeImage(WITH, img);
  check('絵を消す: 置いた絵は消え、背景は単色に戻る', q.images.length === 0 && q.cuts[0].bg.kind === 'color' && q.cuts[0].bg.imageId === null && !q.cuts[1].items.some((i) => i.kind === 'image') && q.cuts[2] === WITH.cuts[2]);
  const r = E.removeSound(WITH, snd);
  check('音を消す: 効果音・BGM・声から外れる・セリフの文は残る', r.sounds.length === 0 && r.music.length === 0 && r.cuts[1].sounds.length === 0 && r.cuts[1].lines[0].soundId === null && r.cuts[1].lines[0].text === WITH.cuts[1].lines[0].text);
}
{
  const [front, side] = [WITH.cast[0], must(addMannequin(WITH, '横', 'side')).p.cast.at(-1)!];
  const p = E.replaceCast(WITH, front.id, side);
  const ids = new Set(castMotions(p.cast[0]).map((a) => a.id));
  check('キャラの入れ替え: 名前と置き場所はそのまま・無い動きは待機になる', p.cast[0].name === front.name && p.cast[0].character === side.character && p.cuts[1].items[0].keys === WITH.cuts[1].items[0].keys
    && (p.cuts[1].items[0] as ActorItem).motions.every((m) => m.motionId === null || ids.has(m.motionId)));
}
{
  const at = (p: SceneProject, id: string) => p.cuts[1].lines.find((l) => l.id === id)!;
  let r = must(E.addLine(S, c2, 1, { text: 'こんにちは', actorId: b2 }));
  let l = at(r.p, r.id);
  check('セリフを足す: 話し手の名前が付く・長さは文から・時刻の順に並ぶ', l.speaker === 'ハル' && near(l.duration, E.snapSec(readSeconds('こんにちは'), 30)) && r.p.cuts[1].lines.every((x, i, a) => i === 0 || a[i - 1].start <= x.start));
  check('絵や居ない人は話し手になれない', at(must(E.addLine(S, c2, 1, { actorId: 'zz' })).p, `l${S.nextId}`).actorId === null);
  const p = E.setLine(r.p, c2, r.id, { text: 'とてもとても長いあいさつの文に直しました' });
  check('声の無いセリフの文を直すと、長さと口も変わる', at(p, r.id).duration > l.duration && at(p, r.id).mouth.length > l.mouth.length && at(p, r.id).mouth.every((k) => k.t < at(p, r.id).duration));
  l = at(E.setLine(p, c2, r.id, { actorId: a2 }), r.id);
  check('話し手を変えると名前も変わる・自分で書いた名前は勝つ', l.speaker === 'アキ' && at(E.setLine(p, c2, r.id, { actorId: a2, speaker: '謎の声' }), r.id).speaker === '謎の声' && at(E.setLine(p, c2, r.id, { actorId: null }), r.id).speaker === '');
  const mouth = [{ t: 0, tag: 'open' as const }, { t: 0.5, tag: 'closed' as const }];
  const v = E.setLineVoice(p, c2, r.id, { mime: 'audio/wav', bytes: new Uint8Array(9), duration: 2, voice: { text: 'x', speaker: 1, speed: 1 }, mouth });
  l = at(v, r.id);
  check('声を付ける: 音が足され、長さは声より少し長く・口は渡した物', v.sounds.length === 1 && l.soundId === v.sounds[0].id && l.duration > 2 && l.duration < 2.5 && l.mouth === mouth);
  const w = E.setLineVoice(v, c2, r.id, { mime: 'audio/wav', bytes: new Uint8Array(5), duration: 1, voice: { text: 'x', speaker: 1, speed: 1 }, mouth });
  check('声を作り直すと、古い声は捨てる', w.sounds.length === 1 && w.sounds[0].duration === 1 && at(w, r.id).soundId === w.sounds[0].id);
  const t = at(E.setLine(v, c2, r.id, { text: '別の文' }), r.id);
  check('声のあるセリフは、文を直しても長さと口は声のまま', t.duration === l.duration && t.mouth === mouth);
  const off = at(E.setLine(v, c2, r.id, { soundId: null }), r.id);
  check('声を外すと、口は文から作り直す', off.soundId === null && off.mouth !== mouth && off.mouth.length > 2);
  r = must(E.addLine(E.newProject(), 'c1', 0)); check('文なしのセリフも置ける（口は閉じたまま）', r.p.cuts[0].lines[0].duration >= 1 && r.p.cuts[0].lines[0].mouth.every((k) => k.tag === 'closed'));
}
{
  // 作品の「口の動かし方」（lips）は、文から作る口にも効く
  const lips: MouthOptions = { fps: 12, hold: 3, lead: 0, lips: false, shapes: false }; const text = 'まみむめも、おはよう！'; const json = JSON.stringify;
  const lineOf = (p: SceneProject, id: string): Line => p.cuts[1].lines.find((l) => l.id === id)!;
  const edits = (base: SceneProject): { id: string; hand: SceneProject; voiced: SceneProject; made: [string, Line][] } => {
    const { p, id } = must(E.addLine(base, c2, 1, { text, actorId: b2 })); const mouth = [{ t: 0, tag: 'open' as const }, { t: 0.4, tag: 'closed' as const }];
    const voiced = E.setLineVoice(p, c2, id, { mime: 'audio/wav', bytes: new Uint8Array(9), duration: 2, voice: { text: 'x', speaker: 1, speed: 1 }, mouth });
    const after: [string, SceneProject][] = [['足す', p], ['文を直す', E.setLine(p, c2, id, { text: `${text}またね` })], ['長さを直す', E.setLine(p, c2, id, { duration: 1.2 })], ['声を外す', E.setLine(voiced, c2, id, { soundId: null })]];
    return { id, hand: E.setLine(p, c2, id, { mouth, mouthByHand: true }), voiced, made: after.map(([n, q]) => [n, lineOf(q, id)]) };
  };
  const set = edits(E.setProject(S, { lips })); const plain = edits(S);
  const bad = set.made.filter(([, l]) => json(l.mouth) !== json(mouthFromText(l.text, l.duration, lips)) || json(l.mouth) === json(mouthFromText(l.text, l.duration))).map(([n]) => n);
  check(`文から作る口は、作品の「口の動かし方」で作る（${set.made.map(([n]) => n).join('・')}）`, bad.length === 0, bad.join());
  check('文から作る口: 設定の無い作品（前の版の物も）は、標準の作り方のまま', plain.made.every(([, l]) => l.mouth.length > 2 && json(l.mouth) === json(guessMouth(l.text, l.duration))));
  const kept = (p: SceneProject, patch: Partial<Line>): boolean => { const l = lineOf(E.setLine(p, c2, set.id, patch), set.id); return l.text === '別の文' && json(l.mouth) === json(lineOf(p, set.id).mouth); };
  check('文から作る口: 設定があっても、手で直した口（長さが同じ間）と、声のある口は作り直さない', kept(set.hand, { text: '別の文', duration: lineOf(set.hand, set.id).duration }) && kept(set.voiced, { text: '別の文' }));
}
{
  const hal = S.cuts[1].lines[1]; const aki = S.cuts[1].lines[0];
  const p = E.moveLineToCut(S, c2, hal.id, c3, 0.5);
  const m = p.cuts[2].lines.find((l) => l.id === hal.id)!;
  check('セリフを別のカットへ: 移った先の同じ出演者が話す', !p.cuts[1].lines.some((l) => l.id === hal.id) && near(m.start, 0.5) && m.actorId === S.cuts[2].items[0].id && m.text === hal.text);
  const q = E.moveLineToCut(S, c2, aki.id, c3, 99).cuts[2].lines.find((l) => l.id === aki.id)!;
  check('セリフを別のカットへ: 居なければ話し手なし・時刻は中に収まる', q.actorId === null && q.start < S.cuts[2].duration);
  const clip = WITH.cuts[1].sounds[0];
  const c = E.moveClipToCut(WITH, c2, clip.id, c3, 1);
  check('効果音を別のカットへ', c.cuts[1].sounds.length === 0 && c.cuts[2].sounds[0].id === clip.id && near(c.cuts[2].sounds[0].start, 1));
  const fit = E.fitCut(WITH, c2); const end = E.contentSeconds(WITH, WITH.cuts[1]);
  check('長さを中身に合わせる: 中身が全部入り、余りは 0.5 秒まで', fit.cuts[1].duration >= end && fit.cuts[1].duration <= end + 0.5);
}
{
  let p = S;
  p = E.camera(p, c2, 1, { x: 0.3 }, true);
  const n = p.cuts[1].camera.length;
  p = E.moveKey(p, c2, null, 1, 2);
  check('キーを動かす: 数は同じ・時刻の順・値はそのまま', p.cuts[1].camera.length === n && p.cuts[1].camera.some((k) => near(k.t, 2) && near(k.x, 0.3)) && p.cuts[1].camera.every((k, i, a) => i === 0 || a[i - 1].t < k.t));
  p = E.removeKey(p, c2, null, 2);
  check('キーを消す', p.cuts[1].camera.length === n - 1);
  const c = E.clearKeys(p, c2, null, 1).cuts[1].camera;
  check('キーを全部消すと、その時刻の見え方で止まる', c.length === 1 && near(c[0].zoom, sampleCamera(p.cuts[1].camera, 1).zoom));
  const k1 = E.place(S, c2, a2, 1, { x: 0.9 }); const k2 = E.place(S, c2, a2, 1, { x: 0.9 }, true);
  check('キーが 1 つならカットの間ずっと動かす・キーを打てばその時刻だけ', k1.cuts[1].items[0].keys.length === 1 && near(samplePlace(k1.cuts[1].items[0].keys, 0).x, 0.9) && near(samplePlace(k2.cuts[1].items[0].keys, 0).x, 0.36, 0.1) && near(samplePlace(k2.cuts[1].items[0].keys, 1).x, 0.9));
  const moves = E.CAMERA_MOVES.map((m) => E.applyCameraMove(S, c1, m.id).cuts[0]);
  check('カメラの動き 7 種: キーはカットの中・時刻の順', moves.every((m) => m.camera.length >= 1 && m.camera.every((k, i, a) => k.t >= 0 && k.t <= m.duration + 1e-9 && (i === 0 || a[i - 1].t < k.t))));
}

// ---- edit: カットを分ける ----
/** 数は 1e-6 まで・ほかはそのまま比べる。 */
const same = (a: unknown, b: unknown): boolean => (typeof a === 'number' && typeof b === 'number' ? Math.abs(a - b) < 1e-6
  : typeof a === 'object' && typeof b === 'object' && a && b ? [...new Set([...Object.keys(a), ...Object.keys(b)])].every((k) => same((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k])) : a === b);
const finder = (p: SceneProject, cast: string) => { const l = castMotions(p.cast.find((m) => m.id === cast)!); return (id: string): RigAnimation | null => l.find((a) => a.id === id) ?? null; };
/** 分ける前の時刻 at + u と、分けた後ろの u を比べる。 */
function compare(p: SceneProject, at: number, us: readonly number[]): { place: number; camera: number; pose: number; after: Cut; before: Cut } {
  const src = p.cuts[1]; const r = must(E.splitCut(p, src.id, at)); const before = r.p.cuts[1]; const after = r.p.cuts[2];
  let place = 0; let camera = 0; let pose = 0;
  for (const u of us) {
    const ca = sampleCamera(src.camera, at + u); const cb = sampleCamera(after.camera, u);
    camera = Math.max(camera, ...(['x', 'y', 'zoom', 'rot'] as const).map((k) => Math.abs(ca[k] - cb[k])));
    src.items.forEach((it, i) => {
      const other = after.items[i];
      const pa = samplePlace(it.keys, at + u); const pb = samplePlace(other.keys, u);
      place = Math.max(place, ...(['x', 'y', 'size', 'rot', 'alpha'] as const).map((k) => Math.abs(pa[k] - pb[k])), pa.flip === pb.flip ? 0 : 1);
      if (it.kind === 'actor' && other.kind === 'actor') { const f = finder(p, it.castId); if (!same(motionPose(it.motions, at + u, f), motionPose(other.motions, u, f))) pose++; }
    });
  }
  return { place, camera, pose, after, before };
}
/** アキの動きを決めたカット（2 番目・6 秒）。 */
function moving(motions: readonly [number, string][], ease: CameraKey['ease'] = 'linear'): SceneProject {
  let p = E.setCutDuration(S, c2, 6);
  p = E.applyCameraMove(p, c2, 'still');
  for (const [t, x] of [[1, 0.1], [3, 0.9], [5, 0.4]]) { p = E.place(p, c2, a2, t, { x, rot: x * 50, flip: x > 0.5 }, true); p = E.camera(p, c2, t, { zoom: 1 + x }, true); p = E.setKeyEase(p, c2, a2, t, ease); p = E.setKeyEase(p, c2, null, t, ease); }
  p = { ...p, cuts: p.cuts.map((c) => (c.id === c2 ? { ...c, items: c.items.map((i) => (i.id === a2 && i.kind === 'actor' ? { ...i, motions: [i.motions[0]] } : i)) } : c)) };
  for (const [t, id] of motions) p = E.putMotion(p, c2, a2, t, id).p;
  return p;
}
{
  const p = moving([[2, 'walk'], [4, 'wave']]);
  const r = compare(p, 2.5, [0, 1 / 30, 0.2, 0.4]);
  check('分ける: 境目の前後で、置き場所・カメラ・動きがつながる', r.place < 1e-9 && r.camera < 1e-9 && r.pose === 0, `置き場所 ${r.place} カメラ ${r.camera} 動き ${r.pose}`);
  const all = compare(p, 2.5, Array.from({ length: 100 }, (_, i) => i / 30));
  check('分ける: まっすぐ動くキーなら、最後まで同じ見え方', all.place < 1e-6 && all.camera < 1e-6 && all.pose === 0, `置き場所 ${all.place} カメラ ${all.camera} 動き ${all.pose}`);
  check('分ける: 長さの合計は同じ・id は重ならない・後ろは切り替えなし', near(r.before.duration + r.after.duration, 6) && layoutOf(must(E.splitCut(p, c2, 2.5)).p).frames === layoutOf(p).frames && unique(must(E.splitCut(p, c2, 2.5)).p) && r.after.transition.kind === 'cut');
  const step = compare(moving([], 'step'), 3, [0, 0.5, 1.9, 2.1]);
  check('分ける: パッと変わるキーの時刻ちょうどでも、後の値から始まる', step.place < 1e-9 && step.camera < 1e-9);
  const io = compare(moving([], 'inOut'), 2.5, [0]);
  check('分ける: なめらかなキーの途中でも、境目の見え方は同じ', io.place < 1e-9 && io.camera < 1e-9);
  const q = must(E.splitCut(S, c2, S.cuts[1].lines[1].start));
  check('分ける: セリフは始まる側のカットへ・話し手も付いてくる', q.p.cuts[1].lines.length === 1 && q.p.cuts[2].lines.length === 1 && near(q.p.cuts[2].lines[0].start, 0) && q.p.cuts[2].lines[0].actorId === q.p.cuts[2].items[1].id);
}
{
  const p = moving([[2, 'walk']]);
  const r = compare(p, 2, [0, 1 / 30, 0.1]);
  check('分ける: 動きが切り替わる時刻ちょうどでも、姿勢が飛ばない', r.pose === 0, `違うコマ ${r.pose} / 3（なめらかな移り ${(p.cuts[1].items[0] as ActorItem).motions.at(-1)!.blend} 秒が消える）`);
  const s = compare(p, 2.1, [0]);
  check('分ける: 動きが移っている途中でも、姿勢が飛ばない', s.pose === 0);
}
{
  const p = must(E.addShake(S, c2, 1, { duration: 1, amp: 0.1 })).p;
  const r = must(E.splitCut(p, c2, 1.2)).p;
  const u = 1 / 30; const a = sampleShake(p.cuts[1].shakes, 1.2 + u); const b = sampleShake(r.cuts[2].shakes, u);
  check('分ける: 揺れの途中で分けても、揺れが続く', near(a.dx, b.dx, 1e-6) && near(a.dy, b.dy, 1e-6), `前 ${a.dx.toFixed(4)} 後 ${b.dx.toFixed(4)}`);
}
{
  // 1 度分けた後の時刻は 1.0999999999999999 や 0.39999999999999997 のような端数になる
  let p = E.setCutDuration(E.newProject(), 'c1', 3);
  p = must(E.addLine(p, 'c1', 0.6, { text: 'あ' })).p;
  const one = must(E.splitCut(p, 'c1', 0.2)); const two = must(E.splitCut(one.p, one.id, 0.4));
  check('2 度分ける: セリフの頭ちょうどで分けたら、後ろのカットに入る', two.p.cuts[2].lines.length === 1, `前 ${two.p.cuts[1].lines.length} 本（始まり ${two.p.cuts[1].lines[0]?.start}・長さ ${two.p.cuts[1].duration}）・後ろ ${two.p.cuts[2].lines.length} 本`);
  let q = E.setCutDuration(E.newProject(), 'c1', 3);
  q = E.camera(q, 'c1', 0, { zoom: 1 }, true); q = E.setKeyEase(q, 'c1', null, 0, 'step'); q = E.camera(q, 'c1', 1.1, { zoom: 3 }, true);
  const a = must(E.splitCut(q, 'c1', 0.2)); const b = must(E.splitCut(a.p, a.id, 0.9));
  const z = sampleCamera(b.p.cuts[2].camera, 0.5).zoom;
  check('2 度分ける: パッと変わるキーちょうどで分けても、そのキーが消えない', near(z, 3), `寄り ${z}（分ける前は 3）`);
}

// ---- edit: 約束と違う所 ----
{
  const p = E.setCut(S, c1, { name: S.cuts[0].name });
  const drift = (id: string): [CameraKey[], CameraKey[]] => { const a = E.applyCameraMove(p, c1, id); return [[...a.cuts[0].camera], [...E.applyCameraMove(a, c1, id).cuts[0].camera]]; };
  const bad = E.CAMERA_MOVES.filter((m) => { const [a, b] = drift(m.id); return a.some((k, i) => !near(k.x, b[i].x, 1e-9) || !near(k.y, b[i].y, 1e-9) || !near(k.zoom, b[i].zoom, 1e-9)); });
  const x = E.applyCameraMove(E.applyCameraMove(E.applyCameraMove(p, c1, 'zoom-out'), c1, 'zoom-out'), c1, 'zoom-out').cuts[0].camera[0].zoom;
  check('カメラの動き: 同じボタンを 2 回押しても、1 回と同じ', bad.length === 0, `${bad.map((m) => m.name).join('・')}（「ゆっくり引く」3 回で寄り ${x.toFixed(3)}）`);
}
{
  const full = (() => { let k = WITH; for (let i = 0; i < SCENE_MAX_KEYS; i++) k = E.place(k, c2, a2, i / 30, { x: 0.5 }, true); return k; })();
  const bad = ([
    ['無い出演者の名前', WITH, (p) => E.renameCast(p, 'zz', 'x')], ['無い出演者の声', WITH, (p) => E.setCastVoice(p, 'zz', { speaker: 1, speed: 1 })], ['無い揺れを直す', WITH, (p) => E.setShake(p, c2, 'zz', { amp: 0 })],
    ['無いキーを消す', full, (p) => E.removeKey(p, c2, a2, 0.123)], ['無いキーの動き方', WITH, (p) => E.setKeyEase(p, c2, a2, 5, 'in')], ['キーがいっぱい', full, (p) => E.place(p, c2, a2, 9, { x: 0 }, true)],
  ] as [string, SceneProject, (p: SceneProject) => SceneProject][]).filter(([, p, f]) => f(p) !== p).map(([n]) => n);
  check('できない操作（無い id・上限）は、キーと出演者でも同じ作品を返す', bad.length === 0, bad.join(' / '));
  const p = E.setCutDuration(E.setProject(S, { fps: 12 }), c1, CUT_MIN).cuts[0].duration;
  check('12 コマの作品でも、カットはいちばん短い長さを割らない', p >= CUT_MIN - 1e-9, `${p.toFixed(4)} 秒`);
}

// ---- text ----
const width = (s: string): number => [...s].reduce((n, c) => n + (c.codePointAt(0)! < 0x100 ? 0.55 : 1), 0);
const HEAD_NG = new Set('、。，．！？!?」』）)】ー〜…っッゃャゅュょョぁァ々');
const TAIL_NG = new Set('「『（(【');
{
  const phrases = ['今日はいい天気だね。', '「やあ、元気？」', 'ちょっと待って！', 'すごい！もう動いてるね。', 'キャラクターを', '動かしてみよう', 'Hello world', '、', '…', '『夜の街』で', '会った（らしい）', 'チョコレート', '3 つの', '願い', 'って', 'だよ。', '😀'];
  const r = rng(3); let start = ''; let end = ''; let wide = ''; let lost = ''; let blankLine = '';
  for (let i = 0; i < 4000; i++) {
    const text = Array.from({ length: 1 + Math.floor(r() * 9) }, () => phrases[Math.floor(r() * phrases.length)]).join('');
    const max = 8 + Math.floor(r() * 12);
    if (chunks(text).some((c) => width(c) > max)) continue;
    const lines = wrapText(text, max, width);
    lines.forEach((s, k) => {
      if (k > 0 && HEAD_NG.has([...s][0])) start ||= `${lines.join('/')}（幅 ${max}）`;
      if (k < lines.length - 1 && TAIL_NG.has([...s].at(-1)!)) end ||= `${lines.join('/')}（幅 ${max}）`;
      if (width(s) > max + 1e-9) wide ||= s;
      if (!s) blankLine ||= text;
    });
    if (lines.join('').replace(/\s/g, '') !== text.replace(/\s/g, '')) lost ||= text;
  }
  check('折り返し: 行の頭に「、。」っー」などが来ない', !start, start);
  check('折り返し: 行の終わりに「（『が残らない', !end, end);
  check('折り返し: どの行も幅に収まる', !wide, wide);
  check('折り返し: 字が消えたり増えたりしない・空の行を作らない', !lost && !blankLine, lost || blankLine);
}
{
  check('折り返し: 収まる文はそのまま・書いた改行は残る・終わりの空の行は消す', wrapText('あい\nう', 9, width).join('|') === 'あい|う' && wrapText('あ\r\n\nう\n\n', 9, width).join('|') === 'あ||う' && wrapText('', 9, width).join('|') === '');
  const url = 'https://example.com/a/very/long/path/without/any/break';
  let ok = true;
  for (const max of [1, 2, 3, 7]) for (const s of [url, 'あ'.repeat(50), '漢字かな混じりの文です。', '！！！！！！！！！']) { const l = wrapText(s, max, width); if (l.some((x) => width(x) > max && [...x].length > 1) || l.join('').replace(/\s/g, '') !== s) ok = false; }
  check('折り返し: 切れ目の無い長い字も幅で切る（1 字だけは越えてよい）', ok);
  const l = wrapText('今日は朝からずっと雨が降っているので', 14, width);
  check('折り返し: 1〜2 字だけの行を作らず、長さをそろえる', l.length === 2 && l.every((x) => width(x) >= 6), l.join('/'));
}
{
  const bad: string[] = [];
  for (const [text, max] of [['チャンピオンシップ', 7], ['インターナショナル', 4], ['キャラクター', 5], ['ワァァァッと驚くコミュニケーションズ', 6]] as const) {
    const ls = wrapText(text, max, width);
    // 前の行をもう 1 字早く切れば守れたのに、行の頭に置いてしまった所
    ls.forEach((s, k) => { const prev = k ? [...ls[k - 1]] : []; if (k && HEAD_NG.has([...s][0]) && prev.length > 1 && !HEAD_NG.has(prev.at(-1)!)) bad.push(`${ls.join('/')}（幅 ${max}）`); });
  }
  check('折り返し: 幅より長い言葉を字で切るときも、行の頭に「ッ」「ー」を置かない', bad.length === 0, bad.join('・'));
}
{
  let mono = true; let range = true;
  for (const [n, d] of [[10, 2], [40, 3], [400, 20], [1, 1]]) { let last = 0; for (let u = 0; u <= d; u += 1 / 30) { const k = typedCount(n, d, u); if (k < last) mono = false; if (k < 1 || k > n) range = false; last = k; } }
  check('1 文字ずつ: 減らない・1〜全部の間', mono && range);
  check('1 文字ずつ: 読める速さのセリフなら、終わる前に全部出る', [[10, 2], [40, 5], [400, 20], [3, 1]].every(([n, d]) => typedCount(n, d, d * 0.75) === n) && typedCount(0, 1, 1) === 0);
}
{
  const texts = ['こんにちは、元気？', 'あ', '！！！', '', 'Hello 123', '漢字が続く長い説明文を、ゆっくりと読み上げる。', '😀', 'っゃゅ']; let ok = true; let alt = true; let closed = true;
  for (const t of texts) for (const d of [0.2, 0.5, 1, 3.3, 20]) {
    const k = guessMouth(t, d);
    if (k[0]?.t !== 0 || k.some((x, i) => x.t < 0 || x.t >= d || (i > 0 && x.t <= k[i - 1].t))) ok = false;
    // 形が付いたので、あ → い のように開いたまま口が変わる。同じ口（印・形・開き具合）が 2 つ続く無駄が無い事を見る
    if (k.some((x, i) => i > 0 && x.tag === k[i - 1].tag && x.shape === k[i - 1].shape && x.level === k[i - 1].level)) alt = false;
    if (k.some((x) => (x.shape === 'n') !== (x.tag === 'closed'))) alt = false;
    if (d >= 0.5 && k.at(-1)!.tag !== 'closed') closed = false;
  }
  check('口の動き: 時刻は 0〜長さの中で増えていく', ok);
  check('口の動き: 同じ口が続かない・閉じた印だけが n', alt);
  check('口の動き: かなは読めるとおりの母音・句読点で閉じる', guessMouth('あい、う。', 2).map((x) => x.shape).join('') === 'ainun', guessMouth('あい、う。', 2).map((x) => x.shape).join(''));
  check('口の動き: 最後は閉じる', closed);
  check('口の動き: 文字の無い文・記号だけの文では開かない', guessMouth('', 2).length === 1 && guessMouth('！？…', 2).length === 1);
  check('読む長さ: 1〜20 秒・長い文ほど長い', readSeconds('') === 1 && readSeconds('あ'.repeat(999)) === 20 && readSeconds('こんにちは') < readSeconds('こんにちは、今日はいい天気ですね。'));
}

// ---- store ----
function open(p: SceneProject = S, maxSteps?: number): { s: SceneStore; at: (t: number) => void; seen: SceneEvent[] } {
  let t = 0; const seen: SceneEvent[] = [];
  const s = createSceneStore(p, { now: () => t, ...(maxSteps ? { maxSteps } : {}) });
  s.subscribe((w) => { seen.push(w); });
  return { s, at: (v) => { t = v; }, seen };
}
const named = (p: SceneProject, name: string): SceneProject => ({ ...p, name });
{
  const { s, seen } = open();
  check('履歴: 開いたばかりは、戻れない・進めない・変更なし', !s.canUndo && !s.canRedo && !s.dirty && s.undoLabel === null);
  s.commit(S, '何も'); check('履歴: 変わらない作品は積まない・知らせない', !s.canUndo && seen.length === 0);
  const a = named(S, 'A'); const b = named(S, 'B');
  s.commit(a, '1 手目'); s.commit(b, '2 手目');
  check('履歴: 積むと変更あり・戻す物の名前が分かる', s.project === b && s.dirty && s.undoLabel === '2 手目');
  s.undo(); check('履歴: 戻すと前の作品そのもの', s.project === a && s.canRedo);
  s.undo(); check('履歴: 最初まで戻ると変更なし', s.project === S && !s.dirty && !s.canUndo);
  s.undo(); check('履歴: それより前には戻らない', s.project === S);
  s.redo(); s.redo(); s.redo(); check('履歴: 進めると最後の作品', s.project === b && !s.canRedo);
  s.undo(); s.commit(named(S, 'C'), '別の手'); check('履歴: 戻してから積むと、先の手は消える', !s.canRedo && s.project.name === 'C');
  s.markSaved(); check('履歴: 保存すると変更なし・戻すとまた変更あり', !s.dirty && (s.undo(), s.dirty) && (s.redo(), !s.dirty));
}
{
  const { s, at } = open();
  at(0); s.commit(named(S, 'a'), '名前', 'name'); at(1000); s.commit(named(S, 'ab'), '名前', 'name'); at(2100); s.commit(named(S, 'abc'), '名前', 'name');
  s.undo(); check('まとめ: 続けて打った物は 1 手（間が 1.2 秒より短ければ伸びていく）', s.project === S);
  s.redo(); check('まとめ: 進めると、まとめた最後の物', s.project.name === 'abc');
  at(2200); s.commit(named(S, 'abcd'), '名前', 'name'); s.undo(); check('まとめ: 戻す・進めるを挟んだら別の手', s.project.name === 'abc');
  const x = open();
  x.at(0); x.s.commit(named(S, '1'), 'n', 'k'); x.at(1200); x.s.commit(named(S, '2'), 'n', 'k'); x.s.undo(); check('まとめ: 1.2 秒空いたら別の手', x.s.project.name === '1');
  const y = open();
  y.s.commit(named(S, '1'), 'n', 'k'); y.s.commit(named(S, '2'), 'n', 'other'); y.s.commit(named(S, '3'), 'n'); y.s.commit(named(S, '4'), 'n');
  let n = 0; while (y.s.canUndo) { y.s.undo(); n++; } check('まとめ: 名前が違う・名前なしはまとめない', n === 4);
  const z = open();
  z.s.commit(named(S, '1'), 'n', 'k'); z.s.markSaved(); z.s.commit(named(S, '2'), 'n', 'k'); check('まとめ: 保存した後にまとめても、変更ありになる', z.s.dirty);
}
{
  const { s } = open(S, 5);
  for (let i = 0; i < 20; i++) s.commit(named(S, `n${i}`), 'n');
  let n = 0; while (s.canUndo) { s.undo(); n++; }
  check('履歴の数の上限: 古い手から消える', n === 5 && s.project.name === 'n14');
}
{
  const { s, seen } = open();
  s.commit(named(S, 'A'), 'a'); seen.length = 0;
  const drag = named(S, '途中');
  s.preview(drag); check('途中の見せ方: 見えるだけで積まない', s.project === drag && s.previewing && s.undoLabel === 'a' && seen.join() === 'project');
  s.cancelPreview(); check('途中をやめると、元の作品', s.project.name === 'A' && !s.previewing);
  s.preview(drag); s.undo(); check('途中の「元に戻す」は、途中をやめるだけ', s.project.name === 'A' && s.undoLabel === 'a');
  s.preview(drag); s.commit(named(S, 'B'), 'b'); s.undo(); check('途中から決めると 1 手だけ積まれる', s.project.name === 'A');
  s.preview(drag); s.redo(); check('途中では進めない', s.project === drag);
  const p2 = E.newProject(); seen.length = 0; s.load(p2);
  check('開く: 履歴が空・途中も終わり・最初のカットの頭', s.project === p2 && !s.canUndo && !s.canRedo && !s.previewing && !s.dirty && s.view.frame === 0 && s.view.cutId === 'c1' && seen.includes('load'));
  s.load(S, false); check('保存していない物として開くと、変更あり', s.dirty);
  let calls = 0; const off = s.subscribe(() => { calls++; }); s.commit(named(S, 'x'), 'x'); const n = calls; off(); s.commit(named(S, 'y'), 'y'); check('知らせを止められる', n > 0 && calls === n);
}
{
  const { s } = open(WITH);
  const l = layoutOf(WITH);
  s.setView({ frame: l.spans[1].start + 3 }); check('再生位置を動かすと、そのカットが今のカット', s.view.cutId === c2);
  s.setView({ cutId: c3 }); check('カットを選ぶと、再生位置がその頭へ', s.view.frame === l.spans[2].start);
  s.setView({ frame: 1e9 }); check('再生位置は最後のコマまで', s.view.frame === l.frames - 1);
  s.setView({ cutId: 'zz' }); check('無いカットは選べない', s.view.cutId === c3);
  const shake = WITH.cuts[1].shakes[0].id; const clip = WITH.cuts[1].sounds[0].id; const mo = (WITH.cuts[1].items[0] as ActorItem).motions[1].id;
  const cases: [string, Parameters<SceneStore['setView']>[0]['pick'], SceneProject][] = [
    ['人', { kind: 'item', id: a2 }, E.removeItem(WITH, c2, a2)], ['セリフ', { kind: 'line', id: line2 }, E.removeLine(WITH, c2, line2)], ['揺れ', { kind: 'shake', id: shake }, E.removeShake(WITH, c2, shake)],
    ['効果音', { kind: 'sound', id: clip }, E.removeClip(WITH, c2, clip)], ['BGM', { kind: 'music', id: WITH.music[0].id }, E.removeClip(WITH, null, WITH.music[0].id)], ['キー', { kind: 'key', who: null, t: 0 }, E.clearKeys(WITH, c2, null, 0)],
  ];
  const bad = cases.filter(([, pick, next]) => { const x = open(WITH).s; x.setView({ cutId: c2, pick }); const held = x.view.pick === pick; x.commit(next, '消す'); return !held || x.view.pick.kind !== 'none'; }).map(([n]) => n);
  check('選んでいた物が消えたら、何も選んでいない状態に戻る（6 種）', bad.length === 0, bad.join());
  const x = open(WITH).s; x.setView({ cutId: c2, pick: { kind: 'motion', itemId: a2, id: mo } }); x.commit(E.removeMotion(WITH, c2, a2, mo), '消す');
  check('選んでいた動きが消えたら、その人を選んだ状態になる', x.view.pick.kind === 'item' && x.view.pick.id === a2);
  const y = open(WITH).s; y.setView({ cutId: c3 }); y.commit(E.removeCut(WITH, c3), '消す');
  check('今のカットが消えたら、残ったカットに移る・再生位置は長さの中', y.project.cuts.some((c) => c.id === y.view.cutId) && y.view.frame < layoutOf(y.project).frames);
  y.undo(); check('カットを消したのを戻すと、そのカットに戻る', y.view.cutId === c3 && y.view.frame === l.spans[2].start);
  const z = open(WITH).s; z.setView({ cutId: c2 }); z.commit(E.setCut(WITH, c2, { name: 'x' }), 'x'); z.setView({ cutId: c3 }); z.undo();
  check('戻すと、直した所のカットを開く', z.view.cutId === c2);
}
{
  // 再生位置のコマは、いつも今のカットの中（舞台は再生位置を・右の欄は今のカットを見せるので、ずれると別のカットになる）
  const inside = (s: SceneStore): boolean => { const l = layoutOf(s.project); return spanAt(l, s.view.frame).cut.id === s.view.cutId; };
  const p = timed([3, 3, 3]);
  const a = open(p).s; a.setView({ cutId: p.cuts[1].id }); a.commit(E.moveCut(p, p.cuts[1].id, 0), '並べ替え');
  const b = open(p).s; b.setView({ cutId: p.cuts[1].id }); b.commit(E.setCutDuration(p, p.cuts[0].id, 5), '長さ');
  check('カットを並べ替えても・前のカットを伸ばしても、再生位置と今のカットがそろう', inside(a) && inside(b),
    `並べ替え: 今のカット ${a.view.cutId}・${a.view.frame} コマ目は ${spanAt(layoutOf(a.project), a.view.frame).cut.id}／伸ばす: 今 ${b.view.cutId}・${b.view.frame} コマ目は ${spanAt(layoutOf(b.project), b.view.frame).cut.id}`);
  const c = open(p); c.s.preview(E.setCutDuration(p, p.cuts[2].id, 9)); c.s.setView({ frame: 400 }); c.seen.length = 0; const f = c.s.view.frame; c.s.cancelPreview();
  check('途中をやめて再生位置が変わったら、画面にも知らせる', c.s.view.frame === f || c.seen.includes('view'), `${f} → ${c.s.view.frame}・知らせ ${c.seen.join()}`);
}


// ---- なめらかな変形（10 アニメ）のキャラ ----
{
  const m0 = addMannequin(E.newProject()); const deform: RigDeform = { version: 1, enabled: true, wind: 1, slots: {} };
  let p: SceneProject = { ...m0.p, cast: m0.p.cast.map((m) => ({ ...m, character: { ...m.character, deform } })) };
  const a = E.addActor(p, 'c1', m0.id!); p = a.p;
  p = E.putMotion(p, 'c1', a.id!, 0.5, castMotions(p.cast[0]).find((m) => m.name === '歩き')!.id).p;
  const inp = (): ConstructorParameters<typeof PoseTrack>[0] => ({ member: p.cast[0], item: p.cuts[0].items[0] as ActorItem, lines: [], fps: 24 });
  const sig = (t: PoseTrack, f: number): string => JSON.stringify(t.solve(f).items.map((i) => [i.slot, i.m, i.mesh ? [...i.mesh.xy] : null]));
  const seq = new PoseTrack(inp()); const all = Array.from({ length: 80 }, (_, f) => sig(seq, f));
  check('なめらかな変形: 網で動く', seq.solve(20).items.some((i) => i.mesh !== undefined));
  const any = new PoseTrack(inp()); check('なめらかな変形: どのコマから描いても同じ', [79, 5, 50, 0].every((f) => sig(any, f) === all[f]));
  p = E.putMotion(p, 'c1', a.id!, 2.6, null).p; const cont = new PoseTrack(inp(), seq); const fresh = new PoseTrack(inp());
  check('なめらかな変形: 後ろだけ直しても、頭から計算した物と同じ', [79, 64, 55, 30].every((f) => sig(cont, f) === sig(fresh, f)) && sig(cont, 60) === all[60]);
}

console.log(`\n${passes} passed, ${failures} failed`);
if (failures) process.exit(1);
