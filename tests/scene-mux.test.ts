// Run with: node --experimental-strip-types --no-warnings tests/scene-mux.test.ts
// 音つきの MP4 / WebM の入れ物の試験。前半は外の道具なし（箱を読み戻す）。
// 後半は ffmpeg・ffprobe が PATH にあるときだけ: 本物の H.264 / VP9 / AAC / Opus を入れて、読めること・音と絵の時刻が合うことを見る。
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { muxMp4, type Mp4Audio, type Mp4Input, type VideoColor } from '../src/rig/export/mp4.ts';
import { muxWebm, type WebmChunk, type WebmInput } from '../src/rig/export/webm.ts';

let passes = 0;
let failures = 0;
function check(name: string, ok: boolean, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
  if (ok) passes++; else failures++;
}
function throws(f: () => unknown): boolean {
  try { f(); return false; } catch (e) { return e instanceof RangeError; }
}
const same = (a: Uint8Array, b: Uint8Array) => Buffer.compare(a, b) === 0;
const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');
const view = (b: Uint8Array) => new DataView(b.buffer, b.byteOffset, b.byteLength);

// ---- 読み戻す道具（MP4） ----
interface Box { type: string; at: number; size: number; body: Uint8Array }
function boxes(b: Uint8Array, from = 0): Box[] {
  const out: Box[] = [];
  for (let at = from; at + 8 <= b.length;) {
    const size = view(b).getUint32(at);
    if (size < 8 || at + size > b.length) throw new Error(`箱の大きさが変です: ${at}`);
    out.push({ type: String.fromCharCode(...b.subarray(at + 4, at + 8)), at, size, body: b.subarray(at + 8, at + size) });
    at += size;
  }
  return out;
}
function find(b: Uint8Array, path: string): Uint8Array {
  let cur = b;
  for (const name of path.split('/')) {
    const m = /^(.+?)(?:\[(\d+)\])?$/.exec(name)!;
    const hit = boxes(cur).filter((x) => x.type === m[1])[Number(m[2] ?? 0)];
    if (!hit) throw new Error(`${path} の ${name} がありません`);
    cur = hit.body;
  }
  return cur;
}
/** full box の版と印の後ろを u32 の並びで読む。 */
const u32s = (b: Uint8Array) => Array.from({ length: Math.floor((b.length - 4) / 4) }, (_, k) => view(b).getUint32(4 + k * 4));
/** stsc・stco・stsz から、1 つずつの中身を取り出す。 */
function samplesOf(file: Uint8Array, trak: number): { data: Uint8Array[]; offsets: number[]; perChunk: number[] } {
  const stbl = find(file, `moov/trak[${trak}]/mdia/minf/stbl`);
  const stsc = u32s(find(stbl, 'stsc'));
  const stco = u32s(find(stbl, 'stco')).slice(1);
  const sizes = u32s(find(stbl, 'stsz')).slice(2);
  const data: Uint8Array[] = [];
  const perChunk: number[] = [];
  let entry = 0;
  let k = 0;
  stco.forEach((off, c) => {
    while (entry + 1 < stsc[0] && stsc[1 + (entry + 1) * 3] <= c + 1) entry++;
    const n = stsc[2 + entry * 3];
    perChunk.push(n);
    let at = off;
    for (let j = 0; j < n; j++, k++) { data.push(file.subarray(at, at + sizes[k])); at += sizes[k]; }
  });
  return { data, offsets: stco, perChunk };
}

// ---- 読み戻す道具（EBML） ----
interface El { id: number; at: number; body: Uint8Array }
function els(b: Uint8Array): El[] {
  const out: El[] = [];
  for (let at = 0; at < b.length;) {
    const start = at;
    const idLen = Math.clz32(b[at]) - 23;
    let id = 0;
    for (let k = 0; k < idLen; k++) id = id * 256 + b[at++];
    const len = Math.clz32(b[at]) - 23;
    let size = b[at++] & (0xff >> len);
    for (let k = 1; k < len; k++) size = size * 256 + b[at++];
    if (at + size > b.length) throw new Error(`要素の大きさが変です: ${start}`);
    out.push({ id, at: start, body: b.subarray(at, at + size) });
    at += size;
  }
  return out;
}
const kid = (b: Uint8Array, ...ids: number[]) => ids.reduce((cur, id) => {
  const hit = els(cur).find((x) => x.id === id);
  if (!hit) throw new Error(`要素 ${id.toString(16)} がありません`);
  return hit.body;
}, b);
const num = (b: Uint8Array) => b.reduce((n, v) => n * 256 + v, 0);
interface Blk { track: number; t: number; data: Uint8Array; cluster: number; key: boolean; discard: number; simple: boolean }
function blocksOf(segment: Uint8Array): Blk[] {
  const out: Blk[] = [];
  els(segment).filter((x) => x.id === 0x1f43b675).forEach((c, cluster) => {
    const base = num(kid(c.body, 0xe7));
    for (const e of els(c.body)) {
      if (e.id !== 0xa3 && e.id !== 0xa0) continue;
      const b = e.id === 0xa3 ? e.body : kid(e.body, 0xa1);
      const pad = e.id === 0xa0 ? els(e.body).find((x) => x.id === 0x75a2) : undefined;
      out.push({ track: b[0] & 0x7f, t: base + view(b).getInt16(1), data: b.subarray(4), cluster, simple: e.id === 0xa3,
        key: e.id === 0xa3 && (b[3] & 0x80) !== 0, discard: pad ? num(pad.body) : 0 });
    }
  });
  return out;
}

