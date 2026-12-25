/**
 * 10 アニメの画面どうしの約束（枠・ステージ・4 つの段が、互いのファイルを読まずに組めるようにする）。
 * 正本は docs/assetmaker/p9-contract.md §6。このファイルは主（設計）が持つ。担当は編集しない（直したい所は報告）。
 *
 * 持ち主:  panel.ts = PANEL ／ stage.ts = STAGE ／ rig-worker.ts・handler.ts = WORKER
 *          ui-setup.ts・ui-bones.ts = SECT-A ／ ui-motion.ts・ui-export.ts = SECT-B
 *          スタジオ（docs/assetmaker/studio-contract.md）: ui-timeline.ts = TIMELINE（panel.ts の配線も）
 * 画面どうしは store を通して話す（互いの関数を呼ばない）。キャラクターの出し入れは枠（PANEL）が持ち、段とステージは ctx／actions を呼ぶだけ。
 */
import type { RGBAImage } from '../core/types.ts';
import type { Pcm } from '../scene/mix.ts';
import type { AnyRef } from './pose-types.ts';
import type { BuildOptions, FramePose, PngCodec, RigAnimation, RigReply, RigRequest, RigStore } from './types.ts';

export type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;
/** worker への依頼（id は枠が振る。cancel は RigCall.cancel から）。 */
export type RigRequestBody = DistributiveOmit<Exclude<RigRequest, { type: 'cancel' }>, 'id'>;
export interface RigCall<R> {
  /** error の返事は RigError で reject する。中止も RigError('cancelled')。 */
  promise: Promise<R>;
  cancel(): void;
}
export type RigProgressFn = (done: number, total: number, label: string) => void;
export type RigRequestFn = <T extends RigReply['type']>(req: RigRequestBody, onProgress?: RigProgressFn) => RigCall<Extract<RigReply, { type: T }>>;

/** 取り込みの設定（① の「取り込みの設定」）。枠が覚えて（localStorage）、取り込むときに使う。PSD のときは fillHidden を使わない。 */
export type RigImportPrefs = BuildOptions;

/** 開いている画像（作業画像）。name は拡張子つきのことがある。 */
export interface RigOpenImage { image: RGBAImage; name: string }

/** キャラクターの出し入れ（中身は枠が持つ）。どれも: 進みの表示・失敗の 1 行・終わった後に段を移す所まで枠がやる。reject しない。 */
export interface RigActions {
  /** ファイルを開く（拡張子で分ける: .psd = 取り込む・.amchar = 開く・ほか = 「PSD・.amchar・PNG を入れられます」）。キャラクターが居れば確かめてから。 */
  openFile(file: File): Promise<void>;
  /** 今の素体の人形を入れる（「サンプルで試す」）。キャラクターが居れば確かめてから。 */
  loadSample(): Promise<void>;
  /** 08 にパーツが 1 つでもあるか。 */
  hasParts(): boolean;
  /** 08 のパーツを取り込む。 */
  importFromParts(): Promise<void>;
  /**
   * 絵を 1 枚、スロットのバリエーションとして足す（キャンバスと同じ大きさならその位置のまま・違えば今の絵の中心に合わせる）。1 手として積み、足した絵を選ぶ。
   * src = PNG のファイル、または開いている画像（workingImage）。開いている画像は、縦横の比がキャンバスと同じならキャンバスの大きさにしてから足す。
   */
  addImageVariant(slotId: string, src: File | RigOpenImage): Promise<void>;
  /** 01 で開いている画像（作業画像）。無ければ null。 */
  workingImage(): RigOpenImage | null;
  /** 開いている画像が変わったら呼ぶ。戻り値で外す。 */
  onWorkingImageChange(cb: () => void): () => void;
  /** ファイルを 1 つ選ばせる（accept は '.psd' のような形）。やめたら null。 */
  pickFile(accept: string): Promise<File | null>;
  toast(msg: string, kind?: 'info' | 'error', ms?: number): void;
}

// ---- 動きに敷く音（ガイド）と、演じる（docs/assetmaker/pro-contract.md §4・§5）-------------------

/** 動きに敷く音。波形をタイムラインに出し、再生のときに一緒に鳴らし、MP4・WebM の書き出しに入れられる。 */
export interface RigGuide {
  readonly name: string;
  /** 48 kHz（src/scene/types.ts の AUDIO_RATE）。 */
  readonly pcm: Pcm;
  /** 動きの頭から、音の頭までの秒（負 = 音の途中から始まる）。 */
  readonly offset: number;
  /** 0〜1。 */
  readonly volume: number;
  /** セリフの文（あれば、口パクの作り直しに使う）。 */
  readonly text?: string;
}
/** 自分の動きの id ごとに音を 1 本まで持つ。ブラウザ（IndexedDB）に覚える。.amchar には音も入る（pro-contract.md §13.1）。.ammotion には入らない（音は別に WAV で保存する）。 */
export interface RigGuideStore {
  get(motionId: string): RigGuide | null;
  set(motionId: string, guide: RigGuide | null): void;
  /** 動きを複製した時に、音も写す。 */
  copy(fromId: string, toId: string): void;
  subscribe(cb: (motionId: string) => void): () => void;
}

