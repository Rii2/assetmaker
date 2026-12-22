// パーツ分けの頼みごとの処理（Phase 6・契約 §3.8）。DOM なし・Node で直接呼べる。parts-worker.ts が onmessage につなぐ。
import type { RGBAImage } from '../core/types.ts';
import type { Mask } from '../cutout/types.ts';
import { exportParts, cutPart } from './export.ts';
import { createHistory, type PartsHistory } from './history.ts';
import { clipMask, cropMask, isEmptyMask } from './mask.ts';
import { renderOverlay } from './overlay.ts';
import { autoCandidates, backgroundMask, dropBackgroundCandidates, floodSelect, lassoSelect, lineMask } from './select.ts';
import { sourceFromPsd } from '../rig/source.ts';
import { splitWithOriginal } from '../see-through/split.ts';
import { addPart, applySelection, brushPart, createState, movePart, removePart, restMask, snapshot, subtractAbove, updatePart } from './state.ts';
import {
  PARTS_MAX, PARTS_MAX_PIXELS, PartsError,
  type Candidate, type PartMask, type PartsReply, type PartsRequest, type PartsState,
} from './types.ts';

export interface HandlerDeps {
  encodePng(img: RGBAImage): Promise<Uint8Array>;
}

type Post = (r: PartsReply, transfer?: Transferable[]) => void;

const NOT_OPEN = new PartsError('internal', '画像が開かれていません');

const toBuffer = (u: Uint8Array): ArrayBuffer => (u.byteOffset === 0 && u.byteLength === u.buffer.byteLength ? u.buffer : u.slice().buffer) as ArrayBuffer;

/** 状態を変える頼みごと。1 つずつ順に流す（線のマスクを作る間に押した 2 回目のクリックを捨てないため）。open・cancel・絵の返事は待たせない。 */
const SERIAL: ReadonlySet<PartsRequest['type']> = new Set<PartsRequest['type']>([
  'add-part', 'remove-part', 'update-part', 'move-part', 'select-region', 'select-lasso', 'select-mask', 'brush', 'subtract-above', 'rest-to-part',
  'auto', 'autosplit', 'candidates', 'undo', 'redo', 'clear', 'dump', 'load',
]);

