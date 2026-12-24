// ④ 書き出しの純粋な部分（DOM・CSS を読まない。Node で試験する）。
import { RIG_EXPORT_DEFAULT } from './types.ts';
import type { AutoMotion, RigAnimation, RigExportJob, RigExportKind, RigExportMeasure, RigExportSound } from './types.ts';
import type { RigGuide } from './ui-types.ts';

export type UiKind = Exclude<RigExportKind, 'template-psd'>;
export const KIND_META: readonly { kind: UiKind; name: string; desc: string; status: string }[] = [
  { kind: 'sheet', name: 'スプライトシート', desc: 'PNG とコマの位置の JSON。ゲーム用', status: 'スプライトシート' },
  { kind: 'godot', name: 'Godot', desc: 'Godot 4 の SpriteFrames と場面。そのまま開ける', status: 'Godot' },
  { kind: 'frames', name: '連番 PNG', desc: '1 コマ 1 枚の PNG（ZIP）。動画用', status: '連番 PNG' },
  { kind: 'web', name: 'Web ゲーム', desc: '骨のまま動く形式と再生プログラム。demo.html ですぐ試せる', status: 'Web ゲーム' },
  { kind: 'dragonbones', name: 'DragonBones', desc: 'DragonBones 5.5 の骨・スキン・動き。対応するエンジンで読める', status: 'DragonBones' },
  { kind: 'parts', name: 'パーツ別シート', desc: '髪・服ごとのシート。ゲームの中で重ねて着せ替える', status: 'パーツ別シート' },
  { kind: 'gif', name: 'GIF', desc: '256 色・確認や SNS 用', status: 'GIF' },
  { kind: 'apng', name: 'APNG', desc: 'フルカラーで透明も使える', status: 'APNG' },
  { kind: 'mp4', name: 'MP4', desc: '動画（H.264）。透明は背景色で塗る', status: 'MP4' },
  { kind: 'webm', name: 'WebM', desc: '動画（VP9）。透明も使える', status: 'WebM' },
  { kind: 'package', name: 'キャラクター', desc: '絵・関節・スキンをまとめて保存。続きから開ける', status: 'キャラクター' },
  { kind: 'psd', name: 'PSD', desc: '素体の名前のレイヤーで書き出す', status: 'PSD' },
];
/** 種類の札の段ごとの数（意味でまとめる: ゲーム用 3 + 3・共有用 2・動画 2・保存用 2）。KIND_META の並びの先頭から数える。 */
export const KIND_ROWS: readonly number[] = [3, 3, 2, 2, 2];
/** ゲームの中で動かす・着せ替える種類（コマに焼かないか、パーツごとに分ける）。 */
export const isGameUi = (k: UiKind): boolean => k === 'web' || k === 'dragonbones' || k === 'parts';
/** コマ数・余白・背景・左右反転が効く種類か。web と dragonbones は骨のまま・parts は背景と反転が無い。 */
export const usesFps = (k: UiKind): boolean => usesAnims(k) && k !== 'web' && k !== 'dragonbones';
export const usesAnims = (k: UiKind): boolean => isGameUi(k) || k === 'sheet' || k === 'godot' || k === 'frames' || k === 'gif' || k === 'apng' || k === 'mp4' || k === 'webm';
export const kindMeta = (k: UiKind) => KIND_META.find((m) => m.kind === k) ?? KIND_META[0];

export const SCALE_CHOICES: readonly number[] = [0.25, 0.5, 1, 2];
export const scaleText = (s: number): string => `${Math.round(s * 100)}%`;

