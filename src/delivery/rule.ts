// 「納品の決まり」の形・名前の型・見本からの作り方。数は決めつけない: 新しい決まりは、ほとんど空から始める。DOM なし。docs/assetmaker/delivery-contract.md §3。
import type { Facts } from './facts.ts';

export type RuleFormat = 'png' | 'jpg' | 'webp' | 'psd';
export const RULE_FORMATS: readonly RuleFormat[] = ['png', 'jpg', 'webp', 'psd'];
export const FORMAT_NAME: Record<string, string> = { png: 'PNG', jpg: 'JPG', webp: 'WebP', gif: 'GIF', psd: 'PSD', svg: 'SVG', other: 'ほかの形式' };
export interface DeliveryRule {
  id: string;
  name: string;
  /** 空 = 何でもよい。 */
  formats: RuleFormat[];
  size: { mode: 'any' | 'exact' | 'max' | 'min' | 'ratio'; w: number; h: number };
  /** 余白（絵の端から中身まで）。min = 4 辺とも、これより広い。max = いちばん狭い所が、これより広くない（絵が小さすぎない）。null = 見ない。 */
  margin: { unit: 'px' | '%'; min: number | null; max: number | null; center: boolean };
  alpha: 'any' | 'need' | 'none';
  /** はぐれた小さな点を見つける。 */
  specks: boolean;
  /** 名前の型（拡張子なし）。空 = 見ない。{番号:4}・{番号}・{英字}・{名前}・* が使える。 */
  pattern: string;
  /** 半角の英数字と - _ だけ。 */
  asciiName: boolean;
  maxMB: number | null;
  srgb: boolean;
  dpi: number | null;
  bits8: boolean;
  /** PSD のレイヤー。 */
  layers: { need: string[]; defaultNames: boolean; empty: boolean; hidden: boolean; dup: boolean };
}
export const RULE_MAX = 50;

export const newRule = (id: string, name: string): DeliveryRule => ({
  id, name, formats: [], size: { mode: 'any', w: 0, h: 0 }, margin: { unit: 'px', min: null, max: null, center: false }, alpha: 'any', specks: true,
  pattern: '', asciiName: false, maxMB: null, srgb: true, dpi: null, bits8: false, layers: { need: [], defaultNames: true, empty: true, hidden: false, dup: false },
});

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (typeof v === 'object' && v !== null && !Array.isArray(v) ? v as Obj : {});
const num = (v: unknown, lo: number, hi: number): number | null => (typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi ? v : null);
const str = (v: unknown, max: number): string => (typeof v === 'string' ? Array.from(v.replace(/[\u0000-\u001f\u007f]/g, '')).slice(0, max).join('').trim() : '');
const bool = (v: unknown, d: boolean): boolean => (typeof v === 'boolean' ? v : d);

/** 保存してあった物・読み込んだファイルを、使える形にそろえる。使えなければ null。 */
export function ruleFrom(v: unknown, id?: string): DeliveryRule | null {
  const o = obj(v); const name = str(o.name, 40);
  const rid = id ?? (typeof o.id === 'string' && /^[a-z0-9-]{1,40}$/.test(o.id) ? o.id : '');
  if (!name || !rid) return null;
  const d = newRule(rid, name); const s = obj(o.size); const m = obj(o.margin); const l = obj(o.layers);
  const w = Math.round(num(s.w, 1, 60000) ?? 0); const h = Math.round(num(s.h, 1, 60000) ?? 0);
  const mode = (['exact', 'max', 'min', 'ratio'] as const).find((x) => x === s.mode);
  return {
    ...d,
    formats: RULE_FORMATS.filter((f) => Array.isArray(o.formats) && o.formats.includes(f)),
    size: { mode: mode && w && h ? mode : 'any', w, h },
    margin: { unit: m.unit === '%' ? '%' : 'px', min: num(m.min, 0, 30000), max: num(m.max, 0, 30000), center: bool(m.center, false) },
    alpha: (['need', 'none'] as const).find((x) => x === o.alpha) ?? 'any', specks: bool(o.specks, true),
    pattern: str(o.pattern, 120), asciiName: bool(o.asciiName, false), maxMB: num(o.maxMB, 0.01, 4000), srgb: bool(o.srgb, true), dpi: num(o.dpi, 1, 30000), bits8: bool(o.bits8, false),
    layers: { need: (Array.isArray(l.need) ? l.need : []).map((x) => str(x, 80)).filter(Boolean).slice(0, 100), defaultNames: bool(l.defaultNames, true), empty: bool(l.empty, true), hidden: bool(l.hidden, false), dup: bool(l.dup, false) },
  };
}
export function rulesFrom(json: string | null): DeliveryRule[] {
  let raw: unknown; try { raw = JSON.parse(json ?? '[]'); } catch { return []; }
  const out: DeliveryRule[] = [];
  for (const v of Array.isArray(raw) ? raw : []) { const r = ruleFrom(v); if (r && !out.some((x) => x.id === r.id) && out.length < RULE_MAX) out.push(r); }
  return out;
}
/** 書き出したファイルの形（{ assetmaker: 'delivery-rule', rule }）。 */
export const ruleToFile = (r: DeliveryRule): string => JSON.stringify({ assetmaker: 'delivery-rule', version: 1, rule: r }, null, 2);
export function ruleFromFile(text: string, id: string): DeliveryRule | null {
  try { const o = obj(JSON.parse(text)); return o.assetmaker === 'delivery-rule' ? ruleFrom(o.rule, id) : null; } catch { return null; }
}

