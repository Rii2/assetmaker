// ③ 動きと着せ替えの純粋な部分（DOM・CSS を読まない。Node で試験する）。
import { motionFits, slotLabel, slotsBackToFront } from './family.ts';
import { MOTION_MAX_SECONDS, MOTION_MIN_SECONDS } from './pose-types.ts';
import { AMMOTION_MAX_BYTES } from './motion-edit.ts';
import { MOTION_GROUP_TITLE, RIG_MAX_MOTIONS, RIG_MAX_SKINS, RIG_NAME_MAX, RigError } from './types.ts';
import { REST_BONE } from './types.ts';
import type { AutoMotion, Key, MotionGroup, RigAnimation, FramePose, RigCharacter, RigFamily, RigTemplate, RigView, Skin } from './types.ts';

export const AUTO_ROWS: readonly { key: keyof AutoMotion; label: string }[] = [
  { key: 'breath', label: '呼吸' },
  { key: 'blink', label: 'まばたき' },
  { key: 'sway', label: '揺れ' },
];

/** 自動の動きの強さの更新（0〜2 に収める）。 */
export function withAuto(auto: AutoMotion, key: keyof AutoMotion, v: number): AutoMotion {
  const x = Number.isFinite(v) ? Math.min(2, Math.max(0, v)) : 0;
  return { ...auto, [key]: x };
}
/** スイッチを入れたときに戻す強さ（強さの欄で決めてあればそれ・無ければ 1）。 */
export function switchOn(prev: number): number { return prev > 0 ? prev : 1; }
export const autoPercent = (v: number): string => `${Math.round(v * 100)}%`;

/** 「スキン 3」のような名前。いまの数 + 1 から始めて、重なれば番号を進める。 */
export function nextSkinName(skins: readonly Pick<Skin, 'name'>[]): string {
  const names = new Set(skins.map((s) => s.name));
  let n = skins.length + 1;
  while (names.has(`スキン ${n}`)) n++;
  return `スキン ${n}`;
}
export const canAddSkin = (c: RigCharacter): boolean => c.skins.length < RIG_MAX_SKINS && Object.keys(c.slots).length > 0;

export interface VariantRow { slotId: string; label: string; count: number; activeName: string }
/** 絵のあるスロットを、バリエーションの多い順 → 手前の順で。 */
export function variantRows(c: RigCharacter, t: RigTemplate): VariantRow[] {
  const front = [...slotsBackToFront(c, t)].reverse();
  const rows: (VariantRow & { i: number })[] = [];
  front.forEach((def, i) => {
    const content = c.slots[def.id];
    if (!content || content.variants.length === 0) return;
    const cur = content.active === -1 ? null : (content.variants[content.active] ?? null);
    rows.push({ slotId: def.id, label: slotLabel(t, def), count: content.variants.length, activeName: cur ? cur.name : 'なし', i });
  });
  rows.sort((a, b) => b.count - a.count || a.i - b.i);
  return rows.map(({ i: _i, ...r }) => r);
}

/** 「開いている画像を足す」が選べない理由（選べるなら null）。 */
export const openImageReason = (open: boolean): string | null => (open ? null : '画像を開くと使えます');

export function totalVariants(c: RigCharacter): number {
  let n = 0;
  for (const s of Object.values(c.slots)) n += s.variants.length;
  return n;
}

/** 段の見出しの右の文（「歩き・スキン 2」）。 */
export function motionStatus(animName: string | null, skinCount: number): string {
  const parts = [animName ?? '基準の姿勢'];
  if (skinCount > 0) parts.push(`スキン ${skinCount}`);
  return parts.join('・');
}

export function psdBaseName(fileName: string): string {
  return fileName.replace(/\.[^./\\]+$/, '') || fileName;
}

/** 足したあとの 1 行。notes があればそれ（「・」でつなぐ）、無ければ枚数。 */
export function addedLine(notes: readonly string[], added: number): string {
  const n = notes.map((s) => s.trim()).filter(Boolean);
  if (n.length) return n.join('・');
  return added > 0 ? `${added} 枚を足しました` : '足せる絵がありませんでした';
}

/** スキンの札を「今の見た目」と照らす（pick の全項目が、今出している絵と同じなら true）。 */
export function skinIsCurrent(c: RigCharacter, skin: Skin): boolean {
  for (const [slotId, id] of Object.entries(skin.pick)) {
    const cur = c.slots[slotId];
    if (!cur) continue;
    const index = id === null ? -1 : cur.variants.findIndex((v) => v.id === id);
    if (id !== null && index < 0) continue;
    if (index !== cur.active) return false;
  }
  return true;
}

/** 今の見た目と同じ（pick が全スロットを含み、全部が今の絵と同じ）か。同じなら「今の見た目で上書き」は選べない。 */
export function isSameLook(c: RigCharacter, skin: Skin): boolean {
  return skinIsCurrent(c, skin) && Object.entries(c.slots).every(([k, v]) => v.variants.length === 0 || k in skin.pick);
}

