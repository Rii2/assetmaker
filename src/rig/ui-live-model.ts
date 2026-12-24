// 「演じる」欄（ui-live.ts）の、画面の無い部分: 覚えておく設定・数え方・どのキーか・欄に出す文。仕様は docs/assetmaker/pro-ui-spec.md §5。
// DOM を触らない（Node で試験する）。文の中の | は、行を折ってよい所（ui-live-dom.ts の say が <wbr> にする）。
import { calibFromUnknown } from './live/map.ts';
import type { MouthFrom } from './live/source.ts';
import { LIVE_OPTIONS, LIVE_PARTS } from './live/types.ts';
import type { FaceCalib, LiveMouth, LiveOptions, LivePart } from './live/types.ts';
import { MOTION_MAX_SECONDS } from './pose-types.ts';
import { RIG_NAME_MAX } from './types.ts';
import type { MouthShape, RigAnimation } from './types.ts';

// ---- 覚えておく設定 -----------------------------------------------------------------------------

export type Grain = 'fine' | 'normal' | 'coarse';
/** 細かさ → 間引きの強さ（RecordOptions.thin）。 */
export const GRAINS: readonly { id: Grain; name: string; thin: number }[] = [
  { id: 'fine', name: '細かい', thin: 0.5 }, { id: 'normal', name: '標準', thin: 1 }, { id: 'coarse', name: '粗い', thin: 2 },
];
export const thinOf = (g: Grain): number => GRAINS.find((x) => x.id === g)!.thin;
/** 録る細かさ（1 秒のコマ数。キーの時刻の格子と同じ）。 */
export const LIVE_FPS = 24;

export type LiveBack = 'green' | 'blue' | 'white' | 'clear';
/** 配信用の窓の背景。緑と青は、配信ソフトの「クロマキー」が初めから抜く色。null = 塗らない。 */
export const BACKS: readonly { id: LiveBack; name: string; color: string | null }[] = [
  { id: 'green', name: '緑', color: '#00ff00' }, { id: 'blue', name: '青', color: '#0000ff' }, { id: 'white', name: '白', color: '#ffffff' }, { id: 'clear', name: '透明', color: null },
];

