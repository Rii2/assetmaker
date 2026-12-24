// .amchar（キャラクターの包み）とテンプレートの読み書き（契約 §3）。
// 包み = ZIP（無圧縮）: character.json・template.json・motions.json・parts/<id>.png・sounds.json・sounds/<番号>.wav。DOM なし（PNG は PngCodec に任せる）。
import { deformFromUnknown } from './deform/plan.ts';
import { faceFromUnknown } from './face/params.ts';
import type { RGBAImage } from '../core/types.ts';
import { AUDIO_RATE } from '../scene/types.ts';
import { UnzipLimitError, unzip } from '../util/unzip.ts';
import { zipStore } from '../util/zip.ts';
import { cleanName } from './character.ts';
import { allSlots, boneOrder, completeJoints } from './family.ts';
import { GUIDE_MAX_LENGTH, readRecord } from './guide-store.ts';
import { motionFromUnknown } from './motion-edit.ts';
import {
  RIG_MAX_MOTIONS, RIG_MAX_SIDE, RIG_MAX_SKINS, RIG_MAX_SLOTS, RIG_MAX_VARIANTS, RIG_FAMILIES, RIG_NAME_MAX, RIG_VIEWS, RigError, SLOT_GROUP_TITLE,
} from './types.ts';
import type {
  Attachment, MotionSound, PngCodec, RigAnimation, RigCharacter, RigFamily, RigTemplate, RigView, Skin, SlotContent, SlotDef, SlotGroup, Vec2,
} from './types.ts';

const bad = (msg: string): RigError => new RigError('bad_file', msg);

// ---- 形の確認 ------------------------------------------------------------------------------

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

function obj(v: unknown, what: string): Obj {
  if (!isObj(v)) throw bad(`${what} がありません`);
  return v;
}
function str(v: unknown, what: string): string {
  if (typeof v !== 'string') throw bad(`${what} が文字ではありません`);
  return v;
}
function num(v: unknown, what: string): number {
  if (!isNum(v)) throw bad(`${what} が数ではありません`);
  return v;
}
function int(v: unknown, what: string): number {
  if (!isNum(v) || !Number.isInteger(v)) throw bad(`${what} が整数ではありません`);
  return v;
}
function arr(v: unknown, what: string): unknown[] {
  if (!Array.isArray(v)) throw bad(`${what} が配列ではありません`);
  return v;
}
function vec(v: unknown, what: string): Vec2 {
  const o = obj(v, what);
  return { x: num(o.x, `${what}.x`), y: num(o.y, `${what}.y`) };
}
function view(v: unknown, what: string): RigView {
  if (!(RIG_VIEWS as readonly unknown[]).includes(v)) throw bad(`${what} が ${RIG_VIEWS.join(' / ')} ではありません`);
  return v as RigView;
}
function family(v: unknown, what: string): RigFamily {
  if (!(RIG_FAMILIES as readonly unknown[]).includes(v)) throw bad(`${what} が ${RIG_FAMILIES.join(' / ')} ではありません`);
  return v as RigFamily;
}
function version(o: Obj, what: string): void {
  if (!isNum(o.version)) throw bad(`${what} の version がありません`);
  if (o.version !== 1) throw new RigError('unsupported', `${what} は version ${o.version} です（このアプリは 1 だけ読めます）`);
}
function vecRecord(v: unknown, what: string): Record<string, Vec2> {
  const o = obj(v, what);
  const out: Record<string, Vec2> = {};
  for (const [k, p] of Object.entries(o)) if (k !== '__proto__') out[k] = vec(p, `${what}.${k}`);
  return out;
}
function numRecord(v: unknown, what: string): Record<string, number> {
  const o = obj(v, what);
  const out: Record<string, number> = {};
  for (const [k, n] of Object.entries(o)) if (k !== '__proto__') out[k] = num(n, `${what}.${k}`);
  return out;
}
function strRecord(v: unknown, what: string): Record<string, string> | undefined {
  if (v === undefined) return undefined;
  const o = obj(v, what);
  const out: Record<string, string> = {};
  for (const [k, s] of Object.entries(o)) if (k !== '__proto__') out[k] = str(s, `${what}.${k}`);
  return out;
}

