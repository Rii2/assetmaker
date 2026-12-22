// 画面の効果（漫画の線・天気・光）。時刻だけで決まる（どのコマから描いても同じ）。座標は枠の画素。DOM なし（canvas だけ）。
import type { Ctx2D } from './paint.ts';
import type { Effect, EffectKind } from './types.ts';

export interface EffectInfo {
  id: EffectKind; name: string; group: '漫画' | '天気' | '光'; layer: Effect['layer']; color: string;
  /** 置いたときの長さ（秒）。null = カットの終わりまで。 */
  duration: number | null;
  amount: number;
  /** 使う項目。 */
  has: readonly ('center' | 'angle' | 'speed' | 'color')[];
}
export const EFFECTS: readonly EffectInfo[] = [
  { id: 'focus', name: '集中線', group: '漫画', layer: 'front', color: '#111118', duration: 1.2, amount: 0.5, has: ['center', 'speed', 'color'] },
  { id: 'speed', name: '流線', group: '漫画', layer: 'back', color: '#ffffff', duration: null, amount: 0.5, has: ['angle', 'speed', 'color'] },
  { id: 'burst', name: 'ベタフラ', group: '漫画', layer: 'back', color: '#111118', duration: 1, amount: 0.5, has: ['center', 'speed', 'color'] },
  { id: 'flash', name: '閃光', group: '漫画', layer: 'front', color: '#ffffff', duration: 0.35, amount: 1, has: ['color'] },
  { id: 'tone', name: 'トーン', group: '漫画', layer: 'back', color: '#111118', duration: null, amount: 0.5, has: ['angle', 'color'] },
  { id: 'rain', name: '雨', group: '天気', layer: 'front', color: '#dfe9ff', duration: null, amount: 0.5, has: ['angle', 'speed', 'color'] },
  { id: 'snow', name: '雪', group: '天気', layer: 'front', color: '#ffffff', duration: null, amount: 0.5, has: ['speed', 'color'] },
  { id: 'petals', name: '花びら', group: '天気', layer: 'front', color: '#ffc4d6', duration: null, amount: 0.4, has: ['speed', 'color'] },
  { id: 'sparkle', name: 'キラキラ', group: '光', layer: 'front', color: '#fff6c8', duration: 2, amount: 0.5, has: ['center', 'speed', 'color'] },
  { id: 'vignette', name: '周りを暗く', group: '光', layer: 'front', color: '#000000', duration: null, amount: 0.5, has: ['color'] },
  { id: 'bars', name: '映画の帯', group: '光', layer: 'front', color: '#000000', duration: null, amount: 0.4, has: ['color'] },
];
export const effectInfo = (k: EffectKind): EffectInfo => EFFECTS.find((e) => e.id === k)!;

