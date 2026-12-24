/**
 * 11 動画（カットを組む動画スタジオ）の型。正本は docs/assetmaker/scene-contract.md。
 *
 * 時刻は秒。カットの中の物（キャラの動き・セリフ・効果音・カメラ）は「カットの頭から」、BGM だけ「全体の頭から」。
 * 場所は枠の比: x = 0（左端）〜1（右端）・y = 0（上端）〜1（下端）。大きさは枠の高さの比。縦横を変えても置き場所が保たれる。
 * どれも書き換えない（編集は edit.ts が新しい物を返す。変わらない部分は同じ物を共有する = 履歴が軽い）。
 */
import type { AutoMotion, Ease, MouthKey, RigAnimation, RigCharacter, RigFace, RigTemplate } from '../rig/types.ts';
import type { MouthOptions } from '../voice/types.ts';
import type { LightKind, LightLook, Relief } from '../light/types.ts';

export type { Ease, LightKind, MouthKey, Relief };

// ---- 上限 ----------------------------------------------------------------------------------

export const SCENE_MAX_CUTS = 200;
export const SCENE_MAX_ITEMS = 24;
export const SCENE_MAX_CAST = 24;
export const SCENE_MAX_IMAGES = 200;
export const SCENE_MAX_SOUNDS = 400;
export const SCENE_MAX_KEYS = 200;
export const SCENE_MAX_LINES = 100;
export const SCENE_MAX_CLIPS = 100;
export const SCENE_MAX_EFFECTS = 40;
/** 1 人の表情の段・衣装の切り替え（カットごと）と、全体の目印の上限。 */
export const SCENE_MAX_FACES = 100;
export const SCENE_MAX_SKIN_KEYS = 60;
export const SCENE_MAX_MARKERS = 200;
/** 1 つのセリフの口の印の上限。 */
export const SCENE_MAX_MOUTH = 4000;
/** 1 つのカットに置ける照明（一度に計算できる数と同じ）。 */
export const SCENE_MAX_LIGHTS = 8;
export const SCENE_NAME_MAX = 40;
export const SCENE_TEXT_MAX = 400;
/** カット 1 つの長さ（秒）。 */
export const CUT_MIN = 0.2;
export const CUT_MAX = 120;
/** 全体の長さの上限（秒）。 */
export const SCENE_MAX_SECONDS = 600;
/** 枠の 1 辺（画素・偶数）。 */
export const FRAME_MIN = 128;
export const FRAME_MAX = 3840;
export const SCENE_FPS: readonly number[] = [12, 24, 30, 60];
/** 音はどこでもこの速さ・左右 2 本。 */
export const AUDIO_RATE = 48000;

export interface FrameSize { id: string; name: string; w: number; h: number }
export const FRAME_SIZES: readonly FrameSize[] = [
  { id: 'v1080', name: '縦 9:16', w: 1080, h: 1920 },
  { id: 'h1080', name: '横 16:9', w: 1920, h: 1080 },
  { id: 'sq', name: '正方形', w: 1080, h: 1080 },
  { id: 'v45', name: '縦 4:5', w: 1080, h: 1350 },
];

// ---- 素材 ----------------------------------------------------------------------------------

/** 出演するキャラクター（10 アニメの写し。10 で直しても、「入れ替える」までは変わらない）。 */
export interface CastMember {
  readonly id: string;
  readonly name: string;
  readonly character: RigCharacter;
  readonly template: RigTemplate;
  /** 自分の動き（取り込んだ時の写し）。プリセットは名前だけで引けるので持たない。 */
  readonly motions: readonly RigAnimation[];
  /** この人の声（VOICEVOX 互換エンジンの話者と速さ）。 */
  readonly voice?: VoiceChoice;
  /** 立体感（照明のあるカットで使う）。無ければ標準。 */
  readonly relief?: Relief;
}
export interface VoiceChoice { readonly speaker: number; readonly speed: number }

export interface ImageAsset {
  readonly id: string;
  readonly name: string;
  readonly mime: string;
  /** 元のファイルのまま。 */
  readonly bytes: Uint8Array;
  readonly width: number;
  readonly height: number;
  /** 立体感。無ければ、透ける所のある絵は標準・ない絵（背景）は平ら。 */
  readonly relief?: Relief;
  /** 外で作ったノーマルマップ（ImageAsset.id）。あれば relief の代わりに使う。 */
  readonly normalId?: string;
}

export interface SoundAsset {
  readonly id: string;
  readonly name: string;
  readonly mime: string;
  readonly bytes: Uint8Array;
  readonly duration: number;
  /** セリフの声として作った物。 */
  readonly voice?: { readonly text: string; readonly speaker: number; readonly speed: number };
}

// ---- カットの中身 --------------------------------------------------------------------------

