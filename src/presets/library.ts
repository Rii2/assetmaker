// 名前付きプリセットの置き場（localStorage 互換の getItem / setItem だけに依存）。契約 §3.1。
// 05 のパレット（src/color/library.ts）・09 の手順（src/batch/library.ts）の書き方に合わせる。
// 壊れた保存値（null・数・配列・型違い）は「空」として読み、アプリを止めない。

export const PRESET_LIMIT = 30;
export const PRESET_NAME_MAX = 16;
const VERSION = 1;

export interface PresetEntry<T> {
  id: string;
  name: string;
  value: T;
  savedAt: number;
}
/** 消した物。index は消す前の位置（新しい順の一覧での）。 */
export type RemovedPreset<T> = PresetEntry<T> & { index: number };

export type ImportError = 'invalid' | 'version' | 'place';
export interface ImportResult {
  added: number;
  skipped: number;
  /** 読まなかった理由（ファイル全体）。個々の項目が壊れているだけなら null で skipped に数える。 */
  error: ImportError | null;
}

export interface SettingsLibrary<T> {
  /** 新しい順。 */
  list(): PresetEntry<T>[];
  /** 同じ名前（前後の空白を除いて同じ）は上書き。新しい名前が上限を超えるときは Error。 */
  save(name: string, value: T): { entry: PresetEntry<T>; replaced: boolean };
  remove(id: string): RemovedPreset<T> | null;
  /** 消した物を元の位置へ。同じ id が在る・上限に達しているときは false。 */
  restore(entry: RemovedPreset<T>): boolean;
  exportJson(): string;
  importJson(text: string): ImportResult;
}

export interface LibraryOptions<T> {
  key: string;
  sanitize(raw: unknown): T | null;
  storage?: Pick<Storage, 'getItem' | 'setItem'> | null;
}

/** 前後の空白を除いて 16 字（コードポイント）まで。空なら ''。 */
export function cleanPresetName(name: unknown): string {
  if (typeof name !== 'string') return '';
  return [...name.trim()].slice(0, PRESET_NAME_MAX).join('').trim();
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

export function createSettingsLibrary<T>(opts: LibraryOptions<T>): SettingsLibrary<T> {
  const { key, sanitize } = opts;
  const storage = (): Pick<Storage, 'getItem' | 'setItem'> | null => {
    if (opts.storage !== undefined) return opts.storage;
    try { return typeof localStorage === 'undefined' ? null : localStorage; } catch { return null; }
  };
  let counter = 0;
  const newId = () => `${Date.now().toString(36)}-${(counter++).toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

  /** 保存されている項目を読む（新しい順）。読めない項目は捨てる。 */
  function parseItems(raw: unknown): PresetEntry<T>[] {
    const items = isObj(raw) && raw.v === VERSION && Array.isArray(raw.items) ? raw.items : [];
    const out: PresetEntry<T>[] = [];
    const ids = new Set<string>();
    const names = new Set<string>();
    for (const e of items) {
      if (!isObj(e)) continue;
      const name = cleanPresetName(e.name);
      const value = sanitize(e.value);
      if (typeof e.id !== 'string' || !e.id || !name || value === null) continue;
      if (ids.has(e.id) || names.has(name)) continue; // 同じ id・同じ名前は先の 1 件だけ
      ids.add(e.id);
      names.add(name);
      out.push({ id: e.id, name, value, savedAt: typeof e.savedAt === 'number' && Number.isFinite(e.savedAt) ? e.savedAt : 0 });
      if (out.length >= PRESET_LIMIT) break;
    }
    return out;
  }
  const load = (): PresetEntry<T>[] => {
    try {
      const s = storage()?.getItem(key);
      return s ? parseItems(JSON.parse(s)) : [];
    } catch {
      return [];
    }
  };
  const store = (items: PresetEntry<T>[]) => {
    try {
      const st = storage();
      if (!st) throw new Error('no storage');
      st.setItem(key, JSON.stringify({ v: VERSION, items }));
    } catch {
      throw new Error('プリセットを保存できませんでした（ブラウザの保存容量がいっぱいです）');
    }
  };
  const limitError = () => new Error(`プリセットは ${PRESET_LIMIT} 件までです。いらない物を消してください`);

  return {
    list: load,
    save(rawName, rawValue) {
      const name = cleanPresetName(rawName);
      if (!name) throw new Error('名前を入れてください');
      const value = sanitize(rawValue);
      if (value === null) throw new Error('設定を保存できませんでした');
      const items = load();
      const i = items.findIndex((x) => x.name === name);
      if (i < 0 && items.length >= PRESET_LIMIT) throw limitError();
      const entry: PresetEntry<T> = { id: i >= 0 ? items[i].id : newId(), name, value, savedAt: Date.now() };
      if (i >= 0) items.splice(i, 1);
      items.unshift(entry);
      store(items);
      return { entry, replaced: i >= 0 };
    },
    remove(id) {
      const items = load();
      const index = items.findIndex((x) => x.id === id);
      if (index < 0) return null;
      const [gone] = items.splice(index, 1);
      store(items);
      return { ...gone, index };
    },
    restore(e) {
      const items = load();
      if (items.length >= PRESET_LIMIT || items.some((x) => x.id === e.id || x.name === e.name)) return false;
      const value = sanitize(e.value);
      if (value === null) return false;
      items.splice(Math.max(0, Math.min(items.length, e.index)), 0, { id: e.id, name: e.name, value, savedAt: e.savedAt });
      store(items);
      return true;
    },
    exportJson() {
      return JSON.stringify({ v: VERSION, place: key, items: load() }, null, 2);
    },
    importJson(text) {
      let raw: unknown;
      try { raw = JSON.parse(text); } catch { return { added: 0, skipped: 0, error: 'invalid' }; }
      if (!isObj(raw) || !Array.isArray(raw.items)) return { added: 0, skipped: 0, error: 'invalid' };
      const count = raw.items.length;
      if (raw.v !== VERSION) return { added: 0, skipped: count, error: 'version' };
      if (raw.place !== key) return { added: 0, skipped: count, error: 'place' };
      const items = load();
      const names = new Set(items.map((x) => x.name));
      let added = 0;
      const incoming: PresetEntry<T>[] = [];
      for (const e of raw.items) {
        if (!isObj(e)) continue;
        const name = cleanPresetName(e.name);
        const value = sanitize(e.value);
        if (!name || value === null || names.has(name) || items.length + incoming.length >= PRESET_LIMIT) continue;
        names.add(name);
        incoming.push({ id: newId(), name, value, savedAt: typeof e.savedAt === 'number' && Number.isFinite(e.savedAt) ? e.savedAt : Date.now() });
        added++;
      }
      if (added) store([...incoming, ...items]); // 読んだ物は新しい順の先頭にまとめて入れる（ファイルの順のまま）
      return { added, skipped: count - added, error: null };
    },
  };
}
