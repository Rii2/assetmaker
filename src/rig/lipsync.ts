// セリフの口パク（docs/assetmaker/more-contract.md §3・口の形は pro-contract.md §1.3）。声の時刻から「口」スロットのバリエーションを切り替える動きを作る。
// 絵は変えない。口の「開き」「閉じ」（名前に 開き/あ/open・閉じ/closed を含むバリエーション）や、口の形（あ・い・う・え・お）の絵を時刻で選ぶだけ。
import { mouthName, variantTag } from './family.ts';
import { newMotion } from './motion-edit.ts';
import { MOTION_MAX_SECONDS, MOTION_MIN_SECONDS } from './pose-types.ts';
import { MOUTH_SHAPES } from './types.ts';
import type { Attachment, BoneTrack, Key, MouthKey, MouthShape, RigAnimation, RigCharacter, RigFamily, RigView, SwapKey } from './types.ts';

export const MOUTH_SLOT = 'mouth';

export type { MouthKey } from './types.ts';

/** 口のスロットの準備: ok = 開きと閉じの両方がある。 */
export type MouthReadiness = 'ok' | 'no-mouth' | 'no-open' | 'no-closed';

/** 口の絵の役目: open = 開いた口（「開き」の印か、母音の形）・closed = 閉じた口・null = どちらでもない（いつもの口）。 */
function mouthRole(v: Attachment): 'open' | 'closed' | null {
  const { shape } = mouthName(v.name);
  return shape === 'n' ? 'closed' : shape || variantTag(v.name) === 'open' ? 'open' : null;
}

export function mouthReadiness(c: RigCharacter | null | undefined): MouthReadiness {
  // 下あごが別の絵なら、口の絵が 1 枚でも（無くても）あごで開け閉めできる
  if (c?.slots.jaw?.variants.length) return 'ok';
  const content = c?.slots[MOUTH_SLOT];
  if (!content || !content.variants.length) return 'no-mouth';
  const roles = content.variants.map(mouthRole);
  if (!roles.includes('open')) return 'no-open';
  // 閉じが無くても、印の無いバリエーション（いつもの口）で閉じの代わりになる
  return roles.every((r) => r === 'open') ? 'no-closed' : 'ok';
}

/**
 * 口のスロットに在る形（MOUTH_SHAPES の順）。n = 閉じの絵。閉じの絵が無くても、今出しているのが印も形も無い絵（「基本」など、いつもの口）で、
 * 母音の絵が在れば、その絵が閉じた口の代わりに出るので n も在ると見なす。
 */
export function mouthShapes(c: RigCharacter | null | undefined): MouthShape[] {
  const content = c?.slots[MOUTH_SLOT];
  if (!content) return [];
  const have = new Set(content.variants.map((v) => mouthName(v.name).shape));
  const now = content.variants[content.active];
  if (now && mouthRole(now) === null && MOUTH_SHAPES.some((s) => have.has(s))) have.add('n');
  return MOUTH_SHAPES.filter((s) => have.has(s));
}

/** 口の絵が 1 枚だけのキャラクターで、口の骨を伸ばして話しているように見せる倍率（いっぱいに開けた時）。 */
const STRETCH: Readonly<Record<MouthShape, readonly [number, number]>> = { a: [0.95, 1.9], i: [1.15, 1.15], u: [0.7, 1.25], e: [1.1, 1.5], o: [0.8, 1.6], n: [1, 1] };
const STRETCH_PLAIN: readonly [number, number] = [0.92, 1.7];
/** 口の骨の伸ばし方。shape が無ければ、ただの「開き」。level（0〜1）で、伸ばさない 1 との間を混ぜる。 */
export function mouthStretch(shape: MouthShape | undefined, level: number): { sx: number; sy: number } {
  const [x, y] = (shape ? STRETCH[shape] : undefined) ?? STRETCH_PLAIN;
  const k = level < 1 ? Math.max(0, level) : 1;
  return k === 1 ? { sx: x, sy: y } : { sx: 1 + (x - 1) * k, sy: 1 + (y - 1) * k };
}

export const MOUTH_READINESS_TEXT: Record<Exclude<MouthReadiness, 'ok'>, string> = {
  'no-mouth': '「口」のパーツがありません。② で口のパーツを入れると、セリフに合わせて開け閉めします',
  'no-open': '口の「開き」のバリエーションがありません。口に名前が「開き」「あ」「open」の絵を足すと動きます（動きは作れます）',
  'no-closed': '口の「閉じ」のバリエーションがありません。名前が「閉じ」の絵を足すと、閉じた所がはっきりします',
};

