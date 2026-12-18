// パレットの読み書き（JSON・GPL・ASE・HEX）。契約 §3.3。
import { PaletteParseError, type PaletteFormat } from './types.ts';

const MAX = 256;

/** '#abc'・'ABCDEF'・'#aabbcc' → '#aabbcc'。だめなら null。 */
export function normalizeHex(s: string): string | null {
  const m = /^#?([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.exec(s.trim());
  if (!m) return null;
  let h = m[1].toLowerCase();
  if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
  return '#' + h;
}

const rgbOf = (hex: string): [number, number, number] => [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16)];
const hexOf = (r: number, g: number, b: number) =>
  '#' + [r, g, b].map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('');

function cleanColors(colors: string[]): string[] {
  const out = colors.map((c) => normalizeHex(c));
  if (out.some((c) => c === null)) throw new PaletteParseError('色は #rrggbb の形で指定してください');
  return out as string[];
}

export function serializePalette(p: { name: string; colors: string[] }, fmt: PaletteFormat): Uint8Array {
  const colors = cleanColors(p.colors);
  const enc = new TextEncoder();
  const name = p.name.replace(/[\r\n]+/g, ' ').trim() || 'パレット';
  switch (fmt) {
    case 'json':
      return enc.encode(JSON.stringify({ format: 'assetmaker-palette', version: 1, name, colors }, null, 2) + '\n');
    case 'gpl': {
      const lines = ['GIMP Palette', `Name: ${name}`, 'Columns: 8', '#'];
      for (const c of colors) lines.push(`${rgbOf(c).map((v) => String(v).padStart(3, ' ')).join(' ')}\t${c}`);
      return enc.encode(lines.join('\n') + '\n');
    }
    case 'hex':
      return enc.encode(colors.map((c) => c.slice(1)).join('\n') + '\n');
    case 'ase': {
      const blocks: Uint8Array[] = [];
      for (const c of colors) {
        const nameLen = c.length + 1; // UTF-16 の文字数（終端を含む）
        const body = 2 + nameLen * 2 + 4 + 12 + 2;
        const b = new Uint8Array(6 + body);
        const dv = new DataView(b.buffer);
        dv.setUint16(0, 0x0001); dv.setUint32(2, body);
        dv.setUint16(6, nameLen);
        for (let i = 0; i < c.length; i++) dv.setUint16(8 + i * 2, c.charCodeAt(i));
        let o = 8 + nameLen * 2;
        for (const ch of 'RGB ') b[o++] = ch.charCodeAt(0);
        const [r, g, bb] = rgbOf(c);
        dv.setFloat32(o, r / 255); dv.setFloat32(o + 4, g / 255); dv.setFloat32(o + 8, bb / 255);
        dv.setUint16(o + 12, 2); // 通常の色
        blocks.push(b);
      }
      const out = new Uint8Array(12 + blocks.reduce((s, b) => s + b.length, 0));
      const dv = new DataView(out.buffer);
      out.set([0x41, 0x53, 0x45, 0x46]); // ASEF
      dv.setUint16(4, 1); dv.setUint16(6, 0); dv.setUint32(8, blocks.length);
      let pos = 12;
      for (const b of blocks) { out.set(b, pos); pos += b.length; }
      return out;
    }
  }
}

// ---- 読む ----------------------------------------------------------------------------------

const stem = (filename: string) => filename.replace(/^.*[\\/]/, '').replace(/\.[^.]*$/, '') || 'パレット';

function finish(name: string, colors: string[]): { name: string; colors: string[] } {
  if (colors.length === 0) throw new PaletteParseError('色が 1 つも見つかりませんでした');
  if (colors.length > MAX) throw new PaletteParseError(`色が多すぎます（${colors.length} 色。上限は ${MAX} 色）`);
  return { name: name.trim() || 'パレット', colors };
}

/** UTF-8 として読めない（不正なバイト列＝置換文字が出る）ときは Shift_JIS で読み直す（日本の古いツールが書いた色名つきの GPL など）。UTF-16 は BOM で決まっているのでそのまま。 */
export function decodeText(bytes: Uint8Array, enc: 'utf-8' | 'utf-16le' | 'utf-16be'): string {
  if (enc !== 'utf-8') return new TextDecoder(enc).decode(bytes);
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { /* 下で Shift_JIS */ }
  try { return new TextDecoder('shift_jis').decode(bytes); } catch { return new TextDecoder('utf-8').decode(bytes); }
}

export function parsePalette(bytes: Uint8Array, filename: string): { name: string; colors: string[] } {
  const ext = (/\.([^.\\/]+)$/.exec(filename)?.[1] ?? '').toLowerCase();
  const isAse = bytes.length >= 4 && bytes[0] === 0x41 && bytes[1] === 0x53 && bytes[2] === 0x45 && bytes[3] === 0x46;
  if (isAse) return parseAse(bytes, filename);
  // UTF-16 の BOM（FF FE = LE・FE FF = BE）があれば UTF-16 として読む（Windows のメモ帳などの保存）。無ければ UTF-8。
  const enc = bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le' : bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff ? 'utf-16be' : 'utf-8';
  const text = decodeText(bytes, enc).replace(/^\uFEFF/, '');
  const head = text.trimStart();
  if (head.startsWith('GIMP Palette')) return parseGpl(text, filename);
  if (head.startsWith('{') || head.startsWith('[')) return parseJson(head, filename);
  if (ext === 'ase') throw new PaletteParseError('ASE ファイルとして読めません（先頭が ASEF ではありません）');
  if (ext === 'gpl') return parseGpl(text, filename);
  if (ext === 'json') return parseJson(head, filename);
  return parseHex(text, filename);
}

