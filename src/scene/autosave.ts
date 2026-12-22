// 作りかけの控え（この PC のブラウザの中だけ・1 つ）。中身は .amscene と同じバイト列。
const DB = 'assetmaker.scene'; const STORE = 'draft'; const KEY = 'last';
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
export const saveDraft = (d: Draft): Promise<unknown> => tx('readwrite', (s) => s.put(d, KEY));
export const clearDraft = (): Promise<unknown> => tx('readwrite', (s) => s.delete(KEY));
export async function loadDraft(): Promise<Draft | null> {
  try { const d = await tx<Draft | undefined>('readonly', (s) => s.get(KEY) as IDBRequest<Draft | undefined>); return d && d.bytes instanceof Uint8Array && typeof d.at === 'number' ? d : null; } catch { return null; }
}
