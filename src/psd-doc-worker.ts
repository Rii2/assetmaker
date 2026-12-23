/// <reference lib="webworker" />
// PSD 文書 worker: 開く → レイヤーの表示/不透明度/名前/削除を編集 → 加工（rev）→ 合成 → 保存・拡大・書き出し。
// 処理本体は createDocument()（Node の試験からも直接呼べる）。依頼の受け付け（順番・中止・transfer）は createDocServer()、
// worker としての配線は末尾（薄い）。契約: docs/assetmaker/p2-contract.md §4、型: ./layers/types.ts。
import { readPsd, writePsdUint8Array, type Layer, type Psd } from 'ag-psd';
import { vectorize as coreVectorize } from './core/pipeline.ts';
import { resize } from './core/resample.ts';
import type { RGBAImage, VectorShape } from './core/types.ts';
// import するだけで initializeCanvas が走る（canvas 無しの ImageData 風実装）。
import { isFlatColor, LAYER_VECTORIZE_OPTIONS, upscalePsd, type UpscaleAi, type VectorizeFn } from './export/psd.ts';
import { renderCanvas, type Renderer } from './export/render.ts';
import { baseState, compositePsd, isGroup, layerKey, listLayers, withFlatLayer, type CompositeImage, type LayerEntry, type LayerState, type PixelOverride } from './export/psd-composite.ts';
import { createMatteFn } from './cutout/client.ts';
import type { MatteFn } from './cutout/types.ts';
import { colorViewOf, view8 } from './delivery/doc-color.ts';
import { canvasCodec, createAiFn, enlargeWithAi } from './layers/ai.ts';
import { runOp as defaultRunOp } from './layers/ops.ts';
import { buildLayersSvg, type SvgNode } from './layers/svg.ts';
import {
  LayerOpError,
  REV_BUDGET_BYTES,
  opLabel,
  type AiConfig,
  type AiFn,
  type DocErrorCode,
  type DocReply,
  type DocRequest,
  type LayerChange,
  type LayerInfo,
  type LayerKey,
  type LayerKind,
  type LayerOp,
  type LayerPixels,
  type LayerUpdate,
  type OpOutput,
  type OpenResult,
  type PreviewResult,
  type ProcessEntry,
  type ProcessResult,
  type RunOp,
  type SetResult,
  type StateEntry,
  type UpscaleReportEntry,
} from './layers/types.ts';

// 画面（layers-ui.ts など）が今まで import していた名前。型の正本は ./layers/types.ts。
export type { DocReply, DocRequest, LayerChange, LayerInfo, LayerKey, LayerKind, LayerUpdate, OpenResult, PreviewResult, ProcessResult, SetResult, StateEntry, UpscaleReportEntry };
export type { CompositeImage };

export const THUMB_EDGE = 48;

export interface DocumentDeps {
  /** 既定は OffscreenCanvas 版。Node の試験では renderSharp を渡す。 */
  render?: Renderer;
  vectorize?: VectorizeFn;
  /** 加工の本体。既定は src/layers/ops.ts の runOp。試験では偽物を渡す。 */
  runOp?: RunOp;
  /** AI サーバを呼ぶ AiFn を作る。既定は src/layers/ai.ts の createAiFn。試験では偽物を渡す。 */
  ai?: (cfg: AiConfig) => AiFn;
  /** AI の切り抜き（remove-bg の mode 'ai'）を呼ぶ MatteFn を作る。既定は src/cutout/client.ts の createMatteFn。試験では偽物を渡す。 */
  matte?: (cfg: AiConfig) => MatteFn;
  /** rev（加工後の画素）の合計の上限（バイト）。既定は REV_BUDGET_BYTES。 */
  revBudgetBytes?: number;
  /** PNG の書き出し。既定は OffscreenCanvas。Node の試験では sharp などを渡す。 */
  encodePng?: (img: RGBAImage) => Promise<Uint8Array>;
  /** process が確定前にためる加工後の画素の合計の上限（バイト）。既定は 1GB。超えたら全体を too_large で止める。 */
  maxStagedBytes?: number;
}

export interface UpscaleResult { bytes: Uint8Array; report: UpscaleReportEntry[]; warnings: string[]; scale: number }

/** 中止・進み具合・AI の設定を受ける口（process / upscale / preview / export 共通）。 */
export interface RunOptions {
  signal?: AbortSignal;
  onProgress?: (done: number, total: number, name: string) => void;
}

/** state() が受ける形。name / rev が無いものは元の名前・rev 0（昔の呼び出しと同じ）。 */
export type StateInput = Pick<StateEntry, 'key' | 'hidden' | 'opacity' | 'deleted'> & Partial<Pick<StateEntry, 'name' | 'rev'>>;

