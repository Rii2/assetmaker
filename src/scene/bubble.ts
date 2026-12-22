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

/** 飾り（とげ・もくもく）が、だ円からはみ出す倍率。 */
const REACH: Record<BubbleKind, number> = { round: 1, box: 1, shout: 1.3, think: 1.1 };

export function layoutBubble(ctx: Ctx2D, W: number, H: number, st: SubtitleStyle, b: Bubble, text: string): BubbleLayout {
  // だ円に文字の四角が収まる大きさ（√2 倍）。四角は少しの余白だけ
  const k = (b.kind === 'box' ? 1 : 1.3) * REACH[b.kind]; const padK = (b.kind === 'box' ? 0.6 : 0.5) * REACH[b.kind];
  const maxW = W * 0.86; const maxH = H * 0.6;
  const n = letters(text.replace(/\s+/g, '')).length;
  const own = new Set(text.split('\n').map((s) => s.trim())); const stub = (ls: readonly string[]): boolean => ls.length > 1 && ls.some((s) => letters(s).length <= 2 && !own.has(s));
  for (let px = Math.max(6, st.size * 0.86 * b.size * Math.min(W, H)), i = 0; ; px *= 0.92, i++) {
    ctx.font = fontOf(st, px);
    const adv = px * 1.32; const pad = px * padK; const cell = px * 1.06;
    let lines: string[] = []; let textW = 0; let textH = 0;
    const done = (): boolean => textW * k + pad * 2 <= maxW && textH * k + pad * 2 <= maxH;
    if (b.vertical) {
      // 1 行の長さは、文の長さに合わせて 6 字から（正方形より少し縦長にする）。短い文は 1 行。横に入りきらなければ 1 行を長くする
      const most = Math.max(1, Math.floor((maxH - pad * 2) / k / cell));
      for (let per = Math.min(most, n <= 8 ? Math.max(1, n) : Math.max(6, Math.min(11, Math.ceil(Math.sqrt(n * 1.9))))); ; per = Math.min(most, per + 2)) {
        const wrap = (n2: number): string[] => wrapText(text, n2 + 0.01, (s) => letters(s).length);
        lines = wrap(per);
        // 1〜2 字だけの行が残るなら、少し長くしてみる
        for (let q = per + 1; stub(lines) && q <= Math.min(most, per + 3); q++) { const x = wrap(q); if (!stub(x)) lines = x; }
        textW = lines.length * adv; textH = Math.max(1, ...lines.map((s) => letters(s).length)) * cell;
        if (per >= most || done()) break;
      }
    } else {
      const most = (maxW - pad * 2) / k;
      for (let per = Math.min(most, px * 12); ; per = Math.min(most, per * 1.25)) {
        lines = wrapText(text, per, (s) => ctx.measureText(s).width);
        textW = Math.max(1, ...lines.map((s) => ctx.measureText(s).width)); textH = lines.length * adv;
        if (per >= most - 1e-6 || done()) break;
      }
    }
    if (done() || i >= 60) return { px, lines, vertical: b.vertical, textW, textH, w: textW * k + pad * 2, h: textH * k + pad * 2, advance: adv };
  }
}

export interface Spot { x: number; y: number }
/** 中心と大きさの長方形。 */
export interface Area { x: number; y: number; w: number; h: number }
export interface Head { mouth: Spot; face: Area }
const overlap = (a: Area, b: Area): number => Math.max(0, (a.w + b.w) / 2 - Math.abs(a.x - b.x)) * Math.max(0, (a.h + b.h) / 2 - Math.abs(a.y - b.y));
/** 線分 a→b の、c の中を通る割合（およそ）。 */
const through = (a: Spot, b: Spot, c: Area): number => { let n = 0; for (let i = 1; i < 12; i++) { const u = i / 12; if (Math.abs(a.x + (b.x - a.x) * u - c.x) < c.w / 2 && Math.abs(a.y + (b.y - a.y) * u - c.y) < c.h / 2) n++; } return n / 11; };

/**
 * 自動の置き場所: 話し手の口の近くで、だれの顔にも、先に出ている吹き出しにも重ならない所。
 * who = 話し手（null = ナレーション = 上の中央）・faces = 見えている全員の顔（話している間に動く先も。own = 話し手）・taken = 先に出ている吹き出し。
 */