/** 可動域: 骨 → [下限, 上限]（度）。 */
function limitRecord(v: unknown, what: string): Record<string, readonly [number, number]> {
  const out: Record<string, readonly [number, number]> = {};
  for (const [k, r] of Object.entries(obj(v, what))) {
    if (k === '__proto__') continue;
    const a = arr(r, `${what}.${k}`);
    const lo = num(a[0], `${what}.${k}[0]`), hi = num(a[1], `${what}.${k}[1]`);
    if (a.length !== 2 || lo > hi) throw bad(`${what}.${k} が [下限, 上限] ではありません`);
    out[k] = [lo, hi];
  }
  return out;
}

// ---- テンプレート --------------------------------------------------------------------------

/** 形を確かめて RigTemplate にする（足りなければ RigError('bad_file')・知らない版は 'unsupported'）。 */
export function templateFromUnknown(v: unknown): RigTemplate {
  const o = obj(v, 'テンプレート');
  version(o, 'テンプレート');
  const fam = family(o.family, 'テンプレートの family');
  const width = num(o.width, 'テンプレートの width');
  const height = num(o.height, 'テンプレートの height');
  if (width <= 0 || height <= 0) throw bad('テンプレートの大きさが 0 以下です');
  // 後から足した骨（耳・下あご・しっぽの中と先）の無い、前の版の物も開く
  const joints = completeJoints(vecRecord(o.joints, 'テンプレートの joints'));
  for (const b of boneOrder()) if (!joints[b.id]) throw bad(`テンプレートに関節 ${b.id} がありません`);
  const t: RigTemplate = {
    version: 1,
    id: str(o.id, 'テンプレートの id'),
    name: str(o.name, 'テンプレートの name'),
    family: fam,
    view: view(o.view, 'テンプレートの view'),
    ...(o.anatomy === 'animal' ? { anatomy: 'animal' as const } : {}),
    width, height, joints,
    builtin: o.builtin === true,
  };
  if (!t.id) throw bad('テンプレートの id が空です');
  if (o.z !== undefined) t.z = numRecord(o.z, 'テンプレートの z');
  const names = strRecord(o.slotNames, 'テンプレートの slotNames');
  if (names) t.slotNames = names;
  if (o.limits !== undefined) t.limits = limitRecord(o.limits, 'テンプレートの limits');
  return t;
}

export function serializeTemplate(t: RigTemplate): string {
  return JSON.stringify(t, null, 2);
}

export function parseTemplate(json: string): RigTemplate {
  let v: unknown;
  try { v = JSON.parse(json); } catch { throw bad('テンプレートの JSON を読めません'); }
  return templateFromUnknown(v);
}

function fnv(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return h.toString(16).padStart(8, '0');
}

/** 獣人か: マズルの絵がある、または動物の耳があって人の耳が無い（人の耳もある獣耳のキャラクターは人のまま）。 */
export function hasAnimalParts(c: RigCharacter): boolean {
  const has = (s: string): boolean => (c.slots[s]?.variants.length ?? 0) > 0;
  return has('muzzle') || ((has('animalEarL') || has('animalEarR')) && !has('earL') && !has('earR'));
}

/**
 * キャラクターの関節・重なり・大きさから素体テンプレートを作る。id は名前と中身から決まる（同じ物は同じ id）。
 * base = 今使っている素体。重なり（横向きの奥の腕・手前の脚など）・スロットの名前・可動域は素体が持つので引き継ぐ（キャラクターの z が勝つ）。
 */
