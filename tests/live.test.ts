// Run with: node --experimental-strip-types --no-warnings tests/live.test.ts
// 演じる（契約 docs/assetmaker/pro-contract.md §4）: 顔の値 → 演技の値（左右と符号・較正・効き）、なめらかさ、見失い、姿勢、手の操作。録りは tests/live-record.test.ts、カメラとマイクは tests/live-media.test.ts。
// 見本（tests/fixtures/live/）は、顔を読む本物の係に写真（そのまま・左右を返した・15 度回した・目や口を描き替えた）を見せて得た数。絵は入っていない。
import { readFileSync } from 'node:fs';
import { calibFromUnknown, calibrate, faceToLive, headAngles } from '../src/rig/live/map.ts';
import { createLiveFilter, createLiveTracker } from '../src/rig/live/filter.ts';
import { livePose, liveRise } from '../src/rig/live/pose.ts';
import { manualParams } from '../src/rig/live/manual.ts';
import { LIVE_OPTIONS, LIVE_PARTS, LIVE_REST } from '../src/rig/live/types.ts';
import type { FaceCalib, FaceRaw, LiveOptions, LiveParams, LivePart } from '../src/rig/live/types.ts';
import { BROW_TILT, LID_SHUT } from '../src/rig/face/params.ts';
import { headShape } from '../src/rig/face/warp.ts';
import { JAW_OPEN_DEG, JAW_OPEN_TY, mouthReadiness } from '../src/rig/lipsync.ts';
import { buildMannequin } from '../src/rig/mannequin.ts';
import { solve } from '../src/rig/skeleton.ts';
import { BUILTIN_TEMPLATES } from '../src/rig/templates.ts';
import type { DrawItem, FramePose, RigCharacter, RigTemplate } from '../src/rig/types.ts';