export function autoSpot(W: number, H: number, l: Pick<BubbleLayout, 'w' | 'h'>, who: Head | null, faces: readonly (Area & { own: boolean })[] = [], taken: readonly Area[] = []): Spot {
  const x0 = Math.min(W / 2, W * 0.03 + l.w / 2); const x1 = Math.max(W / 2, W * 0.97 - l.w / 2); const y0 = Math.min(H / 2, H * 0.04 + l.h / 2); const y1 = Math.max(y0, Math.min(H * 0.96, H * 0.82) - l.h / 2);
  let best: Spot = { x: W / 2, y: y0 }; let low = Infinity;
  const side = who && who.mouth.x < W / 2 ? 1 : -1; const NX = 14; const NY = 20;
  for (let j = 0; j <= NY; j++) for (let i = 0; i <= NX; i++) {
    const at = { x: x0 + ((x1 - x0) * i) / NX, y: y0 + ((y1 - y0) * j) / NY }; const me = { ...at, w: l.w * 0.94, h: l.h * 0.94 };
    let c = 0;
    for (const f of faces) c += (200 * overlap(me, f)) / Math.max(1, Math.min(f.w * f.h, me.w * me.h));
    for (const o of taken) { const v = overlap({ ...at, w: l.w * 1.04, h: l.h * 1.04 }, o); if (v > 0) c += 200 + (200 * v) / Math.max(1, o.w * o.h); }
    if (who) {
      // 顔の端から吹き出しの端までのすき間
      const gx = Math.max(0, Math.abs(at.x - who.face.x) - (l.w + who.face.w) / 2); const gy = Math.max(0, Math.abs(at.y - who.face.y) - (l.h + who.face.h) / 2);
      c += (Math.hypot(gx, gy) / Math.min(W, H)) * 40 + (at.y > who.mouth.y ? 10 : 0) + (Math.abs(at.x - who.mouth.x - side * l.w * 0.25) / W) * 6 + (Math.abs(at.y - who.face.y) / H) * 4;
      for (const f of faces) if (!f.own) c += 25 * through(at, who.mouth, f);
      for (const o of taken) c += 60 * through(at, who.mouth, o);
    } else c += (Math.abs(at.x - W / 2) / W) * 20 + (Math.abs(at.y - H * 0.2) / H) * 20;
    if (c < low - 1e-9) { low = c; best = at; }
  }
  return best;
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

/** 吹き出しを描く。u = 出てからの秒・d = 出ている長さ。target = しっぽの向く所と、手前で止める距離（null = しっぽなし）。 */
export function paintBubble(ctx: Ctx2D, st: SubtitleStyle, b: Bubble, l: BubbleLayout, at: Spot, target: (Spot & { r: number }) | null, u: number, d: number): void {
  const pop = Math.min(1, Math.max(0, u) / 0.13); const k = 0.82 + 0.18 * (1 - (1 - pop) ** 2);
  const line = Math.max(1, l.px * 0.075);
  // 飾りを除いた、だ円の大きさ
  const bw = l.w / REACH[b.kind]; const bh = l.h / REACH[b.kind];
  ctx.save();
  ctx.translate(at.x, at.y); ctx.scale(k, k); ctx.globalAlpha = Math.min(1, 0.35 + pop);
  ctx.lineJoin = 'round'; ctx.lineWidth = line * 2; ctx.strokeStyle = INK; ctx.fillStyle = PAPER;
  // しっぽ: 線を先に全部引いてから紙を塗ると、つなぎ目の線が消える
  let tail: (() => void) | null = null;
  if (target && b.kind !== 'box') {
    const dx = target.x - at.x; const dy = target.y - at.y; const dist = Math.hypot(dx, dy) || 1; const ex = dx / dist; const ey = dy / dist;
    const edge = (b.kind === 'shout' ? 1.12 : 1) / Math.hypot(ex / (bw / 2), ey / (bh / 2));
    const room = Math.max(dist - edge - target.r, Math.min(dist - edge, l.px * 0.9));
    if (dist - edge > l.px * 0.3) {
      if (b.kind === 'think') {
        tail = () => { for (let i = 1; i <= 3; i++) { const q = edge * 1.14 + Math.min(room * 0.95, l.px * 3.2) * (i / 3); const r = l.px * (0.42 - 0.1 * i); ctx.moveTo(ex * q + r, ey * q); ctx.arc(ex * q, ey * q, r, 0, Math.PI * 2); } };
      } else {
        const len = Math.min(room * 0.95, l.px * 2.6); const w = Math.min(l.px * 0.62, Math.min(bw, bh) * 0.16); const q = edge + len;
        tail = () => { const i = edge * 0.8; ctx.moveTo(ex * i - ey * w, ey * i + ex * w); ctx.quadraticCurveTo(ex * edge - ey * w * 0.5, ey * edge + ex * w * 0.5, ex * q, ey * q); ctx.quadraticCurveTo(ex * edge + ey * w * 0.7, ey * edge - ex * w * 0.7, ex * i + ey * w, ey * i - ex * w); ctx.closePath(); };
      }
    }
  }
  const body = (paint: () => void): void => { ctx.beginPath(); shape(ctx, b.kind, bw, bh); paint(); if (tail) { ctx.beginPath(); tail(); paint(); } };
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