export function templateFromCharacter(c: RigCharacter, name: string, base?: RigTemplate): RigTemplate {
  const from = base && base.view === c.view && base.family === c.family ? base : undefined;
  const nm = String(name ?? '').trim().slice(0, RIG_NAME_MAX).trim() || 'マイ素体';
  const joints: Record<string, Vec2> = {};
  for (const b of boneOrder()) {
    const p = c.joints[b.id];
    if (p) joints[b.id] = { x: p.x, y: p.y };
  }
  const t: RigTemplate = {
    version: 1,
    id: '',
    name: nm,
    family: c.family,
    view: c.view,
    ...(c.family === 'humanoid' && (from ? from.anatomy === 'animal' : hasAnimalParts(c)) ? { anatomy: 'animal' as const } : {}),
    width: c.width,
    height: c.height,
    joints,
    builtin: false,
  };
  const z = { ...from?.z, ...c.z };
  if (Object.keys(z).length) t.z = z;
  if (from?.slotNames) t.slotNames = { ...from.slotNames };
  if (from?.limits) t.limits = { ...from.limits };
  const extra = [t.slotNames, t.limits].filter(Boolean); // 無い時は前と同じ id になるように足さない
  t.id = `user-${fnv(JSON.stringify([nm, c.view, c.width, c.height, joints, t.z ?? null, ...extra]))}`;
  return t;
}

// ---- 包み ----------------------------------------------------------------------------------

/** motions.json の大きさの上限（バイト）。RIG_MAX_MOTIONS 本 × 20 秒の細かい録り（70 KB）が入る。超える時は書く側は入るだけ入れ、読む側は motions を空にしてキャラクターは開く。 */
export const MOTIONS_JSON_MAX = 24 * 1024 * 1024;

/** 自分の動き（builtin でない物）を motions.json の上限に収まるだけ前から入れる。入らなかった数も返す。 */
export function fitMotionsJson(motions: readonly RigAnimation[]): { bytes: Uint8Array | null; ids: string[]; kept: number; dropped: number } {
  const own = motions.filter((m) => m.builtin === false).slice(0, RIG_MAX_MOTIONS);
  const enc = new TextEncoder();
  const parts: string[] = [];
  const ids: string[] = [];
  let size = 2; // [ ]
  for (const m of own) {
    const j = JSON.stringify(m);
    const add = enc.encode(j).length + (parts.length ? 1 : 0);
    if (size + add > MOTIONS_JSON_MAX) continue; // 入らない物は飛ばし、後ろの小さい物は入れる
    parts.push(j);
    ids.push(m.id);
    size += add;
  }
  return { bytes: parts.length ? enc.encode('[' + parts.join(',') + ']') : null, ids, kept: parts.length, dropped: own.length - parts.length };
}

// ---- 動きに敷いた音（pro-contract.md §13.1）----

/** 音の合計と、包みの合計の上限（バイト）。超える分の音は入れない（包みは 512 MB まで開けるので、保存した物は必ず開ける）。 */
export const SOUNDS_MAX = 256 * 1024 * 1024;
export const PACKAGE_MAX = 480 * 1024 * 1024;
const ZIP_ENTRIES_MAX = 4096; // unzip の上限
const WAV_HEAD = 44;
/** 読む WAV 1 本の上限（60 秒・2 本と、頭の分）。 */
const WAV_MAX = GUIDE_MAX_LENGTH * 4 + 64 * 1024;

/** Int16 のまま WAV（48 kHz・16 bit）にする。mix.ts の encodeWav は Float32 の 2 本だけなので、標本を変えずに 1 本でも書けるように分けてある。 */
export function wavFromInt16(channels: readonly Int16Array[]): Uint8Array {
  const n = channels[0].length, ch = channels.length, size = n * ch * 2;
  const out = new Uint8Array(WAV_HEAD + size);
  const dv = new DataView(out.buffer);
  const str = (o: number, s: string): void => { for (let i = 0; i < s.length; i++) out[o + i] = s.charCodeAt(i); };
  str(0, 'RIFF'); dv.setUint32(4, 36 + size, true); str(8, 'WAVEfmt ');
  dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, ch, true);
  dv.setUint32(24, AUDIO_RATE, true); dv.setUint32(28, AUDIO_RATE * ch * 2, true); dv.setUint16(32, ch * 2, true); dv.setUint16(34, 16, true);
  str(36, 'data'); dv.setUint32(40, size, true);
  for (let k = 0; k < ch; k++) for (let i = 0, o = WAV_HEAD + k * 2, c = channels[k]; i < n; i++, o += ch * 2) dv.setInt16(o, c[i], true);
  return out;
}