export function createPartsHandler(deps: HandlerDeps): { handle(req: PartsRequest, post: Post): Promise<void> } {
  let img: RGBAImage | null = null;
  let alpha = new Uint8Array(0);
  /** 被写体のアルファ（alpha から一色の背景を 0 にした物）。割合・残りの分母はこちら。open で 1 度だけ求める。 */
  let subj = new Uint8Array(0);
  let history: PartsHistory | null = null;
  let lines: Mask | null = null;
  let latestOverlay = -1;
  /** 走っている頼みごと（cancel の相手）。 */
  const running = new Map<number, AbortController>();
  /** 走っている（待っている）SERIAL の最後の終わり。無ければ null。 */
  let tail: Promise<void> | null = null;
  const tick = () => new Promise<void>((r) => setTimeout(r, 0));
  const cancelled = () => new PartsError('cancelled', '中止しました');
  /** 頼みごとを始めたときの履歴と状態。待ちのあとにこれと違えば、古い結果は入れない。 */
  const begin = () => { const h = need().history; return { h, st: h.state }; };
  /** commit の直前に 1 度手放し（届いている cancel を処理させ）、中止・入れ替わりがあれば cancelled を投げる。 */
  const settle = async (b: { h: PartsHistory; st: PartsState }, signal: AbortSignal) => {
    await tick();
    if (signal.aborted || history !== b.h || b.h.state !== b.st) throw cancelled();
  };

  const need = () => {
    if (!img || !history) throw NOT_OPEN;
    return { img, history };
  };

  /** 状態を積んで state の返事を出す。 */
  const commit = (id: number, post: Post, next: PartsState, o: { activeId?: string; note?: string } = {}) => {
    const h = need().history;
    h.push(next);
    reply(id, post, o);
  };
  const reply = (id: number, post: Post, o: { activeId?: string; note?: string } = {}) => {
    const h = need().history;
    const r: PartsReply = { id, type: 'state', state: snapshot(h.state, subj, { canUndo: h.canUndo, canRedo: h.canRedo }, o.note) };
    if (o.activeId) r.activeId = o.activeId;
    post(r);
  };

  /** 候補（部分マスク）をそれぞれ新しいパーツにする。奥（大きい候補）から入れるので、先頭の候補が一番奥になる。 */
  const addCandidates = (id: number, post: Post, masks: PartMask[], noun: string) => {
    const { history: h } = need();
    let s = h.state;
    const room = PARTS_MAX - s.parts.length;
    if (masks.length > 0 && room <= 0) throw new PartsError('too_many', `パーツは ${PARTS_MAX} 個までです`);
    const use = masks.slice(0, Math.max(0, room));
    let first: string | undefined;
    let top = 0;
    for (const p of s.parts) { const m = /^候補 (\d+)$/.exec(p.name); if (m) top = Math.max(top, Number(m[1])); }
    use.forEach((m, i) => {
      const r = addPart(s, { name: `候補 ${top + i + 1}`, kind: 'custom', mask: m });
      s = r.state;
      if (first === undefined) first = r.id;
    });
    if (use.length === 0) { reply(id, post, { note: `${noun}を出せませんでした` }); return; }
    const cut = masks.length > use.length ? `（上限のため ${use.length} 個だけ入れました）` : '';
    commit(id, post, s, { activeId: first, note: `候補を ${use.length} 個出しました${cut}` });
  };

  const run = async (req: PartsRequest, post: Post, signal: AbortSignal): Promise<void> => {
    const id = req.id;
    switch (req.type) {
      case 'cancel': return;
      case 'open': {
        const { width, height } = req.image;
        const opts = { keep: req.keep === true };
        if (!(width >= 0 && height >= 0) || !Number.isInteger(width) || !Number.isInteger(height)) throw new PartsError('internal', '画像の大きさが正しくありません');
        if (width * height > PARTS_MAX_PIXELS) throw new PartsError('too_large', `画像が大きすぎます（${PARTS_MAX_PIXELS / 10_000} 万画素まで）`);
        const data = new Uint8ClampedArray(req.image.data);
        if (data.length !== width * height * 4) throw new PartsError('internal', '画像のデータの長さが大きさと合いません');
        img = { data, width, height };
        alpha = new Uint8Array(width * height);
        for (let i = 0; i < alpha.length; i++) alpha[i] = data[i * 4 + 3];
        subj = alpha;
        const bgm = backgroundMask(img);
        if (bgm) { subj = alpha.slice(); for (let i = 0; i < subj.length; i++) if (bgm[i]) subj[i] = 0; }
        const prev = history?.state;
        history = createHistory(opts.keep && prev && prev.width === width && prev.height === height ? prev : createState(width, height));
        lines = null;
        reply(id, post);
        return;
      }
      case 'add-part': {
        const { history: h } = need();
        const r = addPart(h.state, { name: req.name, kind: req.kind });
        commit(id, post, r.state, { activeId: r.id });
        return;
      }
      case 'remove-part': commit(id, post, removePart(need().history.state, req.partId)); return;
      case 'update-part': commit(id, post, updatePart(need().history.state, req.partId, { name: req.name, kind: req.kind, visible: req.visible })); return;
      case 'move-part': commit(id, post, movePart(need().history.state, req.partId, req.toIndex)); return;
      case 'select-region': {
        const { img: im, history: h } = need();
        if (!h.state.parts.some((p) => p.id === req.partId)) { reply(id, post, { note: 'パーツが見つかりません' }); return; }
        const b = begin();
        await tick(); // 合間に cancel を受け取れるように
        if (signal.aborted) throw cancelled();
        if (req.options.includeLines && !lines) lines = lineMask(im);
        const sel = floodSelect(im, req.x, req.y, req.options, req.options.includeLines ? lines ?? undefined : undefined);
        await settle(b, signal);
        if (isEmptyMask(sel)) { reply(id, post, { note: '選べる所がありませんでした' }); return; }
        commit(id, post, applySelection(h.state, req.partId, sel, req.op), { activeId: req.partId });
        return;
      }
      case 'select-lasso': {
        const { history: h } = need();
        if (!h.state.parts.some((p) => p.id === req.partId)) { reply(id, post, { note: 'パーツが見つかりません' }); return; }
        const sel = lassoSelect(h.state.width, h.state.height, req.points);
        if (isEmptyMask(sel)) { reply(id, post, { note: '選べる所がありませんでした' }); return; }
        commit(id, post, applySelection(h.state, req.partId, sel, req.op), { activeId: req.partId });
        return;
      }
      case 'select-mask': {
        const { history: h } = need();
        if (!h.state.parts.some((p) => p.id === req.partId)) { reply(id, post, { note: 'パーツが見つかりません' }); return; }
        const { width, height } = req.mask;
        if (width !== h.state.width || height !== h.state.height) throw new PartsError('engine_failed', `AI のマスクの大きさが合いません（${width}×${height}）`);
        const data = new Uint8Array(req.mask.data);
        if (data.length !== width * height) throw new PartsError('engine_failed', 'AI のマスクのデータの長さが合いません');
        const sel = cropMask({ data, width, height });
        if (isEmptyMask(sel)) { reply(id, post, { note: '選べる所がありませんでした' }); return; }
        commit(id, post, applySelection(h.state, req.partId, sel, req.op), { activeId: req.partId });
        return;
      }
      case 'brush': {
        const { history: h } = need();
        const next = brushPart(h.state, req.partId, req.stroke, alpha);
        if (next === h.state) { reply(id, post); return; }
        commit(id, post, next, { activeId: req.partId });
        return;
      }
      case 'subtract-above': commit(id, post, subtractAbove(need().history.state, req.partId), { activeId: req.partId }); return;
      case 'rest-to-part': {
        const { history: h } = need();
        const rest = restMask(h.state, subj);
        if (isEmptyMask(rest)) { reply(id, post, { note: 'どのパーツにも入っていない所はありません' }); return; }
        const added = addPart(h.state, { name: req.name, kind: 'custom', mask: rest });
        commit(id, post, movePart(added.state, added.id, added.state.parts.length - 1), { activeId: added.id });
        return;
      }
      case 'auto': {
        const { img: im } = need();
        const b = begin();
        post({ id, type: 'progress', done: 0, total: 1, label: '候補を作っています' });
        await tick();
        if (signal.aborted) throw cancelled();
        const cands: Candidate[] = autoCandidates(im, req.options);
        await settle(b, signal);
        addCandidates(id, post, cands.map((c) => c.mask), '候補');
        return;
      }
      case 'autosplit': {
        const { img: im, history: h0 } = need();
        const b = begin();
        post({ id, type: 'progress', done: 0, total: 1, label: 'パーツにしています' });
        await tick();
        if (signal.aborted) throw cancelled();
        const r = splitWithOriginal(sourceFromPsd(new Uint8Array(req.psd), 'autosplit'), im, signal);
        // 奥から足す（足した物が一番手前になる）。見えている所が無い物は入れない
        const use = r.parts.map((p) => ({ p, mask: cropMask({ data: p.visible, width: p.image.width, height: p.image.height }) })).filter((e) => !isEmptyMask(e.mask));
        if (use.length === 0) throw new PartsError('engine_failed', 'AI の結果からパーツを作れませんでした');
        let s: PartsState = { ...createState(im.width, im.height), nextId: h0.state.nextId };
        for (const { p, mask } of use.slice(0, PARTS_MAX).reverse()) {
          s = addPart(s, { name: p.name, kind: p.kind, mask: { ...mask, x: mask.x + p.x, y: mask.y + p.y }, layer: { image: p.image, x: p.x, y: p.y, visible: p.visible } }).state;
        }
        await settle(b, signal);
        commit(id, post, s, { activeId: s.parts[0].id, note: [`${s.parts.length} 個のパーツに分けました`, ...r.notes.slice(1)].join('。') });
        return;
      }
      case 'candidates': {
        const b = begin();
        const h = b.h;
        const masks: PartMask[] = [];
        for (const m of req.masks) {
          if (!(m.width > 0 && m.height > 0) || m.data.byteLength !== m.width * m.height) continue;
          const c = clipMask({ x: m.x, y: m.y, width: m.width, height: m.height, data: new Uint8Array(m.data) }, h.state.width, h.state.height);
          if (!isEmptyMask(c)) masks.push(c);
        }
        await settle(b, signal);
        addCandidates(id, post, dropBackgroundCandidates(masks, subj, h.state.width, h.state.height), '候補');
        return;
      }
      case 'undo': {
        const { history: h } = need();
        h.undo();
        reply(id, post);
        return;
      }
      case 'redo': {
        const { history: h } = need();
        h.redo();
        reply(id, post);
        return;
      }
      case 'clear': {
        const { history: h } = need();
        commit(id, post, createState(h.state.width, h.state.height));
        return;
      }
      case 'dump': post({ id, type: 'dump', state: need().history.state }); return;
      case 'load': {
        const { history: h } = need();
        const s = req.state;
        if (s.width !== h.state.width || s.height !== h.state.height) throw new PartsError('internal', 'パーツの大きさが絵と合いません');
        h.clear(s);
        reply(id, post, { activeId: s.parts[0]?.id });
        return;
      }
      case 'overlay': {
        const { history: h } = need();
        latestOverlay = id;
        // あとから来た頼みごと（連打）があれば、古い方は飛ばす。受け取りの順を進めるため 1 度だけ手放す。
        await new Promise<void>((r) => setTimeout(r, 0));
        if (latestOverlay !== id) return;
        const image = renderOverlay(h.state, alpha, req.options, req.activeId);
        if (!image) { post({ id, type: 'overlay', image: null }); return; }
        post({ id, type: 'overlay', image: { data: image.data.buffer as ArrayBuffer, width: image.width, height: image.height } }, [image.data.buffer as ArrayBuffer]);
        return;
      }
      case 'cut': {
        const { img: im, history: h } = need();
        const idx = h.state.parts.findIndex((p) => p.id === req.partId);
        if (idx < 0) throw new PartsError('internal', 'パーツが見つかりません');
        const exclude = req.exclusive ? h.state.parts.slice(0, idx).filter((p) => p.visible || req.onlyVisible === false).map((p) => p.mask).filter((m) => !isEmptyMask(m)) : undefined;
        const r = cutPart(im, h.state.parts[idx], { trim: req.trim, exclude });
        post({ id, type: 'cut', image: { data: r.image.data.buffer as ArrayBuffer, width: r.image.width, height: r.image.height }, x: r.x, y: r.y }, [r.image.data.buffer as ArrayBuffer]);
        return;
      }
      case 'export': {
        const { img: im, history: h } = need();
        const r = await exportParts(im, req.name, h.state, req.options, {
          encodePng: deps.encodePng,
          onProgress: (done, total, label) => post({ id, type: 'progress', done, total, label }),
          signal,
        });
        if (signal.aborted) throw cancelled();
        const files = r.files.map((f) => ({ name: f.name, data: toBuffer(f.data) }));
        post({ id, type: 'export', files, manifest: r.manifest }, files.map((f) => f.data));
        return;
      }
      default:
        throw new PartsError('internal', `知らない頼みごとです（${String((req as { type?: unknown }).type)}）`);
    }
  };

  return {
    async handle(req, post) {
      if (req.type === 'cancel') { running.get(req.target)?.abort(); return; }
      const ac = new AbortController();
      running.set(req.id, ac);
      let release = () => {};
      let mine: Promise<void> | null = null;
      const before = SERIAL.has(req.type) ? tail : null;
      if (SERIAL.has(req.type)) tail = mine = new Promise<void>((r) => { release = r; });
      try {
        if (before) {
          const h = history;
          await before;
          if (ac.signal.aborted || history !== h) throw cancelled(); // 待つ間に中止・別の絵
        }
        await run(req, post, ac.signal);
      } catch (e) {
        const err = e instanceof PartsError ? e : null;
        post({ id: req.id, type: 'error', code: err ? err.code : 'internal', message: e instanceof Error ? e.message : String(e) });
      } finally {
        release();
        if (tail === mine && mine) tail = null;
        if (running.get(req.id) === ac) running.delete(req.id);
      }
    },
  };
}
