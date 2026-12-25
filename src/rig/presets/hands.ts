// プリセットの動きの手の形。手のバリエーション（下の 7 つの名前の絵）を持つキャラクターでだけ、絵が替わる（無ければ今の絵のまま）。
// 動きごとの定義には書かず、この表を index.ts で 1 回だけ重ねる（正面・斜め・横）。人型だけ（動物はさわらない）。
// ゆるい = 力を抜いて下ろした手。キャラクターの既定の絵がこれの想定なので、手の動かない動き（待機・うなずき・顔の動きなど）は書かない。
import type { RigAnimation, SlotTrack, SwapKey } from '../types.ts';

export const HAND_SHAPES = ['グー', 'つかむ', 'パー', 'ゆるい', '指さし', 'そろえる', 'ピース'] as const;
export type HandShape = (typeof HAND_SHAPES)[number];

/** [秒, 形]。null = 指定を外す（今の絵へ戻る）。補間せず、次のキーまで続く。 */
export type HandKey = readonly [number, HandShape | null];
export interface Hands { readonly L?: readonly HandKey[]; readonly R?: readonly HandKey[] }

/** ずっと同じ形（繰り返す動きは、最初と最後が同じになる）。 */
const hold = (shape: HandShape): HandKey[] => [[0, shape]];
/** 1 回きり: 腕が動いている間（from〜to 秒）だけ。to は腕が基準へ戻り終わる時刻。 */
const span = (shape: HandShape, to: number, from = 0): HandKey[] => [[from, shape], [to, null]];
const two = (keys: readonly HandKey[]): Hands => ({ L: keys, R: keys });
const both = (shape: HandShape): Hands => two(hold(shape));
/** 力を放つ: ためはこぶし → 放つ瞬間から開く → 終わりに力を抜く。 */
const release = (at: number, end: number): Hands => two([[0, 'グー'], [at, 'パー'], [end, 'ゆるい']]);

/** 動きの id → 左右の手。L・R は骨の L・R（正面・斜め: L = 画面の左。横: L = 奥・R = 手前）。 */
export const PRESET_HANDS: Readonly<Record<string, Hands>> = {
  // ---- 正面・斜め（front.ts・battle.ts）----
  run: both('グー'),
  'quarter-run': both('グー'),
  jump: two(span('パー', 0.72)),
  attack: two(span('グー', 0.48)),
  hit: two(span('パー', 0.4)),
  down: two([[0.176, 'ゆるい']]),
  joy: both('グー'),
  wave: { R: hold('パー') },
  stance: both('グー'),
  punch: two(span('グー', 0.85)),
  kick: two(span('グー', 0.86)),
  dodge: two(span('パー', 0.74)),
  aim: both('つかむ'),
  shoot: both('つかむ'),
  charge: both('グー'),
  blast: release(0.54, 1.08),
  taunt: { L: hold('グー'), R: hold('そろえる') }, // 手前へ出して招くのは R・腰の手が L
  victory: both('グー'), // 上げた腕はほぼ伸ばし切って突き上げる形なので、ピースにしない
  knockback: both('パー'),
  // ---- 追加の動き（extra.ts）----
  crouch: both('グー'), // 腕はひざの上あたりへ垂らすだけで、床に手をつかない
  guard: both('グー'),
  cast: two(span('そろえる', 0.96)),
  cry: both('グー'),
  // ---- 演技・感情（act.ts）----
  talk: { R: hold('パー') },
  'talk-big': both('パー'),
  think: { R: hold('グー') }, // あごに添える手。指さしの絵は指先が顔へ向くので、こぶしにする
  point: { R: span('指さし', 1.36, 0.24) },
  shrug: two(span('パー', 1.32)),
  bow: two(span('そろえる', 1.6)),
  'arms-crossed': both('つかむ'),
  clap: both('そろえる'),
  beckon: { R: hold('そろえる') },
  laugh: both('ゆるい'),
  angry: both('グー'),
  surprise: two(span('パー', 1.1)),
  shy: both('ゆるい'),
  scared: both('パー'), // 腕は胸の前で、口もとへは寄せない

  // ---- 横（side.ts・side-more.ts・extra.ts）----
  'side-run': both('グー'),
  'side-jump': two(span('パー', 0.72)),
  'side-attack': two(span('グー', 0.48)),
  'side-hit': two(span('パー', 0.4)),
  'side-down': two([[0.16, 'ゆるい']]),
  'side-crouch': both('グー'),
  'side-talk': { R: hold('パー') },
  'side-point': { R: span('指さし', 1.4, 0.18) },
  'side-think': { R: hold('グー') },
  'side-bow': two(span('そろえる', 1.6)),
  'side-wave': { R: hold('パー') },
  'side-pick-up': { R: [[0, 'パー'], [0.68, 'つかむ'], [1.7, null]] },
  'side-joy': both('グー'),
  'side-laugh': both('ゆるい'),
  'side-angry': both('グー'),
  'side-cry': both('グー'),
  'side-surprise': two(span('パー', 1.05)),
  'side-scared': both('パー'),
  'side-stance': both('グー'),
  'side-punch': two(span('グー', 0.85)),
  'side-kick': two(span('グー', 0.86)),
  'side-guard': both('グー'),
  'side-dodge': two(span('パー', 0.72)),
  'side-aim': both('つかむ'),
  'side-shoot': both('つかむ'),
  'side-charge': both('グー'),
  'side-blast': release(0.52, 1.0),
  'side-victory': both('グー'),
  'side-knockback': both('パー'),
};

/** 奥（右）の前腕の、ひじの端まで線で閉じた絵の名前。ひじが体の上に来て、上腕が体の後ろに隠れる間だけ使う（この名前の絵が無ければ今の絵のまま）。 */
export const ELBOW_SHAPE = 'ひじを閉じる';
type ElbowKey = readonly [number, typeof ELBOW_SHAPE | null];
/** 動きの id → 奥の前腕（正面・斜め）。 */
export const PRESET_ELBOWS: Readonly<Record<string, readonly ElbowKey[]>> = {
  cry: [[0, ELBOW_SHAPE]],
  think: [[0, ELBOW_SHAPE]],
  shy: [[0, ELBOW_SHAPE]],
  taunt: [[0, ELBOW_SHAPE]],
  howl: [[0.6, ELBOW_SHAPE], [1.6, null]], // 手を口もとへ上げて、描く順が一番前の間
};

/**
 * 表の手の形とひじを重ねた写し（表に無い物・動物はそのまま）。同じスロットの行（描く順だけなど）があれば tags を足して 1 本にする。
 * 手の tags が元から在るスロットは、上書きしない。
 */
export function withHands(a: RigAnimation): RigAnimation {
  const hands = a.family === 'humanoid' ? PRESET_HANDS[a.id] : undefined;
  const elbow = a.family === 'humanoid' ? PRESET_ELBOWS[a.id] : undefined;
  if (!hands && !elbow) return a;
  const rows: SlotTrack[] = [...(a.slotTracks ?? [])];
  for (const [slot, keys] of [['handL', hands?.L], ['handR', hands?.R], ['armLowerR', elbow]] as const) {
    if (!keys || rows.some((r) => r.slot === slot && r.tags?.length)) continue;
    const tags = keys.map(([t, pick]): SwapKey => (pick === null ? { t, tag: null } : { t, tag: null, pick }));
    const i = rows.findIndex((r) => r.slot === slot);
    if (i >= 0) rows[i] = { ...rows[i], tags }; else rows.push({ slot, tags });
  }
  return { ...a, slotTracks: rows };
}