export interface PsdDocument {
  open(): OpenResult;
  set(changes: LayerChange[]): SetResult;
  state(states: StateInput[]): SetResult;
  save(): Uint8Array;
  upscale(scale: number, o?: RunOptions & { enlarge?: 'smooth' | 'ai'; ai?: AiConfig }): Promise<UpscaleResult>;
  /** 現在の状態（画面の保存/履歴用）。 */
  states(): StateEntry[];
  /** keys（グループは中身）へ op を掛けて rev を進める。中止されたら何も変えずに投げる。 */
  process(req: { keys: LayerKey[]; op: LayerOp; ai?: AiConfig }, o?: RunOptions): Promise<ProcessResult>;
  /** 1 枚だけ加工してみる。状態は変えない。 */
  preview(req: { key: LayerKey; op: LayerOp; view: 'composite' | 'solo'; ai?: AiConfig }, o?: RunOptions): Promise<PreviewResult>;
  /** keys を 1 つのファイルに書き出す。 */
  export(keys: LayerKey[], format: 'svg' | 'png', o?: RunOptions): Promise<{ bytes: Uint8Array; mime: string; ext: 'svg' | 'png' }>;
}

const asRGBA = (p: { data: ArrayLike<number>; width: number; height: number }): RGBAImage => ({
  data: p.data instanceof Uint8ClampedArray ? p.data : new Uint8ClampedArray(p.data as ArrayLike<number>),
  width: p.width,
  height: p.height,
});

const hasSize = (id: { width: number; height: number } | undefined | null): boolean => !!id && id.width > 0 && id.height > 0;

function makeThumb(p: { data: ArrayLike<number>; width: number; height: number } | null): CompositeImage | null {
  if (!p || !p.width || !p.height) return null;
  const img = asRGBA(p);
  const k = Math.min(1, THUMB_EDGE / Math.max(p.width, p.height));
  const w = Math.max(1, Math.round(p.width * k)), h = Math.max(1, Math.round(p.height * k));
  return k === 1 ? { data: new Uint8ClampedArray(img.data), width: w, height: h } : resize(img, w, h);
}

/** 塗りが平らか（isFlatColor）。大きいレイヤーは間引いて見る（開く時間を延ばさないため）。 */
function flatOf(p: { data: ArrayLike<number>; width: number; height: number }): boolean {
  const n = p.width * p.height;
  const MAX = 262_144;
  if (n <= MAX) return isFlatColor(asRGBA(p));
  const step = Math.ceil(n / MAX) | 1;
  const m = Math.floor(n / step);
  const data = new Uint8ClampedArray(m * 4);
  const src = p.data;
  for (let i = 0; i < m; i++) {
    const s = i * step * 4;
    data[i * 4] = src[s]; data[i * 4 + 1] = src[s + 1]; data[i * 4 + 2] = src[s + 2]; data[i * 4 + 3] = src[s + 3];
  }
  return isFlatColor({ data, width: m, height: 1 });
}

function kindOf(l: Layer): LayerKind {
  if (isGroup(l)) return 'group';
  if (l.text) return 'text';
  if (l.adjustment) return 'adjustment';
  if (l.placedLayer) return 'smart';
  if (l.vectorFill || l.vectorOrigination || l.vectorStroke) return 'shape';
  return hasSize(l.imageData) ? 'raster' : 'empty';
}

const KIND_REASON: Record<LayerKind, string> = {
  raster: '画素がありません',
  empty: '画素がありません',
  group: 'グループです',
  text: 'テキストレイヤーです',
  adjustment: '調整レイヤーです',
  shape: 'シェイプレイヤーです',
  smart: 'スマートオブジェクトです',
};

/** process が確定前にためる加工後の画素の合計の上限（既定）。 */
const MAX_STAGED_BYTES = 1024 * 1024 * 1024;

const cancelled = () => new LayerOpError('cancelled', '中止しました');
const yieldLoop = () => new Promise<void>((r) => setTimeout(r, 0));
const cloneImg = (i: RGBAImage): RGBAImage => ({ data: new Uint8ClampedArray(i.data), width: i.width, height: i.height });

/** 画面からの上書き（hidden/opacity/deleted）+ 名前 + 今の rev。 */
interface Cur extends LayerState { name: string; rev: number }

interface RevData {
  px: LayerPixels;
  chain: string[];
  thumb: CompositeImage | null;
  bytes: number;
}

