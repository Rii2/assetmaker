// 09 一括の「キャラクター」（DOM に依らない部分）。たくさんのキャラクター × 書き出しの種類を 1 回で書き出す。
// 契約は docs/assetmaker/game-contract.md §5。1 つの仕事 = キャラクター 1 体 × 種類 1 つ（スキンと動きは、その中に全部入る）。
import { animationsFor, PRESET_ANIMATIONS } from '../rig/presets/index.ts';
import { isGameUi, kindMeta, usesFps } from '../rig/ui-export-model.ts';
import type { UiKind } from '../rig/ui-export-model.ts';
import { RIG_EXPORT_DEFAULT, RIG_FPS_CHOICES } from '../rig/types.ts';
import { motionFits } from '../rig/family.ts';
import type { BuildOptions, RigAnimation, RigCharacter, RigExportJob, RigTemplate } from '../rig/types.ts';
import { cleanPath, formatBytes, formatDuration, uniquePath } from './files.ts';
import type { PickedFile } from './ui-model.ts';
import type { BatchItem } from './types.ts';

/** 書き出しの中身が変わる直しをしたら上げる（前の回の済みの印を使わず、書き出し直す）。 */
export const RIG_BATCH_VERSION = 3;
const BUILD_DEFAULT: Readonly<BuildOptions> = { splitLimbs: true, fillHidden: false, joints: 'auto' };
/** 一括は 1 体ずつ見ないので、名前の無いレイヤーは形と場所から当て、重なりの順は見た目が変わらない方にする（pro-contract.md §9）。画面の設定より勝つ。 */
export const batchBuild = (build: BuildOptions): BuildOptions => ({ ...build, guess: true, order: 'auto' });
export const RIG_BATCH_MAX = 200;
/** 選べる種類（動画と連番は 1 体ずつ見ながら作る物なので入れない）。 */
export const RIG_BATCH_KINDS: readonly UiKind[] = ['web', 'dragonbones', 'parts', 'sheet', 'godot', 'gif', 'package'];
const DIR_OF: Partial<Record<UiKind, string>> = { package: 'amchar' };
export const kindDir = (k: UiKind): string => DIR_OF[k] ?? k;
export const kindName = (k: UiKind): string => kindMeta(k).name;

export interface RigBatchSettings {
  kinds: UiKind[];
  /** 入れる動きの名前（「歩き」など。向きが違っても同じ名前の動きを使う）。null = 全部。 */
  motions: string[] | null;
  /** .amchar に入っている自分の動きも入れる。 */
  ownMotions: boolean;
  /** all = 全部のスキン（ゲーム向けの種類では替えの絵も全部）・current = 保存したときの見た目だけ。 */
  skins: 'all' | 'current';
  scale: number;
  fps: number;
  auto: boolean;
  /** PSD を組むときの素体。 */
  templateId: string;
  /** PSD の取り込みの設定（10 アニメの ① と同じ物。走らせるときに画面が入れる・ここでは覚えない）。 */
  build: BuildOptions;
}
export const RIG_BATCH_DEFAULT: Readonly<RigBatchSettings> = {
  kinds: ['web'], motions: null, ownMotions: true, skins: 'all', scale: 1, fps: RIG_EXPORT_DEFAULT.fps, auto: true, templateId: 'front-sd', build: batchBuild(BUILD_DEFAULT),
};
export const RIG_BATCH_PREFS_KEY = 'assetmaker.batch.rig';

/** プリセットの動きの名前（重なりなし・並びはプリセットの順）。 */
export const MOTION_NAMES: readonly string[] = [...new Set(PRESET_ANIMATIONS.map((a) => a.name))];

/** 覚えた設定を読む（壊れていても必ず使える物を返す）。 */
export function parseRigSettings(raw: string | null, templates: readonly Pick<RigTemplate, 'id'>[]): RigBatchSettings {
  const d = RIG_BATCH_DEFAULT;
  let o: Partial<Record<keyof RigBatchSettings, unknown>> = {};
  try { const v: unknown = raw ? JSON.parse(raw) : null; if (v && typeof v === 'object') o = v as typeof o; } catch { /* 既定 */ }
  const kinds = Array.isArray(o.kinds) ? RIG_BATCH_KINDS.filter((k) => (o.kinds as unknown[]).includes(k)) : [...d.kinds];
  const names = Array.isArray(o.motions) ? MOTION_NAMES.filter((n) => (o.motions as unknown[]).includes(n)) : null;
  return {
    kinds,
    motions: names,
    ownMotions: typeof o.ownMotions === 'boolean' ? o.ownMotions : d.ownMotions,
    skins: o.skins === 'current' ? 'current' : 'all',
    scale: [0.25, 0.5, 1, 2].includes(o.scale as number) ? (o.scale as number) : d.scale,
    fps: RIG_FPS_CHOICES.includes(o.fps as number) ? (o.fps as number) : d.fps,
    auto: typeof o.auto === 'boolean' ? o.auto : d.auto,
    templateId: templates.some((t) => t.id === o.templateId) ? (o.templateId as string) : d.templateId,
    build: { ...d.build },
  };
}

