// 一括の手順（プリセット）の置き場（localStorage 互換の getItem / setItem だけに依存）。契約 §5.2。
import { normalizeWorkflow, WORKFLOW_NAME_MAX } from './workflow.ts';
import { WORKFLOWS_MAX } from './types.ts';
import type { SavedWorkflow, Workflow } from './types.ts';

export interface WorkflowLibrary {
  /** 新しい順。 */
  list(): SavedWorkflow[];
  /** 同じ名前があれば「名前 2」。上限（WORKFLOWS_MAX）に達していたら Error（古い物は黙って消さない）。 */
  save(w: Workflow): SavedWorkflow;
  rename(id: string, name: string): void;
  remove(id: string): void;
  get(id: string): SavedWorkflow | null;
}

const LIMIT_MESSAGE = `プリセットは ${WORKFLOWS_MAX} 件までです`;

function sanitize(raw: unknown): SavedWorkflow[] {
  if (!Array.isArray(raw)) return [];
  const out: SavedWorkflow[] = [];
  const ids = new Set<string>();
  for (const e of raw) {
    if (!e || typeof e !== 'object') continue;
    const { id, workflow, createdAt } = e as Record<string, unknown>;
    if (typeof id !== 'string' || typeof createdAt !== 'number' || !workflow || typeof workflow !== 'object') continue;
    if ((workflow as Record<string, unknown>).format !== 'assetmaker-workflow') continue;
    if (ids.has(id)) continue; // 同じ id は先の 1 件だけ（改名・削除が取り違えないように）
    ids.add(id);
    out.push({ id, workflow: normalizeWorkflow(workflow as Workflow), createdAt });
  }
  return out;
}

export function createWorkflowLibrary(storage: Pick<Storage, 'getItem' | 'setItem'>, key = 'assetmaker.workflows'): WorkflowLibrary {
  let counter = 0;
  // 古い物が先（保存した順）。
  const load = (): SavedWorkflow[] => {
    try {
      const s = storage.getItem(key);
      if (!s) return [];
      return sanitize(JSON.parse(s));
    } catch {
      return [];
    }
  };
  const store = (items: SavedWorkflow[]) => {
    try {
      storage.setItem(key, JSON.stringify(items));
    } catch {
      throw new Error('プリセットを保存できませんでした（ブラウザの保存容量がいっぱいです）');
    }
  };
  const uniqueName = (items: SavedWorkflow[], base: string, ignoreId?: string) => {
    const taken = new Set(items.filter((p) => p.id !== ignoreId).map((p) => p.workflow.name));
    if (!taken.has(base)) return base;
    for (let i = 2; ; i++) {
      const cand = `${base.slice(0, WORKFLOW_NAME_MAX - String(i).length - 1)} ${i}`;
      if (!taken.has(cand)) return cand;
    }
  };
  return {
    list: () => load().reverse(),
    save(w) {
      const items = load();
      if (items.length >= WORKFLOWS_MAX) throw new Error(LIMIT_MESSAGE);
      const n = normalizeWorkflow(w);
      const saved: SavedWorkflow = {
        id: `${Date.now().toString(36)}-${(counter++).toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
        workflow: { ...n, name: uniqueName(items, n.name) },
        createdAt: Date.now(),
      };
      items.push(saved);
      store(items);
      return saved;
    },
    rename(id, name) {
      const items = load();
      const p = items.find((x) => x.id === id);
      if (!p) return;
      const clean = normalizeWorkflow({ ...p.workflow, name }).name;
      p.workflow = { ...p.workflow, name: uniqueName(items, clean, id) };
      store(items);
    },
    remove(id) {
      const items = load();
      const next = items.filter((x) => x.id !== id);
      if (next.length !== items.length) store(next);
    },
    get: (id) => load().find((x) => x.id === id) ?? null,
  };
}