/** 状態を反映した新しい木（元は触らない）。deleted は外し、hidden/opacity/名前・加工後の画素を書き込む。画素バッファは共有。 */
function applyStates(psd: Psd, states: Map<LayerKey, Cur>, pixOf: (key: LayerKey, rev: number) => LayerPixels | null): Psd {
  const walk = (children: Layer[] | undefined, prefix: number[]): Layer[] | undefined => {
    if (!children) return undefined;
    const out: Layer[] = [];
    children.forEach((l, i) => {
      const key = layerKey([...prefix, i]);
      const s = states.get(key);
      if (s?.deleted) return;
      const c: Layer = { ...l };
      if (s) {
        c.hidden = s.hidden;
        c.opacity = s.opacity;
        c.name = s.name;
        if (s.rev !== 0) {
          const px = pixOf(key, s.rev);
          if (px) { c.imageData = { data: px.data as Uint8ClampedArray, width: px.width, height: px.height }; c.left = px.left; c.top = px.top; }
        }
      }
      if (l.children) c.children = walk(l.children, [...prefix, i]);
      out.push(c);
    });
    return out;
  };
  return { ...psd, children: walk(psd.children, []) };
}

async function defaultEncodePng(img: RGBAImage): Promise<Uint8Array> {
  return new Uint8Array(await (await canvasCodec.encode(img)).arrayBuffer());
}