/** 実時間の姿勢の出どころ（演じる）。ステージが毎コマ聞く。 */
export interface RigLiveSource {
  /** このコマの姿勢（動きのキーと同じ意味）。null = 基準の姿勢。 */
  pose(dt: number): FramePose | null;
  /** 自動のまばたきを掛けるか（目を追っている間は false）。 */
  blink(): boolean;
  /** 下に敷く物。'motion' = 今の動きを再生しながら、その上に足す（角度とずれは足し算・大きさは掛け算・絵は入れ替え）。省略 = 'rest'（基準の姿勢の上）。 */
  over?(): 'rest' | 'motion';
  /** 下に敷いた 1 回きりの動きを、終わりの姿勢で止めるか（録っている間は true: 録った物は 1 回だけ動くので、見えている物とそろえる）。省略 = 頭へ戻って繰り返す。 */
  once?(): boolean;
}

/** 選んでいるキー（タイムライン・数値の欄・グラフで共通）。枠が 1 つ作って、それぞれに渡す。中身は src/rig/key-selection.ts。 */
export interface RigKeySelection {
  readonly refs: readonly AnyRef[];
  /** refs の refId（src/rig/key-ops.ts）の集まり。 */
  readonly ids: ReadonlySet<string>;
  set(refs: readonly AnyRef[]): void;
  subscribe(cb: () => void): () => void;
}

/** 段（① 素体・② パーツと骨・③ 動きと着せ替え・④ 書き出し）が枠から受け取る物。animations() は自分の動きも含む（スタジオ以降）。 */
export interface RigSectionCtx extends RigActions {
  /** その段の中身を入れる要素（見出しと開け閉めは枠が持つ）。 */
  root: HTMLElement;
  store: RigStore;
  /** 今の向きで使えるプリセット（キャラクターが居なければ、選んでいる素体の向き）。 */
  animations(): RigAnimation[];
  /** worker へ依頼する。T は返事の種類（'character'・'files'・'measure' など）。 */
  request: RigRequestFn;
  save(blob: Blob, filename: string): void;
  png: PngCodec;
  /** 処理中の表示（その段の下の進みの帯と「中止」・下の帯の仕事の札）。null で消す。 */
  setBusy(job: { text: string; ratio?: number; cancel?(): void } | null): void;
  /** 段の見出しの右の状態の文（「歩き・スキン 2」など）。 */
  setStatus(text: string): void;
  /** 失敗を、その段の中の 1 行で出す（RigError の code を文に直す。cancelled は toast「中止しました」だけ）。context を付けると、投げた側の文をそのまま出す。null で消す。 */
  showError(err: unknown, context?: 'export' | 'template' | 'amchar'): void;
  /** 既存の確認の作り（dialog）で尋ねる。 */
  confirm(message: string, okText?: string, cancelText?: string): Promise<boolean>;
  prefs(): RigImportPrefs;
  setPrefs(patch: Partial<RigImportPrefs>): void;
  /** 直前の取り込みの知らせ（buildCharacter の notes）。無ければ空。store の 'character' の後に読む。 */
  lastNotes(): string[];
  /** ステージの今の時刻（秒）と、その知らせ（スタジオで今の時刻にキーを打つ欄が使う）。ステージができる前は 0。 */
  time?(): number;
  onTime?(cb: (t: number) => void): () => void;
  /** 再生を止めて、時刻 t（秒）へ動かす（ステージができる前は何もしない）。 */
  seek?(t: number): void;
  /** 動きに敷く音。 */
  guide?: RigGuideStore;
  /** 選んでいるキー（スタジオ）。 */
  keys?: RigKeySelection;
  /** 演じる: ステージに実時間の姿勢をつなぐ・外す（ステージができる前に呼んでも、できた時につながる）。 */
  setLive?(source: RigLiveSource | null): void;
  /** 今のステージの絵の写し先（配信用の窓が使う）。毎コマ、同じ姿勢を canvas いっぱいに描く。戻り値で外す。 */
  mirrorTo?(canvas: HTMLCanvasElement, bg: string | null): () => void;
}
export interface RigSection { dispose(): void }
/** 段の入口の形。ui-setup.ts = mountSetup／ui-bones.ts = mountBones／ui-motion.ts = mountMotion／ui-export.ts = mountExport。 */
export type RigSectionMount = (ctx: RigSectionCtx) => RigSection;

