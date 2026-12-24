/**
 * スタジオ（ポーズ操作・キーの編集・自分の動き）の純粋な関数の約束。正本は docs/assetmaker/studio-contract.md。
 * このファイルは主（設計）が持つ。担当は編集しない（直したい所は報告）。
 *
 * 実装: limits.ts・pose-edit.ts = POSE ／ motion-edit.ts・presets/poses.ts = KEYS。
 * どれも DOM を触らない・引数を書き換えない（新しい物を返す）・Node で試験できる。
 * 座標と角度は types.ts と同じ（画素・y は下向き・正の回転は画面で時計回り）。
 */
import type { BoneProp, Ease, EaseCurve, FramePose, Key, RigAnimation, RigCharacter, RigFamily, RigTemplate, RigView, SwapKey, Vec2 } from './types.ts';

// ---- 可動域（limits.ts）-------------------------------------------------------------------

/** 骨ごとの可動域（度・基準の姿勢からの pose の rot・[下限, 上限]）。無い骨は自由。 */
export type JointLimits = Readonly<Record<string, readonly [number, number]>>;
/** t.limits があればそれ、無ければ t.view の既定（正面・横で別）。組み込みの動き 22 種のキーは全部この中に入る。 */
export type LimitsForFn = (t: RigTemplate) => JointLimits;

// ---- ポーズ操作（pose-edit.ts）---------------------------------------------------------------

/**
 * 関節を掴んだときに動く物。
 * ik         = 手・足（hand*・foot* の関節）: 2 本の IK（上腕＋前腕／太もも＋すね）で、その関節を target へ。
 *              届かなければ伸び切って target の向きで止まる。曲がる向きは下の骨が可動域に入る解（両方入れば今に近い方）。
 * fk-parent  = ひじ・ひざ・胸・首・頭（armLower*・legLower*・chest・neck・head の関節）: 親の骨を、親の関節を軸に回して、その関節を target の向きへ（長さは変わらない・先は付いてくる）。
 * move-body  = 足もと・腰（root・hip の関節）: root の tx/ty で全身を動かす。ピンの先は IK で残す。
 * none       = 目・眉・口・揺れ物（髪・スカート・しっぽ・マント）・上腕と太ももの付け根（armUpper*・legUpper* の関節）は掴めない。
 *              揺れ物・頭・手・足の向きは、選んで回す取っ手か矢印キー（rotateBone）で回す。
 */
export type GrabKind = 'ik' | 'fk-parent' | 'move-body' | 'none';
export type GrabKindFn = (bone: string) => GrabKind;

export interface PoseEditOptions {
  /** 可動域。null = 外す（自由に回る）。 */
  limits: JointLimits | null;
  /** ピン留めした先（'handL'・'handR'・'footL'・'footR'）。move-body と fk-parent（腰・胸を回したとき）の後に IK で残す。掴んでいる骨のピンは無視する。 */
  pins: readonly string[];
  /** ピンの残る位置（キャンバス座標）。ドラッグを始めた時の jointWorld から取って渡す。無い骨はその呼び出しの元の pose の位置。 */
  pinTargets?: Readonly<Record<string, Vec2>>;
  /** 寄せの強さ（既定 c.poseMatch）。描くときと同じ値を渡す。 */
  match?: number;
  /**
   * 同じドラッグの直前の結果（ステージが 1 回目は渡さず、2 回目からは前の move の戻り値を渡す）。渡した時は、どの骨も:
   * - 可動域の中に入る表し方が無い向き（動かせない範囲）を指した時は、指した角度を prev の rot から ±180 度以内の表し方に直してから、可動域で切る
   *   （= prev から指した向きへ短い方に回り、先に当たる端で止める。当たった端に留まり、引き続けても反対の端へ飛ばない。速く引いても、向いた側の端で止まる）。
   * - IK の 2 つの解が両方とも使える時は、prev でひじ・ひざの曲がりが残っている間は今の側を先に取り、同じ側の中では prev の rot に近い方を取る（速く引いても、曲がる向きが入れ替わらない）。
   * 渡さない時は今どおり（P0 = 呼び出しの pose を基準に選ぶ）。
   * IK の候補の選び方（prev の有無によらない）: 先の外れ（err）が一番小さい候補を取る。可動域に入る（valid）候補を先にするのは、err の差が 0.5px 以内の時だけ
   * （端で止まって大きく外れる valid の解が、少しだけ外れる解に勝たない）。
   */
  prev?: FramePose;
}

