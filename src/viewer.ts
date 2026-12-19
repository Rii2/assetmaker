import type { RGBAImage } from './core/types.ts';
import './viewer-extra.css';
import {
  clipInset, fitView, formatCursor, layoutFor, paneIndexAt, paneToImage, pixelAt, recenter, shouldPixelate, showGrid,
  type PaneKind, type PaneLayout, type Rect,
} from './viewer-layout.ts';

/** compare = 前後を 1 枚で仕切り線の左右・side = 前後を並べて同じ所を見る（比較の仲間）。 */
export type ViewMode = 'compare' | 'side' | 'original' | 'vector' | 'outlines';

/** Keeps the compare handle this many pixels inside the viewport edges. */
const HANDLE_MARGIN = 22;
/** この距離（画面 px）以内のポインタ移動はクリックとみなす。 */
const CLICK_SLOP = 5;

/** 中央の絵の上で左ドラッグを受ける道具（ブラシ・色を選ぶ）。座標は元画像の画素（絵の外でも値を返す）。 */
export interface ViewerTool {
  cursor?: string;
  down?(pt: { x: number; y: number }, ev: PointerEvent): void;
  move?(pt: { x: number; y: number }, ev: PointerEvent): void;
  up?(pt: { x: number; y: number }, ev: PointerEvent): void;
  hover?(pt: { x: number; y: number } | null, ev: PointerEvent | null): void;
  /** 2 本目の指が来た・pointercancel: 描きかけを確定せずに捨てる。無い道具は今までどおり up を呼ぶ。 */
  cancel?(): void;
}

/**
 * Before/after viewer with a draggable split, wheel/pinch zoom and drag-to-pan.
 * Layers are sized with real width/height (not CSS transforms) so the SVG stays razor sharp
 * at any zoom level.
 */
export class Viewer {
  private z = 1;
  private tx = 0;
  private ty = 0;
  private split = 0.5;
  private w = 0;
  private h = 0;
  private fitted = true;
  private mode: ViewMode = 'compare';
  private vectorUrl = '';
  private outlineUrl = '';
  private pointers = new Map<number, { x: number; y: number }>();
  private pinch: { dist: number; z: number } | null = null;
  private dragSplit = false;
  /** 画素表示（手で入れる）。入のとき 1 画素が画面の 1 px 以上でにじませず、8 倍以上で格子を出す。 */
  private pixelMode = false;
  /** 直前の apply の面の並べ方（並べる／戻すで見ている所を保つ）。 */
  private kind: PaneKind = 'single';
  private lastPane: Rect | null = null;
  private gridA: HTMLElement;
  private gridB: HTMLElement;
  /** 道具のドラッグが始まった面（0 = 前・1 = 後）。 */
  private dragPane: 0 | 1 = 0;
  /** 最後に見たポインタ（クライアント座標）。離れたら null。 */
  private pointerPaneNow: 0 | 1 = 1;
  private lastPtr: { x: number; y: number } | null = null;
  private hoverRaf = 0;
  private hoverKey = '';
  /** 「後」側が元画像に対する何倍のラスター画像か（0 = ベクターなど解像度を持たない）。 */
  private rasterScale = 0;
  /** 真のとき、表示 outlines は元画像の上に outlineUrl を重ねる（復元の差分表示）。 */
  private overlay = false;
  private viewport: HTMLElement;
  private orig: HTMLImageElement;
  private vec: HTMLImageElement;
  private sel: HTMLImageElement;
  /** 作業画像の上に重ねる絵（setOverlay）。key ごとに 1 枚・足した順（DOM の順）に重なる。 */
  private overlays = new Map<string, HTMLCanvasElement>();
  private tool: ViewerTool | null = null;
  /** 道具がドラッグを受けているポインタ。 */
  private toolPointer: number | null = null;
  private spaceDown = false;
  private down: { id: number; x: number; y: number; onDivider: boolean; moved: boolean; multi: boolean } | null = null;
  private clip: HTMLElement;
  private divider: HTMLElement;
  onZoom: (z: number) => void = () => {};
  /** 絵の上を動いたとき整数の画素・絵の外と離れたとき null（ドラッグ中は呼ばない・描画 1 回につき 1 回まで）。 */
  onHover: (pt: { x: number; y: number } | null) => void = () => {};
  /** 偽のとき onClick を呼ばない（復元ワークスペースでキャンバスのクリックを色の選択にしない）。 */
  clickEnabled = true;
  /** ほぼ動かないクリック（パン・比較スライダー・ピンチ以外）。 */
  onClick: (e: { clientX: number; clientY: number; shiftKey: boolean; ctrlKey: boolean; metaKey: boolean }) => void = () => {};

