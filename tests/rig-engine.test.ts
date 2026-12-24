// Run with: node --experimental-strip-types --no-warnings tests/rig-engine.test.ts
// 10 アニメのエンジン（templates・skeleton・anim・auto・raster・mannequin・presets/idle）の試験。確認用の PNG を tests/out/rig/ に出す。
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { IDENTITY, angleOf, applyMat, mul, normDeg, rotate, scale, translate } from '../src/rig/math.ts';
import { boneOrder, unitOf } from '../src/rig/family.ts';
import { BUILTIN_TEMPLATES } from '../src/rig/templates.ts';
import { applyGround, solve } from '../src/rig/skeleton.ts';
import { addCustomSlot, addSkin, addVariant, applySkin, setActive } from '../src/rig/character.ts';
import { frameCount, frameTime, sampleAnimation, validateAnimation } from '../src/rig/anim.ts';
import { bakeFrames, createAuto, stepAuto } from '../src/rig/auto.ts';
import { alphaBounds, itemsBounds, renderFrame } from '../src/rig/raster.ts';
import { buildMannequin, guideImage, mannequinSlots } from '../src/rig/mannequin.ts';
import { PRESET_ANIMATIONS, animationsFor } from '../src/rig/presets/index.ts';
import { AUTO_DEFAULT, HUMANOID_BONES, HUMANOID_SLOTS } from '../src/rig/types.ts';
import type { RGBAImage } from '../src/core/types.ts';
import type {
  Attachment, AutoMotion, DrawItem, FramePose, Mat, RigAnimation, RigCharacter, RigTemplate, Vec2,
} from '../src/rig/types.ts';

let passes = 0;
let failures = 0;
function check(name: string, ok: boolean, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
  if (ok) passes++; else failures++;
}
const near = (a: number, b: number, e = 1e-6) => Math.abs(a - b) <= e;
const nearM = (a: Mat, b: Mat, e = 1e-9) => a.every((v, i) => near(v, b[i], e));
const OUT = path.resolve('tests/out/rig');
fs.mkdirSync(OUT, { recursive: true });

async function writePng(name: string, img: RGBAImage) {
  await sharp(Buffer.from(img.data.buffer, img.data.byteOffset, img.data.byteLength), { raw: { width: img.width, height: img.height, channels: 4 } })
    .png().toFile(path.join(OUT, name));
}
const px = (img: RGBAImage, x: number, y: number): number[] => { const o = (y * img.width + x) * 4; return [img.data[o], img.data[o + 1], img.data[o + 2], img.data[o + 3]]; };
const [FS, FD, SS] = BUILTIN_TEMPLATES;
const preset = (id: string): RigAnimation => PRESET_ANIMATIONS.find((a) => a.id === id)!;
const IDLE = preset('idle');
const SIDE_IDLE = preset('side-idle');

// ---- 試験用のアニメーション ----
const swing: RigAnimation = {
  version: 1, id: 'test-swing', name: '腕振り', family: 'humanoid', views: ['front', 'side'], duration: 1, loop: true, builtin: false,
  tracks: [
    { bone: 'armUpperL', prop: 'rot', keys: [{ t: 0, v: -40 }, { t: 0.5, v: 40 }, { t: 1, v: -40 }] },
    { bone: 'armUpperR', prop: 'rot', keys: [{ t: 0, v: 40 }, { t: 0.5, v: -40 }, { t: 1, v: 40 }] },
    { bone: 'hip', prop: 'ty', keys: [{ t: 0, v: 0 }, { t: 0.25, v: -0.02 }, { t: 0.5, v: 0 }, { t: 0.75, v: -0.02 }, { t: 1, v: 0 }] },
    { bone: 'hip', prop: 'tx', keys: [{ t: 0, v: -0.03 }, { t: 0.5, v: 0.03 }, { t: 1, v: -0.03 }] },
  ],
};
const jump: RigAnimation = {
  version: 1, id: 'test-jump', name: 'ジャンプ', family: 'humanoid', views: ['front', 'side'], duration: 0.8, loop: false, builtin: false,
  tracks: [
    { bone: 'hip', prop: 'ty', keys: [{ t: 0, v: 0 }, { t: 0.15, v: 0.1, ease: 'out' }, { t: 0.4, v: -0.5, ease: 'out' }, { t: 0.65, v: 0.05, ease: 'in' }, { t: 0.8, v: 0 }] },
    { bone: 'hip', prop: 'tx', keys: [{ t: 0, v: 0 }, { t: 0.4, v: 0.4 }, { t: 0.8, v: 0 }] },
    { bone: 'legUpperL', prop: 'rot', keys: [{ t: 0, v: 0 }, { t: 0.4, v: 25 }, { t: 0.8, v: 0 }] },
    { bone: 'legUpperR', prop: 'rot', keys: [{ t: 0, v: 0 }, { t: 0.4, v: -25 }, { t: 0.8, v: 0 }] },
    { bone: 'armUpperL', prop: 'rot', keys: [{ t: 0, v: 0 }, { t: 0.4, v: -150 }, { t: 0.8, v: 0 }] },
    { bone: 'armUpperR', prop: 'rot', keys: [{ t: 0, v: 0 }, { t: 0.4, v: 150 }, { t: 0.8, v: 0 }] },
  ],
};
const shake: RigAnimation = {
  version: 1, id: 'test-shake', name: '激しく揺らす', family: 'humanoid', views: ['front'], duration: 0.5, loop: true, builtin: false,
  tracks: [{ bone: 'hip', prop: 'tx', keys: [{ t: 0, v: -0.5, ease: 'linear' }, { t: 0.25, v: 0.5, ease: 'linear' }, { t: 0.5, v: -0.5 }] }],
};

const mFS = buildMannequin(FS);
const mFD = buildMannequin(FD);
const mSS = buildMannequin(SS);
const pairs: [RigTemplate, RigCharacter][] = [[FS, mFS], [FD, mFD], [SS, mSS]];

// ---- テンプレート ----
{
  check('最初の 3 種のテンプレートは前からの並び・id・向き', FS.id === 'front-standard' && FD.id === 'front-sd' && SS.id === 'side-standard'
    && FS.view === 'front' && FD.view === 'front' && SS.view === 'side');
  check('テンプレート: 全部の骨（34 本）の関節を持つ・builtin', BUILTIN_TEMPLATES.every((t) => HUMANOID_BONES.every((b) => {
    const j = t.joints[b.id]; return j && Number.isFinite(j.x) && Number.isFinite(j.y) && j.x >= 0 && j.x <= t.width && j.y >= 0 && j.y <= t.height;
  }) && t.builtin && Object.keys(t.joints).length === 34));
  check('キャンバス寸法: 標準 600×900・SD 512×512・横向き 600×900', FS.width === 600 && FS.height === 900 && FD.width === 512 && FD.height === 512 && SS.width === 600 && SS.height === 900);
  const headRatio = (t: RigTemplate) => (t.joints.root.y - t.joints.hairFront.y) / (t.joints.head.y - t.joints.hairFront.y + 8);
  check('頭身: 標準 約 6.5・SD 約 2.5', Math.abs(headRatio(FS) - 6.5) < 0.9 && Math.abs(headRatio(FD) - 2.5) < 0.6, `${headRatio(FS).toFixed(2)} / ${headRatio(FD).toFixed(2)}`);
  const j = FS.joints;
  check('正面の左右: 左 = 画面の左（x が小さい）・左右が中心に対称', j.armUpperL.x < j.armUpperR.x && j.legUpperL.x < j.legUpperR.x && j.eyeL.x < j.eyeR.x
    && near(300 - j.eyeL.x, j.eyeR.x - 300, 1) && near(300 - j.footL.x, j.footR.x - 300, 8));
  check('関節の順: 足もと > 腰 > 胸 > 首 > 頭（上へ）', j.root.y > j.hip.y && j.hip.y > j.chest.y && j.chest.y > j.neck.y && j.neck.y > j.head.y
    && j.head.y > j.eyeL.y && j.eyeL.y > j.browL.y && j.mouth.y > j.eyeL.y);
  check('横向き: 右を向く（目・口が頭より右）・手前の z', SS.joints.eyeR.x > SS.joints.head.x && SS.joints.mouth.x > SS.joints.head.x
    && (SS.z?.armUpperL ?? 0) < 120 && (SS.z?.legUpperR ?? 0) > 120 && (SS.z?.footR ?? 0) < 130);
  check('各 SD は頭が大きい（頭 / 全身）', (FD.joints.head.y - FD.joints.hairFront.y) / FD.joints.root.y > 0.3);
}

