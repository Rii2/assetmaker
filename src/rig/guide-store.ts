// 動きに敷く音（ガイド）の置き場。自分の動きの id ごとに 1 本。仕様 docs/assetmaker/pro-ui-spec.md §1.2。
// ブラウザ（IndexedDB `assetmaker.rig.guide`）に覚える。音は Int16 で持ち、読む時に Float32 に戻す。
// 置き場が無い・壊れている・一杯の時も、画面の中ではそのまま使える（保存だけができない）。
import { AUDIO_RATE } from '../scene/types.ts';
import type { RigGuide, RigGuideStore } from './ui-types.ts';

export interface StoredGuide { id: string; name: string; rate: 48000; channels: Int16Array[]; offset: number; volume: number; text?: string; at: number }
export interface GuideBackend { all(): Promise<StoredGuide[]>; put(g: StoredGuide): Promise<void>; remove(id: string): Promise<void> }
export const GUIDE_MAX = 40;
export const GUIDE_MAX_SECONDS = 60;
const MAX_SAMPLES = GUIDE_MAX_SECONDS * AUDIO_RATE;
const OFFSET_MIN = -60;
const OFFSET_MAX = 20;

const within = (v: number, lo: number, hi: number, fallback: number): number => (Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : fallback);

/** 2 本まで・60 秒まで・offset と volume を範囲に収める。音が無ければ null。 */
function cleanGuide(g: RigGuide): RigGuide | null {
  const src = g.pcm.channels.slice(0, 2);
  const length = Math.min(MAX_SAMPLES, g.pcm.length, ...src.map((c) => c.length));
  if (src.length === 0 || !(length > 0)) return null;
  // 切る時は写し（subarray だと長い元の音がまるごと残る）
  const channels = src.map((c) => (c.length === length ? c : c.slice(0, length)));
  return { name: g.name, pcm: { channels, length }, offset: within(g.offset, OFFSET_MIN, OFFSET_MAX, 0), volume: within(g.volume, 0, 1, 1), ...(g.text !== undefined ? { text: g.text } : {}) };
}

function toInt16(c: Float32Array, length: number): Int16Array {
  const out = new Int16Array(length);
  for (let i = 0; i < length; i++) out[i] = Math.round(Math.max(-1, Math.min(1, c[i])) * 32767);
  return out;
}
function toFloat32(c: Int16Array): Float32Array {
  const out = new Float32Array(c.length);
  for (let i = 0; i < c.length; i++) out[i] = Math.max(-1, c[i] / 32767);
  return out;
}

export function packGuide(id: string, g: RigGuide, at: number): StoredGuide {
  const c = cleanGuide(g);
  return {
    id, name: g.name, rate: AUDIO_RATE, channels: c ? c.pcm.channels.map((x) => toInt16(x, c.pcm.length)) : [],
    offset: c?.offset ?? 0, volume: c?.volume ?? 1, ...(g.text !== undefined ? { text: g.text } : {}), at,
  };
}

/** 記録の形を確かめて、上限に収める（音はまだ Int16 のまま）。壊れた物は null。 */
function readRecord(v: unknown): StoredGuide | null {
  if (typeof v !== 'object' || v === null) return null;
  const o = v as Record<string, unknown>;
  const { id, name, channels, offset, volume, text, at } = o;
  if (typeof id !== 'string' || id === '' || typeof name !== 'string' || o.rate !== AUDIO_RATE) return null;
  if (typeof offset !== 'number' || !Number.isFinite(offset) || typeof volume !== 'number' || !Number.isFinite(volume) || typeof at !== 'number' || !Number.isFinite(at)) return null;
  if (!Array.isArray(channels) || channels.length < 1 || channels.length > 2) return null;
  if (!channels.every((c): c is Int16Array => c instanceof Int16Array)) return null;
  const length = channels[0].length;
  if (length === 0 || channels.some((c) => c.length !== length)) return null;
  return {
    id, name, rate: AUDIO_RATE, channels: length > MAX_SAMPLES ? channels.map((c) => c.slice(0, MAX_SAMPLES)) : channels,
    offset: within(offset, OFFSET_MIN, OFFSET_MAX, 0), volume: within(volume, 0, 1, 1), ...(typeof text === 'string' ? { text } : {}), at,
  };
}

function guideOf(r: StoredGuide): RigGuide {
  const channels = r.channels.map(toFloat32);
  return { name: r.name, pcm: { channels, length: channels[0].length }, offset: r.offset, volume: r.volume, ...(r.text !== undefined ? { text: r.text } : {}) };
}

export function unpackGuide(v: unknown): { id: string; guide: RigGuide; at: number } | null {
  const r = readRecord(v);
  return r ? { id: r.id, guide: guideOf(r), at: r.at } : null;
}

const DB = 'assetmaker.rig.guide';
const STORE = 'guide';

