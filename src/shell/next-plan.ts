// 「次にすること」に何を出すか（DOM なし。Node で試験する）。実際の動きは main.ts が、行き先の名前（NextId）で引く。
import type { WorkspaceId } from './workspaces.ts';

export type NextId = 'cutout' | 'color' | 'vector' | 'relief' | 'flat' | 'parts' | 'layers' | 'rig' | 'face' | 'scene' | 'batch' | 'export';
export const NEXT_LABEL: Record<NextId, string> = {
  cutout: '背景を消す', color: '色を変える', vector: 'ベクターにする', relief: '立体感とノーマルマップ', flat: '下塗りする', parts: 'パーツに分ける',
  layers: 'レイヤーとして開く', rig: 'アニメで動かす', face: '顔と表情を動かす', scene: '動画に入れる', batch: '一括へ送る', export: '書き出す',
};

export interface NextState {
  /** 復元の結果がある（元に戻していない）。 */
  restore: boolean;
  /** 切り抜きの結果（元に戻していない）。 */
  cutout: 'bg' | 'line' | null;
  parts: boolean;
  /** PSD をレイヤーとして開いている。 */
  psd: boolean;
  /** アニメにキャラがいて、「動きと着せ替え」まで進んでいる。 */
  character: boolean;
}
export interface NextPlan { done: string; main: NextId; others: readonly NextId[] }

export function nextPlan(ws: WorkspaceId, s: NextState): NextPlan | null {
  switch (ws) {
    case 'restore': return s.restore ? { done: '復元ができました', main: 'cutout', others: ['parts', 'color', 'vector', 'relief'] } : null;
    case 'cutout': if (s.cutout === 'line') return { done: '線画ができました', main: 'flat', others: ['parts', 'color', 'vector', 'relief'] };
      return s.cutout ? { done: '切り抜きができました', main: 'parts', others: ['color', 'vector', 'relief'] } : null;
    case 'parts': return s.parts ? { done: 'パーツに分かれました', main: 'rig', others: ['layers', 'export'] } : null;
    case 'layers': return s.psd ? { done: 'レイヤーを開いています', main: 'rig', others: ['relief', 'export'] } : null;
    case 'rig': return s.character ? { done: 'キャラが動きます', main: 'scene', others: ['face', 'batch', 'export'] } : null;
    default: return null; // 色・ベクター・動画・一括・書き出しは、そこが行き着く所
  }
}