// ---- solve ----
{
  const base = solve(mFS, FS, null);
  check('solve(null): 全部の骨が IDENTITY', boneOrder().every((b) => nearM(base.bones[b.id], IDENTITY)));
  const nSlots = Object.values(mFS.slots).filter((s) => s.variants.length).length;
  check('solve(null): items = 絵のあるスロット数・奥 → 手前', base.items.length === nSlots
    && base.items[0].slot === 'hairBack' && base.items[base.items.length - 1].slot === 'hairFront');
  const empty = solve(mFS, FS, { bones: {}, slots: {} });
  check('空の姿勢でも全部 IDENTITY（寄せ 0 のキャラクター）', boneOrder().every((b) => nearM(empty.bones[b.id], IDENTITY, 1e-7)));
  const a0 = solve(mFS, FS, { bones: {}, slots: { eyeL: { alpha: 0 } } });
  check('alpha 0 は items に入れない', a0.items.length === nSlots - 1 && !a0.items.some((i) => i.slot === 'eyeL'));
  const aHalf = solve(mFS, FS, { bones: {}, slots: { eyeL: { alpha: 0.5 } } });
  check('alpha は DrawItem へ', aHalf.items.find((i) => i.slot === 'eyeL')?.alpha === 0.5);

  // 1 本回すと子も回る
  const J = mFS.joints;
  const pose: FramePose = { bones: { armUpperL: { rot: 30, tx: 0, ty: 0, sx: 1, sy: 1 } }, slots: {} };
  const s = solve(mFS, FS, pose);
  const rot = (p: Vec2, c: Vec2, deg: number): Vec2 => applyMat(mul(translate(c.x, c.y), mul(rotate(deg), translate(-c.x, -c.y))), p);
  const elbow = applyMat(s.bones.armUpperL, J.armLowerL);
  const exElbow = rot(J.armLowerL, J.armUpperL, 30);
  check('1 本回す: 肩は動かず、ひじが肩の回りに 30 度', near(applyMat(s.bones.armUpperL, J.armUpperL).x, J.armUpperL.x) && near(elbow.x, exElbow.x) && near(elbow.y, exElbow.y));
  const wrist = applyMat(s.bones.armLowerL, J.handL);
  const exWrist = rot(J.handL, J.armUpperL, 30);
  check('子（前腕・手）も 30 度回る・つながったまま', near(wrist.x, exWrist.x, 1e-6) && near(wrist.y, exWrist.y, 1e-6)
    && near(applyMat(s.bones.armLowerL, J.armLowerL).x, elbow.x) && near(applyMat(s.bones.handL, J.handL).y, wrist.y));
  check('回していない骨（胴・反対の腕）は動かない', nearM(s.bones.chest, IDENTITY) && nearM(s.bones.armUpperR, IDENTITY) && nearM(s.bones.legUpperL, IDENTITY));
  // 親の回転が子の局所の回転と合わさる
  const pose2: FramePose = { bones: { armUpperL: { rot: 30, tx: 0, ty: 0, sx: 1, sy: 1 }, armLowerL: { rot: 20, tx: 0, ty: 0, sx: 1, sy: 1 } }, slots: {} };
  const s2 = solve(mFS, FS, pose2);
  const ang = (m: Mat) => Math.atan2(m[1], m[0]) * 180 / Math.PI;
  check('回転は親と子で足される（30 + 20 = 50 度）', near(ang(s2.bones.armLowerL), 50, 1e-6) && near(ang(s2.bones.armUpperL), 30, 1e-6));

  // scale は骨の関節を中心に
  const sc = solve(mFS, FS, { bones: { chest: { rot: 0, tx: 0, ty: 0, sx: 1, sy: 2 } }, slots: {} });
  check('sy は骨の関節を中心に伸びる（関節は動かない・首は上へ 2 倍）', near(applyMat(sc.bones.chest, J.chest).y, J.chest.y)
    && near(applyMat(sc.bones.chest, J.neck).y, J.chest.y + (J.neck.y - J.chest.y) * 2));

  // tx/ty は unit に比例
  const big: RigCharacter = { ...mFS, joints: Object.fromEntries(Object.entries(mFS.joints).map(([k, v]) => [k, { x: v.x * 2, y: v.y * 2 }])) };
  const bigT: RigTemplate = { ...FS, joints: big.joints as Record<string, Vec2> };
  const ty = { bones: { hip: { rot: 0, tx: 0.1, ty: -0.2, sx: 1, sy: 1 } }, slots: {} };
  const d1 = solve(mFS, FS, ty).bones.hip;
  const d2 = solve(big, bigT, ty).bones.hip;
  const u1 = unitOf(mFS.joints); const u2 = unitOf(big.joints);
  check('tx・ty は unit（腰 → 首の長さ）に比例', near(u2 / u1, 2) && near(d1[4], 0.1 * u1, 1e-6) && near(d1[5], -0.2 * u1, 1e-6) && near(d2[4] / d1[4], 2, 1e-6) && near(d2[5] / d1[5], 2, 1e-6));

  // 姿勢の寄せ
  const sh = mFS.joints.armUpperL;
  const lowerRot = rot(J.armLowerL, sh, 30);
  const off: RigCharacter = { ...mFS, joints: { ...mFS.joints, armLowerL: lowerRot, handL: rot(J.handL, sh, 30) } };
  const tdir = angleOf(FS.joints.armUpperL, FS.joints.armLowerL);
  const cdir = angleOf(off.joints.armUpperL, off.joints.armLowerL);
  const neutral: FramePose = { bones: {}, slots: {} };
  const dirAfter = (match: number): number => {
    const m = solve(off, FS, neutral, { match }).bones.armUpperL;
    return angleOf(applyMat(m, off.joints.armUpperL), applyMat(m, off.joints.armLowerL));
  };
  check('寄せ: 30 度ずらした描き（元の向きとの差 30 度）', near(normDeg(cdir - tdir), 30, 1e-6));
  check('寄せ match 1: 動かした後の腕の向き = テンプレートの向き', near(normDeg(dirAfter(1) - tdir), 0, 1e-6), `${dirAfter(1).toFixed(2)} vs ${tdir.toFixed(2)}`);
  check('寄せ match 0: 30 度ずれたまま', near(normDeg(dirAfter(0) - tdir), 30, 1e-6));
  check('寄せ match 0.5: 半分', near(normDeg(dirAfter(0.5) - tdir), 15, 1e-6));
  check('寄せ: 既定は c.poseMatch', near(normDeg(angleOf(off.joints.armUpperL, applyMat(solve({ ...off, poseMatch: 0 }, FS, neutral).bones.armUpperL, off.joints.armLowerL)) - tdir), 30, 1e-6));
  check('寄せ: pose = null（基準の姿勢）は掛けない', nearM(solve(off, FS, null).bones.armUpperL, IDENTITY));
  // 寄せは子の向きを二重に回さない（前腕は描いた向きがテンプレートと同じなら、肩が寄せた分だけ前腕を戻す）
  const lowerM = solve(off, FS, neutral, { match: 1 }).bones.armLowerL;
  const tLow = angleOf(FS.joints.armLowerL, FS.joints.handL);
  const cLow = angleOf(off.joints.armLowerL, off.joints.handL);
  const lowAfter = angleOf(applyMat(lowerM, off.joints.armLowerL), applyMat(lowerM, off.joints.handL));
  check('寄せ: 前腕の向きもテンプレートに合う', near(normDeg(lowAfter - tLow), 0, 1e-6) && near(normDeg(cLow - tLow), 30, 1e-6));

  // タグの差し替え
  const eye = mFS.slots.eyeL;
  const closedPose: FramePose = { bones: {}, slots: { eyeL: { tag: 'closed' } } };
  const st = solve(mFS, FS, closedPose);
  check('タグ: closed で閉じ目に差し替わる', st.items.find((i) => i.slot === 'eyeL')?.attachment.id === eye.variants[1].id
    && solve(mFS, FS, neutral).items.find((i) => i.slot === 'eyeL')?.attachment.id === eye.variants[0].id);
  const noTag = solve(mFS, FS, { bones: {}, slots: { eyeL: { tag: 'open' } } });
  check('タグ: 印のバリエーションが無ければ今の物', noTag.items.find((i) => i.slot === 'eyeL')?.attachment.id === eye.variants[0].id);
  const hid: RigCharacter = { ...mFS, slots: { ...mFS.slots, eyeL: { ...eye, active: -1 } } };
  check('タグ: active -1 は出さない', !solve(hid, FS, closedPose).items.some((i) => i.slot === 'eyeL'));
}

