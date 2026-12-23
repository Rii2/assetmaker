// しゃべっている所（docs/assetmaker/pro-contract.md §2.1 の speechSpans）。長い録音を、間で切ってセリフに分ける時に使う。
import { gateOf, isToned, voicedAt } from './analyze.ts';
import { RATE, isRate, loudness, solid, toneAt } from './dsp.ts';
import type { SpeechSpan } from './types.ts';

const TICK = 0.04; // これより短い音（カチッという雑音など）は、声に数えない（秒）
const pick = (v: number | undefined, low: number, high: number, or: number): number => (typeof v === 'number' && Number.isFinite(v) ? Math.min(high, Math.max(low, v)) : or);

/**
 * 声の区間（秒・昇順・重ならない）。gap 秒より長い静けさで切り、前後に pad 秒を足す。
 * most = 区間の数の上限（セリフの数など）。多すぎる時は、間の短い所からつなぐ。
 */
export function speechSpans(pcm: Float32Array, rate: number, o: { gap?: number; pad?: number; most?: number } = {}): SpeechSpan[] {
  if (!isRate(rate) || !pcm.length) return [];
  const gap = pick(o.gap, 0.02, 60, 0.35); const pad = pick(o.pad, 0, 5, 0.08); const most = Math.floor(pick(o.most, 1, 100000, 100000));
  const end = pcm.length / rate; const x = solid(pcm);
  // 8 kHz までの音（口と同じ聞き方）で聞こえる所と、上の端まで入れて聞こえる所の、どちらも声とみなす（「さ」の息は 8 kHz より上が強く、頭が欠ける）
  const heard = (wide: boolean): Uint8Array => { const rms = loudness(x, rate, wide); return voicedAt(rms, gateOf(rms, 0, (k) => isToned(toneAt(x, rate, k)))); };
  const on = heard(false); if (rate > RATE) heard(true).forEach((v, k) => { if (v) on[k] = 1; });
  let list: SpeechSpan[] = [];
  for (let k = 0; k < on.length; k++) {
    if (!on[k]) continue;
    let e = k; while (e < on.length && on[e]) e++;
    const from = Math.max(0, k * 0.01 - 0.005); const to = Math.min(end, e * 0.01 - 0.005); const last = list[list.length - 1]; k = e;
    if (to - from < TICK) continue;
    if (last && from - last.to <= gap) last.to = to; else list.push({ from, to });
  }
  while (list.length > most) {
    const gaps = list.slice(1).map((s, i) => s.from - list[i].to).sort((a, b) => a - b); const limit = gaps[list.length - most - 1]; let left = list.length - most;
    const next: SpeechSpan[] = [];
    for (const s of list) { const last = next[next.length - 1]; if (last && left > 0 && s.from - last.to <= limit) { last.to = s.to; left--; } else next.push({ ...s }); }
    list = next;
  }
  // 足した分が、となりの区間に掛からないように、間の真ん中で止める
  return list.map((s, i) => ({ from: Math.max(0, s.from - pad, i ? (list[i - 1].to + s.from) / 2 : 0), to: Math.min(end, s.to + pad, i + 1 < list.length ? (s.to + list[i + 1].from) / 2 : end) }));
}