export type BackgroundKind = 'color' | 'gradient' | 'image' | 'none';
export interface Background {
  readonly kind: BackgroundKind;
  /** #rrggbb。gradient は上 → 下。 */
  readonly color: string;
  readonly color2: string;
  readonly imageId: string | null;
  /** cover = 枠を埋める（カメラが動いても端が出ない）・contain = 全体を見せる（余った所は color）。 */
  readonly fit: 'cover' | 'contain';
  /** 枠を埋める大きさからの倍率（1〜3）。 */
  readonly scale: number;
  /** 見せる位置（0〜1・0.5 = 中央）。 */
  readonly x: number;
  readonly y: number;
  /** 奥行き（0 = キャラと同じだけ動く・1 = ほとんど動かない）。 */
  readonly depth: number;
  /** ぼかし（枠の高さの比・0 = なし）。 */
  readonly blur: number;
}

/** 置き場所のキー。x・y は足もと（キャラ）か中心（絵）。size = 枠の高さに対する絵の高さ。 */
export interface PlaceKey {
  readonly t: number;
  readonly x: number;
  readonly y: number;
  readonly size: number;
  /** 度・時計回り。 */
  readonly rot: number;
  readonly alpha: number;
  /** 左右反転（次のキーまで続く。補間しない）。 */
  readonly flip: boolean;
  readonly ease?: Ease;
}

/** 動き 1 つ。次の動きが始まるまで続く。 */
export interface MotionClip {
  readonly id: string;
  /** プリセットか CastMember.motions の id。null = 基準の姿勢。 */
  readonly motionId: string | null;
  readonly start: number;
  readonly speed: number;
  /** 前の動きからなめらかに移る秒。 */
  readonly blend: number;
  /**
   * アニメから声つきで入れた動きだけに付く印（carry.ts）: 動きの口を、セリフの側へ写した区間（**動きの時刻**・秒・from ≤ t < to）と、その時の音量。
   * この区間では、動きの側の口（出す絵と、口の骨の開け閉めの伸び）を使わない = 口を動かすのはセリフだけ。区間の外と、印の無い動きは今までどおり。動きを別の物に替えたら外れる。
   */
  readonly spoken?: { readonly from: number; readonly to: number; readonly volume: number };
}

interface ItemBase {
  readonly id: string;
  readonly name: string;
  /** 奥行き（-0.5 = 手前・0 = 標準・1 = いちばん奥）。描く順とカメラの効き方を決める。 */
  readonly depth: number;
  readonly hidden: boolean;
  /** 時刻の昇順・1 つ以上。 */
  readonly keys: readonly PlaceKey[];
  /** 照明を受けない（光る看板・画面に貼る文字など）。 */
  readonly unlit?: boolean;
}
/**
 * 表情の段（docs/assetmaker/pro-contract.md §7）: 区間の間だけ、この顔にする。向き・視線・まぶた・まゆは動きの顔に足す（重なった区間は後ろの物が勝つ）。
 * mouth = セリフの無い間に出す口の絵の名前（バリエーション・無ければ今の口）。
 */
export interface FaceClip {
  readonly id: string;
  readonly name: string;
  /** 負 = 前のカットから続いている（分けたカット）。 */
  readonly start: number;
  /** null = 次の表情か、カットの終わりまで。 */
  readonly duration: number | null;
  readonly face: RigFace;
  readonly mouth?: string | null;
  /** 入りと終わりのなめらかさ（秒）。 */
  readonly fade: number;
}
/** 衣装の切り替え（その時刻から）。skinId = null は今の見た目。 */
export interface SkinKey { readonly t: number; readonly skinId: string | null }
export interface ActorItem extends ItemBase {
  readonly kind: 'actor';
  readonly castId: string;
  readonly skinId: string | null;
  /** start の昇順。 */
  readonly motions: readonly MotionClip[];
  readonly auto: AutoMotion;
  /** 足もとの影の濃さ（0〜1）。 */
  readonly shadow: number;
  /** 表情の段（start の昇順）。無ければ、今までと同じ。 */
  readonly faces?: readonly FaceClip[];
  /** 衣装の切り替え（時刻の昇順）。無い時・最初のキーより前は skinId。 */
  readonly skinKeys?: readonly SkinKey[];
}
export interface ImageItem extends ItemBase {
  readonly kind: 'image';
  readonly imageId: string;
  /** 流し続ける速さ（1 秒に絵の幅・高さの何倍か）。同じ絵を並べて、すき間なくつなぐ。 */
  readonly scroll?: { readonly x: number; readonly y: number; /** 分けたカットの続き: 前のカットで流れた秒。 */ readonly from?: number };
}
export type SceneItem = ActorItem | ImageItem;

