// 「前回の続き」の行（10 アニメの右の欄・最初の画面・01 読み込み）と、控えの知らせの文。
import './project.css';
import { rowText, thumbBox } from '../shell/home.ts';
import type { DraftInfo } from './drafts.ts';

export const DRAFT_FULL = '作りかけの控えを残せません。PC の空きかブラウザの上限が足りないので、Ctrl+S でファイルに保存してください';
export const DRAFT_FAIL = '作りかけの控えを残せませんでした。念のため Ctrl+S でファイルに保存してください';
export const DRAFT_GONE = 'この控えは開けませんでした。別のタブで開いているかもしれません';

export function draftTime(at: number): string {
  const d = new Date(at);
  return `${d.getMonth() + 1}/${d.getDate()} ${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`;
}

export interface DraftRow { info: DraftInfo; /** 「10 アニメ」など。無ければ出さない。 */ where?: string; open(): void; discard?(): void }
/** 一覧に出すための小さい絵と、どこまで進んだか。控えと一緒に残す（古い控えには無い）。 */
export interface DraftLook { stage?: string; thumb?: string }
export function lookOf(meta: unknown): DraftLook {
  const m = (typeof meta === 'object' && meta !== null ? meta : {}) as Record<string, unknown>;
  return {
    ...(typeof m.stage === 'string' ? { stage: m.stage } : {}),
    ...(typeof m.thumb === 'string' && m.thumb.startsWith('data:image/') ? { thumb: m.thumb } : {}),
  };
}
const button = (r: DraftRow, cls: string, label: string, run: () => void): HTMLButtonElement => {
  const b = document.createElement('button');
  b.type = 'button'; b.className = `btn ${cls} btn-sm`; b.textContent = label;
  b.setAttribute('aria-label', `${r.info.name || '名前なし'}を${label}`);
  b.addEventListener('click', (e) => { e.stopPropagation(); run(); });
  return b;
};
/** 最初の画面の「続きから」の札（絵つき）。無ければ見出しごと隠す。 */
export function renderDraftCards(root: HTMLElement, rows: readonly DraftRow[]): void {
  root.parentElement!.hidden = rows.length === 0;
  root.replaceChildren(...rows.map((r) => {
    const card = document.createElement('div');
    card.className = 'pj-draft pj-card';
    const look = lookOf(r.info.meta);
    const body = document.createElement('div');
    body.className = 'pj-card-body';
    const btns = document.createElement('div');
    btns.className = 'pj-card-btns';
    btns.append(button(r, 'btn-secondary', '開く', r.open));
    if (r.discard) btns.append(button(r, 'btn-ghost', '捨てる', r.discard));
    body.append(rowText(r.info.name || '名前なし', [look.stage ?? r.where ?? '', draftTime(r.info.at)].filter(Boolean).join('・')), btns);
    card.append(thumbBox(look.thumb), body);
    return card;
  }));
}
/** 行を並べ直す。無ければ隠す。 */
export function renderDraftRows(root: HTMLElement, rows: readonly DraftRow[]): void {
  root.classList.add('pj-drafts');
  root.hidden = rows.length === 0;
  root.replaceChildren(...rows.map((r) => {
    const row = document.createElement('div');
    row.className = 'pj-draft';
    const t = document.createElement('span');
    t.textContent = `${r.where ? `${r.where}・` : ''}前回の続き「${r.info.name || '名前なし'}」（${draftTime(r.info.at)}）`;
    row.append(t, button(r, 'btn-secondary', '開く', r.open));
    if (r.discard) row.append(button(r, 'btn-ghost', '捨てる', r.discard));
    return row;
  }));
}
