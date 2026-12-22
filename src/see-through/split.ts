// AI の自動パーツ分けの後半: See-through の結果（正方形のキャンバスのレイヤー）と元の絵 → アセメのパーツ。
// 契約: docs/assetmaker/autosplit-contract.md §3。DOM も依存も無し（worker と Node で同じ）。
import type { RGBAImage } from '../core/types.ts';
import type { PartKind } from '../parts/types.ts';
import type { RigSource } from '../rig/types.ts';
import { arrangeSeeThrough } from './arrange.ts';
import { LEFTOVER_NAME, kindFor } from './names.ts';
import type { Box, Piece } from './pixels.ts';
import { placeLayer, restoreLayers, squareToOriginal, type RestoreLayer } from './restore.ts';

export interface SplitPart extends Piece {
  name: string;
  kind: PartKind;
  /** 重ね戻したときに見えている割合（image と同じ大きさ・0..255）。 */
  visible: Uint8Array;
}
export interface SplitResult {
  /** 手前から順。 */
  parts: SplitPart[];
  notes: string[];
}

/** 取りこぼした大きな塊の名前。靴の層が無く、足もとにあれば靴。 */
export function leftoverNamer(names: ReadonlySet<string>): (box: Box, figure: Box) => string {
  const shoes = [...names].some((n) => n.startsWith('靴'));
  return (b, f) => {
    const cy = b.y + b.h / 2, cx = b.x + b.w / 2;
    if (!shoes && cy > f.y + f.h * 0.85 && b.h < f.h * 0.2) {
      const both = b.w > f.w * 0.6 && b.w > b.h * 2;
      if (!both) return cx < f.x + f.w / 2 ? '靴（左）' : '靴（右）';
    }
    return LEFTOVER_NAME;
  };
}

/** source = See-through の PSD を読んだ物（正方形）。original = AI に渡した元の絵。 */
export function splitWithOriginal(source: RigSource, original: RGBAImage, signal?: { readonly aborted: boolean }): SplitResult {
  const arranged = arrangeSeeThrough(source, { view: 'front' });
  const square = Math.max(source.width, source.height);
  const m = squareToOriginal(square, original.width, original.height);
  const placed: RestoreLayer[] = [];
  for (const l of arranged.source.layers) {
    if (l.hidden) continue;
    const p = placeLayer({ image: l.image, x: l.x, y: l.y }, m, original.width, original.height);
    if (p) placed.push({ ...p, name: l.name });
  }
  const done = restoreLayers(placed, original, { leftoverName: leftoverNamer(new Set(placed.map((p) => p.name))), signal });
  const notes = [...arranged.notes];
  const left = done.filter((l) => l.leftover);
  const shoes = left.filter((l) => l.name.startsWith('靴'));
  if (shoes.length) notes.push('AI が落とした靴を元の絵から戻しました');
  if (left.length > shoes.length) notes.push(`どのパーツか決まらなかった所を「${LEFTOVER_NAME}」に入れました`);
  return { parts: done.map((l) => ({ name: l.name, kind: kindFor(l.name), image: l.image, x: l.x, y: l.y, visible: l.visible })), notes };
}