  constructor(viewport: HTMLElement, orig: HTMLImageElement, vec: HTMLImageElement, clip: HTMLElement, divider: HTMLElement) {
    this.viewport = viewport;
    this.orig = orig;
    this.vec = vec;
    this.clip = clip;
    this.divider = divider;
    // 選択色の輪郭を重ねる層（比較表示ではベクター側にだけ出るよう clip の中に置く）。
    this.sel = document.createElement('img');
    this.sel.className = 'layer sel';
    this.sel.alt = '';
    this.sel.draggable = false;
    clip.append(this.sel);
    // 画素の格子（前の面・後の面）。比較・単独では前の面の 1 枚だけ使う
    this.gridA = document.createElement('div');
    this.gridB = document.createElement('div');
    for (const g of [this.gridA, this.gridB]) {
      g.className = 'pixel-grid';
      g.setAttribute('aria-hidden', 'true');
      divider.before(g);
    }
    viewport.dataset.mode = this.mode;
    viewport.classList.add('no-vector');

    viewport.addEventListener('wheel', (e) => this.onWheel(e), { passive: false });
    viewport.addEventListener('pointerdown', (e) => this.onDown(e));
    viewport.addEventListener('pointermove', (e) => this.onMove(e));
    viewport.addEventListener('pointerup', (e) => this.onUp(e));
    viewport.addEventListener('pointercancel', (e) => this.onUp(e));
    viewport.addEventListener('pointerleave', (e) => {
      if (this.tool && this.toolPointer === null) this.tool.hover?.(null, e);
      this.lastPtr = null;
      this.emitHover();
    });
    // 道具があるあいだ、Space を押している間は左ドラッグが移動になる（入力欄の中の Space は無視）
    window.addEventListener('keydown', (e) => { if (e.code === 'Space' && !(e.target as HTMLElement | null)?.closest?.('input, select, textarea, [contenteditable]')) this.spaceDown = true; });
    window.addEventListener('keyup', (e) => { if (e.code === 'Space') this.spaceDown = false; });
    window.addEventListener('blur', () => { this.spaceDown = false; });
    viewport.addEventListener('dblclick', (e) => { if (!(e.target as HTMLElement).closest('.divider')) this.fit(); });
    divider.addEventListener('keydown', (e) => {
      const step = e.shiftKey ? 0.1 : 0.02;
      if (e.key === 'ArrowLeft') this.setSplit(this.split - step);
      else if (e.key === 'ArrowRight') this.setSplit(this.split + step);
      else if (e.key === 'Home') this.setSplit(0);
      else if (e.key === 'End') this.setSplit(1);
      else return;
      e.preventDefault();
      e.stopPropagation();
    });
    new ResizeObserver(() => (this.fitted ? this.fit() : this.apply())).observe(viewport);
  }

  get hasImage(): boolean {
    return this.w > 0;
  }

  /**
   * keepView: すでに画像があり縦横比がほぼ同じ（1% 以内）なら、見た目の大きさと位置を保つ
   * （全体表示中なら全体表示のまま）。比較の位置も動かさない。
   */
  setOriginal(url: string, w: number, h: number, keepView = false): void {
    const same = keepView && this.w > 0 && this.h > 0 && Math.abs(w / h / (this.w / this.h) - 1) <= 0.01;
    if (this.orig.getAttribute('src') !== url) this.orig.src = url;
    if (same) {
      const oldW = this.w;
      this.w = w;
      this.h = h;
      if (this.fitted) this.fit();
      else {
        this.z *= oldW / w;
        this.apply();
      }
      return;
    }
    this.w = w;
    this.h = h;
    this.split = 0.5;
    this.fit();
  }

