// 「キャラクター」の一括の実行（DOM に依らない）。書き出しの中身は RigPort（rig-worker）、保存先は UnitSink として外から渡る。
import type { MotionSound, RigAnimation, RigCharacter, RigExportFile, RigExportJob, RigTemplate } from '../rig/types.ts';
import { formatDuration } from './files.ts';
import { errText } from './fs.ts';
import { pickMotions, unitJob, unitSettings, waitingUnit } from './rig-model.ts';
import type { RigBatchSettings, RigUnit, RigUnitState } from './rig-model.ts';
import type { UnitSink } from './rig-sink.ts';
import { BatchError } from './types.ts';
import type { LogLine } from './types.ts';

export interface OpenedCharacter { character: RigCharacter; template: RigTemplate; motions: RigAnimation[]; notes: string[]; /** .amchar に入っていた、動きに敷いた音。.amchar に書き直す時に、そのまま渡す。 */ sounds?: MotionSound[] }
export interface RigPort {
  /** .amchar か PSD を開く。PSD は、設定の素体と取り込みの設定で組む。 */
  open(bytes: Uint8Array, name: string, settings: Pick<RigBatchSettings, 'templateId' | 'build'>, signal: AbortSignal): Promise<OpenedCharacter>;
  /** 1 つの種類を書き出す（ZIP にまとめない）。 */
  export(job: RigExportJob, o: OpenedCharacter, anims: RigAnimation[], signal: AbortSignal, onProgress: (ratio: number, text: string) => void): Promise<{ files: RigExportFile[]; notes: string[] }>;
}
export interface RigRunOptions {
  signal: AbortSignal;
  /** all = 全部・rest = まだの物と、失敗・中止した物だけ。 */
  which: 'all' | 'rest';
  previous?: ReadonlyMap<string, RigUnitState>;
  onState(u: RigUnit, s: RigUnitState): void;
  onProgress(u: RigUnit, ratio: number, text: string): void;
  onLog(l: LogLine): void;
  now?(): number;
}
export type RigStop = 'cancel' | 'zip' | 'write' | null;

