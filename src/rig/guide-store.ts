// 動きに敷く音（ガイド）の置き場。自分の動きの id ごとに 1 本。仕様 docs/assetmaker/pro-ui-spec.md §1.2。
// ブラウザ（IndexedDB `assetmaker.rig.guide`）に覚える。音は Int16 で持ち、使う時に Float32 に戻す。
// 置き場が無い・壊れている・一杯の時も、画面の中ではそのまま使える（保存だけができない。onFail で知らせる）。
import type { Pcm } from '../scene/mix.ts';
import { AUDIO_RATE } from '../scene/types.ts';
import type { RigGuide, RigGuideStore } from './ui-types.ts';

export interface StoredGuide { id: string; name: string; rate: 48000; channels: Int16Array[]; offset: number; volume: number; text?: string; at: number }
export interface GuideBackend { all(): Promise<StoredGuide[]>; put(g: StoredGuide): Promise<void>; remove(id: string): Promise<void> }
export const GUIDE_MAX = 40;
export const GUIDE_MAX_SECONDS = 60;
const MAX_SAMPLES = GUIDE_MAX_SECONDS * AUDIO_RATE;
const OFFSET_MIN = -60;
const OFFSET_MAX = 20;
/** 同じ音を続けて書く時の間（ms）。 */
const REST_MS = 300;

const within = (v: number, lo: number, hi: number, fallback: number): number => (Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : fallback);

