// 検品の画面の、DOM に依らない部分（一覧の合否・覚える決まり・言葉）。試験は tests/delivery-check.test.ts。docs/assetmaker/delivery-contract.md §4。
import type { Facts } from './facts.ts';
import { judge, judgeList, mb } from './judge.ts';
import type { Finding } from './judge.ts';
import { fixedName } from './fix.ts';
import { FORMAT_NAME, RULE_MAX, newRule, ruleFrom, rulesFrom } from './rule.ts';
import type { DeliveryRule } from './rule.ts';

export const RULES_KEY = 'assetmaker.delivery.rules';
export const CURRENT_KEY = 'assetmaker.delivery.current';
type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

export interface RuleBook { rules: DeliveryRule[]; current: string | null }
export function loadBook(s: Store): RuleBook {
  let rules: DeliveryRule[] = []; let current: string | null = null;
  try { rules = rulesFrom(s.getItem(RULES_KEY)); current = s.getItem(CURRENT_KEY); } catch { /* 覚えていないだけ */ }
  return { rules, current: rules.some((r) => r.id === current) ? current : rules[0]?.id ?? null };
}
/** 覚えられなければ false（画面で伝える）。 */
export function saveBook(s: Store, b: RuleBook): boolean {
  try { s.setItem(RULES_KEY, JSON.stringify(b.rules)); if (b.current) s.setItem(CURRENT_KEY, b.current); else s.removeItem(CURRENT_KEY); return true; } catch { return false; }
}
/** 同じ名前が無いようにする（「A」→「A 2」）。 */
export function freeName(rules: readonly DeliveryRule[], want: string, except?: string): string {
  const have = new Set(rules.filter((r) => r.id !== except).map((r) => r.name)); const base = Array.from(want.trim()).slice(0, 36).join('') || '新しい決まり';
  let n = base; for (let i = 2; have.has(n); i++) n = `${base} ${i}`;
  return n;
}
export function addRule(b: RuleBook, r: DeliveryRule): RuleBook | null {
  if (b.rules.length >= RULE_MAX) return null;
  const rule = { ...r, name: freeName(b.rules, r.name) };
  return { rules: [...b.rules, rule], current: rule.id };
}
export function changeRule(b: RuleBook, id: string, p: Partial<DeliveryRule>): RuleBook {
  return { ...b, rules: b.rules.map((r) => (r.id === id ? ruleFrom({ ...r, ...p }, id) ?? r : r)) };
}
export function dropRule(b: RuleBook, id: string): RuleBook {
  const i = b.rules.findIndex((r) => r.id === id); const rules = b.rules.filter((r) => r.id !== id);
  return { rules, current: b.current === id ? rules[Math.min(i, rules.length - 1)]?.id ?? null : b.current };
}
export const emptyRule = (id: string): DeliveryRule => newRule(id, '新しい決まり');

export interface CheckRow { id: string; facts: Facts; findings: Finding[]; bad: boolean; /** 直した写しを作れる。 */ fix: boolean }
export interface CheckView { rows: CheckRow[]; pass: number; bad: number; fix: number; gaps: string | null }
/** 調べ終わった物の合否。順番は一覧のまま。 */
export function checkView(list: readonly { id: string; facts: Facts }[], rule: DeliveryRule): CheckView {
  const all = judgeList(list.map((x) => x.facts.name), rule);
  const rows = list.map(({ id, facts }) => {
    const findings = judge(facts, rule); const twin = all.dup.get(facts.name);
    if (twin !== undefined) findings.push({ id: 'dup', level: 'ng', text: `「${twin}」と同じ名前です`, how: 'どちらかの名前を変えてください', auto: false });
    const ng = findings.filter((f) => f.level === 'ng');
    return { id, facts, findings, bad: ng.length > 0, fix: ng.some((f) => f.auto) };
  });
  const bad = rows.filter((r) => r.bad).length;
  return { rows, pass: rows.length - bad, bad, fix: rows.filter((r) => r.fix).length, gaps: all.gaps };
}
/** 名前の下に出す 1 行。 */
export function factLine(f: Facts): string {
  const i = f.info; if (!i) return mb(f.bytes);
  return [FORMAT_NAME[i.format], `${i.width}×${i.height}`, mb(f.bytes), ...(i.color.kind === 'other' ? [i.color.name ?? ''] : []), ...(i.dpi ? [`${i.dpi}dpi`] : []), ...(f.layers ? [`${f.layers.length} レイヤー`] : [])].filter(Boolean).join('・');
}
export function headText(v: CheckView, waiting: number): string {
  if (waiting) return `調べています（残り ${waiting} 枚）`;
  if (!v.rows.length) return '';
  return v.bad ? `直す ${v.bad} 枚・合格 ${v.pass} 枚` : `${v.pass} 枚すべて合格です`;
}
/** 直した写しの置き場所（同じ名前は、ZIP の側で「(2)」になる）。 */
export const outName = (row: CheckRow, rule: DeliveryRule): string => (row.fix ? fixedName(row.facts.name, rule) : row.facts.name);
export function doneText(made: number, clean: number, failed: number, copied: number): string {
  const left = made - clean; const out = [`直した写し ${made} 枚を保存しました`];
  if (left) out.push(`うち ${left} 枚は、手で直す所が残っています`);
  if (copied) out.push(`合格した ${copied} 枚はそのまま入れました`);
  if (failed) out.push(`${failed} 枚は作れませんでした`);
  return out.join('。');
}
