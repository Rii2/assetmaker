// 手の形（presets/hands.ts）を足す前に取った目印と比べる試験で使う: 組み込みの動きから、足した手の tags だけを外す（その場で直す）。
// 手の形そのものは rig-hands.test.ts で見る。手のほかは、前と 1 つも変わらない事を同じ目印で固定し続けるため、目印の値は書き換えない。
import { PRESET_ANIMATIONS, animationsFor } from '../src/rig/presets/index.ts';
import { PRESET_ELBOWS, PRESET_HANDS } from '../src/rig/presets/hands.ts';

export function removePresetHands(): void {
  for (const a of [...PRESET_ANIMATIONS, ...animationsFor('quarter')]) {
    if (!(PRESET_HANDS[a.id] || PRESET_ELBOWS[a.id]) || !a.slotTracks) continue;
    for (const row of a.slotTracks) if (row.slot === 'handL' || row.slot === 'handR' || row.slot === 'armLowerR') delete row.tags;
    a.slotTracks = a.slotTracks.filter((row) => row.tags || row.z || row.alpha);
    if (a.slotTracks.length === 0) delete a.slotTracks;
  }
}