/** 全部の骨の関節の、pose で動かした後の位置（キャンバス座標）。pose = null は基準の姿勢（c.joints・無ければテンプレートの関節）。 */
export type JointWorldFn = (c: RigCharacter, t: RigTemplate, pose: FramePose | null, match?: number) => Record<string, Vec2>;
/**
 * 関節 bone を target へ引いた後の姿勢（GrabKind の決まりで）。変えるのは rot と root の tx/ty だけ（sx/sy は触らない＝骨の長さは変わらない）。
 * 可動域の外へは出さない（limits が null でなければ）。none の骨はそのまま返す。
 */
export type DragJointFn = (c: RigCharacter, t: RigTemplate, pose: FramePose, bone: string, target: Vec2, opt: PoseEditOptions) => FramePose;
/**
 * bone の rot に deltaDeg を足す（可動域で止める）。回す取っ手と矢印キー用。
 * 足すのは続いた数（360 で折り返さない）: 結果 = clamp(r0 + deltaDeg, lo, hi)。r0 は pose のその骨の rot を、可動域に一番近い表し方（±360）に直した物。
 * 取っ手は掴んだ時の pose に積み上げた角度を渡すので、端を越えて回し続けても端に留まり、戻すとすぐ戻る（反対の端へ飛ばない・一周して反対から入ってこない）。
 */
export type RotateBoneFn = (pose: FramePose, bone: string, deltaDeg: number, limits: JointLimits | null) => FramePose;
/** 全部の骨の rot を可動域に収める。 */
export type ClampPoseFn = (pose: FramePose, limits: JointLimits) => FramePose;
/** 左右の写し。正面・斜め = L と R の骨の値を入れ替え、rot と tx の符号を変える（真ん中の骨も rot・tx の符号を変える）。横 = そのまま返す。2 回で元に戻る。 */
export type MirrorPoseFn = (pose: FramePose, view: RigView) => FramePose;
/** a と b で rot・tx・ty のどれかが 1e-6 より違う骨（自動のキーを打つ骨）。 */
export type ChangedBonesFn = (a: FramePose, b: FramePose) => string[];

// ---- キーの編集（motion-edit.ts）-----------------------------------------------------------

/** キーの時刻の吸着（秒）。 */
export const KEY_SNAP = 1 / 24;
/** 自分の動きの長さの範囲（秒）。 */
export const MOTION_MIN_SECONDS = 0.25;
export const MOTION_MAX_SECONDS = 20;
/** .ammotion の format の値。 */
export const AMMOTION_FORMAT = 'assetmaker-motion';

/** キー 1 つの指し方。 */
export interface KeyRef { bone: string; prop: BoneProp; t: number }

/**
 * time（`snapMotionTime` で吸着・0〜長さ）に、bones の rot（root は tx・ty も）を pose の値でキーとして書く。
 * opts.props を渡した時は、その props を書く（rot は常に書く。rot 以外は pose の値がその時刻の今の値と 1e-9 より違う物だけ）。
 *   左右の写し・ポーズの貼り付けが hip などの tx・ty・sx・sy も写すために使う。ポーズ操作（関節を引く・回す）は渡さない。
 * 同じ時刻（吸着後に 1e-6 以内）のキーは上書き。新しいキーの ease は直前のキーの物（無ければ inOut）。
 * loop の動きは 0 と長さを同じ値にそろえる（どちらかに打ったら、もう片方にも同じ値を打つ）。結果は validateAnimation が空。
 */
