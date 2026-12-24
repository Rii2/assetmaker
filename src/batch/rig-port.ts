// 「キャラクター」の一括から rig-worker を使う口（10 アニメとは別の worker。10 で編集していても止まらない）。
import { BUILTIN_TEMPLATES } from '../rig/templates.ts';
import { createRequester } from '../rig/requester.ts';
import { errorCodeOf, errorText } from '../rig/panel-model.ts';
import type { ErrorContext } from '../rig/panel-model.ts';
import type { RigCall, RigProgressFn, RigRequestBody } from '../rig/ui-types.ts';
import type { RigCharacter, RigReply, RigTemplate } from '../rig/types.ts';
import { BatchError } from './types.ts';
import type { RigPort } from './rig-runner.ts';

/** .amchar に素体が入っていないとき（内蔵の素体で作った物）に使う素体。store.ts の選び方と同じ。 */
export function templateOf(c: Pick<RigCharacter, 'templateId' | 'view' | 'family'>, own: RigTemplate | null, list: readonly RigTemplate[] = BUILTIN_TEMPLATES): RigTemplate {
  return own ?? list.find((t) => t.id === c.templateId) ?? list.find((t) => t.view === c.view && t.family === c.family) ?? list.find((t) => t.view === c.view) ?? list[0];
}

export function createRigPort(makeWorker?: () => Worker): RigPort & { dispose(): void } {
  const r = createRequester(makeWorker);
  async function ask<T extends RigReply['type']>(req: RigRequestBody, signal: AbortSignal, context: ErrorContext, onProgress?: RigProgressFn): Promise<Extract<RigReply, { type: T }>> {
    if (signal.aborted) throw new BatchError('cancelled', '中止しました');
    const call: RigCall<Extract<RigReply, { type: T }>> = r.request<T>(req, onProgress);
    const stop = (): void => call.cancel();
    signal.addEventListener('abort', stop);
    try { return await call.promise; } catch (e) {
      const code = errorCodeOf(e);
      throw new BatchError(code, errorText(code, context, e instanceof Error ? e.message : undefined));
    } finally { signal.removeEventListener('abort', stop); }
  }
  return {
    async open(bytes, name, { templateId, build }, signal) {
      if (/\.amchar$/i.test(name)) {
        const u = await ask<'unpacked'>({ type: 'unpack', bytes }, signal, 'amchar');
        return { character: u.character, template: templateOf(u.character, u.template), motions: u.motions, notes: [], ...(u.sounds ? { sounds: u.sounds } : {}) };
      }
      const template = BUILTIN_TEMPLATES.find((t) => t.id === templateId) ?? BUILTIN_TEMPLATES[0];
      const base = name.replace(/\.[^.]+$/, '');
      const s = await ask<'source'>({ type: 'psd', bytes, name: base }, signal, 'psd');
      const c = await ask<'character'>({ type: 'build', source: s.source, template, options: build }, signal, 'psd-build');
      return { character: c.character, template, motions: [], notes: c.notes };
    },
    async export(job, o, anims, signal, onProgress) {
      const f = await ask<'files'>({ type: 'export', job, character: o.character, template: o.template, animations: anims, loose: true, ...(job.kind === 'package' && o.sounds ? { guides: o.sounds } : {}) }, signal, 'export', (d, t, l) => onProgress(t > 0 ? d / t : 0, l));
      return { files: f.files, notes: f.notes ?? [] };
    },
    dispose: () => r.dispose(),
  };
}
