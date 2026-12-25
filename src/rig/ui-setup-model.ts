// ① 素体の、DOM を使わない部分（Node で試験できる）。
import type { RigCharacter, RigTemplate } from './types.ts';

export const USER_ROWS_VISIBLE = 3;
export const USER_ROW_H = 32;
export const CARD_H = 76;
/** 札の列の数（rig-setup.css の .ra-cards と同じ）。 */
export const CARD_COLS = 3;
export const LOCK_TEXT = '素体を変えるには、キャラクターを閉じます';
/** 「絵に合わせて選ぶ」の間、選んでいる札の下に出す 1 行。 */
export const AUTO_HINT = '絵を開くと、合う素体に替わります';

/** 札・行の名前は template.name（組み込みの呼び名は templates.ts が持つ）。 */
export function cardName(t: RigTemplate): string {
  return t.name;
}
export const builtinTemplates = (all: readonly RigTemplate[]): RigTemplate[] => all.filter((t) => t.builtin);
/** 札の見出しの分け方。人（人型）・獣人（人型の体に動物の頭としっぽ）・四足。 */
export function templateKind(t: RigTemplate): '人' | '獣人' | '四足' {
  return t.family === 'quadruped' ? '四足' : t.anatomy === 'animal' ? '獣人' : '人';
}
export const userTemplates = (all: readonly RigTemplate[]): RigTemplate[] => all.filter((t) => !t.builtin);

/** この PC で開いているページか（「この PC のキャラクター」を取りに行くのは、この時だけ。公開ページで 404 を出さない）。 */
export const isLocalPage = (hostname: string): boolean => ['localhost', '127.0.0.1', '[::1]'].includes(hostname);

/** 段の見出しの右の文。 */
export function setupStatus(t: RigTemplate): string {
  return cardName(t);
}

/** 取り込んだ後の 1 行。notes を「・」でつなぐ。無ければ空。 */
export function notesLine(notes: readonly string[]): string {
  return notes.map((s) => s.trim()).filter(Boolean).join('・');
}

/** 取り込み後に開く段: 未割り当てがあれば ②、無ければ ③。 */
export function nextStepAfterImport(c: RigCharacter | null): 2 | 3 {
  return c && c.loose.length > 0 ? 2 : 3;
}

const FORBIDDEN = /[\\/:*?"<>|\u0000-\u001f]/g;
export function safeFileStem(name: string, fallback: string): string {
  const s = name.replace(FORBIDDEN, '_').replace(/\s+/g, ' ').trim().replace(/^\.+/, '');
  return s || fallback;
}
export const templateJsonName = (t: RigTemplate): string => `${safeFileStem(t.name, 'sotai')}.json`;
export const templatePsdName = (t: RigTemplate): string => `${safeFileStem(t.name, 'sotai')}.psd`;