export type SetKeysAtFn = (anim: RigAnimation, time: number, pose: FramePose, bones: readonly string[], opts?: { props?: readonly BoneProp[] }) => RigAnimation;
/**
 * 時刻の吸着: 1/24 秒の格子・anim の全部のキーの時刻・0・長さのうち、t に一番近い時刻（0〜長さに収める）。anim が null なら格子だけ。
 * プリセットを複製した動きはキーが格子の外にある（例 walk 0.1125）ので、そのキーの時刻ちょうどに立てて直せるようにする。
 * 時刻のつまみ・seek・目盛り・setKeysAt・moveKeys の行き先は、どれもこれで吸着する。
 */
export type SnapMotionTimeFn = (anim: RigAnimation | null, t: number) => number;
/**
 * 繰り返しの継ぎ目を閉じる: loop の動きなら、全部の骨のトラック（rot・tx・ty・sx・sy）と、validateAnimation が継ぎ目を見るスロットのトラックについて、
 * 長さの時刻の値を 0 の時刻の値（sampleKeys で求めた値）にそろえる（0 と長さにキーを打つ・既にあれば上書き）。loop でなければそのまま返す。
 * 結果は validateAnimation が空。上の行の「繰り返し」を入れた時・長さを変えた後・読み込みで継ぎ目が開いていた時に使う。
 */
export type CloseLoopFn = (anim: RigAnimation) => RigAnimation;
/**
 * キーを消す（空になったトラックは消す）。
 * loop の動きで 0 か長さのキーを選んだ時は、両端を消し、残った間のキーから継ぎ目の値（最後のキー → 最初のキーを、継ぎ目をまたいで時刻の比で線形に結んだ値）を求めて、0 と長さに打ち直す。
 * 間のキーが 1 つも残らなければトラックごと消す。選んだ間のキーは必ず消す（両端を選んだせいで黙って残さない）。
 */
export type DeleteKeysFn = (anim: RigAnimation, keys: readonly KeyRef[]) => RigAnimation;
/** キーを dt 秒ずらす（吸着・0〜長さに収める・行き先の同じ時刻のキーは動かした方が勝つ）。loop の 0 と長さのキーは動かさない。 */
export type MoveKeysFn = (anim: RigAnimation, keys: readonly KeyRef[], dt: number) => RigAnimation;
/** キーの ease を変える。curve = 曲線（付ける時は ease に nearEase(curve) を渡す）。渡さなければ、付いていた曲線を消す。 */
export type SetEaseFn = (anim: RigAnimation, keys: readonly KeyRef[], ease: Ease, curve?: EaseCurve | null) => RigAnimation;
/** キーのある時刻（昇順・同じ時刻は 1 つ）。bones を渡せばその骨だけ。 */
export type KeyTimesFn = (anim: RigAnimation, bones?: readonly string[]) => number[];
/** 空の自分の動き（id = 'user-' + 乱数 8 桁の 16 進・views = [view]・family は o.family（省略 = humanoid）・tracks 空・builtin false）。duration は範囲に収める。 */
export type NewMotionFn = (view: RigView, o: { name: string; duration: number; loop: boolean; id?: string; family?: RigFamily }) => RigAnimation;
/** 複製（新しい id・builtin false・baseId = src.baseId ?? src.id・名前の既定は「<元の名前>（コピー）」・中身は同じ）。プリセットを直す入口。 */
export type DuplicateMotionFn = (src: RigAnimation, o?: { name?: string; id?: string }) => RigAnimation;
/** 長さを変える。scale = キーの時刻も同じ比で伸び縮み・trim = キーはそのまま、外に出たキーは消して端に今の値のキーを打つ。範囲に収める。 */
export type SetDurationFn = (anim: RigAnimation, duration: number, mode: 'scale' | 'trim') => RigAnimation;
/** .ammotion の中身（JSON・{ format, version: 1, animation }）。 */
export type MotionToJsonFn = (anim: RigAnimation) => string;
/** .ammotion・.amchar の motions.json の 1 件を読む（検査して直す・builtin は必ず false・id が 'user-' でなければ振り直す）。だめなら RigError('bad_file')。 */
export type MotionFromUnknownFn = (v: unknown) => RigAnimation;

