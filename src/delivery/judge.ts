// 読み取った事実を「納品の決まり」に照らす。どこが違い、どう直すかを文で返す。DOM なし。docs/assetmaker/delivery-contract.md §4。
import { isDefaultLayerName } from './facts.ts';
import type { Facts } from './facts.ts';
import { FORMAT_NAME, matchName, suggestName } from './rule.ts';
import type { DeliveryRule } from './rule.ts';

export type FindingId = 'read' | 'format' | 'size' | 'margin' | 'center' | 'alpha' | 'specks' | 'name' | 'bytes' | 'color' | 'dpi' | 'bits' | 'layers' | 'dup' | 'gap';
export interface Finding {
  id: FindingId;
  /** ng = 決まりに合わない・warn = 気を付ける（合格のまま）。 */
  level: 'ng' | 'warn';
  /** 何が違うか。 */
  text: string;
  /** 直し方。 */
  how: string;
  /** 「直した写し」で直せる。 */
  auto: boolean;
}
export const baseName = (path: string): string => path.replace(/^.*[\\/]/, '').replace(/\.[^.]+$/, '');
export const mb = (n: number): string => `${(n / 1048576).toFixed(n < 1048576 ? 2 : 1)}MB`;

/** 余白の決まりを画素に直す（% は、短い辺に対する割合）。 */
export function marginPx(r: DeliveryRule, w: number, h: number): { min: number | null; max: number | null } {
  const k = r.margin.unit === '%' ? Math.min(w, h) / 100 : 1;
  return { min: r.margin.min === null ? null : Math.round(r.margin.min * k), max: r.margin.max === null ? null : Math.round(r.margin.max * k) };
}
/** 絵ごと、決まりの大きさに収めるときの倍率。 */
export const wholeScale = (f: Facts, r: DeliveryRule): number => (f.pix && r.size.mode === 'exact' ? Math.min(r.size.w / f.pix.width, r.size.h / f.pix.height) : 1);
/** 余白が広すぎる絵の中身を、最大の余白まで大きくするときの倍率。枠の大きさが自由なら、枠を切るだけなので 1。 */
function bodyScale(f: Facts, r: DeliveryRule, max: number): number {
  const p = f.pix; if (!p?.margins || r.size.mode !== 'exact') return 1;
  return Math.min((r.size.w - max * 2) / (p.width - p.margins.left - p.margins.right), (r.size.h - max * 2) / (p.height - p.margins.top - p.margins.bottom));
}
/** これより大きく伸ばす直しは、絵がぼやけるので自動ではしない。 */
export const GROW_MAX = 1.05;

