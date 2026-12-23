// 絵の名前を変えた後に、名前で指している自分の動きのキー（SlotKey.pick）を直す計算。DOM を触らない。
// 動きは全部のキャラクターで共用なので、ここは直した写しを返すだけ（置き換えるかは画面が聞いて、store.commitMotions で積む）。
import { allSlots, motionFits, pickAttachment, pickHolds, slotKey } from './family.ts';
import type { RigAnimation, RigCharacter, SlotDef, SwapKey } from './types.ts';

/**
 * このキーの pick が before で当たっている絵の、after での名前。名前が変わっていなければ null。
 * 探し方は pickAttachment と同じ（色違いの写しは見ない）。出さないスロット（active -1）でも、名前の指し先は直す。
 */
function renamedPick(def: SlotDef, before: RigCharacter, after: RigCharacter, pick: string): string | null {
  const content = before.slots[def.id];
  if (!content || !pickHolds(content, { pick })) return null;
  const hit = pickAttachment(def.id, { variants: content.variants, active: 0 }, { pick });
  const variants = after.slots[def.id]?.variants ?? [];
  const now = hit && variants.find((v) => v.id === hit.id);
  if (!hit || !now || now.name === hit.name) return null;
  // 同じ名前の絵が先に在ると、名前ではこの絵を指せない。替えると指した事の無い絵に変わり、名前を戻しても戻らないので、替えない
  return pickAttachment(def.id, { variants, active: 0 }, { pick: now.name }) === now ? now.name : null;
}

/**
 * before と after は、絵の名前を変える前と後の同じキャラクター（絵は id で対応する）。
 * このキャラクターで使える自分の動き（motionFits。斜めなら、正面で作った物も）のうち、pick を新しい名前に替えたキーがある物だけを、直した写しで返す（元の動きは書き換えない）。
 * 同じ名前の自分のパーツが 2 つ以上あると絵の行を共用するので、pick が当たる全部のパーツで新しい名前が同じ時だけ替える。
 */
export function renameRefs(before: RigCharacter, after: RigCharacter, motions: readonly RigAnimation[]): RigAnimation[] {
  const slots = allSlots(before);
  const out: RigAnimation[] = [];
  for (const m of motions) {
    if (m.builtin || !motionFits(m, before.view, before.family) || !m.slotTracks) continue;
    let changed = false;
    const slotTracks = m.slotTracks.map((track) => {
      if (!track.tags) return track;
      const defs = slots.filter((s) => slotKey(s) === track.slot);
      const tags = track.tags.map((key): SwapKey => {
        const pick = key.pick;
        if (!pick) return key;
        const names = new Set(defs.filter((d) => pickHolds(before.slots[d.id], { pick })).map((d) => renamedPick(d, before, after, pick)));
        const [name] = names;
        if (names.size !== 1 || !name || name === pick) return key; // 指し方の字が変わらないキーは、替えた数に入れない
        changed = true;
        return { ...key, pick: name };
      });
      return { ...track, tags };
    });
    if (changed) out.push({ ...m, slotTracks });
  }
  return out;
}