/** WAV（48 kHz・16 bit・1〜2 本）を Int16 のまま読む（60 秒まで）。形が違う・途中で切れている・空は null。 */
export function int16FromWav(b: Uint8Array): Int16Array[] | null {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const tag = (o: number): string => String.fromCharCode(...b.subarray(o, o + 4));
  if (b.length < 12 || tag(0) !== 'RIFF' || tag(8) !== 'WAVE') return null;
  let ch = 0;
  for (let o = 12; o + 8 <= b.length;) {
    const id = tag(o), size = dv.getUint32(o + 4, true), at = o + 8;
    if (at + size > b.length) return null;
    if (id === 'fmt ') {
      if (size < 16 || dv.getUint16(at, true) !== 1 || dv.getUint32(at + 4, true) !== AUDIO_RATE || dv.getUint16(at + 14, true) !== 16) return null;
      ch = dv.getUint16(at + 2, true);
      if (ch !== 1 && ch !== 2) return null;
    } else if (id === 'data') {
      const n = ch ? Math.min(GUIDE_MAX_LENGTH, Math.floor(size / (ch * 2))) : 0;
      if (n === 0) return null;
      return Array.from({ length: ch }, (_, k) => { const c = new Int16Array(n); for (let i = 0, p = at + k * 2; i < n; i++, p += ch * 2) c[i] = dv.getInt16(p, true); return c; });
    }
    o = at + size + (size & 1);
  }
  return null;
}

/** motions.json に入った動きの音を、入るだけ（room = 使ってよいバイト・files = 使ってよい項目数）。同じ音は WAV を 1 つだけ。dropped = 入らなかった音の数。 */
function packSounds(sounds: readonly MotionSound[], motionIds: readonly string[], room: number, files: number): { files: { name: string; data: Uint8Array }[]; dropped: number } {
  const wavs: { channels: readonly Int16Array[]; name: string; data: Uint8Array }[] = [];
  const list: Record<string, unknown>[] = [];
  let used = 0, dropped = 0;
  for (const s of sounds) {
    if (!motionIds.includes(s.motion) || !s.channels[0]?.length || list.some((x) => x.motion === s.motion)) continue;
    let w = wavs.find((x) => x.channels.length === s.channels.length && x.channels.every((c, k) => c === s.channels[k]));
    if (!w) {
      const size = WAV_HEAD + s.channels.length * s.channels[0].length * 2;
      if (used + size > room || wavs.length + 2 > files) { dropped++; continue; } // 入らない物は飛ばし、後ろの小さい物は入れる
      wavs.push(w = { channels: s.channels, name: `sounds/${wavs.length + 1}.wav`, data: wavFromInt16(s.channels) });
      used += size;
    }
    list.push({ motion: s.motion, file: w.name, name: s.name, offset: s.offset, volume: s.volume, ...(s.text !== undefined ? { text: s.text } : {}) });
  }
  if (!list.length) return { files: [], dropped };
  return { files: [{ name: 'sounds.json', data: new TextEncoder().encode(JSON.stringify(list)) }, ...wavs.map(({ name, data }) => ({ name, data }))], dropped };
}

