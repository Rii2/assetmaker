// 吹き出し: 形・文字の組み方（横書き・縦書き）・置き場所。座標は枠の画素。DOM なし（canvas だけ）。
import type { Ctx2D } from './paint.ts';
import { FONT_STACK, FONT_WEIGHT, letters, typedCount, wrapText } from './text.ts';
import type { Bubble, BubbleKind, SubtitleStyle } from './types.ts';

export const BUBBLES: readonly { id: BubbleKind; name: string }[] = [{ id: 'round', name: 'ふつう' }, { id: 'shout', name: '叫び' }, { id: 'think', name: '心の声' }, { id: 'box', name: '四角' }];
export const BUBBLE_DEFAULT: Bubble = { kind: 'round', vertical: true, size: 1, at: null };

const PAPER = '#ffffff'; const INK = '#1b1b22';
/** 縦書きで横に寝かせる字。 */
const TURN = /^[ー〜～\-―—…‥（）()「」『』【】［］\[\]〈〉《》＜＞<>=＝→←:：;；]$/u;
/** 縦書きで右上に寄せる字。 */
const CORNER = /^[、。，．]$/u;
const SMALL = /^[ぁぃぅぇぉっゃゅょゎァィゥェォッャュョヮヵヶ]$/u;

export interface BubbleLayout { px: number; lines: string[]; vertical: boolean; textW: number; textH: number; w: number; h: number; advance: number }

const fontOf = (st: SubtitleStyle, px: number): string => `${FONT_WEIGHT[st.font]} ${px}px ${FONT_STACK[st.font]}`;

export function layoutBubble(ctx: Ctx2D, W: number, H: number, st: SubtitleStyle, b: Bubble, text: string): BubbleLayout {
  let px = Math.max(6, st.size * 0.86 * b.size * Math.min(W, H));
  for (let i = 0; ; i++) {
    ctx.font = fontOf(st, px);
    const adv = px * 1.32;
    let lines: string[]; let textW: number; let textH: number;
    if (b.vertical) {
      const n = letters(text.replace(/\s+/g, '')).length;
      // 1 行の長さは、文の長さに合わせて 4〜11 字（正方形より少し縦長にする）
      const per = Math.max(4, Math.min(11, Math.ceil(Math.sqrt(n * 1.9))));
      lines = wrapText(text, per + 0.01, (s) => letters(s).length);
      textW = lines.length * adv; textH = Math.max(1, ...lines.map((s) => letters(s).length)) * px * 1.06;
    } else {
      lines = wrapText(text, Math.min(W * 0.62, px * 12), (s) => ctx.measureText(s).width);
      textW = Math.max(1, ...lines.map((s) => ctx.measureText(s).width)); textH = lines.length * adv;
    }
    // だ円に文字の四角が収まる大きさ（√2 倍）。四角は少しの余白だけ
    const k = b.kind === 'box' ? 1 : b.kind === 'shout' ? 1.36 : 1.3; const pad = px * (b.kind === 'box' ? 0.6 : 0.5);
    const w = textW * k + pad * 2; const h = textH * k + pad * 2;
    if ((w <= W * 0.86 && h <= H * 0.6) || i >= 14) return { px, lines, vertical: b.vertical, textW, textH, w, h, advance: adv };
    px *= 0.9;
  }
}

export interface Spot { x: number; y: number }
/** 自動の置き場所: 頭の斜め上。枠からはみ出さない。mouth = 口のあたり・top = 頭のてっぺん（どちらも画面の画素。null = 話し手なし）。 */
export function autoSpot(W: number, H: number, l: Pick<BubbleLayout, 'w' | 'h'>, who: { mouth: Spot; top: number } | null, taken: readonly { x: number; y: number; w: number; h: number }[] = []): Spot {
  const mx = W * 0.03; const my = H * 0.04;
  const clampX = (x: number): number => Math.max(mx + l.w / 2, Math.min(W - mx - l.w / 2, x)); const clampY = (y: number): number => Math.max(my + l.h / 2, Math.min(H - my - l.h / 2, y));
  if (!who) return { x: W / 2, y: clampY(H * 0.2) };
  const side = who.mouth.x < W / 2 ? 1 : -1; const gap = l.h * 0.12 + H * 0.01;
  const above = { x: clampX(who.mouth.x + side * l.w * 0.28), y: clampY(who.top - l.h / 2 - gap) };
  // 頭の上に入りきらなければ、顔の横（空いている側）へ
  const hits = above.y + l.h / 2 > who.top + (who.mouth.y - who.top) * 0.45;
  let at = hits ? { x: clampX(who.mouth.x + side * (l.w / 2 + W * 0.17)), y: clampY(who.mouth.y - l.h * 0.25) } : above;
  for (const o of taken) if (Math.abs(at.x - o.x) < (l.w + o.w) / 2 && Math.abs(at.y - o.y) < (l.h + o.h) / 2) at = { x: at.x, y: clampY(o.y - (o.h + l.h) / 2 - gap > my ? o.y - (o.h + l.h) / 2 - gap * 0.5 : o.y + (o.h + l.h) / 2 + gap * 0.5) };
  return at;
}

