// ③ 動きと着せ替えの純粋な部分（DOM・CSS を読まない。Node で試験する）。
import { slotLabel, slotsBackToFront } from './family.ts';
import { RIG_MAX_SKINS } from './types.ts';
import type { AutoMotion, RigCharacter, RigTemplate, Skin } from './types.ts';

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
