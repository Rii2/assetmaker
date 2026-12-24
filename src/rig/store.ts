// 画面の状態の置き場（契約 §3）。DOM を触らない。Node で試験できる。
// 履歴は commit で積む（既定 50 手・画像の合計 256 MB。古い方から捨てる）。preview は積まない。
import { motionFromUnknown, newMotionId } from './motion-edit.ts';
import { isAnimal } from './family.ts';
import { hasAnimalParts, templateFromUnknown } from './package.ts';
import { AUTO_DEFAULT, RIG_MAX_MOTIONS, RIG_VIEW_DEFAULT } from './types.ts';
import type {
  AutoMotion, RigAnimation, RigCharacter, RigStageBg, RigStore, RigStoreEvent, RigTemplate, RigViewState,
} from './types.ts';

const TEMPLATES_KEY = 'assetmaker.rig.templates';
const VIEW_KEY = 'assetmaker.rig.view';
const MOTIONS_KEY = 'assetmaker.rig.motions';
const PIN_IDS: readonly string[] = ['handL', 'handR', 'footL', 'footR'];
const BGS: readonly RigStageBg[] = ['checker', 'dark', 'light', 'green'];

/** 履歴の 1 手。キャラクターと自分の動きの両方の元（元に戻す／やり直すが 1 本で両方に効く）。 */
interface Entry { c: RigCharacter | null; motions: readonly RigAnimation[]; label: string }

const num01 = (v: unknown, lo: number, hi: number): number | null =>
  typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : null;

/** 'handL'・'handR'・'footL'・'footR' だけを残す（重なりは 1 つに）。配列でなければ null。 */
function cleanPins(v: unknown): string[] | null {
  if (!Array.isArray(v)) return null;
  const out: string[] = [];
  for (const p of v) if (typeof p === 'string' && PIN_IDS.includes(p) && !out.includes(p)) out.push(p);
  return out;
}

function samePins(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((p, i) => p === b[i]);
}