export type SkinMode = 'current' | 'pick' | 'all';
export interface ExportUi {
  kind: UiKind;
  animIds: string[];
  /** 利用者が一覧を触ったか（触るまでは、今の動きに追いつく）。 */
  animTouched: boolean;
  skinMode: SkinMode;
  skinPick: string[];
  fps: number;
  scale: number;
  padding: number;
  bgMode: 'clear' | 'color';
  /** '#rrggbb' */
  bgColor: string;
  flipX: boolean;
  autoOn: boolean;
  sheetLayout: 'per-anim' | 'all-in-one';
  /** 連番の名前の型（OpenToonz・Tahoma2D 向けは 名前.0001.png）。 */
  frameNames: 'plain' | 'toonz';
  /** ゲーム向け: 全部の替えの絵とスキンを入れる。 */
  allVariants: boolean;
  /** シート: コマごとに透明な縁を切って詰める。 */
  trim: boolean;
  /** MP4・WebM: 動きに敷いた音を入れる。 */
  sound: boolean;
}
export const EXPORT_UI_DEFAULT: Readonly<ExportUi> = {
  kind: 'sheet', animIds: [], animTouched: false, skinMode: 'current', skinPick: [], fps: RIG_EXPORT_DEFAULT.fps, scale: 1,
  padding: RIG_EXPORT_DEFAULT.padding, bgMode: 'clear', bgColor: '#ffffff', flipX: false, autoOn: true, sheetLayout: 'per-anim', frameNames: 'plain', allVariants: true,
  trim: false, sound: true,
};

export function hexToRgb(hex: string): [number, number, number] {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex.trim());
  if (!m) return [255, 255, 255];
  return [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)];
}

/** 今 再生している物（なしなら、その向きの待機 = 先頭）。 */
export function defaultAnimIds(animId: string | null, anims: readonly Pick<RigAnimation, 'id'>[]): string[] {
  if (animId && anims.some((a) => a.id === animId)) return [animId];
  return anims.length ? [anims[0].id] : [];
}
/** 一覧に無い id を落とす（向きが変わったとき）。順は anims の順。 */
export function syncAnimIds(ids: readonly string[], anims: readonly Pick<RigAnimation, 'id'>[]): string[] {
  const set = new Set(ids);
  return anims.filter((a) => set.has(a.id)).map((a) => a.id);
}

/** 画面の状態 → worker へ渡す RigExportJob。 */
export function buildJob(ui: ExportUi, skinIds: readonly string[], viewAuto: AutoMotion, anims: readonly Pick<RigAnimation, 'id'>[]): RigExportJob {
  const anim = usesAnims(ui.kind);
  const game = isGameUi(ui.kind);
  const all = game && ui.allVariants;
  let skins: string[] = [];
  if (all) skins = []; // 全部入れるので、選ばない
  else if (anim && ui.skinMode === 'all') skins = [...skinIds];
  else if (anim && ui.skinMode === 'pick') { const set = new Set(ui.skinPick); skins = skinIds.filter((id) => set.has(id)); }
  return {
    kind: ui.kind,
    animIds: anim ? syncAnimIds(ui.animIds, anims) : [],
    skinIds: skins,
    fps: ui.fps,
    scale: ui.scale,
    padding: ui.padding,
    background: !game && ui.bgMode === 'color' ? hexToRgb(ui.bgColor) : null,
    flipX: !game && ui.flipX,
    auto: ui.autoOn ? { ...viewAuto } : { breath: 0, blink: 0, sway: 0 },
    sheetLayout: ui.sheetLayout,
    frameNames: ui.kind === 'frames' ? ui.frameNames : 'plain',
    ...(game ? { allVariants: all } : {}),
    ...(ui.kind === 'sheet' && ui.trim ? { trim: true } : {}),
    maxSheet: RIG_EXPORT_DEFAULT.maxSheet,
  };
}

// ---- 音・合図・コマ数の知らせ（docs/assetmaker/pro-ui-spec.md §8）----

/** 音を入れられる種類。 */
export const usesSound = (k: UiKind): boolean => k === 'mp4' || k === 'webm';
type GetGuide = (motionId: string) => RigGuide | null;
/** 選んだ動きのうち、音のある物（音量 0 は、無いのと同じ）。 */
export const soundIds = (animIds: readonly string[], get: GetGuide): string[] => animIds.filter((id) => (get(id)?.volume ?? 0) > 0);
/** 書き出しに渡す音。種類が動画で、「音を入れる」が入の時だけ。 */
export function soundsFor(job: Pick<RigExportJob, 'kind' | 'animIds'>, on: boolean, get: GetGuide): RigExportSound[] {
  if (!on || job.kind === 'template-psd' || !usesSound(job.kind)) return [];
  return soundIds(job.animIds, get).flatMap((animId) => {
    const g = get(animId);
    return g ? [{ animId, channels: [...g.pcm.channels], offset: g.offset, volume: g.volume }] : [];
  });
}
/** 音の無い動きも選んでいる時の 1 行。 */
export const soundNote = (picked: number, withSound: number): string => (withSound > 0 && withSound < picked ? `音のある動き（${picked} 本のうち ${withSound} 本）だけに入ります` : '');

