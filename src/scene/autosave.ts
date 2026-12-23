// 11 動画の作りかけの控え。中身は .amscene と同じバイト列。置き場は src/project/drafts.ts（10 アニメ・01〜08 と共通の作り）。
import { SLOTS, openDraftBox } from '../project/drafts.ts';
import type { Draft, DraftSlot } from '../project/drafts.ts';

export { SLOTS };
export type { Draft, DraftSlot };
export const sceneBox = openDraftBox('assetmaker.scene');
export const saveDraft = (slot: DraftSlot, d: Draft): Promise<unknown> => sceneBox.save(slot, d);
export const clearDraft = (slot: DraftSlot): Promise<unknown> => sceneBox.clear(slot);
/** 残っている控え（新しい順）。使えない環境では空。 */
export async function loadDrafts(): Promise<{ slot: DraftSlot; draft: Draft }[]> {
  const out: { slot: DraftSlot; draft: Draft }[] = [];
  for (const { slot } of await sceneBox.list()) { const draft = await sceneBox.read(slot); if (draft) out.push({ slot, draft }); }
  return out;
}
