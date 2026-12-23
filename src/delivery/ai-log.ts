// 作品ごとの「AI を使った工程」の記録と、申告用の 1 枚。書くのは、アセメの中で実際に動いた物だけ（ほかで使った AI は、本人が画面で書き足す）。DOM なし。
// 絵の復元と切り抜きは、今その結果を使っている間だけ入る（元に戻せば消える）。docs/assetmaker/delivery-contract.md §6。

/** image = 絵とパーツ（別の絵を開くと消える）・rig = アニメ・scene = 動画・hand = 本人が書き足した物。 */
export type AiScope = 'image' | 'rig' | 'scene' | 'hand';
export interface AiUse {
  /** 工程（「復元」「隠れた所の描き足し」など）。 */
  step: string;
  /** 使った物とモデルの名前。 */
  tool: string;
  model: string;
  /** 動かした場所（'この PC' など。hand は空でもよい）。 */
  where: string;
  scope: AiScope;
  /** 最後に使った時（ISO）。 */
  at: string;
  count: number;
  /** 申告の 1 枚に入れる。 */
  on: boolean;
  /** 復元・切り抜きのように、今その結果を使っている間だけの物。覚えるのは、外した印のためだけ。 */
  live?: boolean;
}
export interface AiNote { uses: AiUse[]; author: string; client: string; memo: string }
export const EMPTY_NOTE: AiNote = { uses: [], author: '', client: '', memo: '' };
const USES_MAX = 200;
export const HERE = 'この PC';
export const BROWSER = 'この PC のブラウザの中';

const NAMES: Record<string, string> = { realesrgan: 'Real-ESRGAN', realcugan: 'Real-CUGAN', browser: 'ESRGAN-slim', lama: 'LaMa', rife: 'RIFE', comfyui: 'ComfyUI', 'see-through': 'See-through', 'sam2.1': 'SAM 2.1', 'isnet-anime': 'ISNet（anime）' };
export const toolName = (engine: string): string => NAMES[engine] ?? engine;

const str = (v: unknown, max: number): string => (typeof v === 'string' ? Array.from(v.replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, '')).slice(0, max).join('') : '');
export function noteFrom(v: unknown): AiNote {
  const o = (typeof v === 'object' && v !== null ? v : {}) as Record<string, unknown>;
  const uses = (Array.isArray(o.uses) ? o.uses : []).slice(0, USES_MAX).flatMap((x): AiUse[] => {
    const u = (typeof x === 'object' && x !== null ? x : {}) as Record<string, unknown>; const step = str(u.step, 60).trim(); const tool = str(u.tool, 80).trim();
    const scope = (['image', 'rig', 'scene', 'hand'] as const).find((s) => s === u.scope);
    if (!step || !scope || (!tool && scope !== 'hand')) return [];
    return [{ step, tool, model: str(u.model, 160).trim(), where: str(u.where, 40), scope, at: typeof u.at === 'string' && !Number.isNaN(Date.parse(u.at)) ? u.at : '', count: typeof u.count === 'number' && u.count >= 1 ? Math.min(1e6, Math.floor(u.count)) : 1, on: u.on !== false, ...(u.live === true ? { live: true } : {}) }];
  });
  return { uses, author: str(o.author, 60), client: str(o.client, 60), memo: str(o.memo, 2000) };
}
export const noteEmpty = (n: AiNote): boolean => !n.uses.length && !n.client && !n.memo;

type New = Pick<AiUse, 'step' | 'tool' | 'model' | 'scope'> & { where?: string; at?: Date; /** 何度動かしても 1 回とする（設定を変えるたびに計算し直す物）。 */ once?: boolean };
const same = (a: Pick<AiUse, 'step' | 'tool' | 'model' | 'scope'>, b: Pick<AiUse, 'step' | 'tool' | 'model' | 'scope'>): boolean => a.step === b.step && a.tool === b.tool && a.model === b.model && a.scope === b.scope;
/** 1 回分を足す。同じ工程・同じモデルなら、回数だけ増やす。 */
export function addUse(n: AiNote, u: New): AiNote {
  const at = (u.at ?? new Date()).toISOString(); const i = n.uses.findIndex((x) => same(x, u));
  if (i >= 0) return { ...n, uses: n.uses.map((x, k) => (k === i ? { ...x, at, count: u.once ? x.count : x.count + 1 } : x)) };
  if (n.uses.length >= USES_MAX) return n;
  return { ...n, uses: [...n.uses, { step: u.step, tool: u.tool, model: u.model, where: u.where ?? HERE, scope: u.scope, at, count: 1, on: true }] };
}

// ---- 今の作品の記録（画面に 1 つ） ---------------------------------------------------------------

