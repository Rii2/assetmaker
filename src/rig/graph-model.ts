// 数値の欄（ui-inspector.ts）とグラフ（ui-graph.ts）の計算。DOM を触らない・引数を書き換えない（試験 tests/rig-graph.test.ts）。
// 仕様 docs/assetmaker/pro-ui-spec.md §4。画面の数 ⇔ 中の数の写しは、下の VALUES の 1 か所だけに書く。
// キーを打つ・動かす・変わり方を変えるのは key-ops.ts・key-rows.ts を通す（繰り返しの継ぎ目・補間の引き継ぎは、そちらの決まり）。
import { sampleKeys } from './anim.ts';
import { cleanCurve, CURVE_PRESETS, CURVE_Y_MAX, CURVE_Y_MIN, curveOfEase, nearEase, sameCurve } from './curve.ts';
import { boneDef, isFaceControl, mouthName, variantTag } from './family.ts';
import { moveRefs, setEaseRefs } from './key-ops.ts';
import { closeRows, EPS_T, fixOf, hitsOf, isSmooth, openRows, refOf, restOf, rowId, writeAt } from './key-rows.ts';
import type { Hit, RowAt } from './key-rows.ts';
import { sameWant } from './key-split.ts';
import { MOTION_MAX_KEYS, snapMotionTime } from './motion-edit.ts';
import { swapLabel, Z_LIMIT } from './slot-keys.ts';
import { grabKind } from './pose-edit.ts';
import type { AnyRef } from './pose-types.ts';
import type { BoneProp, Ease, EaseCurve, Key, RigAnimation, SlotContent, SlotWant } from './types.ts';

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

// ---- 値の写し ---------------------------------------------------------------------------------

/** 数で直せる項目: 骨の 5 つと、絵の透明度・描く順の足し分。 */
export type ValueKind = BoneProp | 'alpha' | 'z';
export interface ValueSpec {
  readonly label: string;
  readonly unit: string;
  /** 画面の数 = 中の数 × scale。 */
  readonly scale: number;
  /** 画面の数の範囲。 */
  readonly min: number;
  readonly max: number;
  /** 画面の数の小数の桁（少なくとも・多くても）。 */
  readonly digits: readonly [number, number];
}
const pct = (label: string, min: number, max: number, few: number): ValueSpec => ({ label, unit: '%', scale: 100, min, max, digits: [few, 2] });
/** 角度は度・ずれは体の大きさに対する %・大きさと透明度は %。 */
export const VALUES: Readonly<Record<ValueKind, ValueSpec>> = {
  rot: { label: '回す', unit: '°', scale: 1, min: -3600, max: 3600, digits: [1, 2] },
  tx: pct('横', -1000, 1000, 1), ty: pct('縦', -1000, 1000, 1),
  sx: pct('幅', 1, 1000, 0), sy: pct('高さ', 1, 1000, 0),
  alpha: pct('透明度', 0, 100, 0),
  z: { label: '描く順', unit: '', scale: 1, min: -Z_LIMIT, max: Z_LIMIT, digits: [0, 0] },
};
/** グラフに出せる項目（見出しの順）。 */
export const GRAPH_KINDS: readonly BoneProp[] = ['rot', 'tx', 'ty', 'sx', 'sy'];

const round2 = (v: number): number => Math.round(v * 100) / 100 || 0;
/** 中の数 → 画面の数（小数 2 桁まで）。 */
export const shownOf = (kind: ValueKind, v: number): number => round2(v * VALUES[kind].scale);
/** 画面の数 → 中の数。範囲に収め、小数 2 桁に丸めてから写すので、入れた数がそのまま読み戻せる。 */
export const innerOf = (kind: ValueKind, shown: number): number => round2(clamp(shown, VALUES[kind].min, VALUES[kind].max)) / VALUES[kind].scale;

/** 数の字（小数は few 桁まで残し、多くても many 桁）。-0 は 0。 */
export function fmtNum(v: number, few: number, many: number): string {
  let s = (Number.isFinite(v) ? v : 0).toFixed(many);
  if (many > few) {
    const dot = s.indexOf('.');
    let end = s.length;
    while (end > dot + 1 + few && s[end - 1] === '0') end--;
    s = s.slice(0, s[end - 1] === '.' ? end - 1 : end);
  }
  return /^-0(\.0*)?$/.test(s) ? s.slice(1) : s;
}
/** 画面に出す字（単位なし）。 */
export const fmtValue = (kind: ValueKind, v: number): string => fmtNum(shownOf(kind, v), VALUES[kind].digits[0], VALUES[kind].digits[1]);
export const withUnit = (kind: ValueKind, v: number): string => fmtValue(kind, v) + VALUES[kind].unit;