  /** 同じ大きさのまま元画像だけ差し替える（ズーム・比較位置を保つ）。 */
  swapOriginal(url: string): void {
    this.orig.src = url;
  }

  setVector(vectorUrl: string, outlineUrl: string, opts: { raster?: number; overlay?: boolean } = {}): void {
    this.vectorUrl = vectorUrl;
    this.outlineUrl = outlineUrl;
    this.rasterScale = opts.raster && opts.raster > 0 ? opts.raster : 0;
    this.overlay = opts.overlay === true;
    this.viewport.classList.toggle('overlay', this.overlay);
    this.viewport.classList.remove('no-vector');
    this.updateVecSrc();
    this.apply();
  }

  /** 画像（元画像の画素）の大きさ。 */
  get imageSize(): { width: number; height: number } {
    return { width: this.w, height: this.h };
  }

  /** クライアント座標 → 元画像の画素座標。画像の外なら null。 */
  clientToImage(clientX: number, clientY: number): { x: number; y: number } | null {
    if (!this.w || !this.z) return null;
    const p = this.toImage({ clientX, clientY });
    return p.x >= 0 && p.y >= 0 && p.x < this.w && p.y < this.h ? p : null;
  }

  /** 元画像 1 画素が画面の何 px か（読むだけ）。 */
  get scale(): number {
    return this.z;
  }

  /** 道具のポインタがある面（0 前・1 後）。並べる表示以外は常に 1。筆の輪をその面に出すのに使う。 */
  get pointerPane(): 0 | 1 {
    return this.pointerPaneNow;
  }

  /** 元画像の画素座標 → クライアント座標（絵の外でも値を返す）。pane を省くと後の面（1）。並べる表示では面ごとに原点が違う。 */
  imageToClient(x: number, y: number, pane: 0 | 1 = 1): { x: number; y: number } {
    const r = this.viewport.getBoundingClientRect();
    const B = this.layoutNow().panes[pane];
    return { x: r.left + B.x + this.tx + x * this.z, y: r.top + B.y + this.ty + y * this.z };
  }

  /**
   * 道具を付ける／外す（null）。道具があるあいだ、左ドラッグは移動ではなく道具へ行く
   * （Space+ドラッグ・中ボタン・ホイール・ピンチは今までどおり。比較の仕切りは線の上なら動かせる）。
   */
  setTool(tool: ViewerTool | null): void {
    if (this.tool === tool) return;
    this.tool?.hover?.(null, null);
    this.tool = tool;
    this.toolPointer = null;
    this.viewport.classList.toggle('tool', tool !== null);
    if (tool?.cursor) this.viewport.style.setProperty('--tool-cursor', tool.cursor);
    else this.viewport.style.removeProperty('--tool-cursor');
  }

  /** 今の道具が tool のときだけ外す（ほかのワークスペースが付けた道具を巻き込まない）。 */
  clearTool(tool: ViewerTool): void {
    if (this.tool === tool) this.setTool(null);
  }

  /** ポインタの位置 → 元画像の画素（絵の外でも値を返す）。並べる表示では指している面（pane があればその面）の原点で測る。 */
  private toImage(e: { clientX: number; clientY: number }, pane?: 0 | 1): { x: number; y: number } {
    const r = this.viewport.getBoundingClientRect();
    const L = this.layoutNow();
    const px = e.clientX - r.left, py = e.clientY - r.top;
    const P = L.panes[pane ?? paneIndexAt(L, px, py)];
    return paneToImage({ z: this.z, tx: this.tx, ty: this.ty }, px - P.x, py - P.y);
  }

  /** 並べる（結果があるとき）なら 2 面・それ以外は表示部ぜんぶの 1 面。 */
  private layoutNow(): PaneLayout {
    const side = this.mode === 'side' && !this.viewport.classList.contains('no-vector');
    return layoutFor(this.viewport.clientWidth, this.viewport.clientHeight, side);
  }

