import { hierarchy, pack } from 'd3-hierarchy';
import { rgbToOklab } from './core/color.ts';
import { makePaletteMatcher } from './core/palette-edits.ts';
import type { PaletteEdits, RGB, VectorImage } from './core/types.ts';
import { normalizeHex } from './color/palette-io.ts';
import { svgPathData } from './export/vector.ts';
import type { Viewer } from './viewer.ts';

// =============================================================================================
// パレット編集（円・一覧・キャンバス選択・元に戻す/やり直す）
//
// 編集の持ち主はこのモジュール。main.ts は
//   - run() の前に sync(指紋) を呼ぶ（量子化に効く設定・入力画像が変わったら編集を捨てる）
//   - ベクター化の依頼に edits() を載せる
//   - 結果が出たら setResult(vector, 依頼に載せた edits) を呼ぶ
// だけ。編集が変わると host.onEdits(trace) が呼ばれる（trace=true なら再ベクター化が要る）。
// recolor だけの変更は再トレースせず、結果の shapes の色を直接差し替えて host.refresh() を呼ぶ。

type Key = number; // (r << 16) | (g << 8) | b
const keyOf = (c: RGB): Key => (c.r << 16) | (c.g << 8) | c.b;
const rgbOf = (k: Key): RGB => ({ r: (k >> 16) & 255, g: (k >> 8) & 255, b: k & 255 });
const hexOf = (k: Key) => '#' + k.toString(16).padStart(6, '0');
const pct = (share: number) => `${(share * 100).toFixed(share < 0.01 ? 2 : 1)}%`;
const textOn = (k: Key) => {
  const { r, g, b } = rgbOf(k);
  return 0.299 * r + 0.587 * g + 0.114 * b > 150 ? '#000' : '#fff';
};

const emptyEdits = (): PaletteEdits => ({ merges: [], removes: [], recolors: [] });
const cloneEdits = (e: PaletteEdits): PaletteEdits => ({
  merges: e.merges.map(([a, b]) => [{ ...a }, { ...b }]),
  removes: e.removes.map((c) => ({ ...c })),
  recolors: e.recolors.map(([a, b]) => [{ ...a }, { ...b }]),
});
const isEmpty = (e: PaletteEdits) => !e.merges.length && !e.removes.length && !e.recolors.length;
/** 再トレースが要る部分（merges・removes）の署名。recolors は含めない。 */
const traceSig = (e: PaletteEdits) =>
  JSON.stringify([e.merges.map(([a, b]) => [keyOf(a), keyOf(b)]), e.removes.map(keyOf).sort((a, b) => a - b)]);
const recolorSig = (e: PaletteEdits) => JSON.stringify(e.recolors.map(([a, b]) => [keyOf(a), keyOf(b)]).sort((a, b) => a[0] - b[0]));

/**
 * 編集の色を新しい基準パレットの色へ写し直す（完全一致が先、なければ OKLab で近い色。エンジンと同じ matcher）。
 * 写せなかった編集は外して dropped に数える。結合は同じ色に解決されたもの・循環するもの・同じ元の重複を捨てる。
 * recolor の「変更後の色」は表示色なので写さない。
 */
function remapEdits(e: PaletteEdits, palette: { r: number; g: number; b: number }[]): { edits: PaletteEdits; dropped: number } {
  const match = makePaletteMatcher(palette);
  const toKey = (c: RGB): Key | -1 => {
    const i = match(c);
    return i < 0 ? -1 : keyOf(palette[i]);
  };
  let dropped = 0;
  const merges: [RGB, RGB][] = [];
  const into = new Map<Key, Key>();
  const reaches = (from: Key, target: Key) => {
    for (let i = 0, k = from; i < 64; i++) {
      if (k === target) return true;
      const n = into.get(k);
      if (n === undefined) return false;
      k = n;
    }
    return true;
  };
  for (const [a, b] of e.merges) {
    const f = toKey(a), t = toKey(b);
    if (f < 0 || t < 0) { dropped++; continue; }
    if (f === t || into.has(f) || reaches(t, f)) continue; // 同じ色になった・同じ元の重複・循環
    into.set(f, t);
    merges.push([rgbOf(f), rgbOf(t)]);
  }
  const removeKeys = new Set<Key>();
  const removes: RGB[] = [];
  for (const c of e.removes) {
    const k = toKey(c);
    if (k < 0) { dropped++; continue; }
    if (removeKeys.has(k)) continue;
    removeKeys.add(k);
    removes.push(rgbOf(k));
  }
  const recolorFrom = new Set<Key>();
  const recolors: [RGB, RGB][] = [];
  for (const [a, b] of e.recolors) {
    const k = toKey(a);
    if (k < 0) { dropped++; continue; }
    if (recolorFrom.has(k)) continue;
    recolorFrom.add(k);
    recolors.push([rgbOf(k), { ...b }]);
  }
  return { edits: { merges, removes, recolors }, dropped };
}

// ---- 履歴 -------------------------------------------------------------------------------------

/** 履歴 1 件。extra は PSD のレイヤー操作など、後から載せる状態（登録関数で出し入れする）。 */
export interface HistoryEntry {
  palette: PaletteEdits;
  extra?: unknown;
}
export interface ExtraHistoryHandler {
  capture(): unknown;
  restore(extra: unknown): void;
}

// ---- モデル（編集 + 基準パレット → 円・一覧に出す形） --------------------------------------------

interface BaseColor { key: Key; no: number; share: number }
interface Group {
  top: Key;
  /** top に結合された元の色（top 自身は含まない）。 */
  members: Key[];
  share: number;
  removed: boolean;
  /** 表示色（recolor 後）。 */
  display: Key;
}
interface Model {
  groups: Map<Key, Group>;
  /** 面積の大きい順。 */
  order: Group[];
  topOf: Map<Key, Key>;
}