/** 音を読む。1 本ずつ別に開くので、壊れている・大きすぎる・形が違う・知らない動きの物だけを落とす。 */
async function unpackSounds(bytes: Uint8Array, motions: readonly RigAnimation[]): Promise<MotionSound[]> {
  /** 1 項目だけ開く。無い・壊れている・大きすぎる時は null。 */
  const entry = async (name: string, max: number): Promise<Uint8Array | null> => {
    try { return (await unzip(bytes, { filter: (n) => n === name, maxEntry: max, maxTotal: max }))[0]?.data ?? null; } catch { return null; }
  };
  const json = await entry('sounds.json', 16 * 1024 * 1024);
  if (!json) return [];
  let raw: unknown;
  try { raw = JSON.parse(new TextDecoder('utf-8').decode(json)); } catch { return []; }
  const out: MotionSound[] = [];
  const wavs = new Map<string, Int16Array[] | null>();
  let used = 0;
  for (const o of Array.isArray(raw) ? raw.filter(isObj) : []) {
    const { motion, file } = o;
    if (!motions.some((m) => m.id === motion) || out.some((s) => s.motion === motion) || typeof file !== 'string' || !/^sounds\/\d{1,6}\.wav$/.test(file)) continue;
    if (!wavs.has(file)) {
      const d = await entry(file, Math.min(WAV_MAX, SOUNDS_MAX - used));
      used += d?.length ?? 0;
      wavs.set(file, d && int16FromWav(d));
    }
    const r = readRecord({ ...o, id: motion, rate: AUDIO_RATE, channels: wavs.get(file), at: 0 });
    if (r) out.push({ motion: r.id, name: r.name, channels: r.channels, offset: r.offset, volume: r.volume, ...(r.text !== undefined ? { text: r.text } : {}) });
  }
  return out;
}

/** 入らなかった物の知らせ（motions = 自分の動きの数・sounds = 敷いた音の数）。 */
export function droppedNotes(motions: number, sounds = 0): string[] {
  return [
    ...(motions > 0 ? [`自分の動きのうち ${motions} 個は大きすぎて入りませんでした`] : []),
    ...(sounds > 0 ? [`音 ${sounds} 本は大きすぎて入りませんでした`] : []),
  ];
}

const partPath = (id: string): string => `parts/${id}.png`;

/**
 * motions = 自分の動き（builtin === false の物だけ入る）。1 つ以上あれば motions.json（配列）を足す。
 * sounds = 動きに敷いた音。motions.json に入った動きの物だけを足す（1 つも無ければ、中身は音を渡さない時と同じ）。
 * onDropped = 大きすぎて入らなかった、動きの数と音の数（どちらも 0 なら呼ばない）。
 */
export async function packCharacter(c: RigCharacter, t: RigTemplate, png: PngCodec, motions: readonly RigAnimation[] = [], onDropped?: (motions: number, sounds: number) => void, sounds: readonly MotionSound[] = []): Promise<Uint8Array> {
  const files: { name: string; data: Uint8Array }[] = [];
  const written = new Map<RGBAImage, string>();
  const enc = new TextEncoder();
  const fileOf = async (a: Attachment): Promise<string> => {
    const have = written.get(a.image);
    if (have) return have;
    const name = partPath(a.id);
    files.push({ name, data: await png.encode(a.image) });
    written.set(a.image, name);
    return name;
  };
  const attJson = async (a: Attachment) => ({ id: a.id, name: a.name, file: await fileOf(a), x: a.x, y: a.y });

  const slots: Record<string, unknown> = {};
  for (const [slotId, content] of Object.entries(c.slots)) {
    const variants = [];
    for (const v of content.variants) variants.push(await attJson(v));
    slots[slotId] = { active: content.active, variants };
  }
  const loose = [];
  for (const a of c.loose) loose.push(await attJson(a));

  const doc = {
    format: 'amchar', version: 1, name: c.name, family: c.family, templateId: c.templateId, view: c.view,
    width: c.width, height: c.height, joints: c.joints, slots, customSlots: c.customSlots, z: c.z,
    skins: c.skins, loose, poseMatch: c.poseMatch, nextId: c.nextId,
    ...(c.deform ? { deform: c.deform } : {}),
    ...(c.face ? { face: c.face } : {}),
  };
  const fit = fitMotionsJson(motions);
  const main = [
    { name: 'character.json', data: enc.encode(JSON.stringify(doc)) },
    { name: 'template.json', data: enc.encode(serializeTemplate(t)) },
    ...(fit.bytes ? [{ name: 'motions.json', data: fit.bytes }] : []),
    ...files,
  ];
  // 項目ごとの見出し（名前の 2 回分も）を多めに見て引く
  const room = PACKAGE_MAX - main.reduce((n, f) => n + f.data.length + 1024, 0);
  const extra = packSounds(sounds, fit.ids, Math.min(SOUNDS_MAX, room), ZIP_ENTRIES_MAX - main.length);
  if (fit.dropped + extra.dropped > 0) onDropped?.(fit.dropped, extra.dropped);
  return zipStore([...main, ...extra.files]);
}

