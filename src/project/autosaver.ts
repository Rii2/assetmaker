// 自動の控えの段取り（DOM なし・Node で試験できる）。「いつ書くか・どこへ書くか・失敗をいつ知らせるか」だけを受け持つ。
// 中身は「印」（ref）で見分ける: 同じ印 = 同じ中身。編集のたびに印が変わる約束（10 アニメは履歴の 1 手・01〜08 は変わるたびに作り直す物）。
import { SLOTS, isFull } from './drafts.ts';
import type { DraftBox, DraftInfo, DraftSlot } from './drafts.ts';

export interface AutosaverHost {
  box: DraftBox;
  /** 最後の変更から書くまで（ms）。 */
  delay: number;
  /** 控えに残す物（保存していない変更があるときだけ）。無ければ null。 */
  current(): { ref: object; name: string; meta?: unknown } | null;
  /** 今の中身をバイト列にする。途中で中身が変わったら null（あとで書き直す）。 */
  pack(ref: object): Promise<Uint8Array | null>;
  /** 引いている途中・実行中など、今は書かない方がよければ false。 */
  ready(): boolean;
  /** 書けなかった（full = 置き場所が足りない）。続けて失敗しても 1 回だけ。次に書けたら戻る。 */
  onFail(full: boolean): void;
  /** 残っている控えの一覧が変わった。 */
  onList?(list: readonly DraftInfo[]): void;
  now?(): number;
  setTimer?(f: () => void, ms: number): number;
  clearTimer?(id: number): void;
}
export interface Autosaver {
  /** 前回の控えの一覧（まだ開くか捨てるか決めていない物）。 */
  readonly drafts: readonly DraftInfo[];
  /** 一覧を読む。最初に 1 回。 */
  init(): Promise<void>;
  /** 中身が変わった。 */
  touch(): void;
  /** すぐ書く（画面が隠れたとき）。書くものが無ければ何もしない。 */
  flush(): Promise<void>;
  /** 今の中身が、もう控えに入っているか（または残す物が無いか）。 */
  covered(): boolean;
  /** この中身はファイルに保存した・手放した。同じ中身なら控えを消す。 */
  settle(ref?: object): void;
  /** 別の作品に移る。今の控えは「前回の続き」として残し、次からは別の所へ書く。 */
  leave(): void;
  /** 前回の控えの中身を読んで、このタブの物にする（続きはここへ書く）。開けたら adopt・開けなかったら giveUp を呼ぶ。 */
  take(slot: DraftSlot): Promise<{ name: string; bytes: Uint8Array; meta?: unknown } | null>;
  adopt(slot: DraftSlot, ref: object): void;
  /** take した控えを開けなかった（読めない・中止）。控えは残したまま、このタブの物ではなくす。 */
  giveUp(slot: DraftSlot): void;
  discard(slot: DraftSlot): Promise<void>;
  dispose(): void;
}

