// 動きに敷く音（ガイド）の置き場。自分の動きの id ごとに 1 本。仕様 docs/assetmaker/pro-ui-spec.md §1.2。
// ブラウザ（IndexedDB `assetmaker.rig.guide`）に覚える。音は Int16 で持ち、使う時に Float32 に戻す。
// 置き場が無い・壊れている・一杯の時も、画面の中ではそのまま使える（保存だけができない。onFail で知らせる）。
import type { Pcm } from '../scene/mix.ts';
import { AUDIO_RATE } from '../scene/types.ts';
import type { MotionSound } from './types.ts';
import type { RigGuide, RigGuideStore } from './ui-types.ts';

export interface StoredGuide { id: string; name: string; rate: 48000; channels: Int16Array[]; offset: number; volume: number; text?: string; at: number }
/** get = 1 本だけ読む（無ければ undefined。省略した時は all から探す）。 */
export interface GuideBackend { all(): Promise<StoredGuide[]>; get?(id: string): Promise<StoredGuide | undefined>; put(g: StoredGuide): Promise<void>; remove(id: string): Promise<void> }
export const GUIDE_MAX_SECONDS = 60;
/** 1 本の長さの上限（標本・1 チャンネル分）。 */
export const GUIDE_MAX_LENGTH = GUIDE_MAX_SECONDS * AUDIO_RATE;
/** 敷いてある、違う音の合計の上限（標本・全部のチャンネル）。60 秒・2 本 × 40。同じ音を指す物は、何個在っても 1 つ。 */
export const GUIDE_MAX_SAMPLES = GUIDE_MAX_LENGTH * 2 * 40;
const OFFSET_MIN = -60;
const OFFSET_MAX = 20;
/** 同じ音を続けて書く時の間（ms）。 */
const REST_MS = 300;

const within = (v: number, lo: number, hi: number, fallback: number): number => (Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : fallback);

/**
 * 1 つの音。置き場・包みから来た物は Int16 のまま持ち、使う時に Float32 へ戻す（一覧の印のように、有る無しだけを見る所で全部を戻すと、40 本で 900 MB になる）。
 * 複製・ずらした物は、同じ Sound を指す。
 */
interface Sound { raw: Int16Array[] | null; pcm: Pcm | null; readonly samples: number }
const soundOfGuide = new WeakMap<RigGuide, Sound>();
const soundOfPcm = new WeakMap<Pcm, Sound>();
/** 1 本目の Int16 → 音（同じ配列で渡された物を、1 つにまとめる）。 */
const soundOfRaw = new WeakMap<Int16Array, Sound>();
function rawSound(raw: Int16Array[]): Sound {
  const have = soundOfRaw.get(raw[0]);
  if (have && have.samples === raw.length * raw[0].length) return have;
  const s: Sound = { raw, pcm: null, samples: raw.length * raw[0].length };
  soundOfRaw.set(raw[0], s);
  return s;
}
function pcmOf(s: Sound): Pcm {
  if (!s.pcm) { s.pcm = { channels: s.raw!.map(toFloat32), length: s.raw![0].length }; s.raw = null; soundOfPcm.set(s.pcm, s); }
  return s.pcm;
}
function soundOf(g: RigGuide): Sound {
  const own = soundOfGuide.get(g);
  if (own) return own;
  let s = soundOfPcm.get(g.pcm);
  if (!s) { s = { raw: null, pcm: g.pcm, samples: g.pcm.channels.length * g.pcm.length }; soundOfPcm.set(g.pcm, s); }
  return s;
}
const int16Of = (s: Sound): Int16Array[] => s.raw ?? s.pcm!.channels.map((c) => toInt16(c, s.pcm!.length));

