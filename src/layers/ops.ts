// レイヤーの加工の本体（DOM なし・Node でも動く純粋な処理）。契約は ./types.ts と docs/assetmaker/p2-contract.md §3。
// 個々の加工は ./ops/*.ts に置き、ここは振り分けだけにする。
import { aiClean } from './ops/ai-clean.ts';
import { denoise } from './ops/denoise.ts';
import { edges } from './ops/edges.ts';
import { redraw } from './ops/redraw.ts';
import { reduce } from './ops/reduce.ts';
import { removeBg } from './ops/remove-bg.ts';
import { isEmptyImage } from './ops/util.ts';
import { LayerOpError, type LayerOp, type LayerPixels, type OpContext, type OpOutput, type RunOp } from './types.ts';

export const runOp: RunOp = async (op: LayerOp, src: LayerPixels, ctx: OpContext): Promise<OpOutput> => {
  if (ctx.signal?.aborted) throw new LayerOpError('cancelled', '中止しました');
  // 画素が全部透明 → 何もしない（ai-clean は AI が無いときの失敗を先に返すので個別に扱う）
  if (op.id !== 'ai-clean' && isEmptyImage(src)) return { image: src, left: src.left, top: src.top, skipped: '画素がありません' };
  switch (op.id) {
    case 'ai-clean': return aiClean(op.params, src, ctx);
    case 'remove-bg': return removeBg(op.params, src, ctx);
    case 'reduce': return reduce(op.params, src, ctx);
    case 'edges': return edges(op.params, src, ctx);
    case 'denoise': return denoise(op.params, src, ctx);
    case 'redraw': return redraw(op.params, src, ctx);
  }
};