function derive(base: BaseColor[], e: PaletteEdits): Model {
  const into = new Map<Key, Key>();
  for (const [a, b] of e.merges) into.set(keyOf(a), keyOf(b));
  const removes = new Set(e.removes.map(keyOf));
  const recolor = new Map<Key, Key>();
  for (const [a, b] of e.recolors) recolor.set(keyOf(a), keyOf(b));
  const dest = (k: Key) => {
    for (let i = 0; i < 64; i++) {
      const n = into.get(k);
      if (n === undefined || n === k) break;
      k = n;
    }
    return k;
  };
  const groups = new Map<Key, Group>();
  const topOf = new Map<Key, Key>();
  for (const c of base) {
    const top = dest(c.key);
    topOf.set(c.key, top);
    let g = groups.get(top);
    if (!g) groups.set(top, (g = { top, members: [], share: 0, removed: removes.has(top), display: recolor.get(top) ?? top }));
    g.share += c.share;
    if (c.key !== top) g.members.push(c.key);
  }
  const order = [...groups.values()].sort((a, b) => b.share - a.share);
  return { groups, order, topOf };
}

// ---- 公開 API -----------------------------------------------------------------------------------

export interface PaletteHost {
  root: HTMLElement;
  viewer: Viewer;
  toast(msg: string): void;
  /** 編集が変わった。trace=true のときは再ベクター化を（まとめて）予約してください。 */
  onEdits(trace: boolean): void;
  /** result.vector.shapes の色を直接差し替えたので、表示（SVG・書き出し用の文字列）を作り直してください。 */
  refresh(): void;
  /** 偽を返す間は Ctrl+Z / Ctrl+Y / Ctrl+Shift+Z を受けない（08 パーツ・09 一括は自分の履歴を持つ）。省くと常に受ける。 */
  historyKeys?(): boolean;
  /** 偽を返す間は戻す・やり直すを受けない（ボタンも。レイヤーの加工中に戻すと、worker の状態と履歴がずれる）。省くと常に受ける。 */
  canStep?(): boolean;
}

export interface PaletteUI {
  /** 今の編集（空なら undefined）。ベクター化の依頼の opts.paletteEdits にそのまま載せる。 */
  edits(): PaletteEdits | undefined;
  hasEdits(): boolean;
  /** 設定・入力の指紋。今のと違えば編集・履歴を捨てる。捨てた（編集が空でなかった）なら true。 */
  sync(fingerprint: string): boolean;
  /** 入力画像が替わった。全部捨てる。捨てた（編集が空でなかった）なら true。 */
  reset(): boolean;
  /** 作品ファイル・控えから戻す編集。次の結果が出たときに、その色へ当てる（それまでは edits() がこれを返す）。 */
  restore(edits: PaletteEdits): void;
  /** ベクター化の結果。sent はその依頼に載せた edits。 */
  setResult(vector: VectorImage, sent: PaletteEdits | undefined): void;
  /** 履歴に載せたい別の状態（PSD のレイヤー操作など）の出し入れ口。 */
  setExtraHandler(h: ExtraHistoryHandler | null): void;
  /** 今の状態（palette + extra）を履歴に積む。extra 側だけが変わったときも呼ぶ。 */
  commit(): void;
  undo(): void;
  redo(): void;
}

const NS = 'http://www.w3.org/2000/svg';
const S = 300; // 円タブの viewBox
const MIN_VALUE = 0.012; // 面積がごく小さい色も潰れないよう、円の面積に下駄をはかせる
const DRAG_SLOP = 4;
const MAX_HIST = 200;
/** 円のタブに出す色の上限（面積の大きい順）。pack は色が多いと重い。一覧は全部出す。 */
const CIRCLE_MAX = 64;

function svgEl<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number> = {}): SVGElementTagNameMap[K] {
  const el = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  return el;
}