/** GIF は 1/100 秒きざみなので、50 コマより細かくできない。 */
export const gifFpsNote = (ui: Pick<ExportUi, 'kind' | 'fps'>): string => (ui.kind === 'gif' && ui.fps > 50 ? 'GIF は 50 コマで作ります' : '');

/** 付けた合図が入る種類の時の 1 行（動きに付けた合図だけを数える）。 */
export function eventsNote(kind: UiKind, animIds: readonly string[], anims: readonly Pick<RigAnimation, 'id' | 'events'>[]): string {
  if (kind !== 'sheet' && kind !== 'godot' && kind !== 'web' && kind !== 'dragonbones') return '';
  const set = new Set(animIds);
  const n = anims.reduce((sum, a) => sum + (set.has(a.id) ? a.events?.length ?? 0 : 0), 0);
  return n > 0 ? `合図 ${n} つも入ります` : '';
}

export const nf = (n: number): string => Math.round(n).toLocaleString('en-US');

/** 見積もりの 1 行を意味の切れ目ごとに分けた物（折り返しは切れ目だけ）。trim = 余白を詰める（シートの大きさは、詰めるまで分からない）。 */
export function measureChunks(m: RigExportMeasure, trim = false): string[] {
  // 骨のまま渡す種類（web・dragonbones）は、コマの大きさが無い
  const out = m.cellW > 0 ? [`${nf(m.frames)} コマ`, `1 コマ ${nf(m.cellW)} × ${nf(m.cellH)} px`] : [];
  if (trim) out.push('シートは詰めた大きさ');
  else if (m.sheets.length === 1) out.push(`シート ${nf(m.sheets[0].w)} × ${nf(m.sheets[0].h)} px`);
  else if (m.sheets.length > 1) {
    const w = Math.max(...m.sheets.map((s) => s.w));
    const h = Math.max(...m.sheets.map((s) => s.h));
    out.push(`シート ${m.sheets.length} 枚（最大 ${nf(w)} × ${nf(h)} px）`);
  }
  out.push(`${nf(m.files)} ファイル`);
  return out;
}
export const measureText = (m: RigExportMeasure): string => measureChunks(m).join('・');
export const TOO_BIG_TEXT = '大きすぎます。大きさかコマ数を下げてください';

/** 書き出せない理由（無ければ null）。 */
export function exportReason(ui: ExportUi, job: RigExportJob, skinCount: number, m: RigExportMeasure | null): string | null {
  if (usesAnims(ui.kind)) {
    if (job.animIds.length === 0) return 'アニメーションを 1 つ選びます';
    if (skinCount > 0 && ui.skinMode === 'pick' && !job.allVariants && job.skinIds.length === 0) return 'スキンを 1 つ選びます';
    if (m?.tooBig) return TOO_BIG_TEXT;
  }
  return null;
}

export function mimeOf(name: string): string {
  const ext = name.slice(name.lastIndexOf('.') + 1).toLowerCase();
  switch (ext) {
    case 'png': return 'image/png';
    case 'gif': return 'image/gif';
    case 'json': return 'application/json';
    case 'zip': return 'application/zip';
    case 'psd': return 'image/vnd.adobe.photoshop';
    case 'mp4': return 'video/mp4';
    case 'webm': return 'video/webm';
    default: return 'application/octet-stream';
  }
}
export const savedText = (name: string): string => `${name} を保存しました`;

/** 見積もりを取り直す必要があるかを見る署名（設定・キャラクター・自動の動きが同じなら同じ文字列）。 */
export function jobSig(job: RigExportJob): string {
  return JSON.stringify(job);
}
