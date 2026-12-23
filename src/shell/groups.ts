// 画面の組（上の段の 4 つ）と、その中の画面（下の段）。DOM なし（Node で試験する）。
// Alt+数字の割り当ては workspaces.ts の WORKSPACE_IDS の並びのまま。ここの並びは、見せ方だけを決める。
import type { WorkspaceId } from './workspaces.ts';

export type GroupId = 'polish' | 'split' | 'move' | 'bulk';
export interface Group { id: GroupId; name: string; tabs: readonly WorkspaceId[] }

export const WS_GROUPS: readonly Group[] = [
  { id: 'polish', name: '整える', tabs: ['restore', 'cutout', 'color', 'vector'] },
  { id: 'split', name: '分ける', tabs: ['layers', 'parts'] },
  { id: 'move', name: '動かす', tabs: ['rig', 'scene'] },
  { id: 'bulk', name: 'まとめて', tabs: ['batch'] },
];

/** その画面の組。最初の画面（import）と書き出し（export）は、どの組にも入らない。 */
export const groupOf = (ws: WorkspaceId): GroupId | null => WS_GROUPS.find((g) => g.tabs.includes(ws))?.id ?? null;

/** 組ごとに、最後に使った画面。保存値が壊れていても、組の左端の画面になる。 */
export type LastTabs = Record<GroupId, WorkspaceId>;
export function readLastTabs(raw: unknown): LastTabs {
  const r = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>;
  return Object.fromEntries(WS_GROUPS.map((g) => [g.id, g.tabs.find((t) => t === r[g.id]) ?? g.tabs[0]])) as LastTabs;
}

/** ファイルを画面の上へ引いてきたときの文（落とすと何が起きるか）。 */
export function dropText(ws: WorkspaceId, hasImage: boolean): string {
  if (ws === 'rig' || ws === 'scene') return '絵を開く（キャラや素材は、下の画面の上に落とします）';
  return ws === 'import' || !hasImage ? '絵を開く' : 'この絵に替える';
}