const AUTHOR = 'assetmaker.delivery.author';
let now: AiNote = EMPTY_NOTE;
let live: () => AiUse[] = () => [];
const subs = new Set<() => void>();
const tell = (): void => { for (const f of subs) f(); };
/** AI を使い終わったときに、使った所が呼ぶ（失敗・中止では呼ばない）。 */
export function noteAi(u: New): void { now = addUse(now, u); tell(); }
export function setNote(n: AiNote): void { now = n; tell(); }
export const onNote = (f: () => void): void => { subs.add(f); };
/** 「今の結果を使っている間だけ」の分（復元・切り抜き）を、main.ts が渡す。 */
export const setLiveUses = (f: () => AiUse[]): void => { live = f; };
/** 別の絵を開いた: 絵の分だけ消す。 */
export function dropImageUses(): void { if (now.uses.some((u) => u.scope === 'image')) setNote({ ...now, uses: now.uses.filter((u) => u.scope !== 'image') }); }
export function savedNote(): AiNote { return now; }
/** 画面に出す全部（今の結果の分が先）。外した印は、今の結果の分にも効く。 */
export function currentNote(): AiNote {
  let author = now.author; if (!author) try { author = str(localStorage.getItem(AUTHOR), 60); } catch { /* 覚えていないだけ */ }
  const mine = live().map((u) => ({ ...u, live: true, on: !now.uses.some((x) => x.live && same(x, u) && !x.on) }));
  return { ...now, author, uses: [...mine, ...now.uses.filter((u) => !u.live)] };
}
export function rememberAuthor(name: string): void { try { localStorage.setItem(AUTHOR, name); } catch { /* 覚えないだけ */ } }

// ---- 1 枚にする ---------------------------------------------------------------------------------

const day = (iso: string): string => { const d = new Date(iso); return iso && !Number.isNaN(d.getTime()) ? `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日` : ''; };
export interface Sheet { title: string; head: [string, string][]; rows: { step: string; tool: string; where: string; when: string }[]; none: string | null; memo: string; foot: string }
export function sheetOf(n: AiNote, work: string, today: Date = new Date()): Sheet {
  const uses = n.uses.filter((u) => u.on); const inside = uses.some((u) => u.scope !== 'hand');
  return {
    title: 'AI の使用について',
    head: ([['作品', work], ['作った人', n.author], ['納品先', n.client], ['書いた日', day(today.toISOString())]] as [string, string][]).filter(([, v]) => v !== ''),
    rows: uses.map((u) => ({ step: u.step, tool: [u.tool, u.model && u.model !== u.tool ? u.model : ''].filter(Boolean).join(' / '), where: u.where, when: [day(u.at), u.count > 1 ? `${u.count} 回` : ''].filter(Boolean).join('・') })),
    none: uses.length ? null : 'アセットメーカーの記録には、AI を使った工程はありません。',
    memo: n.memo.trim(),
    foot: inside ? `「${HERE}」「${BROWSER}」の工程は、絵を外のサービスへ送らずに動かしています。` : '',
  };
}
export function sheetText(s: Sheet): string {
  const out = [s.title, '', ...s.head.map(([k, v]) => `${k}: ${v}`), ''];
  if (s.none) out.push(s.none); else { out.push('AI を使った工程'); for (const r of s.rows) out.push(`・${r.step}: ${[r.tool, r.where, r.when].filter(Boolean).join('、')}`); }
  if (s.memo) out.push('', s.memo);
  if (s.foot) out.push('', s.foot);
  return `${out.join('\r\n')}\r\n`;
}
const esc = (s: string): string => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c] as string);
/** 1 つで開ける HTML（A4 に印刷・PDF にできる）。外の物は読まない。 */
export function sheetHtml(s: Sheet): string {
  const row = (c: string[], t = 'td'): string => `<tr>${c.map((x) => `<${t}>${esc(x)}</${t}>`).join('')}</tr>`;
  return `<!doctype html>
<html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${esc(s.title)}${s.head[0]?.[0] === '作品' ? ` ${esc(s.head[0][1])}` : ''}</title>
<style>@page{size:A4;margin:20mm}body{max-width:720px;margin:40px auto;padding:0 20px;font:15px/1.8 "Yu Gothic UI","Hiragino Sans","Noto Sans JP",sans-serif;color:#1a1a1a;background:#fff}h1{font-size:22px;margin:0 0 20px}dl{display:grid;grid-template-columns:auto 1fr;gap:4px 20px;margin:0 0 28px}dt{color:#555}dd{margin:0}h2{font-size:16px;margin:0 0 8px}table{width:100%;border-collapse:collapse;font-size:14px}th,td{padding:8px 10px;border:1px solid #bbb;text-align:left;vertical-align:top;overflow-wrap:anywhere}th{background:#f2f2f2;font-weight:600;white-space:nowrap}.memo{white-space:pre-wrap;margin:24px 0 0}.foot{margin:24px 0 0;font-size:13px;color:#555}@media print{body{margin:0;padding:0}}</style></head>
<body><h1>${esc(s.title)}</h1><dl>${s.head.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('')}</dl>
<h2>AI を使った工程</h2>${s.none ? `<p>${esc(s.none)}</p>` : `<table><thead>${row(['工程', '使った AI', '動かした場所', '使った日'], 'th')}</thead><tbody>${s.rows.map((r) => row([r.step, r.tool, r.where, r.when])).join('')}</tbody></table>`}
${s.memo ? `<p class="memo">${esc(s.memo)}</p>` : ''}${s.foot ? `<p class="foot">${esc(s.foot)}</p>` : ''}</body></html>
`;
}