export function createAutosaver(h: AutosaverHost): Autosaver {
  const now = h.now ?? (() => Date.now());
  const setTimer = h.setTimer ?? ((f, ms) => setTimeout(f, ms) as unknown as number);
  const clearTimer = h.clearTimer ?? ((id) => clearTimeout(id));
  let drafts: DraftInfo[] = [];
  let mine: DraftSlot | null = null;
  let timer = 0;
  /** 控えに入っている中身の印。 */
  let stored: object | null = null;
  let working: Promise<void> | null = null;
  let failed = false;
  let disposed = false;
  /** 重い作品では間をあける（書くのにかかった時間の 10 倍）。 */
  let rest = 0;
  /** 一覧を読み終わるまで書かない（前回の控えの上に書かないため）。 */
  let listed: Promise<void> | null = null;
  /** 保存した・別の作品へ移った、のたびに進む。書いている途中の結果を残すかを見る。 */
  let gen = 0;
  let left = false;

  const publish = (): void => h.onList?.(drafts);
  const arm = (ms: number): void => { clearTimer(timer); if (!disposed) timer = setTimer(() => { void tick(); }, ms); };
  /** 書く所。初めて決める時は、置き場を読み直してから（画面を開いた後に、ほかの窓が控えを残して閉じている事がある）。 */
  async function slotToUse(g: number): Promise<DraftSlot | null> {
    if (mine) return mine;
    const taken = (s: DraftSlot): boolean => drafts.some((d) => d.slot === s);
    const own = (s: DraftSlot): DraftSlot => { if (g === gen) mine = s; return s; };
    await relist();
    for (const s of SLOTS.filter((x) => !taken(x))) {
      if (!(await h.box.claim(s))) continue;
      await relist(); // ほかの窓が使っている所は一覧に出ない。取れた時は、空いていたのか、残して閉じたのかを見分ける
      if (!taken(s)) return own(s);
      h.box.release(s);
    }
    for (const s of drafts.map((d) => d.slot).reverse()) { // 全部ふさがっていたら、いちばん古い控えの所
      if (!(await h.box.claim(s))) continue;
      drafts = drafts.filter((d) => d.slot !== s); publish();
      return own(s);
    }
    return null;
  }
  async function write(): Promise<void> {
    await listed;
    const c = h.current();
    if (!c || c.ref === stored || disposed) return;
    const g = gen; const t0 = now(); left = false;
    try {
      const bytes = await h.pack(c.ref);
      if (!bytes) { arm(h.delay); return; }
      if (g !== gen || h.current() === null) return; // 書く前に、保存した・別の作品へ移った
      const slot = await slotToUse(g);
      if (!slot) return; // 3 つとも別のタブが使っている
      await h.box.save(slot, { name: c.name, at: now(), bytes, ...(c.meta !== undefined ? { meta: c.meta } : {}) });
      if (g !== gen) { // 書いている間に、保存した（残さない）・別の作品へ移った（「前回の続き」として残す）
        const keep = left;
        if (mine === slot && stored === null) mine = null;
        if (mine === slot) return;
        if (!keep) await h.box.clear(slot).catch(() => {});
        h.box.release(slot);
        if (keep) await relist();
        return;
      }
      stored = c.ref; failed = false; rest = Math.min(120_000, (now() - t0) * 10);
      if (h.current() && h.current()!.ref !== stored) arm(Math.max(h.delay, rest));
    } catch (e) {
      if (!failed) { failed = true; h.onFail(isFull(e)); }
      arm(Math.max(60_000, h.delay)); // しばらくして、もう一度だけ試す（変更があればその前にも）
    }
  }
  function tick(): Promise<void> {
    if (disposed) return Promise.resolve();
    if (working) return working.then(() => tick()); // 書いている途中の変更は、終わってから
    if (!h.current() || h.current()!.ref === stored) return Promise.resolve();
    if (!h.ready()) { arm(h.delay); return Promise.resolve(); }
    working = write().finally(() => { working = null; });
    return working;
  }
  const relist = (): Promise<void> => h.box.list().then((l) => {
    const was = drafts;
    drafts = l.filter((d) => d.slot !== mine);
    if (drafts.length !== was.length || drafts.some((d, i) => d.slot !== was[i].slot || d.at !== was[i].at)) publish();
  });
  const forget = (): void => {
    gen++; left = false; clearTimer(timer); rest = 0;
    const s = mine; mine = null; stored = null;
    if (s) void h.box.clear(s).catch(() => {}).then(() => { if (mine !== s) h.box.release(s); });
  };

  return {
    get drafts() { return drafts; },
    init() {
      listed ??= relist();
      return listed;
    },
    touch() {
      if (disposed) return;
      if (!h.current()) { clearTimer(timer); if (mine || (working && !left)) forget(); return; } // 元の中身に戻した・閉じた: 控えは要らない（書いている途中の物が、手放した前の作品なら残す）
      arm(Math.max(h.delay, rest));
    },
    flush() { clearTimer(timer); return tick(); },
    covered() { const c = h.current(); return !c || c.ref === stored; },
    settle(ref) {
      const c = h.current();
      if (ref && c && c.ref !== ref) return; // 保存している間に続きを直した: 控えはそのまま要る
      forget();
    },
    leave() {
      const s = mine;
      gen++; left = true; clearTimer(timer); rest = 0; mine = null; stored = null;
      if (!s) return;
      h.box.release(s);
      void relist();
    },
    async take(slot) {
      if (!(await h.box.claim(slot))) return null;
      const d = await h.box.read(slot);
      if (!d) { h.box.release(slot); return null; }
      return { name: d.name, bytes: d.bytes, ...(d.meta !== undefined ? { meta: d.meta } : {}) };
    },
    adopt(slot, ref) {
      const old = mine;
      gen++; clearTimer(timer); // left はそのまま: 先に手放した（leave）前の作品を書いている途中なら、書き終えた物を残す
      mine = slot; stored = ref;
      if (old && old !== slot) void h.box.clear(old).catch(() => {}).then(() => { if (mine !== old) h.box.release(old); });
      drafts = drafts.filter((d) => d.slot !== slot); publish();
    },
    giveUp(slot) { if (mine !== slot) h.box.release(slot); },
    async discard(slot) {
      drafts = drafts.filter((d) => d.slot !== slot); publish();
      if (!(await h.box.claim(slot))) return;
      await h.box.clear(slot).catch(() => {});
      if (mine !== slot) h.box.release(slot);
    },
    dispose() { disposed = true; clearTimer(timer); },
  };
}
