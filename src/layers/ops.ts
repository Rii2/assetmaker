// レイヤーの加工の本体（DOM なし・Node でも動く純粋な処理）。契約は ./types.ts と docs/assetmaker/p2-contract.md §3。
// 個々の加工は ./ops/*.ts に置き、ここは振り分けだけにする。
import type { LayerOp, LayerPixels, OpContext, OpOutput, RunOp } from './types.ts';

export const runOp: RunOp = async (op: LayerOp, _src: LayerPixels, _ctx: OpContext): Promise<OpOutput> => {
  throw new Error(`未実装の加工です: ${op.id}`);
};