function parseJson(text: string, filename: string) {
  let v: unknown;
  try { v = JSON.parse(text); } catch { throw new PaletteParseError('JSON として読めません'); }
  const colors = Array.isArray(v) ? v : (v as { colors?: unknown })?.colors;
  if (!Array.isArray(colors)) throw new PaletteParseError('JSON に colors の一覧がありません');
  const out = colors.map((c) => (typeof c === 'string' ? normalizeHex(c) : null));
  if (out.some((c) => c === null)) throw new PaletteParseError('JSON の色に、読めない値があります');
  const name = !Array.isArray(v) && typeof (v as { name?: unknown }).name === 'string' ? (v as { name: string }).name : stem(filename);
  return finish(name, out as string[]);
}

function parseGpl(text: string, filename: string) {
  let name = stem(filename);
  const colors: string[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#') || line.startsWith('GIMP Palette') || /^Columns:/i.test(line)) continue;
    const nm = /^Name:\s*(.*)$/i.exec(line);
    if (nm) { name = nm[1] || name; continue; }
    const m = /^(\d{1,3})\s+(\d{1,3})\s+(\d{1,3})(?:\s|$)/.exec(line);
    if (!m) throw new PaletteParseError(`GPL の色の行が読めません: ${line.slice(0, 30)}`);
    const [r, g, b] = [+m[1], +m[2], +m[3]];
    if (r > 255 || g > 255 || b > 255) throw new PaletteParseError(`GPL の色が 0〜255 の外です: ${line.slice(0, 30)}`);
    colors.push(hexOf(r, g, b));
  }
  return finish(name, colors);
}

function parseHex(text: string, filename: string) {
  const colors: string[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('//') || line.startsWith(';')) continue;
    const h = normalizeHex(line);
    if (!h) throw new PaletteParseError(`色として読めない行があります: ${line.slice(0, 30)}`);
    colors.push(h);
  }
  return finish(stem(filename), colors);
}

// Lab（D50）→ sRGB。ASE の LAB は L が 0..1（×100）・a, b はそのまま。
function labToRgb(L: number, a: number, b: number): [number, number, number] {
  const fy = (L + 16) / 116, fx = fy + a / 500, fz = fy - b / 200;
  const inv = (t: number) => (t ** 3 > 216 / 24389 ? t ** 3 : (116 * t - 16) / (24389 / 27));
  const X = 0.9642 * inv(fx), Y = inv(fy), Z = 0.8249 * inv(fz);
  // Bradford で D50 → D65
  const x = 0.9555766 * X - 0.0230393 * Y + 0.0631636 * Z;
  const y = -0.0282895 * X + 1.0099416 * Y + 0.0210077 * Z;
  const z = 0.0122982 * X - 0.020483 * Y + 1.3299098 * Z;
  const lin = [3.2404542 * x - 1.5371385 * y - 0.4985314 * z, -0.969266 * x + 1.8760108 * y + 0.041556 * z, 0.0556434 * x - 0.2040259 * y + 1.0572252 * z];
  const g = (c: number) => { const v = Math.max(0, Math.min(1, c)); return (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055) * 255; };
  return [g(lin[0]), g(lin[1]), g(lin[2])];
}

function parseAse(bytes: Uint8Array, filename: string) {
  const bad = (why: string) => new PaletteParseError(`ASE ファイルが壊れています（${why}）`);
  if (bytes.length < 12) throw bad('短すぎます');
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (dv.getUint16(4) !== 1) throw new PaletteParseError('対応していない ASE の版です');
  const count = dv.getUint32(8);
  let pos = 12;
  const colors: string[] = [];
  for (let i = 0; i < count; i++) {
    if (pos + 6 > bytes.length) throw bad('ブロックが足りません');
    const type = dv.getUint16(pos), len = dv.getUint32(pos + 2);
    const start = pos + 6, end = start + len;
    if (end > bytes.length) throw bad('ブロックの長さが合いません');
    pos = end;
    if (type !== 0x0001) continue; // グループの始まり・終わりは飛ばす
    if (len < 2) throw bad('色ブロックが短すぎます');
    const nameLen = dv.getUint16(start);
    let o = start + 2 + nameLen * 2;
    if (o + 4 > end) throw bad('色ブロックが短すぎます');
    const model = String.fromCharCode(bytes[o], bytes[o + 1], bytes[o + 2], bytes[o + 3]);
    o += 4;
    const n = model === 'RGB ' || model === 'LAB ' ? 3 : model === 'CMYK' ? 4 : model === 'Gray' ? 1 : -1;
    if (n < 0) throw new PaletteParseError(`対応していない色モデルです（${model.trim()}）`);
    if (o + n * 4 > end) throw bad('色の値が足りません');
    const v = Array.from({ length: n }, (_, j) => dv.getFloat32(o + j * 4));
    if (v.some((x) => !Number.isFinite(x))) throw bad('色の値が数ではありません');
    if (model === 'RGB ') colors.push(hexOf(v[0] * 255, v[1] * 255, v[2] * 255));
    else if (model === 'Gray') colors.push(hexOf(v[0] * 255, v[0] * 255, v[0] * 255));
    else if (model === 'CMYK') colors.push(hexOf(255 * (1 - v[0]) * (1 - v[3]), 255 * (1 - v[1]) * (1 - v[3]), 255 * (1 - v[2]) * (1 - v[3])));
    else { const [r, g, b] = labToRgb(v[0] * 100, v[1], v[2]); colors.push(hexOf(r, g, b)); }
    if (colors.length > MAX) break;
  }
  return finish(stem(filename), colors);
}