const hex = (b: ArrayBuffer): string => [...new Uint8Array(b)].map((v) => v.toString(16).padStart(2, '0')).join('');
/** 元のファイルの中身と設定から作る印。どちらかが変われば書き出し直す。 */
export async function unitKey(bytes: Uint8Array, settings: string): Promise<string> {
  const a = hex(await crypto.subtle.digest('SHA-256', bytes as BufferSource));
  return hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${a}\n${settings}`)));
}

const settled = (s: RigUnitState | undefined): boolean => s?.status === 'done' || s?.status === 'kept';

export async function runRigBatch(units: readonly RigUnit[], settings: RigBatchSettings, port: RigPort, sink: UnitSink, o: RigRunOptions): Promise<{ states: Map<string, RigUnitState>; stopped: RigStop }> {
  const now = o.now ?? Date.now;
  const states = new Map<string, RigUnitState>();
  for (const u of units) states.set(u.id, (o.which === 'rest' && o.previous?.get(u.id)) || waitingUnit(u));
  const log = (level: LogLine['level'], u: RigUnit | null, text: string): void => o.onLog({ at: now(), level, item: u ? u.dir : null, text });
  const put = (u: RigUnit, s: Partial<RigUnitState>): void => { const v = { ...waitingUnit(u), ...s }; states.set(u.id, v); o.onState(u, v); };
  const isCancel = (e: unknown): boolean => o.signal.aborted || (e as { code?: string } | null)?.code === 'cancelled';
  const reason = (e: unknown): { code: string; message: string } => ({ code: String((e as { code?: unknown } | null)?.code ?? 'internal'), message: e instanceof Error && e.message ? e.message : String(e) });

  const todo = units.filter((u) => !settled(states.get(u.id)));
  log('info', null, `${todo.length} 件を書き出します`);
  let stopped: RigStop = null;
  let badWrites = 0;
  /** 今のキャラクター。読む・開くは 1 体に 1 回だけで、次の体に移ったら前の絵を手放す。開けなかった体は、残りの種類も同じ理由で失敗にする。 */
  let cur: { id: string; bytes: Uint8Array | null; got: OpenedCharacter | null; bad: { code: string; message: string } | null } = { id: '', bytes: null, got: null, bad: null };

  for (const u of todo) {
    if (o.signal.aborted) { stopped = 'cancel'; break; }
    const t0 = now();
    const psd = /\.psd$/i.test(u.item.name);
    put(u, { status: 'running', message: '' });
    try {
      if (cur.id !== u.item.id) cur = { id: u.item.id, bytes: null, got: null, bad: null };
      if (cur.bad) throw new BatchError(cur.bad.code, cur.bad.message);
      if (!cur.bytes) {
        try { cur.bytes = await u.item.read(); } catch (e) {
          cur.bad = { code: 'unreadable', message: `読めませんでした: ${errText(e)}` };
          throw new BatchError(cur.bad.code, cur.bad.message);
        }
      }
      const key = await unitKey(cur.bytes, unitSettings(settings, u.kind, psd));
      const old = await sink.find(u.dir, key);
      if (old) {
        put(u, { status: 'kept', message: '同じ中身で書き出してあります', dir: old.dir, files: old.mark.files.length, bytes: old.mark.files.reduce((n, f) => n + f.bytes, 0), motions: old.mark.motions, skins: old.mark.skins, ms: now() - t0 });
        log('info', u, '前の回に書き出してあるので飛ばしました');
        continue;
      }
      if (!cur.got) {
        o.onProgress(u, 0, '開いています');
        try { cur.got = await port.open(cur.bytes, u.item.name, settings, o.signal); } catch (e) {
          if (!isCancel(e)) cur.bad = reason(e);
          throw e;
        }
        for (const n of cur.got.notes) log('info', u, n);
      }
      const got = cur.got;
      const { character, template, motions } = got;
      const { anims, missing } = u.kind === 'package' ? { anims: motions, missing: [] } : pickMotions(settings, character, template, motions);
      if (u.kind !== 'package' && anims.length === 0) throw new BatchError('empty', 'このキャラクターの向きに使える動きが選ばれていません');
      const r = await port.export(unitJob(settings, u.kind, character, anims), got, anims, o.signal, (ratio, text) => o.onProgress(u, ratio, text));
      if (o.signal.aborted) throw new BatchError('cancelled', '中止しました'); // 書き始めたら、その 1 件は書き切る
      const skins = settings.skins === 'all' || u.kind === 'package' ? character.skins.length : 0;
      const count = u.kind === 'package' ? motions.length : anims.length;
      const dir = await sink.write(u.dir, r.files, { key, motions: count, skins });
      badWrites = 0;
      const notes = [...(missing.length ? [`「${missing.join('」「')}」は、この向きには無いので入っていません`] : []), ...r.notes];
      for (const n of notes) log('warn', u, n);
      const ms = now() - t0;
      put(u, { status: 'done', message: notes.join('。'), dir, files: r.files.length, bytes: r.files.reduce((n, f) => n + f.data.length, 0), motions: count, skins, ms });
      log('info', u, `${r.files.length} ファイル・${formatDuration(ms)}`);
    } catch (e) {
      if (isCancel(e)) {
        put(u, { status: 'cancelled', message: '中止しました', code: 'cancelled', ms: now() - t0 });
        stopped = 'cancel';
        break;
      }
      const { code, message } = reason(e);
      if (code === 'zip_full') {
        put(u, {}); // 書けていないので、待ちのまま（保存先を変えて続けられる）
        log('error', null, 'ZIP がいっぱいなので止めました');
        stopped = 'zip';
        break;
      }
      put(u, { status: 'failed', message, code, ms: now() - t0 });
      log('error', u, `失敗: ${message}`);
      badWrites = code === 'write_failed' ? badWrites + 1 : 0;
      if (badWrites >= 2) {
        stopped = 'write';
        log('error', null, '続けて書き込めなかったので止めました。保存先の空きと権限を確かめてください');
        break;
      }
    }
    await new Promise<void>((r) => setTimeout(r, 0));
  }
  if (stopped === 'cancel') log('warn', null, '中止しました');
  return { states, stopped };
}