/** カメラのキー。x・y = 枠の中央に来る所（0.5, 0.5 = 動かさない）。 */
export interface CameraKey {
  readonly t: number;
  readonly x: number;
  readonly y: number;
  readonly zoom: number;
  readonly rot: number;
  readonly ease?: Ease;
}
/** 揺れ。amp = 振れ幅（枠の高さの比）・freq = 1 秒の揺れの数。終わりに向けて弱まる。 */
export interface Shake { readonly id: string; readonly start: number; readonly duration: number; readonly amp: number; readonly freq: number }

/** 照明のキー。x・y = 枠の比（遠くの光では「来る向き」: 枠の中央から見た方角と、離れるほど横から）。level = 明るさ（1 = 標準）。 */
export interface LightKey { readonly t: number; readonly x: number; readonly y: number; readonly level: number; readonly ease?: Ease }
export interface SceneLight {
  readonly id: string;
  readonly name: string;
  readonly kind: LightKind;
  readonly color: string;
  /** 奥行き（置いた物と同じ目盛り）。物より小さければ前から、大きければ後ろから照らす。 */
  readonly depth: number;
  /** 届く広さ（枠の高さの比）。 */
  readonly radius: number;
  /** スポットの向き（度・90 = 下）と、広がり（度）。 */
  readonly angle: number;
  readonly cone: number;
  /** ゆらぎ（0〜1。ろうそく・ネオン）。 */
  readonly flicker: number;
  /** 光のにじみ（0〜1。光の玉が見える）。 */
  readonly glow: number;
  readonly off: boolean;
  /** 時刻の昇順・1 つ以上。 */
  readonly keys: readonly LightKey[];
  /** ゆらぎの並びを決める番号。 */
  readonly seed: number;
  /** 分けたカットの続き: ゆらぎの時刻のずれ（秒）。 */
  readonly from?: number;
}
/** カットの照明。無いカットは、これまでと同じ描き方（画素も同じ）。 */
export interface Lighting {
  readonly on: boolean;
  /** 周りの色と明るさ（1 = 絵の色のまま）。 */
  readonly ambient: string;
  readonly level: number;
  readonly look: LightLook;
  readonly gloss: number;
  readonly lights: readonly SceneLight[];
}

export type EffectKind = 'focus' | 'speed' | 'burst' | 'flash' | 'tone' | 'rain' | 'snow' | 'petals' | 'sparkle' | 'vignette' | 'bars';
/** 画面の効果（effects.ts）。画面に貼り付いていて、カメラでは動かない。 */
export interface Effect {
  readonly id: string;
  readonly kind: EffectKind;
  /** 負 = 前のカットから続いている（分けたカット）。 */
  readonly start: number;
  /** null = カットの終わりまで。 */
  readonly duration: number | null;
  /** 量・濃さ（0〜1）。 */
  readonly amount: number;
  readonly speed: number;
  /** 向き（度・0 = 右・90 = 下）。 */
  readonly angle: number;
  /** 中心（枠の比）。 */
  readonly x: number;
  readonly y: number;
  readonly color: string;
  /** 線や粒の並びを決める番号（カットを分けても同じ並びで続く）。 */
  readonly seed: number;
  /** back = 背景とキャラの間・front = キャラの手前（字幕よりは奥）。 */
  readonly layer: 'back' | 'front';
  /** 頭（start = 0 以前）からでも、なだらかに出る（出てくる途中で分けたカットの続き）。 */
  readonly soft?: boolean;
}

export type BubbleKind = 'round' | 'shout' | 'think' | 'box';
/** 吹き出し。あるときは、下の字幕の代わりに出る。 */
export interface Bubble {
  readonly kind: BubbleKind;
  readonly vertical: boolean;
  /** 字の大きさ（字幕の大きさからの倍率）。 */
  readonly size: number;
  /** 中心（枠の比）。null = 話している人の頭の近くに自動で置く。 */
  readonly at: { readonly x: number; readonly y: number } | null;
}

export type TransitionKind = 'cut' | 'fade' | 'black' | 'white' | 'wipe-left' | 'wipe-right' | 'wipe-up' | 'wipe-down' | 'slide-left' | 'slide-right' | 'iris';
export const TRANSITIONS: readonly { id: TransitionKind; name: string }[] = [
  { id: 'cut', name: 'そのまま' },
  { id: 'fade', name: '重ねる' },
  { id: 'black', name: '暗転' },
  { id: 'white', name: '白く飛ばす' },
  { id: 'wipe-left', name: 'ワイプ ←' },
  { id: 'wipe-right', name: 'ワイプ →' },
  { id: 'wipe-up', name: 'ワイプ ↑' },
  { id: 'wipe-down', name: 'ワイプ ↓' },
  { id: 'slide-left', name: '押し出し ←' },
  { id: 'slide-right', name: '押し出し →' },
  { id: 'iris', name: '丸く開く' },
];
/** このカットへの入り方。カットの頭の duration 秒に掛かる（前のカットはその間だけ動き続ける）。全体の長さは変わらない。 */
export interface Transition { readonly kind: TransitionKind; readonly duration: number }