function shape(ctx: Ctx2D, k: BubbleKind, w: number, h: number): void {
  const a = w / 2; const b = h / 2;
  if (k === 'box') { ctx.roundRect(-a, -b, w, h, Math.min(w, h) * 0.06); return; }
  if (k === 'shout') {
    const n = 18;
    for (let i = 0; i < n * 2; i++) {
      const th = (i / (n * 2)) * Math.PI * 2 - Math.PI / 2; const m = i % 2 ? 0.95 : 1.2 + 0.1 * Math.sin(i * 2.4);
      const x = Math.cos(th) * a * m; const y = Math.sin(th) * b * m;
      if (i) ctx.lineTo(x, y); else ctx.moveTo(x, y);
    }
    ctx.closePath();
    return;
  }
  if (k === 'think') {
    const n = Math.max(9, Math.round((w + h) / Math.max(1, Math.min(w, h)) * 5)); const at = (i: number): [number, number] => { const th = (i / n) * Math.PI * 2; return [Math.cos(th) * a * 0.94, Math.sin(th) * b * 0.94]; };
    ctx.moveTo(...at(0));
    for (let i = 0; i < n; i++) { const th = ((i + 0.5) / n) * Math.PI * 2; const [x, y] = at(i + 1); ctx.quadraticCurveTo(Math.cos(th) * a * 1.26, Math.sin(th) * b * 1.26, x, y); }
    ctx.closePath();
    return;
  }
  ctx.ellipse(0, 0, a, b, 0, 0, Math.PI * 2);
}

/** 吹き出しを描く。u = 出てからの秒・d = 出ている長さ。target = しっぽの先（null = しっぽなし）。 */
export function paintBubble(ctx: Ctx2D, st: SubtitleStyle, b: Bubble, l: BubbleLayout, at: Spot, target: Spot | null, u: number, d: number): void {
  const pop = Math.min(1, Math.max(0, u) / 0.13); const k = 0.82 + 0.18 * (1 - (1 - pop) ** 2);
  const line = Math.max(1, l.px * 0.075);
  ctx.save();
  ctx.translate(at.x, at.y); ctx.scale(k, k); ctx.globalAlpha = Math.min(1, 0.35 + pop);
  ctx.lineJoin = 'round'; ctx.lineWidth = line * 2; ctx.strokeStyle = INK; ctx.fillStyle = PAPER;
  // しっぽ: 線を先に全部引いてから紙を塗ると、つなぎ目の線が消える
  let tail: (() => void) | null = null;
  if (target && b.kind !== 'box') {
    const dx = target.x - at.x; const dy = target.y - at.y; const dist = Math.hypot(dx, dy) || 1; const ex = dx / dist; const ey = dy / dist;
    const edge = 1 / Math.hypot(ex / (l.w / 2), ey / (l.h / 2));
    const room = dist - edge;
    if (room > l.px * 0.3) {
      if (b.kind === 'think') {
        tail = () => { for (let i = 1; i <= 3; i++) { const q = edge * 1.12 + Math.min(room * 0.8, l.px * 3.2) * (i / 3); const r = l.px * (0.42 - 0.1 * i); ctx.moveTo(ex * q + r, ey * q); ctx.arc(ex * q, ey * q, r, 0, Math.PI * 2); } };
      } else {
        const len = Math.min(room * 0.72, l.px * 2.6); const w = Math.min(l.px * 0.62, Math.min(l.w, l.h) * 0.16); const q = edge + len;
        tail = () => { const i = edge * 0.8; ctx.moveTo(ex * i - ey * w, ey * i + ex * w); ctx.quadraticCurveTo(ex * edge - ey * w * 0.5, ey * edge + ex * w * 0.5, ex * q, ey * q); ctx.quadraticCurveTo(ex * edge + ey * w * 0.7, ey * edge - ex * w * 0.7, ex * i + ey * w, ey * i - ex * w); ctx.closePath(); };
      }
    }
  }
  const body = (paint: () => void): void => { ctx.beginPath(); shape(ctx, b.kind, l.w, l.h); paint(); if (tail) { ctx.beginPath(); tail(); paint(); } };
  body(() => ctx.stroke()); body(() => ctx.fill());
  // 文字
  ctx.fillStyle = INK; ctx.font = fontOf(st, l.px); ctx.textBaseline = 'middle';
  let left = st.typing ? typedCount(l.lines.reduce((n, s) => n + letters(s).length, 0), d, u) : Infinity;
  if (l.vertical) {
    ctx.textAlign = 'center';
    const cell = l.px * 1.06;
    l.lines.forEach((s, i) => {
      const x = l.textW / 2 - l.advance * (i + 0.5);
      letters(s).forEach((c, j) => {
        if (left-- <= 0) return;
        const y = -l.textH / 2 + cell * (j + 0.5);
        if (TURN.test(c)) { ctx.save(); ctx.translate(x, y); ctx.rotate(Math.PI / 2); if (/^[ー〜～]$/u.test(c)) ctx.scale(1, -1); ctx.fillText(c, 0, 0); ctx.restore(); }
        else if (CORNER.test(c)) ctx.fillText(c, x + l.px * 0.62, y - l.px * 0.58);
        else if (SMALL.test(c)) ctx.fillText(c, x + l.px * 0.1, y - l.px * 0.08);
        else ctx.fillText(c, x, y);
      });
    });
  } else {
    ctx.textAlign = 'left';
    l.lines.forEach((s, i) => {
      if (left <= 0) return;
      const cs = letters(s); const shown = left >= cs.length ? s : cs.slice(0, left).join('');
      left -= cs.length;
      ctx.fillText(shown, -ctx.measureText(s).width / 2, -l.textH / 2 + l.advance * (i + 0.5));
    });
  }
  ctx.restore();
}
