// 写し先: ステージが今描いている姿勢を、別の canvas（配信用の別の窓など）にも描く。仕様は docs/assetmaker/pro-ui-spec.md §2.2。
//
// 誰がコマを進めるか: ふだんはステージのコマ（主の窓）だけ。主の窓が隠れて requestAnimationFrame が止まった時は、別の窓の写し先のコマが
// 代わりに 1 コマ進めてもらう（host.drive）。進めるかどうかと、何秒進めるかはステージが 1 つの時計で決めるので、両方動いていても 2 倍の速さにならない。
import { drawItems } from './stage-draw.ts';
import type { BitmapCache } from './stage-draw.ts';
import { smoothAt } from './stage-model.ts';
import type { Mat, SolvedPose } from './types.ts';

/** 写し先の余白（写し先の幅・高さの比）。 */
export const MIRROR_MARGIN = 0.04;

/** 絵（cw × ch）を、写し先（w × h の画素）の真ん中に、縦横の比をそのままで余白つきで収める行列。 */
export function mirrorFit(cw: number, ch: number, w: number, h: number, margin = MIRROR_MARGIN): Mat {
  if (!(cw > 0) || !(ch > 0) || !(w > 0) || !(h > 0)) return [1, 0, 0, 1, 0, 0];
  const k = Math.min((w * (1 - 2 * margin)) / cw, (h * (1 - 2 * margin)) / ch);
  return [k, 0, 0, k, (w - cw * k) / 2, (h - ch * k) / 2];
}

/** 今の絵。solved は姿勢を作り直すたびに新しい物（同じ物なら描き直さない）。 */
export interface MirrorPicture { readonly solved: SolvedPose | null; readonly w: number; readonly h: number }
export interface MirrorHost {
  picture(): MirrorPicture;
  readonly cache: BitmapCache;
  /** 別の窓のコマごとに呼ぶ。主の窓のコマが止まっている時だけ、ステージが 1 コマ進める（描くのは写し先だけ）。 */
  drive(): void;
  /** 動かしてよいか（10 を見ている間だけ）。 */
  running(): boolean;
  /** 写し先を外した・その窓が閉じた・隠れた・戻った時（主の窓が隠れていたら、進める窓が無くなったかもしれない）。 */
  changed(): void;
}
export interface StageMirrors {
  /** 写し先を足す。戻り値で外す（何度呼んでもよい）。 */
  add(canvas: HTMLCanvasElement, bg: string | null): () => void;
  /** 主の窓のコマの終わりに呼ぶ: 同じ窓の写し先を描き、閉じた窓を外す。 */
  paint(): void;
  /** 止めていたのを動かす（10 に戻った時）。 */
  wake(): void;
  readonly size: number;
  /** 別の窓の写し先で、見えている物があるか（主の窓が隠れても動き続けるか。隠れた窓のコマは来ない）。 */
  readonly outside: boolean;
  dispose(): void;
}

interface Mirror { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D; bg: string | null; win: Window; raf: number; last: SolvedPose | null | undefined; off(): void }

export function createMirrors(host: MirrorHost): StageMirrors {
  const all = new Set<Mirror>();

  function draw(m: Mirror): void {
    const { canvas, ctx } = m;
    const cssW = canvas.clientWidth;
    const cssH = canvas.clientHeight;
    const dpr = m.win.devicePixelRatio || 1;
    const w = Math.round(cssW * dpr);
    const h = Math.round(cssH * dpr);
    if (!(w > 0) || !(h > 0)) return;
    const p = host.picture();
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
      // CSS で大きさを決めていない canvas は、中の画素の数で見た目の大きさが変わる。測った大きさに留める（毎コマ大きくなっていかないように）
      if (canvas.clientWidth !== cssW) canvas.style.width = `${cssW}px`;
      if (canvas.clientHeight !== cssH) canvas.style.height = `${cssH}px`;
    } else if (m.last === p.solved) return;
    m.last = p.solved;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    ctx.clearRect(0, 0, w, h);
    if (m.bg !== null) { ctx.fillStyle = m.bg; ctx.fillRect(0, 0, w, h); }
    if (!p.solved) return;
    const v = mirrorFit(p.w, p.h, w, h);
    drawItems(ctx, p.solved.items, v, host.cache, { smooth: smoothAt(v[0]) });
  }

  /** 別の窓のコマ。主の窓が隠れていても、この窓が見えていれば回る。 */
  function loop(m: Mirror): void {
    if (m.raf || m.win === window || !all.has(m) || !host.running()) return;
    m.raf = m.win.requestAnimationFrame(() => {
      m.raf = 0;
      if (!all.has(m)) return;
      if (m.win.closed) { m.off(); return; }
      if (!host.running()) return;
      host.drive();
      draw(m);
      loop(m);
    });
  }

  return {
    add(canvas, bg) {
      const ctx = canvas.getContext('2d');
      const doc = canvas.ownerDocument;
      const win = doc.defaultView;
      if (!ctx || !win) return () => undefined;
      // 写し先ごとに別の関数にする: host.changed をそのまま渡すと、外す時に、同じ窓のほかの写し先や、ステージ自身の見張りまで外れる
      const told = (): void => host.changed();
      const m: Mirror = {
        canvas, ctx, bg, win, raf: 0, last: undefined,
        off() {
          if (!all.delete(m)) return;
          win.removeEventListener('pagehide', m.off);
          doc.removeEventListener('visibilitychange', told);
          if (m.raf && !win.closed) win.cancelAnimationFrame(m.raf);
          m.raf = 0;
          host.changed();
        },
      };
      all.add(m);
      win.addEventListener('pagehide', m.off);
      if (win !== window) doc.addEventListener('visibilitychange', told);
      draw(m);
      loop(m);
      return m.off;
    },
    paint() {
      for (const m of [...all]) {
        if (m.win.closed) m.off();
        else if (m.win === window) draw(m);
      }
    },
    wake() { for (const m of all) loop(m); },
    get size() { return all.size; },
    get outside() { for (const m of all) if (m.win !== window && !m.win.closed && !m.canvas.ownerDocument.hidden) return true; return false; },
    dispose() { for (const m of [...all]) m.off(); },
  };
}
