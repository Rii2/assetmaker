// 文書 worker から AI サーバ（restore API）を呼ぶ口。DOM なし（OffscreenCanvas は worker にもある）。
// 契約: docs/assetmaker/p2-contract.md §4。画像 → PNG → restore() → PNG → 画素。
import { CutoutError } from '../cutout/types.ts';
import { resize } from '../core/resample.ts';
import type { RGBAImage } from '../core/types.ts';
import { AiError, isLocalAiUrl, restore, type ServerParams } from '../restore/client.ts';
import { attachAi, finalize, prepare } from '../restore/process.ts';
import { DEFAULT_FINISH, MAX_INPUT_PX } from '../restore/types.ts';
import { AI_MIN_SIDE, LayerOpError, type AiConfig, type AiFn, type AiRequest } from './types.ts';

/** 画素 ⇄ PNG。既定は OffscreenCanvas（worker・ブラウザ）。Node の試験では sharp などの版を渡す。 */
export interface AiCodec {
  encode(img: RGBAImage): Promise<Blob>;
  decode(png: Blob): Promise<RGBAImage>;
}

export const canvasCodec: AiCodec = {
  async encode(img) {
    const c = new OffscreenCanvas(img.width, img.height);
    const ctx = c.getContext('2d');
    if (!ctx) throw new RangeError(`この大きさの画像は作れません（${img.width}×${img.height}）`);
    const d = new Uint8ClampedArray(img.data.length);
    d.set(img.data);
    ctx.putImageData(new ImageData(d, img.width, img.height), 0, 0);
    return c.convertToBlob({ type: 'image/png' });
  },
  async decode(png) {
    const bmp = await createImageBitmap(png, { premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
    try {
      const c = new OffscreenCanvas(bmp.width, bmp.height);
      const ctx = c.getContext('2d', { willReadFrequently: true });
      if (!ctx) throw new RangeError(`この大きさの画像は読めません（${bmp.width}×${bmp.height}）`);
      ctx.drawImage(bmp, 0, 0);
      const d = ctx.getImageData(0, 0, bmp.width, bmp.height);
      return { data: d.data, width: bmp.width, height: bmp.height };
    } finally {
      bmp.close();
    }
  },
};

/** client.ts の AiError / RangeError などを LayerOpError の code にそろえる。 */
export function toLayerOpError(e: unknown): LayerOpError {
  if (e instanceof LayerOpError) return e;
  if (e instanceof CutoutError) return new LayerOpError(e.code, e.message);
  if (e instanceof AiError) {
    switch (e.code) {
      case 'canceled': return new LayerOpError('cancelled', e.message);
      case 'too_large': return new LayerOpError('too_large', e.message);
      case 'gpu_busy': return new LayerOpError('gpu_busy', e.message);
      case 'job_failed':
      case 'engine_failed':
      case 'internal':
      case 'bad_params':
      case 'unsupported': return new LayerOpError('engine_failed', e.message);
      // unreachable / timeout / bad_server / engine_missing / queue_full / forbidden_origin / http_*
      default: return new LayerOpError('ai_unavailable', e.message);
    }
  }
  if (e instanceof RangeError) return new LayerOpError('too_large', e.message);
  return new LayerOpError('engine_failed', e instanceof Error ? e.message : String(e));
}

/** AI サーバを 1 回呼ぶ AiFn。input は不透明な画像（透明は呼ぶ側が bleed で埋める）。 */
export function createAiFn(cfg: AiConfig, codec: AiCodec = canvasCodec): AiFn {
  return async (input, req: AiRequest, signal) => {
    try {
      if (signal?.aborted) throw new LayerOpError('cancelled', '中止しました');
      if (!isLocalAiUrl(cfg.baseUrl)) throw new LayerOpError('ai_unavailable', 'AI サーバの接続先は自分の PC（127.0.0.1）だけです');
      const params: ServerParams = { mode: req.mode, scale: req.scale, denoise: req.denoise, device: 'auto', tile: 0, model: null };
      const png = await codec.encode(input);
      const { png: out, job } = await restore(png, params, { baseUrl: cfg.baseUrl.replace(/\/+$/, ''), signal });
      const image = await codec.decode(out);
      return {
        image,
        info: { engine: job.engine ?? '', model: job.model ?? '', device: job.device === 'gpu' ? 'gpu' : 'cpu', seconds: job.seconds },
      };
    } catch (e) {
      throw toLayerOpError(e);
    }
  };
}

/**
 * 高解像度化で使う: 画素を AI で拡大して nw×nh にする。
 * 倍率は 2〜4 の整数で scale 以上の最小。足りなければ（scale > 4）補間で合わせる。
 * 小さすぎる・大きすぎるレイヤーは null（呼ぶ側が補間に回す）。
 */
export async function enlargeWithAi(ai: AiFn, img: RGBAImage, nw: number, nh: number, scale: number, signal?: AbortSignal): Promise<RGBAImage | null> {
  if (Math.min(img.width, img.height) < AI_MIN_SIDE) return null;
  if (img.width * img.height > MAX_INPUT_PX) return null;
  const k = Math.min(4, Math.max(2, Math.ceil(scale - 1e-9))) as 2 | 3 | 4;
  try {
    const { state, aiInput } = prepare(img, k, 0);
    // 既定の AI は Real-ESRGAN（Real-CUGAN は元のリポジトリにライセンスの記載が無い・docs/assetmaker/more-contract.md §1）
    const { image } = await ai(aiInput, { mode: 'anime', scale: k, denoise: 'none' }, signal);
    attachAi(state, image);
    const { image: fin } = finalize(state, DEFAULT_FINISH);
    return fin.width === nw && fin.height === nh ? fin : resize(fin, nw, nh);
  } catch (e) {
    throw toLayerOpError(e);
  }
}