/** 2 本まで・60 秒まで・offset と volume を範囲に収める。音が無ければ null。 */
function cleanGuide(g: RigGuide): RigGuide | null {
  const own = soundOfGuide.get(g);
  if (own) return guideOf(own, g); // もう収めてある
  const src = g.pcm.channels.slice(0, 2);
  const length = Math.min(GUIDE_MAX_LENGTH, g.pcm.length, ...src.map((c) => c.length));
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
    id, name: g.name, rate: AUDIO_RATE, channels: c ? int16Of(soundOf(c)) : [],
    offset: c?.offset ?? 0, volume: c?.volume ?? 1, ...(g.text !== undefined ? { text: g.text } : {}), at,
  };
}

/** 記録の形を確かめて、上限に収める（音はまだ Int16 のまま）。壊れた物は null。.amchar の音を読む側（package.ts）も使う。 */
export function readRecord(v: unknown): StoredGuide | null {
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
    id, name, rate: AUDIO_RATE, channels: length > GUIDE_MAX_LENGTH ? channels.map((c) => c.slice(0, GUIDE_MAX_LENGTH)) : channels,
    offset: within(offset, OFFSET_MIN, OFFSET_MAX, 0), volume: within(volume, 0, 1, 1), ...(typeof text === 'string' ? { text } : {}), at,
  };
}

/** 音 1 つと、ずれ・音量などから作る 1 本。音は、初めて使う時に Float32 へ戻す。 */
function guideOf(s: Sound, r: Pick<RigGuide, 'name' | 'offset' | 'volume' | 'text'>): RigGuide {
  const g: RigGuide = {
    name: r.name,
    get pcm() { return pcmOf(s); },
    offset: r.offset, volume: r.volume, ...(r.text !== undefined ? { text: r.text } : {}),
  };
  soundOfGuide.set(g, s);
  return g;
}

export function unpackGuide(v: unknown): { id: string; guide: RigGuide; at: number } | null {
  const r = readRecord(v);
  return r ? { id: r.id, guide: guideOf(rawSound(r.channels), r), at: r.at } : null;
}

function sameRaw(a: Int16Array[], b: Int16Array[]): boolean {
  if (a.length !== b.length || a[0].length !== b[0].length) return false;
  for (let k = 0; k < a.length; k++) for (let i = 0, x = a[k], y = b[k]; i < x.length; i++) if (x[i] !== y[i]) return false;
  return true;
}

const DB = 'assetmaker.rig.guide';
const STORE = 'guide';

/**
 * IndexedDB の置き場。使えない環境では null。開いた口は持ち続け、書く時は待たずに始めてすぐ確定する
 * （書くたびに開くと、閉じる・読み直す途中では開き終わる前にページが終わり、最後の値が残らない）。
 */
