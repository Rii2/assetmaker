/// <reference lib="webworker" />
// PSD 文書 worker: 開く → レイヤーの表示/不透明度/削除を編集 → 合成 → 保存・拡大。
// 処理本体は createDocument()（Node の試験からも直接呼べる）。worker としての配線は末尾。
import { readPsd, writePsdUint8Array, type Layer, type Psd } from 'ag-psd';
import { vectorize as coreVectorize } from './core/pipeline.ts';
import { resize } from './core/resample.ts';
import type { RGBAImage } from './core/types.ts';
// import するだけで initializeCanvas が走る（canvas 無しの ImageData 風実装）。
import { upscalePsd, type UpscaleReportEntry, type VectorizeFn } from './export/psd.ts';
import { renderCanvas, type Renderer } from './export/render.ts';
import { baseState, compositePsd, isGroup, layerKey, listLayers, type CompositeImage, type LayerKey, type LayerState } from './export/psd-composite.ts';

export const THUMB_EDGE = 48;

export interface DocumentDeps {
  /** 既定は OffscreenCanvas 版。Node の試験では renderSharp を渡す。 */
  render?: Renderer;
  vectorize?: VectorizeFn;
}

export interface LayerInfo {
  key: LayerKey;
  name: string;
  depth: number;
  isGroup: boolean;
  hidden: boolean;
  opacity: number;
  blendMode: string | null;
  thumb: CompositeImage | null;
}

export interface OpenResult {
  width: number;
  height: number;
  layers: LayerInfo[]; // 上から順
  composite: CompositeImage;
  warnings: string[];
}
export interface SetResult { composite: CompositeImage; warnings: string[] }
export interface StateEntry { key: LayerKey; hidden: boolean; opacity: number; deleted: boolean }
export interface UpscaleResult { bytes: Uint8Array; report: UpscaleReportEntry[]; warnings: string[]; scale: number }

export interface PsdDocument {
  open(): OpenResult;
  set(changes: { key: LayerKey; hidden?: boolean; opacity?: number; deleted?: boolean }[]): SetResult;
  state(states: StateEntry[]): SetResult;
  save(): Uint8Array;
  upscale(scale: number): Promise<UpscaleResult>;
  /** 現在の状態（画面の保存/履歴用）。 */
  states(): StateEntry[];
}

const asRGBA = (p: { data: ArrayLike<number>; width: number; height: number }): RGBAImage => ({
  data: p.data instanceof Uint8ClampedArray ? p.data : new Uint8ClampedArray(p.data as ArrayLike<number>),
  width: p.width,
  height: p.height,
});

function makeThumb(l: Layer): CompositeImage | null {
  const id = l.imageData;
  if (isGroup(l) || !id || !id.width || !id.height) return null;
  const img = asRGBA(id);
  const k = Math.min(1, THUMB_EDGE / Math.max(id.width, id.height));
  const w = Math.max(1, Math.round(id.width * k)), h = Math.max(1, Math.round(id.height * k));
  return k === 1 ? { data: new Uint8ClampedArray(img.data), width: w, height: h } : resize(img, w, h);
}

/** 状態を反映した新しい木（元は触らない）。deleted は外し、hidden/opacity を書き込む。画素バッファは共有。 */
function applyStates(psd: Psd, states: Map<LayerKey, LayerState>): Psd {
  const walk = (children: Layer[] | undefined, prefix: number[]): Layer[] | undefined => {
    if (!children) return undefined;
    const out: Layer[] = [];
    children.forEach((l, i) => {
      const key = layerKey([...prefix, i]);
      const s = states.get(key);
      if (s?.deleted) return;
      const c: Layer = { ...l };
      if (s) { c.hidden = s.hidden; c.opacity = s.opacity; }
      if (l.children) c.children = walk(l.children, [...prefix, i]);
      out.push(c);
    });
    return out;
  };
  return { ...psd, children: walk(psd.children, []) };
}