// ---- 一覧 ------------------------------------------------------------------------------------

export const isCharacterFile = (name: string): boolean => /\.(amchar|psd)$/i.test(name);

/** 一覧へ足す（同じ物・ほかの形式・上限を超えた分は足さない）。current は書き換えない。 */
export function addCharacters(current: readonly BatchItem[], incoming: readonly PickedFile[], nextId: () => string, max = RIG_BATCH_MAX): { items: BatchItem[]; added: number; unsupported: number; duplicate: number; over: number } {
  const key = (f: { path: string; bytes: number }): string => `${f.path}\u0000${f.bytes}`;
  const have = new Set(current.map(key));
  // 同じ物を入れ直したら、読む口だけ新しくする（元のファイルが書き直されると、前の口では読めなくなる）
  const fresh = new Map(incoming.map((f) => [key(f), f.read] as const));
  const items = current.map((it) => { const read = fresh.get(key(it)); return read ? { ...it, read } : it; });
  let added = 0, unsupported = 0, duplicate = 0, over = 0;
  for (const f of incoming) {
    if (!isCharacterFile(f.name)) { unsupported++; continue; }
    if (have.has(key(f))) { duplicate++; continue; }
    if (items.length >= max) { over++; continue; }
    have.add(key(f));
    items.push({ id: nextId(), name: f.name, path: f.path, bytes: f.bytes, read: f.read });
    added++;
  }
  return { items, added, unsupported, duplicate, over };
}
export function addedText(r: { unsupported: number; duplicate: number; over: number; truncated?: boolean }): string | null {
  const out: string[] = [];
  if (r.truncated) out.push('ファイルが多すぎるので、途中までしか見ていません');
  if (r.unsupported) out.push(`${r.unsupported} つは .amchar でも PSD でもないので省きました`);
  if (r.duplicate) out.push(`${r.duplicate} つは同じ物なので足しませんでした`);
  if (r.over) out.push(`${RIG_BATCH_MAX} 体を超えた ${r.over} 体は足しませんでした`);
  return out.length ? out.join('。') : null;
}

// ---- 仕事 ------------------------------------------------------------------------------------

export type RigUnitStatus = 'waiting' | 'running' | 'done' | 'kept' | 'failed' | 'cancelled';
export const RIG_UNIT_TITLE: Record<RigUnitStatus, string> = {
  waiting: '待ち', running: '処理中', done: '完了', kept: '前回済み', failed: '失敗', cancelled: '中止',
};
export interface RigUnit {
  id: string;
  item: BatchItem;
  kind: UiKind;
  /** 保存先でのフォルダ（'<キャラクター>/<種類>'）。 */
  dir: string;
}
export interface RigUnitState {
  id: string;
  status: RigUnitStatus;
  /** 完了の一言・失敗の理由。 */
  message: string;
  code?: string;
  /** 実際に書いたフォルダ。 */
  dir: string;
  files: number;
  bytes: number;
  motions: number;
  skins: number;
  ms: number;
}
export const waitingUnit = (u: RigUnit): RigUnitState => ({ id: u.id, status: 'waiting', message: '', dir: '', files: 0, bytes: 0, motions: 0, skins: 0, ms: 0 });

/** 一覧 × 種類の仕事（キャラクターごとに続けて並ぶ）。同じ名前のキャラクターはフォルダを分ける。 */
export function planUnits(items: readonly BatchItem[], s: Pick<RigBatchSettings, 'kinds'>): RigUnit[] {
  const used = new Set<string>();
  return items.flatMap((item) => {
    const p = cleanPath(item.path);
    const stem = uniquePath(used, cleanPath(p.replace(/\.(amchar|psd)$/i, '')).replace(/\.(?=[^/]*$)/g, '_')); // 「.」が残ると uniquePath が拡張子とみなす
    return s.kinds.map((kind): RigUnit => ({ id: `${item.id}/${kind}`, item, kind, dir: `${stem}/${kindDir(kind)}` }));
  });
}

/** その仕事の結果を決める物ぜんぶ（前の回の済みの印と比べる）。 */
export function unitSettings(s: RigBatchSettings, kind: UiKind, psd: boolean): string {
  const anim = kind !== 'package';
  return JSON.stringify({
    v: RIG_BATCH_VERSION, kind,
    ...(anim ? { motions: s.motions, own: s.ownMotions, skins: s.skins, scale: s.scale, auto: s.auto, ...(usesFps(kind) ? { fps: s.fps } : {}) } : {}),
    ...(psd ? { template: s.templateId, build: s.build } : {}),
  });
}

