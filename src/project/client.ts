// 作品ファイルと控えの worker とのやりとり。最初の依頼で作り、落ちたら作り直す。渡した絵を覚えておき、2 回目からは番号だけ渡す。
import type { ProjectReply, ProjectRequest, CharacterTree } from './handler.ts';
import { createRefs, strip } from './refs.ts';
import { WorkError } from './work.ts';
import type { Work } from './work.ts';

type Progress = (done: number, total: number) => void;
export interface ProjectClient {
  packWork(owner: string, w: Work, onProgress?: Progress): Promise<Uint8Array>;
  /** onNotes = 大きすぎて入らなかった物の知らせ（在る時だけ呼ぶ）。 */
  packCharacter(owner: string, t: CharacterTree, onNotes?: (notes: string[]) => void): Promise<Uint8Array>;
  unpackWork(bytes: Uint8Array, onProgress?: Progress): Promise<{ work: Work; notes: string[] }>;
}
export interface WorkerLike { postMessage(m: ProjectRequest, transfer: Transferable[]): void; terminate(): void; onmessage: ((e: { data: ProjectReply }) => void) | null; onerror: ((e: unknown) => void) | null }

export function createProjectClient(make: () => WorkerLike = () => new Worker(new URL('./project-worker.ts', import.meta.url), { type: 'module' }) as unknown as WorkerLike): ProjectClient {
  const idOf = createRefs();
  let worker: WorkerLike | null = null;
  let seq = 0;
  const waiting = new Map<number, { res(r: ProjectReply): void; rej(e: unknown): void; onProgress?: Progress }>();
  /** owner ごとに、worker が覚えている絵。 */
  const known = new Map<string, Set<number>>();
  function ensure(): WorkerLike {
    if (worker) return worker;
    const w = make();
    w.onmessage = (e) => {
      const m = e.data; const p = waiting.get(m.id);
      if (!p) return;
      if (m.type === 'progress') { p.onProgress?.(m.done, m.total); return; }
      waiting.delete(m.id);
      if (m.type === 'error') p.rej(new WorkError(m.code, m.message)); else p.res(m);
    };
    w.onerror = () => {
      if (worker !== w) return;
      worker = null; known.clear(); w.terminate();
      const list = [...waiting.values()]; waiting.clear();
      for (const p of list) p.rej(new WorkError('internal', 'メモリが足りないか、処理が止まりました'));
    };
    worker = w;
    return w;
  }
  type Body = ProjectRequest extends infer R ? (R extends { id: number } ? Omit<R, 'id'> : never) : never;
  function call(body: Body, transfer: Transferable[], onProgress?: Progress): Promise<ProjectReply> {
    return new Promise((res, rej) => {
      const id = ++seq;
      waiting.set(id, { res, rej, onProgress });
      try { ensure().postMessage({ ...body, id } as ProjectRequest, transfer); } catch (e) { waiting.delete(id); rej(e); }
    });
  }
  async function pack(owner: string, what: 'work' | 'character', value: unknown, onProgress?: Progress, onNotes?: (notes: string[]) => void): Promise<Uint8Array> {
    ensure(); // 作り直しで known が空になるのは、下で比べる前
    const s = strip(value, idOf);
    const had = known.get(owner) ?? new Set<number>();
    known.set(owner, new Set(s.used));
    try {
      const r = await call({ type: 'pack', owner, what, tree: s.tree, put: [...s.payload].filter(([ref]) => !had.has(ref)) }, [], onProgress);
      if (r.type !== 'packed') throw new WorkError('internal', '保存できませんでした');
      if (r.notes) onNotes?.(r.notes);
      return r.bytes;
    } catch (e) { known.delete(owner); throw e; }
  }
  return {
    packWork: (owner, w, onProgress) => pack(owner, 'work', w, onProgress),
    packCharacter: (owner, t, onNotes) => pack(owner, 'character', t, undefined, onNotes),
    async unpackWork(bytes, onProgress) {
      const copy = bytes.slice();
      const r = await call({ type: 'unpack', bytes: copy }, [copy.buffer as ArrayBuffer], onProgress);
      if (r.type !== 'work') throw new WorkError('internal', '開けませんでした');
      return { work: r.work, notes: r.notes };
    },
  };
}
/** 画面どうしで 1 つを使い回す。 */
let shared: ProjectClient | null = null;
export const projectClient = (): ProjectClient => (shared ??= createProjectClient());
