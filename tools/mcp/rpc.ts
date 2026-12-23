// MCP（Model Context Protocol）の stdio の受け答え。1 行に 1 つの JSON-RPC。道具（tools）だけを持つ。
// 版は 2025-11-25 まで。その後の版（2026-07-28）を先に試す Claude も、知らない頼み（server/discover）に「無い」と返せば、この受け答えに切り替える。
import type { Readable, Writable } from 'node:stream';

export type Content = { type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string };
export interface ToolResult { content: Content[]; structuredContent?: Record<string, unknown>; isError?: boolean }
export interface ToolContext { signal: AbortSignal; progress(done: number, total: number, message: string): void }
export interface Tool {
  name: string; title: string; description: string; inputSchema: Record<string, unknown>;
  annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean; idempotentHint?: boolean; openWorldHint?: boolean };
  run(args: Record<string, unknown>, ctx: ToolContext): Promise<ToolResult>;
}
export const VERSIONS: readonly string[] = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
/** 1 行の上限（大きな絵は受け取らない。場所だけを受け取る）。 */
const LINE_MAX = 4_000_000;

type Id = string | number;
interface Message { jsonrpc?: string; id?: Id; method?: string; params?: Record<string, unknown> }
export function serve(tools: readonly Tool[], info: { name: string; title: string; version: string; instructions: string }, input: Readable, output: Writable): Promise<void> {
  const running = new Map<Id, AbortController>();
  const send = (m: unknown): void => { output.write(`${JSON.stringify(m)}\n`); };
  const fail = (id: Id | null, code: number, message: string): void => send({ jsonrpc: '2.0', id, error: { code, message } });
  /** 重い仕事は 1 つずつ（GPU とメモリを取り合わない）。 */
  let queue: Promise<void> = Promise.resolve();

  function callTool(id: Id, p: Record<string, unknown>): void {
    const tool = tools.find((t) => t.name === p.name);
    if (!tool) { fail(id, -32602, `その道具はありません: ${String(p.name)}`); return; }
    const args = typeof p.arguments === 'object' && p.arguments !== null && !Array.isArray(p.arguments) ? p.arguments as Record<string, unknown> : {};
    const token = (p._meta as { progressToken?: Id } | undefined)?.progressToken;
    const ctl = new AbortController(); running.set(id, ctl); let last = 0; let sent = -1;
    const ctx: ToolContext = {
      signal: ctl.signal,
      progress(done, total, message) {
        const now = Date.now(); if (token === undefined || done <= sent || (now - last < 250 && done < total)) return; // 数は必ず増やす
        last = now; sent = done; send({ jsonrpc: '2.0', method: 'notifications/progress', params: { progressToken: token, progress: done, total, message } });
      },
    };
    queue = queue.then(async () => {
      if (ctl.signal.aborted) return;
      let result: ToolResult;
      try { result = await tool.run(args, ctx); } catch (e) { result = { content: [{ type: 'text', text: e instanceof Error ? e.message : String(e) }], isError: true }; }
      if (!ctl.signal.aborted) send({ jsonrpc: '2.0', id, result }); // 中止された頼みには返事をしない
    }).finally(() => { running.delete(id); });
  }
  function take(m: Message): void {
    if (typeof m !== 'object' || m === null || Array.isArray(m) || typeof m.method !== 'string') { if (m && typeof m === 'object' && !Array.isArray(m) && 'id' in m && ('result' in m || 'error' in m)) return; fail(null, -32600, '読めない頼みです'); return; }
    const p = m.params ?? {};
    if (m.id === undefined) { if (m.method === 'notifications/cancelled') running.get(p.requestId as Id)?.abort(); return; }
    switch (m.method) {
      case 'initialize': {
        const want = String(p.protocolVersion ?? '');
        send({ jsonrpc: '2.0', id: m.id, result: { protocolVersion: VERSIONS.includes(want) ? want : VERSIONS[0], capabilities: { tools: {} }, serverInfo: { name: info.name, title: info.title, version: info.version }, instructions: info.instructions } });
        return;
      }
      case 'ping': send({ jsonrpc: '2.0', id: m.id, result: {} }); return;
      case 'tools/list': send({ jsonrpc: '2.0', id: m.id, result: { tools: tools.map(({ run: _run, ...t }) => t) } }); return;
      case 'tools/call': callTool(m.id, p); return;
      default: fail(m.id, -32601, `知らない頼みです: ${m.method}`);
    }
  }
  return new Promise((done) => {
    let buf = ''; let skip = false;
    input.setEncoding('utf8');
    input.on('data', (c: string) => {
      buf += c;
      for (let i = buf.indexOf('\n'); i >= 0; i = buf.indexOf('\n')) {
        const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
        if (skip) { skip = false; continue; }
        if (!line) continue;
        let m: Message; try { m = JSON.parse(line) as Message; } catch { fail(null, -32700, 'JSON が読めません'); continue; }
        take(m);
      }
      if (buf.length > LINE_MAX) { if (!skip) fail(null, -32600, '1 行が長すぎます'); buf = ''; skip = true; }
    });
    const end = (): void => { for (const c of running.values()) c.abort(); done(); };
    input.on('end', end); input.on('close', end); input.on('error', end);
  });
}