/** そのキャラクターに入れる動きと、選んだのに使えない名前。初めの一覧は、画面（10・11）と同じ animationsFor（斜めでは、手を見せる動きが斜めの形になる）。 */
export function pickMotions(s: RigBatchSettings, c: Pick<RigCharacter, 'view'>, t: Pick<RigTemplate, 'family'>, own: readonly RigAnimation[], presets: readonly RigAnimation[] = animationsFor(c.view, t.family)): { anims: RigAnimation[]; missing: string[] } {
  const ok = (a: RigAnimation): boolean => motionFits(a, c.view, t.family);
  const list = presets.filter((a) => ok(a) && (s.motions === null || s.motions.includes(a.name)));
  const have = new Set(list.map((a) => a.name));
  const ids = new Set(list.map((a) => a.id));
  const mine = s.ownMotions ? own.filter((a) => ok(a) && !ids.has(a.id)) : [];
  return { anims: [...list, ...mine], missing: s.motions === null ? [] : s.motions.filter((n) => !have.has(n)) };
}

export function unitJob(s: RigBatchSettings, kind: UiKind, c: Pick<RigCharacter, 'skins'>, anims: readonly Pick<RigAnimation, 'id'>[]): RigExportJob {
  const all = s.skins === 'all', game = isGameUi(kind);
  return {
    ...RIG_EXPORT_DEFAULT, kind, animIds: kind === 'package' ? [] : anims.map((a) => a.id), skinIds: all && !game && kind !== 'package' ? c.skins.map((k) => k.id) : [],
    fps: s.fps, scale: s.scale, auto: s.auto ? { breath: 1, blink: 1, sway: 1 } : { breath: 0, blink: 0, sway: 0 }, ...(game ? { allVariants: all } : {}),
  };
}

// ---- まとめ ----------------------------------------------------------------------------------

export interface RigBatchSummary { characters: number; kinds: number; total: number; done: number; kept: number; failed: number; cancelled: number; waiting: number; files: number; bytes: number; ms: number }
export function summarizeUnits(units: readonly RigUnit[], states: ReadonlyMap<string, RigUnitState>, ms: number): RigBatchSummary {
  const o: RigBatchSummary = { characters: new Set(units.map((u) => u.item.id)).size, kinds: new Set(units.map((u) => u.kind)).size, total: units.length, done: 0, kept: 0, failed: 0, cancelled: 0, waiting: 0, files: 0, bytes: 0, ms };
  for (const u of units) {
    const s = states.get(u.id);
    if (s?.status === 'done') { o.done++; o.files += s.files; o.bytes += s.bytes; }
    else if (s?.status === 'kept') o.kept++;
    else if (s?.status === 'failed') o.failed++;
    else if (s?.status === 'cancelled') o.cancelled++;
    else o.waiting++;
  }
  return o;
}
/** 「12 体 × 3 種類のうち 34 が完了・前回済み 2（210 ファイル・35 MB・1 分 12 秒）」。0 の項目は出さない。 */
export function rigSummaryText(s: RigBatchSummary): string {
  const parts = [`${s.characters} 体 × ${s.kinds} 種類のうち ${s.done} が完了`];
  if (s.kept) parts.push(`前回済み ${s.kept}`);
  if (s.failed) parts.push(`失敗 ${s.failed}`);
  if (s.cancelled) parts.push(`中止 ${s.cancelled}`);
  if (s.waiting) parts.push(`待ち ${s.waiting}`);
  return `${parts.join('・')}（${s.files} ファイル・${formatBytes(s.bytes)}・${formatDuration(s.ms)}）`;
}

const cell = (v: string | number): string => {
  let s = String(v);
  if (typeof v === 'string' && /^[=+\-@\t\r]/.test(s)) s = `'${s}`; // 表計算ソフトが式として読まないように
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
/** まとめの表（UTF-8・BOM 付き・CRLF。Excel でそのまま開ける）。 */
export function summaryCsv(units: readonly RigUnit[], states: ReadonlyMap<string, RigUnitState>): Uint8Array {
  const rows: (string | number)[][] = [['キャラクター', '種類', '状態', '動き', 'スキン', 'ファイル', 'バイト', '保存先', '一言']];
  for (const u of units) {
    const s = states.get(u.id) ?? waitingUnit(u);
    rows.push([u.item.path, kindName(u.kind), RIG_UNIT_TITLE[s.status], s.motions, s.skins, s.files, s.bytes, s.dir, s.message]);
  }
  return new TextEncoder().encode(`\ufeff${rows.map((r) => r.map(cell).join(',')).join('\r\n')}\r\n`);
}

/** 走らせられない理由（無ければ null）。 */
export function rigDisabledReason(o: { items: number; settings: RigBatchSettings; dest: 'folder' | 'zip'; folderChosen: boolean }): string | null {
  if (o.items === 0) return 'キャラクターを入れてください';
  if (o.settings.kinds.length === 0) return '種類を 1 つ選びます';
  if (o.settings.kinds.some((k) => k !== 'package') && o.settings.motions?.length === 0 && !o.settings.ownMotions) return '動きを 1 つ選びます';
  if (o.dest === 'folder' && !o.folderChosen) return '保存先のフォルダを選んでください';
  return null;
}
