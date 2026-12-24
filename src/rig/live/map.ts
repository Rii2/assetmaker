// カメラの顔（FaceRaw）→ 演技の値（LiveParams）と、「正面を覚える」（較正）。契約は docs/assetmaker/pro-contract.md §4。
// DOM も時刻も持たない・引数を書き換えない。強さ（gain）と入切（parts）はここでは掛けない（livePose が 1 回だけ掛ける）。
//
// 左右と符号は、顔を読む本物の係に「同じ写真・左右を返した写真・回した写真・片目を閉じた合成・黒目をずらした合成・口を開けた合成」を
// 見せて確かめた（数だけの見本が tests/fixtures/live/）。FaceRaw の Left・Right は写っている人の左右で、絵は反転していないので、その人の左 = 絵の右。
import { LID_SHUT } from '../face/params.ts';
import { normDeg } from '../math.ts';
import type { MouthShape } from '../types.ts';
import type { FaceCalib, FaceRaw, LiveMouth, LiveOptions, LiveParams } from './types.ts';

// ---- 顔の向き ---------------------------------------------------------------------------------

const DEG = 180 / Math.PI;
/**
 * 顔の向き（度）。写っている人から見て「右を向く・上を向く・右へかしげる」が正。
 * matrix は顔 → カメラ（x = 絵の右・y = 上・z = カメラの方）。首を振る → うなずく → 顔の前後の軸でかしげる、の順に分ける。
 */
export function headAngles(matrix: readonly number[]): { yaw: number; pitch: number; roll: number } {
  const m = (i: number): number => (Number.isFinite(matrix[i]) ? matrix[i] : 0);
  const side = m(2); const up = m(6); const front = m(10); // 鼻の向き
  if (Math.hypot(side, up, front) < 1e-6) return { yaw: 0, pitch: 0, roll: 0 };
  // + 0 は、-0 を 0 にするため
  return { yaw: Math.atan2(-side, front) * DEG + 0, pitch: Math.atan2(up, Math.hypot(side, front)) * DEG + 0, roll: Math.atan2(m(4), m(5)) * DEG + 0 };
}

// ---- 使う表情の名前 -----------------------------------------------------------------------------

interface Side { blink: string; wide: string; lookIn: string; lookOut: string; lookUp: string; lookDown: string; browUp: string; browDown: string }
const side = (s: 'Left' | 'Right'): Side => ({
  blink: `eyeBlink${s}`, wide: `eyeWide${s}`, lookIn: `eyeLookIn${s}`, lookOut: `eyeLookOut${s}`, lookUp: `eyeLookUp${s}`, lookDown: `eyeLookDown${s}`,
  browUp: `browOuterUp${s}`, browDown: `browDown${s}`,
});
const LEFT = side('Left'); const RIGHT = side('Right');
const SMILE = ['mouthSmileLeft', 'mouthSmileRight'] as const; const STRETCH = ['mouthStretchLeft', 'mouthStretchRight'] as const;
const LOWER = ['mouthLowerDownLeft', 'mouthLowerDownRight'] as const; const UPPER = ['mouthUpperUpLeft', 'mouthUpperUpRight'] as const;
/** 較正に残す名前（faceToLive が読む物の全部）。 */
const USED: readonly string[] = [
  ...Object.values(LEFT), ...Object.values(RIGHT), 'browInnerUp', 'jawOpen', 'mouthClose', 'mouthPucker', 'mouthFunnel', ...SMILE, ...STRETCH, ...LOWER, ...UPPER,
];

const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);
const unit = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? clamp(v, 0, 1) : 0);
const num = (v: unknown, or: number): number => (typeof v === 'number' && Number.isFinite(v) ? v : or);

// ---- 効き（較正からの差が、どれだけで振り切れるか）-------------------------------------------------

const YAW = 28; const PITCH = 20; const ROLL = 25;
/** 視線: 黒目を目の幅の 16% ずらした合成で、横は 0.3〜0.6・縦（目の幅の 9%）は 0.1〜0.2 動いた。 */
const GAZE_X = 0.6; const GAZE_Y = 0.45; const LID_DRAG = 0.8;
/** まぶた: 較正の値からここまでを 0〜1 に。閉じぎみの目の人でも割り算が壊れないように、較正の値の側に上限を置く。 */
const BLINK = 0.75; const BLINK_REST = 0.5;
const WIDE = 0.5;
const BROW_UP = 0.7; const BROW_DOWN = 0.6;
/** 口: あごを顔の高さの 7% 下げた合成で jawOpen は 0.18〜0.31・12% で 0.43〜0.51。小さい開きでは伸びが鈍いので、少し持ち上げる。 */
const JAW = 0.5; const JAW_LIFT = 0.8;
/** 口を閉じたとみなす開き具合・大きい口（お・え）と小さい口（う・い）の境目。 */
const OPEN = 0.12; const LARGE = 0.45;