export function judge(f: Facts, r: DeliveryRule): Finding[] {
  const out: Finding[] = []; const i = f.info;
  const ng = (id: FindingId, text: string, how: string, auto = false): void => { out.push({ id, level: 'ng', text, how, auto }); };
  if (!i) { ng('read', f.error ?? '開けません', 'ファイルが壊れていないか、描いたソフトで開いて確かめてください'); return out; }
  const psd = i.format === 'psd'; const image = !psd && !!f.pix;
  const pngOk = r.formats.length === 0 || r.formats.includes('png');
  /** 直した写しは PNG で出る。 */
  const canFix = image && pngOk && !i.animated;
  if (r.formats.length && !r.formats.some((x) => x === i.format)) ng('format', `${FORMAT_NAME[i.format]} です（決まりは ${r.formats.map((x) => FORMAT_NAME[x]).join('か')}）`, canFix ? 'PNG に直します' : `${FORMAT_NAME[r.formats[0]]} で書き出し直してください`, canFix);

  const { w, h, mode } = r.size; const W = i.width; const H = i.height; const at = `${W}×${H}`;
  let sizeBad = false;
  if (mode === 'exact' && (W !== w || H !== h)) {
    sizeBad = true; const k = wholeScale(f, r); const grow = k > GROW_MAX;
    ng('size', `${at} です（決まりは ${w}×${h}）`, !canFix ? '描いたソフトで大きさを直してください' : grow ? `${k.toFixed(1)} 倍に伸ばすことになり、ぼやけます。「復元」で大きくしてから入れ直してください` : '縦横の比を保って収め、足りない所を余白にします', canFix && !grow);
  } else if (mode === 'max' && (W > w || H > h)) { sizeBad = true; ng('size', `${at} です（決まりは ${w}×${h} まで）`, canFix ? '縦横の比を保って縮めます' : '描いたソフトで縮めてください', canFix); }
  else if (mode === 'min' && (W < w || H < h)) { sizeBad = true; ng('size', `${at} です（決まりは ${w}×${h} 以上）`, '「復元」で大きくしてから入れ直してください'); }
  else if (mode === 'ratio' && Math.abs(W / H - w / h) > 0.01 * (w / h)) { sizeBad = true; ng('size', `縦横の比が ${at} です（決まりは ${w}:${h}）`, canFix ? '足りない側に余白を足します' : '描いたソフトで比を直してください', canFix); }

  const p = f.pix; const m = marginPx(r, W, H);
  if (p && (m.min !== null || m.max !== null || r.margin.center)) {
    if (!p.margins) { if (p.by !== null) ng('margin', '何も描かれていません', '絵が入っているか確かめてください'); else ng('margin', '余白を測れません（背景が 1 色ではなく、透けてもいません）', '背景を消してから入れ直してください'); } else {
      const g = p.margins; const side: [string, number][] = [['左', g.left], ['右', g.right], ['上', g.top], ['下', g.bottom]]; const small = side.filter(([, v]) => m.min !== null && v < m.min);
      const fixIt = canFix && wholeScale(f, r) <= GROW_MAX && p.by === 'alpha';
      if (small.length) ng('margin', `余白が足りません: ${small.map(([n, v]) => `${n} ${v}px`).join('・')}（決まりは ${m.min}px 以上）${small.some(([, v]) => v === 0) ? '。端で切れているかもしれません' : ''}`, small.some(([, v]) => v === 0) ? '端で切れていないか、元の絵を確かめてください' : fixIt ? '中身を真ん中に置き直します' : '描いたソフトで余白を広げてください', fixIt && !small.some(([, v]) => v === 0));
      const least = Math.min(...side.map(([, v]) => v));
      if (m.max !== null && least > m.max) ng('margin', `余白が広すぎます: いちばん狭い所で ${least}px（決まりは ${m.max}px まで）`, fixIt && bodyScale(f, r, m.max) <= GROW_MAX ? '余白を切って置き直します' : '絵を大きく描くか、余白を切ってください', fixIt && bodyScale(f, r, m.max) <= GROW_MAX);
      if (r.margin.center && Math.abs(g.left - g.right) > Math.max(2, W * 0.02)) ng('center', `左右の真ん中にありません（左 ${g.left}px・右 ${g.right}px）`, fixIt ? '真ん中に置き直します' : '描いたソフトで真ん中に寄せてください', fixIt);
    }
  }
  if (p && r.alpha === 'need' && p.clear < 0.001) ng('alpha', '背景が透けていません', '背景を消してから、入れ直してください（「切り抜き」でできます）');
  if (p && r.alpha === 'none' && p.clear > 0) ng('alpha', '透けている所があります', canFix ? '白い背景を敷きます' : '背景を塗ってください', canFix);
  if (p && r.specks && p.specks.count > 0) ng('specks', `離れた所に小さな点が ${p.specks.count} 個あります（最初は左から ${p.specks.x}・上から ${p.specks.y}）`, canFix ? '点を消します' : '点を消してください', canFix);

  const base = baseName(f.name); const suggest = suggestName(base, r.pattern, r.asciiName);
  if (r.pattern && !matchName(base, r.pattern).ok) ng('name', `名前が型に合いません（型は ${r.pattern}）`, suggest && !psd ? `「${suggest}」に直します` : '名前を付け直してください', !!suggest && canFix);
  else if (r.asciiName && !/^[A-Za-z0-9_-]+$/.test(base)) ng('name', '名前に、半角の英数字と - _ のほかの文字があります', suggest && !psd ? `「${suggest}」に直します` : '名前を付け直してください', !!suggest && canFix);

  if (r.maxMB !== null && f.bytes > r.maxMB * 1048576) ng('bytes', `${mb(f.bytes)} あります（決まりは ${r.maxMB}MB まで）`, '大きさを小さくするか、「色」で色数を減らしてください');
  if (r.srgb && i.color.kind === 'other') ng('color', `色の設定が ${i.color.name} です（sRGB ではありません）`, canFix ? 'sRGB に直します' : '描いたソフトで sRGB に変換してください', canFix);
  if (r.srgb && i.mode === 'CMYK') ng('color', 'CMYK の絵です', '描いたソフトで RGB（sRGB）に変換してください');
  if (r.dpi !== null && (i.dpi === null || Math.abs(i.dpi - r.dpi) > 0.6)) ng('dpi', `解像度が${i.dpi === null ? '書かれていません' : ` ${i.dpi}dpi です`}（決まりは ${r.dpi}dpi）`, canFix ? `${r.dpi}dpi と書き直します（画素の数は変わりません）` : `描いたソフトで ${r.dpi}dpi にしてください`, canFix);
  if (r.bits8 && i.bits > 8) ng('bits', `${i.bits}bit です（決まりは 8bit）`, canFix ? '8bit に直します' : '描いたソフトで 8bit に変換してください', canFix);
  if (i.animated && i.format !== 'gif') out.push({ id: 'format', level: 'warn', text: '動く絵です。最初のコマだけを調べました', how: '1 枚の絵で渡す決まりなら、止め絵を書き出してください', auto: false });

  if (psd && f.layers) {
    const L = r.layers; const key = (s: string): string => s.normalize('NFKC').trim().toLowerCase(); const have = new Set(f.layers.map((x) => key(x.name)));
    const list = (a: string[]): string => `${a.slice(0, 5).map((x) => `「${x}」`).join('')}${a.length > 5 ? ` ほか ${a.length - 5} 枚` : ''}`;
    const miss = L.need.filter((n) => !have.has(key(n)));
    if (miss.length) ng('layers', `レイヤーがありません: ${list(miss)}`, 'レイヤーを足すか、名前を合わせてください');
    if (L.defaultNames) { const a = f.layers.filter((x) => isDefaultLayerName(x.name)).map((x) => x.name || '（空の名前）'); if (a.length) ng('layers', `名前を付けていないレイヤーがあります: ${list(a)}`, 'レイヤーに名前を付けてください'); }
    if (L.empty) { const a = f.layers.filter((x) => x.empty).map((x) => x.name); if (a.length) ng('layers', `何も描いていないレイヤーがあります: ${list(a)}`, '要らなければ消してください'); }
    if (L.hidden) { const a = f.layers.filter((x) => x.hidden).map((x) => x.name); if (a.length) ng('layers', `非表示のレイヤーがあります: ${list(a)}`, '要らなければ消してください'); }
    if (L.dup) { const seen = new Set<string>(); const a = f.layers.filter((x) => { const k = `${x.path}/${key(x.name)}`; if (seen.has(k)) return true; seen.add(k); return false; }).map((x) => x.name); if (a.length) ng('layers', `同じ名前のレイヤーがあります: ${list(a)}`, '名前を分けてください'); }
  }
  if (f.error) out.push({ id: 'read', level: 'warn', text: f.error, how: '', auto: false });
  // 大きさが合わない間は、余白の直しは大きさの直しと一緒に済む
  if (sizeBad && out.some((x) => x.id === 'size' && !x.auto)) for (const x of out) if (x.id === 'margin' || x.id === 'center') x.auto = false;
  return out;
}