// ---- ポーズ集（presets/poses.ts）-----------------------------------------------------------

export interface PoseLibraryItem {
  id: string;
  name: string;
  /** 使える向き。 */
  views: readonly RigView[];
  /** 骨格の型（省略 = humanoid）。 */
  family?: RigFamily;
  pose: FramePose;
}

// ---- 骨・絵・合図のキーをまとめて扱う（key-ops.ts・slot-keys.ts・event-keys.ts）。正本は docs/assetmaker/pro-contract.md §3 ----

/** 絵の行の種類。swap = 絵の差し替え（SlotTrack.tags）・alpha = 透明度・z = 描く順。 */
export type SlotRowKind = 'swap' | 'alpha' | 'z';
/** タイムラインに出る、どのキーでも指せる形。event の n は、同じ時刻に同じ名前の合図が並んだ時の番号（0 から）。 */
export type AnyRef =
  | ({ kind: 'bone' } & KeyRef)
  | { kind: SlotRowKind; slot: string; t: number }
  | { kind: 'event'; name: string; t: number; n: number };

/** コピーしたキー（控え）。時刻は、いちばん早いキーを 0 とした秒。 */
export interface KeyClip {
  readonly version: 1;
  readonly family: RigFamily;
  readonly view: RigView;
  /** いちばん遅いキーの時刻。 */
  readonly span: number;
  readonly bones: readonly { readonly bone: string; readonly prop: BoneProp; readonly keys: readonly Key[] }[];
  readonly swap: readonly { readonly slot: string; readonly keys: readonly SwapKey[] }[];
  readonly alpha: readonly { readonly slot: string; readonly keys: readonly Key[] }[];
  readonly z: readonly { readonly slot: string; readonly keys: readonly { t: number; z: number }[] }[];
  readonly events: readonly { readonly t: number; readonly name: string }[];
}

// ---- 動きの重ね合わせ（compose.ts）-----------------------------------------------------------

/** 重ねる体の部分。face = 顔のつまみとまゆ・mouth = 口と下あごだけ・upper = 胸から上と腕・lower = 腰と脚。 */
export type ComposeMask = 'all' | 'upper' | 'lower' | 'arms' | 'armL' | 'armR' | 'head' | 'face' | 'mouth' | 'sway';
export const COMPOSE_MASKS: readonly { id: ComposeMask; name: string }[] = [
  { id: 'all', name: '全部' }, { id: 'upper', name: '上半身' }, { id: 'lower', name: '下半身' }, { id: 'arms', name: '両腕' }, { id: 'armL', name: '左の腕' }, { id: 'armR', name: '右の腕' },
  { id: 'head', name: '頭と顔' }, { id: 'face', name: '表情だけ' }, { id: 'mouth', name: '口だけ' }, { id: 'sway', name: '揺れ物' },
];
export interface ComposeOptions {
  mask: ComposeMask;
  /** replace = その部分を置き換える・add = 今の動きに足す。 */
  mode: 'replace' | 'add';
  /** 重ね始める時刻（秒）。 */
  start: number;
  /** 効き（0〜1）。 */
  amount: number;
  /** 入りと終わりをなじませる秒。 */
  fade: number;
  /** 重ねる動きが短い時、元の動きの終わりまで繰り返す。 */
  repeat: boolean;
}
export const COMPOSE_DEFAULT: Readonly<ComposeOptions> = { mask: 'arms', mode: 'replace', start: 0, amount: 1, fade: 0.15, repeat: true };

// ---- 足の固定（contact.ts）-------------------------------------------------------------------

/** 足（四足は前足も）が地面に付いている間。 */
export interface ContactRange { foot: 'footL' | 'footR' | 'handL' | 'handR'; from: number; to: number }

// ---- 自分のポーズ集（pose-store.ts）------------------------------------------------------------

export interface SavedPose { readonly id: string; readonly name: string; readonly family: RigFamily; readonly view: RigView; readonly pose: FramePose }
export const POSE_MAX = 100;