/** 口の値 → 口の形と開き具合。d = 較正からの差（名前 → -1〜1）。 */
function mouthOf(d: (name: string) => number, pucker: number): LiveMouth {
  const two = (n: readonly [string, string]): number => (d(n[0]) + d(n[1])) / 2;
  // 開き = あご（唇を閉じたままあごだけ下げた分は引く）と、唇の離れ（歯が見える「い」では、あごはほとんど開かない）
  const jaw = clamp((d('jawOpen') - 0.6 * Math.max(0, d('mouthClose'))) / JAW, 0, 1) ** JAW_LIFT;
  const lips = clamp((two(LOWER) + 0.6 * two(UPPER)) / 0.5, 0, 1);
  let level = Math.max(jaw, 0.7 * lips);
  const round = clamp(Math.max(pucker / 0.5, d('mouthFunnel') / 0.4), 0, 1);
  // 大きく開けるだけで「ほほえみ」も上がる（合成で jawOpen の 0.9 倍まで）ので、その分を引いてから見る
  const wide = Math.max(two(SMILE) - 0.9 * Math.max(0, d('jawOpen')), 1.2 * two(STRETCH));
  let shape: MouthShape = 'a';
  if (round > 0.5 && round / 2 > wide) {
    level = Math.max(level, 0.35 * round); // 「う」は、あごも唇もほとんど開かない
    shape = level < LARGE ? 'u' : 'o';
  } else if (wide > 0.25) shape = level < LARGE ? 'i' : 'e';
  return level < OPEN ? { shape: 'n', level: 0 } : { shape, level };
}

/**
 * 顔 1 枚 → 演技の値。鏡（o.mirror）の時は、写っている人の右 = 画面の右・画面の左の目とまゆ = その人の左。鏡でない時は逆（向かい合った人のように動く）。
 * calib が無い時は、角度 0・表情 0 を正面とみなし、体はずらさない。まぶたの「いったん閉じたら 0.75 まで開かない」は、前のコマを覚えている filter.ts の役目。
 */
export function faceToLive(raw: FaceRaw, calib: FaceCalib | null, o: LiveOptions): LiveParams {
  const a = headAngles(raw.matrix); const s = raw.shapes; const r = calib?.shapes;
  const flip = o.mirror ? 1 : -1;
  const now = (n: string): number => unit(s[n]); const rest = (n: string): number => unit(r?.[n]);
  const d = (n: string): number => now(n) - rest(n);

  const lid = (e: Side): number => {
    const base = Math.min(rest(e.blink), BLINK_REST);
    const shut = clamp((now(e.blink) - base) / (BLINK - base), 0, 1);
    return shut >= LID_SHUT ? 1 : shut - clamp(d(e.wide) / clamp(1 - rest(e.wide), 0.15, WIDE), 0, 1);
  };
  const inner = d('browInnerUp') / BROW_UP;
  const lift = (e: Side): number => clamp(0.35 * inner + (0.65 * d(e.browUp)) / BROW_UP - d(e.browDown) / BROW_DOWN, -1, 1);
  // まゆを丸ごと上げた時（驚き）は傾けない。内側だけが上がった分を「困り」とみなす
  const outer = (d(LEFT.browUp) + d(RIGHT.browUp)) / 2 / BROW_UP;
  const lone = inner > 0 ? inner - clamp(outer, 0, inner) : inner;
  const tilt = (d(LEFT.browDown) + d(RIGHT.browDown)) / 2 / BROW_DOWN - lone;

  // その人の右を見る = 左目は鼻の方（In）・右目は耳の方（Out）
  const look = (d(LEFT.lookIn) - d(LEFT.lookOut) + d(RIGHT.lookOut) - d(RIGHT.lookIn)) / 2;
  // まぶたを下ろすだけで「下を見る」も上がる（合成で、まばたきの値の 1.2〜2 倍）ので、その分を引く。下を見た時もまぶたは少し下がるので、引きすぎない
  const low = (d(LEFT.lookDown) - d(LEFT.lookUp) + d(RIGHT.lookDown) - d(RIGHT.lookUp)) / 2;
  const down = low > 0 ? Math.max(0, low - LID_DRAG * Math.max(0, (d(LEFT.blink) + d(RIGHT.blink)) / 2)) : low;

  const [x, y, w, h] = raw.box; const L = o.mirror ? LEFT : RIGHT; const R = o.mirror ? RIGHT : LEFT;
  let shiftX = 0; let shiftY = 0; let near = 1;
  if (calib && calib.size > 0 && Number.isFinite(x + y + w + h)) {
    // 絵の縦横の比は届かないので、顔の外接（写真では 高さ = 幅の 1.03〜1.18 倍）から見積もる
    const tall = h > 0 ? clamp((1.11 * w) / h, 0.4, 2.5) : 0.75;
    shiftX = clamp((-flip * (x + w / 2 - calib.cx)) / calib.size, -3, 3) + 0; shiftY = clamp(((y + h / 2 - calib.cy) * tall) / calib.size, -3, 3);
    near = clamp(w / calib.size, 0.3, 3);
  }
  return {
    turnX: clamp((flip * normDeg(a.yaw - (calib?.yaw ?? 0))) / YAW, -1, 1) + 0, turnY: clamp(-normDeg(a.pitch - (calib?.pitch ?? 0)) / PITCH, -1, 1) + 0,
    roll: clamp(flip * normDeg(a.roll - (calib?.roll ?? 0)), -ROLL, ROLL) + 0,
    gazeX: clamp((flip * look) / GAZE_X, -1, 1) + 0, gazeY: clamp(down / GAZE_Y, -1, 1) + 0,
    lidL: lid(L), lidR: lid(R), browL: lift(L), browR: lift(R), browTilt: clamp(tilt, -1, 1),
    // 力を抜いた口が、もともとすぼまって見える顔がある（写真で 0.74 まで）。較正の値の側に上限を置く
    mouth: mouthOf(d, now('mouthPucker') - Math.min(rest('mouthPucker'), 0.6)), shiftX, shiftY, near,
  };
}

