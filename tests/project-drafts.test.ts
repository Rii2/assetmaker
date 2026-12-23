// Run with: node --experimental-strip-types --no-warnings tests/project-drafts.test.ts
// 作りかけの控えの置き場（src/project/drafts.ts）の試験。IndexedDB と Web Locks は、本物と同じく遅れて返る小さな偽物。
import { openDraftBox } from '../src/project/drafts.ts';

let failed = 0;
function check(name: string, ok: boolean, detail = ''): void {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
  if (!ok) failed++;
}
const later = (f: () => void): void => { setTimeout(f, 1); };
const dbs = new Map<string, Map<string, unknown>>();
let full = false;
const fakeDb = (name: string) => ({
  close() {},
  transaction() {
    const real = dbs.get(name)!; const work = new Map(real);
    const t: Record<string, unknown> = { error: null };
    let bad: Error | null = null;
    const op = (result: unknown) => ({ result, error: null });
    t.objectStore = () => ({
      get: (k: string) => op(structuredClone(work.get(k))),
      put: (v: unknown, k: string) => { if (full && !k.endsWith(':info')) bad = Object.assign(new Error('いっぱい'), { name: 'QuotaExceededError' }); work.set(k, structuredClone(v)); return op(k); },
      delete: (k: string) => { work.delete(k); return op(undefined); },
    });
    later(() => { if (bad) { t.error = bad; (t.onabort as () => void)?.(); return; } dbs.set(name, work); (t.oncomplete as () => void)?.(); });
    return t;
  },
});
(globalThis as Record<string, unknown>).indexedDB = { open(name: string) { const r: Record<string, unknown> = {}; later(() => { if (!dbs.has(name)) dbs.set(name, new Map()); r.result = fakeDb(name); (r.onsuccess as () => void)(); }); return r; } };
/** 錠は、持ち主の約束が終わってから少し遅れて外れる（本物と同じ）。 */
const heldLocks = new Set<string>();
const locks = {
  async request(name: string, _o: unknown, cb: (l: unknown) => Promise<void> | undefined) { await new Promise<void>((r) => later(r)); if (heldLocks.has(name)) { await cb(null); return; } heldLocks.add(name); try { await cb({ name }); } finally { await new Promise<void>((r) => later(r)); heldLocks.delete(name); } },
  async query() { await Promise.resolve(); return { held: [...heldLocks].map((name) => ({ name })) }; },
};
Object.defineProperty(globalThis, 'navigator', { value: { locks }, configurable: true });

const d = (name: string, at: number) => ({ name, at, bytes: new Uint8Array([at]) });
const one = openDraftBox('t'); const two = openDraftBox('t');
check('空の一覧', (await one.list()).length === 0);
await one.claim('a'); await one.save('a', d('1 枚目', 1));
check('自分の控えは見える・別のタブが使っている物は見えない', (await one.list()).length === 1 && (await two.list()).length === 0);
check('別のタブは取れない', !(await two.claim('a')));
one.release('a');
check('手放した直後の一覧に、その控えが出る', (await one.list()).map((x) => x.name).join() === '1 枚目');
check('手放した直後に、もう一度取れる', await one.claim('a'));
one.release('a'); await one.list();
check('手放したら、別のタブが取れる', await two.claim('a'));
two.release('a');
await one.save('b', d('新しい', 9));
const l = await one.list();
check('新しい順・大きさ・札だけ', l.map((x) => x.slot).join() === 'b,a' && l[0].size === 1 && !('bytes' in l[0]));
full = true;
let err: unknown = null; try { await one.save('b', d('入らない', 10)); } catch (e) { err = e; }
full = false;
check('書けなかったら、前の控えが残る', (err as Error)?.name === 'QuotaExceededError' && (await one.read('b'))!.name === '新しい' && (await one.list())[0].name === '新しい');
dbs.get('t')!.set('c', d('前の版の控え', 5));
check('札の無い、前の版の控えも一覧に出る', (await one.list()).some((x) => x.slot === 'c' && x.name === '前の版の控え'));
await one.clear('b');
check('消すと札も消える', (await one.read('b')) === null && !(await one.list()).some((x) => x.slot === 'b'));

console.log(failed ? `\n${failed} 件失敗` : '\nすべて成功');
process.exit(failed ? 1 : 0);