/**
 * 打った字 → 数。全角の数字・いろいろな横棒（−・‐・ー）・全角の小数点・後ろの単位（°・度・%・倍）・空白を受ける。
 * 空と、数でない字が混ざった物は null（画面は元の値へ戻す）。
 */
export function parseNum(text: string): number | null {
  const s = text.normalize('NFKC').replace(/[\u2010-\u2015\u2212\u30fc\u2796]/g, '-').replaceAll('。', '.').replace(/\s+/g, '').replace(/[°度%倍]+$/, '');
  return /^[+-]?(\d+\.?\d*|\.\d+)$/.test(s) ? Number(s) : null;
}

// ---- 今の時刻のキー ------------------------------------------------------------------------------

export const boneRow = (bone: string, prop: BoneProp): RowAt => ({ kind: 'bone', bone, prop });

/** 1 項目だけ、時刻 t（吸着する）に中の値 v のキーを打つ。何も変わらない時は a のまま返す（空の 1 手を積まない）。 */
export function putValue(a: RigAnimation, at: RowAt, t: number, v: number): RigAnimation {
  if (!isSmooth(at) || !Number.isFinite(v)) return a;
  const rows = openRows(a), id = rowId(at), old = (rows.get(id)?.keys ?? []) as readonly Key[];
  const next = writeAt(a, old, snapMotionTime(a, t), fixOf(at)(v));
  const same = next.length === old.length && next.every((k, i) => k.t === old[i].t && k.v === old[i].v && k.ease === old[i].ease && sameCurve(k.curve, old[i].curve));
  if (same || next.length > MOTION_MAX_KEYS) return a;
  rows.set(id, { at, keys: next });
  return closeRows(a, rows);
}

/** 骨の、時刻 t にあるキーの全部（項目ごと）。 */
export function boneRefsAt(a: RigAnimation, bone: string, t: number): AnyRef[] {
  const out: AnyRef[] = [];
  for (const { at, keys } of openRows(a).values()) {
    if (at.kind === 'bone' && at.bone === bone) for (const k of keys) if (Math.abs(k.t - t) <= EPS_T) out.push(refOf(at, k, keys));
  }
  return out;
}

/** その骨で使う項目。顔のつまみは、ずらすだけ（まぶたは縦だけ・-100〜100 %）。 */
export function propsOf(bone: string): readonly BoneProp[] {
  return !isFaceControl(bone) ? GRAPH_KINDS : bone === 'lidL' || bone === 'lidR' ? ['ty'] : ['tx', 'ty'];
}
/** その関節をステージで引いた時に、代わりに動く骨（根元の側から）。手と足は上の 2 本・ひじ・ひざ・胸・首・頭は 1 つ根元の骨が回る・腰は全身（root）がずれる。引いても自分が動く物・引けない物は空。 */
export function pulledBones(bone: string): string[] {
  const kind = grabKind(bone), up = boneDef(bone)?.parent, top = up && boneDef(up)?.parent;
  return !up || kind === 'none' ? [] : kind === 'ik' && top ? [top, up] : [up];
}
/** 骨の今の姿勢を、時刻 t に固める: 動いている項目の全部（1 つも無ければ「回す」・顔のつまみは使う項目）に、今の値のキーを打つ。 */
export function keyBone(a: RigAnimation, bone: string, t: number, value: (prop: BoneProp) => number): RigAnimation {
  const props = GRAPH_KINDS.filter((p) => a.tracks.some((tr) => tr.bone === bone && tr.prop === p && tr.keys.length > 0));
  return (props.length ? props : isFaceControl(bone) ? propsOf(bone) : ['rot' as const]).reduce((x, p) => putValue(x, boneRow(bone, p), t, value(p)), a);
}

// ---- 変わり方（このキーから次まで）----------------------------------------------------------------

export const EASE_CHOICES: readonly { readonly id: Ease; readonly label: string }[] = [
  { id: 'inOut', label: 'なめらか' }, { id: 'linear', label: '一定' }, { id: 'in', label: 'だんだん速く' }, { id: 'out', label: 'だんだん遅く' }, { id: 'step', label: '止めて切り替え' },
];