// ---- anim ----
{
  const mk = (ease: 'linear' | 'in' | 'out' | 'inOut' | 'step'): RigAnimation => ({
    version: 1, id: 'e', name: 'e', family: 'humanoid', views: ['front'], duration: 1, loop: false, builtin: false,
    tracks: [{ bone: 'head', prop: 'rot', keys: [{ t: 0, v: 0, ease }, { t: 1, v: 10 }] }],
  });
  const v = (a: RigAnimation, t: number) => sampleAnimation(a, t).bones.head.rot;
  check('ease linear', near(v(mk('linear'), 0.25), 2.5));
  check('ease in（2 次・遅く始まる）', near(v(mk('in'), 0.5), 2.5));
  check('ease out（2 次・速く始まる）', near(v(mk('out'), 0.5), 7.5));
  check('ease inOut（S 字・中央で半分・端でゆるやか）', near(v(mk('inOut'), 0.5), 5) && v(mk('inOut'), 0.1) < 1 && near(v(mk('inOut'), 0.25), 10 * (3 * 0.0625 - 2 * 0.015625)));
  check('ease step（次のキーまで前の値）', near(v(mk('step'), 0.99), 0) && near(v(mk('step'), 1), 10));
  check('ease 省略は inOut', near(v({ ...mk('inOut'), tracks: [{ bone: 'head', prop: 'rot', keys: [{ t: 0, v: 0 }, { t: 1, v: 10 }] }] }, 0.25), v(mk('inOut'), 0.25)));
  const a = mk('linear');
  check('端: loop でなければ止まる（前も後ろも）', near(v(a, -3), 0) && near(v(a, 5), 10) && near(v(a, 1), 10));
  const lp: RigAnimation = { ...a, loop: true, tracks: [{ bone: 'head', prop: 'rot', keys: [{ t: 0, v: 0, ease: 'linear' }, { t: 0.5, v: 10, ease: 'linear' }, { t: 1, v: 0 }] }] };
  check('loop は duration で折り返す（1.25 = 0.25・-0.25 = 0.75）', near(v(lp, 1.25), v(lp, 0.25)) && near(v(lp, -0.25), v(lp, 0.75)) && near(v(lp, 2.5), 10));
  const keys3: RigAnimation = { ...a, tracks: [{ bone: 'head', prop: 'rot', keys: [{ t: 0, v: 0, ease: 'linear' }, { t: 0.5, v: 4, ease: 'linear' }, { t: 1, v: 20, ease: 'linear' }] }] };
  check('3 つのキー: 区間ごとに補間', near(v(keys3, 0.25), 2) && near(v(keys3, 0.75), 12));
  const noTrack = sampleAnimation(a, 0.5);
  check('トラックの無い prop は基準（rot 0・tx 0・ty 0・sx 1・sy 1）・無い骨は出さない', noTrack.bones.head.sx === 1 && noTrack.bones.head.sy === 1 && noTrack.bones.head.tx === 0 && noTrack.bones.head.ty === 0 && !('hip' in noTrack.bones));
  const st: RigAnimation = { ...a, slotTracks: [{ slot: 'eyeL', alpha: [{ t: 0, v: 1, ease: 'linear' }, { t: 1, v: 0 }], tags: [{ t: 0.3, tag: 'closed' }, { t: 0.6, tag: null }] }] };
  check('slotTracks: alpha の補間と tag の切り替え（前は出さない）', near(sampleAnimation(st, 0.5).slots.eyeL.alpha!, 0.5) && sampleAnimation(st, 0.1).slots.eyeL.tag === undefined
    && sampleAnimation(st, 0.4).slots.eyeL.tag === 'closed' && sampleAnimation(st, 0.7).slots.eyeL.tag === null);
  check('frameCount: 繰り返す物は round(長さ × fps)・1 回きりは最後のコマが長さに届く数', frameCount(lp, 12) === 12 && frameCount({ ...lp, duration: 0.01 }, 12) === 1 && frameCount({ ...lp, duration: 0.9 }, 12) === 11 && frameCount(a, 12) === 13
    && frameCount({ ...a, duration: 0.01 }, 12) === 2 && frameCount({ ...a, duration: 2.4 }, 12) === 30 && frameCount({ ...a, duration: 0.8 }, 15) === 13);
  check('frameTime: i / fps・繰り返さない物は長さまで', near(frameTime(lp, 12, 3), 0.25) && near(frameTime(a, 12, 30), 1) && near(frameTime(lp, 12, 30), 2.5));
  check('validateAnimation: プリセット全部（と試験用）は空', PRESET_ANIMATIONS.every((p) => validateAnimation(p).length === 0) && [swing, jump, shake].every((x) => validateAnimation(x).length === 0));
  const bad: RigAnimation = { ...lp, id: '', duration: 0, views: [], tracks: [
    { bone: 'zzz', prop: 'rot', keys: [{ t: 0, v: 0 }] },
    { bone: 'head', prop: 'rot', keys: [{ t: 0.5, v: 0 }, { t: 0.2, v: 1 }] },
    { bone: 'head', prop: 'sx', keys: [{ t: 0, v: 0 }, { t: 0, v: 1 }] },
    { bone: 'head', prop: 'ty', keys: [] },
    { bone: 'head', prop: 'tx', keys: [{ t: 0, v: Number.NaN }] },
  ], slotTracks: [{ slot: 'qq' }, { slot: 'eyeL', alpha: [{ t: 0, v: 2 }] }] };
  const probs = validateAnimation(bad);
  check('validateAnimation: 壊れた物の問題を出す', probs.length >= 9, `${probs.length} 件`);
  check('validateAnimation: 繰り返すのに最初と最後が違う', validateAnimation({ ...lp, tracks: [{ bone: 'head', prop: 'rot', keys: [{ t: 0, v: 0 }, { t: 1, v: 5 }] }] }).length === 1);
  const af = animationsFor('front'); const as = animationsFor('side');
  check('animationsFor: 正面（先頭 idle）・横向き（先頭 side-idle）・その向きの物だけ', af.length >= 14 && af[0].id === 'idle' && as.length >= 8 && as[0].id === 'side-idle'
    && af.every((x) => x.views.includes('front')) && as.every((x) => x.views.includes('side')) && af !== animationsFor('front'));
  check('プリセット: 待機（idle・side-idle）は繰り返す 2〜3 秒', [IDLE, SIDE_IDLE].every((p) => !!p && p.loop && p.duration >= 2 && p.duration <= 3 && p.name === '待機' && p.builtin));
}