export function createDocument(bytes: ArrayBuffer | Uint8Array, deps: DocumentDeps = {}): PsdDocument {
  const render = deps.render ?? renderCanvas;
  const vectorize: VectorizeFn = deps.vectorize ?? ((input, w, h, opts) => coreVectorize(input, w, h, opts));
  const runOp: RunOp = deps.runOp ?? defaultRunOp;
  const makeAi = deps.ai ?? ((cfg: AiConfig) => createAiFn(cfg));
  const makeMatte = deps.matte ?? ((cfg: AiConfig) => createMatteFn(cfg));
  const budget = deps.revBudgetBytes ?? REV_BUDGET_BYTES;
  const encodePng = deps.encodePng ?? defaultEncodePng;
  const maxStaged = deps.maxStagedBytes ?? MAX_STAGED_BYTES;
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  // source = ファイルのまま（保存に使う）。psd = 合成と加工に使う 8bit の同じ並び。色の数はどちらも PSD の設定のまま（delivery-contract.md §1）
  const source = withFlatLayer(readPsd(u8, { useImageData: true, skipThumbnail: true }));
  const psd = view8(source);
  const color = colorViewOf(source);
  /** 画面に出す物は、必ずここを通して sRGB に直す。 */
  const shown = <T extends { data: ArrayLike<number>; width: number; height: number } | null>(p: T): T => (p ? color.show(p) : p);
  const entries = listLayers(psd);
  const byKey = new Map<LayerKey, LayerEntry>(entries.map((e) => [e.key, e]));
  const kinds = new Map<LayerKey, LayerKind>(entries.map((e) => [e.key, kindOf(e.layer)]));
  const canProcess = (key: LayerKey) => kinds.get(key) === 'raster';
  const baseCur = (e: LayerEntry): Cur => ({ ...baseState(e.layer), name: e.layer.name ?? '', rev: 0 });
  const base = new Map<LayerKey, Cur>(entries.map((e) => [e.key, baseCur(e)]));
  const copyMap = (m: Map<LayerKey, Cur>) => new Map<LayerKey, Cur>([...m].map(([k, v]) => [k, { ...v }]));
  let cur = copyMap(base);

  // ---- rev -----------------------------------------------------------------------------------
  // 0 = ファイルの元の画素（psd の中。消さない・予算に数えない）。1 以上 = 加工後の画素（通し番号）。
  const revs = new Map<LayerKey, Map<number, RevData>>();
  let revSeq = 0;
  const revOf = (key: LayerKey, rev: number): RevData | undefined => revs.get(key)?.get(rev);

  const pixelsOf = (key: LayerKey, rev: number): LayerPixels | null => {
    if (rev !== 0) return revOf(key, rev)?.px ?? null;
    const l = byKey.get(key)?.layer;
    const id = l?.imageData;
    if (!l || !id || !hasSize(id)) return null;
    return { data: asRGBA(id).data, width: id.width, height: id.height, left: l.left ?? 0, top: l.top ?? 0 };
  };
  const chainOf = (key: LayerKey, rev: number): string[] => (rev === 0 ? [] : [...(revOf(key, rev)?.chain ?? [])]);

  const addRev = (key: LayerKey, px: LayerPixels, chain: string[]): number => {
    const rev = ++revSeq;
    let m = revs.get(key);
    if (!m) revs.set(key, (m = new Map()));
    m.set(rev, { px, chain, thumb: shown(makeThumb(px)), bytes: px.data.length });
    return rev;
  };

  /** 合計が予算を超えたら、今の状態が使っていない古い rev（番号の小さい順）から捨てる。 */
  const evict = (): void => {
    let total = 0;
    for (const m of revs.values()) for (const r of m.values()) total += r.bytes;
    if (total <= budget) return;
    const inUse = new Set<string>();
    for (const [k, c] of cur) if (c.rev !== 0) inUse.add(`${k}#${c.rev}`);
    const cand: { key: LayerKey; rev: number; bytes: number }[] = [];
    for (const [k, m] of revs) for (const [rev, r] of m) if (!inUse.has(`${k}#${rev}`)) cand.push({ key: k, rev, bytes: r.bytes });
    cand.sort((a, b) => a.rev - b.rev);
    for (const c of cand) {
      if (total <= budget) break;
      revs.get(c.key)!.delete(c.rev);
      total -= c.bytes;
    }
  };

  // ---- 合成 ----------------------------------------------------------------------------------
  const pixelOverrides = (replace?: { key: LayerKey; px: LayerPixels }): Map<LayerKey, PixelOverride> => {
    const m = new Map<LayerKey, PixelOverride>();
    for (const [k, c] of cur) {
      if (c.rev === 0) continue;
      const px = revOf(k, c.rev)?.px;
      if (px) m.set(k, px);
    }
    if (replace) m.set(replace.key, replace.px);
    return m;
  };
  const composite = (replace?: { key: LayerKey; px: LayerPixels }) => {
    const c = compositePsd(psd, new Map<LayerKey, Partial<LayerState>>(cur), pixelOverrides(replace));
    return { ...c, image: shown(c.image) };
  };

  /** そのレイヤーだけを（非表示・不透明度・描画モード・クリッピングを外して）キャンバスに置いた画像。 */
  const soloImage = (key: LayerKey, px: LayerPixels): RGBAImage => {
    const l = byKey.get(key)!.layer;
    const one: Layer = { name: cur.get(key)!.name, imageData: { data: px.data as Uint8ClampedArray, width: px.width, height: px.height }, left: px.left, top: px.top, mask: l.mask };
    return shown(compositePsd({ width: psd.width, height: psd.height, children: [one] }).image);
  };

  const statesList = (): StateEntry[] => entries.map((e) => ({ key: e.key, ...cur.get(e.key)! }));
  const snapshotRevs = () => new Map<LayerKey, number>([...cur].map(([k, c]) => [k, c.rev]));

  const updateOf = (key: LayerKey): LayerUpdate => {
    const rev = cur.get(key)!.rev;
    const px = pixelsOf(key, rev);
    const thumb = rev === 0 ? shown(makeThumb(px)) : revOf(key, rev)?.thumb ?? null;
    return {
      key,
      rev,
      chain: chainOf(key, rev),
      thumb: thumb ? cloneImg(thumb) : null,
      width: px?.width ?? 0,
      height: px?.height ?? 0,
      left: px?.left ?? 0,
      top: px?.top ?? 0,
    };
  };
  const result = (changed: LayerKey[], missing: LayerKey[] = []): SetResult => {
    const c = composite();
    return { composite: c.image, warnings: c.warnings, states: statesList(), updates: changed.map(updateOf), missing };
  };
  const changedSince = (before: Map<LayerKey, number>): LayerKey[] => entries.filter((e) => cur.get(e.key)!.rev !== before.get(e.key)).map((e) => e.key);

  const clampOpacity = (v: number) => Math.min(1, Math.max(0, v));
  const cleanName = (v: unknown): string | null => {
    if (typeof v !== 'string') return null;
    const t = v.trim().slice(0, 255).trim();
    return t ? t : null;
  };

  /** 保存用の木（今の状態を書き込んだ新しい PSD）。 */
  const buildOut = (): Psd => {
    const out = applyStates(source, cur, pixelsOf);
    // 見本の絵（統合した画素）も、PSD の設定のままの数で書く
    out.imageData = compositePsd(source === psd ? out : view8(out)).image;
    return out;
  };

  // ---- process / preview の共通部 ---------------------------------------------------------------
  /** 直前の preview。同じ key・op・元の rev の process はこの結果を使い回す。 */
  let lastPreview: { key: LayerKey; srcRev: number; opJson: string; out: OpOutput } | null = null;

  const opContext = (ai: AiConfig | undefined, signal: AbortSignal | undefined, op?: LayerOp) => ({
    canvas: { width: psd.width, height: psd.height },
    ai: ai ? makeAi(ai) : undefined,
    matte: ai && op?.id === 'remove-bg' && op.params.mode === 'ai' ? makeMatte(ai) : undefined,
    render: (shapes: unknown, w: number, h: number, scale: number) => render(shapes as VectorShape[], w, h, scale),
    signal,
  });
  const throwIfAborted = (signal?: AbortSignal) => { if (signal?.aborted) throw cancelled(); };

  /** 1 枚に加工を掛ける。中止・ai_unavailable は投げる。 */
  const runOne = async (key: LayerKey, srcRev: number, op: LayerOp, ctx: ReturnType<typeof opContext>): Promise<OpOutput> => {
    const opJson = JSON.stringify(op);
    if (lastPreview && lastPreview.key === key && lastPreview.srcRev === srcRev && lastPreview.opJson === opJson) return lastPreview.out;
    // 加工は sRGB で掛け、結果は PSD の設定の数に戻して持つ
    const src = pixelsOf(key, srcRev)!;
    const srgb = shown(src);
    const out = await runOp(op, srgb, ctx);
    const px = color.keep({ data: out.image.data, width: out.image.width, height: out.image.height, left: out.left, top: out.top }, srgb, src);
    return { ...out, image: { data: px.data, width: px.width, height: px.height } };
  };

  return {
    open() {
      const c = composite();
      const layers: LayerInfo[] = entries.map((e) => {
        const s = base.get(e.key)!;
        const l = e.layer;
        const kind = kinds.get(e.key)!;
        const group = kind === 'group';
        const id = l.imageData;
        const sized = !group && hasSize(id);
        const hasPx = kind === 'raster';
        return {
          key: e.key,
          name: s.name,
          depth: e.depth,
          isGroup: group,
          hidden: s.hidden,
          opacity: s.opacity,
          blendMode: l.blendMode ?? null,
          thumb: group ? null : shown(makeThumb(id ?? null)),
          kind,
          hasPixels: hasPx,
          width: sized ? id!.width : 0,
          height: sized ? id!.height : 0,
          left: group ? 0 : (l.left ?? 0),
          top: group ? 0 : (l.top ?? 0),
          clipping: !!l.clipping,
          hasMask: !!l.mask,
          flat: hasPx ? flatOf(id!) : false,
        };
      });
      return { width: psd.width, height: psd.height, layers, states: statesList(), composite: c.image, warnings: c.warnings, color: color.info };
    },

    set(changes) {
      const before = snapshotRevs();
      for (const ch of changes) {
        const s = cur.get(ch.key);
        if (!s) continue;
        if (ch.hidden !== undefined) s.hidden = ch.hidden;
        if (ch.opacity !== undefined) s.opacity = clampOpacity(ch.opacity);
        if (ch.deleted !== undefined) s.deleted = ch.deleted;
        const nm = cleanName(ch.name);
        if (nm) s.name = nm;
        if (ch.rev === 0) s.rev = 0;
      }
      const changed = changedSince(before);
      evict();
      return result(changed);
    },

    state(states) {
      const before = snapshotRevs();
      const next = copyMap(base);
      const missing: LayerKey[] = [];
      for (const st of states) {
        const prev = cur.get(st.key);
        if (!prev) continue;
        let rev = typeof st.rev === 'number' ? st.rev : 0;
        if (rev !== 0 && !revOf(st.key, rev)) {
          // 捨てられた rev: 今の rev のまま。
          missing.push(st.key);
          rev = prev.rev;
        }
        next.set(st.key, {
          hidden: st.hidden,
          opacity: clampOpacity(st.opacity),
          deleted: st.deleted,
          name: cleanName(st.name) ?? base.get(st.key)!.name,
          rev,
        });
      }
      cur = next;
      const changed = changedSince(before);
      evict();
      return result(changed, missing);
    },

    states: statesList,

    save() {
      return writePsdUint8Array(buildOut(), { noBackground: true });
    },

    async upscale(scale, o = {}) {
      let ai: UpscaleAi | undefined;
      if (o.enlarge === 'ai') {
        if (!o.ai) throw new LayerOpError('ai_unavailable', 'AI サーバが必要です');
        const fn = makeAi(o.ai);
        ai = { enlarge: (img, nw, nh, s, signal) => enlargeWithAi(fn, img, nw, nh, s, signal) };
      }
      throwIfAborted(o.signal);
      const bytesOut = writePsdUint8Array(buildOut(), { noBackground: true });
      const common = { scale, render, vectorize, signal: o.signal, onProgress: o.onProgress };
      try {
        return ai ? await upscalePsd(bytesOut, { ...common, ai }) : await upscalePsd(bytesOut, common);
      } catch (e) {
        if (o.signal?.aborted) throw cancelled();
        throw e;
      }
    },

    async process(req, o = {}) {
      const { signal } = o;
      throwIfAborted(signal);
      // 対象の展開: 上から順に、グループは中の画素レイヤーへ。重複は 1 回。
      const isDeleted = (key: LayerKey): boolean => {
        const parts = key.split('/');
        for (let n = parts.length; n > 0; n--) if (cur.get(parts.slice(0, n).join('/'))?.deleted) return true;
        return false;
      };
      const targets: LayerKey[] = [];
      const seen = new Set<LayerKey>();
      const results: ProcessEntry[] = [];
      const add = (k: LayerKey) => { if (!seen.has(k)) { seen.add(k); targets.push(k); } };
      for (const k of req.keys) {
        const e = byKey.get(k);
        if (!e) continue;
        if (isGroup(e.layer)) {
          for (const d of entries) if (d.key.startsWith(k + '/') && canProcess(d.key) && !isDeleted(d.key)) add(d.key);
        } else add(k);
      }

      const ctx = opContext(req.ai, signal, req.op);
      const staged: { key: LayerKey; srcRev: number; out: OpOutput }[] = [];
      let stagedBytes = 0;
      const total = targets.length;
      let n = 0;
      for (const key of targets) {
        throwIfAborted(signal);
        const c = cur.get(key)!;
        const name = c.name;
        const entry = (e: Omit<ProcessEntry, 'key' | 'name'>) => results.push({ key, name, ...e });
        if (c.deleted) entry({ status: 'skipped', note: '消去されています' });
        else if (!canProcess(key)) entry({ status: 'skipped', note: KIND_REASON[kinds.get(key)!] });
        else {
          let out: OpOutput | null = null;
          try {
            out = await runOne(key, c.rev, req.op, ctx);
          } catch (e) {
            const code = (e as { code?: string }).code;
            if (signal?.aborted || code === 'cancelled') throw cancelled();
            // 全レイヤーで同じ失敗を繰り返さない（AI サーバに届かない・GPU が埋まっている）
            if (code === 'ai_unavailable' || code === 'gpu_busy') throw e;
            entry({ status: 'failed', note: e instanceof Error ? e.message : String(e) });
          }
          throwIfAborted(signal);
          if (out) {
            if (out.skipped) entry({ status: 'skipped', note: out.skipped });
            else {
              stagedBytes += out.image.data.length;
              if (stagedBytes > maxStaged) throw new LayerOpError('too_large', '一度に加工する枚数が多すぎます。分けて適用してください');
              staged.push({ key, srcRev: c.rev, out });
              entry({ status: 'done', note: out.note, warn: out.warn, report: out.report });
            }
          }
        }
        o.onProgress?.(++n, total, name);
        await yieldLoop(); // 中止の依頼を受け取れるように
      }
      throwIfAborted(signal);

      // ここまで状態は変えていない。全部終わったので 1 枚ずつ rev にする。
      const label = opLabel(req.op);
      for (const s of staged) {
        const px: LayerPixels = { data: s.out.image.data, width: s.out.image.width, height: s.out.image.height, left: s.out.left, top: s.out.top };
        cur.get(s.key)!.rev = addRev(s.key, px, [...chainOf(s.key, s.srcRev), label]);
      }
      evict();
      return { ...result(staged.map((s) => s.key)), results };
    },

    async preview(req, o = {}) {
      const { signal } = o;
      throwIfAborted(signal);
      const e = byKey.get(req.key);
      if (!e) throw new LayerOpError('internal', 'レイヤーが見つかりません');
      const c = cur.get(req.key)!;
      const px = pixelsOf(req.key, c.rev);
      const view = (replace?: LayerPixels): RGBAImage =>
        req.view === 'solo' ? soloImage(req.key, replace ?? px!) : composite(replace ? { key: req.key, px: replace } : undefined).image;
      if (!canProcess(req.key) || !px) {
        const before = px && req.view === 'solo' ? view() : composite().image;
        return { before, after: cloneImg(before), skipped: KIND_REASON[kinds.get(req.key)!] };
      }
      const ctx = opContext(req.ai, signal, req.op);
      let out: OpOutput;
      try {
        out = await runOne(req.key, c.rev, req.op, ctx);
      } catch (err) {
        if (signal?.aborted || (err as { code?: string }).code === 'cancelled') throw cancelled();
        throw err;
      }
      throwIfAborted(signal);
      lastPreview = { key: req.key, srcRev: c.rev, opJson: JSON.stringify(req.op), out };
      const before = view();
      if (out.skipped) return { before, after: cloneImg(before), skipped: out.skipped };
      const after = view({ data: out.image.data, width: out.image.width, height: out.image.height, left: out.left, top: out.top });
      return { before, after, note: out.note, warn: out.warn, report: out.report };
    },

    async export(keys, format, o = {}) {
      const { signal } = o;
      throwIfAborted(signal);
      // 書き出す物: keys と、グループなら中身。消去済みは除く。
      const included = new Set<LayerKey>();
      const isDel = (key: LayerKey) => cur.get(key)?.deleted ?? true;
      for (const k of keys) {
        const e = byKey.get(k);
        if (!e || isDel(k)) continue;
        included.add(k);
        if (isGroup(e.layer)) for (const d of entries) if (d.key.startsWith(k + '/') && !isDel(d.key)) included.add(d.key);
      }
      const ancestors = new Set<LayerKey>();
      for (const k of included) {
        const parts = k.split('/');
        for (let n = 1; n < parts.length; n++) ancestors.add(parts.slice(0, n).join('/'));
      }

      if (format === 'png') {
        const ov = new Map<LayerKey, Partial<LayerState>>(cur);
        for (const e of entries) if (!included.has(e.key) && !ancestors.has(e.key)) ov.set(e.key, { ...cur.get(e.key)!, hidden: true });
        // クリッピングされた層は土台に乗って見える。土台が書き出し対象でなければ、クリッピングなしで描く（選んだのに何も出ない、を無くす）。
        const declip = (children: Layer[] | undefined, prefix: number[]): Layer[] | undefined => {
          if (!children) return undefined;
          let baseOut = false; // 直下の非クリッピング層が書き出しに入っていない
          return children.map((l, i) => {
            const key = layerKey([...prefix, i]);
            const shown = included.has(key) || ancestors.has(key);
            if (!l.clipping) baseOut = !shown && !cur.get(key)?.deleted; // 消去した土台は今までどおり（乗っている層も出ない）
            const drop = !!l.clipping && baseOut && shown;
            const kids = l.children ? declip(l.children, [...prefix, i]) : undefined;
            return drop || kids ? { ...l, ...(drop ? { clipping: false } : {}), ...(kids ? { children: kids } : {}) } : l;
          });
        };
        const img = compositePsd({ ...psd, children: declip(psd.children, []) }, ov, pixelOverrides()).image;
        return { bytes: await encodePng(shown(img)), mime: 'image/png', ext: 'png' };
      }

      const build = async (children: Layer[] | undefined, prefix: number[]): Promise<SvgNode[]> => {
        const nodes: SvgNode[] = [];
        for (let i = 0; i < (children?.length ?? 0); i++) {
          throwIfAborted(signal);
          const key = layerKey([...prefix, i]);
          const c = cur.get(key)!;
          const l = children![i];
          if (c.deleted) continue;
          const isInc = included.has(key);
          if (!isInc && !ancestors.has(key)) continue;
          const node: SvgNode = { key, name: c.name, hidden: c.hidden, opacity: c.opacity, blendMode: l.blendMode ?? null, left: 0, top: 0 };
          if (isGroup(l)) {
            node.children = await build(l.children, [...prefix, i]);
            if (!isInc && !node.children.length) continue;
          } else {
            const px = pixelsOf(key, c.rev);
            node.left = px?.left ?? 0;
            node.top = px?.top ?? 0;
            if (!px) node.note = KIND_REASON[kinds.get(key)!];
            else {
              try {
                node.shapes = vectorize(shown(px), px.width, px.height, LAYER_VECTORIZE_OPTIONS).vector.shapes;
              } catch (err) {
                node.note = `ベクター化に失敗しました: ${err instanceof Error ? err.message : err}`;
              }
              await yieldLoop();
            }
          }
          nodes.push(node);
        }
        return nodes;
      };
      const svg = buildLayersSvg(psd.width, psd.height, await build(psd.children, []));
      return { bytes: new TextEncoder().encode(svg), mime: 'image/svg+xml', ext: 'svg' };
    },
  };
}

