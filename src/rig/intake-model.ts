// PSD・「パーツ」で分けた物からの取り込みの、画面を触らない部分（取り込みの記録・素体の合い具合の見せ方・知らせの分け方）。
// Node で試験する（tests/rig-ui-a.test.ts）。素体を選ぶ計算は worker（契約 docs/assetmaker/pro-contract.md §6.9）。ここは、返ってきた点の見せ方だけ。
import type { RigSource, RigTemplate, TemplateRank } from './types.ts';

/** 取り込みの元（取り込み直す時に、もう一度読む）。画素は持たない。of = 「パーツ」の絵の印（別の絵に替わったら、同じ元ではない）。 */
export type IntakeSource = { kind: 'psd'; file: File } | { kind: 'parts'; of: string };

/** 「パーツ」で分けた物の、絵の印（分け方を直しただけなら同じ・別の絵なら違う）。 */
export const partsMark = (s: Pick<RigSource, 'name' | 'width' | 'height'>): string => `${s.width}×${s.height} ${s.name}`;

/** 直前の取り込みの記録。キャラクター（履歴の 1 手）ごとに 1 つ。 */
export interface IntakeRecord {
  /** 元。サンプル・.amchar・控えから戻した物は null（取り込み直せない）。 */
  readonly src: IntakeSource | null;
  /** 組み立て・差し替えの知らせ。 */
  readonly notes: readonly string[];
  /** 素体の合い具合。 */
  readonly ranks: readonly TemplateRank[];
  /** 素体の選び方。auto = 絵に合わせて選ばせた・hint = 自分で選んだ素体のまま・null = 選ばせていない（選び直した後・サンプルなど）。 */
  readonly mode: 'auto' | 'hint' | null;
  /** 取り込む時に選んであった素体の id。 */
  readonly asked: string;
  /** 取り込んだ後に手で直した。 */
  readonly edited: boolean;
  /** サンプル。 */
  readonly sample: boolean;
}
export const NO_INTAKE: IntakeRecord = { src: null, notes: [], ranks: [], mode: null, asked: '', edited: false, sample: false };

// ---- 素体の合い具合 --------------------------------------------------------------------------------

/** 「はっきり合う」とみなす点の差と、合うとみなす点の下限（suggest.ts の chooseTemplate と同じ）。 */
const CLEARLY = 0.05, ENOUGH = 0.3;

/** 今の素体よりはっきり合う素体の id（無ければ null。どの素体にもほとんど合わない絵では、勧めない）。点の無い素体は、絵に合わないので比べる相手に入らなかった物 = 0 点。 */
export function betterTemplate(ranks: readonly TemplateRank[], now: string): string | null {
  const best = ranks.reduce<TemplateRank | null>((a, b) => (a && a.score >= b.score ? a : b), null);
  if (!best || best.id === now || best.score < ENOUGH - 1e-9) return null;
  return best.score - (ranks.find((r) => r.id === now)?.score ?? 0) >= CLEARLY - 1e-9 ? best.id : null;
}

const SWAPPED = '素体は、絵の形から';
/** 素体の知らせ（取り込みの知らせの先頭。右に「ほかの素体で取り込み直す…」が付く）。now = 今の素体の id。無ければ null。後から消した自分の素体のことは、名前が無いので言わない。 */
export function templateNotice(r: IntakeRecord, now: string, templates: readonly RigTemplate[]): string | null {
  const name = (id: string): string | undefined => templates.find((t) => t.id === id)?.name;
  if (r.mode === 'auto' && r.asked !== now) return name(now) === undefined ? null : `${SWAPPED}「${name(now)}」にしました`;
  const better = r.mode === 'hint' ? betterTemplate(r.ranks.filter((x) => x.id === now || name(x.id) !== undefined), now) : null;
  return better ? `「${name(better)}」の方が合いそうです` : null;
}

export interface TemplateChoice { readonly template: RigTemplate; /** いちばん合う */ readonly best: boolean; /** 今の素体 */ readonly now: boolean }
/** 「ほかの素体で取り込み直す」の窓に並べる物: 点の高い順に 3 つと、残り全部（点の無い物は、素体の並びのまま後ろ）。どの素体にも当たらない絵（いちばん上も 0 点）には、「いちばん合う」の印を付けない。 */
export function templateChoices(ranks: readonly TemplateRank[], templates: readonly RigTemplate[], now: string): { top: TemplateChoice[]; rest: TemplateChoice[] } {
  const ranked = ranks.flatMap((r) => templates.find((t) => t.id === r.id) ?? []), fits = ranks.some((r) => r.id === ranked[0]?.id && r.score > 0);
  const list = [...ranked, ...templates.filter((t) => !ranked.includes(t))].map((template, i): TemplateChoice => ({ template, best: i === 0 && fits, now: template.id === now }));
  return { top: list.slice(0, 3), rest: list.slice(3) };
}

// ---- 知らせ ----------------------------------------------------------------------------------------

/** 1 行ずつ出す件数。これより多ければ畳む。 */
const OPEN_NOTES = 2;
/** 知らせの並べ方。素体の知らせは templateNotice で別に出すので外す。title = 畳む時の見出し（2 件までは null）。 */
export function noteRows(notes: readonly string[]): { rows: string[]; title: string | null } {
  const rows = notes.map((s) => s.trim()).filter((s) => s !== '' && !s.startsWith(SWAPPED));
  return { rows, title: rows.length > OPEN_NOTES ? `取り込みの記録（${rows.length} 件）` : null };
}

// ---- 絵だけ差し替える ------------------------------------------------------------------------------

/** 1 枚も合わなかった時の、worker の知らせの先頭（handler.ts の replace-art）。 */
export const ART_NONE = '差し替えられる絵がありませんでした';
/** 差し替えた PSD に無くて、前の絵のまま残ったパーツがあるか（worker の知らせ。replace-art.ts）。取り込み直すと、その絵は消える。 */
export const artLeft = (notes: readonly string[]): boolean => notes.some((s) => s.startsWith('PSD に無かった'));
/**
 * 差し替えた PSD を、次から「取り込みの元」とみなすか。同じ名前のファイル（描き直して上書きした物。前の File はもう読めない）か、
 * 今の絵が全部替わった PSD なら、そう。描き直した所だけの PSD なら、元のまま。
 */
export function artIsSource(src: IntakeSource | null, file: File, notes: readonly string[]): boolean {
  if (src === null) return false;
  return (src.kind === 'psd' && src.file.name === file.name) || !artLeft(notes);
}