const hasNext = (h: Hit): boolean => h.i < h.row.keys.length - 1;
const refOfHit = (h: Hit): AnyRef => refOf(h.row.at, h.row.keys[h.i], h.row.keys);

/** 変わり方を掛ける相手。picked = 選んでいるキーから決めた（refs が空なら、選んだ物に変わり方が無い = 差し替え・描く順・合図だけ）。 */
export interface EaseTargets { readonly refs: readonly AnyRef[]; readonly picked: boolean }
/** 選んでいるキー（変わり方のある物）の全部。1 つも選んでいなければ、骨 bone の、時刻 t までの最後のキー（後ろに次のキーがある物）。 */
export function easeTargets(a: RigAnimation, picked: readonly AnyRef[], bone: string | null, t: number): EaseTargets {
  const rows = openRows(a), now = hitsOf(rows, picked);
  if (now.length) return { refs: now.filter((h) => isSmooth(h.row.at)).map(refOfHit), picked: true };
  const last: Hit[] = [];
  for (const [id, row] of rows) {
    if (row.at.kind !== 'bone' || row.at.bone !== bone) continue;
    let i = -1;
    while (i + 2 < row.keys.length && row.keys[i + 1].t <= t + EPS_T) i++; // 最後のキーには「次」が無いので、その手前で止める
    if (i >= 0) last.push({ id, row, i });
  }
  const at = Math.max(...last.map((h) => h.row.keys[h.i].t));
  return { refs: last.filter((h) => Math.abs(h.row.keys[h.i].t - at) <= EPS_T).map(refOfHit), picked: false };
}

export interface EaseState {
  /** 全部が同じ「前からの変わり方」なら、それ。 */
  readonly ease: Ease | null;
  /** 全部が同じ「自由な曲線」なら、それ。 */
  readonly curve: EaseCurve | null;
  /** 箱に描く形（ばらばらな時は 1 つ目の物・全部が「止めて切り替え」の時だけ null）。 */
  readonly shape: EaseCurve | null;
  readonly label: string;
}
/** 相手の今の変わり方。次のキーの無い物は、変わり方が効かないので見ない（それだけの時は見る）。 */
export function easeStateOf(a: RigAnimation, refs: readonly AnyRef[]): EaseState | null {
  const hits = hitsOf(openRows(a), refs).filter((h) => isSmooth(h.row.at));
  if (!hits.length) return null;
  const live = hits.filter(hasNext), list = (live.length ? live : hits).map((h) => h.row.keys[h.i] as Key);
  const k0 = list[0], ease = k0.curve ? null : k0.ease ?? 'inOut';
  if (!list.every((k) => sameCurve(k.curve, k0.curve) && (!!k.curve || (k.ease ?? 'inOut') === ease))) {
    const bent = list.find((k) => k.curve || k.ease !== 'step');
    return { ease: null, curve: null, shape: bent ? bent.curve ?? curveOfEase(bent.ease ?? 'inOut') : null, label: 'いろいろ' };
  }
  if (ease) return { ease, curve: null, shape: curveOfEase(ease), label: EASE_CHOICES.find((e) => e.id === ease)!.label };
  const curve = k0.curve!;
  return { ease: null, curve, shape: curve, label: CURVE_PRESETS.find((p) => sameCurve(p.curve, curve))?.name ?? '自由な曲線' };
}

/** 曲線が、前からの変わり方のどれかと同じ形なら、それ（曲線を持たせずに済む）。 */
export function easeLike(c: EaseCurve): Ease | null {
  return (['inOut', 'linear', 'in', 'out'] as const).find((e) => curveOfEase(e)!.every((x, i) => Math.abs(x - c[i]) <= 0.0015)) ?? null;
}
/** 相手の全部に、同じ曲線を掛ける。 */
export function bendRefs(a: RigAnimation, refs: readonly AnyRef[], curve: EaseCurve): RigAnimation {
  const c = cleanCurve(curve);
  if (!c) return a;
  const plain = easeLike(c);
  return plain ? setEaseRefs(a, refs, plain) : setEaseRefs(a, refs, nearEase(c), c);
}

// ---- 曲線の取っ手 --------------------------------------------------------------------------------

