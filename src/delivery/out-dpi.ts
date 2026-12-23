// 保存する PNG に付ける解像度。「元の絵と同じ」なら、開いた絵に書いてあった数（無ければ書かない）。docs/assetmaker/delivery-contract.md §1。
import { readFileInfo, tagPng } from './file-info.ts';

const LS = 'assetmaker.dpi';
export const DPI_CHOICES: readonly number[] = [72, 144, 300, 350, 600];
let source: number | null = null;
let choice: number | null = null; // null = 元の絵と同じ
let loaded = false;

export const parseDpiChoice = (v: string | null): number | null => { const n = Number(v); return DPI_CHOICES.includes(n) ? n : null; };
export function dpiChoice(): number | null {
  if (!loaded) { loaded = true; try { choice = parseDpiChoice(localStorage.getItem(LS)); } catch { /* 覚えていないだけ */ } }
  return choice;
}
export function setDpiChoice(v: number | null): void { loaded = true; choice = v; try { if (v === null) localStorage.removeItem(LS); else localStorage.setItem(LS, String(v)); } catch { /* 覚えられなくても使える */ } }
export const sourceDpi = (): number | null => source;
export function setSourceDpi(v: number | null | undefined): void { source = v ?? null; }
export const outDpi = (): number | null => dpiChoice() ?? source;

const inflate = async (b: Uint8Array, max: number): Promise<Uint8Array> => {
  const out = new Uint8Array(await new Response(new Blob([b as BlobPart]).stream().pipeThrough(new DecompressionStream('deflate'))).arrayBuffer());
  if (out.length > max) throw new RangeError('大きすぎます');
  return out;
};
/** 開いたファイルに書いてある解像度。 */
export const dpiOfFile = async (b: Uint8Array): Promise<number | null> => (await readFileInfo(b, inflate))?.dpi ?? null;
export const browserInflate = inflate;

/** 保存する直前に通す。PNG なら sRGB の印と解像度を付ける。ほかの形式はそのまま。 */
export async function taggedBlob(blob: Blob): Promise<Blob> {
  if (blob.type !== 'image/png') return blob;
  try { return new Blob([tagPng(new Uint8Array(await blob.arrayBuffer()), outDpi()) as BlobPart], { type: 'image/png' }); } catch { return blob; }
}
