// 作品ファイルと控えの worker の本体（DOM にも worker にも依らない・Node で試験できる）。
// 絵は番号で受け取り、PNG にした物を覚えておく（控えを何度書いても、変わった絵だけを圧縮する）。
import { droppedNotes, packCharacter } from '../rig/package.ts';
import { RigError } from '../rig/types.ts';
import type { MotionSound, PngCodec, RigAnimation, RigCharacter, RigTemplate } from '../rig/types.ts';
import { attach } from './refs.ts';
import type { Payload, RefImage } from './refs.ts';
import { WorkError, packWork, unpackWork } from './work.ts';
import type { Work, WorkErrorCode, Zlib } from './work.ts';

export interface CharacterTree { character: RigCharacter; template: RigTemplate; motions: RigAnimation[]; /** 動きに敷いた音（ファイルに保存する時だけ。数秒ごとの控えには入れない）。 */ sounds?: MotionSound[] }
export type ProjectRequest =
  /** owner ごとに絵を覚える。put = 初めて渡す絵。この依頼で使わない絵は忘れる。 */
  | { id: number; type: 'pack'; owner: string; what: 'work' | 'character'; tree: unknown; put: [number, Payload][] }
  | { id: number; type: 'unpack'; bytes: Uint8Array };
export type ProjectReply =
  /** notes = 大きすぎて入らなかった物。 */
  | { id: number; type: 'packed'; bytes: Uint8Array; notes?: string[] }
  | { id: number; type: 'work'; work: Work; notes: string[] }
  | { id: number; type: 'progress'; done: number; total: number }
  | { id: number; type: 'error'; code: WorkErrorCode; message: string };

export function createProjectHandler(deps: { png: PngCodec; zlib: Zlib; post(r: ProjectReply, transfer?: Transferable[]): void }): { handle(req: ProjectRequest): Promise<void> } {
  /** owner → 番号 → 届いた物（絵は PNG にしたら画素を捨てる）。 */
  const stores = new Map<string, Map<number, { png?: Uint8Array; payload?: Payload }>>();
  let tail: Promise<void> = Promise.resolve();

  async function run(req: ProjectRequest): Promise<void> {
    const progress = (done: number, total: number): void => deps.post({ id: req.id, type: 'progress', done, total });
    if (req.type === 'unpack') {
      const r = await unpackWork(req.bytes, deps.png, deps.zlib, progress);
      const bufs = new Set<ArrayBuffer>();
      const add = (v: ArrayBufferView | undefined): void => { if (v && v.buffer instanceof ArrayBuffer && v.buffer.byteLength > 0) bufs.add(v.buffer); };
      add(r.work.source?.image?.data); add(r.work.source?.psd); add(r.work.restore?.image.data); add(r.work.restore?.heatmap.data); add(r.work.cutout?.image.data); add(r.work.rig ?? undefined); add(r.work.scene ?? undefined);
      for (const p of r.work.parts?.parts ?? []) { add(p.mask.data); add(p.layer?.image.data); add(p.layer?.visible); }
      deps.post({ id: req.id, type: 'work', ...r }, [...bufs]);
      return;
    }
    const store = stores.get(req.owner) ?? new Map<number, { png?: Uint8Array; payload?: Payload }>();
    stores.set(req.owner, store);
    for (const [ref, payload] of req.put) store.set(ref, { payload });
    const seen = new Set<number>();
    const codec: PngCodec = {
      decode: deps.png.decode,
      async encode(img) {
        const ref = (img as RefImage).ref; const e = store.get(ref);
        if (!e) throw new WorkError('internal', '絵が届いていません');
        seen.add(ref);
        if (!e.png) {
          if (e.payload?.kind !== 'image') throw new WorkError('internal', '絵が届いていません');
          e.png = await deps.png.encode(e.payload.image);
          delete e.payload;
        }
        return e.png;
      },
    };
    try {
      const tree = attach(req.tree, (ref) => { const p = store.get(ref)?.payload; if (p?.kind !== 'bytes') throw new WorkError('internal', '中身が届いていません'); seen.add(ref); return p.bytes; });
      let bytes: Uint8Array; let notes: string[] = [];
      if (req.what === 'character') { const t = tree as CharacterTree; bytes = await packCharacter(t.character, t.template, codec, t.motions, (n, sounds) => { notes = droppedNotes(n, sounds); }, t.sounds); } else bytes = await packWork(tree as Work, codec, deps.zlib, progress);
      for (const k of [...store.keys()]) if (!seen.has(k)) store.delete(k);
      deps.post({ id: req.id, type: 'packed', bytes, ...(notes.length ? { notes } : {}) }, [bytes.buffer as ArrayBuffer]);
    } catch (e) { stores.delete(req.owner); throw e; } // 呼ぶ側も忘れて、次は全部渡し直す
  }
  return {
    handle(req) {
      const p = tail.then(() => run(req)).catch((e: unknown) => {
        const known = e instanceof WorkError || e instanceof RigError;
        if (!known) console.error('[project-worker]', e);
        deps.post({ id: req.id, type: 'error', code: e instanceof WorkError ? e.code : 'internal', message: known ? (e as Error).message : '途中で失敗しました' });
      });
      tail = p;
      return p;
    },
  };
}