// ---- 名前の型 ----------------------------------------------------------------------------------

type Token = { kind: 'text'; text: string } | { kind: 'num'; digits: number | null } | { kind: 'alpha' } | { kind: 'any'; empty: boolean };
export function parsePattern(p: string): Token[] {
  const out: Token[] = []; const re = /\{番号(?::(\d{1,2}))?\}|\{英字\}|\{名前\}|\*/g; let at = 0;
  const text = (t: string): void => { if (t) out.push({ kind: 'text', text: t }); };
  for (let m = re.exec(p); m; m = re.exec(p)) {
    text(p.slice(at, m.index)); at = m.index + m[0].length;
    if (m[0].startsWith('{番号')) out.push({ kind: 'num', digits: m[1] ? Math.max(1, Number(m[1])) : null });
    else if (m[0] === '{英字}') out.push({ kind: 'alpha' }); else out.push({ kind: 'any', empty: m[0] === '*' });
  }
  text(p.slice(at));
  return out;
}
const esc = (s: string): string => s.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&');
const source = (t: Token[], loose: boolean): string => t.map((x) => (x.kind === 'text' ? esc(x.text) : x.kind === 'num' ? (x.digits && !loose ? `(\\d{${x.digits}})` : '(\\d+)') : x.kind === 'alpha' ? '[A-Za-z]+' : x.empty ? '.*?' : '.+?')).join('');
/** 名前（拡張子なし）が型に合うか。番号があれば数も返す（番号の抜けを見る）。 */
export function matchName(base: string, pattern: string): { ok: boolean; number: number | null; key: string } {
  const t = parsePattern(pattern); const m = new RegExp(`^${source(t, false)}$`).exec(base);
  if (!m) return { ok: false, number: null, key: '' };
  const k = t.filter((x) => x.kind === 'num').length;
  return { ok: true, number: k === 1 ? Number(m[1]) : null, key: k === 1 ? base.slice(0, base.lastIndexOf(m[1])) + '#' : '' };
}
/** 直した名前の案。桁・全角・空白・大文字小文字だけの違いなら直せる。直せなければ null。 */
export function suggestName(base: string, pattern: string, ascii: boolean): string | null {
  let s = base.normalize('NFKC').replace(/[\s\u3000]+/g, '_');
  if (pattern) {
    const t = parsePattern(pattern); const loose = source(t, true).replace(/_/g, '[-_]?'); const m = new RegExp(`^${loose}$`, 'i').exec(s);
    if (!m || t.some((x) => x.kind === 'any' || x.kind === 'alpha')) { if (!matchName(s, pattern).ok) return null; } else {
      let i = 1;
      s = t.map((x) => (x.kind === 'text' ? x.text : x.kind === 'num' ? (x.digits ? String(Number(m[i++])).padStart(x.digits, '0') : m[i++]) : '')).join('');
    }
    if (!matchName(s, pattern).ok) return null;
  }
  if (ascii && !/^[A-Za-z0-9_-]+$/.test(s)) return null;
  return s !== base && s ? s : null;
}
/** 見本の名前から型を作る（最後の数字を {番号:桁} にする）。 */
export function patternOf(base: string): string {
  const m = /^(.*?)(\d+)(\D*)$/.exec(base);
  return m ? `${m[1]}{番号:${m[2].length}}${m[3]}` : '';
}

// ---- 見本の 1 枚から ----------------------------------------------------------------------------

/** 前に通った絵 1 枚から決まりを作る。余白は、見本のいちばん狭い所の半分より広ければよい、とゆるめに置く。 */
export function ruleFromSample(f: Facts, id: string, name: string): DeliveryRule {
  const r = newRule(id, name); const i = f.info;
  if (!i) return r;
  const fmt = RULE_FORMATS.find((x) => x === i.format); if (fmt) r.formats = [fmt];
  r.size = { mode: 'exact', w: i.width, h: i.height };
  if (f.pix) {
    r.alpha = f.pix.clear > 0.001 ? 'need' : 'any';
    const m = f.pix.margins; if (m) r.margin = { unit: 'px', min: Math.floor(Math.min(m.left, m.right, m.top, m.bottom) / 2), max: null, center: false };
  }
  r.pattern = patternOf(f.name.replace(/^.*[\\/]/, '').replace(/\.[^.]+$/, ''));
  r.srgb = i.color.kind !== 'other'; r.dpi = i.dpi; r.bits8 = i.bits === 8;
  return r;
}

/** 決まりの中身を 1 行で。 */
export function ruleSummary(r: DeliveryRule): string {
  const out: string[] = []; const { size: s, margin: m } = r;
  if (r.formats.length) out.push(r.formats.map((f) => FORMAT_NAME[f]).join('か'));
  if (s.mode !== 'any') out.push(s.mode === 'exact' ? `${s.w}×${s.h}` : s.mode === 'ratio' ? `比 ${s.w}:${s.h}` : `${s.w}×${s.h} ${s.mode === 'max' ? '以下' : '以上'}`);
  if (m.min !== null || m.max !== null) out.push(`余白 ${m.min ?? 0}${m.max !== null ? `〜${m.max}` : ''}${m.unit}${m.max === null ? ' 以上' : ''}`);
  if (r.alpha !== 'any') out.push(r.alpha === 'need' ? '透過' : '透過なし');
  if (r.pattern) out.push(r.pattern);
  if (r.maxMB !== null) out.push(`${r.maxMB}MB まで`);
  if (r.dpi !== null) out.push(`${r.dpi}dpi`);
  return out.join('・') || 'まだ何も決めていません';
}