export type LinePosition = 'bottom' | 'top' | 'center';
/** セリフ・ナレーション・見出し。 */
export interface Line {
  readonly id: string;
  readonly text: string;
  /** 話すキャラ（SceneItem.id）。null = ナレーション・見出し。 */
  readonly actorId: string | null;
  /** 話していた出演者（CastMember.id）。その人の居ないカットへ移した間だけ在る（actorId は null）。その人の居るカットへ移すか、その人をカットに足すと、話す人に戻って消える。 */
  readonly away?: string;
  /** 字幕に出す名前（空 = 出さない）。 */
  readonly speaker: string;
  readonly start: number;
  readonly duration: number;
  /** 声（SoundAsset.id）。null = 声なし。 */
  readonly soundId: string | null;
  readonly volume: number;
  /** 口の開け閉め（セリフの頭からの秒）。 */
  readonly mouth: readonly MouthKey[];
  /** 口を手で直した（声を作り直しても、長さが同じ間は残す。作り直す前に確かめる）。 */
  readonly mouthByHand?: boolean;
  /** 字幕を出す。 */
  readonly subtitle: boolean;
  readonly position: LinePosition;
  readonly bubble?: Bubble | null;
}

/** 音の置き方。duration = null は音の終わりまで（loop なら入れ物の終わりまで）。 */
export interface SoundClip {
  readonly id: string;
  readonly soundId: string;
  readonly start: number;
  /** 音の頭を飛ばす秒。 */
  readonly offset: number;
  readonly duration: number | null;
  readonly volume: number;
  readonly fadeIn: number;
  readonly fadeOut: number;
  readonly loop: boolean;
}

export interface Cut {
  readonly id: string;
  readonly name: string;
  readonly duration: number;
  readonly bg: Background;
  /** 並び = 足した順（同じ奥行きなら後ろの物が手前）。 */
  readonly items: readonly SceneItem[];
  /** 時刻の昇順・1 つ以上。 */
  readonly camera: readonly CameraKey[];
  readonly shakes: readonly Shake[];
  readonly effects: readonly Effect[];
  readonly lighting?: Lighting;
  readonly transition: Transition;
  readonly lines: readonly Line[];
  /** 効果音。 */
  readonly sounds: readonly SoundClip[];
}

export type SubtitleLook = 'outline' | 'box' | 'plain';
export type SubtitleFont = 'gothic' | 'maru' | 'mincho';
export interface SubtitleStyle {
  readonly look: SubtitleLook;
  readonly font: SubtitleFont;
  /** 字の大きさ（枠の短い辺の比）。 */
  readonly size: number;
  readonly color: string;
  /** 縁取り・帯の色。 */
  readonly edge: string;
  /** 話している人の名前を出す。 */
  readonly showSpeaker: boolean;
  /** 1 文字ずつ出す。 */
  readonly typing: boolean;
}

export interface Ending { readonly kind: 'none' | 'black' | 'white'; readonly duration: number }

/** 目印（全体の時刻）。タイムラインの吸着の相手になり、名前を付けて残せる。 */
export interface Marker { readonly id: string; readonly t: number; readonly name: string }
/** 拍（BGM に合わせて動かす時の目盛り）。offset = 最初の拍の時刻（全体の秒）・beats = 1 小節の拍の数。 */
export interface Beat { readonly bpm: number; readonly offset: number; readonly beats: number }

export interface SceneProject {
  readonly version: 1;
  readonly name: string;
  readonly width: number;
  readonly height: number;
  readonly fps: number;
  readonly cast: readonly CastMember[];
  readonly images: readonly ImageAsset[];
  readonly sounds: readonly SoundAsset[];
  /** 1 つ以上。 */
  readonly cuts: readonly Cut[];
  /** BGM（全体の時刻）。 */
  readonly music: readonly SoundClip[];
  /** セリフの間に BGM を下げる量（0 = 下げない・1 = 消す）。 */
  readonly ducking: number;
  readonly subtitle: SubtitleStyle;
  readonly ending: Ending;
  /** 目印（時刻の昇順）。 */
  readonly markers?: readonly Marker[];
  readonly beat?: Beat;
  /** 口の作り方（無ければ標準）。 */
  readonly lips?: MouthOptions;
  /** 次に振る id の番号。 */
  readonly nextId: number;
}

// ---- 失敗 ----------------------------------------------------------------------------------

export type SceneErrorCode = 'cancelled' | 'bad_file' | 'too_large' | 'empty' | 'unsupported' | 'internal';
export class SceneError extends Error {
  code: SceneErrorCode;
  constructor(code: SceneErrorCode, message: string) { super(message); this.code = code; this.name = 'SceneError'; }
}
