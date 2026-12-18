import type { RGBAImage } from './core/types.ts';

export type ViewMode = 'compare' | 'original' | 'vector' | 'outlines';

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
    viewport.dataset.mode = this.mode;
    viewport.classList.add('no-vector');

    viewport.addEventListener('wheel', (e) => this.onWheel(e), { passive: false });
    viewport.addEventListener('pointerdown', (e) => this.onDown(e));
    viewport.addEventListener('pointermove', (e) => this.onMove(e));
    viewport.addEventListener('pointerup', (e) => this.onUp(e));
    viewport.addEventListener('pointercancel', (e) => this.onUp(e));
    viewport.addEventListener('pointerleave', (e) => { if (this.tool && this.toolPointer === null) this.tool.hover?.(null, e); });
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
    const r = this.viewport.getBoundingClientRect();
    const x = (clientX - r.left - this.tx) / this.z;
    const y = (clientY - r.top - this.ty) / this.z;
    return x >= 0 && y >= 0 && x < this.w && y < this.h ? { x, y } : null;
  }

  /** 元画像 1 画素が画面の何 px か（読むだけ）。 */
  get scale(): number {
    return this.z;
  }

  /** 元画像の画素座標 → クライアント座標（絵の外でも値を返す）。 */
  imageToClient(x: number, y: number): { x: number; y: number } {
    const r = this.viewport.getBoundingClientRect();
    return { x: r.left + this.tx + x * this.z, y: r.top + this.ty + y * this.z };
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

  /** ポインタの位置 → 元画像の画素（絵の外でも値を返す）。 */
  private toImage(e: { clientX: number; clientY: number }): { x: number; y: number } {
    const r = this.viewport.getBoundingClientRect();
    return { x: (e.clientX - r.left - this.tx) / (this.z || 1), y: (e.clientY - r.top - this.ty) / (this.z || 1) };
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
    // leave room for the floating toolbars
    const padX = 32, padTop = 64, padBottom = 64;
    const z = Math.min((r.width - padX * 2) / this.w, (r.height - padTop - padBottom) / this.h, 8);
    this.z = Math.max(z, 0.01);
    this.tx = (r.width - this.w * this.z) / 2;
    this.ty = padTop + (r.height - padTop - padBottom - this.h * this.z) / 2;
    this.fitted = true;
    this.apply();
  }

  zoomBy(f: number, cx?: number, cy?: number): void {
    this.setZoom(this.z * f, cx, cy);
  }

  setZoom(z: number, cx?: number, cy?: number): void {
    if (!this.w) return;
    const r = this.viewport.getBoundingClientRect();
    cx ??= r.width / 2;
    cy ??= r.height / 2;
    const minZ = Math.min(0.05, (r.width / this.w) * 0.25);
    z = Math.max(minZ, Math.min(64, z));
    // keep the image point under the cursor fixed
    this.tx = cx - ((cx - this.tx) * z) / this.z;
    this.ty = cy - ((cy - this.ty) * z) / this.z;
    this.z = z;
    this.fitted = false;
    this.apply();
  }

  private apply(): void {
    const W = this.w * this.z, H = this.h * this.z;
    for (const el of [this.orig, this.vec, this.sel]) {
      el.style.width = `${W}px`;
      el.style.height = `${H}px`;
      el.style.transform = `translate(${this.tx}px, ${this.ty}px)`;
    }
    this.orig.classList.toggle('pixelated', this.z >= 2);
    for (const cv of this.overlays.values()) {
      cv.style.width = `${W}px`;
      cv.style.height = `${H}px`;
      cv.style.transform = `translate(${this.tx}px, ${this.ty}px)`;
      // 重ね絵の 1 画素が画面の 2 px 以上なら、作業画像と同じくにじませない
      cv.classList.toggle('pixelated', this.w > 0 && (this.z * this.w) / cv.width >= 2);
    }
    // 「後」側: 熱の図は元画像と同じ画素なので z>=2 から、ラスターの復元結果は元の raster 倍細かいので z>=2*raster から。
    const vecPixel = this.overlay && this.mode === 'outlines' ? this.z >= 2 : this.rasterScale > 0 && this.z >= 2 * this.rasterScale;
    this.vec.classList.toggle('pixelated', vecPixel);
    const vw = this.viewport.clientWidth;
    // The split follows the pointer, but the handle never leaves the viewport.
    const x = Math.max(HANDLE_MARGIN, Math.min(vw - HANDLE_MARGIN, this.split * vw));
    const compare = this.mode === 'compare' && !this.viewport.classList.contains('no-vector');
    this.clip.style.clipPath = compare ? `inset(0 0 0 ${x}px)` : 'none';
    this.divider.style.left = `${x}px`;
    this.divider.setAttribute('aria-valuenow', String(Math.round(this.split * 100)));
    this.onZoom(this.z);
  }

  private local(e: PointerEvent | WheelEvent) {
    const r = this.viewport.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }

  private onWheel(e: WheelEvent) {
    e.preventDefault();
    const p = this.local(e);
    const delta = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
    this.zoomBy(Math.exp(-delta * (e.ctrlKey ? 0.01 : 0.0018)), p.x, p.y);
  }

  private onDown(e: PointerEvent) {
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
      this.down = { id: e.pointerId, x: e.clientX, y: e.clientY, onDivider: false, moved: false, multi: false };
      this.tool.down?.(this.toImage(e), e);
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
    if (this.tool && this.toolPointer === null && e.buttons === 0) this.tool.hover?.(this.toImage(e), e);
    const prev = this.pointers.get(e.pointerId);
    if (!prev) return;
    if (this.toolPointer === e.pointerId) {
      this.pointers.set(e.pointerId, this.local(e));
      const d = this.down;
      if (d && d.id === e.pointerId && !d.moved && Math.hypot(e.clientX - d.x, e.clientY - d.y) > CLICK_SLOP) d.moved = true;
      this.tool?.move?.(this.toImage(e), e);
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
      this.setZoom((this.pinch.z * d) / this.pinch.dist, (a.x + b.x) / 2, (a.y + b.y) / 2);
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
      else this.tool?.up?.(this.toImage(e), e);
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