/** 2 本まで・60 秒まで・offset と volume を範囲に収める。音が無ければ null。 */
function cleanGuide(g: RigGuide): RigGuide | null {
  const src = g.pcm.channels.slice(0, 2);
  const length = Math.min(MAX_SAMPLES, g.pcm.length, ...src.map((c) => c.length));
  if (src.length === 0 || !(length > 0)) return null;
  // 切らない時は同じ pcm のまま（pcm ごとに波形や再生の作り置きを持つ側が、ずらすたびに作り直さないで済む）。切る時は写し（subarray だと長い元の音がまるごと残る）
  const whole = src.length === g.pcm.channels.length && g.pcm.length === length && src.every((c) => c.length === length);
  const pcm = whole ? g.pcm : { channels: src.map((c) => (c.length === length ? c : c.slice(0, length))), length };
  return { name: g.name, pcm, offset: within(g.offset, OFFSET_MIN, OFFSET_MAX, 0), volume: within(g.volume, 0, 1, 1), ...(g.text !== undefined ? { text: g.text } : {}) };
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

/** 記録から作る 1 本。音は、初めて使う時に Float32 へ戻す（一覧の印のように、有る無しだけを見る所で全部を戻すと、40 本で 900 MB になる）。 */
function guideOf(r: StoredGuide): RigGuide {
  let raw: Int16Array[] | null = r.channels;
  let pcm: Pcm | null = null;
  return {
    name: r.name,
    get pcm() {
      if (raw) { pcm = { channels: raw.map(toFloat32), length: raw[0].length }; raw = null; }
      return pcm!;
    },
    offset: r.offset, volume: r.volume, ...(r.text !== undefined ? { text: r.text } : {}),
  };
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

/**
 * ほかの窓も、同じ置き場を使っているか。動きの一覧は窓ごとに持つので、こちらの一覧に無い動きが、あちらでは生きていることがある。
 * 自分も until まで「使っている」の印（共有の錠）を持つ。窓が落ちれば、印も外れる。調べられなければ、使っている事にする。
 */
function sharedWithOthers(until: Promise<void>): Promise<boolean> {
  const locks = typeof navigator !== 'undefined' && 'locks' in navigator ? navigator.locks : null;
  if (!locks) return Promise.resolve(false);
  return new Promise((res) => {
    locks.request(DB, { mode: 'shared' }, async () => {
      const { held = [] } = await locks.query();
      res(held.filter((l) => l.name === DB).length > 1);
      await until;
    }).catch(() => res(true));
  });
}

/** 置いてある 1 本（at = 最後に触った時刻）。 */
interface Entry { at: number; guide: RigGuide }

export function createGuideStore(o: {
  backend?: GuideBackend | null;
  /** 読み込みの時に、もう無い動きの音を捨てる。 */
  exists?(motionId: string): boolean;
  /** true になる約束を渡すと、その読み込みでは捨てない（前回の控えの続きを開くと、一覧に無い動きが同じ id で戻るため）。 */
  hold?: Promise<boolean>;
  /** 今開いている動き（上限を超えても、この音は捨てない）。 */
  current?(): string | null;
  /** 入れた音を保存できなかった。続けて失敗しても 1 回だけ（次に保存できたら、また知らせる）。 */
  onFail?(): void;
} = {}): RigGuideStore & { readonly ready: Promise<void>; dispose(): void } {
  const backend = o.backend === undefined ? idbBackend() : o.backend;
  const items = new Map<string, Entry>();
  const subs = new Set<(motionId: string) => void>();
  /** 読み込みが終わる前に画面で触った id（保存してある古い物で上書きしない）。 */
  const touched = new Set<string>();
  let loaded = false;
  let lastAt = 0;
  let disposed = false;
  let close = (): void => {};
  const closed = new Promise<void>((res) => { close = res; });
  const shared = o.backend === undefined && backend ? sharedWithOthers(closed) : Promise.resolve(false);
  const emit = (id: string): void => { for (const cb of [...subs]) cb(id); };
  /** 同じ ms に続けて触っても、順が分かるようにする。 */
  const stamp = (): number => { lastAt = Math.max(Date.now(), lastAt + 1); return lastAt; };
  /**
   * 書き込みは頼んだ順に 1 つずつ。同じ id は、待つ間は 1 回だけ並べて、順番が来た時の中身を書く。書いたばかりの物は、少し間をあける
   * （ずらす・音量を引く間は毎コマ set が来る。毎回書くと、20 秒の音を 2 秒引くだけで 250 MB を書き、長い音では何秒も遅れる）。
   * 失敗しても画面の中の物はそのまま。
   */
  let queue: Promise<void> = Promise.resolve();
  const waiting = new Set<string>();
  /** 音を書き終えた時刻（時計を直しても狂わないように performance.now）。 */
  const wrote = new Map<string, number>();
  let failed = false;
  const line = (id: string): void => { queue = queue.then(() => write(id)).catch(() => {}); };
  const write = async (id: string): Promise<void> => {
    const e = items.get(id);
    const rest = e ? (wrote.get(id) ?? -REST_MS) + REST_MS - performance.now() : 0; // 消すのは待たない
    if (rest > 0) { setTimeout(() => line(id), rest); return; } // ほかの音に順番を譲って、後で並び直す
    waiting.delete(id);
    if (!e) { await backend?.remove(id); return; }
    try {
      if (!backend) throw new Error('置き場がありません');
      await backend.put(packGuide(id, e.guide, e.at));
      failed = false;
    } catch {
      if (!failed) { failed = true; o.onFail?.(); }
    }
    wrote.set(id, performance.now());
  };
  const save = (id: string): void => {
    if (waiting.has(id)) return;
    waiting.add(id);
    line(id);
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
    const hold = await Promise.all([o.hold ?? false, shared]).then((x) => x.some(Boolean), () => true);
    const added: string[] = [];
    for (const v of all) {
      const r = readRecord(v);
      if (!r || touched.has(r.id)) continue; // 読めない記録は、使わないだけで消さない
      if (!hold && o.exists && !o.exists(r.id)) { save(r.id); continue; }
      items.set(r.id, { at: r.at, guide: guideOf(r) });
      lastAt = Math.max(lastAt, r.at);
      added.push(r.id);
    }
    trim();
    for (const id of added) if (items.has(id)) emit(id);
  }

  const get = (id: string): RigGuide | null => items.get(id)?.guide ?? null;

  function assign(id: string, guide: RigGuide | null): void {
    if (!loaded) touched.add(id);
    const g = guide ? cleanGuide(guide) : null;
    if (!g) {
      const had = items.delete(id);
      save(id);
      if (had) emit(id);
      return;
    }
    items.set(id, { at: stamp(), guide: g });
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
      if (loaded || items.has(from)) copyNow(from, to);
      else void ready.then(() => { if (!disposed && !touched.has(to)) copyNow(from, to); });
    },
    subscribe(cb) { subs.add(cb); return () => { subs.delete(cb); }; },
    dispose() { disposed = true; subs.clear(); close(); },
  };
}
