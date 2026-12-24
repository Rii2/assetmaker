// 道具なしで演じる盤（マウスの位置 = 顔の向き・押している間 = 目を閉じる・キー A I U E O = 口・Q W = かしげ）の値 → 演技の値。
// 契約は docs/assetmaker/pro-contract.md §4。DOM を触らない（マウスとキーを読むのは画面の仕事）。
import type { MouthShape } from '../types.ts';
import { LIVE_REST } from './types.ts';
import type { LiveParams } from './types.ts';

/** かしげのキーを押し切った時の角度（度）。 */
const TILT = 15;
/** 目は顔より先に、盤の印の方を見る（顔の向き 1 に対する視線）。 */
const EYES = 0.7;
/** 盤の端まで動かした時に、体が付いて行く量（頭の幅の比）。 */
const LEAN = 0.35;

const unit = (v: number): number => (v > 1 ? 1 : v < -1 ? -1 : v || 0); // 数でない値は 0

/** x・y = 盤の真ん中からの位置（-1〜1・+ = 画面の右・下）。tilt = かしげ（-1〜1・+ = 画面で時計回り）。mouth = 押している口のキー（無ければ null）。 */
export function manualParams(s: { x: number; y: number; blink: boolean; mouth: MouthShape | null; tilt: number }): LiveParams {
  const x = unit(s.x); const y = unit(s.y); const lid = s.blink ? 1 : 0;
  return {
    ...LIVE_REST, turnX: x, turnY: y, roll: unit(s.tilt) * TILT, gazeX: x * EYES, gazeY: y * EYES, lidL: lid, lidR: lid, shiftX: x * LEAN, shiftY: y * LEAN,
    mouth: s.mouth && s.mouth !== 'n' ? { shape: s.mouth, level: 1 } : { shape: 'n', level: 0 },
  };
}
