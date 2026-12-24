// 音のファイルを読む・WAV にする（③ の「音を敷く…」と「声のファイル」で共用）。
import { decodeSound, MAX_SOUND_BYTES } from '../scene/media.ts';
import { encodeWav } from '../scene/mix.ts';
import type { Pcm } from '../scene/mix.ts';

/** name = ファイルの名前（拡張子なし）。 */
export interface SoundFile { readonly name: string; readonly pcm: Pcm }

/** 音のファイルを 48 kHz で読む。だめなら、画面にそのまま出せる文の Error を投げる。 */
export async function readSoundFile(f: File): Promise<SoundFile> {
  if (f.size > MAX_SOUND_BYTES) throw new Error(`「${f.name}」は大きすぎます（200 MB まで）。短く切ってから入れてください`);
  let pcm: Pcm;
  try { pcm = await decodeSound(new Uint8Array(await f.arrayBuffer())); } catch {
    throw new Error(`「${f.name}」を音として読めませんでした。WAV・MP3・M4A・OGG・FLAC を選んでください`);
  }
  if (!pcm.channels.length || pcm.length <= 0) throw new Error(`「${f.name}」に音が入っていません。ほかのファイルを選んでください`);
  return { name: f.name.replace(/\.[^.]+$/, '') || f.name, pcm };
}

export function wavBlob(pcm: Pcm): Blob {
  const left = pcm.channels[0];
  return new Blob([encodeWav([[left, pcm.channels[1] ?? left]]) as BlobPart], { type: 'audio/wav' });
}