export interface LivePrefs {
  options: LiveOptions;
  /** 3 つ数えてから録る。 */
  count: boolean;
  grain: Grain;
  back: LiveBack;
  /** 前に使った機械の id（'' = ブラウザの既定）。 */
  camera: string; mic: string;
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const flag = (v: unknown, or: boolean): boolean => (typeof v === 'boolean' ? v : or);
const within = (v: unknown, lo: number, hi: number, or: number): number => (typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : or);
const oneOf = <T extends string>(v: unknown, list: readonly { id: T }[], or: T): T => (list.some((x) => x.id === v) ? v as T : or);
const idText = (v: unknown): string => (typeof v === 'string' && v.length <= 400 ? v : '');
const each = <T>(f: (id: LivePart) => T): Record<LivePart, T> => Object.fromEntries(LIVE_PARTS.map(({ id }) => [id, f(id)])) as Record<LivePart, T>;

/** 保存してあった設定を読む（読めない物は既定に戻す）。 */
export function cleanPrefs(v: unknown): LivePrefs {
  const o = isObj(v) ? v : {}; const p = isObj(o.options) ? o.options : {}; const parts = isObj(p.parts) ? p.parts : {}; const gain = isObj(p.gain) ? p.gain : {};
  return {
    options: {
      mirror: flag(p.mirror, LIVE_OPTIONS.mirror), smooth: within(p.smooth, 0, 1, LIVE_OPTIONS.smooth),
      parts: each((id) => flag(parts[id], LIVE_OPTIONS.parts[id])), gain: each((id) => within(gain[id], 0, 2, LIVE_OPTIONS.gain[id])),
    },
    count: flag(o.count, true), grain: oneOf(o.grain, GRAINS, 'normal'), back: oneOf(o.back, BACKS, 'green'), camera: idText(o.camera), mic: idText(o.mic),
  };
}

/** カメラごとに覚えた正面（id → 較正）。並びは、覚えたのが古い順。 */
export type Calibs = Readonly<Record<string, FaceCalib>>;
const CALIB_MAX = 8;
const newest = (list: readonly (readonly [string, FaceCalib])[]): Calibs => Object.fromEntries(list.slice(-CALIB_MAX));
export function calibsFromUnknown(v: unknown): Calibs {
  if (!isObj(v)) return {};
  return newest(Object.entries(v).flatMap(([id, x]) => { const c = calibFromUnknown(x); return c && idText(id) === id ? [[id, c] as const] : []; }));
}
export const withCalib = (all: Calibs, id: string, c: FaceCalib): Calibs => newest([...Object.entries(all).filter(([k]) => k !== id), [id, c]]);
/** いちばん新しく覚えた正面（撮った動画に使う）。無ければ null。 */
export const lastCalib = (all: Calibs): FaceCalib | null => Object.values(all).at(-1) ?? null;

const PREFS_KEY = 'assetmaker.live.prefs';
const CALIB_KEY = 'assetmaker.live.calib';
function read(key: string): unknown {
  try { const raw = localStorage.getItem(key); return raw ? JSON.parse(raw) : null; } catch { return null; }
}
function write(key: string, v: unknown): void {
  try { localStorage.setItem(key, JSON.stringify(v)); } catch { /* 覚えられないだけ。欄を開いている間は効く */ }
}
export const readPrefs = (): LivePrefs => cleanPrefs(read(PREFS_KEY));
export const savePrefs = (p: LivePrefs): void => write(PREFS_KEY, p);
export const readCalibs = (): Calibs => calibsFromUnknown(read(CALIB_KEY));
export const saveCalibs = (c: Calibs): void => write(CALIB_KEY, c);

// ---- 数え方と時間 --------------------------------------------------------------------------------

export const COUNT_SECONDS = 3;
/** 数え始めてから elapsed 秒の時に出す数（3・2・1）。0 = 数え終わった。 */
export const countAt = (elapsed: number): number => Math.max(0, Math.ceil(COUNT_SECONDS - elapsed - 1e-6));
/** 「2.4 / 20 秒」。 */
export const timeText = (seconds: number): string => `${(Math.floor(Math.min(MOTION_MAX_SECONDS, Math.max(0, seconds)) * 10 + 1e-6) / 10).toFixed(1)} / ${MOTION_MAX_SECONDS} 秒`;

// ---- 名前 --------------------------------------------------------------------------------------

/** 番号つきの名前。使っている名前と重なれば、番号を進める。 */
export function takeName(names: Iterable<string>, stem = '演じた動き'): string {
  const used = new Set(names); let n = 1;
  while (used.has(`${stem} ${n}`)) n++;
  return `${stem} ${n}`;
}
/** プリセットを複製して重ねた時の名前（「歩き（演技）」・重なれば「歩き（演技 2）」）。長い名前は、前を切る。 */
export function overName(base: string, names: Iterable<string>): string {
  const used = new Set(names);
  for (let n = 1; ; n++) {
    const tail = n === 1 ? '（演技）' : `（演技 ${n}）`; const name = base.slice(0, RIG_NAME_MAX - tail.length) + tail;
    if (!used.has(name)) return name;
  }
}

// ---- キー --------------------------------------------------------------------------------------

type KeyLike = Pick<KeyboardEvent, 'key' | 'code' | 'isComposing'>;
/** 日本語入力が受け取った打鍵（key は Process や仮名になる）。キーの場所（code）で見る。 */
const byPlace = (e: KeyLike): boolean => e.isComposing || e.key === 'Process' || /^[^\x00-\x7f]$/u.test(e.key);
/** どの字のキーか（小文字の a〜z）。字のキーでなければ ''。 */
export function letterOf(e: KeyLike): string {
  if (byPlace(e)) return /^Key([A-Z])$/.exec(e.code)?.[1].toLowerCase() ?? '';
  return /^[a-z]$/i.test(e.key) ? e.key.toLowerCase() : '';
}
export const isEscape = (e: KeyLike): boolean => e.key === 'Escape' || (byPlace(e) && e.code === 'Escape');

/** 押している間だけ効く物: 口の 5 つ・かしげ（q = 画面の左へ・w = 右へ）・目を閉じる。 */
export type Hold = 'a' | 'i' | 'u' | 'e' | 'o' | 'q' | 'w' | 'blink';
const HOLD_KEYS: ReadonlySet<string> = new Set(['a', 'i', 'u', 'e', 'o', 'q', 'w']);
export const isHoldKey = (letter: string): letter is Hold => HOLD_KEYS.has(letter);
export interface Holds {
  /** by = 押した物（キーの場所・画面のボタン）。同じ物を 2 か所から押したら、両方を離すまで効く。 */
  press(by: string, what: Hold): void;
  release(by: string): void;
  clear(): void;
  has(what: Hold): boolean;
  /** 口: 後から押した物が勝つ。離すと、まだ押している前の物に戻る。 */
  readonly mouth: MouthShape | null;
  /** かしげ（-1 = 左・1 = 右・両方なら 0）。 */
  readonly tilt: number;
}
export function createHolds(): Holds {
  const held = new Map<string, Hold>(); // 並びは押した順
  const has = (what: Hold): boolean => [...held.values()].includes(what);
  return {
    press(by, what) { held.delete(by); held.set(by, what); }, release(by) { held.delete(by); }, clear() { held.clear(); }, has,
    get mouth() { return ([...held.values()].filter((x) => x !== 'q' && x !== 'w' && x !== 'blink').at(-1) as MouthShape | undefined) ?? null; },
    get tilt() { return Number(has('w')) - Number(has('q')); },
  };
}

// ---- 欄に出す文 ----------------------------------------------------------------------------------

export const KANA: Readonly<Record<MouthShape, string>> = { a: 'あ', i: 'い', u: 'う', e: 'え', o: 'お', n: 'ん' };
export const isOpen = (m: LiveMouth): boolean => m.shape !== 'n' && m.level > 0;
const FROM: Readonly<Record<MouthFrom, string>> = { mic: 'マイク', manual: 'キー', camera: 'カメラ' };
/** どれが口を動かしているか。on = 口を動かす設定・hand = 「手で」を使っている（キーを押せば動く）。 */
export function mouthText(from: MouthFrom | null, m: LiveMouth, on: boolean, hand: boolean): string {
  if (!on) return '口は、|「動かす所と強さ」で|切ってあります';
  if (!from) return hand ? '口は、|A I U E O のキーか、|そのボタンで動きます' : '口を動かす物は、|まだありません';
  return `口は、|${FROM[from]}で動いています${isOpen(m) ? `「${KANA[m.shape]}」` : ''}`;
}

/** 大きさ（RMS・0〜1）→ 計器の長さ（0〜1）。-60 dB で 0・-10 dB で 1。 */
export const meterOf = (rms: number): number => (rms > 0 ? Math.min(1, Math.max(0, (20 * Math.log10(rms) + 60) / 50)) : 0);

/** 顔を読む係の返事がこれより長く来なければ、顔の有る無しは言わず、待っている事を出す（秒）。 */
const LATE = 3;
/**
 * カメラの様子。秒は、写した時刻ではなく、返事の届いた時刻で数える（1 枚を読むのに 1 秒かかる PC で、顔が在るのに「見えない」と出さない）。
 * heard = 最後の返事から（まだ 1 つも無ければ null）・gone = 顔の無い返事が続いた長さ（顔の在る返事が来れば null）・met = 1 度でも顔が写ったか。
 */
export function faceText(s: { heard: number | null; gone: number | null; met: boolean; rate: number }): string {
  if (s.heard !== null && s.heard >= LATE) return '顔を読む係の|返事を|待っています…';
  if (s.gone !== null && s.gone >= 1) return '顔が|見えません';
  if (s.heard === null || !s.met) return '顔を読む係を|起こしています…';
  return `${s.rate ? `${s.rate} 枚/秒|・` : ''}顔を|見ています`; // 開いてすぐは、まだ数えていない
}
/** 正面を覚えるのに要る、顔の見えたコマの数（calibrate と同じ）・集める長さと、顔の見えないままを待つ長さ（秒）。 */
const FRONT_FACES = 15; const FRONT_SECONDS = 1; const FRONT_GONE = 5;
/**
 * 正面を覚える時に、まだ集めるか。枚数に届くまでは、何秒でも続ける（1 枚を読むのに 1 秒かかる PC でも覚えられるように）。顔の見えないままなら、あきらめて理由を出す。
 * seconds = 集め始めてから・faces = 顔の見えたコマの数・gone = 顔の無い返事が続いた長さ（見えているか、返事がまだなら null）。
 */
export const frontMore = (s: { seconds: number; faces: number; gone: number | null }): boolean =>
  s.seconds < FRONT_SECONDS || (s.faces < FRONT_FACES && (s.gone === null || s.gone < FRONT_GONE));
/** 覚えている間の文。1 秒で足りなければ、あと何枚かを出す（止まって見えないように）。 */
export const frontText = (seconds: number, faces: number): string => (seconds < FRONT_SECONDS ? 'そのまま…' : `そのまま…|あと ${Math.max(0, FRONT_FACES - faces)} 枚`);

export const FACE_PRIVACY = '映像は、|この PC の外へ出ません。|保存もしません';
export const SOUND_PRIVACY = '音は、「録る」を押した時だけ、|手元に残ります';
export const FRONT_FIRST = '正面を向いて、|力を抜いて押してください';

/** 顔を読む係が使えない時の 1 行: 理由と、設定のしかたの在りか。code は FaceError の物。 */
export function faceSetupText(code: string, message: string): string {
  const where = code === 'ai_offline' ? '準備と起動' : code === 'unavailable' ? '顔を読む' : null;
  return where ? `${message.replace(/。$/, '')}。設定のしかたは、|ai-server/README.md の「${where}」に|あります` : message;
}

/** 録り終えた後の知らせ。 */
export interface MadeNote { name: string; seconds: number; sound: boolean; /** 重ねた時の、元の動きの名前。 */ over?: string }
export function madeText(m: MadeNote): string {
  const tail = `（${m.seconds.toFixed(1)} 秒${m.sound ? '・音つき' : ''}）`;
  if (m.over === undefined) return `「${m.name}」を|作りました|${tail}`;
  return m.over === m.name ? `「${m.name}」に|重ねました|${tail}` : `「${m.over}」に重ねて、|「${m.name}」を|作りました|${tail}`;
}

/** 動きを選ばずに開いた時の、「今の動き」の 2 つが選べない訳。 */
export const NO_BASE = '動きを選んでから開くと、|その上で演じたり、|重ねたりできます';
/** 「録った物」の下に出す、何が起きるか。base = 今の動き。 */
export function destText(over: boolean, base: Pick<RigAnimation, 'name' | 'builtin'> | null): string {
  if (!over || !base) return '自分の動きに、|1 つ足します';
  return base.builtin ? `「${base.name}」を複製して、|重ねます` : `「${base.name}」に|重ねます`;
}

export const NOTHING_TAKEN = '動きが録れませんでした。|録っている間に、|盤の上でマウスを動かすか、|キーを押してみてください';
export const NOTHING_IN_VIDEO = 'この動画からは、|顔の動きを読み取れませんでした。|顔が大きく写っている動画を|選んでください';