let passes = 0;
let failures = 0;
function check(name: string, ok: boolean, detail = ''): void {
  if (ok) passes++; else failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok || !detail ? '' : `\n      ${detail}`}`);
}
const near = (a: number, b: number, tol: number): boolean => Math.abs(a - b) <= tol;
const load = <T>(name: string): Record<string, Record<string, T>> => (JSON.parse(readFileSync(new URL(`./fixtures/live/${name}`, import.meta.url), 'utf8')) as { faces: Record<string, Record<string, T>> }).faces;

const photos = load<FaceRaw>('photos.json'); const eyes = load<FaceRaw>('eyes.json'); const mouths = load<Record<string, number>>('mouth.json');
const MIRROR: LiveOptions = LIVE_OPTIONS; const FACING: LiveOptions = { ...LIVE_OPTIONS, mirror: false };
const many = (raw: FaceRaw, n = 15): FaceRaw[] => Array.from({ length: n }, () => raw);
function calib(raw: FaceRaw): FaceCalib { const c = calibrate(many(raw)); if (typeof c === 'string') throw new Error(c); return c; }
/** 演技の値の、数の全部（口は開き具合）。 */
const nums = (p: LiveParams): number[] => Object.values(p).map((v) => (typeof v === 'number' ? v : (v as LiveParams['mouth']).level));

/** 写っている人から見た角度（右を向く・上を向く・右へかしげるが正）→ 顔の行列（首を振る → うなずく → かしげる）。 */
function matrixOf(yaw: number, pitch: number, roll: number): number[] {
  const r = (d: number): [number, number] => [Math.cos((d * Math.PI) / 180), Math.sin((d * Math.PI) / 180)];
  const [cy, sy] = r(-yaw); const [cx, sx] = r(-pitch); const [cz, sz] = r(roll);
  return [cy * cz + sy * sx * sz, -cy * sz + sy * sx * cz, sy * cx, 0, cx * sz, cx * cz, -sx, 0, -sy * cz + cy * sx * sz, sy * sz + cy * sx * cz, cy * cx, -40, 0, 0, 0, 1];
}
/** 手で作った顔（正面・力を抜いた・絵の真ん中）。 */
const made = (o: { yaw?: number; pitch?: number; roll?: number; shapes?: Record<string, number>; box?: FaceRaw['box'] } = {}): FaceRaw =>
  ({ shapes: { ...o.shapes }, matrix: matrixOf(o.yaw ?? 0, o.pitch ?? 0, o.roll ?? 0), box: o.box ?? [0.35, 0.3, 0.3, 0.4] });
const zero = calib(made());

// ---- 顔の向き ----------------------------------------------------------------------------------
{
  let worst = 0;
  for (const y of [-40, -12, 0, 25]) for (const p of [-30, 0, 18]) for (const r of [-25, 0, 10, 60]) {
    const a = headAngles(matrixOf(y, p, r)); worst = Math.max(worst, Math.abs(a.yaw - y), Math.abs(a.pitch - p), Math.abs(a.roll - r));
  }
  check('headAngles: 行列にした角度が、そのまま読める', worst < 1e-9, `ずれ ${worst}`);
  const rest = headAngles([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
  check('headAngles: 正面は全部 0（-0 も出さない）', Object.values(rest).every((v) => Object.is(v, 0)), JSON.stringify(rest));
  const bad = [[], [NaN, 1], new Array<number>(16).fill(0), new Array<number>(16).fill(NaN)].map(headAngles);
  check('headAngles: 壊れた行列でも、数を返す', bad.every((a) => Object.values(a).every(Number.isFinite)), JSON.stringify(bad));
}
{
  const people = Object.entries(photos);
  check('見本: 4 人ぶんの写真の数（そのまま・左右を返した・右左に 15 度回した）', people.length === 4 && people.every(([, k]) => ['plain', 'flip', 'cw15', 'ccw15'].every((x) => Object.keys(k[x].shapes).length === 52 && k[x].matrix.length === 16)));
  const rows = people.map(([who, k]) => ({ who, a: headAngles(k.plain.matrix), b: headAngles(k.flip.matrix), cw: headAngles(k.cw15.matrix), ccw: headAngles(k.ccw15.matrix) }));
  check('写真: 左右を返すと、yaw と roll の符号が入れ替わり、pitch は変わらない', rows.every((r) => near(r.a.yaw, -r.b.yaw, 1.5) && near(r.a.roll, -r.b.roll, 1) && near(r.a.pitch, r.b.pitch, 1.5)), JSON.stringify(rows));
  check('写真: はっきり横を向いた 2 人で、向きの符号が本当に入れ替わる', ['A', 'C'].every((w) => { const r = rows.find((x) => x.who === w)!; return r.a.yaw > 5 && r.b.yaw < -5 && Math.abs(r.a.roll) > 5 && r.a.roll * r.b.roll < 0; }));
  check('写真: 絵を時計回りに 15 度回すと、その人の左へ 15 度かしげる（roll -15）。反対なら +15', rows.every((r) => near(r.cw.roll - r.a.roll, -15, 1) && near(r.ccw.roll - r.a.roll, 15, 1)), JSON.stringify(rows.map((r) => [r.cw.roll - r.a.roll, r.ccw.roll - r.a.roll])));
}

// ---- 鏡と符号 ----------------------------------------------------------------------------------
{
  const right = made({ yaw: 14 }); const m = faceToLive(right, zero, MIRROR); const f = faceToLive(right, zero, FACING);
  check('鏡: その人の右を向くと、画面の右を向く（28 度で 1）', near(m.turnX, 0.5, 1e-4) && near(f.turnX, -0.5, 1e-4), `${m.turnX} ${f.turnX}`);
  const up = made({ pitch: 10 });
  check('上を向くと、鏡でも鏡でなくても上（20 度で -1）', near(faceToLive(up, zero, MIRROR).turnY, -0.5, 1e-4) && near(faceToLive(up, zero, FACING).turnY, -0.5, 1e-4));
  const tilt = made({ roll: 12 });
  check('鏡: その人の右へかしげると、画面で時計回り（度のまま）', near(faceToLive(tilt, zero, MIRROR).roll, 12, 1e-3) && near(faceToLive(tilt, zero, FACING).roll, -12, 1e-3));
  check('かしげは 25 度まで・向きは 1 まで', faceToLive(made({ roll: 60, yaw: 80, pitch: -70 }), zero, MIRROR).roll === 25 && faceToLive(made({ yaw: 80 }), zero, MIRROR).turnX === 1 && faceToLive(made({ pitch: -70 }), zero, MIRROR).turnY === 1);

  const moved = made({ box: [0.2, 0.38, 0.3, 0.4] }); const a = faceToLive(moved, zero, MIRROR); const b = faceToLive(moved, zero, FACING);
  check('鏡: 絵の左（= その人の右）へ動くと、画面の右へ。下へ動くと下へ', near(a.shiftX, 0.5, 1e-3) && near(b.shiftX, -0.5, 1e-3) && a.shiftY > 0.1 && near(a.shiftY, b.shiftY, 1e-9), `${a.shiftX} ${a.shiftY} ${b.shiftX}`);
  check('近づくと near が増える', near(faceToLive(made({ box: [0.2, 0.1, 0.6, 0.8] }), zero, MIRROR).near, 2, 1e-3));

  // 片目つぶり（左右のどちらかだけ）。両目を閉じる・両まゆを上げるでは差が出ないので、片方ずつ確かめる
  const wink = made({ shapes: { eyeBlinkLeft: 0.8, eyeBlinkRight: 0.02 } }); const wm = faceToLive(wink, zero, MIRROR); const wf = faceToLive(wink, zero, FACING);
  check('鏡: その人の左目をつぶると、画面の左の目（L）が閉じる。鏡でなければ右', wm.lidL === 1 && wm.lidR < 0.1 && wf.lidR === 1 && wf.lidL < 0.1, JSON.stringify([wm.lidL, wm.lidR, wf.lidL, wf.lidR]));
  const wide = faceToLive(made({ shapes: { eyeWideLeft: 0.5 } }), zero, MIRROR); const brow = made({ shapes: { browOuterUpLeft: 0.6 } });
  check('鏡: 見開き（負）とまゆも、左右の決まりは同じ', wide.lidL === -1 && wide.lidR === 0 && faceToLive(brow, zero, MIRROR).browL > 0.5 && faceToLive(brow, zero, MIRROR).browR === 0 && faceToLive(brow, zero, FACING).browR > 0.5);
  const look = made({ shapes: { eyeLookInLeft: 0.5, eyeLookOutRight: 0.5 } });
  check('鏡: その人の右を見る（左目は鼻の方・右目は耳の方）と、画面の右を見る', faceToLive(look, zero, MIRROR).gazeX > 0.7 && faceToLive(look, zero, FACING).gazeX < -0.7);
}
{
  const s = (who: string, kind: string, o = MIRROR): LiveParams => faceToLive(eyes[who][kind], calib(eyes[who][kind.endsWith('+flip') ? 'plain+flip' : 'plain']), o);
  const who = Object.keys(eyes);
  const lids = who.map((w) => [s(w, 'shutL'), s(w, 'shutR'), s(w, 'shutL+flip'), s(w, 'shutR+flip')].map((p) => p.lidL - p.lidR));
  check('写真: 左のまぶたを下ろすと L、右なら R が閉じ、左右を返すと入れ替わる（3 人）', lids.every(([l, r, lf, rf]) => l > 0.1 && r < -0.05 && lf < -0.1 && rf > 0.1), JSON.stringify(lids));
  const facing = who.map((w) => [s(w, 'shutL', FACING), s(w, 'shutR', FACING)].map((p) => p.lidL - p.lidR));
  check('写真: 鏡でなければ、その反対', facing.every(([l, r]) => l < -0.1 && r > 0.05), JSON.stringify(facing));
  const both = who.map((w) => s(w, 'shutLR'));
  check('写真: 両目を下ろすと、両方が半分より閉じる', both.every((p) => p.lidL > 0.6 && p.lidR > 0.6), JSON.stringify(both.map((p) => [p.lidL, p.lidR])));
  const gaze = who.map((w) => ({ r: s(w, 'look-right').gazeX, l: s(w, 'look-left').gazeX, u: s(w, 'look-up').gazeY, d: s(w, 'look-down').gazeY }));
  check('写真: 黒目を絵の右（= その人の左）へずらすと画面の左を、上へずらすと上を見る', gaze.every((g) => g.r < -0.4 && g.l > 0.4 && g.u < -0.1 && g.d > 0.3), JSON.stringify(gaze));
  const raise = ['B', 'D'].map((w) => [faceToLive(photos[w].plain, null, MIRROR), faceToLive(photos[w].flip, null, MIRROR)].map((p) => p.browL - p.browR));
  check('写真: 左右の高さの違うまゆが、左右を返すと入れ替わる', raise.every(([a, b]) => a * b < 0), JSON.stringify(raise));
}

// ---- 較正 --------------------------------------------------------------------------------------
{
  const faces = [...Object.values(photos).flatMap((k) => Object.values(k)), ...Object.values(eyes).flatMap((k) => [k.plain])];
  const worst = Math.max(...faces.flatMap((raw) => [MIRROR, FACING].flatMap((o) => { const p = faceToLive(raw, calib(raw), o); return [...nums({ ...p, near: 0 }).map(Math.abs), Math.abs(p.near - 1)]; })));
  check('較正の後、同じ顔を渡すと、全部ほぼ 0（写真 19 枚・鏡あり／なし）', faces.length === 19 && worst < 0.002, `最大 ${worst}`);
  const blinked = calibrate([...many(made({ shapes: { eyeBlinkLeft: 0.1, eyeBlinkRight: 0.1 } }), 20), ...many(made({ shapes: { eyeBlinkLeft: 0.9, eyeBlinkRight: 0.9 } }), 4)]);
  check('途中のまばたきには引かれない（真ん中の値）', typeof blinked !== 'string' && blinked.shapes.eyeBlinkLeft === 0.1, JSON.stringify(blinked));
  const few = calibrate(many(made(), 14)); const small = calibrate(many(made({ box: [0.5, 0.5, 0.01, 0.01] })));
  const swing = calibrate(Array.from({ length: 30 }, (_, i) => made({ yaw: i - 15 }))); const walk = calibrate(Array.from({ length: 30 }, (_, i) => made({ box: [0.2 + i * 0.01, 0.3, 0.3, 0.4] })));
  check('覚えられない時は、理由と次の手の文（枚数・小さい・首を振った・体が動いた）', [few, small, swing, walk].every((x) => typeof x === 'string' && x.includes('もう一度「正面を覚える」')) && new Set([few, small, swing]).size === 3 && walk === swing, JSON.stringify([few, small, swing, walk]));
  const sway = calibrate(Array.from({ length: 30 }, (_, i) => made({ pitch: 7 * Math.sin(i) }))); const lean = calibrate(Array.from({ length: 30 }, (_, i) => made({ box: [0.3 + 0.045 * Math.sin(i), 0.3, 0.3, 0.4] })));
  check('ゆれが ±7 度・顔の幅の ±15% なら、覚えずに理由を返す', sway === swing && lean === swing, JSON.stringify([sway, lean]));
  check('少しのゆれ（±2 度）なら覚えられる', typeof calibrate(Array.from({ length: 30 }, (_, i) => made({ yaw: 5 + 2 * Math.sin(i), roll: Math.cos(i) }))) !== 'string');
  const turned = calibrate(Array.from({ length: 20 }, (_, i) => made({ roll: i % 2 ? 179.5 : -179.5 })));
  check('角度が 180 度をまたいでも、真ん中の値は 180 度の側', typeof turned !== 'string' && Math.abs(turned.roll) > 179, JSON.stringify(turned));

  const c = calib(photos.B.plain); const back = calibFromUnknown(JSON.parse(JSON.stringify(c)));
  check('較正は、保存して読み直しても同じ', JSON.stringify(back) === JSON.stringify(c));
  check('較正に残す表情は、使う名前だけ（全部 0〜1）', Object.keys(c.shapes).length < 40 && !('cheekPuff' in c.shapes) && Object.values(c.shapes).every((v) => v >= 0 && v <= 1));
  const broken: unknown[] = [null, undefined, 3, 'x', [], {}, { ...c, version: 2 }, { ...c, yaw: null }, { ...c, pitch: 95 }, { ...c, size: 0 }, { ...c, cx: Infinity }, { ...c, shapes: [] }, { ...c, shapes: null }, { ...c, shapes: { ...c.shapes, jawOpen: 'x' } }, { ...c, shapes: { ...c.shapes, jawOpen: 1.2 } }];
  check('壊れた較正は null', broken.every((v) => calibFromUnknown(v) === null), JSON.stringify(broken.map((v) => calibFromUnknown(v) === null)));
  const extra = calibFromUnknown({ ...c, shapes: { ...c.shapes, junk: 'x', __proto__: { jawOpen: 'y' } } });
  check('知らない名前は捨てる', !!extra && !('junk' in extra.shapes) && JSON.stringify(extra) === JSON.stringify(c));
}

// ---- 効き --------------------------------------------------------------------------------------
{
  const lid = (v: number, c = zero): number => faceToLive(made({ shapes: { eyeBlinkLeft: v } }), c, MIRROR).lidL;
  check('まぶた: 較正の値〜0.75 を 0〜1 に。0.85 以上は 1', lid(0) === 0 && near(lid(0.375), 0.5, 1e-9) && lid(0.63) < LID_SHUT && lid(0.64) === 1 && lid(1) === 1);
  const sleepy = calib(made({ shapes: { eyeBlinkLeft: 0.3, eyeBlinkRight: 0.3 } }));
  check('まぶた: ふだんから半分閉じぎみの人でも、ふだんは 0・閉じれば 1', lid(0.3, sleepy) === 0 && lid(0.7, sleepy) === 1 && near(lid(0.525, sleepy), 0.5, 1e-9));
  const half = calib(made({ shapes: { eyeBlinkLeft: 0.9, eyeBlinkRight: 0.9 } }));
  check('まぶた: 目を閉じたまま覚えてしまっても、割り算が壊れない', [0, 0.5, 0.9].every((v) => Number.isFinite(lid(v, half))) && lid(0.2, half) === 0);

  const face = (s: Record<string, number>, c = zero): LiveParams => faceToLive(made({ shapes: s }), c, MIRROR);
  const angry = face({ browDownLeft: 0.6, browDownRight: 0.6 }); const sad = face({ browInnerUp: 0.7 }); const wow = face({ browInnerUp: 0.7, browOuterUpLeft: 0.7, browOuterUpRight: 0.7 });
  check('まゆ: 怒り = 下がって傾き +・困り = 傾き −・驚き = 上がって傾かない', angry.browL < -0.9 && angry.browTilt > 0.9 && sad.browTilt < -0.9 && sad.browL > 0.2 && wow.browL > 0.99 && near(wow.browTilt, 0, 1e-9), JSON.stringify([angry, sad, wow]));
  const closing = face({ eyeBlinkLeft: 0.5, eyeBlinkRight: 0.5, eyeLookDownLeft: 0.4, eyeLookDownRight: 0.4 }); const down = face({ eyeLookDownLeft: 0.4, eyeLookDownRight: 0.4 });
  check('視線: まぶたを下ろしたぶんの「下を見る」は引く', down.gazeY > 0.85 && closing.gazeY < 0.05, `${down.gazeY} ${closing.gazeY}`);
}
{
  const say = (who: string, kind: string): LiveParams['mouth'] => {
    const base = photos[who].plain; const of = (k: string): FaceRaw => ({ ...base, shapes: { ...base.shapes, ...mouths[who][k] } });
    return faceToLive(of(kind), calib(of('rest')), MIRROR).mouth;
  };
  const want: [string, string][] = [['rest', 'n'], ['drop.12', 'a'], ['drop.18', 'a'], ['narrow.7', 'u'], ['narrow.5', 'u'], ['narrow.6+drop.1', 'o'], ['wide1.3+drop.08', 'e'], ['wide1.25', 'n'], ['wide1.4', 'n']];
  const got = Object.keys(mouths).flatMap((w) => want.map(([k, shape]) => ({ w, k, shape, m: say(w, k) })));
  check('写真: 開ける = a・すぼめる = u・すぼめて開ける = o・横に引いて開ける = e・ほほえむだけ = 閉じ（3 人）', got.every((x) => x.m.shape === x.shape), JSON.stringify(got.filter((x) => x.m.shape !== x.shape)));
  check('写真: 大きく開けるほど、開き具合が増える', Object.keys(mouths).every((w) => say(w, 'drop.07').level < say(w, 'drop.12').level && say(w, 'drop.12').level <= say(w, 'drop.18').level && say(w, 'drop.12').level > 0.7));
  const i = faceToLive(made({ shapes: { mouthStretchLeft: 0.4, mouthStretchRight: 0.4, mouthLowerDownLeft: 0.15, mouthLowerDownRight: 0.15, jawOpen: 0.06 } }), zero, MIRROR).mouth;
  check('横に引いて、歯が少し見える = i', i.shape === 'i' && i.level > 0.12 && i.level < 0.45, JSON.stringify(i));
  const chew = faceToLive(made({ shapes: { jawOpen: 0.4, mouthClose: 0.4 } }), zero, MIRROR).mouth; const slight = faceToLive(made({ shapes: { jawOpen: 0.03 } }), zero, MIRROR).mouth;
  const [under, over] = [0.0345, 0.036].map((v) => faceToLive(made({ shapes: { jawOpen: v } }), zero, MIRROR).mouth);
  check('口: 開き 0.12 を境に、閉じと開きが分かれる', under.shape === 'n' && over.shape === 'a' && over.level >= 0.12 && over.level < 0.125, JSON.stringify([under, over]));
  check('唇を閉じたままあごを下げても、口はあまり開かない。ごく小さい開きは閉じ（開き 0）', chew.level < 0.45 && slight.shape === 'n' && slight.level === 0, JSON.stringify([chew, slight]));
}
{
  const wild: FaceRaw[] = [{ shapes: {}, matrix: [], box: [0, 0, 0, 0] }, { shapes: { jawOpen: NaN, eyeBlinkLeft: 5, browInnerUp: -3 }, matrix: new Array<number>(16).fill(NaN), box: [NaN, NaN, NaN, NaN] }, { shapes: { jawOpen: 'x' as unknown as number }, matrix: [1, 2, 3], box: [5, 5, 9, 0.001] }];
  const out = wild.flatMap((r) => [null, zero].flatMap((c) => [MIRROR, FACING].map((o) => faceToLive(r, c, o))));
  check('壊れた顔の値でも、数の範囲に収まった値を返す', out.every((p) => nums(p).every(Number.isFinite) && [p.turnX, p.turnY, p.gazeX, p.gazeY, p.lidL, p.lidR, p.browL, p.browR, p.browTilt].every((v) => Math.abs(v) <= 1) && Math.abs(p.roll) <= 25 && Math.abs(p.shiftX) <= 3 && Math.abs(p.shiftY) <= 3 && p.near > 0), JSON.stringify(out));
  const raw = made({ yaw: 10, shapes: { jawOpen: 0.4 } }); const before = JSON.stringify([raw, zero]);
  faceToLive(raw, zero, MIRROR); calibrate(many(raw));
  check('渡した物を書き換えない', JSON.stringify([raw, zero]) === before);
  const none = faceToLive(made({ yaw: 14, box: [0.1, 0.1, 0.3, 0.4] }), null, MIRROR);
  check('較正が無い時は、0 度を正面とみなし、体はずらさない', near(none.turnX, 0.5, 1e-9) && none.shiftX === 0 && none.shiftY === 0 && none.near === 1);
}

// ---- なめらかさ ---------------------------------------------------------------------------------
const P = (o: Partial<LiveParams>): LiveParams => ({ ...LIVE_REST, mouth: { ...LIVE_REST.mouth }, ...o });
const DT = 1 / 60;
{
  let seed = 11; const rnd = (): number => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff - 0.5; };
  /** 0 のまわりで震える顔の、出てくる震え（二乗平均）。 */
  const shake = (smooth: number): number => { seed = 11; const f = createLiveFilter(); let s = 0; for (let i = 0; i < 1200; i++) { const v = f.step(P({ turnX: 0.04 * rnd() }), DT, smooth).turnX; if (i > 120) s += v * v; } return Math.sqrt(s / 1080); };
  const s = [0, 0.25, 0.5, 0.75, 1].map(shake);
  check('止まっている時の震えは、なめらかにするほど減る（標準で 4 割以下・1 で 2 割以下）', s.every((v, i) => i === 0 || v < s[i - 1]) && s[2] < 0.4 * s[0] && s[4] < 0.2 * s[0], s.map((v) => v.toFixed(4)).join(' '));
  const reach = (smooth: number): number => { const f = createLiveFilter(); f.step(P({}), DT, smooth); for (let i = 1; i < 300; i++) if (f.step(P({ turnX: Math.min(1, i / 9) }), DT, smooth).turnX > 0.9) return i * DT; return 9; };
  check('速く振り向いた時（0.15 秒）は、遅れない（標準で 0.05 秒以内）', reach(0.5) <= 0.15 + 0.05 && reach(0) <= 0.15, `標準 ${reach(0.5).toFixed(3)} 秒・1 で ${reach(1).toFixed(3)} 秒`);
  const f = createLiveFilter(); const p = P({ turnX: 0.3, roll: -9, lidL: 0.4, mouth: { shape: 'a', level: 0.7 } }); const first = f.step(p, DT, 0.5); let last = first;
  for (let i = 0; i < 60; i++) last = f.step(p, DT, 0.5);
  check('初めの値はそのまま。同じ値を渡し続ければ動かない', JSON.stringify(first) === JSON.stringify(p) && nums(last).every((v, i) => near(v, nums(p)[i], 1e-9)) && first !== p);
  const raw = createLiveFilter(); raw.step(P({}), DT, 0); const q = P({ turnX: -0.8, gazeY: 0.5, lidR: 0.6, browTilt: 1, mouth: { shape: 'o', level: 0.5 } });
  check('なめらかさ 0 は、来た値をそのまま通す', JSON.stringify(raw.step(q, DT, 0)) === JSON.stringify(q));
}
{
  const f = createLiveFilter(); f.step(P({}), DT, 1); let top = 0; let after = 1;
  for (let i = 0; i < 30; i++) { const v = f.step(P({ lidL: i >= 5 && i < 7 ? 1 : 0, lidR: i >= 5 && i < 7 ? 1 : 0 }), DT, 1).lidL; top = Math.max(top, v); if (i === 14) after = v; }
  check('いちばんなめらかにしても、2 コマのまばたきで閉じ切り、すぐ開く', top === 1 && after < 0.3, `${top} ${after}`);
  const g = createLiveFilter(); g.step(P({}), DT, 0.5); let turns = 0; let was = false;
  for (let i = 0; i < 240; i++) { const shut = g.step(P({ lidL: i < 5 ? 0.9 : i % 4 < 2 ? 0.78 : 0.88 }), DT, 0.5).lidL >= LID_SHUT; if (shut !== was) turns++; was = shut; }
  check('まぶた: 0.78 と 0.88 を行ったり来たりしても、閉じたまま（1 回だけ変わる）', turns === 1 && was, `${turns}`);
  const h = createLiveFilter(); h.step(P({}), DT, 0.5); h.step(P({ lidL: 0.9 }), DT, 0.5);
  const kept = h.step(P({ lidL: 0.75 }), DT, 0.5).lidL; let open = 1; for (let i = 0; i < 6; i++) open = h.step(P({ lidL: 0.5 }), DT, 0.5).lidL;
  const zeroSmooth = createLiveFilter(); zeroSmooth.step(P({ lidL: 0.9 }), DT, 0);
  check('まぶた: いったん閉じたら 0.75 を下回るまで開かない（なめらかさ 0 でも）', kept === 1 && open < 0.62 && zeroSmooth.step(P({ lidL: 0.8 }), DT, 0).lidL === 1 && zeroSmooth.step(P({ lidL: 0.7 }), DT, 0).lidL === 0.7, `${kept} ${open}`);
  const e = createLiveFilter(); for (let i = 0; i < 30; i++) e.step(P({ gazeX: 0.5, gazeY: -0.2 }), DT, 0.5);
  let far = 0; for (let i = 0; i < 12; i++) { const v = e.step(P({ gazeX: 0.5, gazeY: 1, lidL: 1, lidR: 1 }), DT, 0.5); far = Math.max(far, Math.abs(v.gazeY + 0.2)); }
  check('視線: 両目を閉じている間は、前の向きのまま（下へ飛ばない）', far < 0.02, `${far}`);
}
{
  const f = createLiveFilter(); for (let i = 0; i < 30; i++) f.step(P({ turnX: 0.2 }), DT, 0.5);
  const stay = [0, -1, NaN].map((dt) => f.step(P({ turnX: 1, lidL: 1, mouth: { shape: 'a', level: 1 } }), dt, 0.5));
  check('間隔が 0・逆戻り・数でない時は、動かない', stay.every((v) => near(v.turnX, 0.2, 1e-9) && v.lidL === 0 && v.mouth.shape === 'n'), JSON.stringify(stay));
  const back = f.step(P({ turnX: 1 }), 30, 0.5).turnX; let next = back; for (let i = 0; i < 60; i++) next = f.step(P({ turnX: 1 }), DT, 0.5).turnX;
  check('タブを隠して 30 秒後に戻っても、いっぺんに飛ばずに寄っていく', back - 0.2 < 0.25 && next > 0.95 && Number.isFinite(f.step(P({ turnX: 1 }), Infinity, 0.5).turnX), `${back} ${next}`);
  const bad = f.step({ ...P({}), turnX: NaN, lidL: Infinity, roll: NaN, mouth: { shape: 'a', level: NaN } }, DT, NaN);
  check('数でない値が来ても、数を返す', nums(bad).every(Number.isFinite), JSON.stringify(bad));
  f.reset(); check('reset の後は、来た値から始まる', f.step(P({ turnX: -0.7 }), DT, 0.5).turnX === -0.7);
}
{
  const f = createLiveFilter(); f.step(P({}), DT, 0.5); let changes = 0; let shape = 'n';
  for (let i = 0; i < 60; i++) { const m = f.step(P({ mouth: { shape: i % 2 ? 'a' : 'o', level: 0.6 } }), DT, 0.5).mouth; if (m.shape !== shape) changes++; shape = m.shape; }
  check('口: 1 コマごとに変わる形でも、0.07 秒より細かくは替えない', changes <= 15, `${changes} 回/秒`);
  const g = createLiveFilter(); g.step(P({}), DT, 1); let t = 0; for (; t < 30; t++) { const m = g.step(P({ mouth: { shape: 'a', level: 1 } }), DT, 1).mouth; if (m.shape === 'a' && m.level > 0.8) break; }
  let shut = 0; for (; shut < 30; shut++) { const m = g.step(P({}), DT, 1).mouth; if (m.shape === 'n') { check('口: 閉じた形の開きは 0', m.level === 0); break; } }
  check('口: いちばんなめらかにしても、0.12 秒以内に開き、0.1 秒以内に閉じる', (t + 1) * DT <= 0.12 && (shut + 1) * DT <= 0.1, `${t + 1} コマ・${shut + 1} コマ`);
}

// ---- 見失い ------------------------------------------------------------------------------------
{
  const t = createLiveTracker(); const none = t.at(3);
  check('まだ何も来ていない時は、正面・見えていない', !none.seen && JSON.stringify(none.params) === JSON.stringify(LIVE_REST));
  const p = P({ turnX: 0.8, roll: 20, lidL: 1, near: 1.4, mouth: { shape: 'a', level: 0.8 } }); t.push(p, 10); t.push(null, 10.1);
  const at = (s: number): { params: LiveParams; seen: boolean } => t.at(10 + s);
  check('見失い: 0.3 秒までは最後の値のまま・見えている扱い', [0, 0.1, 0.29, 0.3].every((s) => at(s).seen && JSON.stringify(at(s).params) === JSON.stringify(p)));
  const mid = at(0.55); const steps = [0.31, 0.4, 0.5, 0.6, 0.7, 0.79].map((s) => at(s).params.turnX);
  check('見失い: そこから 0.5 秒で、なめらかに正面へ（真ん中で半分）', !at(0.31).seen && near(mid.params.turnX, 0.4, 1e-9) && near(mid.params.roll, 10, 1e-9) && near(mid.params.near, 1.2, 1e-9) && steps.every((v, i) => i === 0 || v < steps[i - 1]) && steps[0] > 0.79 && steps[5] < 0.01, JSON.stringify(steps));
  check('見失い: 0.8 秒から先は正面のまま', [0.8, 2, 100].every((s) => !at(s).seen && JSON.stringify(at(s).params) === JSON.stringify(LIVE_REST)));
  t.push(P({ turnX: -0.5 }), 20);
  check('また見えたら、その値から', t.at(20).seen && t.at(20.02).params.turnX === -0.5);
  check('push が来なくなっただけでも、同じ扱い。時刻が戻っても数でなくても落ちない', !t.at(20.5).seen && t.at(19).seen && !t.at(NaN).seen);
}

// ---- 姿勢 --------------------------------------------------------------------------------------
interface Doll { t: RigTemplate; c: RigCharacter; rise: number }
const dolls: Doll[] = BUILTIN_TEMPLATES.map((t) => { const c = buildMannequin(t); return { t, c, rise: liveRise(c, t) }; });
const doll = (id: string): Doll => dolls.find((d) => d.t.id === id)!;
const all = <T>(v: T): Record<LivePart, T> => Object.fromEntries(LIVE_PARTS.map((x) => [x.id, v])) as Record<LivePart, T>;
const flat = (p: FramePose): number[] => [...Object.values(p.bones).flatMap((b) => Object.values(b!)), ...Object.values(p.slots).flatMap((s) => [s!.level ?? 0])];
{
  const d = doll('front-standard'); const p = P({ turnX: 0.5, turnY: -0.4, roll: 10, gazeX: 0.3, lidL: 1, browL: 0.5, browTilt: 1, shiftX: 0.5, mouth: { shape: 'i', level: 0.6 } });
  const b = livePose(d.c, d.t, p, MIRROR, d.rise).bones;
  check('姿勢: かしげは頭・首（0.3）・胸（0.12）に分け、向きは頭も少し動かす', b.head!.rot === 10 && b.neck!.rot === 3 && b.chest!.rot === 1.2 && near(b.head!.tx, 0.006, 1e-9) && near(b.head!.ty, -0.0048, 1e-9), JSON.stringify(b));
  check('姿勢: 顔は、つまみ（向き・視線・まぶた・まゆ）で動く', b.faceTurn!.tx === 0.5 && b.faceTurn!.ty === -0.4 && b.gaze!.tx === 0.3 && b.lidL!.ty === 1 && b.lidR!.ty === 0 && near(b.browL!.ty, -0.5 * d.rise, 1e-9) && b.browL!.rot === BROW_TILT && b.browR!.rot === -BROW_TILT);
  check('姿勢: 体のずれは胸へ（右へ動けば右）', b.chest!.tx > 0.01 && b.chest!.tx <= 0.05 && b.chest!.ty === 0);
  const slid = dolls.filter((x) => x.t.family !== 'quadruped').map((x) => livePose(x.c, x.t, P({ shiftX: 3, shiftY: -3 }), { ...MIRROR, gain: all(2) }, x.rise).bones.chest!);
  check('姿勢: 体のずれは、強さ 2 倍でも体の大きさの 5% まで（頭の大きい絵は 10% まで）', slid.every((x) => x.tx >= 0.05 && x.tx <= 0.1 && x.ty === -x.tx) && slid.some((x) => x.tx === 0.05), JSON.stringify(slid.map((x) => x.tx)));
  const off = LIVE_PARTS.map(({ id }) => ({ id, p: livePose(d.c, d.t, p, { ...MIRROR, parts: { ...all(true), [id]: false } }, d.rise) }));
  const gone: Record<LivePart, (x: FramePose) => boolean> = {
    turn: (x) => !x.bones.head && !x.bones.neck && !x.bones.faceTurn && x.bones.chest!.rot === 0, gaze: (x) => !x.bones.gaze, lids: (x) => !x.bones.lidL && !x.bones.lidR,
    brows: (x) => !x.bones.browL && !x.bones.browR, mouth: (x) => !x.slots.mouth && !x.bones.jaw && !x.bones.mouth, body: (x) => !x.bones.chest,
  };
  check('姿勢: 切った所は、姿勢に入らない（ほかは動いたまま）', off.every((x) => gone[x.id](x.p) && off.every((y) => y.id === x.id || y.id === 'turn' || !gone[x.id](y.p))), JSON.stringify(off.map((x) => [x.id, gone[x.id](x.p)])));
  const nothing = livePose(d.c, d.t, p, { ...MIRROR, parts: all(false) }, d.rise);
  check('姿勢: 全部切れば、空', Object.keys(nothing.bones).length === 0 && Object.keys(nothing.slots).length === 0);
  const twice = livePose(d.c, d.t, p, { ...MIRROR, gain: all(2) }, d.rise).bones; const none = livePose(d.c, d.t, p, { ...MIRROR, gain: all(0) }, d.rise);
  check('強さ: 2 倍にしても上限まで。0 なら動かない', twice.head!.rot === 20 && twice.faceTurn!.tx === 1 && twice.lidL!.ty === 1 && twice.gaze!.tx === 0.6 && flat(none).every((v) => v === 0 || v === 1) && none.slots.mouth!.shape === 'n', JSON.stringify(twice));
  check('強さ: かしげは、2 倍でも 35 度まで', livePose(d.c, d.t, P({ roll: 25 }), { ...MIRROR, gain: all(2) }, d.rise).bones.head!.rot === 35);
  const rest = livePose(d.c, d.t, LIVE_REST, MIRROR, d.rise);
  check('姿勢: 何もしなければ、描いたままの姿勢（-0 も出さない）', flat(rest).every((v) => Object.is(v, 0) || v === 1) && rest.slots.mouth!.tag === 'closed');
  const before = JSON.stringify([p, MIRROR]); livePose(d.c, d.t, p, MIRROR, d.rise);
  check('姿勢: 渡した物を書き換えない', JSON.stringify([p, MIRROR]) === before);
}
{
  const p = P({ turnX: 1, turnY: 1, roll: 20, shiftX: 1, lidL: 1, mouth: { shape: 'a', level: 1 } });
  const side = dolls.filter((d) => d.c.view === 'side').map((d) => livePose(d.c, d.t, p, MIRROR, d.rise).bones);
  check('横向き: 顔の向きは使わず、上下はうなずきにする', side.length === 4 && side.every((b) => !b.faceTurn && b.head!.tx === 0 && b.head!.rot > 20 && b.head!.rot <= 35), JSON.stringify(side.map((b) => b.head)));
  check('横向き: 見えている目（手前）は、どちらの目をつぶっても閉じる', side.every((b) => b.lidR!.ty === 1 && b.lidL!.ty === 1));
  const quad = dolls.filter((d) => d.t.family === 'quadruped').map((d) => livePose(d.c, d.t, p, MIRROR, d.rise).bones);
  check('四足: 胸を動かさない（前足がすべらない）。そのぶんは首へ', quad.length === 2 && quad.every((b) => !b.chest && b.neck!.rot === 8.4), JSON.stringify(quad.map((b) => b.neck)));
  const jaws = dolls.filter((d) => d.c.slots.jaw?.variants.length).map((d) => ({ side: d.c.view === 'side', j: livePose(d.c, d.t, P({ mouth: { shape: 'a', level: 0.5 } }), MIRROR, d.rise).bones.jaw }));
  check('下あごの絵があれば、セリフの口パクと同じだけ下げる', jaws.length >= 6 && jaws.every((x) => (x.side ? x.j!.rot === JAW_OPEN_DEG / 2 : near(x.j!.ty, JAW_OPEN_TY / 2, 1e-9))), JSON.stringify(jaws));
  const d = doll('front-standard'); const slot = d.c.slots.mouth!; const one: RigCharacter = { ...d.c, slots: { ...d.c.slots, mouth: { variants: [{ ...slot.variants[0], name: '基本' }], active: 0 } } };
  const m = livePose(one, d.t, P({ mouth: { shape: 'a', level: 1 } }), MIRROR, d.rise).bones.mouth;
  check('口の絵が 1 枚だけなら、口の骨を伸ばして見せる', mouthReadiness(one) === 'no-open' && !!m && m.sy > 1.05 && !livePose(d.c, d.t, P({ mouth: { shape: 'a', level: 1 } }), MIRROR, d.rise).bones.mouth, JSON.stringify([mouthReadiness(one), m]));
}
{
  // 全部の素体に、端の値と壊れた値を当てる。どの部品も（曲げた絵は、その網の真ん中で見る）、頭の大きさから見て変な所へ飛ばない
  const middle = (i: DrawItem): [number, number] => {
    if (i.mesh) { let x = 0; let y = 0; const { xy } = i.mesh; for (let k = 0; k < xy.length; k += 2) { x += xy[k]; y += xy[k + 1]; } return [(2 * x) / xy.length, (2 * y) / xy.length]; }
    const x = i.attachment.x + i.attachment.image.width / 2; const y = i.attachment.y + i.attachment.image.height / 2; const [a, b, c, d, e, f] = i.m; return [a * x + c * y + e, b * x + d * y + f];
  };
  const ends = [-1, 0, 1]; const tries: LiveParams[] = [];
  for (const a of ends) for (const b of ends) for (const r of [-25, 0, 25]) tries.push(P({ turnX: a, turnY: b, roll: r, gazeX: -a, gazeY: b, lidL: a, lidR: -a, browL: b, browR: -b, browTilt: a, shiftX: 3 * a, shiftY: 3 * b, mouth: { shape: a > 0 ? 'e' : 'o', level: Math.abs(b) } }));
  tries.push({ ...P({}), turnX: NaN, roll: Infinity, lidL: NaN, browL: NaN, shiftX: NaN, mouth: { shape: 'a', level: NaN } });
  let far = 0; let bad = 0; let who = '';
  for (const d of dolls) {
    const size = 2 * Math.max(headShape(d.c, d.t).rx, headShape(d.c, d.t).ry); const home = new Map(solve(d.c, d.t, { bones: {}, slots: {} }).items.map((i) => [i.slot, middle(i)]));
    for (const p of tries) {
      const pose = livePose(d.c, d.t, p, { ...MIRROR, gain: all(2) }, d.rise);
      if (!flat(pose).every(Number.isFinite)) bad++;
      for (const i of solve(d.c, d.t, pose).items) {
        const a = home.get(i.slot); const b = middle(i); const go = a ? Math.hypot(a[0] - b[0], a[1] - b[1]) / size : 0;
        if (!Number.isFinite(go)) bad++; else if (go > far) { far = go; who = `${d.t.id} の ${i.slot}`; }
      }
    }
  }
  check(`全部の素体（${dolls.length}）× ${tries.length} 通り・強さ 2 倍でも、数でない値が出ない`, bad === 0, `${bad}`);
  // 強さ 2 倍の時の、首から先の傾きの合計は 54 度（頭 35・首 10.5・胸 8.4）。首の付け根から遠い部品で、頭 1.2 個ぶんまで動く
  check('同じく、どの部品も、頭 1 つ半より遠くへ動かない', far > 0.3 && far < 1.5, `${far.toFixed(3)} ${who}`);
}
{
  const d = doll('beast-side'); const p = P({ turnY: 0.3, roll: 8, lidL: 0.4, browL: 0.2, mouth: { shape: 'a', level: 0.6 } }); let sum = 0; const from = performance.now();
  for (let i = 0; i < 10_000; i++) { p.turnX = (i % 200) / 100 - 1; sum += livePose(d.c, d.t, p, MIRROR, d.rise).bones.head!.rot; }
  const ms = (performance.now() - from) / 10_000;
  check('livePose は 1 回 0.2 ミリ秒以内（1 万回の平均）', ms < 0.2 && sum !== 0, `${ms.toFixed(4)} ms`);
  console.log(`      livePose 1 回 ${(ms * 1000).toFixed(1)} マイクロ秒`);
}

// ---- 手の操作 ----------------------------------------------------------------------------------
{
  const m = manualParams({ x: 0.5, y: -1, blink: true, mouth: 'o', tilt: 1 });
  check('手: 盤の右上 = 右上を向いて見る・押している間 = 両目を閉じる・キー = 口', m.turnX === 0.5 && m.turnY === -1 && m.gazeX > 0 && m.gazeY < 0 && m.lidL === 1 && m.lidR === 1 && m.mouth.shape === 'o' && m.mouth.level === 1 && m.roll > 5 && m.shiftX > 0, JSON.stringify(m));
  check('手: 真ん中で何も押さなければ、正面', JSON.stringify(manualParams({ x: 0, y: 0, blink: false, mouth: null, tilt: 0 })) === JSON.stringify(LIVE_REST));
  const w = manualParams({ x: 9, y: NaN, blink: false, mouth: 'n', tilt: -7 });
  check('手: 盤の外・数でない値は、端か 0 に。「ん」は閉じ', w.turnX === 1 && w.turnY === 0 && w.roll < 0 && Math.abs(w.roll) <= 25 && w.mouth.level === 0 && nums(w).every(Number.isFinite), JSON.stringify(w));
}

console.log(`\n${failures === 0 ? 'ALL PASS' : 'FAILED'}  ${passes} 件 PASS・${failures} 件 FAIL`);
if (failures) process.exit(1);
