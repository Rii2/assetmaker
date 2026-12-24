// Run with: node --experimental-strip-types --no-warnings tests/scene-sound.test.ts
// 11 動画の音と書き出しの試験: 混ぜる（mix）・口（lips）・書き出しの設定（job）・本体（run）・符号化の小物（encode）。符号化・PNG・canvas は偽物を渡す。
import * as E from '../src/scene/edit.ts';
import { AAC_CONFIG, colorOf, defaultOpusHead, lagOf } from '../src/scene/export/encode.ts';
import type { AvFactory, AvOptions } from '../src/scene/export/encode.ts';
import { AUDIO_BITS, EXPORT_DEFAULT, MAX_FRAMES_ZIP, buildSrt, exportName, exportRange, exportSize, guessBytes, videoBits } from '../src/scene/export/job.ts';
import type { SceneExportJob } from '../src/scene/export/job.ts';
import { runSceneExport } from '../src/scene/export/run.ts';
import type { ExportCanvas, SceneExportDeps, SceneExportResult } from '../src/scene/export/run.ts';
import { mouthFromPcm } from '../src/scene/lips.ts';
import { encodeWav, hasSound, mixPlan, mixRange, peaks, softClip } from '../src/scene/mix.ts';
import type { Pcm, PcmBank } from '../src/scene/mix.ts';
import type { ScenePainter } from '../src/scene/paint.ts';
import { sampleProject } from '../src/scene/sample.ts';
import { layoutOf } from '../src/scene/timeline.ts';
import { AUDIO_RATE, SceneError } from '../src/scene/types.ts';
import type { MouthKey, SceneProject, SoundClip } from '../src/scene/types.ts';
import { unzip } from '../src/util/unzip.ts';
import { SPEAKERS, say } from './voice-synth.ts';