export interface PresetGroup { id: MotionGroup; title: string; items: RigAnimation[] }
/** プリセットを分け方ごとにまとめる（並びは MOTION_GROUP_TITLE の順・中は元の並び。空の分け方は出さない）。 */
export function presetGroups(anims: readonly RigAnimation[]): PresetGroup[] {
  return (Object.keys(MOTION_GROUP_TITLE) as MotionGroup[])
    .map((id) => ({ id, title: MOTION_GROUP_TITLE[id], items: anims.filter((a) => (a.group ?? 'basic') === id) }))
    .filter((g) => g.items.length > 0);
}

// ---- 自分の動き（スタジオ）----------------------------------------------------------------------

/** その向きで使える自分の動き（builtin でない物・store.motions の並びのまま）。 */
export function ownMotionsFor(motions: readonly RigAnimation[], view: RigView, family: RigFamily = 'humanoid'): RigAnimation[] {
  return motions.filter((m) => !m.builtin && motionFits(m, view, family));
}
/**
 * 自分の動きの一覧の「見た目に効く物」の目印（id・名前・並び・数・向き）。中のキーが変わっただけでは変わらない。
 * ③ は、'motions' の事件でこの目印が変わった時だけ一覧を作り直す（開いている `…` のメニューを、関節を引くたびに閉じない）。
 */
export function ownListSig(motions: readonly RigAnimation[], view: RigView, family: RigFamily = 'humanoid'): string {
  return `${family}|${view}|${ownMotionsFor(motions, view, family).map((m) => `${m.id}\u0001${m.name}`).join('\u0002')}`;
}
/** 一覧を作り直すか。前の目印が無い（初回）か、目印が変わった時だけ。 */
export const shouldRebuildOwn = (prev: string | null, next: string): boolean => prev === null || prev !== next;
/** 見出しの数（その向きの物の数）。 */
export const ownCountText = (n: number): string => String(Math.max(0, Math.floor(n)));
export const OWN_EMPTY_TEXT = 'まだありません。新しく作るか、プリセットを複製して直せます';
/** 自分の動きを足せるか（全部の向きの合計が上限未満）。 */
export const canAddMotion = (total: number): boolean => total < RIG_MAX_MOTIONS;
export const MOTION_LIMIT_TEXT = `自分の動きは ${RIG_MAX_MOTIONS} 個までです`;
/** 「動きを読み込む…」で読めなかった時の 1 行（どのファイルが・なぜ・次にする事）。理由の文に次にする事まで在れば、そのまま使う。 */
export function motionReadError(fileName: string, e: unknown): string {
  const why = e instanceof RigError ? e.message : 'ファイルが動いたか、書き換わっています。もう一度選んでください';
  return `「${fileName}」を読めませんでした。${why}${/ください$/.test(why) ? '' : '。アセットメーカーで書き出した .ammotion を選んでください'}`;
}
export const MOTION_TOO_BIG_ERROR = '大きすぎて読めません（1MB まで）';
/** .ammotion として読まずに断る大きさか（AMMOTION_MAX_BYTES = 1MB を超える）。 */
export const motionFileTooBig = (size: number): boolean => size > AMMOTION_MAX_BYTES;
export const addedMotionText = (name: string): string => `「${name}」を足しました`;
export const duplicateMotionText = (name: string): string => `同じ動きがもうあります（「${name}」）`;
export const importedCountText = (n: number): string => `${n} 個の動きを足しました`;

/** 新しい動きの長さの選択肢（秒）。 */
export const NEW_MOTION_DURATIONS: readonly number[] = [0.5, 1, 1.5, 2, 3];
export const NEW_MOTION_DEFAULT = { name: '新しい動き', duration: 1, loop: true } as const;
export const durationLabel = (s: number): string => `${s} 秒`;

export interface NewMotionInput { name: string; duration: number; loop: boolean }
export type NewMotionCheck = { ok: true; name: string; duration: number; loop: boolean } | { ok: false; reason: string };
/** 新しい動きの入力の検査（名前は前後の空白を落として RIG_NAME_MAX まで・空は不可・長さは選択肢の中だけ）。 */
export function checkNewMotion(i: NewMotionInput): NewMotionCheck {
  const name = i.name.trim().slice(0, RIG_NAME_MAX).trim();
  if (!name) return { ok: false, reason: '名前を入れます' };
  if (!NEW_MOTION_DURATIONS.includes(i.duration) || i.duration < MOTION_MIN_SECONDS || i.duration > MOTION_MAX_SECONDS) return { ok: false, reason: '長さを選びます' };
  return { ok: true, name, duration: i.duration, loop: !!i.loop };
}
/** 名前を変える入力の検査（空は不可・長さは RIG_NAME_MAX まで）。 */
export function checkMotionName(raw: string): string | null {
  const name = raw.trim().slice(0, RIG_NAME_MAX).trim();
  return name || null;
}

