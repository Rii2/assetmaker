// ComfyUI への橋渡しの一覧を AI サーバから読む（契約 docs/assetmaker/more-contract.md §4）。流すのは job-client の runAiJob('/api/comfy/run')。
// 接続先は 127.0.0.1 / localhost の http だけ受け付ける。DOM を使わない。
import { aiDownText, askAi, isLocalAiUrl } from '../restore/client.ts';

export type ComfyInput = 'image' | 'image2' | 'prompt' | 'negative' | 'seed' | 'checkpoint' | 'denoise';
/** mask = 2 枚目は「塗り直す所」の印（中割りには使わない）。 */
export interface ComfyWorkflow { id: string; name: string; note: string; inputs: ComfyInput[]; includesEnds: boolean; mask?: boolean }
export interface ComfyListing { available: boolean; reason: string | null; workflows: ComfyWorkflow[] }

const INPUTS: readonly ComfyInput[] = ['image', 'image2', 'prompt', 'negative', 'seed', 'checkpoint', 'denoise'];

/** 一覧。AI サーバが無い・古い・ComfyUI の設定が無いときは available false（投げない）。 */
export async function listComfyWorkflows(o: { baseUrl: string; fetch?: typeof fetch; signal?: AbortSignal }): Promise<ComfyListing> {
  const none = (reason: string): ComfyListing => ({ available: false, reason, workflows: [] });
  if (!isLocalAiUrl(o.baseUrl)) return none('AI サーバの接続先は自分の PC（127.0.0.1）だけです');
  let body: unknown;
  try {
    const res = await (o.fetch ?? fetch)(`${o.baseUrl.replace(/\/+$/, '')}/api/comfy/workflows`, { signal: o.signal });
    if (res.status === 404) return none('AI サーバが古いようです（ComfyUI の口がありません）');
    if (!res.ok) return none(`AI サーバが ${res.status} を返しました`);
    body = await res.json();
  } catch {
    askAi();
    return none(aiDownText('AI サーバに接続できません（ai-server を起こしてください）'));
  }
  const b = body as { available?: unknown; reason?: unknown; workflows?: unknown };
  const workflows = workflowsFrom(b.workflows);
  return { available: b.available === true, reason: typeof b.reason === 'string' ? b.reason : null, workflows };
}

/** キー 2 枚の間を作る物（image と image2 の両方を受ける）。 */
export const isPairWorkflow = (w: ComfyWorkflow): boolean => !w.mask && w.inputs.includes('image') && w.inputs.includes('image2');

function workflowsFrom(list: unknown): ComfyWorkflow[] {
  const out: ComfyWorkflow[] = [];
  for (const w of Array.isArray(list) ? list : []) {
    const x = w as { id?: unknown; name?: unknown; note?: unknown; inputs?: unknown; includes_ends?: unknown; mask?: unknown };
    if (typeof x?.id !== 'string' || !/^[a-z0-9][a-z0-9_-]{0,40}$/.test(x.id)) continue;
    out.push({
      id: x.id, name: String(x.name ?? x.id).slice(0, 60), note: String(x.note ?? '').slice(0, 200),
      inputs: (Array.isArray(x.inputs) ? x.inputs : []).filter((s): s is ComfyInput => INPUTS.includes(s as ComfyInput)),
      includesEnds: x.includes_ends !== false, ...(x.mask === true ? { mask: true } : {}),
    });
  }
  return out;
}

// ---- 目と口の差分（docs/assetmaker/face-contract.md §9）---------------------------------------------

/** AI サーバが持っている、塗った所だけを描き直す手順。 */
export const FACE_WORKFLOW = 'assetmaker-face';
/** no_server = AI サーバに届かない・old_server = この口が無い・not_running = ComfyUI が動いていない・no_model = モデルが無い。 */
export type FaceAiState = 'ready' | 'no_model' | 'not_running' | 'bad_url' | 'no_server' | 'old_server';
export interface FaceAiStatus { state: FaceAiState; reason: string | null; checkpoints: string[]; workflows: ComfyWorkflow[] }

/** 目と口の差分を作れるか。投げない。 */
export async function faceAiStatus(o: { baseUrl: string; fetch?: typeof fetch; signal?: AbortSignal }): Promise<FaceAiStatus> {
  const none = (state: FaceAiState, reason: string | null = null): FaceAiStatus => ({ state, reason, checkpoints: [], workflows: [] });
  if (!isLocalAiUrl(o.baseUrl)) return none('no_server', 'AI サーバの接続先は自分の PC（127.0.0.1）だけです');
  let body: unknown;
  try {
    const res = await (o.fetch ?? fetch)(`${o.baseUrl.replace(/\/+$/, '')}/api/comfy/face`, { signal: o.signal });
    if (res.status === 404) return none('old_server');
    if (!res.ok) return none('no_server', `AI サーバが ${res.status} を返しました`);
    body = await res.json();
  } catch {
    return none('no_server');
  }
  const b = (body ?? {}) as { state?: unknown; reason?: unknown; checkpoints?: unknown; workflows?: unknown };
  const state = (['ready', 'no_model', 'not_running', 'bad_url'] as const).find((s) => s === b.state);
  if (!state) return none('old_server');
  return {
    state, reason: typeof b.reason === 'string' ? b.reason.slice(0, 300) : null,
    checkpoints: (Array.isArray(b.checkpoints) ? b.checkpoints : []).filter((s): s is string => typeof s === 'string' && s !== '').slice(0, 500),
    workflows: workflowsFrom(b.workflows),
  };
}