// ---- auto ----
const flat = (p: FramePose): number[] => boneOrder().flatMap((b) => { const q = p.bones[b.id]; return q ? [q.rot, q.tx * 100, q.ty * 100, (q.sx - 1) * 100, (q.sy - 1) * 100] : [0, 0, 0, 0, 0]; });
const dPose = (a: FramePose, b: FramePose): number => { const x = flat(a); const y = flat(b); return x.reduce((s, v, i) => s + Math.abs(v - y[i]), 0); };
{
  const f1 = bakeFrames(mFS, FS, swing, 12, AUTO_DEFAULT, { seed: 7 });
  const f2 = bakeFrames(mFS, FS, swing, 12, AUTO_DEFAULT, { seed: 7 });
  check('bakeFrames: コマ数 = frameCount', f1.length === 12 && bakeFrames(mFS, FS, null, 12, AUTO_DEFAULT).length === 24 && bakeFrames(mFS, FS, null, 24, AUTO_DEFAULT, { seconds: 1 }).length === 24);
  check('bakeFrames: 同じ引数なら同じ結果', JSON.stringify(f1) === JSON.stringify(f2));
  const base = sampleAnimation(swing, 0.3);
  const snapshot = JSON.stringify(base);
  stepAuto(createAuto(1), mFS, FS, base, 1 / 60, AUTO_DEFAULT);
  check('stepAuto: base を書き換えない', JSON.stringify(base) === snapshot);

  // つなぎ目
  for (const [label, anim, tp, ch] of [['腕振り', swing, FS, mFS], ['待機', IDLE, FS, mFS], ['横向き待機', SIDE_IDLE, SS, mSS]] as const) {
    for (const fps of [12, 24]) {
      const fr = bakeFrames(ch, tp, anim, fps, AUTO_DEFAULT, { seed: 3 });
      let maxAdj = 0;
      for (let i = 0; i + 1 < fr.length; i++) maxAdj = Math.max(maxAdj, dPose(fr[i], fr[i + 1]));
      const seam = dPose(fr[fr.length - 1], fr[0]);
      check(`つなぎ目（${label}・${fps}fps）: 最後 → 最初が隣どうしの 2 倍以内`, seam <= 2 * maxAdj + 1e-9, `seam ${seam.toFixed(3)} / 隣の最大 ${maxAdj.toFixed(3)}`);
    }
  }
  const idleBake = bakeFrames(mFS, FS, null, 12, AUTO_DEFAULT, { seconds: 3 });
  let maxAdj = 0;
  for (let i = 0; i + 1 < idleBake.length; i++) maxAdj = Math.max(maxAdj, dPose(idleBake[i], idleBake[i + 1]));
  check('つなぎ目（a = null）', dPose(idleBake[idleBake.length - 1], idleBake[0]) <= 2 * maxAdj + 1e-9);

  // 呼吸
  const longer = bakeFrames(mFS, FS, null, 12, AUTO_DEFAULT, { seconds: 8, seed: 5 });
  const sys = longer.map((p) => p.bones.chest?.sy ?? 1);
  check('呼吸: 胸の sy が 1 ± 0.012 の範囲を行き来する', Math.max(...sys) <= 1.0121 && Math.min(...sys) >= 0.9879 && Math.max(...sys) > 1.01 && Math.min(...sys) < 0.99, `${Math.min(...sys).toFixed(4)}〜${Math.max(...sys).toFixed(4)}`);
  const tys = longer.map((p) => p.bones.chest?.ty ?? 0);
  check('呼吸: 息を吸うと（sy が大きいとき）胸が上へ（ty が負）', sys.every((s, i) => (s - 1) * tys[i] <= 1e-12) && Math.min(...tys) < -0.003);
  const half: AutoMotion = { breath: 0.5, blink: 1, sway: 1 };
  const sys2 = bakeFrames(mFS, FS, null, 12, half, { seconds: 8, seed: 5 }).map((p) => p.bones.chest?.sy ?? 1);
  check('呼吸: 強さ 0.5 で振れ幅が半分', near(Math.max(...sys2) - 1, (Math.max(...sys) - 1) / 2, 1e-3));
  const off = bakeFrames(mFS, FS, null, 12, { breath: 0, blink: 0, sway: 0 }, { seconds: 4 });
  check('全部 0 なら何も足さない', off.every((p) => (p.bones.chest?.sy ?? 1) === 1 && Object.values(p.slots).every((s) => s.tag === undefined)
    && Object.values(p.bones).every((b) => b.rot === 0 && b.sy === 1 && b.ty === 0)));
  const per = bakeFrames(mFS, FS, null, 12, AUTO_DEFAULT, { seconds: 9.6, seed: 5 }).map((p) => p.bones.chest?.sy ?? 1);
  check('呼吸の周期は約 3.2 秒（9.6 秒で 3 周 = 上向きの横切りが 2 回）', (() => { let up = 0; for (let i = 1; i < per.length; i++) if (per[i - 1] < 1 && per[i] >= 1) up++; return up === 2; })());

  // まばたき
  const fr10 = bakeFrames(mFS, FS, null, 24, AUTO_DEFAULT, { seconds: 10, seed: 11 });
  const closedIdx = fr10.map((p, i) => (p.slots.eyeL?.tag === 'closed' ? i : -1)).filter((i) => i >= 0);
  check('まばたき（閉じ目あり）: タグ closed が出る・左右そろう', closedIdx.length >= 2 && fr10.every((p) => (p.slots.eyeL?.tag === 'closed') === (p.slots.eyeR?.tag === 'closed')));
  // 連続する閉じのかたまりごとの長さ
  const runs: number[] = []; let run = 0;
  fr10.forEach((p) => { if (p.slots.eyeL?.tag === 'closed') run++; else if (run) { runs.push(run); run = 0; } });
  if (run) runs.push(run);
  check('まばたき: 1 回は約 0.2 秒（24fps で 1〜6 コマ）・3〜6 秒おき', runs.length >= 1 && runs.length <= 3 && runs.every((r) => r >= 1 && r <= 6) && fr10[0].slots.eyeL?.tag !== 'closed' && fr10[fr10.length - 1].slots.eyeL?.tag !== 'closed', `${runs.join(',')}`);
  const noVar = buildMannequin(FS, { variants: false });
  const frN = bakeFrames(noVar, FS, null, 24, AUTO_DEFAULT, { seconds: 10, seed: 11 });
  const lids = frN.map((p) => p.bones.lidL?.ty ?? 0);
  check('まばたき（閉じ目なし）: まぶたが 1 近くまで下り（目の絵は縮めない）、タグは出ない', Math.max(...lids) > 0.7 && Math.max(...lids) <= 1 + 1e-9 && lids[0] === 0 && frN.every((p) => !p.slots.eyeL?.tag && (p.bones.eyeL?.sy ?? 1) === 1));
  check('まばたきを切ると出ない', bakeFrames(mFS, FS, null, 24, { breath: 1, blink: 0, sway: 1 }, { seconds: 10, seed: 11 }).every((p) => !p.slots.eyeL?.tag));
  const frHit = stepAuto(createAuto(2), mFS, FS, { bones: {}, slots: { eyeL: { tag: 'open' } } }, 0.01, AUTO_DEFAULT);
  check('まばたき: 動きの側でタグが指定済みなら上書きしない', frHit.slots.eyeL.tag === 'open');
  const other = bakeFrames(mFS, FS, null, 24, AUTO_DEFAULT, { seconds: 10, seed: 99 });
  check('種が違えばまばたきの時刻も違う', JSON.stringify(other.map((p) => p.slots.eyeL?.tag ?? null)) !== JSON.stringify(fr10.map((p) => p.slots.eyeL?.tag ?? null)));

  // 揺れ
  const swayFrames = bakeFrames(mFS, FS, shake, 24, AUTO_DEFAULT, { seed: 1 });
  const SWAY_BONES = HUMANOID_BONES.filter((b) => b.sway);
  const peak: Record<string, number> = {};
  for (const p of swayFrames) for (const b of SWAY_BONES) peak[b.id] = Math.max(peak[b.id] ?? 0, Math.abs(p.bones[b.id]?.rot ?? 0));
  check('揺れ: 揺れ物の骨が体の動きで揺れる（髪・スカート・しっぽ・マント）', SWAY_BONES.every((b) => peak[b.id] > 0.5), SWAY_BONES.map((b) => `${b.id}=${peak[b.id].toFixed(1)}`).join(' '));
  check('揺れ: 振れ幅は max で止まる', SWAY_BONES.every((b) => peak[b.id] <= b.sway!.max + 1e-9) && SWAY_BONES.some((b) => near(peak[b.id], b.sway!.max, 1e-6)));
  check('揺れ: 揺れ物でない骨に rot を足さない', swayFrames.every((p) => Object.entries(p.bones).every(([id, b]) => id === 'hip' || HUMANOID_BONES.find((x) => x.id === id)?.sway !== undefined || b.rot === 0)));
  const noSway = bakeFrames(mFS, FS, shake, 24, { breath: 1, blink: 1, sway: 0 }, { seed: 1 });
  check('揺れ 0 で揺れない', noSway.every((p) => SWAY_BONES.every((b) => !p.bones[b.id] || p.bones[b.id].rot === 0)));
  const still = bakeFrames(mFS, FS, null, 12, AUTO_DEFAULT, { seconds: 3 });
  check('止まっている体では揺れない', still.every((p) => SWAY_BONES.every((b) => Math.abs(p.bones[b.id]?.rot ?? 0) < 1e-9)));
  const idleSway = bakeFrames(mFS, FS, IDLE, 12, AUTO_DEFAULT);
  const idlePeak = Math.max(...idleSway.map((p) => Math.abs(p.bones.hairBack?.rot ?? 0)));
  check('待機の揺れはわずか（後ろ髪 0.01〜3 度）', idlePeak > 0.01 && idlePeak < 3, idlePeak.toFixed(3));
  const jumpSway = bakeFrames(mFS, FS, jump, 24, AUTO_DEFAULT);
  check('非ループ（ジャンプ）: 揺れが出て有限', jumpSway.length === frameCount(jump, 24) && jumpSway.every((p) => flat(p).every(Number.isFinite)) && jumpSway.some((p) => Math.abs(p.bones.hairBack?.rot ?? 0) > 0.1));
}