export function createPaletteUI(host: PaletteHost): PaletteUI {
  const root = host.root;
  root.hidden = true;
  root.innerHTML = `
    <div class="pal-bar">
      <button type="button" class="btn btn-ghost btn-sm" data-act="undo" title="元に戻す (Ctrl+Z)">↶ 元に戻す</button>
      <button type="button" class="btn btn-ghost btn-sm" data-act="redo" title="やり直す (Ctrl+Shift+Z)">↷ やり直す</button>
      <div class="seg pal-tabs" role="radiogroup" aria-label="パレットの表示">
        <button type="button" role="radio" data-tab="circle" aria-checked="true">円</button>
        <button type="button" role="radio" data-tab="list" aria-checked="false">一覧</button>
      </div>
    </div>
    <div class="pal-ops" hidden>
      <div class="pal-sel"><span class="pal-chips"></span><button type="button" class="pal-hex" data-tip="押すとコピー"></button></div>
      <div class="pal-btns">
        <button type="button" class="btn btn-secondary btn-sm" data-act="remove" title="消去 (Delete)">消去</button>
        <button type="button" class="btn btn-secondary btn-sm" data-act="restore">消去を取り消す</button>
        <button type="button" class="btn btn-secondary btn-sm" data-act="join" title="面積が最大の色にまとめます">結合</button>
        <button type="button" class="btn btn-secondary btn-sm" data-act="unjoin">結合を解く</button>
        <label class="btn btn-secondary btn-sm pal-color" data-act="recolor">色を変更<input type="color" aria-label="色を変更" /></label>
        <input type="text" class="pal-hex-in" aria-label="色の HEX 値（#rrggbb）" placeholder="#rrggbb" maxlength="12" spellcheck="false" autocomplete="off" />
      </div>
    </div>
    <div class="pal-view" data-view="circle"><svg class="pal-svg" viewBox="0 0 ${S} ${S}" role="img" aria-label="色の円。ドラッグで結合"></svg><p class="hint pal-more" hidden></p></div>
    <div class="pal-view pal-list" data-view="list" hidden></div>
    <p class="hint pal-hint">円をドラッグして別の円に重ねると結合、子の円を外へ出すと解除。画像上のクリックでも色を選べます（Shift / Ctrl で追加）。</p>
    <div class="pal-sim">
      <span class="label">近い色をまとめる <output class="pal-sim-out"></output></span>
      <div class="pal-sim-row">
        <input type="range" class="pal-sim-in" min="0.02" max="0.2" step="0.005" value="0.06" aria-label="まとめる色の近さ（OKLab の差）" />
        <button type="button" class="btn btn-secondary btn-sm" data-act="similar">まとめる</button>
      </div>
    </div>`;
  const q = <T extends Element>(sel: string) => root.querySelector(sel) as T;
  const svg = q<SVGSVGElement>('.pal-svg');
  const listEl = q<HTMLElement>('.pal-list');
  const opsEl = q<HTMLElement>('.pal-ops');
  const chipsEl = q<HTMLElement>('.pal-chips');
  const hexEl = q<HTMLButtonElement>('.pal-hex');
  const hexIn = q<HTMLInputElement>('.pal-hex-in');
  const moreEl = q<HTMLElement>('.pal-more');
  const colorIn = q<HTMLInputElement>('.pal-color input');
  const simIn = q<HTMLInputElement>('.pal-sim-in');
  const simOut = q<HTMLElement>('.pal-sim-out');
  const act = (a: string) => q<HTMLButtonElement>(`[data-act="${a}"]`);

  // ---- 状態 ---------------------------------------------------------------------------------
  let fingerprint: string | null = null;
  let base: BaseColor[] | null = null;
  let baseRaw = '';
  let E: PaletteEdits = emptyEdits();
  /** restore で受け取って、まだ当てていない編集。 */
  let waitingEdits: PaletteEdits | null = null;
  let model: Model = { groups: new Map(), order: [], topOf: new Map() };
  let hist: HistoryEntry[] = [{ palette: emptyEdits() }]; // ベクター化の結果（base）が無い間も、レイヤーの操作は積める・戻せる
  let hi = 0;
  let extra: ExtraHistoryHandler | null = null;
  let tab: 'circle' | 'list' = 'circle';
  const selected = new Set<Key>();

  // 結果（表示中のベクター）
  let vec: VectorImage | null = null;
  let sentEdits: PaletteEdits = emptyEdits();
  let shapeTop: Int32Array = new Int32Array(0); // 図形 → 上位の色（なければ -1）
  let hit: { data: Uint8ClampedArray; cw: number; ch: number; s: number } | null = null;
  let hitTimer = 0;
  let pathStr: (string | undefined)[] = [];
  const path2d = new Map<number, Path2D>();
  let verifyCtx: OffscreenCanvasRenderingContext2D | null = null;
  let hlUrl: string | null = null;

  const safeJson = (v: unknown) => { try { return JSON.stringify(v) ?? ''; } catch { return ''; } };

  // ---- 履歴 ---------------------------------------------------------------------------------
  function resetHistory() {
    hist = [{ palette: cloneEdits(E), extra: extra?.capture() }];
    hi = 0;
  }
  function commit() {
    const entry: HistoryEntry = { palette: cloneEdits(E), extra: extra?.capture() };
    const cur = hist[hi];
    if (cur && JSON.stringify(cur.palette) === JSON.stringify(entry.palette) && safeJson(cur.extra) === safeJson(entry.extra)) { renderBar(); return; }
    hist.length = hi + 1;
    hist.push(entry);
    hi = hist.length - 1;
    if (hist.length > MAX_HIST) { hist.shift(); hi--; }
    renderBar();
  }
  function goto(i: number) {
    if (i < 0 || i >= hist.length) return;
    hi = i;
    const entry = hist[i];
    if (extra && entry.extra !== undefined) extra.restore(entry.extra);
    if (!base) { renderBar(); return; } // 色の編集は結果（base）が要る。レイヤーの操作だけ戻す
    const before = traceSig(E);
    E = cloneEdits(entry.palette);
    changed(traceSig(E) !== before, false);
  }
  const step = (d: 1 | -1) => {
    if (host.canStep && !host.canStep()) { host.toast('レイヤーの加工が終わるまで戻せません'); return; }
    goto(hi + d);
  };
  const undo = () => step(-1);
  const redo = () => step(1);

  // ---- 編集 ---------------------------------------------------------------------------------
  /** E を更新した後の共通処理。 */
  function changed(trace: boolean, pushHistory: boolean) {
    if (pushHistory) commit();
    model = derive(base!, E);
    for (const k of [...selected]) if (!model.groups.has(k)) selected.delete(k);
    if (!trace) repaint();
    renderAll();
    host.onEdits(trace);
  }
  function applyEdits(next: PaletteEdits, pushHistory = true) {
    const trace = traceSig(next) !== traceSig(E);
    E = next;
    changed(trace, pushHistory);
  }

  /** tops を into に結合（すでに tops に入っていた子も into へ付け替える＝入れ子は 1 段に保つ）。 */
  function mergeInto(e: PaletteEdits, tops: Key[], into: Key): PaletteEdits {
    const set = new Set(tops.filter((t) => t !== into));
    const n = cloneEdits(e);
    n.merges = n.merges.map(([f, t]) => (set.has(keyOf(t)) ? [f, rgbOf(into)] : [f, t]) as [RGB, RGB]);
    for (const t of set) n.merges.push([rgbOf(t), rgbOf(into)]);
    n.recolors = n.recolors.filter(([f]) => !set.has(keyOf(f)));
    n.removes = n.removes.filter((c) => !set.has(keyOf(c)));
    return n;
  }
  function unmerge(e: PaletteEdits, member: Key): PaletteEdits {
    const n = cloneEdits(e);
    n.merges = n.merges.filter(([f]) => keyOf(f) !== member);
    return n;
  }
  function selTops(kind: 'kept' | 'removed' | 'all' = 'all'): Group[] {
    return [...selected].map((k) => model.groups.get(k)).filter((g): g is Group => !!g && (kind === 'all' || g.removed === (kind === 'removed')));
  }

  function doRemove() {
    const gs = selTops('kept');
    if (!gs.length) return;
    const n = cloneEdits(E);
    for (const g of gs) if (!n.removes.some((c) => keyOf(c) === g.top)) n.removes.push(rgbOf(g.top));
    selected.clear();
    applyEdits(n);
  }
  function doRestore() {
    const gs = selTops('removed');
    if (!gs.length) return;
    const set = new Set(gs.map((g) => g.top));
    const n = cloneEdits(E);
    n.removes = n.removes.filter((c) => !set.has(keyOf(c)));
    applyEdits(n);
  }
  function doJoin() {
    const gs = selTops('kept').sort((a, b) => b.share - a.share);
    if (gs.length < 2) return;
    const into = gs[0].top;
    const n = mergeInto(E, gs.slice(1).map((g) => g.top), into);
    selected.clear();
    selected.add(into);
    applyEdits(n);
  }
  function doUnjoin() {
    const gs = selTops('kept').filter((g) => g.members.length);
    if (!gs.length) return;
    const tops = new Set(gs.map((g) => g.top));
    const n = cloneEdits(E);
    n.merges = n.merges.filter(([, t]) => !tops.has(keyOf(t)));
    applyEdits(n);
  }
  function setRecolor(to: Key, pushHistory: boolean) {
    const gs = selTops('kept');
    if (!gs.length) return;
    const set = new Set(gs.map((g) => g.top));
    const n = cloneEdits(E);
    n.recolors = n.recolors.filter(([f]) => !set.has(keyOf(f)));
    for (const g of gs) if (g.top !== to) n.recolors.push([rgbOf(g.top), rgbOf(to)]);
    applyEdits(n, pushHistory);
  }
  function doSimilar() {
    const thr = Number(simIn.value);
    const tops = model.order.filter((g) => !g.removed);
    const lab = new Map<Key, Float64Array>();
    for (const g of tops) {
      const o = new Float64Array(3);
      const c = rgbOf(g.top);
      rgbToOklab(c.r, c.g, c.b, o, 0);
      lab.set(g.top, o);
    }
    const gone = new Set<Key>();
    let n = cloneEdits(E);
    let count = 0;
    for (let i = 0; i < tops.length; i++) {
      const a = tops[i];
      if (gone.has(a.top)) continue;
      const la = lab.get(a.top)!;
      const absorb: Key[] = [];
      for (let j = i + 1; j < tops.length; j++) {
        const b = tops[j];
        if (gone.has(b.top)) continue;
        const lb = lab.get(b.top)!;
        if (Math.hypot(la[0] - lb[0], la[1] - lb[1], la[2] - lb[2]) <= thr) absorb.push(b.top);
      }
      if (absorb.length) {
        for (const k of absorb) gone.add(k);
        n = mergeInto(n, absorb, a.top);
        count += absorb.length;
      }
    }
    if (!count) { host.toast('この近さでまとめられる色はありません'); return; }
    selected.clear();
    applyEdits(n);
    host.toast(`${count} 色をまとめました`);
  }

  // ---- 選択 ---------------------------------------------------------------------------------
  function select(top: Key, additive: boolean) {
    if (additive) {
      if (!selected.delete(top)) selected.add(top);
    } else {
      selected.clear();
      selected.add(top);
    }
    renderAll();
  }
  function clearSelection() {
    if (!selected.size) return;
    selected.clear();
    renderAll();
  }

  // ---- 結果と当たり判定 ----------------------------------------------------------------------
  function samePalette(raw: string) { return raw === baseRaw; }

  function setResult(vector: VectorImage, sent: PaletteEdits | undefined) {
    const bp = vector.basePalette;
    vec = vector;
    sentEdits = cloneEdits(sent ?? emptyEdits());
    pathStr = new Array(vector.shapes.length);
    path2d.clear();
    hit = null;
    clearTimeout(hitTimer);
    if (!bp) { base = null; root.hidden = true; return; }
    const raw = JSON.stringify(bp.map((c) => [c.r, c.g, c.b]));
    let retrace = false;
    const buildBase = (): BaseColor[] => {
      const seen = new Set<Key>();
      const out: BaseColor[] = [];
      bp.forEach((c, i) => {
        const key = keyOf(c);
        if (seen.has(key)) { out.find((b) => b.key === key)!.share += c.share; return; }
        seen.add(key);
        out.push({ key, no: i + 1, share: c.share });
      });
      return out;
    };
    if (!base) {
      E = emptyEdits();
      selected.clear();
      baseRaw = raw;
      base = buildBase();
      if (waitingEdits) {
        E = remapEdits(waitingEdits, base.map((b) => rgbOf(b.key))).edits;
        waitingEdits = null;
        retrace = traceSig(E) !== traceSig(sentEdits);
        resetHistory();
      }
      if (hist.length <= 1 && !hist[0]?.extra) resetHistory(); // 先にレイヤーの操作が積まれていたら、その履歴を残す
    } else if (!samePalette(raw)) {
      // 同じ指紋のまま基準の色だけが少しずれた（PSD のレイヤー操作で合成画像が変わったとき）。
      // 編集は捨てず、新しい基準の近い色へ写し直す。過去の履歴は古い色のまま（戻すと matcher が当てる）。
      const next = buildBase();
      const colors = next.map((b) => rgbOf(b.key));
      const mapped = remapEdits(E, colors);
      const match = makePaletteMatcher(colors);
      const sel = [...selected].map((k) => match(rgbOf(k))).filter((i) => i >= 0).map((i) => next[i].key);
      selected.clear();
      for (const k of sel) selected.add(k);
      if (JSON.stringify(mapped.edits) !== JSON.stringify(E)) {
        E = mapped.edits;
        if (hist[hi]) hist[hi] = { ...hist[hi], palette: cloneEdits(E) }; // 履歴の現在位置は新しい色に
      }
      if (mapped.dropped > 0) host.toast(`${mapped.dropped} 件の色の編集は対応する色が無くなったため外しました`);
      // この結果を作ったときの編集は、エンジンが近い色に当てた。新しい基準の色で言い直す。
      sentEdits = remapEdits(sentEdits, colors).edits;
      baseRaw = raw;
      base = next;
      // 形に効く編集が今の E と食い違うとき（エンジンが当てられなかった編集が、写し直して当たる等）だけ作り直す。
      retrace = traceSig(E) !== traceSig(sentEdits);
    }
    model = derive(base, E);
    for (const k of [...selected]) if (!model.groups.has(k)) selected.delete(k);

    // 図形 → 上位の色。表示中の色（recolor 後）でまず完全一致、なければ OKLab で最も近い色（matcher、許容なし＝必ず最寄り）。
    const sentModel = derive(base, sentEdits);
    const byDisplay = new Map<Key, Key>();
    for (const g of sentModel.order) if (!g.removed && !byDisplay.has(g.display)) byDisplay.set(g.display, g.top);
    const cands = [...byDisplay.entries()].map(([d, top]) => ({ d: rgbOf(d), top }));
    const matchShape = makePaletteMatcher(cands.map((c) => c.d));
    shapeTop = new Int32Array(vector.shapes.length).fill(-1);
    vector.shapes.forEach((s, i) => {
      if (s.role === 'line' || !cands.length) return;
      const k = matchShape(s, Infinity);
      if (k >= 0) shapeTop[i] = cands[k].top;
    });

    root.hidden = false;
    // 依頼の後で recolor だけが変わっていたら、色だけ直す。
    if (traceSig(E) === traceSig(sentEdits) && recolorSig(E) !== recolorSig(sentEdits)) repaint();
    renderAll();
    hitTimer = window.setTimeout(() => { try { ensureHit(); } catch { /* 初回クリック時に作る */ } }, 400);
    // この結果は、いま捨てた編集を載せて作られていた。編集なしで作り直す。
    if (retrace) host.onEdits(true);
  }

  /** shapes の色を今の表示色にする（再トレースなし）。 */
  function repaint() {
    if (!vec || !base) return;
    if (traceSig(E) !== traceSig(sentEdits)) return; // 形が変わる編集は結果を待つ
    vec.shapes.forEach((s, i) => {
      const top = shapeTop[i];
      const g = top >= 0 ? model.groups.get(top) : undefined;
      if (!g) return;
      const c = rgbOf(g.display);
      s.r = c.r; s.g = c.g; s.b = c.b;
    });
    sentEdits = cloneEdits(E);
    host.refresh();
  }

  const shapePath = (i: number) => (pathStr[i] ??= svgPathData(vec!.shapes[i].path));
  const shapeP2D = (i: number) => {
    let p = path2d.get(i);
    if (!p) path2d.set(i, (p = new Path2D(shapePath(i))));
    return p;
  };

  /** 各図形を別の色（図形番号 + 1 を RGB に符号化）で、元画像サイズ（大きすぎれば縮小）の OffscreenCanvas に描いた当たり判定画像。 */
  function ensureHit() {
    if (hit || !vec) return;
    const W = Math.max(1, vec.width), H = Math.max(1, vec.height);
    const s = Math.min(1, 4096 / Math.max(W, H));
    const cw = Math.max(1, Math.round(W * s)), ch = Math.max(1, Math.round(H * s));
    const cv = new OffscreenCanvas(cw, ch);
    const ctx = cv.getContext('2d', { willReadFrequently: true })!;
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, cw, ch);
    ctx.setTransform(s, 0, 0, s, 0, 0);
    vec.shapes.forEach((_, i) => {
      if (shapeTop[i] < 0) return; // 選べない図形（線画など）は当てない
      const id = i + 1;
      ctx.fillStyle = `rgb(${(id >> 16) & 255},${(id >> 8) & 255},${id & 255})`;
      ctx.fill(new Path2D(shapePath(i)));
    });
    hit = { data: ctx.getImageData(0, 0, cw, ch).data, cw, ch, s };
  }

  /** 画像座標 (x, y) にある図形の番号（なければ -1）。画像の画素は縁で色が混ざるので、Path2D で裏取りする。 */
  function shapeAt(x: number, y: number): number {
    if (!vec) return -1;
    ensureHit();
    verifyCtx ??= new OffscreenCanvas(1, 1).getContext('2d')!;
    const inside = (i: number) => i >= 0 && i < vec!.shapes.length && shapeTop[i] >= 0 && verifyCtx!.isPointInPath(shapeP2D(i), x, y);
    if (hit) {
      const px = Math.min(hit.cw - 1, Math.floor(x * hit.s)), py = Math.min(hit.ch - 1, Math.floor(y * hit.s));
      for (const [dx, dy] of [[0, 0], [-1, 0], [1, 0], [0, -1], [0, 1], [-1, -1], [1, -1], [-1, 1], [1, 1]]) {
        const nx = px + dx, ny = py + dy;
        if (nx < 0 || ny < 0 || nx >= hit.cw || ny >= hit.ch) continue;
        const o = (ny * hit.cw + nx) * 4;
        const id = (hit.data[o] << 16) | (hit.data[o + 1] << 8) | hit.data[o + 2];
        if (id > 0 && inside(id - 1)) return id - 1;
      }
    }
    // 画像でも見つからない場合だけ、上の図形から順に全探索。
    for (let i = vec.shapes.length - 1; i >= 0; i--) if (inside(i)) return i;
    return -1;
  }

  function pickAt(e: { clientX: number; clientY: number; shiftKey: boolean; ctrlKey: boolean; metaKey: boolean }) {
    if (!vec || !base) return;
    const p = host.viewer.clientToImage(e.clientX, e.clientY);
    const additive = e.shiftKey || e.ctrlKey || e.metaKey;
    const i = p ? shapeAt(p.x, p.y) : -1;
    const top = i >= 0 ? shapeTop[i] : -1;
    if (top < 0 || !model.groups.has(top)) { if (!additive) clearSelection(); return; }
    select(top, additive);
  }
  host.viewer.onClick = pickAt;

  /** 選択色の図形の輪郭だけの SVG を viewer に重ねる。 */
  function updateHighlight() {
    const old = hlUrl;
    hlUrl = null;
    if (vec && selected.size) {
      const ds: string[] = [];
      vec.shapes.forEach((_, i) => { if (selected.has(shapeTop[i])) ds.push(shapePath(i)); });
      if (ds.length) {
        const d = ds.join('');
        const svgText =
          `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${vec.width} ${vec.height}" width="${vec.width}" height="${vec.height}">` +
          `<path d="${d}" fill="none" stroke="#fff" stroke-width="4.5" stroke-linejoin="round" vector-effect="non-scaling-stroke"/>` +
          `<path d="${d}" fill="none" stroke="#e11d74" stroke-width="2" stroke-linejoin="round" vector-effect="non-scaling-stroke"/></svg>`;
        hlUrl = URL.createObjectURL(new Blob([svgText], { type: 'image/svg+xml' }));
      }
    }
    host.viewer.setHighlight(hlUrl);
    if (old) setTimeout(() => URL.revokeObjectURL(old), 2000);
  }

  // ---- 描画 ---------------------------------------------------------------------------------
  function renderBar() {
    act('undo').disabled = hi <= 0;
    act('redo').disabled = hi >= hist.length - 1;
  }

  function renderOps() {
    const all = selTops('all');
    opsEl.hidden = all.length === 0;
    if (!all.length) return;
    const kept = all.filter((g) => !g.removed), removed = all.filter((g) => g.removed);
    chipsEl.replaceChildren(
      ...all.slice(0, 6).map((g) => {
        const c = document.createElement('span');
        c.className = 'pal-chip';
        c.style.background = hexOf(g.display);
        return c;
      }),
    );
    hexEl.textContent = all.length === 1 ? `${hexOf(all[0].display)}${all[0].removed ? '（消去済み）' : ''}` : `${all.length} 色を選択`;
    hexEl.disabled = all.length !== 1;
    if (all.length === 1) hexEl.dataset.hex = hexOf(all[0].display); else delete hexEl.dataset.hex;
    act('remove').hidden = kept.length === 0;
    act('restore').hidden = removed.length === 0;
    act('join').hidden = kept.length < 2;
    act('unjoin').hidden = !kept.some((g) => g.members.length);
    q<HTMLElement>('.pal-color').hidden = kept.length === 0;
    hexIn.hidden = kept.length === 0;
    if (kept.length) {
      colorIn.value = hexOf(kept[0].display);
      if (document.activeElement !== hexIn) { hexIn.value = hexOf(kept[0].display); hexIn.classList.remove('invalid'); }
    }
  }

  interface Circ { g: Group; x: number; y: number; r: number; kids: { key: Key; x: number; y: number; r: number }[] }
  let circs: Circ[] = [];

  function layout(): Circ[] {
    const all = model.order.filter((g) => !g.removed);
    const gs = all.slice(0, CIRCLE_MAX);
    const more = all.length - gs.length;
    moreEl.hidden = more <= 0;
    if (more > 0) moreEl.textContent = `ほか ${more} 色は一覧に出ます（円は上位 ${CIRCLE_MAX} 色まで）`;
    if (!gs.length) return [];
    const shareOf = new Map(base!.map((b) => [b.key, b.share]));
    const root = hierarchy<{ g?: Group; value?: number; children?: unknown[] }>({
      children: gs.map((g) => ({ g, value: Math.max(g.share, MIN_VALUE) })),
    } as never).sum((d) => d.value ?? 0);
    const packed = pack<{ g?: Group; value?: number }>().size([S, S]).padding(2)(root as never);
    return (packed.children ?? []).map((n) => {
      const g = n.data.g!;
      const kids: Circ['kids'] = [];
      if (g.members.length) {
        const own = shareOf.get(g.top) ?? 0;
        const memSum = g.share - own;
        const f = Math.min(0.85, Math.max(0.4, Math.sqrt(memSum / Math.max(g.share, 1e-9))));
        const ri = n.r * f;
        const kr = hierarchy({ children: g.members.map((k) => ({ k, value: (shareOf.get(k) ?? 0) + 1e-4 })) } as never).sum((d: never) => (d as { value?: number }).value ?? 0);
        pack().size([2 * ri, 2 * ri]).padding(1.2)(kr as never);
        for (const c of (kr as unknown as { children: { x: number; y: number; r: number; data: { k: Key } }[] }).children) {
          kids.push({ key: c.data.k, x: n.x - ri + c.x, y: n.y - ri + c.y, r: c.r });
        }
      }
      return { g, x: n.x, y: n.y, r: n.r, kids };
    });
  }

  function renderCircles() {
    circs = base ? layout() : [];
    svg.replaceChildren();
    for (const c of circs) {
      const grp = svgEl('g', { class: 'pc', 'data-top': c.g.top });
      const main = svgEl('circle', { class: `pc-c${selected.has(c.g.top) ? ' sel' : ''}`, cx: c.x, cy: c.y, r: c.r, fill: hexOf(c.g.display), 'data-top': c.g.top });
      const t = svgEl('title');
      t.textContent = `${hexOf(c.g.display)} · 面積 ${pct(c.g.share)}${c.g.members.length ? `（${c.g.members.length + 1} 色を結合）` : ''}`;
      main.append(t);
      grp.append(main);
      for (const k of c.kids) {
        const kc = svgEl('circle', { class: 'pc-k', cx: k.x, cy: k.y, r: k.r, fill: hexOf(k.key), stroke: hexOf(c.g.display), 'stroke-width': 1.5, 'data-top': c.g.top, 'data-member': k.key });
        const kt = svgEl('title');
        kt.textContent = `${hexOf(k.key)} · 面積 ${pct(base!.find((b) => b.key === k.key)?.share ?? 0)}`;
        kc.append(kt);
        grp.append(kc);
      }
      svg.append(grp);
    }
  }

  function renderList() {
    if (!base) { listEl.replaceChildren(); return; }
    listEl.replaceChildren(
      ...base.map((b) => {
        const top = model.topOf.get(b.key) ?? b.key;
        const g = model.groups.get(top)!;
        const merged = top !== b.key;
        const isTopOwn = !merged;
        const fill = isTopOwn ? g.display : b.key; // 結合された色は自分の色、残っている色は（recolor 後の）表示色
        const el = document.createElement('button');
        el.type = 'button';
        el.className = 'pal-dot';
        if (g.removed) el.classList.add('removed');
        if (merged) el.classList.add('merged');
        if (selected.has(top)) el.classList.add('sel');
        el.style.background = hexOf(fill);
        el.style.color = textOn(fill);
        if (merged) el.style.borderColor = hexOf(g.display);
        el.dataset.key = String(b.key);
        el.textContent = String(b.no);
        el.title = `${hexOf(fill)} · 面積 ${pct(b.share)}${merged ? ` · ${hexOf(g.display)} に結合` : ''}${g.removed ? ' · 消去' : ''}`;
        el.setAttribute('aria-label', `${b.no} 番 ${el.title}`);
        el.setAttribute('aria-pressed', String(selected.has(top)));
        return el;
      }),
    );
  }

  function renderAll() {
    root.hidden = !base;
    if (!base) return;
    renderBar();
    renderOps();
    if (tab === 'circle') renderCircles(); else renderList();
    updateHighlight();
  }

  // ---- 円タブのドラッグ -----------------------------------------------------------------------
  interface Gesture {
    id: number;
    sx: number; sy: number;
    top: Key | null;
    member: Key | null;
    moved: boolean;
    ghost: SVGCircleElement | null;
    target: Key | null;
    r: number;
    fill: string;
    shift: boolean;
  }
  let gesture: Gesture | null = null;
  const toView = (e: PointerEvent) => {
    const r = svg.getBoundingClientRect();
    return { x: ((e.clientX - r.left) / r.width) * S, y: ((e.clientY - r.top) / r.height) * S };
  };
  const circOf = (top: Key) => circs.find((c) => c.g.top === top);
  const circAt = (p: { x: number; y: number }, except: Key | null) =>
    circs.find((c) => c.g.top !== except && Math.hypot(p.x - c.x, p.y - c.y) <= c.r) ?? null;
  const setTarget = (g: Gesture, top: Key | null) => {
    if (g.target === top) return;
    if (g.target !== null) svg.querySelector(`.pc-c[data-top="${g.target}"]`)?.classList.remove('drop');
    g.target = top;
    if (top !== null) svg.querySelector(`.pc-c[data-top="${top}"]`)?.classList.add('drop');
  };

  svg.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    const t = (e.target as Element).closest<SVGElement>('[data-top]');
    const top = t ? Number(t.dataset.top) : null;
    const member = t?.dataset.member !== undefined ? Number(t.dataset.member) : null;
    let r = 0, fill = '#888';
    if (top !== null) {
      const c = circOf(top);
      if (c) {
        if (member !== null) { r = c.kids.find((k) => k.key === member)?.r ?? 0; fill = hexOf(member); } else { r = c.r; fill = hexOf(c.g.display); }
      }
    }
    gesture = { id: e.pointerId, sx: e.clientX, sy: e.clientY, top, member, moved: false, ghost: null, target: null, r, fill, shift: e.shiftKey || e.ctrlKey || e.metaKey };
    svg.setPointerCapture(e.pointerId);
    e.preventDefault();
  });
  svg.addEventListener('pointermove', (e) => {
    const g = gesture;
    if (!g || g.id !== e.pointerId) return;
    if (!g.moved) {
      if (g.top === null || Math.hypot(e.clientX - g.sx, e.clientY - g.sy) <= DRAG_SLOP) return;
      g.moved = true;
      g.ghost = svgEl('circle', { class: 'pc-ghost', r: g.r, fill: g.fill });
      svg.append(g.ghost);
      const src = g.member !== null ? svg.querySelector(`.pc-k[data-member="${g.member}"]`) : svg.querySelector(`.pc-c[data-top="${g.top}"]`);
      src?.classList.add('lift');
      if (g.member === null) svg.querySelectorAll(`.pc-k[data-top="${g.top}"]`).forEach((k) => k.classList.add('lift'));
    }
    const p = toView(e);
    g.ghost!.setAttribute('cx', String(p.x));
    g.ghost!.setAttribute('cy', String(p.y));
    // 落とし先: 自分の親（子をドラッグ中は親の上に戻す＝取り消し）以外の円
    const hitc = circAt(p, g.member === null ? g.top : null);
    setTarget(g, hitc && !(g.member !== null && hitc.g.top === g.top) ? hitc.g.top : null);
  });
  const endGesture = (e: PointerEvent, cancel: boolean) => {
    const g = gesture;
    if (!g || g.id !== e.pointerId) return;
    gesture = null;
    if (svg.hasPointerCapture(e.pointerId)) svg.releasePointerCapture(e.pointerId);
    if (!g.moved) {
      if (cancel) return;
      if (g.top === null) { clearSelection(); return; }
      select(g.top, g.shift);
      return;
    }
    const p = toView(e);
    const target = g.target;
    g.ghost?.remove();
    setTarget(g, null);
    svg.querySelectorAll('.lift').forEach((n) => n.classList.remove('lift'));
    if (cancel || g.top === null) return;
    if (g.member === null) {
      // 上位の円 → 別の上位の円: 結合
      if (target !== null) {
        selected.clear();
        selected.add(target);
        applyEdits(mergeInto(E, [g.top], target));
      }
      return;
    }
    // 子の円
    const parent = circOf(g.top);
    const inParent = !!parent && Math.hypot(p.x - parent.x, p.y - parent.y) <= parent.r;
    if (target !== null) {
      // 別の円へ付け替え
      let n = unmerge(E, g.member);
      n = mergeInto(n, [g.member], target);
      applyEdits(n);
    } else if (!inParent) {
      selected.clear();
      selected.add(g.member);
      applyEdits(unmerge(E, g.member));
    }
  };
  svg.addEventListener('pointerup', (e) => endGesture(e, false));
  svg.addEventListener('pointercancel', (e) => endGesture(e, true));

  // ---- そのほかのイベント -----------------------------------------------------------------------
  listEl.addEventListener('click', (e) => {
    const b = (e.target as Element).closest<HTMLElement>('.pal-dot');
    if (!b) return;
    const top = model.topOf.get(Number(b.dataset.key));
    if (top !== undefined) select(top, e.shiftKey || e.ctrlKey || e.metaKey);
  });

  for (const b of root.querySelectorAll<HTMLButtonElement>('[data-tab]')) {
    b.addEventListener('click', () => {
      tab = b.dataset.tab as 'circle' | 'list';
      for (const o of root.querySelectorAll<HTMLButtonElement>('[data-tab]')) o.setAttribute('aria-checked', String(o === b));
      q<HTMLElement>('[data-view="circle"]').hidden = tab !== 'circle';
      listEl.hidden = tab !== 'list';
      q<HTMLElement>('.pal-hint').hidden = tab !== 'circle';
      renderAll();
    });
  }
  act('undo').addEventListener('click', undo);
  act('redo').addEventListener('click', redo);
  act('remove').addEventListener('click', doRemove);
  act('restore').addEventListener('click', doRestore);
  act('join').addEventListener('click', doJoin);
  act('unjoin').addEventListener('click', doUnjoin);
  act('similar').addEventListener('click', doSimilar);
  let colorRaf = 0;
  colorIn.addEventListener('input', () => {
    // ドラッグ中の色は履歴に積まず（確定の change で 1 件）、結果の色だけ追従させる。
    const v = parseInt(colorIn.value.slice(1), 16);
    cancelAnimationFrame(colorRaf);
    colorRaf = requestAnimationFrame(() => setRecolor(v, false));
  });
  colorIn.addEventListener('change', () => {
    cancelAnimationFrame(colorRaf);
    setRecolor(parseInt(colorIn.value.slice(1), 16), false);
    commit();
  });
  // HEX の欄: 正しい値だけ当てる（だめな値は枠を警告色にして当てない）。確定（change / Enter）で履歴に 1 件。
  const hexValue = () => normalizeHex(hexIn.value);
  hexIn.addEventListener('input', () => {
    const h = hexValue();
    hexIn.classList.toggle('invalid', h === null && hexIn.value.trim() !== '');
    if (h === null) return;
    colorIn.value = h;
    cancelAnimationFrame(colorRaf);
    colorRaf = requestAnimationFrame(() => setRecolor(parseInt(h.slice(1), 16), false));
  });
  const commitHex = () => {
    cancelAnimationFrame(colorRaf);
    const h = hexValue();
    if (h === null) {
      // だめな値は捨てて、今の色に戻す。
      hexIn.classList.remove('invalid');
      const kept = selTops('kept');
      hexIn.value = kept.length ? hexOf(kept[0].display) : '';
      return;
    }
    hexIn.classList.remove('invalid');
    hexIn.value = h;
    setRecolor(parseInt(h.slice(1), 16), false);
    commit();
  };
  hexIn.addEventListener('change', commitHex);
  hexIn.addEventListener('blur', () => { if (hexValue() === null) commitHex(); }); // だめな値のまま離れたら今の色へ戻す
  hexIn.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); commitHex(); hexIn.blur(); }
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); hexIn.classList.remove('invalid'); const kept = selTops('kept'); hexIn.value = kept.length ? hexOf(kept[0].display) : ''; hexIn.blur(); }
  });
  hexEl.addEventListener('click', () => {
    const h = hexEl.dataset.hex;
    if (!h) return;
    const done = () => host.toast(`${h} をコピーしました`);
    const fallback = () => {
      const t = document.createElement('textarea');
      t.value = h;
      t.style.cssText = 'position:fixed;opacity:0;pointer-events:none';
      document.body.append(t);
      t.select();
      try { document.execCommand('copy'); done(); } catch { host.toast('コピーできませんでした'); }
      t.remove();
    };
    if (navigator.clipboard?.writeText) navigator.clipboard.writeText(h).then(done, fallback); else fallback();
  });
  const simLabel = () => (simOut.textContent = `ΔE ${Number(simIn.value).toFixed(3)}`);
  simIn.addEventListener('input', simLabel);
  simLabel();

  window.addEventListener('keydown', (e) => {
    if (document.querySelector('dialog[open]')) return;
    const t = e.target as HTMLElement;
    const mod = e.ctrlKey || e.metaKey;
    if (mod && !e.altKey && (e.key.toLowerCase() === 'z' || e.key.toLowerCase() === 'y')) {
      if (host.historyKeys && !host.historyKeys()) return;
      // 文字入力欄では OS 標準の取り消しに任せる。
      if (t.closest('textarea, [contenteditable], input:not([type="range"]):not([type="checkbox"]):not([type="radio"]):not([type="color"])')) return;
      const isRedo = e.key.toLowerCase() === 'y' || e.shiftKey;
      if (!base && (isRedo ? hi >= hist.length - 1 : hi <= 0)) return; // 結果が無い間は、戻す物（レイヤーの操作）があるときだけ
      e.preventDefault();
      if (isRedo) redo(); else undo();
      return;
    }
    if (mod || e.altKey || !base || (host.historyKeys && !host.historyKeys())) return; // 08〜11 では Delete も自分の画面の物
    if (t.closest('input, select, textarea, [contenteditable]')) return;
    if ((e.key === 'Delete' || e.key === 'Backspace') && selected.size) {
      e.preventDefault();
      doRemove();
    } else if (e.key === 'Escape' && selected.size) {
      clearSelection();
    }
  });

  renderBar();

  return {
    edits: () => { const e = waitingEdits ?? E; return isEmpty(e) ? undefined : cloneEdits(e); }, // 作品から戻して、まだ結果が出ていない分も含める
    hasEdits: () => !isEmpty(waitingEdits ?? E),
    sync(fp) {
      if (fingerprint === fp) return false;
      const had = !isEmpty(E);
      fingerprint = fp;
      dropAll();
      return had;
    },
    reset() {
      const had = !isEmpty(waitingEdits ?? E);
      fingerprint = null;
      waitingEdits = null;
      dropAll();
      return had;
    },
    restore(edits) { waitingEdits = isEmpty(edits) ? null : cloneEdits(edits); },
    setResult,
    setExtraHandler(h) { extra = h; resetHistory(); },
    commit,
    undo,
    redo,
  };

  function dropAll() {
    base = null;
    baseRaw = '';
    E = emptyEdits();
    model = { groups: new Map(), order: [], topOf: new Map() };
    selected.clear();
    resetHistory(); // いまの状態（レイヤーの操作の段を含む）を履歴の先頭にする
    vec = null;
    hit = null;
    clearTimeout(hitTimer);
    shapeTop = new Int32Array(0);
    pathStr = [];
    path2d.clear();
    svg.replaceChildren();
    listEl.replaceChildren();
    root.hidden = true;
    updateHighlight();
    renderBar();
  }
}