/** 一覧ぜんたいで見る物: 同じ名前・番号の抜け。 */
export function judgeList(names: readonly string[], r: DeliveryRule): { dup: Map<string, string>; gaps: string | null } {
  const dup = new Map<string, string>(); const seen = new Map<string, string>(); const nums = new Map<string, Set<number>>();
  for (const n of names) {
    const file = n.replace(/^.*[\\/]/, '').toLowerCase(); const was = seen.get(file);
    if (was !== undefined) dup.set(n, was); else seen.set(file, n);
    if (r.pattern) { const b = baseName(n); const m = matchName(suggestName(b, r.pattern, r.asciiName) ?? b, r.pattern); if (m.ok && m.number !== null) { const s = nums.get(m.key) ?? new Set(); s.add(m.number); nums.set(m.key, s); } }
  }
  const lost: string[] = [];
  for (const s of nums.values()) { const a = [...s].sort((x, y) => x - y); if (a.length < 3) continue; for (let i = 1; i < a.length && lost.length < 30; i++) for (let k = a[i - 1] + 1; k < a[i] && lost.length < 30; k++) lost.push(String(k)); }
  return { dup, gaps: lost.length ? `番号が抜けています: ${lost.slice(0, 12).join('・')}${lost.length > 12 ? ' ほか' : ''}` : null };
}

const cell = (s: string): string => { const t = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s; return /[",\n]/.test(t) ? `"${t.replaceAll('"', '""')}"` : t; };
/** 結果の表（Excel で開ける CSV・BOM つき）。 */
export function toCsv(rows: readonly { facts: Facts; findings: readonly Finding[] }[], rule: DeliveryRule): string {
  const lines = [['ファイル', '合否', '形式', '横', '縦', '容量', '色の設定', '解像度', '直す所', '直し方']];
  for (const { facts: f, findings } of rows) {
    const bad = findings.filter((x) => x.level === 'ng'); const i = f.info;
    lines.push([f.name, bad.length ? '直す' : '合格', i ? FORMAT_NAME[i.format] : '', i ? String(i.width) : '', i ? String(i.height) : '', mb(f.bytes), i ? i.color.name ?? '書かれていない' : '', i?.dpi ? String(i.dpi) : '', bad.map((x) => x.text).join(' / '), bad.map((x) => x.how).join(' / ')]);
  }
  lines.push([], ['決まり', rule.name]);
  return '\ufeff' + lines.map((l) => l.map(cell).join(',')).join('\r\n') + '\r\n';
}