/** (ax, ay) から見た (x, y) の向きを、45 度ごとにそろえる（長さは、その向きへ写した分）。 */
export function snap45(ax: number, ay: number, x: number, y: number): [number, number] {
  const dx = x - ax, dy = y - ay;
  const g = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * (Math.PI / 4), len = dx * Math.cos(g) + dy * Math.sin(g);
  return [ax + Math.round(Math.cos(g) * len * 1e9) / 1e9, ay + Math.round(Math.sin(g) * len * 1e9) / 1e9];
}
/** 曲線の取っ手 which（1 = 出る側・2 = 着く側）を (x, y) へ動かした物。x は 0〜1・y は -1〜2 で止まる。 */
export function moveHandle(c: EaseCurve, which: 1 | 2, x: number, y: number): EaseCurve {
  const p = [clamp(x, 0, 1), clamp(y, CURVE_Y_MIN, CURVE_Y_MAX)];
  return cleanCurve(which === 1 ? [p[0], p[1], c[2], c[3]] : [c[0], c[1], p[0], p[1]]) ?? c;
}

export interface Handles { readonly c: EaseCurve; readonly at: readonly [{ t: number; v: number }, { t: number; v: number }] }
/** キー k0 → k1 の間の、2 つの取っ手の場所（時刻と中の値）。「止めて切り替え」は null。 */
export function handlesOf(k0: Key, k1: Key): Handles | null {
  const c = k0.curve ?? curveOfEase(k0.ease ?? 'inOut');
  if (!c) return null;
  const at = (x: number, y: number): { t: number; v: number } => ({ t: k0.t + (k1.t - k0.t) * x, v: k0.v + (k1.v - k0.v) * y });
  return { c, at: [at(c[0], c[1]), at(c[2], c[3])] };
}
/** グラフの取っ手を (t, v) へ引いた時の曲線。前後の値が同じ所では、縦に引いても形が決まらないので、横だけ変える。 */
export function bendTo(k0: Key, k1: Key, c: EaseCurve, which: 1 | 2, t: number, v: number): EaseCurve {
  const dt = k1.t - k0.t, dv = k1.v - k0.v, j = which === 1 ? 0 : 2;
  return moveHandle(c, which, dt > 0 ? (t - k0.t) / dt : c[j], Math.abs(dv) > 1e-9 ? (v - k0.v) / dv : c[j + 1]);
}

/** 1 つの曲線が通る値の下と上（0 → 1 の割合。ため・行き過ぎの分だけ 0〜1 の外へ出る）。 */
export function curveSpan(c: EaseCurve): [number, number] {
  const [, p, , q] = c;
  let lo = 0, hi = 1;
  const a = 3 * (1 + 3 * p - 3 * q), b = 6 * (q - 2 * p), k = 3 * p;
  const roots = Math.abs(a) < 1e-12 ? (Math.abs(b) < 1e-12 ? [] : [-k / b]) : b * b - 4 * a * k < 0 ? [] : [-1, 1].map((s) => (-b + s * Math.sqrt(b * b - 4 * a * k)) / (2 * a));
  for (const s of roots) if (s > 0 && s < 1) { const y = (((1 + 3 * p - 3 * q) * s + 3 * q - 6 * p) * s + 3 * p) * s; lo = Math.min(lo, y); hi = Math.max(hi, y); }
  return [lo, hi];
}

// ---- 縦の幅と目盛り ------------------------------------------------------------------------------

/** 縦の幅のいちばん小さい所（画面の数）。動かない線を、画面いっぱいのぎざぎざに見せない。 */
const LEAST: Readonly<Record<BoneProp, number>> = { rot: 10, tx: 4, ty: 4, sx: 10, sy: 10 };

export interface ValueAxis {
  /** 見えている下と上（中の値）。 */
  readonly lo: number;
  readonly hi: number;
  /** 3〜5 本。rest = 基準の値（回す・ずれは 0・大きさは 100 %）の線。 */
  readonly ticks: readonly { readonly v: number; readonly label: string; readonly rest: boolean }[];
}
/**
 * 中の値 lo〜hi が入る縦の幅と、画面の数で切りのよい目盛り（目盛りが必ず 3〜5 本になるように、少し広げることがある）。
 * 広げる分は上下に半分ずつ。keep を渡すと、その端は動かさずに反対の側へ広げる（端で引いている点が、指の所から離れないように）。
 */
