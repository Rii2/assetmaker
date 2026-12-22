// 作りかけの控え（この PC のブラウザの中だけ）。中身は .amscene と同じバイト列。
const DB = 'assetmaker.scene'; const STORE = 'draft'; /** 控えの置き場所。前回の続きを開くか捨てるまでは、別の所へ書く（黙って上書きしない）。 */
export const SLOTS = ['a', 'b', 'c'] as const;
export type DraftSlot = (typeof SLOTS)[number];
export interface Draft { name: string; at: number; bytes: Uint8Array }

function open(): Promise<IDBDatabase> {
  return new Promise((res, rej) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => { r.result.createObjectStore(STORE); };
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); r.onblocked = () => rej(new Error('blocked'));
  });
}
async function tx<T>(mode: IDBTransactionMode, f: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await open();
  try {
    return await new Promise<T>((res, rej) => { const t = db.transaction(STORE, mode); const r = f(t.objectStore(STORE)); t.oncomplete = () => res(r.result); t.onerror = () => rej(t.error); t.onabort = () => rej(t.error); });
  } finally { db.close(); }
}
export const saveDraft = (slot: DraftSlot, d: Draft): Promise<unknown> => tx('readwrite', (s) => s.put(d, slot));
export const clearDraft = (slot: DraftSlot): Promise<unknown> => tx('readwrite', (s) => s.delete(slot));
/** 残っている控え（新しい順）。使えない環境では空。 */
export async function loadDrafts(): Promise<{ slot: DraftSlot; draft: Draft }[]> {
  try {
    const out: { slot: DraftSlot; draft: Draft }[] = [];
    for (const slot of SLOTS) { const d = await tx<Draft | undefined>('readonly', (s) => s.get(slot) as IDBRequest<Draft | undefined>); if (d && d.bytes instanceof Uint8Array && typeof d.at === 'number') out.push({ slot, draft: d }); }
    return out.sort((a, b) => b.draft.at - a.draft.at);
  } catch { return []; }
}
