// 自分の声の見本を作る（較正）と、保存してあった見本を読む（docs/assetmaker/pro-contract.md §2.1 の makeProfile・profileFromUnknown）。
import { clearFrames, gateOf, voicedAt } from './analyze.ts';
import { COEFS, STEP, analyse, loudness, quantile, resample } from './dsp.ts';
import { BUILTIN_PROFILES, SPREAD, VOWELS } from './profile.ts';
import type { ProfileTakes, VowelProfile } from './types.ts';

const KANA = ['あ', 'い', 'う', 'え', 'お'] as const;
const NEED = 0.3; // 1 つの母音に要る、声の出ている長さ（秒）
const APART = 1.1; // 母音どうしが、これより近ければ聞き分けられない（標準の見本のばらつきで測った、係数 1 つあたりの差）

/** 1 つの母音の声 → c1〜c12 の真ん中の値と、揺れ。声が足りなければ null。 */
function measure(take: Float32Array, rate: number): { mean: number[]; sway: number[] } | null {
  const f = analyse(resample(take, rate)); const voiced = voicedAt(f.rms, gateOf(f.rms));
  const all = clearFrames(f, voiced); const cut = Math.floor(all.length * 0.12); const use = all.slice(cut, all.length - cut); // 出だしと終わりの揺れを除く
  if (all.length * STEP < NEED) return null;
  const mean: number[] = []; const sway: number[] = [];
  for (let i = 0; i < COEFS; i++) {
    const v = use.map((k) => f.c[k * COEFS + i]); mean.push(quantile(v, 0.5)); sway.push((quantile(v, 0.84) - quantile(v, 0.16)) / 2);
  }
  return { mean, sway };
}

/**
 * 伸ばした声の母音は、話す時より形が大げさで、録り方の癖も 1 つずつ違う。そのまま見本にすると話し声で外れやすいので、
 * 標準の見本のうち並びがいちばん似た物を、その声の所まで動かして、半分ずつ混ぜる。
 */
function soften(own: readonly (readonly number[])[]): number[][] {
  let best: number[][] = []; let least = Infinity;
  for (const p of BUILTIN_PROFILES) {
    const moved = p.mean.map((m) => m.map((x, i) => x + own.reduce((s, v, j) => s + v[i] - p.mean[j][i], 0) / own.length));
    const cost = moved.reduce((s, m, j) => s + m.reduce((q, x, i) => q + ((x - own[j][i]) / SPREAD[i]) ** 2, 0), 0);
    if (cost < least) { least = cost; best = moved; }
  }
  return own.map((v, j) => v.map((x, i) => (x + best[j][i]) / 2));
}

/** 「あ・い・う・え・お」を 1 つずつ伸ばした声 → 自分の声の見本。作れない時は、理由と次の手（画面にそのまま出せる文）。 */
export function makeProfile(takes: ProfileTakes, rate: number, name: string): VowelProfile | string {
  if (!(rate >= 8000 && rate <= 384000)) return '音の速さ（サンプリング周波数）が使えない値です。マイクをつなぎ直して、もう一度録ってください。';
  const got: { mean: number[]; sway: number[] }[] = [];
  for (const [j, v] of VOWELS.entries()) {
    const take = takes[v]; const m = take instanceof Float32Array && take.length ? measure(take, rate) : null;
    if (!m) return `「${KANA[j]}」の声が聞き取れませんでした。マイクに近づいて、「${KANA[j]}ー」と 1 秒ほど伸ばして録り直してください。`;
    got.push(m);
  }
  let close: [number, number, number] = [Infinity, 0, 0];
  for (let a = 0; a < 5; a++) for (let b = a + 1; b < 5; b++) {
    const d = Math.sqrt(got[a].mean.reduce((s, x, i) => s + ((x - got[b].mean[i]) / SPREAD[i]) ** 2, 0) / COEFS) * 2;
    if (d < close[0]) close = [d, a, b];
  }
  if (close[0] < APART) return `「${KANA[close[1]]}」と「${KANA[close[2]]}」の声がほとんど同じでした。口の形をはっきり変えて、その 2 つを録り直してください。`;
  const spread = SPREAD.map((s, i) => Math.round(Math.hypot(s * 0.6, 1.5 * Math.sqrt(got.reduce((q, m) => q + m.sway[i] ** 2, 0) / 5)) * 1000) / 1000); // 伸ばした声は揺れが小さすぎるので、話す時の分を足す
  const still = takes.silence instanceof Float32Array ? quantile(loudness(takes.silence, rate), 0.5) : 0;
  return {
    version: 1, name: cleanName(name), builtin: false, mean: soften(got.map((m) => m.mean)).map((m) => m.map((x) => Math.round(x * 1000) / 1000)), spread,
    noise: Number.isFinite(still) ? Math.min(1, Math.max(0, Math.round(still * 1e6) / 1e6)) : 0,
  };
}

const cleanName = (v: unknown): string => { const s = typeof v === 'string' ? [...v.replace(/[\u0000-\u001f\u007f]/g, '').trim()].slice(0, 40).join('') : ''; return s || '自分の声'; };
const numbers = (v: unknown, n: number, low: number, high: number): number[] | null =>
  (Array.isArray(v) && v.length === n && v.every((x) => typeof x === 'number' && x >= low && x <= high) ? [...v] : null);

/** 保存してあった見本を読む。形が違う・数が範囲の外なら null。 */
export function profileFromUnknown(v: unknown): VowelProfile | null {
  if (typeof v !== 'object' || v === null) return null;
  const o = v as Record<string, unknown>;
  if (o.version !== 1 || !Array.isArray(o.mean) || o.mean.length !== 5) return null;
  const mean = o.mean.map((x) => numbers(x, COEFS, -200, 200)); const spread = numbers(o.spread, COEFS, 0.01, 100);
  if (!spread || mean.some((x) => !x)) return null;
  const noise = typeof o.noise === 'number' && o.noise >= 0 && o.noise <= 1 ? o.noise : 0;
  return { version: 1, name: cleanName(o.name), builtin: o.builtin === true, mean: mean as number[][], spread, noise };
}