export function axisOf(kind: BoneProp, lo: number, hi: number, keep: 'lo' | 'hi' | null = null): ValueAxis {
  const k = VALUES[kind].scale, mid = ((lo + hi) / 2) * k;
  let span = Math.max((hi - lo) * k, LEAST[kind]);
  const e = 10 ** Math.floor(Math.log10(span) + 1e-9), m = span / e;
  const step = (m < 2.5 - 1e-6 ? 0.5 : m < 5 - 1e-6 ? 1 : 2) * e;
  span = Math.max(span, step * 3);
  const from = keep === 'lo' ? lo * k : keep === 'hi' ? hi * k - span : mid - span / 2, to = from + span, few = Math.max(0, -Math.floor(Math.log10(step) + 1e-9));
  const ticks: { v: number; label: string; rest: boolean }[] = [], rest = restOf(boneRow('hip', kind)) * k;
  for (let n = Math.ceil(from / step - 1e-7); n * step <= to + step * 1e-7; n++) {
    const shown = Math.round(n * step * 1e6) / 1e6 || 0;
    ticks.push({ v: shown / k, label: fmtNum(shown, few, few) + VALUES[kind].unit, rest: Math.abs(shown - rest) < 1e-6 });
  }
  return { lo: from / k, hi: to / k, ticks };
}
/**
 * 見えている時刻（from〜to 秒。省けば全部）の線と、そこに出る曲線の取っ手（行き過ぎの分だけ線の外に出る）が、上下に少し余して入る縦の幅。
 * 時間を拡大すると縦も寄るので、大きな動きの中の小さな動きも直せる。キーが無ければ、基準の値のまわり。
 */
export function fitAxis(kind: BoneProp, keys: readonly Key[], from = -Infinity, to = Infinity): ValueAxis {
  const seen = (t: number): boolean => t >= from - EPS_T && t <= to + EPS_T;
  const vs = keys.length ? [from, to].filter(Number.isFinite).map((t) => sampleKeys(keys, t)) : [restOf(boneRow('hip', kind))];
  keys.forEach((k, i) => {
    if (seen(k.t)) vs.push(k.v);
    const next = keys[i + 1], hs = next && k.curve ? handlesOf(k, next) : null;
    if (!hs || next.t < from || k.t > to) return;
    for (const p of hs.at) if (seen(p.t)) vs.push(p.v);
    if (hs.at.every((p) => seen(p.t))) return; // 線は、両端と取っ手の囲みの中に収まる
    const a = Math.max(from, k.t), b = Math.min(to, next.t);
    for (let n = 1; n < 12; n++) vs.push(sampleKeys([k, next], a + ((b - a) * n) / 12));
  });
  const lo = Math.min(...vs), hi = Math.max(...vs), room = (hi - lo) * 0.12;
  return axisOf(kind, lo - room, hi + room);
}
export const yOf = (ax: ValueAxis, v: number, h: number): number => ((ax.hi - v) / (ax.hi - ax.lo)) * h;
export const vOf = (ax: ValueAxis, y: number, h: number): number => ax.hi - (y / h) * (ax.hi - ax.lo);
/**
 * 縦に引いた分の値 dv（幅 ax の縮尺で読んだ物）→ 足す値。lo〜hi（引いている物の、引き始めの下と上）が幅の外へ出た分は、だんだん速くする（外は画面が狭く、そのままの縮尺では遠い値に届かない）。
 * 指の場所だけで決まり、途中の道すじに寄らない。行き過ぎても、指を戻せば元の値に戻る。
 */
export function reach(ax: ValueAxis, lo: number, hi: number, dv: number): number {
  const span = ax.hi - ax.lo, room = Math.max(0, dv > 0 ? ax.hi - hi : lo - ax.lo), over = Math.abs(dv) - room;
  return over > 0 ? Math.sign(dv) * (room + span * Math.expm1(over / span)) : dv;
}

// ---- 線と点 --------------------------------------------------------------------------------------

const px = (n: number): string => String(Math.round(n * 100) / 100 || 0);
/** 線の形（SVG の path）。どの変わり方も 3 次の曲線なので、折れ線にせず、正確な形のまま描ける。最初のキーの前と最後のキーの後は平ら。 */
export function linePath(keys: readonly Key[], x: (t: number) => number, y: (v: number) => number, from: number, to: number): string {
  if (!keys.length) return '';
  const first = keys[0], last = keys[keys.length - 1];
  let d = `M${px(x(Math.min(from, first.t)))} ${px(y(first.v))}H${px(x(first.t))}`;
  for (let i = 0; i + 1 < keys.length; i++) {
    const a = keys[i], b = keys[i + 1], hs = handlesOf(a, b);
    if (hs) d += `C${hs.at.map((p) => `${px(x(p.t))} ${px(y(p.v))}`).join(' ')} ${px(x(b.t))} ${px(y(b.v))}`;
    else d += `H${px(x(b.t))}V${px(y(b.v))}`;
  }
  return d + (to > last.t ? `H${px(x(to))}` : '');
}