// ---------------------------------------------------------------------------------------------
// 依頼の受け付け（順番・中止・transfer）。worker の外（Node の試験）でも動く。

const toTransferable = (u: Uint8Array): ArrayBuffer => {
  const b = u.buffer as ArrayBuffer;
  return u.byteOffset === 0 && u.byteLength === b.byteLength ? b : b.slice(u.byteOffset, u.byteOffset + u.byteLength);
};

const KNOWN_CODES: readonly string[] = ['cancelled', 'ai_unavailable', 'gpu_busy', 'too_large', 'engine_failed', 'internal'];
function errorReply(id: number, e: unknown, aborted: boolean): DocReply {
  if (aborted) return { id, type: 'error', message: '中止しました', code: 'cancelled' };
  const message = e instanceof Error ? e.message : String(e);
  const raw = (e as { code?: unknown } | null)?.code;
  const code: DocErrorCode = typeof raw === 'string' && KNOWN_CODES.includes(raw) ? (raw as DocErrorCode) : 'internal';
  return { id, type: 'error', message, code };
}

export interface DocServer {
  /** 依頼を 1 つ受ける。cancel 以外は届いた順に 1 つずつ処理する（process の途中の set などは終わるまで待たせる）。 */
  handle(m: DocRequest): void;
  /** 今ある依頼がすべて返信されるまで待つ（試験用）。 */
  idle(): Promise<void>;
}

