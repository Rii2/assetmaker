// 色のパネルの worker（契約 §3・panel.ts が使う）。
//   compare: 4 つの方式を長辺 maxSide に縮めた絵で比べる
//   reduce:  そのままの大きさで減色する（一括で当てる）
// 走っている計算は途中で止められない。cancel は何もしない返事だけ返し、panel.ts が worker を作り直す（terminate）。
import { reduceImage } from './reduce.ts';
import { QUANTIZER_IDS, type ColorReply, type ColorRequest } from './types.ts';
import { downscaleTo } from './ui-model.ts';

const post = (m: ColorReply, transfer: Transferable[] = []) => (self as unknown as Worker).postMessage(m, transfer);

self.onmessage = (e: MessageEvent<ColorRequest>) => {
  const m = e.data;
  try {
    if (m.type === 'cancel') { post({ id: m.id, type: 'cancel' }); return; }
    if (m.type === 'compare') {
      const small = downscaleTo(m.image, Math.max(16, m.maxSide));
      const entries = QUANTIZER_IDS.map((quantizer) => ({
        quantizer,
        result: reduceImage(small, { colors: m.colors, quantizer, protect: m.protect }),
      }));
      post({ id: m.id, type: 'compare', entries }, entries.map((x) => x.result.image.data.buffer));
      return;
    }
    if (m.type === 'reduce') {
      const result = reduceImage(m.image, m.options);
      post({ id: m.id, type: 'reduce', result }, [result.image.data.buffer]);
    }
  } catch (err) {
    post({ id: m.id, type: 'error', message: err instanceof Error ? err.message : String(err), code: 'internal' });
  }
};