/** グラフの点 1 つ（キー）。x・y は画素。 */
export interface GraphPoint { readonly id: string; readonly ref: AnyRef; readonly kind: BoneProp; readonly t: number; readonly v: number; readonly x: number; readonly y: number }
/** (x, y) にいちばん近い点（tol 画素まで）。重なっている時は、選んでいる物（on）が先・その次は後ろの物（手前に描いた物）。 */
export function hitPoint(points: readonly GraphPoint[], x: number, y: number, tol: number, on: ReadonlySet<string>): GraphPoint | null {
  let best: GraphPoint | null = null, least = tol;
  for (const p of points) {
    const d = Math.hypot(p.x - x, p.y - y) - (on.has(p.id) ? 0.5 : 0);
    if (d <= least) { least = d; best = p; }
  }
  return best;
}
/** 四角の中の点。 */
export const pointsIn = (points: readonly GraphPoint[], x0: number, y0: number, x1: number, y1: number): GraphPoint[] =>
  points.filter((p) => p.x >= Math.min(x0, x1) && p.x <= Math.max(x0, x1) && p.y >= Math.min(y0, y1) && p.y <= Math.max(y0, y1));

/**
 * 点を引く: refs のうち項目 kind の物の値に dv（中の数）を足し、全部の時刻を dt（吸着した秒）だけずらす。値は画面の数で小数 1 桁にそろえ、limits（あれば）で止める。
 * 時刻の端・繰り返しの継ぎ目（0 と長さは 1 組・動かない）は key-ops.ts の決まり。refs は動いた後の指し方・返す dt は本当に動いた秒。
 */
export function dragKeys(a: RigAnimation, refs: readonly AnyRef[], kind: BoneProp, dt: number, dv: number, limits: readonly [number, number] | null): { anim: RigAnimation; refs: AnyRef[]; dt: number } {
  const spec = VALUES[kind];
  let out = a;
  if (dv !== 0) {
    for (const { row, i } of hitsOf(openRows(a), refs)) {
      if (row.at.kind !== 'bone' || row.at.prop !== kind) continue;
      const k = row.keys[i] as Key, v = clamp(Math.round((k.v + dv) * spec.scale * 10) / 10, spec.min, spec.max) / spec.scale;
      out = putValue(out, row.at, k.t, limits ? clamp(v, limits[0], limits[1]) : v);
    }
  }
  return moveRefs(out, refs, dt);
}

// ---- 絵の選び方 ----------------------------------------------------------------------------------

/** by = 何で選ぶか: 口の形・絵の名前（画面で見出しを分ける。「あ」の形と「あ」という名前の絵が並ぶことがあるので）。 */
export interface SwapChoice { readonly label: string; readonly want: SlotWant; readonly by?: 'shape' | 'name' }
const AS_IS: SwapChoice = { label: 'そのまま', want: { tag: null } };
/** 差し替えの欄に出す選び方: そのまま・（口）あいうえお と閉じ・（ほか）閉じと開き・絵の名前（2 枚以上ある時）・出さない。cur が一覧に無い指し方（「あ（小）」など）なら、それも足す。 */
export function swapChoices(slotId: string, content: SlotContent | undefined, cur: SlotWant | null): SwapChoice[] {
  const names = [...new Set((content?.variants ?? []).map((v) => v.name))];
  const out: SwapChoice[] = [AS_IS];
  if (slotId === 'mouth' && names.some((n) => mouthName(n).shape !== null || variantTag(n) !== null)) {
    for (const shape of ['a', 'i', 'u', 'e', 'o', 'n'] as const) out.push({ label: swapLabel({ shape }), want: { tag: shape === 'n' ? 'closed' : 'open', shape }, by: 'shape' });
  } else {
    for (const tag of ['closed', 'open'] as const) if (names.some((n) => variantTag(n) === tag)) out.push({ label: swapLabel({ tag }), want: { tag } });
  }
  if (names.length > 1) for (const pick of names) out.push({ label: pick, want: { tag: null, pick }, by: 'name' });
  out.push({ label: swapLabel({ pick: null }), want: { tag: null, pick: null } });
  if (cur && !out.some((c) => sameWant(c.want, cur))) out.splice(1, 0, { label: swapLabel(cur), want: cur });
  return out;
}