/** 下あごの開く角度（度）と、正面・斜めで下がる量（腰 → 首の長さの比）。 */
export const JAW_OPEN_DEG = 14;
export const JAW_OPEN_TY = 0.035;
/** 開く・閉じるのにかける時間（秒）。 */
const RAMP = 0.05;
/** 口の印ごとの値 of(印) へ、RAMP 秒で移るキーの列。始まりは rest。ずっと rest なら空。 */
function rampKeys(tags: readonly SwapKey[], duration: number, rest: number, of: (g: SwapKey) => number): Key[] {
  const keys: Key[] = [];
  const put = (t: number, v: number): void => {
    const time = Math.min(duration, Math.max(0, t));
    const last = keys[keys.length - 1];
    if (last && time <= last.t + 1e-6) { last.v = v; return; }
    keys.push({ t: time, v, ease: 'linear' });
  };
  let cur = rest;
  put(0, rest);
  for (const g of tags) {
    const next = of(g);
    if (next === cur) continue;
    // 声の終わりで閉じるときも、その直前まで開いたままにする
    const at = Math.max(0, Math.min(g.t, duration - RAMP));
    put(at, cur);
    put(at + RAMP, next);
    cur = next;
  }
  return keys.length < 2 ? [] : keys;
}
const track = (bone: string, prop: BoneTrack['prop'], keys: Key[]): BoneTrack[] => (keys.length ? [{ bone, prop, keys }] : []);

/** 口の開け閉めに合わせて下あごを動かす（開き具合を掛ける）。横向きは回す・正面と斜めは下げる。下あごの絵が無いキャラクターでは何も起きない。 */
function jawTrack(view: RigView, tags: readonly SwapKey[], duration: number): BoneTrack[] {
  const open = view === 'side' ? JAW_OPEN_DEG : JAW_OPEN_TY;
  return track('jaw', view === 'side' ? 'rot' : 'ty', rampKeys(tags, duration, 0, (g) => (g.tag === 'open' ? open * (g.level ?? 1) : 0)));
}
/** 口の絵が 1 枚だけのキャラクターの、口の骨の伸び縮み。 */
function mouthTracks(tags: readonly SwapKey[], duration: number): BoneTrack[] {
  const of = (axis: 'sx' | 'sy') => (g: SwapKey): number => (g.tag === 'open' ? mouthStretch(g.shape, g.level ?? 1)[axis] : 1);
  return [...track('mouth', 'sx', rampKeys(tags, duration, 1, of('sx'))), ...track('mouth', 'sy', rampKeys(tags, duration, 1, of('sy')))];
}

export interface LipSyncOptions {
  name: string; duration: number; mouth: readonly MouthKey[]; id?: string; family?: RigFamily;
  /** 話すキャラクター。口に「開き」も母音の絵も無ければ、口の骨を伸ばすトラックも足す（口の絵が 2 枚以上なら、mouth に口の形がある時だけ）。 */
  character?: RigCharacter | null;
}
/** セリフの動き。長さは声の長さ（上限 20 秒）・繰り返さない・口の印（あれば形と開き具合も）と下あごだけ。口の形の無い mouth なら、できる動きは前からと 1 バイトも変わらない（口の絵が 1 枚のキャラクターを渡した時だけは、ただの「開き」の伸びを足す）。 */
export function lipSyncMotion(view: RigView, o: LipSyncOptions): RigAnimation {
  const duration = Math.min(MOTION_MAX_SECONDS, Math.max(MOTION_MIN_SECONDS, o.duration));
  const m = newMotion(view, { name: o.name, duration, loop: false, id: o.id, family: o.family });
  const tags = o.mouth.filter((g) => g.t >= 0 && g.t <= duration)
    .map((g): SwapKey => (g.shape ? { t: g.t, tag: g.tag, shape: g.shape, ...(g.level !== undefined ? { level: g.level } : {}) } : { t: g.t, tag: g.tag }));
  const shaped = tags.some((g) => g.shape);
  const shut = (t: number): SwapKey => (shaped ? { t, tag: 'closed', shape: 'n' } : { t, tag: 'closed' });
  if (!tags.length || tags[0].t > 0) tags.unshift(shut(0));
  // 終わりは口を閉じる
  if (tags[tags.length - 1].tag !== 'closed') tags.push(shut(duration));
  const tracks = jawTrack(view, tags, duration);
  if (o.character && mouthReadiness(o.character) === 'no-open' && (shaped || o.character.slots[MOUTH_SLOT]!.variants.length === 1)) tracks.push(...mouthTracks(tags, duration));
  return { ...m, tracks, slotTracks: [{ slot: MOUTH_SLOT, tags }] };
}

/** セリフから動きの名前（先頭 12 文字・「セリフ: …」）。 */
export function lipSyncName(text: string): string {
  const t = text.replace(/\s+/g, ' ').trim();
  const head = [...t].slice(0, 12).join('');
  return `セリフ: ${head}${[...t].length > 12 ? '…' : ''}`;
}

/** WAV の保存名（ファイル名に使えない文字は _）。 */
export function voiceFileName(text: string): string {
  const head = [...text.replace(/\s+/g, ' ').trim()].slice(0, 20).join('').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_');
  return `${head || 'セリフ'}.wav`;
}