/** 姿勢の中で、rot・tx・ty・sx・sy のどれかが違う骨（左右の写し・貼り付けで、キーを打つ骨を選ぶ）。 */
export function poseDiffBones(a: FramePose, b: FramePose): string[] {
  const out: string[] = [];
  for (const id of new Set([...Object.keys(a.bones), ...Object.keys(b.bones)])) {
    const p = a.bones[id] ?? REST_BONE;
    const q = b.bones[id] ?? REST_BONE;
    if (Math.abs(p.rot - q.rot) > 1e-6 || Math.abs(p.tx - q.tx) > 1e-6 || Math.abs(p.ty - q.ty) > 1e-6 || Math.abs(p.sx - q.sx) > 1e-6 || Math.abs(p.sy - q.sy) > 1e-6) out.push(id);
  }
  return out;
}

/** 「この動きを複製して直す」を出すのは、プリセット（builtin）を選んでいる間だけ。 */
export const canDuplicatePreset = (sel: RigAnimation | null | undefined): boolean => !!sel && sel.builtin;

/** スタジオの間の状態の文。 */
export const studioStatus = (name: string): string => `スタジオ・${name}`;
/** 状態の文（スタジオの間は「スタジオ・<動きの名前>」・そうでなければ motionStatus）。 */
export function stepStatus(studio: boolean, animName: string | null, skinCount: number): string {
  return studio && animName ? studioStatus(animName) : motionStatus(animName, skinCount);
}
export const ammotionFileName = (name: string): string => `${name.replace(/[\\/:*?"<>|]+/g, '_').trim() || 'motion'}.ammotion`;

// ---- 欄の畳み（pro-ui-spec.md §6.1）----
export const FOLD_IDS = ['auto', 'deform', 'skin', 'var'] as const;
export type FoldId = (typeof FOLD_IDS)[number];
/** 覚えた開け閉めを読む（読めない・無い欄は、初めの形 = スキンだけ開く）。 */
export function foldsFromText(text: string | null): Record<FoldId, boolean> {
  let raw: unknown = null;
  try { raw = text ? JSON.parse(text) : null; } catch { /* 壊れている */ }
  const o = typeof raw === 'object' && raw !== null ? raw as Record<string, unknown> : {};
  const at = (id: FoldId): boolean => (typeof o[id] === 'boolean' ? o[id] : id === 'skin');
  return { auto: at('auto'), deform: at('deform'), skin: at('skin'), var: at('var') };
}

/** 絵の名前を変えた後、その名前を使っている動きの知らせ（n = 本数）。 */
export const renameNoteText = (n: number): string => `この名前を使っている動きが ${n} 本あります`;
export const RENAME_FIX_LABEL = '動きも直す';

// ---- ④ の見積もりの目印 ----
// 自分の動きの軽い指紋（長さ・loop・トラックとキーの数・値の和・変わり方と曲線・絵の指し方・合図）。store は変えた動きを新しい物に差し替えるので、参照ごとに 1 回だけ作る。
const fpCache = new WeakMap<object, string>();
/** キーの変わり方の目印（ease の頭文字・あれば曲線の数）。 */
const easeMark = (k: Key): string => (k.ease ? k.ease[0] + (k.ease === 'inOut' ? 'O' : '') : '-') + (k.curve ? `(${k.curve.join()})` : '');
function animFingerprint(a: RigAnimation): string {
  const hit = fpCache.get(a);
  if (hit !== undefined) return hit;
  let keys = 0;
  let acc = 0;
  let ease = '';
  for (const tr of a.tracks) for (const k of tr.keys) { keys++; acc += k.t * 7 + k.v; ease += easeMark(k); }
  let slots = '';
  for (const st of a.slotTracks ?? []) {
    keys += (st.alpha?.length ?? 0) + (st.tags?.length ?? 0) + (st.z?.length ?? 0);
    slots += JSON.stringify(st.slot);
    for (const k of st.alpha ?? []) { acc += k.t * 5 + k.v * 3; ease += easeMark(k); }
    for (const k of st.z ?? []) acc += k.t * 11 + k.z * 13;
    for (const k of st.tags ?? []) slots += `${k.t}${JSON.stringify([k.tag, k.shape ?? 0, k.level ?? '', k.pick === undefined ? 0 : k.pick])}`; // pick: 無し = 0・null = 何も出さない
  }
  const cues = a.events ? JSON.stringify(a.events.map((e) => [e.t, e.name])) : ''; // 空の列（合図は無い）と、列が無い（自動）は別の物
  const fp = `${a.duration}/${a.loop ? 1 : 0}/${a.ground ?? ''}/${ease}/${slots}/${cues}/${a.tracks.length}/${a.slotTracks?.length ?? 0}/${keys}/${acc.toFixed(5)}`;
  fpCache.set(a, fp);
  return fp;
}
/** 見積もりを取り直す目印: 自分の動き（builtin でない物）の指紋。プリセットだけなら空。 */
export const ownMotionSig = (anims: readonly RigAnimation[]): string => anims.filter((a) => !a.builtin).map((a) => `${a.id}:${animFingerprint(a)}`).join('|');