// ---- 正面を覚える（較正）------------------------------------------------------------------------

/** 覚えるのに要る枚数・動いてはいけない幅（度と、顔の幅の比。端の 1 割ずつは見ない）。 */
const CALIB_MIN = 15; const STILL_DEG = 8; const STILL_MOVE = 0.15;

function quantile(sorted: readonly number[], q: number): number {
  const at = (sorted.length - 1) * q; const i = Math.floor(at); const a = sorted[i];
  return i + 1 < sorted.length ? a + (sorted[i + 1] - a) * (at - i) : a;
}
const round4 = (v: number): number => Math.round(v * 1e4) / 1e4 + 0;

/** 正面を向いて力を抜いた顔（1 秒ぶん・15 枚以上）→ 較正。真ん中の値なので、途中のまばたきには引かれない。文字列 = 覚えられない理由と、次の手。 */
export function calibrate(samples: readonly FaceRaw[]): FaceCalib | string {
  if (samples.length < CALIB_MIN) return `顔の見えたコマが足りませんでした（${samples.length} 枚）。明るい所で、顔全体が映るようにして、もう一度「正面を覚える」を押してください`;
  const row = (of: (s: FaceRaw) => number): number[] => samples.map(of).sort((a, b) => a - b);
  const angles = samples.map((s) => headAngles(s.matrix));
  // 角度は最初の 1 枚からの差で並べる（-180〜180 をまたいでも、真ん中の値が飛ばない）
  const angle = (k: 'yaw' | 'pitch' | 'roll'): { mid: number; wave: number } => {
    const v = angles.map((x) => normDeg(x[k] - angles[0][k])).sort((a, b) => a - b);
    return { mid: normDeg(angles[0][k] + quantile(v, 0.5)), wave: quantile(v, 0.9) - quantile(v, 0.1) };
  };
  const yaw = angle('yaw'); const pitch = angle('pitch'); const roll = angle('roll');
  const cx = row((s) => num(s.box[0], 0) + num(s.box[2], 0) / 2); const cy = row((s) => num(s.box[1], 0) + num(s.box[3], 0) / 2); const w = row((s) => num(s.box[2], 0));
  const size = quantile(w, 0.5); const wave = (v: readonly number[]): number => quantile(v, 0.9) - quantile(v, 0.1);
  if (!(size > 0.02)) return '顔が小さすぎて読めませんでした。カメラに近づいて、もう一度「正面を覚える」を押してください';
  if (Math.max(yaw.wave, pitch.wave, roll.wave) > STILL_DEG || Math.max(wave(cx), wave(cy), wave(w)) > STILL_MOVE * size) {
    return '覚えている間に、顔が動きました。正面を向いて 1 秒止まり、もう一度「正面を覚える」を押してください';
  }
  const shapes: Record<string, number> = {};
  for (const n of USED) shapes[n] = round4(quantile(row((s) => unit(s.shapes[n])), 0.5));
  return { version: 1, yaw: round4(yaw.mid), pitch: round4(pitch.mid), roll: round4(roll.mid), cx: round4(quantile(cx, 0.5)), cy: round4(quantile(cy, 0.5)), size: round4(size), shapes };
}

/** 保存してあった較正を読む。形が違う・数が範囲の外なら null。表情は使う名前だけ残す。 */
export function calibFromUnknown(v: unknown): FaceCalib | null {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  const within = (k: string, lo: number, hi: number): number | null => { const x = o[k]; return typeof x === 'number' && x >= lo && x <= hi ? x : null; };
  const yaw = within('yaw', -180, 180); const pitch = within('pitch', -90, 90); const roll = within('roll', -180, 180);
  const cx = within('cx', -1, 2); const cy = within('cy', -1, 2); const size = within('size', 0.01, 3);
  if (o.version !== 1 || yaw === null || pitch === null || roll === null || cx === null || cy === null || size === null) return null;
  if (typeof o.shapes !== 'object' || o.shapes === null || Array.isArray(o.shapes)) return null;
  const from = o.shapes as Record<string, unknown>; const shapes: Record<string, number> = {};
  for (const n of USED) {
    if (!Object.hasOwn(from, n)) continue;
    const x = from[n];
    if (typeof x !== 'number' || !(x >= 0 && x <= 1)) return null;
    shapes[n] = x;
  }
  return { version: 1, yaw, pitch, roll, cx, cy, size, shapes };
}
