// 画面の状態の置き場（契約 §3）。DOM を触らない。Node で試験できる。
// 履歴は commit で積む（既定 50 手・画像の合計 256 MB。古い方から捨てる）。preview は積まない。
import { templateFromUnknown } from './package.ts';
import { AUTO_DEFAULT, RIG_MAX_MOTIONS, RIG_VIEW_DEFAULT } from './types.ts';
import type {
  AutoMotion, RigAnimation, RigCharacter, RigStageBg, RigStore, RigStoreEvent, RigTemplate, RigViewState,
} from './types.ts';

const TEMPLATES_KEY = 'assetmaker.rig.templates';
const VIEW_KEY = 'assetmaker.rig.view';
const BGS: readonly RigStageBg[] = ['checker', 'dark', 'light', 'green'];

interface Entry { c: RigCharacter | null; label: string }

const num01 = (v: unknown, lo: number, hi: number): number | null =>
  typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : null;

function sameAuto(a: AutoMotion, b: AutoMotion): boolean {
  return a.breath === b.breath && a.blink === b.blink && a.sway === b.sway;
}

function cleanAuto(v: unknown): AutoMotion | null {
  if (typeof v !== 'object' || v === null) return null;
  const o = v as Record<string, unknown>;
  const breath = num01(o.breath, 0, 2), blink = num01(o.blink, 0, 2), sway = num01(o.sway, 0, 2);
  return breath === null || blink === null || sway === null ? null : { breath, blink, sway };
}

export function createRigStore(opt: {
  templates: readonly RigTemplate[];
  storage?: Pick<Storage, 'getItem' | 'setItem'> | null;
  maxSteps?: number;
  maxBytes?: number;
}): RigStore {
  const storage = opt.storage ?? null;
  const maxSteps = Math.max(1, Math.floor(opt.maxSteps ?? 50));
  const maxBytes = opt.maxBytes ?? 256 * 1024 * 1024;
  if (opt.templates.length === 0) throw new Error('テンプレートが 1 つも渡されていません');

  const builtin: RigTemplate[] = opt.templates.map((t) => t);
  let user: RigTemplate[] = [];
  let chosenId = builtin[0].id;
  let view: RigViewState = { ...RIG_VIEW_DEFAULT, auto: { ...AUTO_DEFAULT } };
  let stack: Entry[] = [{ c: null, label: '' }];
  let at = 0;
  let live: RigCharacter | null | undefined; // preview 中の差し替え
  // 〔仮〕KEYS（スタジオ第 1 波）が作り直す: 履歴に入れる・localStorage に覚える・上限
  let motions: RigAnimation[] = [];
  const subs = new Set<(what: RigStoreEvent) => void>();

  const read = (key: string): unknown => {
    if (!storage) return null;
    try {
      const raw = storage.getItem(key);
      return raw ? JSON.parse(raw) : null;
    } catch { return null; }
  };
  const write = (key: string, v: unknown): void => {
    if (!storage) return;
    try { storage.setItem(key, JSON.stringify(v)); } catch { /* 保存できなくても動く */ }
  };

  // ---- 保存の読み戻し ----
  {
    const raw = read(TEMPLATES_KEY);
    if (Array.isArray(raw)) {
      for (const v of raw) {
        try {
          const t = templateFromUnknown(v);
          if (builtin.some((b) => b.id === t.id) || user.some((u) => u.id === t.id)) continue;
          user.push({ ...t, builtin: false });
        } catch { /* 壊れた物は無視 */ }
      }
    }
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
        ...(typeof o.bg === 'string' && (BGS as readonly string[]).includes(o.bg) ? { bg: o.bg as RigStageBg } : {}),
      };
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
      const sameView = list.find((t) => t.builtin && t.view === c.view) ?? list.find((t) => t.view === c.view);
      if (sameView) return sameView;
    }
    return list.find((t) => t.id === chosenId) ?? list[0];
  };
  let lastTemplate = resolveTemplate();

  const emit = (what: RigStoreEvent): void => { for (const cb of [...subs]) cb(what); };
  /** キャラクターが変わったあと、template が変わっていれば 'template' も出す。 */
  const afterCharacter = (): void => {
    emit('character');
    const t = resolveTemplate();
    if (t !== lastTemplate) { lastTemplate = t; emit('template'); }
  };
  const persistTemplates = (): void => write(TEMPLATES_KEY, user);
  const persistView = (): void => write(VIEW_KEY, { speed: view.speed, auto: view.auto, bg: view.bg, showBones: view.showBones });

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
    get template() { return resolveTemplate(); },
    get view() { return view; },
    get templates() { return all(); },
    get motions() { return motions; },
    get canUndo() { return at > 0; },
    get canRedo() { return at < stack.length - 1; },
    get undoLabel() { return at > 0 ? stack[at].label : null; },

    load(character) {
      stack = [{ c: character, label: '' }];
      at = 0;
      live = undefined;
      afterCharacter();
    },
    commit(next, label) {
      if (next === stack[at].c && next !== live) {
        // preview の前と同じ物: 何も変わらない 1 手は積まず、preview を解くだけ
        if (live !== undefined) { live = undefined; afterCharacter(); }
        return;
      }
      live = undefined;
      stack = stack.slice(0, at + 1);
      stack.push({ c: next, label });
      at = stack.length - 1;
      trim();
      afterCharacter();
    },
    preview(next) {
      if (next === current()) return;
      live = next;
      afterCharacter();
    },
    undo() {
      if (at <= 0) return;
      at--;
      live = undefined;
      afterCharacter();
    },
    redo() {
      if (at >= stack.length - 1) return;
      at++;
      live = undefined;
      afterCharacter();
    },
    setView(patch) {
      const next: RigViewState = { ...view };
      let changed = false;
      let persisted = false;
      for (const k of Object.keys(patch) as (keyof RigViewState)[]) {
        const v = patch[k];
        if (v === undefined) continue;
        if (k === 'auto') {
          const a = cleanAuto(v);
          if (!a || sameAuto(a, view.auto)) continue;
          next.auto = a; changed = true; persisted = true;
          continue;
        }
        let val: unknown = v;
        if (k === 'speed') { const s = num01(v, 0.25, 2); if (s === null) continue; val = s; }
        if (val === view[k]) continue;
        (next as unknown as Record<string, unknown>)[k] = val;
        changed = true;
        if (k === 'speed' || k === 'bg' || k === 'showBones') persisted = true;
      }
      if (!changed) return;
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
      if (chosenId === id) chosenId = builtin[0].id;
      persistTemplates();
      lastTemplate = resolveTemplate();
      emit('template');
    },
    addMotion(m) { if (motions.length >= RIG_MAX_MOTIONS) return false; motions = [...motions.filter((x) => x.id !== m.id), m]; emit('motions'); return true; },
    commitMotion(next) { if (!motions.some((x) => x.id === next.id)) return; motions = motions.map((x) => (x.id === next.id ? next : x)); emit('motions'); },
    previewMotion(next) { if (!motions.some((x) => x.id === next.id)) return; motions = motions.map((x) => (x.id === next.id ? next : x)); emit('motions'); },
    removeMotion(id) { motions = motions.filter((x) => x.id !== id); emit('motions'); },
    importMotions(list) { let n = 0; for (const m of list) if (store.addMotion(m, '')) n++; return n; },
    subscribe(cb) {
      subs.add(cb);
      return () => { subs.delete(cb); };
    },
  };
  return store;
}