let passes = 0;
let failures = 0;
function check(name: string, ok: boolean, detail = ''): void {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
  if (ok) passes++; else failures++;
}
const near = (a: number, b: number, e = 1e-6): boolean => Math.abs(a - b) <= e;
function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => { s = (s + 0x6d2b79f5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const S = (sec: number): number => Math.round(sec * AUDIO_RATE);
/** f(サンプルの番号) で作る音。 */
const make = (n: number, ...f: ((i: number) => number)[]): Pcm => ({ length: n, channels: f.map((g) => Float32Array.from({ length: n }, (_, i) => g(i))) });
const flat = (sec: number, v: number): Pcm => make(S(sec), () => v);
const must = (r: E.Added): { p: SceneProject; id: string } => { if (r.id === null) throw new Error('足せませんでした'); return { p: r.p, id: r.id }; };
/** 音を足した作品と、その音を引く表。 */
function stage(seconds: readonly number[], pcms: readonly Pcm[], fps = 30): { p: SceneProject; bank: PcmBank; ids: string[]; cuts: string[] } {
  let p = E.newProject({ fps });
  while (p.cuts.length < seconds.length) p = must(E.addCut(p, null)).p;
  p = { ...p, cuts: p.cuts.map((c, i) => ({ ...c, duration: seconds[i] })) };
  const map = new Map<string, Pcm>(); const ids: string[] = [];
  for (const m of pcms) { const r = must(E.addSound(p, { name: '音', mime: 'audio/wav', bytes: new Uint8Array(4), duration: m.length / AUDIO_RATE })); p = r.p; map.set(r.id, m); ids.push(r.id); }
  return { p, bank: (id) => map.get(id) ?? null, ids, cuts: p.cuts.map((c) => c.id) };
}
function put(p: SceneProject, cut: string | null, sound: string, t: number, patch: Partial<SoundClip> = {}): SceneProject {
  const r = must(E.addClip(p, cut, sound, t));
  return E.setClip(r.p, cut, r.id, { fadeIn: 0, fadeOut: 0, volume: 1, loop: false, ...patch });
}
function voice(p: SceneProject, cut: string, sound: string, t: number, volume = 1): SceneProject {
  const r = must(E.addLine(p, cut, t, { text: 'こんにちは' }));
  return E.setLine(r.p, cut, r.id, { soundId: sound, volume });
}
const whole = (p: SceneProject, bank: PcmBank): [Float32Array, Float32Array] => { const m = mixPlan(p); return mixRange(m, bank, 0, m.length); };
/** a〜b 秒（端は含まない）が全部 v か。 */
const level = (x: Float32Array, a: number, b: number, v: number, e = 1e-6): boolean => { for (let i = S(a); i < Math.min(x.length, S(b)); i++) if (!near(x[i], v, e)) return false; return b > a; };

// ---- mix: 置き方 ----
{
  const { p: base, bank, ids, cuts } = stage([1, 2], [flat(0.5, 0.25), make(S(0.5), () => 0.1, () => -0.3)]);
  let [l, r] = whole(put(base, cuts[1], ids[0], 0.5), bank);
  check('効果音は、カットの頭 + 置いた時刻から音の長さだけ鳴る', l.length === S(3) && level(l, 0, 1.5, 0) && level(l, 1.5, 2, 0.25) && level(l, 2, 3, 0));
  check('1 本の音は左右に同じ物が出る', r.every((v, i) => v === l[i]));
  [l, r] = whole(put(base, null, ids[1], 0), bank);
  check('左右 2 本の音は、左右のまま', level(l, 0, 0.5, 0.1) && level(r, 0, 0.5, -0.3));
  const ramp = make(S(1), (i) => i / S(1)); const st = stage([2], [ramp]);
  [l] = whole(put(st.p, st.cuts[0], st.ids[0], 0.5, { offset: 0.25, duration: 0.5 }), st.bank);
  check('頭を飛ばす・長さを決める: 音の途中から、決めた長さだけ', level(l, 0, 0.5, 0) && near(l[S(0.5)], 0.25) && near(l[S(1) - 1], 0.75, 1e-4) && level(l, 1, 2, 0));
  [l] = whole(put(st.p, st.cuts[0], st.ids[0], 0, { offset: 0.8, duration: 1.5 }), st.bank);
  check('長さが音より長いときは、音の終わりまで', l[S(0.2) - 1] > 0.9 && level(l, 0.2, 2, 0));
  [l] = whole(put(st.p, null, st.ids[0], 0, { offset: 0.5, loop: true }), st.bank);
  check('繰り返し: 飛ばした頭には戻らず、入れ物の終わりまで続く', near(l[S(0.5)], 0.5) && near(l[S(1.5)], 0.5) && near(l[S(2) - 1], 1, 0.05) && Math.min(...l.subarray(0, S(2))) >= 0.5 - 1e-6);
  const sm = stage([1, 1], [flat(0.2, 0.3)]);
  [l] = whole(put(sm.p, sm.cuts[0], sm.ids[0], 0.5, { loop: true }), sm.bank);
  check('繰り返す効果音は、そのカットの終わりまで', level(l, 0.5, 1, 0.3) && level(l, 1, 2, 0));
  [l] = whole(put(sm.p, sm.cuts[0], sm.ids[0], 0.9), sm.bank);
  check('繰り返さない効果音は、次のカットへ余韻が残る', level(l, 0.9, 1.1, 0.3) && level(l, 1.1, 2, 0));
}
{
  const { p: base, bank, ids } = stage([4], [flat(3, 0.5), flat(1, 0.5)]);
  let [l] = whole(put(base, null, ids[0], 0, { fadeIn: 1, fadeOut: 1 }), bank);
  check('だんだん大きく・小さく: 頭と終わりは 0、途中はまっすぐな坂', l[0] === 0 && near(l[S(0.5)], 0.25, 1e-4) && level(l, 1, 2, 0.5) && near(l[S(2.5)], 0.25, 1e-4) && l[S(3) - 1] < 0.001);
  [l] = whole(put(base, null, ids[0], 0, { volume: 0.5 }), bank);
  check('音量が掛かる', level(l, 0, 3, 0.25));
  [l] = whole(E.setProject(put(base, null, ids[0], 1), { ending: { kind: 'black', duration: 1 } }), bank);
  check('終わりの暗転に合わせて、全体の音も消えていく', level(l, 1, 3, 0.5) && near(l[S(3.5)], 0.25, 1e-3) && l[S(4) - 1] < 0.001);
  // 声 1 秒を 1.5 秒の所に。BGM は 3 秒
  const bgm = put(E.setProject(base, { ducking: 0.6 }), null, ids[0], 0);
  const silent: PcmBank = (id) => (id === ids[1] ? flat(1, 0) : bank(id));
  [l] = whole(voice(bgm, base.cuts[0].id, ids[1], 1.5), silent);
  check('声の間は BGM が下がる・前後はなだらかに戻る', level(l, 0, 1.3, 0.5) && level(l, 1.5, 2.5, 0.2, 1e-5) && l[S(1.4)] < 0.5 && l[S(1.4)] > 0.2 && l[S(2.7)] > 0.2 && l[S(2.7)] < 0.5 && level(l, 2.96, 3, 0.5));
  let step = 0; for (let i = 1; i < S(2.99); i++) step = Math.max(step, Math.abs(l[i] - l[i - 1]));
  check('BGM の下がり方に段差が無い（プツッと鳴らない）', step < 0.001, String(step));
  [l] = whole(voice(E.setProject(bgm, { ducking: 0 }), base.cuts[0].id, ids[1], 1.5), silent);
  check('下げる量 0 なら、BGM はそのまま', level(l, 0, 3, 0.5));
  const se = put(E.setProject(base, { ducking: 1 }), base.cuts[0].id, ids[0], 0);
  [l] = whole(voice(se, base.cuts[0].id, ids[1], 1.5), silent);
  check('効果音は、声の間も下がらない', level(l, 0, 3, 0.5));
  [l] = whole(voice(bgm, base.cuts[0].id, ids[1], 1.5, 0), bank);
  check('音量 0 の声では、BGM は下がらない', level(l, 0, 3, 0.5), `声の間の BGM ${l[S(2)].toFixed(2)}（下がる前は 0.50）`);
}
{
  const { p, bank, ids } = stage([1], [flat(1, 0.9)]);
  let loud = p; for (let i = 0; i < 6; i++) loud = put(loud, null, ids[0], 0);
  const [l] = whole(loud, bank);
  check('重ねすぎても 1 を越えない', l.every((v) => v <= 1) && l[100] > 0.95);
  let ok = true; let last = -2;
  for (let x = -4; x <= 4; x += 0.01) { const y = softClip(x); if (y < last - 1e-12 || Math.abs(y) > 1 || !near(softClip(-x), -y, 1e-12) || (Math.abs(x) <= 0.8 && y !== x)) ok = false; last = y; }
  check('丸め: 0.8 までは素通し・その先もなめらかに増えて 1 を越えない・左右対称', ok && near(softClip(0.8001), 0.8001, 1e-6));
  check('鳴る音があるか: 音量 0・全体の後ろ・開けない音は数えない', hasSound(mixPlan(put(p, null, ids[0], 0)), bank) && !hasSound(mixPlan(p), bank) && !hasSound(mixPlan(put(p, null, ids[0], 0, { volume: 0 })), bank)
    && !hasSound(mixPlan(put(p, null, ids[0], 0)), () => null) && !hasSound({ ...mixPlan(put(p, null, ids[0], 0)), length: 0 }, bank));
}

// ---- mix: 切り出してつないでも同じ ----
/** 繰り返し・坂・声・終わりを全部入れた作品。 */
function busy(fps: number): { p: SceneProject; bank: PcmBank; cuts: string[] } {
  const r = rng(5); const noise = (): number => r() * 1.6 - 0.8;
  const st = stage([1.03, 0.77, 1.5], [make(S(0.31) + 7, noise, noise), make(S(0.9), (i) => Math.sin(i / 20) * 0.7), make(S(5), noise)], fps);
  let p = E.setProject(st.p, { ducking: 0.7, ending: { kind: 'black', duration: 0.8 } });
  p = put(p, null, st.ids[0], 0.1, { loop: true, fadeIn: 0.7, fadeOut: 0.9, offset: 0.05, volume: 0.8 });
  p = put(p, null, st.ids[2], 0.4, { fadeOut: 0.3, duration: 2, offset: 1.1 });
  p = put(p, st.cuts[1], st.ids[0], 0.2, { loop: true, volume: 1.7 });
  p = put(p, st.cuts[0], st.ids[1], 0.6, { fadeIn: 0.2 });
  p = voice(p, st.cuts[0], st.ids[1], 0.3); p = voice(p, st.cuts[2], st.ids[1], 0.9);
  return { p, bank: st.bank, cuts: st.cuts };
}
for (const fps of [24, 30, 60]) {
  const { p, bank } = busy(fps); const plan = mixPlan(p);
  const [L, R] = mixRange(plan, bank, 0, plan.length);
  const r = rng(fps); let bad = -1; let parts = 0;
  for (const size of [() => 24000, () => 1024, () => 1 + Math.floor(r() * 9000)]) {
    for (let at = 0; at < plan.length;) {
      const n = Math.min(size(), plan.length - at); const [a, b] = mixRange(plan, bank, at, n);
      for (let i = 0; i < n; i++) if ((a[i] !== L[at + i] || b[i] !== R[at + i]) && bad < 0) bad = at + i;
      at += n; parts++;
    }
  }
  check(`${fps} コマ: 細かく切ってつないだ音が、まとめて作った音と 1 サンプルも違わない`, bad < 0 && L.some((v) => v !== 0), bad < 0 ? `${parts} 個` : `${bad} サンプル目`);
  check(`${fps} コマ: 音の長さ = コマ数 / 速さ`, plan.length === Math.round((layoutOf(p).frames * AUDIO_RATE) / fps));
}
{
  const { p, bank } = busy(30); const plan = mixPlan(p);
  const [a] = mixRange(plan, bank, plan.length - 10, 30); const [b] = mixRange(plan, bank, -20, 30);
  check('範囲の外は無音', a.subarray(10).every((v) => v === 0) && b.subarray(0, 20).every((v) => v === 0));
}
{
  // カットを分けても、聞こえる音は変わらない（トラックの置き方が変わるだけ）
  const st = stage([3], [flat(1.5, 0.3), flat(0.2, 0.2)]); const c = st.cuts[0];
  const split = (p: SceneProject): SceneProject => must(E.splitCut(p, c, 1)).p;
  const same = (p: SceneProject): number => { const [a] = whole(p, st.bank); const [b] = whole(split(p), st.bank); let n = 0; for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) n++; return a.length === b.length ? n : -1; };
  check('カットを分けても、声・効果音・BGM はそのまま', same(put(put(voice(st.p, c, st.ids[0], 0.5), c, st.ids[0], 2), null, st.ids[1], 0, { loop: true })) === 0);
  const n = same(put(st.p, c, st.ids[1], 0.5, { loop: true }));
  check('カットを分けても、繰り返す効果音が途切れない', n === 0, `${(n / AUDIO_RATE).toFixed(2)} 秒ぶん無音になる`);
}

// ---- mix: 小物 ----
{
  const l = Float32Array.from([0, 0.5, 1, 2]); const r = Float32Array.from([-0.5, -1, -2, 0.25]);
  const w = encodeWav([[l.subarray(0, 3), r.subarray(0, 3)], [l.subarray(3), r.subarray(3)]]);
  const v = new DataView(w.buffer); const text = (at: number, n: number): string => String.fromCharCode(...w.subarray(at, at + n));
  check('WAV: 頭の 44 バイト（48 kHz・左右・16bit）', w.length === 60 && text(0, 4) === 'RIFF' && text(8, 8) === 'WAVEfmt ' && text(36, 4) === 'data' && v.getUint32(4, true) === 52 && v.getUint32(16, true) === 16
    && v.getUint16(20, true) === 1 && v.getUint16(22, true) === 2 && v.getUint32(24, true) === 48000 && v.getUint32(28, true) === 192000 && v.getUint16(32, true) === 4 && v.getUint16(34, true) === 16 && v.getUint32(40, true) === 16);
  const got = Array.from({ length: 8 }, (_, i) => v.getInt16(44 + i * 2, true));
  check('WAV: 左・右の順に並び、大きすぎる値は止まる', got.join() === [0, -16383, 16384, -32767, 32767, -32767, 32767, 8192].join(), got.join());
  check('WAV: 音が無くても壊れない', encodeWav([]).length === 44);
  const a = peaks(make(48000, (i) => (i < 24000 ? 0.2 : -0.7)), 10);
  check('波形: 区間ごとのいちばん大きい振れ', a.length === 10 && a.subarray(0, 5).every((x) => near(x, 0.2)) && a.subarray(5).every((x) => near(x, 0.7)));
  check('波形: 0 個・中身の無い音でも壊れない', peaks(flat(1, 1), 0).length === 0 && peaks({ channels: [], length: 0 }, 3).join() === '0,0,0');
}

// ---- lips ----
// 口は src/voice が作る（形と開き具合つき・24 コマ・音より 1 コマ早く動く）。前は 0.05 秒ごとの大きさだけを見て、声が続くと 0.15 秒ごとに閉じていた。
// 直した固定値が正しい訳（測った差。負 = 音より早い）:
//   この下の、0.5〜1.1 秒と 1.7〜2.1 秒だけ鳴る音: 開く 0.458・1.667 秒（音の始まりの 42・33 ms 前 = 先に動かす 1 コマと、コマの頭にそろえた分）、閉じる 1.083・2.083 秒（終わりの 17 ms 前）。
//   先に動かさない（lead 0）なら 開く 0・+8 ms、閉じる +25 ms・+25 ms で、どれも 1 コマ（42 ms）の中。
//   作った声 3 人 × 3 文（声の区切り 21 個）: 始まりとの差の中央 17 ms・終わり 8 ms（lead 0）。前の計算は 50 ms・20 ms で、いちばん外れた所は始まり +300 ms・終わり −250 ms。
const LEAD = 1 / 24;
{
  const tone = (i: number): number => Math.sin((i * 2 * Math.PI * 220) / AUDIO_RATE) * 0.5;
  // 0.5 秒 無音・0.6 秒 声・0.6 秒 無音・0.4 秒 声・0.5 秒 無音
  const on = (t: number): boolean => (t >= 0.5 && t < 1.1) || (t >= 1.7 && t < 2.1);
  const k = mouthFromPcm(make(S(2.6), (i) => (on(i / AUDIO_RATE) ? tone(i) : 0)));
  const state = (keys: readonly MouthKey[], t: number): string => { let s = 'closed'; for (const x of keys) if (x.t <= t + 1e-9) s = x.tag; return s; };
  const opens = (a: number, b: number): number => { let n = 0; for (let t = a; t < b; t += 0.01) if (state(k, t) === 'open') n++; return n / ((b - a) / 0.01); };
  check('口: 無音の間は閉じたまま（開くのは、音の 1 コマ前から）', opens(0, 0.5 - LEAD - 1e-6) === 0 && opens(1.1, 1.7 - LEAD - 1e-6) === 0 && opens(2.1, 2.6) === 0);
  check('口: 声が始まってすぐ開き、声の間はほとんど開いている', state(k, 0.5) === 'open' && state(k, 1.7) === 'open' && opens(0.5, 1.1) > 0.9 && opens(1.7, 2.1) > 0.9, `${opens(0.5, 1.1).toFixed(2)}・${opens(1.7, 2.1).toFixed(2)}`);
  check('口: 開け閉めは、音の始まりと終わりから 1 コマの中', k.length === 5 && [0.5, 1.1, 1.7, 2.1].every((t, i) => k[i + 1].t <= t + 1e-9 && k[i + 1].t >= t - LEAD - 1e-6), k.map((x) => x.t.toFixed(3)).join());
  // 前の「声の間は、ときどき閉じてパクパクする」は、伸ばしている音でも閉じる間違いだった
  check('口: 伸ばしている音の途中では閉じない', !k.some((x) => x.tag === 'closed' && ((x.t > 0.5 && x.t < 1.1 - LEAD) || (x.t > 1.7 && x.t < 2.1 - LEAD))));
  const order = (x: readonly MouthKey[]): boolean => x.every((v, i) => i === 0 || (v.t > x[i - 1].t && v.tag !== x[i - 1].tag));
  check('口: 時刻の順・開くと閉じるが交互（母音が 1 つの音）・最後は閉じる', order(k) && k[0].t === 0 && k.at(-1)!.tag === 'closed');
  check('口: どの印にも形と開き具合が付く（閉じ = n）', k.every((x) => (x.shape === 'n') === (x.tag === 'closed') && x.shape !== undefined && typeof x.level === 'number'));
  // 声は必ず揺れる。大きさがまったく変わらない音は、笛やうなりとして声に数えない（voice/analyze.ts の gateOf）
  const sung = make(S(1), (i) => tone(i) * (0.8 + 0.2 * Math.sin((i * 2 * Math.PI * 5.3) / AUDIO_RATE))); const all = mouthFromPcm(sung);
  check('口: 頭から終わりまで声でも、0 秒のキーは 1 つ・終わりで閉じる', all[0].t === 0 && all[0].tag === 'open' && order(all) && all.at(-1)!.tag === 'closed' && all.at(-1)!.t <= 1 + 1e-9);
  check('口: 大きさがまったく揺れない音（笛・うなり）では開かない', mouthFromPcm(make(S(1), tone)).every((v) => v.tag === 'closed'));
  check('口: 無音・とても小さい雑音・空の音では開かない', [flat(1, 0), make(S(1), (i) => tone(i) * 0.002), flat(0, 0), { channels: [], length: 0 }].every((x) => mouthFromPcm(x).every((v) => v.tag === 'closed')));
  const small = mouthFromPcm(make(S(2.6), (i) => (on(i / AUDIO_RATE) ? tone(i) * 0.1 : 0)));
  check('口: 声の大きさが違っても、同じ動き', JSON.stringify(small) === JSON.stringify(k));
}
{
  // 作った声（tests/voice-synth.ts）。答えの時刻が分かっているので、口との差を測れる
  const list = (s: string): [string, number][] => s.split(' ').map((x) => { const [p, d] = x.split(':'); return [p, Number(d)]; });
  const LINES = [
    'k:.05 o:.09 N:.08 n:.04 i:.1 ch:.07 i:.09 w:.05 a:.16 pau:.35 g:.05 e:.09 N:.09 k:.05 i:.09 d:.04 a:.1 y:.05 o:.2',
    'a:.9 pau:.4 i:.6 pau:.3 o:.7',
    's:.09 u:.07 g:.05 o:.1 i:.18 pau:.45 m:.06 o:.16 u:.12 g:.05 o:.1 i:.09 t:.06 e:.09 r:.03 u:.08 n:.05 e:.2',
  ];
  const start: number[] = []; const end: number[] = []; let shut = 0; let shapes = Infinity; let missed = 0;
  for (const who of SPEAKERS) LINES.forEach((text, i) => {
    const s = say(list(text), who, { rate: AUDIO_RATE, seed: 7 + i, lead: 0.3 }); const k = mouthFromPcm({ channels: [s.pcm], length: s.pcm.length });
    const runs: { from: number; to: number }[] = [];
    for (const x of s.phones) { const last = runs.at(-1); if (x.p === 'pau') continue; if (last && x.t - last.to < 0.01) last.to = x.t + x.d; else runs.push({ from: x.t, to: x.t + x.d }); }
    runs.forEach((r, j) => {
      const lo = j ? (runs[j - 1].to + r.from) / 2 : 0; const hi = runs[j + 1] ? (r.to + runs[j + 1].from) / 2 : Infinity;
      const a = k.find((x) => x.tag === 'open' && x.t >= lo && x.t < hi); const b = k.filter((x) => x.tag === 'closed' && x.t > lo && x.t < hi).at(-1);
      if (a && b && b.t > a.t) { start.push(a.t - r.from); end.push(b.t - r.to); } else missed++;
    });
    for (const x of s.phones) if (x.d >= 0.5) shut += k.filter((y) => y.tag === 'closed' && y.t > x.t + 0.08 && y.t < x.t + x.d - 0.08).length;
    shapes = Math.min(shapes, new Set(k.map((x) => x.shape)).size);
  });
  const span = (v: readonly number[]): string => `${Math.round(Math.min(...v) * 1000)}〜${Math.round(Math.max(...v) * 1000)} ms`;
  check('口（作った声）: 声の区切りごとに、始まりの 60 ms 前〜40 ms 後に開く', missed === 0 && start.length === 21 && start.every((x) => x > -0.06 && x < 0.04), span(start));
  check('口（作った声）: 終わりの 45 ms 前〜終わりまでに閉じる', end.every((x) => x > -0.045 && x <= 0), span(end));
  check('口（作った声）: 伸ばした母音の途中で閉じない・閉じを入れて 3 種類以上の形が出る', shut === 0 && shapes >= 3, `途中の閉じ ${shut} 回・形 ${shapes} 種類から`);
}

// ---- job ----
const P = sampleProject();
const job = (o: Partial<SceneExportJob> = {}): SceneExportJob => ({ ...EXPORT_DEFAULT, ...o });
{
  const l = layoutOf(P);
  check('範囲: 全部・1 カットだけ・無いカットは全部', JSON.stringify(exportRange(P, job())) === JSON.stringify({ from: 0, to: l.frames }) && exportRange(P, job({ cutId: P.cuts[1].id })).from === l.spans[1].start
    && exportRange(P, job({ cutId: P.cuts[1].id })).to === l.spans[2].start && exportRange(P, job({ cutId: 'zz' })).to === l.frames);
  let ok = true;
  for (const [w, h] of [[1080, 1920], [130, 254], [1082, 610], [128, 128]]) for (const s of [1, 0.5, 0.25, 0.001]) { const e = exportSize({ ...P, width: w, height: h }, s); if (e.w % 2 || e.h % 2 || e.w < 2 || e.h < 2 || Math.abs(e.w - w * s) > 2) ok = false; }
  check('大きさ: いつも偶数・頼んだ大きさとの差は 2 画素まで', ok && exportSize(P, 1).w === P.width);
  const b = (['light', 'standard', 'high'] as const).map((q) => videoBits(1080, 1920, 30, q));
  check('ビット数: きれいなほど多い・60 万〜6000 万の間', b[0] < b[1] && b[1] < b[2] && videoBits(16, 16, 12, 'light') === 600_000 && videoBits(3840, 3840, 60, 'high') === 60_000_000);
  const sec = l.seconds;
  check('大きさの目安: 動画は絵と音の合計・WAV はぴったり・ほかは分からない', near(guessBytes(P, job())!, ((videoBits(1080, 1920, 30, 'high') + AUDIO_BITS) * sec) / 8, 1) && guessBytes(P, job({ sound: false }))! < guessBytes(P, job())!
    && guessBytes(P, job({ kind: 'wav' })) === 44 + Math.round(sec * 48000) * 4 && guessBytes(P, job({ kind: 'srt' })) === null);
  const cut = P.cuts[1].id; const odd = { ...P, name: 'a/b:c*?' };
  check('名前: 種類ごとの拡張子・カットの名前・静止画のコマ番号', exportName(P, job()) === 'サンプル.mp4' && exportName(P, job({ kind: 'webm', cutId: cut })) === 'サンプル_出会い.webm' && exportName(P, job({ kind: 'still', frame: 41 })) === 'サンプル_0042.png' && exportName(P, job({ kind: 'frames' })) === 'サンプル_連番.zip');
  check('名前: ファイル名に使えない字を残さない', !/[\\/:*?"<>|]/.test(exportName(odd, job())) && exportName({ ...P, name: 'con' }, job({ kind: 'srt' })) !== 'con.srt');
}
{
  /** SRT を読み戻す。形が違えば例外。 */
  const read = (s: string): { n: number; a: number; b: number; text: string }[] => s.trimEnd().split('\n\n').filter(Boolean).map((x) => {
    const [n, t, ...text] = x.split('\n'); const m = /^(\d\d):(\d\d):(\d\d),(\d\d\d) --> (\d\d):(\d\d):(\d\d),(\d\d\d)$/.exec(t);
    if (!m) throw new Error(`時刻の形が変です: ${t}`);
    const g = m.slice(1).map(Number); const at = (k: number): number => g[k] * 3600 + g[k + 1] * 60 + g[k + 2] + g[k + 3] / 1000;
    return { n: Number(n), a: at(0), b: at(4), text: text.join('\n') };
  });
  const l = layoutOf(P); const rows = read(buildSrt(P, { from: 0, to: l.frames }));
  const lines = P.cuts.flatMap((c, i) => c.lines.map((x) => ({ a: l.spans[i].start / 30 + x.start, b: l.spans[i].start / 30 + Math.min(c.duration, x.start + x.duration), text: x.text })));
  check('字幕: 1 から順の番号・全体の時刻・文', rows.length === lines.length && rows.every((r, i) => r.n === i + 1 && near(r.a, lines[i].a, 1e-3) && near(r.b, lines[i].b, 1e-3) && r.text === lines[i].text));
  const s1 = l.spans[1]; const one = read(buildSrt(P, { from: s1.start, to: s1.start + s1.frames }));
  check('字幕: 1 カットだけなら、そのカットの頭が 0 秒', one.length === 2 && near(one[0].a, P.cuts[1].lines[0].start, 1e-3));
  check('字幕: 名前を出す設定なら、話し手の名前が付く', read(buildSrt(E.setProject(P, { subtitle: { ...P.subtitle, showSpeaker: true } }), { from: 0, to: l.frames }))[1].text.startsWith('アキ\n'));
  let q = E.setLine(P, P.cuts[0].id, P.cuts[0].lines[0].id, { subtitle: false }); q = E.setLine(q, P.cuts[1].id, P.cuts[1].lines[0].id, { text: ' \n ' }); q = E.setLine(q, P.cuts[1].id, P.cuts[1].lines[1].id, { text: 'あ\n\n い ' });
  const few = read(buildSrt(q, { from: 0, to: l.frames }));
  check('字幕: 出さないセリフ・空の文は抜く・文の中の空の行で切れない', few.length === 2 && few[0].n === 1 && few[0].text === 'あ\nい');
  const long = stage([120, 120, 120, 120, 120], []).p; const id = long.cuts[4].id; const x = must(E.addLine(long, id, 119, { text: '終わり' })).p;
  const last = read(buildSrt(x, { from: 0, to: layoutOf(x).frames }))[0];
  check('字幕: カットの終わりで切れる・分の繰り上がり', near(last.a, 599, 1e-3) && near(last.b, 600, 1e-3));
}

// ---- run ----
interface Log { frames: number[]; opts: { subtitles?: boolean; transparent?: boolean }[]; sizes: string[]; canvas: string[]; order: string[]; samples: number; audio: Float32Array[]; open: AvOptions[]; closed: number; finished: number; pngs: number }
interface Bend { onFrame?: (n: number) => void; onAudio?: () => void; onFinish?: () => void; openFails?: unknown; frameFails?: Error }
function fakes(bank: PcmBank, o: Bend = {}): { deps: SceneExportDeps; log: Log } {
  const log: Log = { frames: [], opts: [], sizes: [], canvas: [], order: [], samples: 0, audio: [], open: [], closed: 0, finished: 0, pngs: 0 };
  // canvas は「最後に描いたコマの番号」だけを持つ
  const state = { shown: -1 };
  const painter = { paintFrame: (_c: unknown, w: number, h: number, _p: unknown, frame: number, opt: { subtitles?: boolean; transparent?: boolean }) => { state.shown = frame; log.frames.push(frame); log.opts.push(opt); log.sizes.push(`${w}x${h}`); } } as unknown as ScenePainter;
  const av: AvFactory = async (a) => {
    if (o.openFails) throw o.openFails;
    log.open.push(a);
    let n = 0;
    return {
      async endAudio() { log.order.push('e'); },
      async addFrame() { if (o.frameFails && n === 3) throw o.frameFails; log.order.push(`v${state.shown}`); o.onFrame?.(n); n++; },
      async addAudio(l, r) { if (l.length !== r.length) throw new Error('左右の長さが違います'); log.samples += l.length; log.audio.push(l); log.order.push('a'); o.onAudio?.(); },
      async finish() { log.finished++; o.onFinish?.(); return { data: Uint8Array.from([1, 2, 3]), notes: ['しらせ'] }; },
      close() { log.closed++; },
    };
  };
  const createCanvas = (w: number, h: number, alpha: boolean): ExportCanvas => { log.canvas.push(`${w}x${h}${alpha ? 'a' : ''}`); return { canvas: {} as OffscreenCanvas, ctx: {} as ExportCanvas['ctx'] }; };
  return { deps: { painter, pcm: bank, createCanvas, av, png: async () => { log.pngs++; return Uint8Array.from([state.shown & 255, state.shown >> 8]); } }, log };
}
const codeOf = async (f: Promise<SceneExportResult>): Promise<string> => f.then(() => 'できた', (e: unknown) => (e instanceof SceneError ? e.code : `SceneError ではない: ${String(e)}`));
const range = (a: number, b: number): string => Array.from({ length: b - a }, (_, i) => a + i).join();
for (const fps of [24, 30]) {
  const { p, bank, cuts } = busy(fps); const l = layoutOf(p); const { deps, log } = fakes(bank); const seen: number[] = [];
  const r = await runSceneExport(p, job({ scale: 0.5 }), deps, { onProgress: (d, t) => { if (t !== l.frames) throw new Error('全体の数が違います'); seen.push(d); } });
  check(`${fps} コマ MP4: 全部のコマを 1 回ずつ順に・渡した絵はその時のコマ`, log.frames.join() === range(0, l.frames) && log.order.filter((x) => x !== 'a' && x !== 'e').join() === log.frames.map((f) => `v${f}`).join());
  check(`${fps} コマ MP4: 音の長さ = コマ数 / 速さ × 48000`, log.samples === Math.round((l.frames / fps) * AUDIO_RATE), `${log.samples}`);
  const plan = mixPlan(p); const [all] = mixRange(plan, bank, 0, plan.length); let at = 0;
  check(`${fps} コマ MP4: 渡した音はプレビューと同じ物`, log.audio.every((a) => { const ok = a.every((v, i) => v === all[at + i]); at += a.length; return ok; }));
  check(`${fps} コマ MP4: 設定と結果`, JSON.stringify(log.open[0]) === JSON.stringify({ format: 'mp4', width: 540, height: 960, fps, bits: videoBits(540, 960, fps, 'high'), alpha: false, audio: true }) && r.mime === 'video/mp4' && r.name.endsWith('.mp4') && r.data.length === 3 && r.notes.join() === 'しらせ' && log.sizes.every((s) => s === '540x960'));
  check(`${fps} コマ MP4: 進み具合は減らず、最後は全部`, seen.every((v, i) => i === 0 || v >= seen[i - 1]) && seen.at(-1) === l.frames && log.closed === 0);
  const c = fakes(bank); const s = l.spans[1]; await runSceneExport(p, job({ kind: 'webm', cutId: cuts[1], transparent: true, subtitles: false }), c.deps);
  const a0 = Math.round((s.start * AUDIO_RATE) / fps); const a1 = Math.round(((s.start + s.frames) * AUDIO_RATE) / fps); const got = Float32Array.from(c.log.audio.flatMap((x) => [...x]));
  check(`${fps} コマ WebM 1 カット: そのカットのコマだけ・音も同じ範囲・透明`, c.log.frames.join() === range(s.start, s.start + s.frames) && got.length === a1 - a0 && got.every((v, i) => v === all[a0 + i]) && c.log.open[0].alpha && c.log.canvas[0].endsWith('a') && c.log.opts.every((x) => x.transparent && x.subtitles === false));
}
{
  const { p, bank, cuts } = busy(30); const l = layoutOf(p);
  let x = fakes(bank); await runSceneExport(p, job({ transparent: true }), x.deps);
  check('MP4 は透明を頼まれても透明にしない', !x.log.open[0].alpha && x.log.opts.every((o) => !o.transparent));
  x = fakes(bank); await runSceneExport(p, job({ sound: false }), x.deps); const quiet = fakes(() => null); await runSceneExport(p, job(), quiet.deps);
  check('音なし・鳴る音が無いときは、音を渡さない', !x.log.open[0].audio && x.log.samples === 0 && !quiet.log.open[0].audio && quiet.log.samples === 0 && quiet.log.frames.length === l.frames);
  x = fakes(bank); let r = await runSceneExport(p, job({ kind: 'wav' }), x.deps);
  const plan = mixPlan(p); const wav = encodeWav([mixRange(plan, bank, 0, plan.length)]);
  check('WAV: 全体を一度に混ぜた物と同じバイト・絵は描かない', Buffer.compare(r.data, wav) === 0 && r.mime === 'audio/wav' && x.log.frames.length === 0);
  r = await runSceneExport(p, job({ kind: 'wav', cutId: cuts[1] }), x.deps);
  check('WAV: 1 カットだけの長さ', r.data.length === 44 + Math.round((l.spans[1].frames / 30) * AUDIO_RATE) * 4);
  r = await runSceneExport(p, job({ kind: 'srt' }), x.deps); check('字幕ファイル: 中身は buildSrt・BOM なし', new TextDecoder('utf-8', { ignoreBOM: true }).decode(r.data) === buildSrt(p, { from: 0, to: l.frames }) && r.name.endsWith('.srt'));
  x = fakes(bank); r = await runSceneExport(p, job({ kind: 'still', frame: 17, scale: 1, transparent: true }), x.deps);
  check('静止画: 今のコマを 1 枚だけ', x.log.frames.join() === '17' && x.log.pngs === 1 && r.data[0] === 17 && r.mime === 'image/png' && x.log.opts[0].transparent === true);
  x = fakes(bank); r = await runSceneExport(p, job({ kind: 'frames', cutId: cuts[1] }), x.deps); const s = l.spans[1]; const files = await unzip(r.data);
  const pics = files.filter((f) => f.name.startsWith('frames/'));
  check('連番: 1 から始まる名前・順番どおりの絵・音の WAV', pics.length === s.frames && pics.every((f, i) => f.name === `frames/${String(i + 1).padStart(5, '0')}.png` && f.data[0] + f.data[1] * 256 === s.start + i) && files.at(-1)!.name === 'sound.wav' && files.at(-1)!.data.length === 44 + Math.round((s.frames / 30) * AUDIO_RATE) * 4);
  r = await runSceneExport(p, job({ kind: 'frames', cutId: cuts[1], sound: false }), x.deps); check('連番: 音なしなら WAV を入れない', !(await unzip(r.data)).some((f) => f.name === 'sound.wav'));
  const big = stage([120, 120], []).p; x = fakes(bank);
  check(`連番: ${MAX_FRAMES_ZIP} コマより多ければ、描く前に断る`, await codeOf(runSceneExport(big, job({ kind: 'frames' }), x.deps)) === 'too_large' && x.log.frames.length === 0);
  const none = E.newProject();
  check('中身が無い WAV・字幕は「empty」', await codeOf(runSceneExport(none, job({ kind: 'wav' }), fakes(bank).deps)) === 'empty' && await codeOf(runSceneExport(none, job({ kind: 'srt' }), fakes(bank).deps)) === 'empty');
}
{
  const { p, bank } = busy(30); const l = layoutOf(p);
  let ctl = new AbortController(); let x = fakes(bank, { onFrame: (n) => { if (n === 20) ctl.abort(); } });
  let code = await codeOf(runSceneExport(p, job(), x.deps, { signal: ctl.signal }));
  check('中止（絵の途中）: cancelled・すぐ止まる・符号化器を閉じる', code === 'cancelled' && x.log.frames.length < 30 && x.log.closed === 1 && x.log.finished === 0, code);
  ctl = new AbortController(); x = fakes(bank, { onAudio: () => ctl.abort() });
  code = await codeOf(runSceneExport(p, job(), x.deps, { signal: ctl.signal }));
  check('中止（音の途中）: cancelled・絵は描かない・閉じる', code === 'cancelled' && x.log.frames.length === 0 && x.log.closed === 1, code);
  ctl = new AbortController(); ctl.abort(); x = fakes(bank);
  check('始める前の中止: 何も作らない', await codeOf(runSceneExport(p, job(), x.deps, { signal: ctl.signal })) === 'cancelled' && x.log.open.length === 0);
  ctl = new AbortController(); x = fakes(bank); const later = new AbortController(); setTimeout(() => later.abort(), 5);
  check('中止（後から来た合図）でも止まる', await codeOf(runSceneExport(p, job(), { ...x.deps, av: async (o) => { const s = await x.deps.av(o); return { ...s, addFrame: async (c) => { await s.addFrame(c); await new Promise((r) => setTimeout(r, 1)); } }; } }, { signal: later.signal })) === 'cancelled' && x.log.frames.length < l.frames);
  for (const kind of ['frames', 'wav'] as const) { const c = new AbortController(); let n = 0; const y = fakes(bank); check(`中止（${kind}）: cancelled`, await codeOf(runSceneExport(p, job({ kind }), y.deps, { signal: c.signal, onProgress: () => { if (++n === 2) c.abort(); } })) === 'cancelled'); }
  ctl = new AbortController(); x = fakes(bank, { onFinish: () => ctl.abort() });
  code = await codeOf(runSceneExport(p, job(), x.deps, { signal: ctl.signal }));
  check('中止（仕上げの途中）でも、ファイルを渡さない', code === 'cancelled', code);
  x = fakes(bank, { frameFails: new Error('こわれた') });
  check('途中で壊れたら internal・符号化器を閉じる', await codeOf(runSceneExport(p, job(), x.deps)) === 'internal' && x.log.closed === 1);
  check('動画を作れない環境は unsupported', await codeOf(runSceneExport(p, job(), fakes(bank, { openFails: new Error('x') }).deps)) === 'unsupported' && await codeOf(runSceneExport(p, job(), fakes(bank, { openFails: new SceneError('unsupported', 'x') }).deps)) === 'unsupported');
}

// ---- encode ----
{
  const c = colorOf({ primaries: 'bt709', transfer: 'iec61966-2-1', matrix: 'rgb', fullRange: true });
  check('色の決まり: 名前を番号にする（行列 0 も書ける）', JSON.stringify(c) === JSON.stringify({ primaries: 1, transfer: 13, matrix: 0, fullRange: true }) && colorOf({ primaries: 'bt709', transfer: 'bt709', matrix: 'bt709', fullRange: null })?.fullRange === false);
  check('色の決まり: 足りない・知らない物は書かない', [null, undefined, {}, { primaries: 'bt709', transfer: 'bt709', matrix: null }, { primaries: 'zzz', transfer: 'bt709', matrix: 'bt709' }].every((x) => colorOf(x as VideoColorSpaceInit | null) === null));
  const h = defaultOpusHead(); const v = new DataView(h.buffer);
  check('OpusHead: 19 バイト・2 本・48 kHz・頭の余り', h.length === 19 && String.fromCharCode(...h.subarray(0, 8)) === 'OpusHead' && h[8] === 1 && h[9] === 2 && v.getUint16(10, true) === 312 && v.getUint32(12, true) === 48000 && v.getUint16(16, true) === 0 && h[18] === 0 && new DataView(defaultOpusHead(1000).buffer).getUint16(10, true) === 1000);
  // AudioSpecificConfig: 5 bit = 種類（2 = LC）・4 bit = 速さの番号（3 = 48000）・4 bit = 本数
  const bits = (AAC_CONFIG[0] << 8) | AAC_CONFIG[1];
  check('AAC の設定: LC・48 kHz・2 本', bits >> 11 === 2 && ((bits >> 7) & 15) === 3 && ((bits >> 3) & 15) === 2);
  // 頭の余りを測る: 元の音が何サンプル遅れて出てくるか
  const r = rng(5); const x = new Float32Array(16000); for (let i = 0; i < 960; i++) x[8000 + i] = 0.5 * Math.sin((Math.PI * i) / 960) ** 2 * Math.sin(2 * Math.PI * ((400 * i) / 48000 + 90000 * (i / 48000) ** 2));
  const late = (d: number): Float32Array => { const y = new Float32Array(16000 + 4700); for (let i = 0; i < 16000; i++) y[i + d] = x[i] * 0.7 + (r() - 0.5) * 0.03; return y; };
  check('頭の余り: 0・1024・2112 サンプルのずれを当てる', [0, 1024, 2112].every((d) => lagOf(x, late(d), 8000, 960, 4608) === d));
  check('頭の余り: 音が違えば分からない（null）', lagOf(x, new Float32Array(20000).map(() => r() - 0.5), 8000, 960, 4608) === null && lagOf(x, new Float32Array(20000), 8000, 960, 4608) === null);
}

console.log(`\n${passes} passed, ${failures} failed`);
if (failures) process.exit(1);