/**
 * 未割り当ての枚数の上限。取り込みは 2,000 レイヤーまで（source.ts の PSD_MAX_LAYERS）受けるので、それより小さくしない
 * （小さいと、保存できたのに二度と開けない包みになる）。項目数は unzip の 4,096 でも止まる。
 */
export const MAX_LOOSE = 4000;
/** 位置（px）の上限。PSD はキャンバスの外に置いたレイヤーも持てる（座標は 30 万 px まで）ので、大きさの比では断らない。 */
const MAX_POS = 500_000;
const clampZ = (n: number): number => Math.min(1e6, Math.max(-1e6, n));

/** PNG の先頭 24 バイトの幅・高さ（PNG でなければ null）。復号の前に大きさを見る。 */
function pngSize(d: Uint8Array): { w: number; h: number } | null {
  if (d.length < 24 || d[0] !== 0x89 || d[1] !== 0x50 || d[2] !== 0x4e || d[3] !== 0x47) return null;
  const dv = new DataView(d.buffer, d.byteOffset, d.byteLength);
  return { w: dv.getUint32(16), h: dv.getUint32(20) };
}

async function unzipFor(bytes: Uint8Array, filter: (name: string) => boolean, maxEntry?: number): Promise<{ name: string; data: Uint8Array }[]> {
  try {
    return await unzip(bytes, { filter, ...(maxEntry ? { maxEntry } : {}) });
  } catch (e) {
    if (e instanceof UnzipLimitError) throw new RigError('too_large', `包みが大きすぎます: ${e.message}`);
    throw bad(`包みを開けません: ${e instanceof Error ? e.message : String(e)}`);
  }
}