// ---- raster ----
{
  const mkImg = (w: number, h: number, f: (x: number, y: number) => [number, number, number, number]): RGBAImage => {
    const data = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) data.set(f(x, y), (y * w + x) * 4);
    return { data, width: w, height: h };
  };
  const att = (img: RGBAImage, x = 0, y = 0): Attachment => ({ id: 'x', name: 'x', image: img, x, y });
  const it = (a: Attachment, m: Mat, alpha = 1): DrawItem => ({ slot: 'body', attachment: a, m, alpha });
  const src = mkImg(6, 4, (x, y) => [x * 40, y * 60, 100, x === 0 && y === 0 ? 128 : 255]);
  const out = renderFrame([it(att(src, 3, 2), IDENTITY)], { x: 0, y: 0, w: 12, h: 8 });
  let same = true;
  for (let y = 0; y < 8; y++) for (let x = 0; x < 12; x++) {
    const inside = x >= 3 && x < 9 && y >= 2 && y < 6;
    const e = inside ? px(src, x - 3, y - 2) : [0, 0, 0, 0];
    const g = px(out, x, y);
    if (g.some((v, i) => Math.abs(v - e[i]) > 1)) same = false;
  }
  check('renderFrame: 単位行列で元の絵と一致（半透明の画素も）', same && out.width === 12 && out.height === 8);
  const o2 = renderFrame([it(att(src), IDENTITY)], { x: -2, y: -1, w: 12, h: 8 });
  check('renderFrame: region の左上がずれれば絵もずれる', px(o2, 2, 1)[0] === px(src, 0, 1)[0] && px(o2, 0, 0)[3] === 0);

  const r90 = renderFrame([it(att(src), mul(translate(4, 0), rotate(90)))], { x: 0, y: 0, w: 4, h: 6 });
  let rotOk = true;
  for (let y = 0; y < 4; y++) for (let x = 0; x < 6; x++) {
    const g = px(r90, 3 - y, x); const e = px(src, x, y);
    if (g.some((v, i) => Math.abs(v - e[i]) > 1)) rotOk = false;
  }
  check('renderFrame: 90 度回転（時計回り）で画素が正しい所へ', rotOk);

  const flat1 = mkImg(4, 4, () => [200, 50, 20, 255]);
  const s2 = renderFrame([it(att(flat1), IDENTITY)], { x: 0, y: 0, w: 4, h: 4 }, { scale: 2 });
  check('renderFrame: scale 2 で大きさ 2 倍・縁までそのまま塗る', s2.width === 8 && s2.height === 8 && s2.data.every((v, i) => (i % 4 === 0 ? v === 200 : i % 4 === 3 ? v === 255 : true)));
  const s3 = renderFrame([it(att(flat1), IDENTITY)], { x: 0, y: 0, w: 4, h: 4 }, { scale: 0.5 });
  check('renderFrame: scale 0.5・大きさは round(region × scale)', s3.width === 2 && s3.height === 2 && renderFrame([], { x: 0, y: 0, w: 5, h: 3 }, { scale: 0.5 }).width === 3
    && renderFrame([], { x: 0, y: 0, w: 5, h: 3 }, { scale: 0.5 }).height === 2);

  // flipX: 左半分だけの絵 → 右半分だけ（左右反転した画素と一致）
  const left = mkImg(4, 4, (x, y) => [x * 50 + 10, y * 50, 90, 255]);
  const reg = { x: 0, y: 0, w: 8, h: 4 };
  const nf = renderFrame([it(att(left, 0, 0), IDENTITY)], reg);
  const ff = renderFrame([it(att(left, 0, 0), IDENTITY)], reg, { flipX: true });
  let flipOk = ff.width === nf.width && ff.height === nf.height;
  for (let y = 0; y < 4; y++) for (let x = 0; x < 8; x++) {
    const a = px(ff, x, y); const b = px(nf, 7 - x, y);
    if (a.some((v, i) => v !== b[i])) flipOk = false;
  }
  check('renderFrame: flipX は出力を左右反転する（左半分の絵 → 右半分だけ）', flipOk && px(ff, 0, 0)[3] === 0 && px(ff, 7, 0)[3] === 255 && px(ff, 4, 0)[0] === px(left, 3, 0)[0]);
  const ffs = renderFrame([it(att(left, 0, 0), IDENTITY)], reg, { flipX: true, scale: 2 });
  check('renderFrame: flipX + scale でも x は (region.x + region.w - x) × scale', px(ffs, 15, 0)[3] === 255 && px(ffs, 0, 0)[3] === 0 && px(ffs, 8, 0)[0] === px(left, 3, 0)[0]);

  const bg = renderFrame([it(att(flat1, 0, 0), IDENTITY)], { x: 0, y: 0, w: 8, h: 4 }, { background: [10, 20, 30] });
  check('renderFrame: background は全面に塗る（絵の無い所も・不透明）', px(bg, 7, 3).join() === '10,20,30,255' && px(bg, 0, 0).join() === '200,50,20,255');
  const bgf = renderFrame([it(att(flat1, 0, 0), IDENTITY)], { x: 0, y: 0, w: 8, h: 4 }, { background: [10, 20, 30], flipX: true });
  check('renderFrame: background は反転と無関係', px(bgf, 0, 0).join() === '10,20,30,255' && px(bgf, 7, 0).join() === '200,50,20,255');
  const half = mkImg(2, 2, () => [255, 0, 0, 255]);
  const alp = renderFrame([it(att(half), IDENTITY, 0.5)], { x: 0, y: 0, w: 2, h: 2 });
  check('renderFrame: item.alpha を掛ける', Math.abs(px(alp, 0, 0)[3] - 128) <= 1 && px(alp, 0, 0)[0] === 255);
  const over = renderFrame([it(att(mkImg(2, 2, () => [0, 0, 255, 255])), IDENTITY), it(att(mkImg(2, 2, () => [255, 0, 0, 128])), IDENTITY)], { x: 0, y: 0, w: 2, h: 2 });
  check('renderFrame: 重ね（手前が後・乗算済みで合成）', Math.abs(px(over, 0, 0)[0] - 128) <= 1 && Math.abs(px(over, 0, 0)[2] - 127) <= 1 && px(over, 0, 0)[3] === 255);
  const edge = renderFrame([it(att(mkImg(8, 8, () => [255, 255, 255, 255])), rotate(30))], { x: -4, y: -2, w: 14, h: 14 });
  check('renderFrame: 斜めの縁は半透明の画素でなじむ・色は白のまま', edge.data.some((v, i) => i % 4 === 3 && v > 10 && v < 245) && edge.data.every((v, i) => i % 4 === 3 || v === 0 || v === 255));
  check('renderFrame: items が空なら透明', renderFrame([], { x: 0, y: 0, w: 3, h: 3 }).data.every((v) => v === 0) && alphaBounds(renderFrame([], { x: 0, y: 0, w: 3, h: 3 })) === null);

  const ib = itemsBounds([it(att(src, 3, 2), IDENTITY)]);
  check('itemsBounds: 単位行列 = 絵の位置と大きさ + 上下左右 1 画素（縁のなじみ）', ib?.x === 2 && ib.y === 1 && ib.w === 8 && ib.h === 6 && itemsBounds([]) === null);
  const ib2 = itemsBounds([it(att(src, 0, 0), mul(translate(10, 10), rotate(45)))]);
  check('itemsBounds: 四隅を動かした外接（整数・回すと広がる）', !!ib2 && Number.isInteger(ib2.x) && Number.isInteger(ib2.w) && ib2.w >= 9 && ib2.w <= 11 && ib2.h >= 9 && ib2.x < 10);
  const ab = alphaBounds(mkImg(10, 10, (x, y) => [0, 0, 0, x >= 2 && x <= 4 && y >= 5 && y <= 7 ? 1 : 0]));
  check('alphaBounds: α > 0 の外接', ab?.x === 2 && ab.y === 5 && ab.w === 3 && ab.h === 3);
  // 動かした絵の外接が、描いた絵の外接を覆う
  const sp = solve(mFS, FS, sampleAnimation(jump, 0.4));
  const bnd = itemsBounds(sp.items)!;
  const rd = renderFrame(sp.items, bnd);
  const tight = alphaBounds(rd)!;
  check('itemsBounds が描いた絵をすべて含む（ジャンプの頂点・腕を上げた姿）', !!tight && tight.w >= bnd.w * 0.8 && tight.x >= 0 && tight.y >= 0 && tight.x + tight.w <= rd.width);
}

// ---- 人形 ----
{
  for (const [t, c] of pairs) {
    const want = mannequinSlots(t);
    check(`人形（${t.id}）: 人形に要る全スロットに絵が入り、空でない`, want.every((id) => {
      const s = c.slots[id]; return !!s && s.variants.length >= 1 && s.variants.every((v) => alphaBounds(v.image) !== null);
    }) && want.length >= 23, `${want.length} スロット`);
    check(`人形（${t.id}）: 関節 = テンプレートのまま・poseMatch 1・template と向き`, c.templateId === t.id && c.view === t.view && c.poseMatch === 1
      && HUMANOID_BONES.every((b) => c.joints[b.id].x === t.joints[b.id].x && c.joints[b.id].y === t.joints[b.id].y) && c.width === t.width && c.height === t.height);
    check(`人形（${t.id}）: バリエーション（目・口・前髪・胴体）とスキン 2 つ`, c.slots.eyeR.variants.length === 2 && c.slots.eyeR.variants[1].name.includes('閉じ')
      && c.slots.mouth.variants[1].name === '開き' && c.slots.hairFront.variants.length === 2 && c.slots.body.variants.length === 2
      && c.skins.length === 2 && c.skins[0].name === '基本' && c.skins[1].name === '色違い');
    const ids = Object.values(c.slots).flatMap((s) => s.variants.map((v) => v.id));
    check(`人形（${t.id}）: 絵の id は重ならず nextId が先`, new Set(ids).size === ids.length && c.nextId === ids.length + 1);
    check(`人形（${t.id}）: スキンの pick は実在する絵`, c.skins.every((k) => Object.entries(k.pick).every(([slot, id]) => c.slots[slot].variants.some((v) => v.id === id))));
    const one = buildMannequin(t, { variants: false });
    check(`人形（${t.id}）: variants false は 1 枚ずつ・スキンなし`, Object.values(one.slots).every((s) => s.variants.length === 1) && one.skins.length === 0);
    const g = guideImage(t);
    const gb = alphaBounds(g);
    check(`人形（${t.id}）: guideImage はキャンバスの大きさ・薄い絵・足もとまで`, g.width === t.width && g.height === t.height && !!gb && gb.y + gb.h >= t.joints.root.y - 4 && gb.y <= t.joints.hairFront.y);
    const rect = (id: string) => { const s = c.slots[id].variants[0]; return { x0: s.x, y0: s.y, x1: s.x + s.image.width, y1: s.y + s.image.height }; };
    const ra = rect('armUpperL'); const rb = rect('armLowerL');
    check(`人形（${t.id}）: 関節で隣のパーツが重なる（上腕と前腕・太ももとすね）`, !(ra.x1 < rb.x0 || rb.x1 < ra.x0 || ra.y1 < rb.y0 || rb.y1 < ra.y0)
      && (() => { const a = rect('legUpperR'); const b = rect('legLowerR'); return a.y1 > b.y0; })());
  }
  const sideSlots = mannequinSlots(SS);
  check('横向きの人形: 目は 1 つ（手前の R だけ）・奥の目と眉と横髪は無い', !sideSlots.includes('eyeL') && !sideSlots.includes('browL') && !sideSlots.includes('hairSideL') && sideSlots.includes('eyeR') && sideSlots.includes('browR')
    && !mSS.slots.eyeL && !!mSS.slots.eyeR);
  check('正面の人形: 目・眉・横髪は左右', ['eyeL', 'eyeR', 'browL', 'browR', 'hairSideL', 'hairSideR'].every((s) => !!mFS.slots[s]));
  const head = mFS.slots.head.variants[0];
  check('人形: 色は単色 + 濃い線（頭の中心は肌色・縁は濃い）', (() => {
    const cx = Math.round(FS.joints.head.x - head.x); const cy = Math.round(head.image.height / 2);
    const mid = px(head.image, cx, cy);
    const rimY = head.image.height / 2 | 0;
    let rim = [255, 255, 255, 0];
    for (let x = 0; x < head.image.width; x++) { const p = px(head.image, x, rimY); if (p[3] === 255) { rim = p; break; } }
    return mid[0] === 255 && mid[1] === 224 && rim[0] < 200 && rim[1] < 150;
  })());
}

