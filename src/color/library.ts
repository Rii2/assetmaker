// 保存したパレットの置き場（localStorage 互換の getItem / setItem だけに依存）。契約 §3.4。
import { normalizeHex } from './palette-io.ts';
import type { SavedPalette } from './types.ts';

const LIMIT = 50;

export interface PaletteLibrary {
  /** 新しい順。 */
  list(): SavedPalette[];
  /** 同じ名前があれば「名前 2」。 */
  save(name: string, colors: string[]): SavedPalette;
  rename(id: string, name: string): void;
  remove(id: string): void;
}

function sanitize(raw: unknown): SavedPalette[] {
  if (!Array.isArray(raw)) return [];
  const out: SavedPalette[] = [];
  const ids = new Set<string>();
  for (const e of raw) {
    if (!e || typeof e !== 'object') continue;
    const { id, name, colors, createdAt } = e as Record<string, unknown>;
    if (typeof id !== 'string' || typeof name !== 'string' || !Array.isArray(colors) || typeof createdAt !== 'number') continue;
    const cs = colors.map((c) => (typeof c === 'string' ? normalizeHex(c) : null));
    if (cs.length < 1 || cs.length > 256 || cs.some((c) => c === null)) continue;
    if (ids.has(id)) continue; // 同じ id は先の 1 件だけ（改名・削除が取り違えないように）
    ids.add(id);
    out.push({ id, name: name.trim().slice(0, 60) || 'パレット', colors: cs as string[], createdAt });
  }
  return out;
}

export function createPaletteLibrary(storage: Pick<Storage, 'getItem' | 'setItem'>, key = 'assetmaker.palettes'): PaletteLibrary {
  let counter = 0;
  // 古い物が先（保存した順）。
  const load = (): SavedPalette[] => {
    try {
      const s = storage.getItem(key);
      if (!s) return [];
      return sanitize(JSON.parse(s));
    } catch {
      return [];
    }
  };
  const store = (items: SavedPalette[]) => {
    try {
      storage.setItem(key, JSON.stringify(items));
    } catch {
      throw new Error('パレットを保存できませんでした（ブラウザの保存容量がいっぱいです）');
    }
  };
  const uniqueName = (items: SavedPalette[], base: string, ignoreId?: string) => {
    const taken = new Set(items.filter((p) => p.id !== ignoreId).map((p) => p.name));
    if (!taken.has(base)) return base;
    for (let i = 2; ; i++) if (!taken.has(`${base} ${i}`)) return `${base} ${i}`;
  };
  const cleanName = (n: string) => n.trim().slice(0, 60) || 'パレット';
  return {
    list: () => load().reverse(),
    save(name, colors) {
      const cs = colors.map((c) => normalizeHex(c));
      if (cs.length < 2 || cs.length > 256 || cs.some((c) => c === null)) throw new Error('パレットの色が正しくありません（2〜256 色の #rrggbb）');
      const items = load();
      const p: SavedPalette = {
        id: `${Date.now().toString(36)}-${(counter++).toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
        name: uniqueName(items, cleanName(name)),
        colors: cs as string[],
        createdAt: Date.now(),
      };
      items.push(p);
      store(items.slice(-LIMIT));
      return p;
    },
    rename(id, name) {
      const items = load();
      const p = items.find((x) => x.id === id);
      if (!p) return;
      p.name = uniqueName(items, cleanName(name), id);
      store(items);
    },
    remove(id) {
      const items = load();
      const next = items.filter((x) => x.id !== id);
      if (next.length !== items.length) store(next);
    },
  };
}