/** 種と番号から決まる 0〜1。 */
export function rand(seed: number, n: number): number {
  let x = Math.imul((n | 0) + 0x6d2b79f5, 0x85ebca6b) ^ Math.imul((seed | 0) + 0x1b873593, 0xc2b2ae35);
  x ^= x >>> 15; x = Math.imul(x, 0x2c1b3c6d); x ^= x >>> 12; x = Math.imul(x, 0x297a2d39); x ^= x >>> 15;
  return (x >>> 0) / 4294967296;
}
const seedOf = (id: string): number => { let h = 2166136261; for (let i = 0; i < id.length; i++) { h ^= id.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; };
const mod = (a: number, n: number): number => ((a % n) + n) % n;

/** 効いている間の強さ（出入りをなだらかに）。効いていなければ 0。 */
export function effectLevel(e: Effect, t: number, cutDuration: number): number {
  const u = t - e.start; const d = e.duration ?? Math.max(0, cutDuration - e.start);
  if (u < -1e-9 || (e.duration !== null && u >= d - 1e-9)) return 0;
  if (e.kind === 'flash') return Math.max(0, 1 - u / d) ** 1.5;
  if (e.kind === 'focus' || e.kind === 'burst') return 1; // パッと出て、パッと消える
  const inn = Math.min(1, Math.max(0, u) / 0.25 + (e.start <= 0 ? 1 : 0)); // カットの頭からの物は、初めから出ている
  const out = e.duration === null ? 1 : Math.min(1, (d - u) / 0.25);
  return Math.max(0, Math.min(inn, out));
}

/** t = カットの中の秒。ctx は枠の画素の座標になっていること。 */
export function paintEffect(ctx: Ctx2D, W: number, H: number, e: Effect, t: number, cutDuration: number): void {
  const k = effectLevel(e, t, cutDuration);
  if (k <= 0 || !(e.amount > 0)) return;
  const S = Math.min(W, H); const seed = seedOf(e.id); const u = Math.max(0, t - e.start); const a = e.amount;
  ctx.save();
  ctx.fillStyle = e.color; ctx.strokeStyle = e.color; ctx.lineCap = 'butt'; ctx.lineJoin = 'miter';
  switch (e.kind) {
    case 'focus': {
      const cx = e.x * W; const cy = e.y * H; const n = Math.round(50 + a * 150); const tick = Math.floor(u * 9 * e.speed + 1e-6);
      const R = Math.hypot(Math.max(cx, W - cx), Math.max(cy, H - cy)) * 1.05; const r0 = S * (0.62 - 0.36 * a);
      ctx.beginPath();
      for (let i = 0; i < n; i++) {
        const q = tick * 1000 + i; const th = ((i + rand(seed, q * 3)) / n) * Math.PI * 2; const w = (0.15 + rand(seed, q * 3 + 1)) * (Math.PI / n) * 0.75;
        // 枠の形に合わせた楕円の外から
        const r = r0 * (0.85 + rand(seed, q * 3 + 2) * 0.7); const ex = W > H ? Math.min(1.6, W / H) : 1; const ey = H > W ? Math.min(1.6, H / W) : 1;
        ctx.moveTo(cx + Math.cos(th) * r * ex, cy + Math.sin(th) * r * ey);
        ctx.lineTo(cx + Math.cos(th - w) * R * 1.4, cy + Math.sin(th - w) * R * 1.4);
        ctx.lineTo(cx + Math.cos(th + w) * R * 1.4, cy + Math.sin(th + w) * R * 1.4);
        ctx.closePath();
      }
      ctx.fill();
      break;
    }
    case 'burst': {
      const cx = e.x * W; const cy = e.y * H; const tick = Math.floor(u * 9 * e.speed + 1e-6); const n = Math.round(28 + a * 30);
      const r = S * (0.52 - 0.2 * a); const ex = W > H ? Math.min(1.5, W / H) : 1; const ey = H > W ? Math.min(1.5, H / W) : 1;
      ctx.beginPath(); ctx.rect(0, 0, W, H);
      for (let i = 0; i < n * 2; i++) {
        const q = tick * 1000 + i; const th = ((i + rand(seed, q * 2) * 0.6) / (n * 2)) * Math.PI * 2; const m = i % 2 ? 1.15 + rand(seed, q * 2 + 1) * 0.75 : 0.95 + rand(seed, q * 2 + 1) * 0.12;
        const x = cx + Math.cos(th) * r * m * ex; const y = cy + Math.sin(th) * r * m * ey;
        if (i) ctx.lineTo(x, y); else ctx.moveTo(x, y);
      }
      ctx.closePath(); ctx.fill('evenodd');
      break;
    }
    case 'speed': case 'rain': {
      const rain = e.kind === 'rain';
      const th = (e.angle * Math.PI) / 180; const L = Math.hypot(W, H); const n = Math.round((rain ? 60 : 18) + a * (rain ? 320 : 90));
      ctx.translate(W / 2, H / 2); ctx.rotate(th);
      for (let i = 0; i < n; i++) {
        const z = 0.45 + rand(seed, i * 4) * 0.55; const len = S * (rain ? 0.045 + 0.06 * z : 0.25 + 0.6 * rand(seed, i * 4 + 1)); const v = L * (rain ? 1.5 : 2.6) * z * e.speed;
        const x = mod(rand(seed, i * 4 + 2) * (L + len) + u * v + t0(e) * v, L + len) - L / 2 - len; const y = (rand(seed, i * 4 + 3) - 0.5) * L; const w = S * (rain ? 0.0022 : 0.002 + 0.008 * rand(seed, i * 4 + 1)) * z;
        ctx.globalAlpha = k * (rain ? 0.25 + 0.5 * z : 0.35 + 0.6 * z);
        if (rain) ctx.fillRect(x, y, len, w);
        else { ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x + len, y - w); ctx.lineTo(x + len, y + w); ctx.closePath(); ctx.fill(); }
      }
      break;
    }
    case 'snow': {
      const n = Math.round(40 + a * 220);
      for (let i = 0; i < n; i++) {
        const z = 0.3 + rand(seed, i * 4) ** 2 * 0.7; const r = S * 0.011 * z; const v = H * 0.16 * z * e.speed;
        const y = mod(rand(seed, i * 4 + 1) * (H + r * 4) + (u + t0(e)) * v, H + r * 4) - r * 2; const x = mod(rand(seed, i * 4 + 2) * W + Math.sin((u + t0(e)) * (0.5 + z) * e.speed + rand(seed, i * 4 + 3) * 6.28) * S * 0.03, W);
        ctx.globalAlpha = k * (0.45 + 0.5 * z);
        ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill();
      }
      break;
    }
    case 'petals': {
      const n = Math.round(12 + a * 70); const T = u + t0(e);
      for (let i = 0; i < n; i++) {
        const z = 0.45 + rand(seed, i * 5) * 0.55; const r = S * 0.02 * z; const v = H * 0.13 * z * e.speed;
        const y = mod(rand(seed, i * 5 + 1) * (H + r * 4) + T * v, H + r * 4) - r * 2; const x = mod(rand(seed, i * 5 + 2) * (W + r * 4) - T * W * 0.05 * z * e.speed + Math.sin(T * 1.3 * z * e.speed + i) * S * 0.05, W + r * 4) - r * 2;
        const ph = rand(seed, i * 5 + 3) * 6.28;
        ctx.save(); ctx.globalAlpha = k * (0.65 + 0.35 * z); ctx.translate(x, y); ctx.rotate(ph + T * (0.8 + rand(seed, i * 5 + 4)) * e.speed); ctx.scale(1, 0.35 + 0.65 * Math.abs(Math.cos(T * 1.9 * e.speed + ph)));
        ctx.beginPath(); ctx.moveTo(0, -r); ctx.bezierCurveTo(r * 0.95, -r * 0.7, r * 0.75, r * 0.75, r * 0.12, r); ctx.lineTo(0, r * 0.72); ctx.lineTo(-r * 0.12, r); ctx.bezierCurveTo(-r * 0.75, r * 0.75, -r * 0.95, -r * 0.7, 0, -r); ctx.fill();
        ctx.restore();
      }
      break;
    }
    case 'sparkle': {
      const n = Math.round(8 + a * 34);
      for (let i = 0; i < n; i++) {
        const life = 0.55 + rand(seed, i * 6) * 0.6; const ph = (u * e.speed) / life + rand(seed, i * 6 + 1); const round = Math.floor(ph); const v = Math.sin((ph - round) * Math.PI);
        const q = i * 97 + round * 7919; const th = rand(seed, q) * 6.283; const d = Math.sqrt(rand(seed, q + 1)) * 0.42;
        const x = e.x * W + Math.cos(th) * d * W; const y = e.y * H + Math.sin(th) * d * H; const r = S * (0.012 + 0.03 * rand(seed, q + 2)) * v;
        if (r < 0.2) continue;
        ctx.globalAlpha = k * Math.min(1, v * 1.4);
        ctx.beginPath();
        for (let j = 0; j < 8; j++) { const g = (j * Math.PI) / 4; const m = j % 2 ? r * 0.16 : r; const px = x + Math.cos(g) * m; const py = y + Math.sin(g) * m; if (j) ctx.lineTo(px, py); else ctx.moveTo(px, py); }
        ctx.closePath(); ctx.fill();
      }
      break;
    }
    case 'tone': {
      // 向きに沿って濃くなる網点
      const step = S * 0.022; const L = Math.hypot(W, H); const n = Math.ceil(L / step / 2) + 1; const th = (e.angle * Math.PI) / 180; const dx = Math.cos(th); const dy = Math.sin(th); const span = Math.abs(dx) * W + Math.abs(dy) * H;
      ctx.globalAlpha = k; ctx.beginPath();
      for (let i = -n; i <= n; i++) for (let j = -n; j <= n; j++) {
        const x = W / 2 + ((i + j) * step) / Math.SQRT2; const y = H / 2 + ((i - j) * step) / Math.SQRT2;
        if (x < -step || y < -step || x > W + step || y > H + step) continue;
        const g = ((x - W / 2) * dx + (y - H / 2) * dy) / span + 0.5; const r = step * 0.62 * Math.max(0, Math.min(1, (g - (1 - a)) / 0.8));
        if (r > step * 0.05) { ctx.moveTo(x + r, y); ctx.arc(x, y, r, 0, Math.PI * 2); }
      }
      ctx.fill();
      break;
    }
    case 'flash': ctx.globalAlpha = Math.min(1, k * a); ctx.fillRect(0, 0, W, H); break;
    case 'vignette': {
      // 画素の比に合わせた楕円
      ctx.translate(W / 2, H / 2); ctx.scale(W / 2, H / 2);
      const g = ctx.createRadialGradient(0, 0, 0.45, 0, 0, 1.42);
      g.addColorStop(0, `${e.color}00`); g.addColorStop(1, e.color);
      ctx.globalAlpha = k * a; ctx.fillStyle = g; ctx.fillRect(-1, -1, 2, 2);
      break;
    }
    case 'bars': { const b = H * 0.3 * a * (k * k * (3 - 2 * k)); ctx.fillRect(0, 0, W, b); ctx.fillRect(0, H - b, W, b); break; }
  }
  ctx.restore();
}
/** 途中から始まる雨や雪も、初めから降っていたように見せるための時刻のずれ。 */
const t0 = (e: Effect): number => (e.start < 0 ? -e.start : 0) + 7.3;