  /** 画素表示の入／切。 */
  setPixelMode(on: boolean): void {
    if (this.pixelMode === on) return;
    this.pixelMode = on;
    this.apply();
  }

  get pixel(): boolean {
    return this.pixelMode;
  }

  /** 選択色の輪郭 SVG（元画像と同じ座標系）を重ねる。null で消す。 */
  setHighlight(url: string | null): void {
    if (url) { if (this.sel.getAttribute('src') !== url) this.sel.src = url; }
    else this.sel.removeAttribute('src');
  }

  /**
   * 作業画像の上に重ねる絵（08 パーツの色分けなど）。元画像と同じ位置・大きさに引き伸ばす（image は縮めた大きさでもよい）。
   * 拡大・移動に追従し、道具（setTool）・比較の表示と両立する。key ごとに 1 枚。null で外す。
   */
  setOverlay(key: string, image: RGBAImage | null): void {
    let cv = this.overlays.get(key);
    if (!image || image.width <= 0 || image.height <= 0) {
      if (cv) { cv.remove(); this.overlays.delete(key); }
      return;
    }
    if (!cv) {
      cv = document.createElement('canvas');
      cv.className = 'layer ovl';
      cv.setAttribute('aria-hidden', 'true');
      cv.dataset.overlay = key;
      this.divider.before(cv); // 比較の仕切り・札より下、ベクターの層より上
      this.overlays.set(key, cv);
    }
    cv.width = image.width;
    cv.height = image.height;
    cv.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(image.data), image.width, image.height), 0, 0);
    this.apply();
  }

  /** 重ね絵を全部外す（画像を開き直したとき）。 */
  clearOverlays(): void {
    for (const cv of this.overlays.values()) cv.remove();
    this.overlays.clear();
  }

  clearVector(): void {
    this.setHighlight(null);
    this.vectorUrl = this.outlineUrl = '';
    this.rasterScale = 0;
    this.overlay = false;
    this.viewport.classList.remove('overlay');
    this.viewport.classList.add('no-vector');
    this.vec.removeAttribute('src');
    this.apply(); // 並べる表示は結果が無くなると 1 面へ戻る
  }

  setMode(mode: ViewMode): void {
    this.mode = mode;
    this.viewport.dataset.mode = mode;
    this.updateVecSrc();
    this.apply();
  }

  setBackground(bg: string): void {
    this.viewport.dataset.bg = bg;
  }

  setSplit(f: number): void {
    this.split = Math.max(0, Math.min(1, f));
    this.apply();
  }

  private updateVecSrc() {
    const url = this.mode === 'outlines' ? this.outlineUrl : this.vectorUrl;
    if (url) { if (this.vec.getAttribute('src') !== url) this.vec.src = url; }
    else this.vec.removeAttribute('src');
  }

  fit(): void {
    const r = this.viewport.getBoundingClientRect();
    if (!this.w || !r.width || !r.height) return;
    // 浮いている道具の分を空けて、1 面に収める（並べるときは左右 16 px ずつ）
    const L = this.layoutNow();
    const v = fitView(L.panes[0], { w: this.w, h: this.h }, L.kind);
    if (!v) return;
    this.z = v.z;
    this.tx = v.tx;
    this.ty = v.ty;
    this.fitted = true;
    this.kind = L.kind;
    this.lastPane = L.panes[0];
    this.apply();
  }

  zoomBy(f: number, cx?: number, cy?: number): void {
    this.setZoom(this.z * f, cx, cy);
  }

  setZoom(z: number, cx?: number, cy?: number): void {
    if (!this.w) return;
    const A = this.layoutNow().panes[0]; // cx, cy は面の左上が原点
    cx ??= A.w / 2;
    cy ??= A.h / 2;
    const minZ = Math.min(0.05, (A.w / this.w) * 0.25);
    z = Math.max(minZ, Math.min(64, z));
    // keep the image point under the cursor fixed
    this.tx = cx - ((cx - this.tx) * z) / this.z;
    this.ty = cy - ((cy - this.ty) * z) / this.z;
    this.z = z;
    this.fitted = false;
    this.apply();
  }

  private apply(): void {
    const vw = this.viewport.clientWidth, vh = this.viewport.clientHeight;
    if (!vw || !vh) return; // 隠れているあいだは何もしない（戻ったとき ResizeObserver が呼ぶ）
    const L = this.layoutNow();
    const [A, B] = L.panes;
    if (L.kind !== this.kind) {
      // 並べる／戻す: 全体表示中は全体表示のまま・そうでなければ面の中央にある画素と拡大率を保つ
      if (this.w) {
        if (this.fitted) {
          const v = fitView(A, { w: this.w, h: this.h }, L.kind);
          if (v) { this.z = v.z; this.tx = v.tx; this.ty = v.ty; }
        } else if (this.lastPane) {
          const v = recenter({ z: this.z, tx: this.tx, ty: this.ty }, this.lastPane, A);
          this.tx = v.tx;
          this.ty = v.ty;
        }
      }
      this.kind = L.kind;
    }
    this.lastPane = A;
    const side = L.kind !== 'single';
    const W = this.w * this.z, H = this.h * this.z;
    const place = (el: HTMLElement, P: Rect, clipped: boolean) => {
      const ox = this.tx + P.x, oy = this.ty + P.y;
      el.style.width = `${W}px`;
      el.style.height = `${H}px`;
      el.style.transform = `translate(${ox}px, ${oy}px)`;
      if (clipped) {
        const [t, r, b, l] = clipInset(P, ox, oy, W, H);
        el.style.clipPath = `inset(${t}px ${r}px ${b}px ${l}px)`;
      } else el.style.clipPath = '';
    };
    place(this.orig, A, side);
    for (const el of [this.vec, this.sel]) place(el, B, false); // 後の面は .clip の clip-path で面の中だけに切る
    const pm = this.pixelMode;
    this.orig.classList.toggle('pixelated', shouldPixelate(this.z, pm));
    for (const cv of this.overlays.values()) {
      place(cv, B, side);
      // 重ね絵の 1 画素が画面の 2 px 以上（画素表示が入なら 1 px 以上）なら、作業画像と同じくにじませない
      cv.classList.toggle('pixelated', this.w > 0 && cv.width > 0 && shouldPixelate((this.z * this.w) / cv.width, pm));
    }
    // 「後」側: 熱の図は元画像と同じ画素・ラスターの復元結果は元の raster 倍細かい（SVG はにじませる対象ではない）。
    const vecPx = this.overlay && this.mode === 'outlines' ? this.z : this.rasterScale > 0 ? this.z / this.rasterScale : 0;
    this.vec.classList.toggle('pixelated', vecPx > 0 && shouldPixelate(vecPx, pm));
    // 画素の格子（元の絵の画素の境）。絵の外には描かない
    const grid = this.w > 0 && showGrid(this.z, pm);
    for (const [g, P, on] of [[this.gridA, A, grid], [this.gridB, B, grid && side]] as const) {
      g.style.display = on ? 'block' : 'none';
      if (!on) continue;
      place(g, P, side);
      g.style.backgroundSize = `${this.z}px ${this.z}px`;
    }
    this.viewport.dataset.pane = L.kind;
    this.viewport.style.setProperty('--pane-b-x', `${B.x}px`);
    this.viewport.style.setProperty('--pane-b-y', `${B.y}px`);
    this.viewport.style.setProperty('--pane-gap-x', `${A.x + A.w}px`);
    this.viewport.style.setProperty('--pane-gap-y', `${A.y + A.h}px`);
    // The split follows the pointer, but the handle never leaves the viewport.
    const x = Math.max(HANDLE_MARGIN, Math.min(vw - HANDLE_MARGIN, this.split * vw));
    const compare = this.mode === 'compare' && !this.viewport.classList.contains('no-vector');
    this.clip.style.clipPath = side ? `inset(${B.y}px ${vw - B.x - B.w}px ${vh - B.y - B.h}px ${B.x}px)` : compare ? `inset(0 0 0 ${x}px)` : 'none';
    this.divider.style.left = `${x}px`;
    this.divider.setAttribute('aria-valuenow', String(Math.round(this.split * 100)));
    this.onZoom(this.z);
    this.refreshHover(); // 動かさなくても、拡大・移動・絵や表示の切り替えで指の下の画素・色が変わる
  }

  /** 同じ画素でも onHover を呼び直す（下の帯の色が前の絵のまま残らないように）。ポインタが絵の上に居なければ空で呼ぶ。 */
  refreshHover(): void {
    if (this.pointers.size !== 0) return;
    this.hoverKey = '\u0000';
    this.scheduleHover();
  }

  /** 次の描画で 1 回だけ onHover を呼ぶ。 */
  private scheduleHover(): void {
    if (this.hoverRaf) return;
    this.hoverRaf = requestAnimationFrame(() => { this.hoverRaf = 0; this.emitHover(); });
  }

  private emitHover(): void {
    let pt: { x: number; y: number } | null = null;
    if (this.lastPtr) {
      const p = this.clientToImage(this.lastPtr.x, this.lastPtr.y);
      if (p) pt = { x: Math.floor(p.x), y: Math.floor(p.y) };
    }
    const key = pt ? `${pt.x},${pt.y}` : '';
    if (key === this.hoverKey) return;
    this.hoverKey = key;
    this.onHover(pt);
  }

  private local(e: PointerEvent | WheelEvent) {
    const r = this.viewport.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }

  /** 表示部の中の点 → 指している面の中の点（面の左上が原点）。 */
  private inPane(p: { x: number; y: number }, pane?: 0 | 1): { x: number; y: number } {
    const L = this.layoutNow();
    const P = L.panes[pane ?? paneIndexAt(L, p.x, p.y)];
    return { x: p.x - P.x, y: p.y - P.y };
  }

  private onWheel(e: WheelEvent) {
    e.preventDefault();
    const p = this.inPane(this.local(e));
    const delta = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
    this.zoomBy(Math.exp(-delta * (e.ctrlKey ? 0.01 : 0.0018)), p.x, p.y);
  }

  private onDown(e: PointerEvent) {
    this.lastPtr = null; // ドラッグ中は onHover を呼ばない（離したあと、次に動いたときから再開）
    // 道具があるあいだは中ボタンでも移動できる（道具が無いときは今までどおり左ボタンだけ）
    const middle = this.tool !== null && e.button === 1 && e.pointerType === 'mouse';
    if (e.button !== 0 && e.pointerType === 'mouse' && !middle) return;
    if (middle) e.preventDefault();
    const onDivider = (e.target as HTMLElement).closest('.divider') !== null;
    if (this.tool && !middle && !onDivider && !this.spaceDown && this.pointers.size === 0 && this.w > 0) {
      this.viewport.focus({ preventScroll: true });
      this.viewport.setPointerCapture(e.pointerId);
      this.pointers.set(e.pointerId, this.local(e));
      this.toolPointer = e.pointerId;
      const L = this.layoutNow();
      const lp = this.local(e);
      this.dragPane = paneIndexAt(L, lp.x, lp.y);
      this.pointerPaneNow = this.dragPane;
      this.down = { id: e.pointerId, x: e.clientX, y: e.clientY, onDivider: false, moved: false, multi: false };
      this.tool.down?.(this.toImage(e, this.dragPane), e);
      return;
    }
    if (this.toolPointer !== null && this.pointers.size === 1) {
      // 道具のドラッグ中に 2 本目の指が来た: 道具の筆はそこで終え、ピンチへ移る
      this.toolPointer = null;
      this.down = null;
      if (this.tool?.cancel) this.tool.cancel();
      else this.tool?.up?.(this.toImage(e), e);
    }
    if (!onDivider) this.viewport.focus({ preventScroll: true });
    this.viewport.setPointerCapture(e.pointerId);
    this.pointers.set(e.pointerId, this.local(e));
    this.dragSplit = this.mode === 'compare' && this.pointers.size === 1 && onDivider;
    if (this.pointers.size === 1) this.down = { id: e.pointerId, x: e.clientX, y: e.clientY, onDivider, moved: false, multi: false };
    else if (this.down) this.down.multi = true;
    if (this.pointers.size === 2) {
      const [a, b] = [...this.pointers.values()];
      this.pinch = { dist: Math.hypot(a.x - b.x, a.y - b.y), z: this.z };
      this.dragSplit = false;
    }
    this.divider.classList.toggle('dragging', this.dragSplit);
    if (!this.dragSplit) this.viewport.classList.add('panning');
  }

  private onMove(e: PointerEvent) {
    if (this.toolPointer === null) { const lp = this.local(e); this.pointerPaneNow = paneIndexAt(this.layoutNow(), lp.x, lp.y); }
    if (this.tool && this.toolPointer === null && e.buttons === 0) this.tool.hover?.(this.toImage(e), e);
    if (e.buttons === 0 && this.pointers.size === 0) { this.lastPtr = { x: e.clientX, y: e.clientY }; this.scheduleHover(); }
    const prev = this.pointers.get(e.pointerId);
    if (!prev) return;
    if (this.toolPointer === e.pointerId) {
      this.pointers.set(e.pointerId, this.local(e));
      const d = this.down;
      if (d && d.id === e.pointerId && !d.moved && Math.hypot(e.clientX - d.x, e.clientY - d.y) > CLICK_SLOP) d.moved = true;
      this.tool?.move?.(this.toImage(e, this.dragPane), e);
      return;
    }
    const p = this.local(e);
    this.pointers.set(e.pointerId, p);
    const d = this.down;
    if (d && d.id === e.pointerId && !d.moved && Math.hypot(e.clientX - d.x, e.clientY - d.y) > CLICK_SLOP) d.moved = true;
    if (this.dragSplit) {
      this.setSplit(p.x / this.viewport.clientWidth);
      return;
    }
    if (this.pinch && this.pointers.size === 2) {
      const [a, b] = [...this.pointers.values()];
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      const m = this.inPane({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
      this.setZoom((this.pinch.z * d) / this.pinch.dist, m.x, m.y);
      return;
    }
    this.tx += p.x - prev.x;
    this.ty += p.y - prev.y;
    this.fitted = false;
    this.apply();
  }

  private onUp(e: PointerEvent) {
    if (this.toolPointer === e.pointerId) {
      this.toolPointer = null;
      this.down = null;
      this.pointers.delete(e.pointerId);
      if (e.type === 'pointercancel' && this.tool?.cancel) this.tool.cancel();
      else this.tool?.up?.(this.toImage(e, this.dragPane), e);
      return;
    }
    const d = this.down;
    if (d && d.id === e.pointerId) {
      this.down = null;
      if (this.clickEnabled && !this.tool && e.type === 'pointerup' && !d.moved && !d.multi && !d.onDivider && this.pointers.size === 1) {
        this.onClick({ clientX: e.clientX, clientY: e.clientY, shiftKey: e.shiftKey, ctrlKey: e.ctrlKey, metaKey: e.metaKey });
      }
    }
    this.pointers.delete(e.pointerId);
    if (this.pointers.size < 2) this.pinch = null;
    if (this.pointers.size === 0) {
      this.dragSplit = false;
      this.divider.classList.remove('dragging');
      this.viewport.classList.remove('panning');
    }
  }
}

/**
 * 下の帯の「x 123  y 45  #AABBCC」。getImage は前の面に出している絵（RGBAImage を持っていないときは null → 位置だけ）。
 * 下の帯（bar）の幅が 761 px 未満のときは隠す。読み上げない（aria-hidden）。
 */
export function bindCursorInfo(viewer: Viewer, el: HTMLElement, bar: HTMLElement, getImage: () => RGBAImage | null): void {
  el.setAttribute('aria-hidden', 'true');
  let last = '';
  viewer.onHover = (pt) => {
    const text = formatCursor(pt, pt ? pixelAt(getImage(), pt.x, pt.y) : null);
    if (text === last) return;
    last = text;
    el.textContent = text;
  };
  new ResizeObserver(() => { el.hidden = bar.clientWidth < 761; }).observe(bar);
  el.hidden = bar.clientWidth < 761;
}
