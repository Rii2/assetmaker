// 絵と音の復号（main thread）。元のファイルは作品が持ち、復号した物はここが覚える（同じバイト列は 1 回だけ）。
import { AUDIO_RATE, SCENE_MAX_SECONDS, SceneError } from './types.ts';
import type { ImageAsset, SceneProject, SoundAsset } from './types.ts';
import type { Pcm } from './mix.ts';

export const IMAGE_ACCEPT = 'image/png,image/jpeg,image/webp,.png,.jpg,.jpeg,.webp';
export const SOUND_ACCEPT = 'audio/*,.wav,.mp3,.m4a,.aac,.ogg,.opus,.flac,.webm';
export const MAX_IMAGE_BYTES = 64 * 1024 * 1024;
export const MAX_SOUND_BYTES = 200 * 1024 * 1024;
/** 絵の長辺。これより大きい絵は縮めて入れる。 */
export const MAX_IMAGE_SIDE = 4096;

const baseName = (n: string): string => n.replace(/\.[^.]+$/, '');
export function mediaKind(f: { name: string; type: string }): 'image' | 'sound' | 'amscene' | 'amchar' | 'ammotion' | null {
  if (/\.amscene$/i.test(f.name)) return 'amscene';
  if (/\.amchar$/i.test(f.name)) return 'amchar';
  if (/\.ammotion$/i.test(f.name)) return 'ammotion';
  if (/^image\/(png|jpeg|webp)$/.test(f.type) || /\.(png|jpe?g|webp)$/i.test(f.name)) return 'image';
  if (/^(audio\/|video\/webm$)/.test(f.type) || /\.(wav|mp3|m4a|aac|ogg|opus|flac|webm)$/i.test(f.name)) return 'sound';
  return null;
}
/** 一緒に入れたファイルを扱う順: 動き（.ammotion）は、同じ束のキャラ（.amchar）に足せるように最後。ほかは渡された順のまま。 */
export const takeOrder = <T extends { k: ReturnType<typeof mediaKind> }>(files: readonly T[]): T[] => [...files].sort((a, b) => Number(a.k === 'ammotion') - Number(b.k === 'ammotion'));
const mimeOf = (f: File, dflt: string): string => {
  if (f.type) return f.type;
  const e = /\.([^.]+)$/.exec(f.name)?.[1].toLowerCase() ?? '';
  return ({ png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', wav: 'audio/wav', mp3: 'audio/mpeg', m4a: 'audio/mp4', aac: 'audio/aac', ogg: 'audio/ogg', opus: 'audio/ogg', flac: 'audio/flac' } as Record<string, string>)[e] ?? dflt;
};

export interface SceneMedia {
  /** 復号済みの音（まだなら null）。 */
  pcm(a: SoundAsset): Pcm | null;
  image(a: ImageAsset): ImageBitmap | null;
  /** 読めなかった物の名前。 */
  readonly broken: readonly string[];
  /** 足りない物を復号する。1 つ終わるごとに onChange。 */
  ensure(p: SceneProject): Promise<void>;
  readImage(f: File): Promise<Omit<ImageAsset, 'id'>>;
  readSound(f: File): Promise<Omit<SoundAsset, 'id'>>;
  onChange(cb: () => void): void;
}

export async function decodeSound(bytes: Uint8Array): Promise<Pcm> {
  // OfflineAudioContext の速さ（48 kHz）に合わせて復号される
  const ctx = new OfflineAudioContext(2, 1, AUDIO_RATE);
  const b = await ctx.decodeAudioData(bytes.slice().buffer as ArrayBuffer);
  const channels: Float32Array[] = [];
  for (let i = 0; i < Math.min(2, b.numberOfChannels); i++) channels.push(b.getChannelData(i).slice());
  return { channels, length: b.length };
}

export function createMedia(): SceneMedia {
  const pcms = new WeakMap<Uint8Array, Pcm | 'bad'>();
  const bitmaps = new WeakMap<Uint8Array, ImageBitmap | 'bad'>();
  const busy = new WeakMap<Uint8Array, Promise<void>>();
  let broken: string[] = [];
  const subs = new Set<() => void>();
  const emit = (): void => { for (const cb of [...subs]) cb(); };

  const once = (key: Uint8Array, run: () => Promise<void>): Promise<void> => {
    let j = busy.get(key);
    if (!j) { j = run().finally(() => busy.delete(key)); busy.set(key, j); }
    return j;
  };
  const got = <T>(v: T | 'bad' | undefined): T | null => (v === undefined || v === 'bad' ? null : v as T);

  return {
    pcm: (a) => got(pcms.get(a.bytes)),
    image: (a) => got(bitmaps.get(a.bytes)),
    get broken() { return broken; },
    async ensure(p) {
      const jobs: Promise<void>[] = [];
      for (const a of p.images) if (!bitmaps.has(a.bytes)) jobs.push(once(a.bytes, async () => {
        try { bitmaps.set(a.bytes, await createImageBitmap(new Blob([a.bytes as BlobPart], { type: a.mime }))); } catch { bitmaps.set(a.bytes, 'bad'); }
        emit();
      }));
      // 音は 1 つずつ（長い BGM をいくつも同時に開かない）
      jobs.push((async () => {
        for (const a of p.sounds) if (!pcms.has(a.bytes)) await once(a.bytes, async () => {
          try { pcms.set(a.bytes, await decodeSound(a.bytes)); } catch { pcms.set(a.bytes, 'bad'); }
          emit();
        });
      })());
      await Promise.all(jobs);
      broken = [...p.images.filter((a) => bitmaps.get(a.bytes) === 'bad'), ...p.sounds.filter((a) => pcms.get(a.bytes) === 'bad')].map((a) => a.name);
    },
    async readImage(f) {
      if (f.size > MAX_IMAGE_BYTES) throw new SceneError('too_large', `${f.name} が大きすぎます（64 MB まで）`);
      let bytes: Uint8Array = new Uint8Array(await f.arrayBuffer()); let mime = mimeOf(f, 'image/png');
      let bmp: ImageBitmap;
      try { bmp = await createImageBitmap(new Blob([bytes as BlobPart], { type: mime })); } catch { throw new SceneError('bad_file', `${f.name} を絵として読めませんでした`); }
      const side = Math.max(bmp.width, bmp.height);
      if (side > MAX_IMAGE_SIDE) {
        const k = MAX_IMAGE_SIDE / side;
        const c = new OffscreenCanvas(Math.max(1, Math.round(bmp.width * k)), Math.max(1, Math.round(bmp.height * k)));
        const g = c.getContext('2d')!;
        g.imageSmoothingQuality = 'high';
        g.drawImage(bmp, 0, 0, c.width, c.height);
        bmp.close();
        mime = mime === 'image/jpeg' ? 'image/jpeg' : 'image/png';
        bytes = new Uint8Array(await (await c.convertToBlob({ type: mime, quality: 0.92 })).arrayBuffer());
        bmp = await createImageBitmap(new Blob([bytes as BlobPart], { type: mime }));
      }
      bitmaps.set(bytes, bmp);
      return { name: baseName(f.name), mime, bytes, width: bmp.width, height: bmp.height };
    },
    async readSound(f) {
      if (f.size > MAX_SOUND_BYTES) throw new SceneError('too_large', `${f.name} が大きすぎます（200 MB まで）`);
      const bytes = new Uint8Array(await f.arrayBuffer());
      let pcm: Pcm;
      try { pcm = await decodeSound(bytes); } catch { throw new SceneError('bad_file', `${f.name} を音として読めませんでした`); }
      const duration = pcm.length / AUDIO_RATE;
      if (!(duration > 0)) throw new SceneError('bad_file', `${f.name} に音が入っていません`);
      if (duration > SCENE_MAX_SECONDS + 1) throw new SceneError('too_large', `${f.name} が長すぎます（${SCENE_MAX_SECONDS / 60} 分まで）`);
      pcms.set(bytes, pcm);
      return { name: baseName(f.name), mime: mimeOf(f, 'audio/wav'), bytes, duration };
    },
    onChange(cb) { subs.add(cb); },
  };
}