export async function unpackCharacter(bytes: Uint8Array, png: PngCodec): Promise<{ character: RigCharacter; template: RigTemplate | null; motions: RigAnimation[]; sounds: MotionSound[] }> {
  // 1 回目: JSON の 3 つだけ（motions.json は無くてもよい）。2 回目: character.json が指す PNG だけ（指されていない項目は展開しない）。音は最後に、別に開く
  const byName = new Map<string, Uint8Array>();
  for (const e of await unzipFor(bytes, (n) => n === 'character.json' || n === 'template.json', 16 * 1024 * 1024)) byName.set(e.name, e.data);
  // motions.json は別に開く: 大きすぎる・壊れている時は motions を空にして、キャラクターは開く
  let motionsData: Uint8Array | null = null;
  try {
    const [e] = await unzip(bytes, { filter: (n) => n === 'motions.json', maxEntry: MOTIONS_JSON_MAX });
    motionsData = e ? e.data : null;
  } catch { motionsData = null; }
  const dec = new TextDecoder('utf-8');
  const jsonOf = (name: string): unknown => {
    const d = byName.get(name);
    if (!d) throw bad(`${name} がありません`);
    try { return JSON.parse(dec.decode(d)); } catch { throw bad(`${name} の JSON を読めません`); }
  };
  const doc = obj(jsonOf('character.json'), 'character.json');
  version(doc, 'キャラクター');

  const width = int(doc.width, 'width');
  const height = int(doc.height, 'height');
  if (width < 1 || height < 1 || width > RIG_MAX_SIDE || height > RIG_MAX_SIDE) throw bad('キャンバスの大きさが範囲外です');
  const fam = family(doc.family, 'family');
  if (Array.isArray(doc.loose) && doc.loose.length > MAX_LOOSE) throw bad('未割り当てが多すぎます');

  const needed = new Set<string>();
  const collect = (v: unknown): void => { if (isObj(v) && typeof v.file === 'string') needed.add(v.file); };
  if (isObj(doc.slots)) for (const sv of Object.values(doc.slots)) if (isObj(sv) && Array.isArray(sv.variants)) sv.variants.forEach(collect);
  if (Array.isArray(doc.loose)) doc.loose.forEach(collect);
  for (const e of await unzipFor(bytes, (n) => needed.has(n))) byName.set(e.name, e.data);

  const images = new Map<string, RGBAImage>();
  const load = async (file: unknown, what: string): Promise<RGBAImage> => {
    const f = str(file, `${what}.file`);
    const have = images.get(f);
    if (have) return have;
    const d = byName.get(f);
    if (!d) throw bad(`${f} がありません`);
    const sz = pngSize(d);
    if (sz && (sz.w > RIG_MAX_SIDE || sz.h > RIG_MAX_SIDE)) throw bad(`${f} の画像が大きすぎます`);
    let img: RGBAImage;
    try { img = await png.decode(d); } catch { throw bad(`${f} を読めません`); }
    if (!img || img.width < 1 || img.height < 1 || img.data.length !== img.width * img.height * 4) throw bad(`${f} の画像が壊れています`);
    if (img.width > RIG_MAX_SIDE || img.height > RIG_MAX_SIDE) throw bad(`${f} の画像が大きすぎます`);
    images.set(f, img);
    return img;
  };
  const ids = new Set<string>();
  let maxNum = 0;
  const att = async (v: unknown, what: string): Promise<Attachment> => {
    const o = obj(v, what);
    const id = str(o.id, `${what}.id`);
    if (!id || ids.has(id)) throw bad(`${what}.id が空か重なっています`);
    ids.add(id);
    const m = /^a(\d+)$/.exec(id);
    if (m) maxNum = Math.max(maxNum, Number(m[1]));
    const x = num(o.x, `${what}.x`);
    const y = num(o.y, `${what}.y`);
    if (Math.abs(x) > MAX_POS || Math.abs(y) > MAX_POS) throw bad(`${what} の位置がキャンバスから大きく外れています`);
    const name = cleanName(str(o.name, `${what}.name`));
    return { id, name: name || '基本', image: await load(o.file, what), x, y };
  };

  const customRaw = arr(doc.customSlots ?? [], 'customSlots');
  const customSlots: SlotDef[] = customRaw.map((v, i) => {
    const o = obj(v, `customSlots[${i}]`);
    const bone = str(o.bone, `customSlots[${i}].bone`);
    if (!boneOrder().some((b) => b.id === bone)) throw bad(`customSlots[${i}] の骨 ${bone} を知りません`);
    const group = str(o.group, `customSlots[${i}].group`);
    if (!(group in SLOT_GROUP_TITLE)) throw bad(`customSlots[${i}] の group が不正です`);
    return { id: str(o.id, `customSlots[${i}].id`), name: cleanName(str(o.name, `customSlots[${i}].name`)) || 'パーツ', bone, group: group as SlotGroup, z: clampZ(num(o.z, `customSlots[${i}].z`)), custom: true };
  });
  const stub = { customSlots };
  const known = new Set(allSlots(stub).map((s) => s.id));
  if (known.size !== allSlots(stub).length) throw bad('スロットの id が重なっています');
  if (known.size > RIG_MAX_SLOTS) throw bad('スロットが多すぎます');

  const slotsRaw = obj(doc.slots, 'slots');
  const slots: Record<string, SlotContent> = {};
  for (const [slotId, v] of Object.entries(slotsRaw)) {
    if (!known.has(slotId)) throw bad(`スロット ${slotId} を知りません`);
    const o = obj(v, `slots.${slotId}`);
    const vs = arr(o.variants, `slots.${slotId}.variants`);
    if (vs.length < 1 || vs.length > RIG_MAX_VARIANTS) throw bad(`slots.${slotId} のバリエーション数が範囲外です`);
    const variants: Attachment[] = [];
    for (let i = 0; i < vs.length; i++) variants.push(await att(vs[i], `slots.${slotId}.variants[${i}]`));
    const active = int(o.active, `slots.${slotId}.active`);
    if (active < -1 || active >= variants.length) throw bad(`slots.${slotId}.active が範囲外です`);
    slots[slotId] = { variants, active };
  }
  const loose: Attachment[] = [];
  const looseRaw = arr(doc.loose ?? [], 'loose');
  for (let i = 0; i < looseRaw.length; i++) loose.push(await att(looseRaw[i], `loose[${i}]`));

  const jointsRaw = completeJoints(vecRecord(doc.joints, 'joints'));
  const joints: Record<string, Vec2> = {};
  for (const b of boneOrder()) {
    const p = jointsRaw[b.id];
    if (!p) throw bad(`関節 ${b.id} がありません`);
    joints[b.id] = { x: Math.min(width, Math.max(0, p.x)), y: Math.min(height, Math.max(0, p.y)) };
  }
  const zRaw = doc.z === undefined ? {} : numRecord(doc.z, 'z');
  const z: Record<string, number> = {};
  for (const id of known) if (Object.hasOwn(zRaw, id)) z[id] = clampZ(zRaw[id]);

  const skinsRaw = arr(doc.skins ?? [], 'skins');
  if (skinsRaw.length > RIG_MAX_SKINS) throw bad('スキンが多すぎます');
  const skins: Skin[] = skinsRaw.map((v, i) => {
    const o = obj(v, `skins[${i}]`);
    const pickRaw = obj(o.pick, `skins[${i}].pick`);
    const pick: Record<string, string | null> = {};
    for (const [k, p] of Object.entries(pickRaw)) {
      if (p !== null && typeof p !== 'string') throw bad(`skins[${i}].pick.${k} が不正です`);
      if (!Object.hasOwn(slots, k)) continue;
      if (p !== null && !slots[k].variants.some((a) => a.id === p)) continue;
      pick[k] = p;
    }
    // 色の写し（alts・任意）: 絵が実在するスロットの、実在する id だけ
    const alts: Record<string, string[]> = {};
    if (o.alts !== undefined) {
      for (const [k, ids] of Object.entries(obj(o.alts, `skins[${i}].alts`))) {
        if (!Object.hasOwn(slots, k)) continue;
        const list = arr(ids, `skins[${i}].alts.${k}`).filter((x): x is string => typeof x === 'string' && slots[k].variants.some((a) => a.id === x));
        if (list.length > 0) alts[k] = list;
      }
    }
    const base = { id: str(o.id, `skins[${i}].id`), name: cleanName(str(o.name, `skins[${i}].name`)) || 'スキン', pick };
    return Object.keys(alts).length > 0 ? { ...base, alts } : base;
  });

  const nextId = Math.max(int(doc.nextId, 'nextId'), maxNum + 1, 1);
  // なめらかな変形（無い・知らない版 = 硬いパーツのまま。p11-contract.md §1）
  const deform = deformFromUnknown(doc.deform, known);
  // いつもの顔（無い = 描いたまま。face-contract.md §1）
  const face = faceFromUnknown(doc.face);
  const character: RigCharacter = {
    version: 1,
    name: cleanName(str(doc.name, 'name')) || 'キャラクター',
    family: fam,
    templateId: str(doc.templateId, 'templateId'),
    view: view(doc.view, 'view'),
    width, height, joints, slots, customSlots,
    z,
    skins, loose,
    poseMatch: Math.min(1, Math.max(0, num(doc.poseMatch, 'poseMatch'))),
    nextId,
    ...(deform ? { deform } : {}),
    ...(face ? { face } : {}),
  };

  let template: RigTemplate | null = null;
  if (byName.has('template.json')) {
    try { template = templateFromUnknown(jsonOf('template.json')); } catch { template = null; }
  }
  // 自分の動き: 壊れた 1 件は飛ばす（motions.json 全体が読めなくても、キャラクターは開く）
  const motions: RigAnimation[] = [];
  const md = motionsData;
  if (md) {
    let raw: unknown = null;
    try { raw = JSON.parse(dec.decode(md)); } catch { raw = null; }
    if (Array.isArray(raw)) {
      for (const v of raw) {
        if (motions.length >= RIG_MAX_MOTIONS) break;
        try {
          const m = motionFromUnknown(v);
          if (!motions.some((x) => x.id === m.id)) motions.push(m);
        } catch { /* 壊れた 1 件は飛ばす */ }
      }
    }
  }
  return { character, template, motions, sounds: await unpackSounds(bytes, motions) };
}
