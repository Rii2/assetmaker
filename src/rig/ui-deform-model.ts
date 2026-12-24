// ③ の「なめらかな変形」の、DOM を使わない部分（Node で試験できる）。
import { slotDef, slotLabel } from './family.ts';
import { slotRig } from './deform/items.ts';
import { ampOf, deformOn, followSlot, modeOf, softSpec } from './deform/plan.ts';
import type { DeformMode, RigCharacter, RigTemplate, SlotDeform } from './types.ts';

export const DEFORM_HELP = 'ひじ・ひざ・胴をしならせ、髪や服・しっぽ・耳を揺らします。画像と動画の書き出しにも同じ動きで入ります。PSD など部品のままの書き出しでは、硬いパーツのままです';
export const MODE_TEXT: Readonly<Record<DeformMode, string>> = { rigid: '硬い', bend: '曲がる', soft: '揺れる' };
export const MODE_OPTS: readonly { v: 'auto' | DeformMode; t: string }[] = [
  { v: 'auto', t: '自動' }, { v: 'rigid', t: MODE_TEXT.rigid }, { v: 'bend', t: MODE_TEXT.bend }, { v: 'soft', t: MODE_TEXT.soft },
];
/** 0.25〜4 の倍率を、真ん中が 1 になるつまみ（-100〜100）で扱う。 */
export const stiffToKnob = (v: number): number => Math.round((Math.log2(v) / 2) * 100);
export const knobToStiff = (k: number): number => 2 ** ((k / 100) * 2);
export const stiffText = (k: number): string => (k === 0 ? 'ふつう' : k > 0 ? `かたい +${k}` : `やわらかい ${k}`);

export interface DeformRow {
  slotId: string;
  /** 選んだ物（auto = 手直し無し）と、実際の動き方。 */
  choice: 'auto' | DeformMode; mode: DeformMode;
  /** 出すつまみ。 */
  knobs: 'none' | 'bend' | 'soft';
  width: number; amp: number; stiff: number; pin: number;
  note: string;
  /** 手直しがあるか（「自動に戻す」を出す）。 */
  custom: boolean;
}

/** 選んでいるパーツの、欄に出す中身。絵が無い・変形を使っていないなら null。 */
export function deformRow(c: RigCharacter, t: RigTemplate, slotId: string | null): DeformRow | null {
  if (!slotId || !deformOn(c)) return null;
  const def = slotDef(c, slotId); const content = c.slots[slotId];
  const att = content?.variants[Math.max(0, content.active)];
  if (!def || !att) return null;
  const own: SlotDeform = c.deform?.slots[slotId] ?? {};
  const mode = modeOf(c, def);
  const lead = mode === 'soft' ? followSlot(c, def) : null;
  const works = mode === 'rigid' || slotRig(c, t, slotId, att) !== null;
  let note = '';
  if (lead) note = `「${slotLabel(t, lead)}」と一緒に揺れます`;
  else if (!works) note = mode === 'bend' ? /^foot[LR]$/.test(def.id) ? 'つま先がつぶれないように、足は硬いまま動きます' : '曲がる関節が無いので、硬いまま動きます' : '絵が小さいので、硬いまま動きます';
  else if (own.mode === undefined) note = `自動では「${MODE_TEXT[mode]}」です`;
  return {
    slotId, choice: own.mode ?? 'auto', mode,
    knobs: lead || !works || mode === 'rigid' ? 'none' : mode,
    width: own.width ?? 1, amp: ampOf(c, slotId), stiff: own.stiff ?? 1, pin: softSpec(c, t, def, att).pin,
    note, custom: Object.keys(own).length > 0,
  };
}