// ---- 1. 外の道具なし ----
const fake = (n: number, seed: number, every = 30) => Array.from({ length: n }, (_, k) => ({
  data: Uint8Array.from({ length: 5 + ((k * 7 + seed) % 23) }, (_x, j) => (k * 31 + j * 17 + seed) & 255), key: k % every === 0,
}));
const fakeSound = (n: number, samples: number) => Array.from({ length: n }, (_, k) => ({
  data: Uint8Array.from({ length: 3 + (k % 11) }, (_x, j) => (k * 13 + j * 5 + 99) & 255), samples,
}));
const OPUS_HEAD = Uint8Array.from([...Buffer.from('OpusHead'), 1, 2, 0x38, 0x01, 0x80, 0xbb, 0, 0, 0x02, 0x01, 0]);   // pre-skip 312・48000・gain 0x0102
const SRGB: VideoColor = { primaries: 1, transfer: 13, matrix: 1, fullRange: false };
const avcC = Uint8Array.from([1, 0x64, 0, 0x1f, 0xff]);
const base: Mp4Input = { width: 64, height: 48, fps: 30, avcC, chunks: fake(90, 1) };
const aac: Mp4Audio = { codec: 'aac', sampleRate: 44100, channels: 2, config: Uint8Array.from([0x12, 0x10]), chunks: fakeSound(135, 1024), delay: 1024 };
const opus: Mp4Audio & { codec: 'opus' } = { codec: 'opus', sampleRate: 48000, channels: 2, config: OPUS_HEAD, chunks: fakeSound(160, 960), delay: 312 };

