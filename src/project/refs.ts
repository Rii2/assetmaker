// 大きな中身（絵の画素・ファイルのバイト列）を番号に置き換えて worker へ渡す。
// 控えは何度も書くので、前に渡した絵はもう渡さない（worker が PNG にした物を覚えている）。約束: 絵とバイト列は書き換えない（変えるときは新しい物を作る）。
import type { RGBAImage } from '../core/types.ts';

/** 番号だけの絵（画素は空）。同じ番号は同じ物になる（packCharacter が、同じ絵を 1 つのファイルにまとめるため）。 */
export interface RefImage extends RGBAImage { ref: number }
export type Payload = { kind: 'image'; image: RGBAImage } | { kind: 'bytes'; bytes: Uint8Array };
export interface Stripped { tree: unknown; used: number[]; payload: Map<number, Payload> }

const isPlain = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && (Object.getPrototypeOf(v) === Object.prototype || Object.getPrototypeOf(v) === null);
const isImage = (v: Record<string, unknown>): boolean => v.data instanceof Uint8ClampedArray && typeof v.width === 'number' && typeof v.height === 'number';

/** 番号の振り出し。同じ画素（同じ配列）には、いつも同じ番号。 */
export function createRefs(): (o: object) => number {
  const ids = new WeakMap<object, number>(); let n = 0;
  return (o) => { let id = ids.get(o); if (id === undefined) { id = ++n; ids.set(o, id); } return id; };
}

export function strip(value: unknown, idOf: (o: object) => number): Stripped {
  const payload = new Map<number, Payload>();
  const walk = (v: unknown): unknown => {
    if (v instanceof Uint8Array) { const id = idOf(v); payload.set(id, { kind: 'bytes', bytes: v }); return { $bytes: id }; }
    if (Array.isArray(v)) return v.map(walk);
    if (!isPlain(v)) return v;
    if (isImage(v)) {
      const im = v as unknown as RGBAImage; const id = idOf(im.data);
      payload.set(id, { kind: 'image', image: { data: im.data, width: im.width, height: im.height } });
      return { $image: id, w: im.width, h: im.height };
    }
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v)) if (x !== undefined) out[k] = walk(x);
    return out;
  };
  const tree = walk(value);
  return { tree, used: [...payload.keys()], payload };
}

export function attach(tree: unknown, bytesOf: (ref: number) => Uint8Array): unknown {
  const images = new Map<number, RefImage>();
  const walk = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(walk);
    if (typeof v !== 'object' || v === null || ArrayBuffer.isView(v)) return v; // 動きに敷いた音（Int16Array）は、そのまま届く
    const o = v as Record<string, unknown>;
    if (typeof o.$bytes === 'number') return bytesOf(o.$bytes);
    if (typeof o.$image === 'number') {
      let im = images.get(o.$image);
      if (!im) { im = { ref: o.$image, data: new Uint8ClampedArray(0), width: o.w as number, height: o.h as number }; images.set(o.$image, im); }
      return im;
    }
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(o)) out[k] = walk(x);
    return out;
  };
  return walk(tree);
}
