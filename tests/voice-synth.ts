// 声の試験の素材: 音源フィルターで作る声（声帯の代わりの脈 → 声道の代わりの共鳴 → 音）。本物の声は使わない。
// 分析の側（src/voice/profile.ts）は山の並びからスペクトルを直接計算するので、作り方は別（こちらは時間の順に鳴らす）。
import type { Phone } from '../src/voice/types.ts';

export function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => { s = (s + 0x6d2b79f5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
export interface Speaker { readonly name: string; readonly f0: number; readonly scale: number; readonly gap: number; readonly vowels: Readonly<Record<string, readonly number[]>> }
const MALE = { a: [656, 1345, 2550, 3500], i: [305, 2101, 2950, 3550], u: [350, 1653, 2350, 3450], e: [447, 1871, 2550, 3500], o: [422, 1102, 2500, 3450] };
const FEMALE = { a: [763, 1568, 2950, 4100], i: [329, 2472, 3300, 4200], u: [388, 1817, 2800, 4050], e: [472, 2232, 3000, 4150], o: [458, 1187, 2900, 4050] };
export const SPEAKERS: readonly Speaker[] = [
  { name: '男', f0: 118, scale: 1, gap: 1000, vowels: MALE },
  { name: '女', f0: 225, scale: 1, gap: 1150, vowels: FEMALE },
  { name: '高い声', f0: 335, scale: 1.15, gap: 1150, vowels: FEMALE },
];
export const V5 = ['a', 'i', 'u', 'e', 'o'] as const;

interface Sound { f: number[]; buzz: number; hiss: number; from: number }
const NASAL = [270, 1100, 2300, 3300]; const SOFT = [350, 1400, 2500, 3500];
/** 音素の鳴らし方: 共鳴・声の強さ・息の強さ・息の下の端（Hz）。 */
function soundOf(p: string, who: Speaker, next: readonly number[]): Sound {
  if (who.vowels[p]) return { f: [...who.vowels[p]], buzz: 1, hiss: 0.004, from: 0 };
  if (p === 'pau' || p === 'cl') return { f: [...next], buzz: 0, hiss: 0, from: 0 };
  if (/^(N|m|n|my|ny)$/.test(p)) return { f: NASAL, buzz: 0.35, hiss: 0.002, from: 0 };
  if (/^(b|d|g|by|gy|z|j)$/.test(p)) return { f: NASAL, buzz: 0.12, hiss: /z|j/.test(p) ? 0.08 : 0.002, from: 3000 };
  if (/^(s|ts|sh|ch|hy)$/.test(p)) return { f: [...next], buzz: 0, hiss: 0.16, from: /h/.test(p) ? 2300 : 4200 };
  if (/^(h|f)$/.test(p)) return { f: [...next], buzz: 0, hiss: 0.1, from: 600 };
  if (/^(k|t|p|ky|py|ty)$/.test(p)) return { f: [...next], buzz: 0, hiss: 0, from: 1200 };
  return { f: SOFT.map((x, i) => (x + next[i]) / 2), buzz: 0.4, hiss: 0.003, from: 0 }; // r・w・y など
}

export interface Said { pcm: Float32Array; rate: number; phones: Phone[]; duration: number }
/**
 * 音素と長さの並びを、その人の声で鳴らす。drift = 山の位置の個人差（0.05 なら ±5%）・lead = 頭と終わりの静けさ（秒）。
 * rate は 11〜48 kHz で使う（それより低いと 4 つ目の山が端で折れ、高いと上の山が積み重なって、別の音になる）。
 * どの山も、となりの音へ 30 ms ほどかけて動く（切り貼りの音にしない）。
 */
export function say(list: readonly (readonly [string, number])[], who: Speaker, o: { rate?: number; seed?: number; drift?: number; lead?: number; gain?: number; noise?: number } = {}): Said {
  const rate = o.rate ?? 24000; const r = rng(o.seed ?? 1); const drift = o.drift ?? 0.04; const lead = o.lead ?? 0.15; const gain = o.gain ?? 0.3;
  const own = [r(), r(), r(), r()].map((x) => 1 + (x * 2 - 1) * drift);
  const phones: Phone[] = []; let at = lead;
  for (const [p, d] of list) { phones.push({ p, t: at, d }); at += d; }
  const duration = at + lead; const n = Math.round(duration * rate); const pcm = new Float32Array(n);
  const vowelAfter = (i: number): readonly number[] => { for (let k = i; k < list.length; k++) if (who.vowels[list[k][0]]) return who.vowels[list[k][0]]; return who.vowels.a; };
  const sounds = list.map(([p], i) => soundOf(p, who, vowelAfter(i)));
  const poles: number[] = []; { let top = who.vowels.a[3] + who.gap; while (top * who.scale < rate / 2 - 300) { poles.push(top); top += who.gap; } }
  const count = 4 + poles.length; const y1 = new Float64Array(count); const y2 = new Float64Array(count);
  const f = [...(sounds[0]?.f ?? SOFT)]; let buzz = 0; let hiss = 0; let phase = 0; let source = 0; let last = 0; let i = 0; let n1 = 0; let n2 = 0;
  for (let k = 0; k < n; k++) {
    const t = k / rate; while (i < phones.length && t >= phones[i].t + phones[i].d) i++;
    const on = i < phones.length && t >= phones[i].t; const s = on ? sounds[i] : null; const p = on ? phones[i].p : 'pau';
    const slow = 1 - Math.exp(-1 / (0.012 * rate)); const quick = 1 - Math.exp(-1 / (0.005 * rate));
    if (s) for (let q = 0; q < 4; q++) f[q] += (s.f[q] - f[q]) * slow;
    // 破裂音は、終わりの 15 ms だけ息が出る
    const burst = s && /^(k|t|p|ky|py|ty)$/.test(p) && t > phones[i].t + phones[i].d - 0.015 ? 0.12 : 0;
    buzz += ((s ? s.buzz : 0) - buzz) * quick; hiss += ((s ? s.hiss + burst : 0) - hiss) * quick;
    phase += (who.f0 * (1.08 - (0.16 * t) / duration + 0.015 * Math.sin(2 * Math.PI * 5.3 * t))) / rate;
    let pulse = 0; if (phase >= 1) { phase -= 1; pulse = 1; }
    source += (pulse * Math.sqrt(rate / who.f0) - source) * (1 - Math.exp((-2 * Math.PI * 250) / rate)); // 声帯の音は高いほど弱い（放射と合わせて 1 オクターブ 6 dB）
    const white = r() * 2 - 1; const cut = Math.exp((-2 * Math.PI * (s?.from ?? 0)) / rate); n1 = cut * (n1 + white - last); last = white; n2 = n1;
    let x = source * buzz;
    for (let q = 0; q < count; q++) {
      const hz = Math.min(rate * 0.47, (q < 4 ? f[q] * own[q] : poles[q - 4]) * who.scale); const wide = q < 2 ? 70 + hz * 0.03 : 50 + hz * 0.035;
      const c = -Math.exp((-2 * Math.PI * wide) / rate); const b = 2 * Math.exp((-Math.PI * wide) / rate) * Math.cos((2 * Math.PI * hz) / rate);
      const y = (1 - b - c) * x + b * y1[q] + c * y2[q]; y2[q] = y1[q]; y1[q] = y; x = y;
    }
    pcm[k] = x + n2 * hiss + (r() * 2 - 1) * (o.noise ?? 0.0004);
  }
  let top = 1e-9; for (const v of pcm) top = Math.max(top, Math.abs(v));
  for (let k = 0; k < n; k++) pcm[k] *= gain / top;
  return { pcm, rate, phones, duration };
}