export function createDocument(bytes: ArrayBuffer | Uint8Array, deps: DocumentDeps = {}): PsdDocument {
  const render = deps.render ?? renderCanvas;
  const vectorize: VectorizeFn = deps.vectorize ?? ((input, w, h, opts) => coreVectorize(input, w, h, opts));
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const psd = readPsd(u8, { useImageData: true, skipThumbnail: true });
  const entries = listLayers(psd);
  const base = new Map<LayerKey, LayerState>(entries.map((e) => [e.key, baseState(e.layer)]));
  let cur = new Map<LayerKey, LayerState>([...base].map(([k, v]) => [k, { ...v }]));

  const overrides = () => new Map<LayerKey, Partial<LayerState>>(cur);
  const composite = (): SetResult => {
    const r = compositePsd(psd, overrides());
    return { composite: r.image, warnings: r.warnings };
  };
  const statesList = (): StateEntry[] => entries.map((e) => ({ key: e.key, ...cur.get(e.key)! }));

  return {
    open() {
      const c = composite();
      const layers: LayerInfo[] = entries.map((e) => {
        const s = base.get(e.key)!;
        return {
          key: e.key,
          name: e.layer.name ?? '',
          depth: e.depth,
          isGroup: isGroup(e.layer),
          hidden: s.hidden,
          opacity: s.opacity,
          blendMode: e.layer.blendMode ?? null,
          thumb: makeThumb(e.layer),
        };
      });
      return { width: psd.width, height: psd.height, layers, composite: c.composite, warnings: c.warnings };
    },
    set(changes) {
      for (const ch of changes) {
        const s = cur.get(ch.key);
        if (!s) continue;
        if (ch.hidden !== undefined) s.hidden = ch.hidden;
        if (ch.opacity !== undefined) s.opacity = Math.min(1, Math.max(0, ch.opacity));
        if (ch.deleted !== undefined) s.deleted = ch.deleted;
      }
      return composite();
    },
    state(states) {
      cur = new Map<LayerKey, LayerState>([...base].map(([k, v]) => [k, { ...v }]));
      for (const st of states) {
        if (!cur.has(st.key)) continue;
        cur.set(st.key, { hidden: st.hidden, opacity: Math.min(1, Math.max(0, st.opacity)), deleted: st.deleted });
      }
      return composite();
    },
    states: statesList,
    save() {
      const out = applyStates(psd, cur);
      out.imageData = compositePsd(out).image;
      return writePsdUint8Array(out, { noBackground: true });
    },
    async upscale(scale) {
      const out = applyStates(psd, cur);
      out.imageData = compositePsd(out).image;
      const bytesOut = writePsdUint8Array(out, { noBackground: true });
      return upscalePsd(bytesOut, { scale, render, vectorize });
    },
  };
}

// ---------------------------------------------------------------------------------------------
// worker 配線（Node の試験で import されたときは何もしない）

type Req =
  | { id: number; type: 'open'; bytes: ArrayBuffer }
  | { id: number; type: 'set'; changes: { key: LayerKey; hidden?: boolean; opacity?: number; deleted?: boolean }[] }
  | { id: number; type: 'state'; states: StateEntry[] }
  | { id: number; type: 'save' }
  | { id: number; type: 'upscale'; scale: number };

export type DocReply =
  | { id: number; type: 'ok'; op: 'open' } & OpenResult
  | { id: number; type: 'ok'; op: 'set' | 'state' } & SetResult
  | { id: number; type: 'ok'; op: 'save'; bytes: ArrayBuffer }
  | { id: number; type: 'ok'; op: 'upscale'; bytes: ArrayBuffer; report: UpscaleReportEntry[]; warnings: string[]; scale: number }
  | { id: number; type: 'error'; message: string };

const toTransferable = (u: Uint8Array): ArrayBuffer => {
  const b = u.buffer as ArrayBuffer;
  return u.byteOffset === 0 && u.byteLength === b.byteLength ? b : b.slice(u.byteOffset, u.byteOffset + u.byteLength);
};

if (typeof WorkerGlobalScope !== 'undefined' && typeof self !== 'undefined' && self instanceof WorkerGlobalScope) {
  const ctx = self as unknown as DedicatedWorkerGlobalScope;
  let doc: PsdDocument | null = null;
  const post = (m: DocReply, tr: Transferable[] = []) => ctx.postMessage(m, tr);
  const need = () => { if (!doc) throw new Error('PSD が開かれていません'); return doc; };

  ctx.onmessage = async (e: MessageEvent<Req>) => {
    const m = e.data;
    try {
      switch (m.type) {
        case 'open': {
          doc = createDocument(m.bytes);
          const r = doc.open();
          const tr: Transferable[] = [r.composite.data.buffer];
          for (const l of r.layers) if (l.thumb) tr.push(l.thumb.data.buffer);
          post({ id: m.id, type: 'ok', op: 'open', ...r }, tr);
          break;
        }
        case 'set':
        case 'state': {
          const r = m.type === 'set' ? need().set(m.changes) : need().state(m.states);
          post({ id: m.id, type: 'ok', op: m.type, ...r }, [r.composite.data.buffer]);
          break;
        }
        case 'save': {
          const bytes = toTransferable(need().save());
          post({ id: m.id, type: 'ok', op: 'save', bytes }, [bytes]);
          break;
        }
        case 'upscale': {
          const r = await need().upscale(m.scale);
          const bytes = toTransferable(r.bytes);
          post({ id: m.id, type: 'ok', op: 'upscale', bytes, report: r.report, warnings: r.warnings, scale: r.scale }, [bytes]);
          break;
        }
      }
    } catch (err) {
      post({ id: (m as { id: number }).id, type: 'error', message: err instanceof Error ? err.message : String(err) });
    }
  };
}