/** 中身が同じか（キーの順序に依らない）。 */
function sameJson(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a).filter((k) => (a as Record<string, unknown>)[k] !== undefined);
  const kb = Object.keys(b).filter((k) => (b as Record<string, unknown>)[k] !== undefined);
  if (ka.length !== kb.length) return false;
  return ka.every((k) => Object.hasOwn(b, k) && sameJson((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
}

/** id だけ除いた中身（名前は含む。開き直しで増えた複製を見分ける）。 */
function withoutId(a: RigAnimation): unknown {
  const { id: _id, ...rest } = a;
  void _id;
  return { ...rest, builtin: false };
}

/** 再生範囲が同じか（中身で比べる）。 */
function sameRange(a: RigViewState['range'], b: RigViewState['range']): boolean {
  return a === b || (!!a && !!b && a[0] === b[0] && a[1] === b[1]);
}

function sameAuto(a: AutoMotion, b: AutoMotion): boolean {
  return a.breath === b.breath && a.blink === b.blink && a.sway === b.sway;
}

function cleanAuto(v: unknown): AutoMotion | null {
  if (typeof v !== 'object' || v === null) return null;
  const o = v as Record<string, unknown>;
  const breath = num01(o.breath, 0, 2), blink = num01(o.blink, 0, 2), sway = num01(o.sway, 0, 2);
  return breath === null || blink === null || sway === null ? null : { breath, blink, sway };
}

/** 2 つの一覧の違い（自分の動きと、自分の素体で使う）。after = その物が、足した側の一覧で並んでいたすぐ前の id（先頭なら null）。 */
export interface MotionDiff<T extends { id: string } = RigAnimation> {
  readonly add: readonly { readonly m: T; readonly after: string | null }[];
  readonly put: ReadonlyMap<string, T>;
  readonly drop: ReadonlySet<string>;
}
/** before → after で、足した・直した・消した動き（並びだけの違いは見ない）。 */
export function diffMotions<T extends { id: string } = RigAnimation>(before: readonly T[], after: readonly T[]): MotionDiff<T> {
  const old = new Map(before.map((m) => [m.id, m]));
  const add: { m: T; after: string | null }[] = [];
  const put = new Map<string, T>();
  after.forEach((m, i) => {
    const o = old.get(m.id);
    if (!o) add.push({ m, after: i > 0 ? after[i - 1].id : null });
    else if (!sameJson(o, m)) put.set(m.id, m);
  });
  const left = new Set(after.map((m) => m.id));
  return { add, put, drop: new Set(before.filter((m) => !left.has(m.id)).map((m) => m.id)) };
}
/** 違いを、別の一覧に当てる。keep の id（こちらでも直した物）は、直し・消しを当てない。変わらなければ同じ配列を返す。 */
export function patchMotions<T extends { id: string } = RigAnimation>(list: readonly T[], d: MotionDiff<T>, keep: ReadonlySet<string> = new Set()): readonly T[] {
  const out = list.filter((m) => keep.has(m.id) || !d.drop.has(m.id)).map((m) => (keep.has(m.id) ? m : d.put.get(m.id) ?? m));
  for (const { m, after } of d.add) {
    if (out.some((x) => x.id === m.id)) continue;
    const i = after === null ? 0 : out.findIndex((x) => x.id === after) + 1;
    out.splice(after !== null && i === 0 ? out.length : i, 0, m);
  }
  return out.length === list.length && out.every((m, i) => m === list[i]) ? list : out;
}
/** 覚えてある一覧（JSON の文）を読む。一覧でなければ null。whole = 1 つも飛ばさずに読めた。 */
export function parseMotions(raw: string | null): { list: RigAnimation[]; whole: boolean } | null {
  let v: unknown;
  try { v = raw ? JSON.parse(raw) : null; } catch { return null; }
  if (!Array.isArray(v)) return null;
  const list: RigAnimation[] = [];
  for (const x of v) {
    if (list.length >= RIG_MAX_MOTIONS) break;
    try {
      const m = motionFromUnknown(x);
      if (!list.some((y) => y.id === m.id)) list.push(m);
    } catch { /* 壊れた物は飛ばす */ }
  }
  return { list, whole: list.length === v.length };
}
/** 覚えてある自分の素体の一覧を読む（組み込みと同じ id の物・壊れた物は飛ばす）。返す物は parseMotions と同じ。 */
function parseTemplates(raw: string | null, builtin: readonly RigTemplate[]): { list: RigTemplate[]; whole: boolean } | null {
  let v: unknown;
  try { v = raw ? JSON.parse(raw) : null; } catch { return null; }
  if (!Array.isArray(v)) return null;
  const list: RigTemplate[] = [];
  for (const x of v) {
    try {
      const t = templateFromUnknown(x);
      if (!builtin.some((b) => b.id === t.id) && !list.some((u) => u.id === t.id)) list.push({ ...t, builtin: false });
    } catch { /* 壊れた物は無視 */ }
  }
  return { list, whole: list.length === v.length };
}

export function createRigStore(opt: {
  templates: readonly RigTemplate[];
  storage?: Pick<Storage, 'getItem' | 'setItem'> | null;
  /** ほかの窓が storage を書いた合図をつなぐ（key = 書いた名前）。 */
  onStorage?: (cb: (key: string | null) => void) => void;
  maxSteps?: number;
  maxBytes?: number;
}): RigStore {
  const storage = opt.storage ?? null;
  const maxSteps = Math.max(1, Math.floor(opt.maxSteps ?? 50));
  const maxBytes = opt.maxBytes ?? 256 * 1024 * 1024;
  if (opt.templates.length === 0) throw new Error('テンプレートが 1 つも渡されていません');

  const builtin: RigTemplate[] = opt.templates.map((t) => t);
  let user: readonly RigTemplate[] = [];
  /** 最後に書けた・読んだ自分の素体と、その時のブラウザの中身（motionsRaw と同じ）。 */
  let savedUser: readonly RigTemplate[] = user;
  let templatesRaw: string | null = null;
  /** ほかの窓で消された素体。その素体で作ったキャラを開いている間は、そのまま使う（一覧には出さない）。 */
  const gone = new Map<string, RigTemplate>();
  let chosenId = builtin[0].id;
  let view: RigViewState = { ...RIG_VIEW_DEFAULT, auto: { ...AUTO_DEFAULT } };
  const noMotions: readonly RigAnimation[] = [];
  let stack: Entry[] = [{ c: null, motions: noMotions, label: '' }];
  let at = 0;
  let live: RigCharacter | null | undefined; // preview 中の差し替え
  /** 今の自分の動き。previewMotion 中は stack[at].motions と違う（積まない差し替え）。 */
  let motions: readonly RigAnimation[] = noMotions;
  let savedMotions: readonly RigAnimation[] = motions;
  /** 最後に読んだ・書いた、ブラウザの中身（文のまま）。これと違えば、ほかの窓が書いている。 */
  let motionsRaw: string | null = null;
  /** ほかの窓が書いた合図を、引いている途中に受けた（離してから当てる）。 */
  let othersWaiting = false;
  /** 積んでいない、見ている間だけの動き（tryMotion）と、それを足した一覧。 */
  let tried: RigAnimation | null = null;
  let withTried: { from: readonly RigAnimation[]; tried: RigAnimation; list: readonly RigAnimation[] } | null = null;
  const shownMotions = (): readonly RigAnimation[] => {
    if (!tried) return motions;
    if (withTried?.from !== motions || withTried.tried !== tried) withTried = { from: motions, tried, list: [...motions, tried] };
    return withTried.list;
  };
  /** 直前の自分の動きの書き込みが失敗した（容量の上限など）。次に書けたら false。 */
  let saveFailed = false;
  /** saveFailed が変わったのにまだ 'motions' を出していない。 */
  let flipped = false;
  const subs = new Set<(what: RigStoreEvent) => void>();

  const read = (key: string): unknown => {
    if (!storage) return null;
    try {
      const raw = storage.getItem(key);
      return raw ? JSON.parse(raw) : null;
    } catch { return null; }
  };
  /** 書けたら true（storage が無い時も true・書けなくても動く）。 */
  const write = (key: string, v: unknown): boolean => {
    if (!storage) return true;
    try { storage.setItem(key, JSON.stringify(v)); return true; } catch { return false; }
  };

  /** ブラウザに覚えてある一覧（読めなければ、前に見た物 last のまま = ほかの窓は書いていない）。 */
  function rawNow(key: string, last: string | null): string | null {
    try { return storage ? storage.getItem(key) : last; } catch { return last; }
  }

  // ---- 保存の読み戻し ----
  {
    templatesRaw = rawNow(TEMPLATES_KEY, null);
    savedUser = user = parseTemplates(templatesRaw, builtin)?.list ?? [];
    const v = read(VIEW_KEY);
    if (typeof v === 'object' && v !== null) {
      const o = v as Record<string, unknown>;
      const speed = num01(o.speed, 0.25, 2);
      const auto = cleanAuto(o.auto);
      view = {
        ...view,
        ...(speed !== null ? { speed } : {}),
        ...(auto ? { auto } : {}),
        ...(typeof o.showBones === 'boolean' ? { showBones: o.showBones } : {}),
        ...(cleanPins(o.pins) ? { pins: cleanPins(o.pins) as string[] } : {}),
        ...(typeof o.limitsOn === 'boolean' ? { limitsOn: o.limitsOn } : {}),
        ...(typeof o.onion === 'boolean' ? { onion: o.onion } : {}),
        ...(typeof o.bg === 'string' && (BGS as readonly string[]).includes(o.bg) ? { bg: o.bg as RigStageBg } : {}),
      };
    }
    motionsRaw = rawNow(MOTIONS_KEY, null);
    const list = parseMotions(motionsRaw)?.list;
    if (list) {
      motions = list;
      savedMotions = list;
      stack[0] = { c: null, motions: list, label: '' };
    }
  }

  const all = (): RigTemplate[] => [...builtin, ...user];
  const current = (): RigCharacter | null => (live !== undefined ? live : stack[at].c);
  const resolveTemplate = (): RigTemplate => {
    const list = all();
    const c = current();
    if (c) {
      const own = list.find((t) => t.id === c.templateId);
      if (own) return own;
      const held = gone.get(c.templateId);
      if (held) return held;
      // 素体が消されていたら、骨格の型と向きの同じ物で代わりをする（四足が人の素体になると立ち上がってしまう）。獣人は獣人を先に
      const animal = hasAnimalParts(c);
      const same = list.filter((t) => t.view === c.view && t.family === c.family).sort((a, b) => Number(b.builtin) - Number(a.builtin));
      const sameView = same.find((t) => isAnimal(t) === (animal || c.family === 'quadruped')) ?? same[0] ?? list.find((t) => t.view === c.view);
      if (sameView) return sameView;
    }
    return list.find((t) => t.id === chosenId) ?? list[0];
  };
  let lastTemplate = resolveTemplate();

  const emit = (what: RigStoreEvent): void => {
    for (const cb of [...subs]) cb(what);
    if (othersWaiting && !store.previewing) hearOthers();
  };
  /** キャラクターが変わったあと、template が変わっていれば 'template' も出す。 */
  const afterCharacter = (): void => {
    emit('character');
    const t = resolveTemplate();
    if (t !== lastTemplate) { lastTemplate = t; emit('template'); }
  };
  /** ほかの窓が自分の素体を書いていたら、足した・直した・消した分を当てる（決まりは takeOthers と同じ）。一覧が変わったら true。 */
  const takeTemplates = (): boolean => {
    const raw = rawNow(TEMPLATES_KEY, templatesRaw);
    if (raw === templatesRaw) return false;
    const now = parseTemplates(raw, builtin);
    if (!now) return false;
    const d = diffMotions(parseTemplates(templatesRaw, builtin)?.list ?? [], now.list);
    const was = user;
    user = patchMotions(was, now.whole ? d : { ...d, drop: new Set<string>() }, new Set(diffMotions(savedUser, was).put.keys()));
    for (const t of was) if (!user.some((u) => u.id === t.id)) gone.set(t.id, t);
    for (const t of user) gone.delete(t.id);
    templatesRaw = raw;
    savedUser = now.list;
    return user !== was;
  };
  const persistTemplates = (): void => {
    takeTemplates();
    if (storage) try { const text = JSON.stringify(user); storage.setItem(TEMPLATES_KEY, text); templatesRaw = text; savedUser = user; } catch { /* 書けなくても、この窓では使える */ }
  };
  const persistView = (): void => { write(VIEW_KEY, {
    speed: view.speed, auto: view.auto, bg: view.bg, showBones: view.showBones, pins: view.pins, limitsOn: view.limitsOn, onion: view.onion,
  }); };
  /**
   * ほかの窓が書いていたら、足した・直した・消した分を、履歴のどの段にも当てる（元に戻しても、ほかの窓の動きが消えない）。1 手は積まない。
   * この窓で直してまだ書いていない動きは、後で書くこちらを残す。消された・壊れた中身は、ほかの窓の直しとは見ない。
   */
  const takeOthers = (): void => {
    const raw = rawNow(MOTIONS_KEY, motionsRaw);
    if (raw === motionsRaw) return;
    const now = parseMotions(raw);
    if (!now) return;
    const cur = stack[at].motions;
    const d = diffMotions(parseMotions(motionsRaw)?.list ?? [], now.list);
    const theirs: MotionDiff = now.whole ? d : { ...d, drop: new Set() }; // 読めない物が混ざっていたら、無い物を「消した」と取らない
    const mine = new Set(cur === savedMotions ? [] : diffMotions(savedMotions, cur).put.keys());
    const done = new Map<readonly RigAnimation[], readonly RigAnimation[]>(); // 同じ一覧を指す段は、当てた後も同じ一覧を指す
    for (const e of stack) {
      if (!done.has(e.motions)) done.set(e.motions, patchMotions(e.motions, theirs, mine));
      e.motions = done.get(e.motions)!; // 段そのものは替えない（自動の控えが「この窓で直した」と取らないように）
    }
    motionsRaw = raw;
    savedMotions = cur === savedMotions ? stack[at].motions : now.list;
    motions = stack[at].motions;
  };
  /** ほかの窓が書いた合図を受けた。 */
  const hearOthers = (): void => {
    othersWaiting = store.previewing;
    if (othersWaiting) return;
    const was = motions;
    takeOthers();
    const swapped = takeTemplates();
    if (was !== motions) emitMotions();
    if (swapped) { lastTemplate = resolveTemplate(); emit('template'); }
  };
  /** 自分の動きが前に書いた物から変わっていれば覚える（preview 中の差し替えは覚えない）。 */
  const persistMotions = (): void => {
    if (stack[at].motions === savedMotions && !saveFailed) return;
    takeOthers();
    const cur = stack[at].motions;
    let ok = cur.length <= RIG_MAX_MOTIONS; // ほかの窓の分と合わせて多すぎる時は、どれも捨てずに、書けなかった事にする
    if (ok && storage) try { const text = JSON.stringify(cur); storage.setItem(MOTIONS_KEY, text); motionsRaw = text; } catch { ok = false; }
    if (ok) savedMotions = cur; // 書けなかった時は書けた事にしない（次の commit でまた書く）
    if (!ok !== saveFailed) { saveFailed = !ok; flipped = true; }
  };
  /** 自分の動きが変わった合図（失敗の出入りもこれで知らせる）。 */
  const emitMotions = (): void => { flipped = false; emit('motions'); };
  const emitIfFlipped = (): void => { if (flipped) emitMotions(); };
  /** 1 手積む（redo の先は捨てる）。motions は積んだ物になり、覚える。 */
  const pushEntry = (c: RigCharacter | null, ms: readonly RigAnimation[], label: string): void => {
    stack = stack.slice(0, at + 1);
    stack.push({ c, motions: ms, label });
    at = stack.length - 1;
    trim();
    motions = ms;
    persistMotions();
  };
  /** undo / redo の後: 変わった方の合図を出す。 */
  const afterStep = (oldC: RigCharacter | null, oldM: readonly RigAnimation[]): void => {
    persistMotions();
    if (oldC !== current()) afterCharacter();
    if (oldM !== motions) emitMotions(); else emitIfFlipped();
  };

  const trim = (): void => {
    while (at > 0 && stack.length - 1 > maxSteps) { stack.shift(); at--; }
    while (at > 1) {
      const seen = new Set<Uint8ClampedArray>();
      let total = 0;
      for (const e of stack) {
        if (!e.c) continue;
        for (const content of Object.values(e.c.slots)) for (const v of content.variants) {
          const d = v.image.data;
          if (!seen.has(d)) { seen.add(d); total += d.byteLength; }
        }
        for (const v of e.c.loose) {
          const d = v.image.data;
          if (!seen.has(d)) { seen.add(d); total += d.byteLength; }
        }
      }
      if (total <= maxBytes) break;
      stack.shift();
      at--;
    }
  };

  const store: RigStore = {
    get character() { return current(); },
    get settled() { return stack[at]; },
    get previewing() { return live !== undefined || tried !== null || motions !== stack[at].motions; },
    get template() { return resolveTemplate(); },
    get view() { return view; },
    get templates() { return all(); },
    get motions() { return shownMotions(); },
    get motionsSaveFailed() { return saveFailed; },
    get canUndo() { return at > 0; },
    get canRedo() { return at < stack.length - 1; },
    get undoLabel() { return at > 0 ? stack[at].label : null; },

    load(character) {
      const had = motions;
      const keep = stack[at].motions; // 自分の動きは残す
      stack = [{ c: character, motions: keep, label: '' }];
      at = 0;
      live = undefined;
      motions = keep;
      afterCharacter();
      if (had !== keep) emit('motions');
    },
    commit(next, label) {
      if (next === stack[at].c && next !== live) {
        // preview の前と同じ物: 何も変わらない 1 手は積まず、preview を解くだけ
        if (live !== undefined) { live = undefined; afterCharacter(); }
        return;
      }
      live = undefined;
      const had = motions;
      pushEntry(next, stack[at].motions, label);
      afterCharacter();
      if (had !== motions) emitMotions(); else emitIfFlipped();
    },
    preview(next) {
      if (next === current()) return;
      live = next;
      afterCharacter();
    },
    undo() {
      if (at <= 0) return;
      const oldC = current(), oldM = motions;
      at--;
      live = undefined;
      motions = stack[at].motions;
      afterStep(oldC, oldM);
    },
    redo() {
      if (at >= stack.length - 1) return;
      const oldC = current(), oldM = motions;
      at++;
      live = undefined;
      motions = stack[at].motions;
      afterStep(oldC, oldM);
    },
    setView(patch) {
      const next: RigViewState = { ...view };
      let changed = false;
      let persisted = false;
      for (const k of Object.keys(patch) as (keyof RigViewState)[]) {
        const v = patch[k];
        if (v === undefined) continue;
        if (k === 'pins') {
          const p = cleanPins(v);
          if (!p || samePins(p, view.pins)) continue;
          next.pins = p; changed = true; persisted = true;
          continue;
        }
        if (k === 'auto') {
          const a = cleanAuto(v);
          if (!a || sameAuto(a, view.auto)) continue;
          next.auto = a; changed = true; persisted = true;
          continue;
        }
        if (k === 'range' && sameRange(v as RigViewState['range'], view.range)) continue;
        let val: unknown = v;
        if (k === 'speed') { const s = num01(v, 0.25, 2); if (s === null) continue; val = s; }
        if (val === view[k]) continue;
        (next as unknown as Record<string, unknown>)[k] = val;
        changed = true;
        if (k === 'speed' || k === 'bg' || k === 'showBones' || k === 'limitsOn' || k === 'onion') persisted = true;
      }
      if (!changed) return;
      // 再生範囲はその動きの物。動きを替えたら全部に戻す（同じ patch で範囲も渡された時は、それを使う）
      if (next.animId !== view.animId && patch.range === undefined) next.range = null;
      view = next;
      if (persisted) persistView();
      emit('view');
    },
    setTemplate(id) {
      if (!all().some((t) => t.id === id) || id === chosenId) return;
      chosenId = id;
      const t = resolveTemplate();
      if (t === lastTemplate) return;
      lastTemplate = t;
      emit('template');
    },
    addTemplate(t) {
      if (builtin.some((b) => b.id === t.id)) return;
      const entry: RigTemplate = { ...t, builtin: false };
      const i = user.findIndex((u) => u.id === t.id);
      user = i >= 0 ? user.map((u, k) => (k === i ? entry : u)) : [...user, entry];
      persistTemplates();
      lastTemplate = resolveTemplate();
      emit('template');
    },
    removeTemplate(id) {
      if (!user.some((u) => u.id === id)) return;
      user = user.filter((u) => u.id !== id);
      gone.delete(id);
      if (chosenId === id) chosenId = builtin[0].id;
      persistTemplates();
      lastTemplate = resolveTemplate();
      emit('template');
    },
    addMotion(m, label) {
      const base = stack[at].motions;
      const exists = base.some((x) => x.id === m.id);
      if (!exists && base.length >= RIG_MAX_MOTIONS) return false;
      // 同じ id は同じ場所で置き換え・新しい物は末尾
      pushEntry(stack[at].c, exists ? base.map((x) => (x.id === m.id ? m : x)) : [...base, m], label);
      emitMotions();
      return true;
    },
    commitMotion(next, label) {
      const base = stack[at].motions;
      const i = base.findIndex((x) => x.id === next.id);
      if (i < 0) return;
      if (base[i] === next) {
        // preview の前と同じ物: 積まず、preview を解くだけ
        if (motions !== base) { motions = base; emit('motions'); }
        return;
      }
      pushEntry(stack[at].c, base.map((x, k) => (k === i ? next : x)), label);
      emitMotions();
    },
    commitMotions(next, label) {
      const base = stack[at].motions;
      const byId = new Map(next.map((m) => [m.id, m]));
      let n = 0;
      const list = base.map((x) => {
        const m = byId.get(x.id);
        if (!m || sameJson(m, x)) return x;
        n++;
        return m;
      });
      if (n === 0) {
        // 何も変わらない時は積まず、preview を解くだけ（commitMotion と同じ）
        if (motions !== base) { motions = base; emit('motions'); }
        return 0;
      }
      pushEntry(stack[at].c, list, label);
      emitMotions();
      return n;
    },
    previewMotion(next) {
      if (!motions.some((x) => x.id === next.id)) return;
      motions = motions.map((x) => (x.id === next.id ? next : x));
      emit('motions');
    },
    tryMotion(next) {
      if (next === tried) return;
      tried = next;
      emit('motions');
    },
    removeMotion(id, label) {
      const base = stack[at].motions;
      if (!base.some((x) => x.id === id)) return;
      pushEntry(stack[at].c, base.filter((x) => x.id !== id), label);
      emitMotions();
    },
    importMotions(list, label, onId) {
      const base = stack[at].motions;
      const next = [...base];
      let n = 0;
      const ids: [string, string][] = [];
      for (const m of list) {
        const same = next.find((x) => x.id === m.id);
        if (same && sameJson(same, m)) { ids.push([m.id, same.id]); continue; }
        // 一覧の全部の動きと「id を除いた中身（名前は含む）」で比べ、同じ物があれば足さない（前回取り込んだ複製・直した後に元を消した場合も）
        const twin = next.find((x) => sameJson(withoutId(x), withoutId(m)));
        if (twin) { ids.push([m.id, twin.id]); continue; }
        if (next.length >= RIG_MAX_MOTIONS) continue;
        let id = m.id;
        if (same || !id.startsWith('user-')) {
          do { id = newMotionId(); } while (next.some((x) => x.id === id) || list.some((x) => x.id === id));
        }
        next.push({ ...m, id, builtin: false });
        ids.push([m.id, id]);
        n++;
      }
      if (n > 0) {
        pushEntry(stack[at].c, next, label);
        emitMotions();
      }
      if (onId) for (const [from, to] of ids) onId(from, to); // 一覧に入ってから知らせる
      return n;
    },
    subscribe(cb) {
      subs.add(cb);
      return () => { subs.delete(cb); };
    },
  };
  opt.onStorage?.((key) => { if (key === MOTIONS_KEY || key === TEMPLATES_KEY) hearOthers(); });
  return store;
}