// ---- 全プリセット相当（待機 + 試験用）を描く ----
{
  const sets: [RigTemplate, RigCharacter, RigAnimation[]][] = [
    [FS, mFS, [IDLE, swing, jump]], [FD, mFD, [IDLE, swing, jump]], [SS, mSS, [SIDE_IDLE, swing, jump]],
  ];
  for (const [t, c, anims] of sets) {
    let ok = true; let total = 0; let worst = '';
    for (const a of anims) {
      const frames = bakeFrames(c, t, a, 12, AUTO_DEFAULT);
      for (let i = 0; i < frames.length; i++) {
        const items = solve(c, t, frames[i]).items;
        const b = itemsBounds(items);
        if (!b) { ok = false; worst = `${a.id}#${i} items なし`; continue; }
        const img = renderFrame(items, b);
        const ab = alphaBounds(img);
        total++;
        if (!ab || ab.w * ab.h < 400) { ok = false; worst = `${a.id}#${i} 空`; }
      }
    }
    check(`描く（${t.id}）: 待機・腕振り・ジャンプを 12 コマ／秒で、どのコマも空でない`, ok && total >= 12 + 12 + 10, `${total} コマ ${worst}`);
  }
  // 手足が体から離れない: ジャンプで腕を 150 度回しても、手の関節が肩から腕の長さの範囲に収まる
  const sj = solve(mFS, FS, sampleAnimation(jump, 0.4));
  const wr = applyMat(sj.bones.armLowerL, mFS.joints.handL);
  const sh = applyMat(sj.bones.armUpperL, mFS.joints.armUpperL);
  const armLen = Math.hypot(FS.joints.handL.x - FS.joints.armUpperL.x, FS.joints.handL.y - FS.joints.armUpperL.y);
  check('回しても付け根が離れない（肩の位置が胴と一緒に動く・手首までの距離 = 腕の長さ）', Math.abs(Math.hypot(wr.x - sh.x, wr.y - sh.y) - armLen) < 1e-6
    && near(sh.x, applyMat(sj.bones.chest, FS.joints.armUpperL).x, 1e-6) && near(sh.y, applyMat(sj.bones.chest, FS.joints.armUpperL).y, 1e-6));
}

// ---- 縮小・外接・コマの数え方・壊れた素体（独立レビューの直し）----
{
  const mkImg = (w: number, h: number, f: (x: number, y: number) => [number, number, number, number]): RGBAImage => {
    const data = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) data.set(f(x, y), (y * w + x) * 4);
    return { data, width: w, height: h };
  };
  const item = (img: RGBAImage, m: Mat = IDENTITY, alpha = 1): DrawItem => ({ slot: 'body', attachment: { id: 'x', name: 'x', image: img, x: 0, y: 0 }, m, alpha });
  const alphaSum = (img: RGBAImage): number => { let t = 0; for (let i = 3; i < img.data.length; i += 4) t += img.data[i] / 255; return t; };
  const vline = mkImg(64, 64, (x) => (x === 31 ? [255, 255, 255, 255] : [0, 0, 0, 0]));
  const hline = mkImg(64, 64, (_x, y) => (y === 20 ? [255, 255, 255, 255] : [0, 0, 0, 0]));
  for (const sc of [0.25, 0.5]) {
    const expect = 64 * sc * sc;
    for (const [label, img] of [['縦線', vline], ['横線', hline]] as const) {
      const out = renderFrame([item(img)], { x: 0, y: 0, w: 64, h: 64 }, { scale: sc });
      const got = alphaSum(out);
      check(`縮小 ${sc} 倍: 64px の絵の 1px の${label}が消えない（α の合計が面積から期待する値の ±15%）`, Math.abs(got - expect) <= expect * 0.15, `${got.toFixed(2)} / 期待 ${expect}`);
    }
  }
  const semi = mkImg(64, 64, (x) => (x === 31 ? [200, 100, 50, 128] : [0, 0, 0, 0]));
  const so = renderFrame([item(semi)], { x: 0, y: 0, w: 64, h: 64 }, { scale: 0.5 });
  let colorOk = true; let any = false;
  for (let i = 0; i < so.data.length; i += 4) if (so.data[i + 3] > 0) { any = true; if (Math.abs(so.data[i] - 200) > 2 || Math.abs(so.data[i + 1] - 100) > 2 || Math.abs(so.data[i + 2] - 50) > 2) colorOk = false; }
  check('縮小: 半透明の線の色が狂わない', any && colorOk);
  const solid = mkImg(64, 64, () => [10, 200, 30, 255]);
  const sd = renderFrame([item(solid)], { x: 0, y: 0, w: 64, h: 64 }, { scale: 0.25 });
  check('縮小: 一様な塗りは端まで一様', sd.width === 16 && sd.data.every((v, i) => (i % 4 === 1 ? v === 200 : i % 4 === 3 ? v === 255 : true)));
  const sf = renderFrame([item(vline)], { x: 0, y: 0, w: 64, h: 64 }, { scale: 0.5, flipX: true });
  check('縮小 + flipX でも線が消えない・反転した位置に出る', Math.abs(alphaSum(sf) - 16) <= 2.4 && px(sf, 32 - 1 - 15, 5)[3] > 0 || px(sf, 16, 5)[3] > 0);

  // itemsBounds: 乱数の回転・拡縮で、領域の外に α > 0 が出ない
  let seed = 12345;
  const rnd = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; };
  let outside = 0; let trials = 0;
  for (let k = 0; k < 200; k++) {
    const w = 3 + Math.floor(rnd() * 18); const h = 3 + Math.floor(rnd() * 18);
    const img = mkImg(w, h, () => [255, 255, 255, 255]);
    const m = mul(translate(rnd() * 40 - 20, rnd() * 40 - 20), mul(rotate(rnd() * 360), scale(0.3 + rnd() * 2.5, 0.3 + rnd() * 2.5)));
    const it = item(img, m);
    const b = itemsBounds([it]);
    if (!b) { outside++; continue; }
    const big = { x: b.x - 4, y: b.y - 4, w: b.w + 8, h: b.h + 8 };
    const r = renderFrame([it], big);
    trials++;
    for (let y = 0; y < big.h; y++) for (let x = 0; x < big.w; x++) {
      const inside = x >= 4 && x < 4 + b.w && y >= 4 && y < 4 + b.h;
      if (!inside && r.data[(y * big.w + x) * 4 + 3] > 0) outside++;
    }
  }
  check('itemsBounds: 乱数の回転・拡縮 200 件で、領域の外に α > 0 の画素が出ない', trials === 200 && outside === 0, `外 ${outside} 画素`);

  // コマの数え方
  const bad: string[] = [];
  // 終わりの姿勢のまま止まる動き
  const STAYS = new Set(['down', 'side-down', 'knockback', 'side-knockback', 'quad-down']);
  for (const p of PRESET_ANIMATIONS) for (const fps of [8, 12, 15, 24, 30]) {
    const n = frameCount(p, fps);
    if (p.loop) {
      if (n !== Math.max(1, Math.round(p.duration * fps))) bad.push(`${p.id}@${fps} n`);
      if (!near(frameTime(p, fps, n - 1) + p.duration / n, p.duration, 1e-9)) bad.push(`${p.id}@${fps} 継ぎ目`);
      if (!near(frameTime(p, fps, 1) - frameTime(p, fps, 0), p.duration / n, 1e-9) && n > 1) bad.push(`${p.id}@${fps} 等間隔`);
    } else {
      if (!near(frameTime(p, fps, n - 1), p.duration, 1e-9)) bad.push(`${p.id}@${fps} 最後`);
      if (n > 1 && !near(frameTime(p, fps, n - 2), (n - 2) / fps, 1e-9)) bad.push(`${p.id}@${fps} 途中`);
      if (!STAYS.has(p.id)) {
        const last = sampleAnimation(p, frameTime(p, fps, n - 1));
        for (const [b, bp] of Object.entries(last.bones)) for (const pr of ['rot', 'tx', 'ty', 'sx', 'sy'] as const) if (!near(bp[pr], pr === 'sx' || pr === 'sy' ? 1 : 0, 1e-6)) bad.push(`${p.id}@${fps} 基準でない ${b}.${pr}`);
      }
    }
    if (fps !== 12 && p.id.length > 0 && !['idle', 'walk', 'jump', 'down'].includes(p.id)) continue; // 焼くのは重いので、残りの動きは 12 だけ
    const baked = bakeFrames(mFS, FS, p, fps, { breath: 0, blink: 0, sway: 0 });
    if (baked.length !== n) bad.push(`${p.id}@${fps} bake ${baked.length} ≠ ${n}`);
  }
  check('全部の動き × fps 8・12・15・24・30: 繰り返しは等間隔で 1 周ぴったり・1 回きりは最後のコマ = 長さ・基準へ戻る物は最後が基準・bake のコマ数が一致', bad.length === 0, bad.slice(0, 5).join(' / '));
  const hit = PRESET_ANIMATIONS.find((p) => p.id === 'hit')!;
  const hb = bakeFrames(mFS, FS, hit, 8, { breath: 0, blink: 0, sway: 0 });
  check('被ダメージ 8 コマ／秒: 最後のコマが終わりの姿勢（基準）', hb.length === frameCount(hit, 8) && Object.values(hb[hb.length - 1].bones).every((b) => near(b.rot, 0, 1e-6) && near(b.ty, 0, 1e-6)));
  const walkLike = { ...swing, id: 'w9', duration: 0.9 };
  const wb = bakeFrames(mFS, FS, walkLike, 12, { breath: 0, blink: 0, sway: 0 });
  const step = (i: number) => dPose(wb[i], wb[(i + 1) % wb.length]);
  const steps = wb.map((_, i) => step(i));
  check('長さ 0.9 秒 × 12 = 10.8: 11 コマが等間隔・継ぎ目の刻みが他と同じ程度', wb.length === 11 && Math.max(...steps) / Math.min(...steps.filter((v) => v > 1e-9)) < 6);

  // 壊れた素体
  const t0 = Date.now();
  let thrown = 0; let made = 0;
  for (const base of BUILTIN_TEMPLATES) {
    const N = base === FS || base === FD || base === SS ? 200 : 40;
    let sd2 = 777;
    const r2 = () => { sd2 = (Math.imul(sd2, 1664525) + 1013904223) >>> 0; return sd2 / 4294967296; };
    for (let k = 0; k < N; k++) {
      const j: Record<string, Vec2> = {};
      for (const [id, v] of Object.entries(base.joints)) j[id] = { x: v.x + (r2() * 0.4 - 0.2) * base.width, y: v.y + (r2() * 0.4 - 0.2) * base.height };
      const tt: RigTemplate = { ...base, id: 'user-x', builtin: false, joints: j };
      try { buildMannequin(tt); if (k % 4 === 0) guideImage(tt); made++; } catch { thrown++; }
    }
  }
  check('関節を ±20% ずらした素体（最初の 3 種は 200 件・ほかは 40 件ずつ）で buildMannequin・guideImage が例外を出さない', thrown === 0 && made === 600 + 40 * (BUILTIN_TEMPLATES.length - 3), `${made} 件・例外 ${thrown}・${Date.now() - t0}ms`);
}