function idbBackend(): GuideBackend | null {
  if (typeof indexedDB === 'undefined') return null;
  let db: IDBDatabase | null = null;
  const open = (): Promise<IDBDatabase> => new Promise((res, rej) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => { r.result.createObjectStore(STORE, { keyPath: 'id' }); };
    r.onsuccess = () => {
      const d = r.result;
      if (db) { d.close(); res(db); return; } // 続けて開いた分は使わない
      // 消される・作り直される時は手放す（次に使う時に開き直す）
      d.onversionchange = () => { d.close(); if (db === d) db = null; };
      d.onclose = () => { if (db === d) db = null; };
      db = d;
      res(d);
    };
    r.onerror = () => rej(r.error); r.onblocked = () => rej(new Error('blocked'));
  });
  const run = <T>(d: IDBDatabase, mode: IDBTransactionMode, f: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> => new Promise<T>((res, rej) => {
    const t = d.transaction(STORE, mode); const r = f(t.objectStore(STORE));
    t.oncomplete = () => res(r.result); t.onerror = () => rej(t.error ?? r.error); t.onabort = () => rej(t.error ?? r.error ?? new Error('abort'));
    if (mode === 'readwrite') t.commit?.();
  });
  const tx = <T>(mode: IDBTransactionMode, f: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> => (db ? run(db, mode, f) : open().then((d) => run(d, mode, f)));
  return {
    all: () => tx<StoredGuide[]>('readonly', (s) => s.getAll() as IDBRequest<StoredGuide[]>),
    get: (id) => tx<StoredGuide | undefined>('readonly', (s) => s.get(id) as IDBRequest<StoredGuide | undefined>),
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

/** 画面が隠れる・閉じる知らせの出どころ（win = pagehide・doc = visibilitychange）と、控えの置き場（localStorage の形・無くても良い）。 */
export interface GuidePage { win: EventTarget; doc: EventTarget & { readonly visibilityState: string }; notes?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null }

/**
 * 隠れる時の、ずれと音量の控え。大きい音は IndexedDB へ書き切る前にページが終わる（読み直しで残らない）ので、この 2 つだけはその場で書ける所にも置き、
 * 次の読み込みで当てる。since = 置き場の記録がこの時刻以後なら、同じ音。at = 控えた値の時刻（記録の方が新しければ使わない）。
 */
const NOTES = 'assetmaker.rig.guide.last';
interface Note { since: number; at: number; offset: number; volume: number }
function readNotes(store: GuidePage['notes']): Record<string, Note> {
  try {
    const v: unknown = JSON.parse(store?.getItem(NOTES) ?? '{}');
    return typeof v === 'object' && v !== null ? v as Record<string, Note> : {};
  } catch { return {}; }
}

/** 本物の窓。無い環境では null。 */
function realPage(): GuidePage | null {
  if (typeof window === 'undefined' || typeof document === 'undefined') return null;
  let notes: Storage | null = null;
  try { notes = window.localStorage; } catch { /* 使えなければ控えない */ }
  return { win: window, doc: document, notes };
}

/** 窓どうしの合図（BroadcastChannel の形。送った窓には届かない）。 */
export interface GuideChannel { postMessage(id: string): void; onmessage: ((e: MessageEvent) => void) | null; close(): void }

/** 置いてある 1 本（at = 最後に触った時刻）。 */
interface Entry { at: number; guide: RigGuide; sound: Sound }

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
  /** まだ在る動きの音を、いっぱいになったので捨てた（もう無い動きの音は、黙って捨てる）。 */
  onDrop?(motionIds: readonly string[]): void;
  /** 省略した時は本物の窓（窓の無い環境では何も聞かない）。 */
  page?: GuidePage | null;
  /** ほかの窓との合図（置き場へ書き終えた・消し終えた id を送り合う）。省略した時は、置き場も省略した時だけ本物を使う。 */
  channel?: GuideChannel | null;
} = {}): RigGuideStore & {
  readonly ready: Promise<void>;
  /** 動きに敷いた音を、.amchar に入れる形で返す（Int16 のまま・同じ音は同じ配列・音の無い動きは飛ばす）。 */
  sounds(motionIds: readonly string[]): MotionSound[];
  /** .amchar に入っていた音を敷く（motion = 敷く先の動き）。上限は、全部を敷いた後に 1 回だけ見る。 */
  lay(list: readonly MotionSound[]): void;
  /** 置き場の今の音を読み直して載せる（ほかの窓が敷いた・直した・消した分）。この窓で触った音は替えない。 */
  load(motionIds: readonly string[]): Promise<void>;
  dispose(): void;
} {
  const backend = o.backend === undefined ? idbBackend() : o.backend;
  const items = new Map<string, Entry>();
  const subs = new Set<(motionId: string) => void>();
  /** この窓で触った id（読み込みの途中でも後でも、置き場の物で上書きしない）。 */
  const touched = new Set<string>();
  let loaded = false;
  let lastAt = 0;
  let disposed = false;
  let close = (): void => {};
  const closed = new Promise<void>((res) => { close = res; });
  const shared = o.backend === undefined && backend ? sharedWithOthers(closed) : Promise.resolve(false);
  const channel: GuideChannel | null = o.channel !== undefined ? o.channel : o.backend === undefined && backend && typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel(DB) : null;
  const emit = (id: string): void => { for (const cb of [...subs]) cb(id); };
  /** 同じ ms に続けて触っても、順が分かるようにする。 */
  const stamp = (): number => { lastAt = Math.max(Date.now(), lastAt + 1); return lastAt; };
  /**
   * 書き込みは頼んだ順に 1 つずつ。同じ id は、待つ間は 1 回だけ並べて、順番が来た時の中身を書く。書いたばかりの物は、少し間をあける
   * （ずらす・音量を引く間は毎コマ set が来る。毎回書くと、20 秒の音を 2 秒引くだけで 250 MB を書き、長い音では何秒も遅れる）。
   * 失敗しても画面の中の物はそのまま。画面が隠れる・閉じる時は、間を待たずに書く（待つと、最後の値が残らない）。
   * 音の差し替えと消すのは、続けて来ないので間をあけない（閉じる知らせを受けてから書き始めても、書き切れない）。
   */
  let queue: Promise<void> = Promise.resolve();
  const waiting = new Set<string>();
  /** 最後に書いた音と、書き終えた時刻（時計を直しても狂わないように performance.now）。書けなかった時も覚える（一杯の時に、引く間の毎コマ試さない）。 */
  const wrote = new Map<string, { sound: Sound; at: number }>();
  let failed = false;
  /** 間をあけるために待っている書き込み。 */
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  /** 次の 1 回は、間をあけない。 */
  const urgent = new Set<string>();
  /** 置き場に在ると分かっている音（since = その音を初めて書いた時刻）。 */
  const stored = new Map<string, { guide: RigGuide; sound: Sound; since: number }>();
  /** 今書いている id。 */
  let writing: string | null = null;
  const page = o.page !== undefined ? o.page : realPage();
  const line = (id: string): void => { queue = queue.then(() => write(id)).catch(() => {}); };
  /** あと何 ms 間をあけるか。書いたばかりの音のまま、ずれや音量だけが変わった時だけ。 */
  const restOf = (id: string): number => {
    const e = items.get(id);
    const last = wrote.get(id);
    return e && last && last.sound === e.sound && !urgent.has(id) ? last.at + REST_MS - performance.now() : 0;
  };
  const write = async (id: string): Promise<void> => {
    const e = items.get(id);
    const rest = restOf(id);
    if (rest > 0) { timers.set(id, setTimeout(() => { timers.delete(id); line(id); }, rest)); return; } // ほかの音に順番を譲って、後で並び直す
    waiting.delete(id);
    urgent.delete(id);
    if (!e) { wrote.delete(id); stored.delete(id); await backend?.remove(id); channel?.postMessage(id); return; } // 消した音を持ち続けない
    try {
      if (!backend) throw new Error('置き場がありません');
      writing = id;
      await backend.put(packGuide(id, e.guide, e.at));
      channel?.postMessage(id); // 動きの一覧の合図（storage）は、音を書き終える前に届く。書き終えてから、こちらで知らせる
      failed = false;
      const before = stored.get(id);
      stored.set(id, { guide: e.guide, sound: e.sound, since: before && before.sound === e.sound ? before.since : e.at });
    } catch {
      if (!failed) { failed = true; o.onFail?.(); }
    }
    writing = null;
    wrote.set(id, { sound: e.sound, at: performance.now() });
  };
  const save = (id: string): void => {
    const timer = timers.get(id);
    if (timer !== undefined && restOf(id) <= 0) { clearTimeout(timer); timers.delete(id); line(id); } // 間をあけて待っている所へ、音の差し替え・消すのが来た
    if (waiting.has(id)) return;
    waiting.add(id);
    line(id);
  };
  /** まだ書き終えていない物のうち、置き場の音のままの物（ずれ・音量だけが違う）を控える。待たずに書ける。 */
  const note = (): void => {
    if (!page?.notes) return;
    const notes = readNotes(page.notes);
    let added = false;
    for (const id of new Set(writing === null ? waiting : [...waiting, writing])) {
      const e = items.get(id);
      const s = stored.get(id);
      if (!e || !s || s.sound !== e.sound || s.guide.name !== e.guide.name || s.guide.text !== e.guide.text) continue;
      notes[id] = { since: s.since, at: e.at, offset: e.guide.offset, volume: e.guide.volume };
      added = true;
    }
    if (added) try { page.notes.setItem(NOTES, JSON.stringify(notes)); } catch { /* 一杯なら控えない */ }
  };
  /** 待っている書き込みを、間をあけずに始める（書いている途中の物があれば、そのすぐ後に）。 */
  const hurry = (): void => {
    note();
    for (const id of waiting) urgent.add(id);
    for (const [id, timer] of timers) { clearTimeout(timer); line(id); }
    timers.clear();
  };
  const onHide = (): void => { if (page?.doc.visibilityState === 'hidden') hurry(); };
  page?.win.addEventListener('pagehide', hurry);
  page?.doc.addEventListener('visibilitychange', onHide);

  /**
   * 違う音の合計が上限を超えたら捨てる。同じ音を敷いた動きは、まとめて 1 つ。もう無い動きの音（元に戻せるように残していた物）から先に、
   * 次に、最後に触ったのが古い物から。今入れた物（now）と開いている動きの物は残す。
   */
  function trim(now: readonly string[] = []): void {
    let total = 0;
    for (const s of new Set([...items.values()].map((e) => e.sound))) total += s.samples;
    if (total <= GUIDE_MAX_SAMPLES) return;
    const keep = new Set([...now, o.current?.()]);
    const groups = new Map<Sound, { ids: string[]; alive: string[]; at: number; keep: boolean }>();
    for (const [id, e] of items) {
      let g = groups.get(e.sound);
      if (!g) groups.set(e.sound, g = { ids: [], alive: [], at: 0, keep: false });
      g.ids.push(id);
      if (o.exists?.(id) ?? true) g.alive.push(id);
      g.at = Math.max(g.at, e.at);
      g.keep ||= keep.has(id);
    }
    const lost: string[] = [];
    for (const [sound, g] of [...groups].filter(([, g]) => !g.keep).sort(([, a], [, b]) => Number(a.alive.length > 0) - Number(b.alive.length > 0) || a.at - b.at)) {
      if (total <= GUIDE_MAX_SAMPLES) break;
      total -= sound.samples;
      lost.push(...g.alive);
      for (const id of g.ids) {
        items.delete(id);
        save(id);
        emit(id);
      }
    }
    if (lost.length) o.onDrop?.(lost);
  }

  async function loadAll(): Promise<void> {
    if (!backend) return;
    const all = await backend.all();
    const hold = await Promise.all([o.hold ?? false, shared]).then((x) => x.some(Boolean), () => true);
    const added: string[] = [];
    /** 複製した動きの音は、置き場では別の記録になっている。同じ中身なら 1 つにまとめ直す（大きさごとに見る）。 */
    const met = new Map<number, Sound[]>();
    const oneSound = (raw: Int16Array[]): Sound => {
      const s = rawSound(raw);
      const list = met.get(s.samples) ?? [];
      met.set(s.samples, list);
      const same = list.find((x) => x.raw && sameRaw(x.raw, raw));
      if (!same) list.push(s);
      return same ?? s;
    };
    const notes = readNotes(page?.notes);
    try { page?.notes?.removeItem(NOTES); } catch { /* 残っても、古い控えは使わない */ }
    for (const v of all) {
      let r = readRecord(v);
      if (!r || touched.has(r.id)) continue; // 読めない記録は、使わないだけで消さない
      if (!hold && o.exists && !o.exists(r.id)) { save(r.id); continue; }
      const since = r.at;
      const n = notes[r.id];
      const newer = !!n && n.since <= r.at && r.at < n.at && Number.isFinite(n.offset) && Number.isFinite(n.volume);
      if (newer) r = { ...r, at: n.at, offset: within(n.offset, OFFSET_MIN, OFFSET_MAX, 0), volume: within(n.volume, 0, 1, 1) };
      const sound = oneSound(r.channels);
      const guide = guideOf(sound, r);
      items.set(r.id, { at: r.at, guide, sound });
      stored.set(r.id, { guide, sound, since });
      if (newer) save(r.id); // 置き場にも書き直す
      lastAt = Math.max(lastAt, r.at);
      added.push(r.id);
    }
    trim();
    for (const id of added) if (items.has(id)) emit(id);
  }

  /** ほかの窓が敷いた・直した・消した分を、置き場から読み直す（こちらからは書かない）。 */
  async function load(ids: readonly string[]): Promise<void> {
    await ready;
    if (!backend) return;
    const read = async (id: string): Promise<StoredGuide | undefined> => (backend.get ? backend.get(id) : (await backend.all()).find((g) => g.id === id));
    for (const id of ids) {
      if (touched.has(id)) continue;
      const v = await read(id);
      if (disposed || touched.has(id)) continue; // 待つ間に、この窓で触った
      const had = items.get(id);
      const r = readRecord(v);
      if (!r) {
        if (v === undefined && had) { items.delete(id); stored.delete(id); emit(id); }
        continue;
      }
      if (had?.at === r.at) continue;
      // もう在る音（ずれだけを直した・複製した）なら、同じ物を指す
      const n = r.channels.length * r.channels[0].length;
      const same = [...new Set([...items.values()].map((e) => e.sound))].find((s) => s.samples === n && sameRaw(int16Of(s), r.channels));
      const sound = same ?? rawSound(r.channels);
      const guide = guideOf(sound, r);
      items.set(id, { at: r.at, guide, sound });
      stored.set(id, { guide, sound, since: r.at });
      lastAt = Math.max(lastAt, r.at);
      trim([id]);
      emit(id);
    }
  }
  if (channel) channel.onmessage = (e) => { if (typeof e.data === 'string') void load([e.data]).catch(() => {}); };

  const get = (id: string): RigGuide | null => items.get(id)?.guide ?? null;

  function assign(id: string, guide: RigGuide | null): void {
    touched.add(id);
    const g = guide ? cleanGuide(guide) : null;
    if (!g) {
      const had = items.delete(id);
      save(id);
      if (had) emit(id);
      return;
    }
    items.set(id, { at: stamp(), guide: g, sound: soundOf(g) });
    save(id);
    trim([id]);
    emit(id);
  }

  const copyNow = (from: string, to: string): void => { const g = get(from); if (g) assign(to, g); };

  const ready = loadAll().catch(() => {}).then(() => { loaded = true; });

  return {
    ready,
    get,
    set(id, guide) { if (!disposed) assign(id, guide); },
    copy(from, to) {
      if (disposed) return;
      if (loaded || items.has(from)) copyNow(from, to);
      else void ready.then(() => { if (!disposed && !touched.has(to)) copyNow(from, to); });
    },
    sounds(ids) {
      const made = new Map<Sound, Int16Array[]>();
      return ids.flatMap((id) => {
        const e = items.get(id);
        if (!e) return [];
        const channels = made.get(e.sound) ?? int16Of(e.sound);
        made.set(e.sound, channels);
        const { name, offset, volume, text } = e.guide;
        return [{ motion: id, name, channels, offset, volume, ...(text !== undefined ? { text } : {}) }];
      });
    },
    lay(list) {
      if (disposed || list.length === 0) return;
      for (const m of list) {
        touched.add(m.motion);
        const sound = rawSound(m.channels);
        items.set(m.motion, { at: stamp(), guide: guideOf(sound, m), sound });
        save(m.motion);
      }
      trim(list.map((m) => m.motion));
      for (const m of list) emit(m.motion);
    },
    load,
    subscribe(cb) { subs.add(cb); return () => { subs.delete(cb); }; },
    dispose() {
      disposed = true; subs.clear(); close(); if (channel) channel.onmessage = null;
      page?.win.removeEventListener('pagehide', hurry);
      page?.doc.removeEventListener('visibilitychange', onHide);
      hurry(); // 待っているタイマーを外す。最後の値は捨てずに、ここで書く
    },
  };
}
