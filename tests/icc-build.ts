// 試験で使う色の設定（ICC）を組む。Display P3・Adobe RGB と同じ数。
export const ENC = (v: number): number[] => { const n = Math.round(v * 65536); return [(n >> 24) & 255, (n >> 16) & 255, (n >> 8) & 255, n & 255]; };
const s4 = (t: string): number[] => [...t.padEnd(4, ' ')].map((c) => c.charCodeAt(0));
const u32 = (n: number): number[] => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
export interface IccSpec { name: string; r: number[]; g: number[]; b: number[]; trc: number[]; space?: string }
export function buildIcc(o: IccSpec): Uint8Array {
  const xyz = (v: number[]): number[] => [...s4('XYZ'), 0, 0, 0, 0, ...v.flatMap(ENC)];
  const mluc = [...s4('mluc'), 0, 0, 0, 0, ...u32(1), ...u32(12), ...s4('enUS'), ...u32(o.name.length * 2), ...u32(28), ...[...o.name].flatMap((c) => [0, c.charCodeAt(0)])];
  const tags: [string, number[]][] = [['desc', mluc], ['wtpt', xyz([0.9642, 1, 0.8249])], ['rXYZ', xyz(o.r)], ['gXYZ', xyz(o.g)], ['bXYZ', xyz(o.b)], ['rTRC', o.trc], ['gTRC', o.trc], ['bTRC', o.trc]];
  const head = 128 + 4 + tags.length * 12; const body: number[] = []; const table: number[] = [...u32(tags.length)];
  for (const [t, d] of tags) { while (body.length % 4) body.push(0); table.push(...s4(t), ...u32(head + body.length), ...u32(d.length)); body.push(...d); }
  const size = head + body.length;
  const h = new Array(128).fill(0) as number[];
  const put = (at: number, v: number[]): void => { v.forEach((x, i) => { h[at + i] = x; }); };
  put(0, u32(size)); put(8, [4, 0x30, 0, 0]); put(12, s4('mntr')); put(16, s4(o.space ?? 'RGB')); put(20, s4('XYZ')); put(24, [7, 230, 0, 1, 0, 1, 0, 0, 0, 0, 0, 0]); put(36, s4('acsp')); put(68, [0.9642, 1, 0.8249].flatMap(ENC));
  return new Uint8Array([...h, ...table, ...body]);
}
export const SRGB_TRC = [...s4('para'), 0, 0, 0, 0, 0, 3, 0, 0, ...[2.4, 1 / 1.055, 0.055 / 1.055, 1 / 12.92, 0.04045].flatMap(ENC)];
export const gammaTrc = (g: number): number[] => [...s4('curv'), 0, 0, 0, 0, ...u32(1), Math.floor(g), Math.round((g % 1) * 256)];
export const P3 = (): Uint8Array => buildIcc({ name: 'Display P3', r: [0.51512, 0.24120, -0.00105], g: [0.29198, 0.69225, 0.04189], b: [0.15710, 0.06657, 0.78407], trc: SRGB_TRC });
export const ADOBE = (): Uint8Array => buildIcc({ name: 'Adobe RGB (1998)', r: [0.60974, 0.31111, 0.01947], g: [0.20528, 0.62567, 0.06087], b: [0.14919, 0.06322, 0.74457], trc: gammaTrc(2.19921875) });
export const SRGB = (): Uint8Array => buildIcc({ name: 'sRGB IEC61966-2.1', r: [0.43607, 0.22249, 0.01392], g: [0.38515, 0.71687, 0.09708], b: [0.14307, 0.06061, 0.7141], trc: SRGB_TRC });