{
  // 音を足す前の版で作った物の sha256
  check('MP4: 音も色も無ければ前と 1 バイトも違わない', sha(muxMp4(base)) === '6627adbb1d9b5dc59244e6866d5bcb5379d9b317bc9846fff5b5bfa7dbbaa58d' && sha(muxMp4({ ...base, audio: null, color: null })) === '6627adbb1d9b5dc59244e6866d5bcb5379d9b317bc9846fff5b5bfa7dbbaa58d');
  const w: WebmInput = { width: 64, height: 48, fps: 30, codec: 'V_VP9', alpha: false, chunks: base.chunks };
  const wa: WebmInput = { ...w, alpha: true, chunks: base.chunks.map((c, k) => ({ ...c, ...(k % 2 ? { alpha: c.data.subarray(1) } : {}) })) };
  check('WebM: 音も色も無ければ前と 1 バイトも違わない（不透明・透明）', sha(muxWebm(w)) === 'ced4034ea5e375199fbb6ece77fc75704375479c442cb21935668deaced436c6' && sha(muxWebm({ ...wa, audio: null, color: null })) === '7466195182d09b596a35a29da082d4dd7b4f40ed2d7c9454ea130ad25277a162');
  check('音の塊が無い・遅れの分しか無いときは音なしと同じ', same(muxMp4({ ...base, audio: { ...aac, chunks: [] } }), muxMp4(base))
    && same(muxMp4({ ...base, audio: { ...aac, chunks: fakeSound(1, 1024) } }), muxMp4(base)) && same(muxWebm({ ...w, audio: { ...opus, chunks: [] } }), muxWebm(w)));
}
{
  const f = muxMp4({ ...base, audio: aac, color: SRGB });
  check('MP4+AAC: ftyp・moov・mdat の順', boxes(f).map((x) => x.type).join() === 'ftyp,moov,mdat');
  const v = samplesOf(f, 0);
  const a = samplesOf(f, 1);
  check('MP4+AAC: 位置の表が映像 90 個・音 135 個の中身をぴたり指す', v.data.length === 90 && v.data.every((d, k) => same(d, base.chunks[k].data))
    && a.data.length === 135 && a.data.every((d, k) => same(d, aac.chunks[k].data)));
  const order = [...v.offsets.map((o) => [o, 'v'] as const), ...a.offsets.map((o) => [o, 'a'] as const)].sort((x, y) => x[0] - y[0]).map((x) => x[1]).join('');
  check('MP4+AAC: 映像と音を約 0.5 秒ずつ交互（余った音は最後）', order === 'va'.repeat(6) + 'a' && v.perChunk.join() === '15,15,15,15,15,15', `${order} 音 ${a.perChunk.join()}`);
  const total = [...v.data, ...a.data].reduce((n, d) => n + d.length, 0);
  check('MP4+AAC: mdat の大きさ = 中身の合計', boxes(f)[2].body.length === total);
  const mvhd = u32s(find(f, 'moov/mvhd'));
  check('MP4+AAC: 全体の長さ 3 秒・次のトラック番号 3', mvhd[2] === 30000 && mvhd[3] === 90000 && mvhd.at(-1) === 3);
  // 音 135×1024 − 1024 = 137216 サンプル = 3.11 秒 → 映像の 3 秒で止める
  check('MP4+AAC: elst = 遅れ 1024 から 3 秒', u32s(find(f, 'moov/trak[1]/edts/elst')).join() === `1,90000,1024,${0x10000}`);
  const tkhd = u32s(find(f, 'moov/trak[1]/tkhd'));
  check('MP4+AAC: 音の tkhd（番号 2・3 秒・音量 1）', tkhd[2] === 2 && tkhd[4] === 90000 && tkhd[8] === 0x01000000);
  const mdhd = u32s(find(f, 'moov/trak[1]/mdia/mdhd'));
  check('MP4+AAC: 音の目盛り = 44100・長さ = 全サンプル', mdhd[2] === 44100 && mdhd[3] === 135 * 1024);
  check('MP4+AAC: stts は同じ長さをまとめる', u32s(find(f, 'moov/trak[1]/mdia/minf/stbl/stts')).join() === '1,135,1024');
  const mp4a = boxes(find(f, 'moov/trak[1]/mdia/minf/stbl/stsd').subarray(8))[0];
  const esds = boxes(mp4a.body, 28)[0];
  const e = esds.body;
  const bits = view(e).getUint32(4 + 2 + 3 + 2 + 9);
  const bytes = aac.chunks.reduce((n, c) => n + c.data.length, 0);
  check('MP4+AAC: esds（0x40・ASC・長さの入れ子・平均のビットレート）', mp4a.type === 'mp4a' && esds.type === 'esds'
    && e[4] === 3 && e[5] === e.length - 6 && e[9] === 4 && e[10] === 17 && e[11] === 0x40 && e[12] === 0x15
    && e[24] === 5 && e[25] === 2 && e[26] === 0x12 && e[27] === 0x10 && e[28] === 6 && e[29] === 1 && e[30] === 2
    && bits === Math.round((bytes * 8 * 44100) / (135 * 1024)) && view(e).getUint32(16) >= bits, `平均 ${bits}・最大 ${view(e).getUint32(16)}`);
  const avc1 = boxes(find(f, 'moov/trak[0]/mdia/minf/stbl/stsd').subarray(8))[0];
  const ext = boxes(avc1.body, 78);
  check('MP4: colr（nclx 1/13/1）は avcC の後ろ', ext.map((x) => x.type).join() === 'avcC,colr' && Buffer.from(ext[1].body).toString('latin1') === 'nclx\0\x01\0\x0d\0\x01\0');
  const onlyColor = muxMp4({ ...base, color: { ...SRGB, fullRange: true } });
  check('MP4: 色だけ（音なし）は 11+8 バイト増えるだけ・トラック 1 本', onlyColor.length === muxMp4(base).length + 19
    && boxes(find(onlyColor, 'moov')).map((x) => x.type).join() === 'mvhd,trak' && samplesOf(onlyColor, 0).data.every((d, k) => same(d, base.chunks[k].data)));
  const big = descriptorLength(muxMp4({ ...base, audio: { ...aac, config: new Uint8Array(200).fill(7) } }));
  check('MP4+AAC: 128 バイト以上の記述子は長さを 2 バイトで書く', big);
}
function descriptorLength(f: Uint8Array): boolean {
  const e = boxes(boxes(find(f, 'moov/trak[1]/mdia/minf/stbl/stsd').subarray(8))[0].body, 28)[0].body;
  const read = (at: number): [number, number] => { let n = 0; let b; do { b = e[at++]; n = n * 128 + (b & 127); } while (b & 128); return [n, at]; };
  const [n3, p3] = read(5);
  const [n4, p4] = read(p3 + 4);
  const [n5, p5] = read(p4 + 14);
  return p3 + n3 === e.length && e[p3 + 3] === 4 && e[p4 + 13] === 5 && n5 === 200 && p4 + n4 === p5 + n5 && e[p5 + n5] === 6;
}
{
  // 映像より短い音・長さの違う塊
  const chunks = [...fakeSound(20, 960), ...fakeSound(5, 480), { data: Uint8Array.of(1), samples: 120 }];
  const f = muxMp4({ ...base, audio: { ...opus, chunks } });
  const total = 20 * 960 + 5 * 480 + 120;
  const stbl = find(f, 'moov/trak[1]/mdia/minf/stbl');
  check('MP4+Opus: stts の並び', u32s(find(stbl, 'stts')).join() === '3,20,960,5,480,1,120');
  check('MP4+Opus: 短い音は音の長さまで・全体は映像の長さ', u32s(find(f, 'moov/trak[1]/edts/elst'))[1] === Math.floor((total - 312) * 30000 / 48000) && u32s(find(f, 'moov/mvhd'))[3] === 90000);
  check('MP4+Opus: 位置の表', samplesOf(f, 0).data.every((d, k) => same(d, base.chunks[k].data)) && samplesOf(f, 1).data.every((d, k) => same(d, chunks[k].data)));
  const o = boxes(find(stbl, 'stsd').subarray(8))[0];
  const d = boxes(o.body, 28)[0];
  check('MP4+Opus: dOps は大きい桁が先・版 0', o.type === 'Opus' && d.type === 'dOps' && Buffer.from(d.body).toString('hex') === '0002' + '0138' + '0000bb80' + '0102' + '00', Buffer.from(d.body).toString('hex'));
  check('MP4+Opus: roll は 80 ms 分（480 サンプルなら −8）', view(find(stbl, 'sgpd')).getInt16(16) === -8 && u32s(find(stbl, 'sbgp')).slice(1).join() === '1,26,1');
  const pooled = Buffer.from(OPUS_HEAD);   // 大きい置き場の途中を指す Buffer でも同じ・元は書き換えない
  check('Opus: config が Buffer でも同じ・元の config は変えない', same(muxMp4({ ...base, audio: { ...opus, config: pooled, delay: 400 } }), muxMp4({ ...base, audio: { ...opus, delay: 400 } }))
    && same(pooled, OPUS_HEAD) && opus.config[10] === 0x38);
  const surround = Uint8Array.from([...OPUS_HEAD.subarray(0, 9), 6, ...OPUS_HEAD.subarray(10, 18), 1, 4, 2, 0, 4, 1, 2, 3, 5]);
  const s = boxes(boxes(find(muxMp4({ ...base, audio: { ...opus, channels: 6, config: surround } }), 'moov/trak[1]/mdia/minf/stbl/stsd').subarray(8))[0].body, 28)[0];
  check('MP4+Opus: 6 チャンネルは並びの表も写す', s.body.length === 11 + 2 + 6 && s.body.subarray(10).join() === '1,4,2,0,4,1,2,3,5');
}
{
  const bad = (a: Partial<Mp4Audio>, from: Mp4Audio = aac) => throws(() => muxMp4({ ...base, audio: { ...from, ...a } }));
  check('断る: Opus で 48000 以外・壊れた OpusHead・長すぎる遅れ', bad({ sampleRate: 44100 }, opus) && bad({ config: new Uint8Array(19) }, opus)
    && bad({ config: OPUS_HEAD.subarray(0, 12) }, opus) && bad({ delay: 70000 }, opus));
  check('断る: 負の遅れ・0 サンプルの塊・空の config・0 チャンネル', bad({ delay: -1 }) && bad({ chunks: [{ data: Uint8Array.of(1), samples: 0 }] }) && bad({ config: new Uint8Array(0) }) && bad({ channels: 0 }));
  const w: WebmInput = { width: 64, height: 48, fps: 30, codec: 'V_VP9', alpha: false, chunks: base.chunks };
  check('断る: WebM に AAC・48000 以外の Opus', throws(() => muxWebm({ ...w, audio: aac as unknown as WebmInput['audio'] })) && throws(() => muxWebm({ ...w, audio: { ...opus, sampleRate: 24000 } })));
}
{
  const w: WebmInput = { width: 64, height: 48, fps: 30, codec: 'V_VP9', alpha: false, chunks: base.chunks, audio: opus, color: SRGB };
  const f = muxWebm(w);
  const seg = kid(f, 0x18538067);
  const top = els(seg);
  check('WebM+Opus: SeekHead・Info・Tracks・Cues・Cluster×3', top.map((x) => x.id.toString(16)).join() === '114d9b74,1549a966,1654ae6b,1c53bb6b,1f43b675,1f43b675,1f43b675');
  const seeks = els(top[0].body).map((s) => [num(kid(s.body, 0x53ab)), num(kid(s.body, 0x53ac))]);
  check('WebM+Opus: SeekHead の位置', seeks.length === 3 && seeks.every(([id, at]) => top.some((x) => x.id === id && x.at === at)));
  const cues = els(top[3].body).map((c) => [num(kid(c.body, 0xb3)), num(kid(c.body, 0xb7, 0xf1))]);
  check('WebM+Opus: Cues は 0・1・2 秒のクラスタを指す', cues.map((c) => c[0]).join() === '0,1000,2000'
    && cues.every(([t, at]) => top.some((x) => x.id === 0x1f43b675 && x.at === at && num(kid(x.body, 0xe7)) === t)));
  const tr = els(top[2].body)[1].body;
  check('WebM+Opus: トラック 2（音・A_OPUS・CodecDelay 6.5 ms・SeekPreRoll 80 ms・OpusHead）', num(kid(tr, 0xd7)) === 2 && num(kid(tr, 0x83)) === 2
    && Buffer.from(kid(tr, 0x86)).toString() === 'A_OPUS' && num(kid(tr, 0x56aa)) === 6_500_000 && num(kid(tr, 0x56bb)) === 80_000_000
    && same(kid(tr, 0x63a2), OPUS_HEAD) && view(kid(tr, 0xe1, 0xb5)).getFloat64(0) === 48000 && num(kid(tr, 0xe1, 0x9f)) === 2);
  const color = kid(top[2].body, 0xae, 0xe0, 0x55b0);
  check('WebM: Colour（1/13/1・狭い幅）', [0x55bb, 0x55ba, 0x55b1, 0x55b9].map((id) => num(kid(color, id))).join() === '1,13,1,1');
  const bl = blocksOf(seg);
  const vs = bl.filter((b) => b.track === 1);
  const as = bl.filter((b) => b.track === 2);
  check('WebM+Opus: 時刻の順に混ざる・クラスタの頭は映像のキー', bl.every((b, k) => k === 0 || b.t >= bl[k - 1].t)
    && [0, 1, 2].every((c) => { const h = bl.find((b) => b.cluster === c)!; return h.track === 1 && h.key; }));
  // 終わり = 144000 + 312 サンプル → 960 ずつ 151 個目（144000 から）で 648 サンプル余る = 13.5 ms
  check('WebM+Opus: 塊の中身・音は 0, 20, 40… ms・映像より後ろは入れない', vs.length === 90 && vs.every((b, k) => same(b.data, base.chunks[k].data) && b.t === Math.round(k * 1000 / 30))
    && as.length === 151 && as.every((b, k) => same(b.data, opus.chunks[k].data) && b.t === k * 20), `音 ${as.length} 個`);
  check('WebM+Opus: 最後の塊だけ DiscardPadding（13.5 ms）', as.at(-1)!.discard === 13_500_000 && !as.at(-1)!.simple && as.slice(0, -1).every((b) => b.simple && b.key));
  const long = muxWebm({ ...w, fps: 1, chunks: fake(70, 3, 999), audio: { ...opus, chunks: fakeSound(3600, 960) } });
  const lb = blocksOf(kid(long, 0x18538067));
  check('WebM+Opus: キーが 1 つの長い動画でも相対の時刻は 30 秒まで', lb.at(-1)!.cluster === 2 && lb.every((b, k) => k === 0 || b.t >= lb[k - 1].t) && lb.filter((b) => b.track === 2).every((b, k) => b.t === k * 20));
  const al: WebmChunk[] = base.chunks.map((c) => ({ ...c, alpha: Uint8Array.of(9, 9) }));
  const ab = blocksOf(kid(muxWebm({ ...w, alpha: true, chunks: al }), 0x18538067));
  check('WebM+Opus: 透明つきでも音が入る', ab.filter((b) => b.track === 1 && !b.simple).length === 90 && ab.filter((b) => b.track === 2).length === 151);
  const other = muxWebm({ ...w, audio: { ...opus, delay: 400 } });
  check('WebM+Opus: OpusHead の pre-skip は delay にそろえる', view(kid(els(kid(other, 0x18538067, 0x1654ae6b))[1].body, 0x63a2)).getUint16(10, true) === 400);
}
{
  // 量が増えても手間は比例（20,000 個）
  const n = 20_000;
  const chunks = fake(n, 5, 60);
  const sound = { ...opus, chunks: fakeSound(33_400, 960) };
  const t0 = performance.now();
  const m = muxMp4({ ...base, chunks, audio: sound });
  const w = muxWebm({ width: 64, height: 48, fps: 30, codec: 'V_VP9', alpha: false, chunks, audio: sound });
  const ms = performance.now() - t0;
  const s = samplesOf(m, 0);
  check('20,000 コマ: 数秒で組める・中身が合う', ms < 5000 && s.data.every((d, k) => same(d, chunks[k].data)) && samplesOf(m, 1).data.every((d, k) => same(d, sound.chunks[k].data))
    && blocksOf(kid(w, 0x18538067)).filter((b) => b.track === 1).length === n, `${Math.round(ms)} ms`);
}

