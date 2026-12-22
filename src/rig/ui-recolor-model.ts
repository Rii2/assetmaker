// 「色違いを作る」の純粋な部分（DOM を読まない。Node で試験する）。
import type { RGB } from './recolor.ts';
import type { RigCharacter } from './types.ts';

export const toHex = (c: RGB): string => `#${c.map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('')}`;
export function fromHex(s: string): RGB | null {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(s.trim());
  return m ? [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)] : null;
}
/** 色違いの名前の既定（今あるスキンと重ならない「色違い N」）。 */
export function nextColorName(names: readonly string[]): string {
  const used = new Set(names);
  for (let i = 1; ; i++) if (!used.has(`色違い ${i}`)) return `色違い ${i}`;
}
/** 主な色を調べた時のキャラクター（of）から、別のキャラクターに替わったか。編集しただけ・元に戻しただけ（履歴がある）なら false。 */
export function paletteStale(now: { character: RigCharacter | null; canUndo: boolean; canRedo: boolean }, of: RigCharacter | null): boolean {
  if (!now.character) return true;
  return of !== null && now.character !== of && !now.canUndo && !now.canRedo;
}