/** IndexedDB の置き場（書き方は src/project/drafts.ts と同じ: 使うたびに開いて閉じる）。使えない環境では null。 */
function idbBackend(): GuideBackend | null {
  if (typeof indexedDB === 'undefined') return null;
  const open = (): Promise<IDBDatabase> => new Promise((res, rej) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => { r.result.createObjectStore(STORE, { keyPath: 'id' }); };
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); r.onblocked = () => rej(new Error('blocked'));
  });
  const tx = async <T>(mode: IDBTransactionMode, f: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> => {
    const d = await open();
    try {
      return await new Promise<T>((res, rej) => {
        const t = d.transaction(STORE, mode); const r = f(t.objectStore(STORE));
        t.oncomplete = () => res(r.result); t.onerror = () => rej(t.error ?? r.error); t.onabort = () => rej(t.error ?? r.error ?? new Error('abort'));
      });
    } finally { d.close(); }
  };
  return {
    all: () => tx<StoredGuide[]>('readonly', (s) => s.getAll() as IDBRequest<StoredGuide[]>),
    async put(g) { await tx('readwrite', (s) => s.put(g)); },
    async remove(id) { await tx('readwrite', (s) => s.delete(id)); },
  };
}

/** 置いてある 1 本。読み込んだ物は、使う時まで Int16 の記録のまま持つ。 */
interface Entry { at: number; guide: RigGuide | null; record: StoredGuide | null }

export function createGuideStore(o: {
  backend?: GuideBackend | null;
  /** 読み込みの時に、もう無い動きの音を捨てる。 */
  exists?(motionId: string): boolean;
  /** true になる約束を渡すと、その読み込みでは捨てない（前回の控えの続きを開くと、一覧に無い動きが同じ id で戻るため）。 */
  hold?: Promise<boolean>;
  /** 今開いている動き（上限を超えても、この音は捨てない）。 */
  current?(): string | null;
} = {}): RigGuideStore & { readonly ready: Promise<void>; dispose(): void } {
  const backend = o.backend === undefined ? idbBackend() : o.backend;
  const items = new Map<string, Entry>();
  const subs = new Set<(motionId: string) => void>();
  /** 読み込みが終わる前に画面で触った id（保存してある古い物で上書きしない）。 */
  const touched = new Set<string>();
  let loaded = false;
  let lastAt = 0;
  let disposed = false;
  const emit = (id: string): void => { for (const cb of [...subs]) cb(id); };
  /** 同じ ms に続けて触っても、順が分かるようにする。 */
  const stamp = (): number => { lastAt = Math.max(Date.now(), lastAt + 1); return lastAt; };
  /**
   * 書き込みは頼んだ順に 1 つずつ。同じ id は、順番を待つ間は 1 回だけ並べて、順番が来た時の中身を書く
   * （ずらす・音量を引く間は毎コマ set が来る。全部書くと長い音では何秒も遅れて、閉じた時に最後の値が残らない）。
   * 失敗しても画面の中の物はそのまま。
   */
  let queue: Promise<void> = Promise.resolve();
  const waiting = new Set<string>();
  const save = (id: string): void => {
    if (!backend || waiting.has(id)) return;
    waiting.add(id);
    queue = queue.then(() => {
      waiting.delete(id);
      const e = items.get(id);
      if (!e) return backend.remove(id);
      return e.guide ? backend.put(packGuide(id, e.guide, e.at)) : undefined;
    }).catch(() => {});
  };

  /** 40 本を超えたら捨てる。もう無い動きの音（元に戻せるように残していた物）から先に、次に、最後に触ったのが古い物から。今入れた物（now）と開いている動きの物は残す。 */
  function trim(now?: string): void {
    if (items.size <= GUIDE_MAX) return;
    const keep = [now, o.current?.()];
    const old = [...items].filter(([id]) => !keep.includes(id)).map(([id, e]) => ({ id, at: e.at, alive: o.exists?.(id) ?? true }))
      .sort((a, b) => Number(a.alive) - Number(b.alive) || a.at - b.at).slice(0, items.size - GUIDE_MAX);
    for (const { id } of old) {
      items.delete(id);
      save(id);
      emit(id);
    }
  }

  async function load(): Promise<void> {
    if (!backend) return;
    const all = await backend.all();
    const hold = await (o.hold ?? false);
    const added: string[] = [];
    for (const v of all) {
      const r = readRecord(v);
      if (!r || touched.has(r.id)) continue; // 読めない記録は、使わないだけで消さない
      if (!hold && o.exists && !o.exists(r.id)) { save(r.id); continue; }
      items.set(r.id, { at: r.at, guide: null, record: r });
      lastAt = Math.max(lastAt, r.at);
      added.push(r.id);
    }
    trim();
    for (const id of added) if (items.has(id)) emit(id);
  }

  function get(id: string): RigGuide | null {
    const e = items.get(id);
    if (!e) return null;
    if (!e.guide && e.record) { e.guide = guideOf(e.record); e.record = null; }
    return e.guide;
  }

  function assign(id: string, guide: RigGuide | null): void {
    if (!loaded) touched.add(id);
    const g = guide ? cleanGuide(guide) : null;
    if (!g) {
      const had = items.delete(id);
      save(id);
      if (had) emit(id);
      return;
    }
    items.set(id, { at: stamp(), guide: g, record: null });
    save(id);
    trim(id);
    emit(id);
  }

  const copyNow = (from: string, to: string): void => { const g = get(from); if (g) assign(to, g); };

  const ready = load().catch(() => {}).then(() => { loaded = true; });

  return {
    ready,
    get,
    set(id, guide) { if (!disposed) assign(id, guide); },
    copy(from, to) {
      if (disposed) return;
      if (loaded) copyNow(from, to);
      else void ready.then(() => { if (!disposed && !touched.has(to)) copyNow(from, to); });
    },
    subscribe(cb) { subs.add(cb); return () => { subs.delete(cb); }; },
    dispose() { disposed = true; subs.clear(); },
  };
}