// ---- 2. 本物のコーデックで（ffmpeg があるときだけ） ----
const has = (cmd: string) => spawnSync(cmd, ['-version'], { stdio: 'ignore' }).status === 0;
if (has('ffmpeg') && has('ffprobe')) {
  const dir = mkdtempSync(join(tmpdir(), 'scene-mux-'));
  try { realCodecs(dir); } finally { rmSync(dir, { recursive: true, force: true }); }
} else console.log('（ffmpeg・ffprobe が無いので、本物のコーデックの試験は飛ばしました）');

function realCodecs(dir: string) {
  const FPS = 30;
  const SECONDS = 3;
  const BEEP = 1;   // 秒。同じ時刻のコマ（30 番）を白くする
  const at = (n: string) => join(dir, n);
  const run = (cmd: string, args: string[]) => {
    const r = spawnSync(cmd, args, { maxBuffer: 1 << 28 });
    return { out: r.stdout as Buffer, err: (r.stderr as Buffer).toString().trim(), code: r.status };
  };
  const ff = (...args: string[]) => {
    const r = run('ffmpeg', ['-v', 'error', '-y', ...args]);
    if (r.code !== 0) throw new Error(r.err);
    return r.out;
  };

  // 素材: 1 秒の所で白く光る絵と、同じ時刻に鳴り始める 1 kHz（0.1 秒）
  const pcm = (rate: number) => {
    const n = rate * SECONDS;
    const b = Buffer.alloc(n * 4);
    for (let k = rate * BEEP; k < rate * (BEEP + 0.1); k++) {
      const v = Math.round(26000 * Math.sin((2 * Math.PI * 1000 * (k - rate * BEEP)) / rate + Math.PI / 2));
      b.writeInt16LE(v, k * 4);
      b.writeInt16LE(v, k * 4 + 2);
    }
    return b;
  };
  const picture = ['-f', 'lavfi', '-i', `testsrc=size=320x180:rate=${FPS}:duration=${SECONDS},drawbox=color=white:t=fill:enable='eq(n,${FPS * BEEP})'`];

  // H.264（Annex B を AUD で切り、長さ付きの NAL に直す）
  ff(...picture, '-c:v', 'libx264', '-profile:v', 'main', '-pix_fmt', 'yuv420p', '-bf', '0', '-g', String(FPS), '-x264-params', 'aud=1', '-f', 'h264', at('v.h264'));
  const raw = readFileSync(at('v.h264'));
  const nals: Uint8Array[] = [];
  for (let p = raw.indexOf('000001', 0, 'hex'); p >= 0;) {
    const next = raw.indexOf('000001', p + 3, 'hex');
    let end = next < 0 ? raw.length : next;
    while (raw[end - 1] === 0) end--;
    nals.push(raw.subarray(p + 3, end));
    p = next;
  }
  const h264: { data: Uint8Array; key: boolean }[] = [];
  let sps = new Uint8Array(0);
  let pps = new Uint8Array(0);
  let unit: Uint8Array[] = [];
  let key = false;
  const push = () => { if (unit.length) h264.push({ data: Buffer.concat(unit), key }); unit = []; key = false; };
  for (const n of nals) {
    const type = n[0] & 31;
    if (type === 9) { push(); continue; }
    if (type === 7) { sps = Uint8Array.from(n); continue; }
    if (type === 8) { pps = Uint8Array.from(n); continue; }
    if (type === 5) key = true;
    const len = Buffer.alloc(4);
    len.writeUInt32BE(n.length);
    unit.push(len, n);
  }
  push();
  const realAvcC = Uint8Array.from([1, sps[1], sps[2], sps[3], 0xff, 0xe1, sps.length >> 8, sps.length & 255, ...sps, 1, pps.length >> 8, pps.length & 255, ...pps]);

  // VP9（ivf）
  ff(...picture, '-c:v', 'libvpx-vp9', '-pix_fmt', 'yuv420p', '-g', String(FPS), '-auto-alt-ref', '0', '-lag-in-frames', '0', '-cpu-used', '8', '-deadline', 'realtime', '-colorspace', 'bt709', '-b:v', '500k', at('v.ivf'));
  const ivf = readFileSync(at('v.ivf'));
  const vp9: WebmChunk[] = [];
  for (let p = ivf.readUInt16LE(6); p < ivf.length;) {
    const n = ivf.readUInt32LE(p);
    const data = ivf.subarray(p + 12, p + 12 + n);
    vp9.push({ data, key: (data[0] & 4) === 0 });
    p += 12 + n;
  }

  // AAC（ADTS の頭を外して AudioSpecificConfig を作る）。ffmpeg の AAC の遅れは 1024
  writeFileSync(at('a44.pcm'), pcm(44100));
  ff('-f', 's16le', '-ar', '44100', '-ac', '2', '-i', at('a44.pcm'), '-c:a', 'aac', '-b:a', '128k', '-f', 'adts', at('a.aac'));
  const adts = readFileSync(at('a.aac'));
  const aacChunks: { data: Uint8Array; samples: number }[] = [];
  let asc = new Uint8Array(0);
  for (let p = 0; p < adts.length;) {
    const profile = adts[p + 2] >> 6;
    const rate = (adts[p + 2] >> 2) & 15;
    const ch = ((adts[p + 2] & 1) << 2) | (adts[p + 3] >> 6);
    const n = ((adts[p + 3] & 3) << 11) | (adts[p + 4] << 3) | (adts[p + 5] >> 5);
    asc = Uint8Array.of(((profile + 1) << 3) | (rate >> 1), ((rate & 1) << 7) | (ch << 3));
    aacChunks.push({ data: adts.subarray(p + (adts[p + 1] & 1 ? 7 : 9), p + n), samples: 1024 });
    p += n;
  }
  const realAac: Mp4Audio = { codec: 'aac', sampleRate: 44100, channels: 2, config: asc, chunks: aacChunks, delay: 1024 };

  // Opus（ogg のページをほどく）
  writeFileSync(at('a48.pcm'), pcm(48000));
  ff('-f', 's16le', '-ar', '48000', '-ac', '2', '-i', at('a48.pcm'), '-c:a', 'libopus', '-b:a', '96k', at('a.opus'));
  const ogg = readFileSync(at('a.opus'));
  const packets: Buffer[] = [];
  let part: Buffer[] = [];
  for (let p = 0; p < ogg.length;) {
    const segs = ogg[p + 26];
    let q = p + 27 + segs;
    for (let k = 0; k < segs; k++) {
      const n = ogg[p + 27 + k];
      part.push(ogg.subarray(q, q + n));
      q += n;
      if (n < 255) { packets.push(Buffer.concat(part)); part = []; }
    }
    p = q;
  }
  const opusSamples = (b: Uint8Array) => {
    const c = b[0] >> 3;
    const one = c < 12 ? [480, 960, 1920, 2880][c & 3] : c < 16 ? [480, 960][c & 1] : [120, 240, 480, 960][c & 3];
    return one * ((b[0] & 3) === 0 ? 1 : (b[0] & 3) < 3 ? 2 : b[1] & 63);
  };
  const realOpus: Mp4Audio & { codec: 'opus' } = { codec: 'opus', sampleRate: 48000, channels: 2, config: packets[0],
    chunks: packets.slice(2).map((data) => ({ data, samples: opusSamples(data) })), delay: packets[0].readUInt16LE(10) };
  check('素材: 90 コマ・キー 3 つ・音の塊', h264.length === 90 && h264.filter((c) => c.key).length === 3 && vp9.length === 90 && vp9.filter((c) => c.key).length === 3
    && realOpus.delay === 312, `AAC ${aacChunks.length}・Opus ${realOpus.chunks.length}・pre-skip ${realOpus.delay}`);

  const probe = (file: string) => JSON.parse(run('ffprobe', ['-v', 'error', '-count_packets', '-show_streams', '-show_format', '-of', 'json', file]).out.toString()) as {
    streams: Record<string, string | number>[]; format: Record<string, string>;
  };
  /** 音の鳴り始め（ファイルの時刻・秒）。抜けは無音で埋め、出力の先頭を時刻 0 にそろえる（copyts = 始まりの負の時刻でずらさない）。 */
  const beepAt = (file: string, seek: string[] = []) => {
    const b = ff('-copyts', ...seek, '-i', file, '-map', '0:a', '-af', 'aresample=48000:async=1:first_pts=0', '-ac', '1', '-f', 'f32le', '-');
    for (let k = 0; k * 4 < b.length; k++) if (Math.abs(b.readFloatLE(k * 4)) > 0.35) return k / 48000;
    return NaN;
  };
  const flashAt = (file: string) => {
    const b = ff('-i', file, '-map', '0:v', '-vf', 'scale=16:16,format=gray', '-f', 'rawvideo', '-');
    for (let k = 0; k * 256 < b.length; k++) if (b.subarray(k * 256, k * 256 + 256).every((v) => v > 220)) return k / FPS;
    return NaN;
  };

  const mp4In: Mp4Input = { width: 320, height: 180, fps: FPS, avcC: realAvcC, chunks: h264, color: SRGB };
  const webmIn: WebmInput = { width: 320, height: 180, fps: FPS, codec: 'V_VP9', alpha: false, chunks: vp9, color: SRGB };
  const half = <T extends Mp4Audio>(a: T): T => ({ ...a, chunks: a.chunks.slice(0, Math.floor(a.chunks.length / 2)) });
  const cases: { name: string; file: string; data: Uint8Array; codec: string; audio: number; seconds: number }[] = [
    { name: 'MP4 H.264+AAC', file: 'aac.mp4', data: muxMp4({ ...mp4In, audio: realAac }), codec: 'h264,aac', audio: aacChunks.length, seconds: 3 },
    { name: 'MP4 H.264+Opus', file: 'opus.mp4', data: muxMp4({ ...mp4In, audio: realOpus }), codec: 'h264,opus', audio: realOpus.chunks.length, seconds: 3 },
    { name: 'WebM VP9+Opus', file: 'opus.webm', data: muxWebm({ ...webmIn, audio: realOpus }), codec: 'vp9,opus', audio: 151, seconds: 3 },
    { name: 'MP4 長い AAC', file: 'long.mp4', data: muxMp4({ ...mp4In, audio: { ...realAac, chunks: [...aacChunks, ...aacChunks.slice(1, 60)] } }), codec: 'h264,aac', audio: 131, seconds: 3 },
    { name: 'WebM 長い Opus', file: 'long.webm', data: muxWebm({ ...webmIn, audio: { ...realOpus, chunks: [...realOpus.chunks, ...realOpus.chunks.slice(1, 60)] } }), codec: 'vp9,opus', audio: 151, seconds: 3 },
    { name: 'MP4 短い AAC', file: 'short.mp4', data: muxMp4({ ...mp4In, audio: half(realAac) }), codec: 'h264,aac', audio: aacChunks.length >> 1, seconds: ((aacChunks.length >> 1) - 1) * 1024 / 44100 },
    { name: 'WebM 短い Opus', file: 'short.webm', data: muxWebm({ ...webmIn, audio: half(realOpus) }), codec: 'vp9,opus', audio: realOpus.chunks.length >> 1, seconds: ((realOpus.chunks.length >> 1) * 960 - 312) / 48000 },
  ];
  for (const c of cases) {
    const file = at(c.file);
    writeFileSync(file, c.data);
    const p = probe(file);
    const [v, a] = p.streams;
    check(`${c.name}: ffprobe のコーデックと数`, p.streams.map((s) => s.codec_name).join() === c.codec && Number(v.nb_read_packets) === 90 && Number(a.nb_read_packets) === c.audio,
      `${p.streams.map((s) => `${s.codec_name} ${s.nb_read_packets}`).join('・')}`);
    check(`${c.name}: 長さ 3 秒・始まり 0`, Math.abs(Number(p.format.duration) - 3) < 0.002 && Math.abs(Number(v.start_time)) < 0.0005 && Math.abs(Number(p.format.start_time)) < 0.008,
      `長さ ${p.format.duration}・映像 ${v.start_time}・音 ${a.start_time}`);
    check(`${c.name}: 色の印`, [v.color_primaries, v.color_transfer, v.color_space, v.color_range].join() === 'bt709,iec61966-2-1,bt709,tv', [v.color_primaries, v.color_transfer, v.color_space, v.color_range].join());
    const d = run('ffmpeg', ['-v', 'warning', '-xerror', '-i', file, '-f', 'null', '-']);
    check(`${c.name}: 全部ほどける（知らせ 0 件）`, d.code === 0 && d.err === '', d.err.slice(0, 200));
    const beep = beepAt(file);
    const flash = flashAt(file);
    check(`${c.name}: 光と音が同じ 1 秒（ずれ 5 ms 以内）`, Math.abs(beep - BEEP) < 0.005 && Math.abs(flash - BEEP) < 0.001, `音 ${(beep * 1000).toFixed(2)} ms・光 ${(flash * 1000).toFixed(2)} ms`);
    const pcmOut = ff('-i', file, '-map', '0:a', '-ac', '1', '-ar', '48000', '-f', 'f32le', '-').length / 4 / 48000;
    // ffmpeg は MP4 の elst の終わりを塊の途中では切らない（ffmpeg 自身が作った MP4 でも同じ）ので、塊 1 つ分（24 ms）まで長くてよい
    check(`${c.name}: ほどいた音の長さ`, pcmOut > c.seconds - 0.001 && pcmOut < c.seconds + (c.file.endsWith('.mp4') ? 0.024 : 0.001), `${pcmOut.toFixed(4)} 秒（見込み ${c.seconds.toFixed(4)}）`);
    const mid = run('ffmpeg', ['-v', 'warning', '-xerror', '-ss', '1.5', '-i', file, '-map', '0:v', '-f', 'framehash', '-']);
    const got = mid.out.toString().split('\n').filter((l) => /^0,/.test(l)).length;
    check(`${c.name}: 1.5 秒へ飛んで残り 45 コマ`, mid.code === 0 && mid.err === '' && got === 45, `${got} コマ ${mid.err.slice(0, 120)}`);
  }
  {
    // 0.5 秒へ飛んでも、鳴り始めは同じ 1 秒の所
    const e = ['aac.mp4', 'opus.mp4', 'opus.webm'].map((f) => beepAt(at(f), ['-ss', '0.5']) - BEEP);
    check('途中へ飛んでも音の時刻が合う（5 ms 以内）', e.every((x) => Math.abs(x) < 0.005), e.map((x) => `${(x * 1000).toFixed(2)} ms`).join('・'));
  }
  {
    // 遅れを 0 と偽ると、ちょうど遅れの分だけ遅く鳴る = 上の試験が遅れを見分けている
    writeFileSync(at('x.mp4'), muxMp4({ ...mp4In, audio: { ...realAac, delay: 0 } }));
    const late = beepAt(at('x.mp4')) - BEEP;
    check('確かめ: delay を 0 にすると 1024 サンプル（23.2 ms）遅れる', Math.abs(late - 1024 / 44100) < 0.002, `${(late * 1000).toFixed(2)} ms`);
  }
  {
    writeFileSync(at('plain.mp4'), muxMp4({ ...mp4In, color: null }));
    writeFileSync(at('plain.webm'), muxWebm({ ...webmIn, color: null }));
    const r = ['plain.mp4', 'plain.webm'].map((f) => run('ffmpeg', ['-v', 'warning', '-xerror', '-i', at(f), '-f', 'null', '-']));
    check('音なしの 2 つも今までどおりほどける', r.every((x) => x.code === 0 && x.err === ''));
  }
}

console.log(failures === 0 ? `\nALL PASS  ${passes} 件 PASS・0 件 FAIL` : `\n${failures} 件 FAIL・${passes} 件 PASS`);
if (failures) process.exitCode = 1;