/**
 * post は返信（と progress）の送り先。transfer は画素のバッファ。
 * - 依頼は届いた順に 1 つずつ。cancel だけ割り込んで target の AbortController を倒す（待ち行列の中でも始まる前に error になる）。
 * - 新しい preview が来たら、前の preview（待ちでも実行中でも）は中止（code 'cancelled'）にして捨てる。
 */
export function createDocServer(post: (m: DocReply, transfer: Transferable[]) => void, deps: DocumentDeps = {}): DocServer {
  let doc: PsdDocument | null = null;
  const controllers = new Map<number, AbortController>();
  const previews = new Set<number>();
  let tail: Promise<void> = Promise.resolve();
  const need = (): PsdDocument => { if (!doc) throw new LayerOpError('internal', 'PSD が開かれていません'); return doc; };

  const thumbs = (updates: LayerUpdate[]): Transferable[] => updates.flatMap((u) => (u.thumb ? [u.thumb.data.buffer as ArrayBuffer] : []));

  async function run(m: Exclude<DocRequest, { type: 'cancel' }>, ctl: AbortController): Promise<void> {
    const { signal } = ctl;
    const progress = (done: number, total: number, name: string) => post({ id: m.id, type: 'progress', done, total, name }, []);
    switch (m.type) {
      case 'open': {
        doc = createDocument(m.bytes, deps);
        const r = doc.open();
        const tr: Transferable[] = [r.composite.data.buffer as ArrayBuffer];
        for (const l of r.layers) if (l.thumb) tr.push(l.thumb.data.buffer as ArrayBuffer);
        post({ id: m.id, type: 'ok', op: 'open', ...r }, tr);
        return;
      }
      case 'set':
      case 'state': {
        const r = m.type === 'set' ? need().set(m.changes) : need().state(m.states);
        post({ id: m.id, type: 'ok', op: m.type, ...r }, [r.composite.data.buffer as ArrayBuffer, ...thumbs(r.updates)]);
        return;
      }
      case 'save': {
        const bytes = toTransferable(need().save());
        post({ id: m.id, type: 'ok', op: 'save', bytes }, [bytes]);
        return;
      }
      case 'upscale': {
        if (signal.aborted) throw cancelled();
        const r = await need().upscale(m.scale, { enlarge: m.enlarge, ai: m.ai, signal, onProgress: progress });
        const bytes = toTransferable(r.bytes);
        post({ id: m.id, type: 'ok', op: 'upscale', bytes, report: r.report, warnings: r.warnings, scale: r.scale }, [bytes]);
        return;
      }
      case 'process': {
        const r = await need().process({ keys: m.keys, op: m.op, ai: m.ai }, { signal, onProgress: progress });
        post({ id: m.id, type: 'ok', op: 'process', ...r }, [r.composite.data.buffer as ArrayBuffer, ...thumbs(r.updates)]);
        return;
      }
      case 'preview': {
        const r = await need().preview({ key: m.key, op: m.op, view: m.view, ai: m.ai }, { signal });
        post({ id: m.id, type: 'ok', op: 'preview', ...r }, [r.before.data.buffer as ArrayBuffer, r.after.data.buffer as ArrayBuffer]);
        return;
      }
      case 'export': {
        const r = await need().export(m.keys, m.format, { signal });
        const bytes = toTransferable(r.bytes);
        post({ id: m.id, type: 'ok', op: 'export', bytes, mime: r.mime, ext: r.ext }, [bytes]);
        return;
      }
    }
  }

  return {
    handle(m) {
      if (m.type === 'cancel') {
        controllers.get(m.target)?.abort();
        post({ id: m.id, type: 'ok', op: 'cancel' }, []);
        return;
      }
      const ctl = new AbortController();
      controllers.set(m.id, ctl);
      if (m.type === 'preview') {
        for (const id of previews) controllers.get(id)?.abort();
        previews.add(m.id);
      }
      const cancellable = m.type === 'process' || m.type === 'preview' || m.type === 'upscale' || m.type === 'export';
      tail = tail
        .then(async () => {
          if (cancellable && ctl.signal.aborted) throw cancelled();
          await run(m, ctl);
        })
        .catch((e) => post(errorReply(m.id, e, ctl.signal.aborted && cancellable), []))
        .finally(() => {
          controllers.delete(m.id);
          previews.delete(m.id);
        });
    },
    idle: () => tail,
  };
}

// ---------------------------------------------------------------------------------------------
// worker 配線（Node の試験で import されたときは何もしない）

if (typeof WorkerGlobalScope !== 'undefined' && typeof self !== 'undefined' && self instanceof WorkerGlobalScope) {
  const ctx = self as unknown as DedicatedWorkerGlobalScope;
  const server = createDocServer((m, tr) => ctx.postMessage(m, tr));
  ctx.onmessage = (e: MessageEvent<DocRequest>) => server.handle(e.data);
}