/** ステージ（中央）が枠から受け取る物。 */
export interface RigStageDeps {
  /** #rig-stage。表示・非表示は外の枠（shell）が受け持つ。 */
  root: HTMLElement;
  store: RigStore;
  animations(): RigAnimation[];
  /** 空のときのボタンとドロップで使う。 */
  actions: RigActions;
  /** 動きに敷く音（再生と一緒に鳴らす）。 */
  guide?: RigGuideStore;
}
export interface RigStage {
  readonly canvas: HTMLCanvasElement;
  /** 10 を見ているか。false の間は requestAnimationFrame もキーの受け付けも止める。 */
  setActive(on: boolean): void;
  /** 再生を止めて、時刻 t（秒）の絵を描く。自動の動きは、時刻 0 から同じ種で進めた物（毎回同じ絵になる）。通しの試験用。 */
  renderAt(t: number): void;
  /** 今の再生の時刻（秒）。 */
  time(): number;
  /** 再生を止めて時刻 t（秒・0〜長さに収める）へ動かし、その姿勢を描く（スタジオ・タイムライン用）。 */
  seek(t: number): void;
  /** 時刻が変わったら呼ぶ（再生中は 1 コマに 1 回まで・seek でも呼ぶ）。戻り値で外す。 */
  onTime(cb: (t: number) => void): () => void;
  /** タイムラインを入れる要素（ステージの中・再生の帯のすぐ上）。スタジオ（view.studio）の間だけ見せる（hidden の切り替えはステージ）。 */
  readonly timelineHost: HTMLElement;
  /** 演じる: ある間は、毎コマ source.pose(dt) に自動の動き（息・揺れ。まばたきは source.blink() の時だけ）を掛けて描く。スタジオと再生より先。null で元に戻る。 */
  setLive(source: RigLiveSource | null): void;
  /** 今描いている姿勢を、別の canvas にも毎コマ描く（bg = null は透明）。戻り値で外す。 */
  mirrorTo(canvas: HTMLCanvasElement, bg: string | null): () => void;
  dispose(): void;
}
/** stage.ts の入口の形（createRigStage）。 */
export type RigStageFactory = (deps: RigStageDeps) => RigStage;

/** タイムライン（スタジオ・ui-timeline.ts = TIMELINE）が枠から受け取る物。枠（panel.ts）が stage.timelineHost に入れる。 */
export interface RigTimelineDeps {
  root: HTMLElement;
  store: RigStore;
  stage: RigStage;
  /** 今の向きで使える動き（プリセット + 自分の動き）。 */
  animations(): RigAnimation[];
  actions: RigActions;
  save(blob: Blob, filename: string): void;
  /** 動きに敷く音（波形の行と、音のずらし）。 */
  guide?: RigGuideStore;
  /** 選んでいるキー（数値の欄・グラフと共通）。 */
  keys?: RigKeySelection;
}
export interface RigTimeline { dispose(): void }
/** ui-timeline.ts の入口の形（mountTimeline）。 */
export type RigTimelineFactory = (deps: RigTimelineDeps) => RigTimeline;

/** タイムラインの横の軸。時刻 ⇔ グラフの要素の左端からの画素。label = 見出しの列の幅・from／to = 見えている時刻。 */
export interface RigTimeAxis { x(t: number): number; t(x: number): number; readonly from: number; readonly to: number; readonly label: number }
/** グラフ（ui-graph.ts）がタイムラインから受け取る物。タイムラインの行の所と入れ替わりで出る。 */
export interface RigGraphDeps {
  /** 中身を入れる要素（見出しの列の分も中に含む。幅は行の所と同じ）。 */
  root: HTMLElement;
  store: RigStore;
  keys: RigKeySelection;
  axis(): RigTimeAxis;
  /** 横の軸（拡大・送り・幅）が変わった時の知らせ。戻り値で外す。 */
  onAxis(cb: () => void): () => void;
  /** 時刻の吸着（今の動きのキーと 1/24 秒の格子）。 */
  snap(t: number): number;
  seek(t: number): void;
}
export interface RigGraph { setActive(on: boolean): void; dispose(): void }
/** ui-graph.ts の入口の形（mountGraph）。 */
export type RigGraphFactory = (deps: RigGraphDeps) => RigGraph;

/** 選んだ骨とキーの数値の欄（ui-inspector.ts = mountInspector）。③ の先頭に入り、スタジオの間だけ見える（hidden は中で切り替える）。 */
export interface RigInspector { readonly el: HTMLElement; dispose(): void }
export type RigInspectorMount = (ctx: RigSectionCtx) => RigInspector;

/** 演じる欄（ui-live.ts = mountLive）。③ の先頭に入る。open() で開き、閉じるとカメラとマイクを必ず放す。 */
export interface RigLivePanel {
  readonly el: HTMLElement;
  readonly opened: boolean;
  open(): void;
  close(): void;
  /** 開け閉めの知らせ（③ が、ほかの欄を畳むのに使う）。 */
  onToggle(cb: (open: boolean) => void): () => void;
  dispose(): void;
}
export type RigLiveMount = (ctx: RigSectionCtx) => RigLivePanel;

/** `?e2e=1` のとき `window.__am.rig.debug` に出す物（通しの試験用）。 */
export interface RigDebug {
  store: RigStore;
  stage: RigStage;
  animations(): RigAnimation[];
  request: RigRequestFn;
  actions: RigActions;
  png: PngCodec;
}
