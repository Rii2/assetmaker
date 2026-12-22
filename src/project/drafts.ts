// 作りかけの控えの置き場（この PC のブラウザの中だけ・IndexedDB）。画面ごとに 1 つの DB を使う。
// 1 つの控え = 中身（'a'〜'c'）と、一覧に出すための小さい札（'a:info'〜）。札だけを読めば一覧を出せる（中身は数百 MB になることがある）。
// 中身は .amchar・.amscene・.amproj と同じバイト列。

export const SLOTS = ['a', 'b', 'c'] as const;
export type DraftSlot = (typeof SLOTS)[number];
export interface Draft { name: string; at: number; bytes: Uint8Array; meta?: unknown }
export interface DraftInfo { slot: DraftSlot; name: string; at: number; size: number; meta?: unknown }

export interface DraftBox {
  save(slot: DraftSlot, d: Draft): Promise<void>;
  clear(slot: DraftSlot): Promise<void>;
  /** 残っている控え（新しい順）。使えない環境では空。 */
  list(): Promise<DraftInfo[]>;
  read(slot: DraftSlot): Promise<Draft | null>;
  /** この控えをこのタブの物にする（閉じるまで・release まで）。別のタブが使っていれば false。 */
  claim(slot: DraftSlot): Promise<boolean>;
  release(slot: DraftSlot): void;
}

const STORE = 'draft';
const isDraft = (v: unknown): v is Draft => typeof v === 'object' && v !== null && (v as Draft).bytes instanceof Uint8Array && typeof (v as Draft).at === 'number';
const infoKey = (s: DraftSlot): string => `${s}:info`;

/** 置き場所が足りない（ブラウザの割り当てか、ディスクの空き）ための失敗か。 */
export function isFull(e: unknown): boolean {
  const n = typeof e === 'object' && e !== null ? String((e as { name?: unknown }).name ?? '') : '';
  return n === 'QuotaExceededError' || n === 'NS_ERROR_DOM_QUOTA_REACHED';
}

export function openDraftBox(db: string): DraftBox {
  const open = (): Promise<IDBDatabase> => new Promise((res, rej) => {
    const r = indexedDB.open(db, 1);
    r.onupgradeneeded = () => { r.result.createObjectStore(STORE); };
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); r.onblocked = () => rej(new Error('blocked'));
  });
  /** 1 回の書き込みで全部入るか、全部入らないか（途中で失敗したら、前の控えが残る）。 */
  const tx = async <T>(mode: IDBTransactionMode, f: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> => {
    const d = await open();
    try {
      return await new Promise<T>((res, rej) => {
        const t = d.transaction(STORE, mode); const r = f(t.objectStore(STORE));
        t.oncomplete = () => res(r.result); t.onerror = () => rej(t.error ?? r.error); t.onabort = () => rej(t.error ?? r.error ?? new Error('abort'));
      });
    } finally { d.close(); }
  };
  let asked = false;
  const held = new Map<DraftSlot, () => void>();
  /** 手放した錠は、少し遅れて外れる。外れる前に一覧を読むと「別のタブが使っている」に見えるので、待ってから読む。 */
  const locked = new Map<DraftSlot, Promise<unknown>>();
  const freed = async (): Promise<void> => { await Promise.allSettled([...locked].filter(([s]) => !held.has(s)).map(([, p]) => p)); };
  const locks = (): LockManager | null => (typeof navigator !== 'undefined' && 'locks' in navigator && navigator.locks ? navigator.locks : null);
  const read = async (slot: DraftSlot): Promise<Draft | null> => {
    const v = await tx<unknown>('readonly', (s) => s.get(slot));
    return isDraft(v) ? v : null;
  };
  /** ほかのタブが今使っている控えの名前。 */
  const busyElsewhere = async (): Promise<Set<string>> => {
    try { return new Set((await locks()?.query())?.held?.map((l) => l.name ?? '') ?? []); } catch { return new Set(); }
  };
  return {
    async save(slot, d) {
      if (!asked) { asked = true; void navigator.storage?.persist?.().catch(() => {}); } // 空きが減ったときに、ブラウザが控えを片付けにくくする
      const info: Omit<DraftInfo, 'slot'> = { name: d.name, at: d.at, size: d.bytes.length, ...(d.meta !== undefined ? { meta: d.meta } : {}) };
      await tx('readwrite', (s) => { s.put(info, infoKey(slot)); return s.put(d, slot); });
    },
    async clear(slot) { await tx('readwrite', (s) => { s.delete(infoKey(slot)); return s.delete(slot); }); },
    async list() {
      const out: DraftInfo[] = [];
      try {
        await freed();
        const busy = await busyElsewhere();
        for (const slot of SLOTS) {
          if (busy.has(`${db}/${slot}`) && !held.has(slot)) continue;
          const v = await tx<unknown>('readonly', (s) => s.get(infoKey(slot)));
          if (typeof v === 'object' && v !== null && typeof (v as DraftInfo).at === 'number') { out.push({ ...(v as DraftInfo), slot }); continue; }
          const d = await read(slot); // 札の無い、前の版の控え
          if (d) out.push({ slot, name: d.name, at: d.at, size: d.bytes.length, ...(d.meta !== undefined ? { meta: d.meta } : {}) });
        }
      } catch { /* 使えない環境 */ }
      return out.sort((a, b) => b.at - a.at);
    },
    read: (slot) => read(slot).catch(() => null),
    async claim(slot) {
      if (held.has(slot)) return true;
      const l = locks();
      if (!l) return true;
      await freed();
      return new Promise<boolean>((res) => {
        const p = l.request(`${db}/${slot}`, { ifAvailable: true }, (lock) => {
          if (!lock) { res(false); return undefined; }
          return new Promise<void>((done) => { held.set(slot, done); res(true); });
        }).catch(() => res(true));
        locked.set(slot, p);
      });
    },
    release(slot) { held.get(slot)?.(); held.delete(slot); },
  };
}
