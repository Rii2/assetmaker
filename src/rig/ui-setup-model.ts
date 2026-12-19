// ① 素体の、DOM を使わない部分（Node で試験できる）。
import type { RigCharacter, RigTemplate } from './types.ts';

/** 組み込みの素体の札の名前（仕様 §4）。 */
export const BUILTIN_CARD_NAME: Readonly<Record<string, string>> = {
  'front-standard': '正面の標準',
  'front-sd': '正面の SD',
  'side-standard': '横向き',
};
export const USER_ROWS_VISIBLE = 3;
export const USER_ROW_H = 32;
export const CARD_H = 76;
export const LOCK_TEXT = '素体を変えるには、キャラクターを閉じます';

export function cardName(t: RigTemplate): string {
  return BUILTIN_CARD_NAME[t.id] ?? t.name;
}
export const builtinTemplates = (all: readonly RigTemplate[]): RigTemplate[] => all.filter((t) => t.builtin);
export const userTemplates = (all: readonly RigTemplate[]): RigTemplate[] => all.filter((t) => !t.builtin);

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