// ---- 確認用の PNG ----
function lineTo(img: RGBAImage, a: Vec2, b: Vec2, col: [number, number, number], r = 1) {
  const n = Math.ceil(Math.hypot(b.x - a.x, b.y - a.y)) + 1;
  for (let i = 0; i <= n; i++) {
    const x = Math.round(a.x + ((b.x - a.x) * i) / n); const y = Math.round(a.y + ((b.y - a.y) * i) / n);
    for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) {
      const X = x + dx; const Y = y + dy;
      if (X < 0 || Y < 0 || X >= img.width || Y >= img.height) continue;
      img.data.set([col[0], col[1], col[2], 255], (Y * img.width + X) * 4);
    }
  }
}
function overlayBones(img: RGBAImage, c: RigCharacter, t: RigTemplate, pose: FramePose | null, ox: number, oy: number) {
  const s = solve(c, t, pose);
  const pos: Record<string, Vec2> = {};
  for (const b of boneOrder()) {
    const p = applyMat(s.bones[b.id], c.joints[b.id]);
    pos[b.id] = { x: p.x - ox, y: p.y - oy };
  }
  for (const b of boneOrder()) if (b.parent) lineTo(img, pos[b.parent], pos[b.id], [255, 0, 90], 1);
  for (const b of boneOrder()) lineTo(img, { x: pos[b.id].x - 3, y: pos[b.id].y }, { x: pos[b.id].x + 3, y: pos[b.id].y }, [0, 120, 255], 2);
}
{
  const gray = (img: RGBAImage): RGBAImage => {
    const o = new Uint8ClampedArray(img.data);
    for (let i = 0; i < o.length; i += 4) if (o[i + 3] === 0) o.set([236, 236, 236, 255], i);
    return { data: o, width: img.width, height: img.height };
  };
  const fullRegion = (t: RigTemplate) => ({ x: 0, y: 0, w: t.width, h: t.height });
  const sheet = (imgs: RGBAImage[], cols: number): RGBAImage => {
    const w = imgs[0].width; const h = imgs[0].height; const rows = Math.ceil(imgs.length / cols);
    const out = new Uint8ClampedArray(w * cols * h * rows * 4).fill(255);
    imgs.forEach((im, k) => {
      const X = (k % cols) * w; const Y = Math.floor(k / cols) * h;
      for (let y = 0; y < h; y++) out.set(im.data.subarray(y * w * 4, (y + 1) * w * 4), ((Y + y) * w * cols + X) * 4);
    });
    return { data: out, width: w * cols, height: h * rows };
  };
  // 3 つの人形（基準の姿勢）
  const rest = pairs.map(([t, c]) => gray(renderFrame(solve(c, t, null).items, fullRegion(t))));
  const heightMax = Math.max(...rest.map((r) => r.height));
  const pad = (im: RGBAImage): RGBAImage => { const o = new Uint8ClampedArray(im.width * heightMax * 4).fill(255); o.set(im.data); return { data: o, width: im.width, height: heightMax }; };
  const restRow = ((): RGBAImage => { const p = rest.map(pad); const w = p.reduce((s, i) => s + i.width, 0); const o = new Uint8ClampedArray(w * heightMax * 4); let x0 = 0; for (const im of p) { for (let y = 0; y < heightMax; y++) o.set(im.data.subarray(y * im.width * 4, (y + 1) * im.width * 4), (y * w + x0) * 4); x0 += im.width; } return { data: o, width: w, height: heightMax }; })();
  await writePng('mannequins-rest.png', restRow);
  for (const [t, c] of pairs) await writePng(`mannequin-${t.id}.png`, gray(renderFrame(solve(c, t, null).items, fullRegion(t))));
  await writePng('guide-front-standard.png', gray(guideImage(FS)));
  // 骨の線を重ねた絵
  for (const [t, c] of pairs) {
    const img = gray(renderFrame(solve(c, t, null).items, fullRegion(t)));
    overlayBones(img, c, t, null, 0, 0);
    await writePng(`bones-${t.id}.png`, img);
  }
  // 試験用のアニメーションを掛けた 8 コマ
  for (const [t, c, anim, tag] of [[FS, mFS, swing, 'swing'], [FS, mFS, jump, 'jump'], [FD, mFD, swing, 'swing'], [SS, mSS, swing, 'swing'], [SS, mSS, jump, 'jump']] as const) {
    const frames = bakeFrames(c, t, anim, 8, AUTO_DEFAULT, { seed: 1 }).slice(0, 8);
    const imgs: RGBAImage[] = [];
    const bnds = frames.map((p) => itemsBounds(solve(c, t, p).items)!);
    const x0 = Math.min(...bnds.map((b) => b.x)) - 10; const y0 = Math.min(...bnds.map((b) => b.y)) - 10;
    const x1 = Math.max(...bnds.map((b) => b.x + b.w)) + 10; const y1 = Math.max(...bnds.map((b) => b.y + b.h)) + 10;
    const reg = { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
    for (const p of frames) imgs.push(gray(renderFrame(solve(c, t, p).items, reg, { scale: 0.5 })));
    await writePng(`frames-${t.id}-${tag}.png`, sheet(imgs, 4));
  }
  // 腕を回した骨の線の絵（付け根が離れないか）
  const posed = sampleAnimation(jump, 0.4);
  const imgP = gray(renderFrame(solve(mFS, FS, posed).items, { x: -150, y: -300, w: 900, h: 1000 }));
  overlayBones(imgP, mFS, FS, posed, -150, -300);
  await writePng('bones-front-standard-jump.png', imgP);
  const posedS = sampleAnimation(swing, 0.5);
  const imgS = gray(renderFrame(solve(mSS, SS, posedS).items, fullRegion(SS)));
  overlayBones(imgS, mSS, SS, posedS, 0, 0);
  await writePng('bones-side-standard-swing.png', imgS);
  check('確認用の PNG を tests/out/rig/ に出した', fs.readdirSync(OUT).filter((f) => f.endsWith('.png')).length >= 12, OUT);
}

// ---- 描く順の切り替え（SlotTrack.z）----
{
  const sq = (rgb: [number, number, number], x: number, y: number, n: number): Attachment => {
    const data = new Uint8ClampedArray(n * n * 4);
    for (let i = 0; i < n * n; i++) data.set([rgb[0], rgb[1], rgb[2], 255], i * 4);
    return { id: 'z' + rgb.join(''), name: '基本', image: { data, width: n, height: n }, x, y };
  };
  const hand = sq([255, 0, 0], 100, 100, 20); const head = sq([0, 0, 255], 105, 105, 20);
  const base = buildMannequin(FS, { variants: false });
  const c: RigCharacter = { ...base, slots: { head: { variants: [head], active: 0 }, handL: { variants: [hand], active: 0 } } };
  const reg = { x: 90, y: 90, w: 50, h: 50 };
  const draw = (pose: FramePose | null): RGBAImage => renderFrame(solve(c, FS, pose).items, reg);
  const at = (img: RGBAImage) => px(img, 20, 20).slice(0, 3).join();
  const none = draw(null);
  check('描く順: 既定は手（170）が頭（250）の後ろ（頭が見える）', at(none) === '0,0,255' && solve(c, FS, null).items.map((i) => i.slot).join() === 'handL,head');
  const fwd = draw({ bones: {}, slots: { handL: { z: 100 } } });
  check('描く順: 手に足し分 +100 で頭の前（手が見える・順番が入れ替わる）', at(fwd) === '255,0,0' && solve(c, FS, { bones: {}, slots: { handL: { z: 100 } } }).items.map((i) => i.slot).join() === 'head,handL');
  const back = draw({ bones: {}, slots: { head: { z: -200 } } });
  check('描く順: 頭に -200 で手の後ろのまま・手に足し分 0 は今と画素一致', at(back) === '255,0,0' && draw({ bones: {}, slots: { handL: { z: 0 } } }).data.every((v, i) => v === none.data[i]));
  const eq: FramePose = { bones: {}, slots: { handL: { z: 80 } } }; // 170 + 80 = 250 = 頭と同じ → 既定の並び（手が先）
  check('描く順: 同じ z のときは今の並び（安定）', solve(c, FS, eq).items.map((i) => i.slot).join() === 'handL,head');
  // 並べ直しは絵の無いコマと同じ数・順に影響されない
  check('描く順: 足し分は items の数を変えない・alpha 0 は入れない', solve(c, FS, { bones: {}, slots: { handL: { z: 100, alpha: 0 } } }).items.length === 1);
  // キーの間は前の値
  const za: RigAnimation = { version: 1, id: 'za', name: 'za', family: 'humanoid', views: ['front'], duration: 1, loop: false, builtin: false, tracks: [],
    slotTracks: [{ slot: 'handL', z: [{ t: 0.2, z: 100 }, { t: 0.6, z: -50 }] }] };
  const zv = (t: number) => sampleAnimation(za, t).slots.handL?.z;
  check('描く順のキー: 補間しない・前のキーの値が次のキーまで続く（最初のキーの前は無し）', zv(0.1) === undefined && zv(0.2) === 100 && zv(0.59) === 100 && zv(0.6) === -50 && zv(1) === -50);
  const mixed: RigAnimation = { ...za, slotTracks: [{ slot: 'eyeL', tags: [{ t: 0, tag: 'closed' }] }, { slot: 'eyeL', z: [{ t: 0, z: 5 }] }] };
  check('描く順のキー: 同じスロットの tags と合わせて読める', sampleAnimation(mixed, 0.3).slots.eyeL.tag === 'closed' && sampleAnimation(mixed, 0.3).slots.eyeL.z === 5);
  check('validate: z のキーが正しければ空', validateAnimation(za).length === 0);
  const bad1 = validateAnimation({ ...za, slotTracks: [{ slot: 'handL', z: [{ t: 0, z: Number.NaN }] }] });
  const bad2 = validateAnimation({ ...za, slotTracks: [{ slot: 'handL', z: [{ t: 5, z: 1 }] }] });
  const bad3 = validateAnimation({ ...za, slotTracks: [{ slot: 'handL', z: [{ t: 0.5, z: 1 }, { t: 0.2, z: 2 }] }] });
  check('validate: z の誤り 3 通り（数でない・時刻が長さの外・昇順でない）', bad1.length === 1 && bad2.length === 1 && bad3.length === 1, [bad1[0], bad2[0], bad3[0]].join(' / '));
  const frames = bakeFrames(c, FS, { ...za, duration: 1, loop: false }, 12, { breath: 0, blink: 0, sway: 0 });
  check('描く順: bakeFrames の経路でも切り替わる（0.2 秒から手が前）', frames.length >= 12 && at(renderFrame(solve(c, FS, frames[1]).items, reg)) === '0,0,255' && at(renderFrame(solve(c, FS, frames[3]).items, reg)) === '255,0,0');
}

// ---- 繰り返す動きの時刻: キーちょうどの時刻で、そのキーの値になる（端数で 1 コマ遅れない）----
{
  const late: number[] = [];
  const at = (k: number): RigAnimation => ({ version: 1, id: 'st', name: 'st', family: 'humanoid', views: ['front'], duration: 1, loop: true, builtin: false,
    tracks: [{ bone: 'head', prop: 'rot', keys: [{ t: 0, v: 0, ease: 'step' }, { t: k / 24, v: 90, ease: 'step' }, { t: 1, v: 0 }] }],
    slotTracks: [{ slot: 'eyeL', tags: [{ t: k / 24, tag: 'closed' }], z: [{ t: k / 24, z: 7 }] }] });
  for (let k = 1; k <= 23; k++) {
    const p = sampleAnimation(at(k), k / 24);
    if (p.bones.head.rot !== 90 || p.slots.eyeL.tag !== 'closed' || p.slots.eyeL.z !== 7) late.push(k);
  }
  check('繰り返す動き: step・タグ・描く順のキーは、その時刻ちょうどから効く（1/24 秒ごと）', late.length === 0, `遅れる物 ${late.join()}`);
  const fr = bakeFrames(mFS, FS, at(22), 12, { breath: 0, blink: 0, sway: 0 });
  check('繰り返す動き: 最後のコマ（22/24 秒）のキーが書き出しに出る', fr.length === 12 && fr[10].bones.head.rot === 0 && fr[11].bones.head.rot === 90, fr.map((f) => f.bones.head.rot).join());
  const a = at(12);
  check('繰り返す動き: 長さちょうど・負の時刻も折り返す', sampleAnimation(a, 1).bones.head.rot === 0 && sampleAnimation(a, -0.25).bones.head.rot === 90 && sampleAnimation(a, -1e-17).bones.head.rot === 0);
}

// ---- 接地: 基準の姿勢の低い点は覚える。差し替えの後に古い値を返さない ----
for (const id of ['front-standard', 'quad-sd']) {
  const t = BUILTIN_TEMPLATES.find((x) => x.id === id)!;
  const c = buildMannequin(t);
  const down: FramePose = { bones: { neck: { rot: 100, tx: 0, ty: 0, sx: 1, sy: 1 }, legLowerL: { rot: 40, tx: 0, ty: 0, sx: 1, sy: 1 }, legLowerR: { rot: 40, tx: 0, ty: 0, sx: 1, sy: 1 } }, slots: {} };
  const g = (x: RigCharacter, tt: RigTemplate = t): string => JSON.stringify(applyGround(x, tt, down));
  /** 同じ中身の新しい物（覚えが無いので、必ず測り直す）。 */
  const fresh = (x: RigCharacter): string => g({ ...x });
  const before = g(c);
  check(`接地の覚え（${id}）: 2 回目も同じ値`, g(c) === before && fresh(c) === before);

  const sole = c.slots.footL.variants[c.slots.footL.active];
  const tall: RGBAImage = { width: 8, height: sole.image.height + 80, data: new Uint8ClampedArray(8 * (sole.image.height + 80) * 4).fill(255) };
  const added = addVariant(c, 'footL', '長い靴', tall, sole.x, sole.y);
  const boot = setActive(added, 'footL', added.slots.footL.variants.length - 1);
  check(`接地の覚え（${id}）: 絵を差し替えた後は測り直す`, g(boot) !== before && g(boot) === fresh(boot) && g(c) === before);

  const moved: RigCharacter = { ...c, joints: { ...c.joints, neck: { x: c.joints.neck.x, y: c.joints.neck.y - 30 }, legLowerL: { x: c.joints.legLowerL.x, y: c.joints.legLowerL.y - 20 }, legLowerR: { x: c.joints.legLowerR.x, y: c.joints.legLowerR.y - 20 } } };
  check(`接地の覚え（${id}）: 関節を動かした後も古い値を返さない`, g(moved) !== before && g(moved) === fresh(moved));

  const plain = addSkin(c, '素');
  const booted = addSkin({ ...boot, skins: plain.skins }, '長い靴');
  g(booted);
  const back = applySkin(booted, booted.skins.at(-2)!.id); // 後ろの 2 つが「素」と「長い靴」（人形は初めからスキンを持つ）
  check(`接地の覚え（${id}）: スキンを替えた後も古い値を返さない`, g(back) === before && g(back) === fresh(back) && g(booted) !== before);

  // 同じ物の中身を書き換えた時（今のコードには無いが、覚えの前提が崩れても古い値を返さない）
  const same: RigCharacter = { ...c };
  g(same);
  (same as { slots: RigCharacter['slots'] }).slots = boot.slots;
  const swapped = g(same) === g(boot);
  const extra = addCustomSlot(c, 'おもり', 'footL');
  const weighted = addVariant(extra.character, extra.slotId, '基本', tall, sole.x, sole.y);
  const late: RigCharacter = { ...c, slots: weighted.slots };
  const unseen = g(late);
  (late as { customSlots: RigCharacter['customSlots'] }).customSlots = weighted.customSlots;
  check(`接地の覚え（${id}）: 同じ物の slots・customSlots を入れ替えても測り直す`, swapped && g(late) === g(weighted) && g(late) !== unseen);

  // 覚えている事: 2 回目は基準の姿勢を解かないので、絵の位置を読む回数が減る
  let reads = 0;
  const foot = { ...sole, get x() { reads++; return sole.x; } };
  const spy: RigCharacter = { ...c, slots: { ...c.slots, footL: { variants: [foot], active: 0 } } };
  g(spy); const first = reads; reads = 0;
  g(spy); const second = reads;
  check(`接地の覚え（${id}）: 2 回目は基準の姿勢を測り直さない`, second > 0 && second < first, `${first} → ${second}`);
}

void HUMANOID_SLOTS; void scale;
console.log(`\n${passes} 件成功・${failures} 件失敗`);
process.exit(failures ? 1 : 0);
