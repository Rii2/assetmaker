// ショートカットの一覧（?）。表は「実際に効くキーだけ」（各 keydown を読んで拾った物。無いキーは書かない）。
// 開く口は 2 つ: キー ?（入力中と別の dialog が開いている間は効かない）と、ⓘ の吹き出しの中の「ショートカット」。
import { typingIn } from './typing.ts';

export interface Shortcut { group: string; keys: string[]; label: string }

/** 組の並び。 */
export const GROUPS = ['共通', '表示', '色・レイヤー', '切り抜き', 'パーツ', '一括', 'アニメ', 'アニメ（演じる）', '動画'] as const;

// keys は 1 つの操作に使う「同じ意味の別のキー」の並び（どれか 1 つでよい）。「+」でつなぐ物は同時押し。
export const SHORTCUTS: readonly Shortcut[] = [
  // ---- 共通 ----
  { group: '共通', keys: ['Ctrl+O'], label: '画像・作品を開く' },
  { group: '共通', keys: ['Ctrl+V'], label: '画像を貼り付ける' },
  { group: '共通', keys: ['Ctrl+S'], label: '作品を 1 つのファイルに保存する（アニメ・動画では、その物だけを保存）' },
  { group: '共通', keys: ['Ctrl+E'], label: '今の画面の物を書き出す' },
  { group: '共通', keys: ['Alt+1', '〜', 'Alt+9'], label: '画面を切り替える（最初の画面・復元・切り抜き・ベクター・色・レイヤー・書き出し・パーツ・一括）' },
  { group: '共通', keys: ['Alt+0'], label: 'アニメへ切り替える' },
  { group: '共通', keys: ['Alt+-'], label: '動画へ切り替える' },
  { group: '共通', keys: ['?'], label: 'この一覧を開く' },
  { group: '共通', keys: ['Esc'], label: '吹き出し・ダイアログを閉じる／実行中の AI を中止する' },
  // ---- 表示 ----
  { group: '表示', keys: ['1', '2', '3', '4'], label: '表示を切り替える（比較・元・結果・輪郭）' },
  { group: '表示', keys: ['5'], label: '並べる（左右に並べて同じ所を見る）' },
  { group: '表示', keys: ['P'], label: '画素表示の入／切' },
  { group: '表示', keys: ['0'], label: '全体を表示する' },
  { group: '表示', keys: ['+', '='], label: '拡大する' },
  { group: '表示', keys: ['-'], label: '縮小する' },
  { group: '表示', keys: ['Space+ドラッグ'], label: '絵を動かす（筆やクリックの道具があるとき）' },
  { group: '表示', keys: ['←', '→'], label: '仕切り線を動かす（Shift で大きく・仕切り線にフォーカス中）' },
  { group: '表示', keys: ['Home', 'End'], label: '仕切り線を端へ（仕切り線にフォーカス中）' },
  // ---- 色・レイヤー ----
  { group: '色・レイヤー', keys: ['Ctrl+Z'], label: '色の編集・レイヤーの操作を元に戻す' },
  { group: '色・レイヤー', keys: ['Ctrl+Y', 'Ctrl+Shift+Z'], label: 'やり直す' },
  { group: '色・レイヤー', keys: ['Delete'], label: '選んだ色・レイヤーを消す（色の円・レイヤー一覧にフォーカス中）' },
  { group: '色・レイヤー', keys: ['Backspace'], label: '選んだ色を消す' },
  { group: '色・レイヤー', keys: ['Esc'], label: '色・レイヤーの選択を外す' },
  { group: '色・レイヤー', keys: ['↑', '↓'], label: 'レイヤー一覧: 前後のレイヤーへ' },
  { group: '色・レイヤー', keys: ['←', '→'], label: 'レイヤー一覧: グループを閉じる・開く' },
  { group: '色・レイヤー', keys: ['Home', 'End'], label: 'レイヤー一覧: 先頭・末尾へ' },
  { group: '色・レイヤー', keys: ['Space'], label: 'レイヤー一覧: 選択に足す・外す' },
  { group: '色・レイヤー', keys: ['Ctrl+A'], label: 'レイヤー一覧: すべて選ぶ' },
  { group: '色・レイヤー', keys: ['H'], label: 'レイヤー一覧: 表示・非表示' },
  { group: '色・レイヤー', keys: ['F2'], label: 'レイヤー一覧: 名前を変える' },
  { group: '色・レイヤー', keys: ['Enter'], label: '加工の設定にいるとき: 加工を実行する' },
  // ---- 切り抜き ----
  { group: '切り抜き', keys: ['X'], label: '筆: 消す・戻すを切り替える' },
  { group: '切り抜き', keys: ['[', ']'], label: '筆: 細く・太く' },
  { group: '切り抜き', keys: ['Ctrl+Z'], label: '筆を 1 つ戻す' },
  { group: '切り抜き', keys: ['Esc'], label: '描きかけの筆を取り消す／AI を中止する' },
  // ---- パーツ ----
  { group: 'パーツ', keys: ['X'], label: '足す・除くを切り替える' },
  { group: 'パーツ', keys: ['Alt'], label: '押している間だけ、足す・除くを逆にする' },
  { group: 'パーツ', keys: ['[', ']'], label: '筆: 細く・太く（AI の候補があるとき: 狭く・広く）' },
  { group: 'パーツ', keys: ['Enter'], label: '候補を決める' },
  { group: 'パーツ', keys: ['Esc'], label: '候補を捨てる・メニューを閉じる' },
  { group: 'パーツ', keys: ['Delete'], label: '選んでいるパーツを消す' },
  { group: 'パーツ', keys: ['Ctrl+Z'], label: '元に戻す（置いた点・箱が先）' },
  { group: 'パーツ', keys: ['Ctrl+Y', 'Ctrl+Shift+Z'], label: 'やり直す' },
  { group: 'パーツ', keys: ['↑', '↓'], label: '一覧: 前後のパーツへ' },
  { group: 'パーツ', keys: ['Space'], label: '一覧: パーツを選ぶ' },
  { group: 'パーツ', keys: ['F2'], label: '一覧: 名前を変える（一覧では Enter でも）' },
  // ---- 一括 ----
  { group: '一括', keys: ['Enter'], label: '手順の名前を決める' },
  { group: '一括', keys: ['Esc'], label: '名前の入力を取りやめる・メニューを閉じる' },
  // ---- 10 アニメ ----
  { group: 'アニメ', keys: ['Ctrl+S'], label: 'キャラクターを保存する（.amchar）' },
  { group: 'アニメ', keys: ['Ctrl+O'], label: 'PSD・.amchar を開く' },
  { group: 'アニメ', keys: ['Space'], label: '再生／停止' },
  { group: 'アニメ', keys: ['B'], label: '骨の表示の入／切' },
  { group: 'アニメ', keys: ['Ctrl+Z'], label: '元に戻す' },
  { group: 'アニメ', keys: ['Ctrl+Y', 'Ctrl+Shift+Z'], label: 'やり直す' },
  { group: 'アニメ', keys: [']'], label: '次の関節を選ぶ（骨を直している間・スタジオ）' },
  { group: 'アニメ', keys: ['['], label: '前の関節を選ぶ（骨を直している間・スタジオ）' },
  { group: 'アニメ', keys: ['←', '→'], label: '選んだ関節を 1 px 動かす（Shift で 10 px）／スタジオでは骨を 1 度回す（Shift で 5 度）／タイムラインの中では前・次のキーの時刻へ' },
  { group: 'アニメ', keys: ['↑', '↓'], label: '選んだ関節を 1 px 動かす（Shift で 10 px）' },
  { group: 'アニメ', keys: ['ドラッグ'], label: 'スタジオ: 関節を引く（手首・足首は腕・脚ごと）' },
  { group: 'アニメ', keys: ['ダブルクリック', 'P'], label: 'スタジオ: 手・足の関節のピンを切り替える' },
  { group: 'アニメ', keys: ['K'], label: 'スタジオ: 今の時刻に選んだ骨のキーを打つ' },
  { group: 'アニメ', keys: ['Esc'], label: 'スタジオ: 引いている途中の操作を取り消す・キーの選びを外す' },
  // 時刻と見た目（src/rig/stage.ts）
  { group: 'アニメ', keys: [',', '.'], label: '1 コマ戻る・進む' },
  { group: 'アニメ', keys: ['<', '>'], label: '前・次のキーの時刻へ（骨を選んでいれば、その骨のキー）' },
  { group: 'アニメ', keys: ['F'], label: 'スタジオ: 仕上がりの見た目の入／切' },
  { group: 'アニメ', keys: ['T'], label: 'スタジオ: 選んだ骨の通り道の入／切' },
  // タイムライン（src/rig/ui-timeline-keys.ts。ステージを触っている間も効く。Shift+←→ はタイムラインの中だけ）
  { group: 'アニメ', keys: ['Home', 'End'], label: 'スタジオ: 動きの初め・終わりの時刻へ' },
  { group: 'アニメ', keys: ['Ctrl+A'], label: 'スタジオ: 見えている行のキーを全部選ぶ' },
  { group: 'アニメ', keys: ['Ctrl+C'], label: 'スタジオ: 選んだキーをコピー（無ければ今の姿勢）' },
  { group: 'アニメ', keys: ['Ctrl+X'], label: 'スタジオ: 選んだキーを切り取る' },
  { group: 'アニメ', keys: ['Ctrl+V'], label: 'スタジオ: コピーした物を今の時刻に貼り付ける' },
  { group: 'アニメ', keys: ['Ctrl+Shift+V'], label: 'スタジオ: 左右を入れ替えて貼る' },
  { group: 'アニメ', keys: ['Ctrl+D'], label: 'スタジオ: 選んだキーと同じ物を、すぐ後ろへ足す' },
  { group: 'アニメ', keys: ['Delete', 'Backspace'], label: 'スタジオ: 選んだキーを消す' },
  { group: 'アニメ', keys: ['Shift+←', 'Shift+→'], label: 'タイムライン: 選んだキーを 1 コマ動かす' },
  { group: 'アニメ', keys: ['Shift+F10'], label: 'タイムライン: キーの操作の一覧を出す（右クリックと同じ）' },
  { group: 'アニメ', keys: ['Enter'], label: 'スタジオ: 1 つだけ選んだ口の形か合図の小さな窓を開く' },
  { group: 'アニメ', keys: ['I', 'O'], label: 'スタジオ: 今の時刻を再生範囲の始め・終わりにする' },
  { group: 'アニメ', keys: ['M'], label: 'スタジオ: 今の時刻に合図を打つ' },
  { group: 'アニメ', keys: ['G'], label: 'スタジオ: グラフの入／切' },
  { group: 'アニメ', keys: ['+', '-'], label: 'スタジオ: タイムラインの拡大・縮小' },
  // ---- 10 アニメの「演じる」（欄を開いている間だけ。上のキーより先に受ける）----
  { group: 'アニメ（演じる）', keys: ['A', 'I', 'U', 'E', 'O'], label: '押している間、口の形を変える（あ・い・う・え・お）' },
  { group: 'アニメ（演じる）', keys: ['Q', 'W'], label: '押している間、首をかしげる' },
  { group: 'アニメ（演じる）', keys: ['R'], label: '録り始める・止める' },
  { group: 'アニメ（演じる）', keys: ['Esc'], label: '録るのをやめる（録った物は捨てる）／もう一度で欄を閉じる' },
  // ---- 11 動画 ----
  { group: '動画', keys: ['Space'], label: '再生／停止' },
  { group: '動画', keys: ['←', '→'], label: '1 コマ戻る・進む（Shift で 1 秒）' },
  { group: '動画', keys: ['↑', '↓'], label: '選んだ物を上下に動かす（← → で左右・Shift で大きく・絵にフォーカス中）' },
  { group: '動画', keys: ['Home', 'End'], label: '最初・最後へ' },
  { group: '動画', keys: ['Ctrl+S'], label: '作品を保存する' },
  { group: '動画', keys: ['Ctrl+Z'], label: '元に戻す' },
  { group: '動画', keys: ['Ctrl+Y', 'Ctrl+Shift+Z'], label: 'やり直す' },
  { group: '動画', keys: ['Delete', 'Backspace'], label: '選んだ物を消す' },
  { group: '動画', keys: ['Ctrl+D'], label: '今のカットを複製する' },
  { group: '動画', keys: ['S'], label: '今の時刻でカットを分ける（口の形を選んでいる間は、口の形を分ける）' },
  { group: '動画', keys: ['K'], label: '今の時刻に、選んだ物かカメラのキーを打つ' },
  { group: '動画', keys: ['C'], label: 'カメラを動かすモードの入／切' },
  { group: '動画', keys: ['Alt'], label: 'タイムライン: 押している間は吸い付かない' },
  { group: '動画', keys: ['Esc'], label: '引いている途中の操作を取り消す・選択を外す' },
  { group: '動画', keys: [',', '.'], label: '1 コマ戻る・進む' },
  { group: '動画', keys: ['<', '>'], label: '前・次の目印かカットの頭へ' },
  { group: '動画', keys: ['M'], label: '今の時刻に目印を打つ' },
  { group: '動画', keys: ['Enter'], label: 'タイムライン: 選んだ目印・着替え・口の形の小さな窓を開く' },
  { group: '動画', keys: ['I', 'O'], label: '今の時刻を再生範囲の始め・終わりにする' },
];

/** 表の検査（組の外の組名・空の文言・同じ組で同じキーの重なり）。問題の文を返す。 */
export function lintShortcuts(list: readonly Shortcut[] = SHORTCUTS): string[] {
  const out: string[] = [];
  const seen = new Map<string, string>();
  for (const s of list) {
    if (!(GROUPS as readonly string[]).includes(s.group)) out.push(`知らない組: ${s.group}`);
    if (s.label.trim() === '') out.push(`文言が空: ${s.group} ${s.keys.join(' ')}`);
    if (s.keys.length === 0 || s.keys.some((k) => k.trim() === '')) out.push(`キーが空: ${s.group} ${s.label}`);
    for (const k of s.keys) {
      if (k === '〜') continue;
      const id = `${s.group}\u0000${k}`;
      const prev = seen.get(id);
      if (prev !== undefined) out.push(`同じ組でキーが重なる: ${s.group} ${k}（「${prev}」と「${s.label}」）`);
      else seen.set(id, s.label);
    }
  }
  return out;
}

/** キー ?（key が ? か、code が Slash で Shift 付き）。 */
export function isHelpKey(e: { key: string; code?: string; shiftKey?: boolean }): boolean {
  return e.key === '?' || (e.code === 'Slash' && e.shiftKey === true);
}

const esc = (t: string) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** キーの 1 つを <kbd> の並びにする（「Ctrl+Z」は Ctrl と Z の 2 つ）。 */
function keyHtml(k: string): string {
  if (k === '〜') return '<span class="sc-to" aria-hidden="true">〜</span>';
  if (k.includes('+') && k.length > 1) return `<span class="sc-combo">${k.split('+').map((p) => `<kbd>${esc(p)}</kbd>`).join('<span class="sc-plus" aria-hidden="true">+</span>')}</span>`;
  return `<kbd>${esc(k)}</kbd>`;
}

/** 短い（13 字まで）全角かっこは折り返さない塊（nw）。それ以外は、助詞（を・に・の）の直後で 4 字以上続く所に折り返してよい印（wbr）を入れる（keep-all では文字の間で折れないので、この印と空白・「・」「／」「、」・かっこの前後が切れ目になる）。数と単位の間の空白（1 コマ・10 px）は、折れない空白にする。 */
function labelHtml(label: string): string {
  // 4 字以上としているのは、「を消す」のように 2〜3 字だけが次の行に残る形を作らないため
  return esc(label).replace(/(\d) (?=\S)/g, '$1\u00a0').split(/(（[^）]{1,13}）)/).map((t, i) => (i % 2 ? `<span class="nw">${t}</span>` : t.replace(/([をにの])(?=[ぁ-んァ-ヶー一-龠々]{4})/g, '$1<wbr>'))).join('');
}

export function shortcutsHtml(list: readonly Shortcut[] = SHORTCUTS): string {
  const parts: string[] = [];
  for (const g of GROUPS) {
    const rows = list.filter((s) => s.group === g);
    if (!rows.length) continue;
    parts.push(`<section class="sc-group" aria-label="${esc(g)}"><h3>${esc(g)}</h3><dl>`);
    for (const r of rows) {
      const ks = r.keys.map((k, i) => (k === '〜' || i === 0 ? '' : '<span class="sc-or" aria-hidden="true">/</span>') + keyHtml(k));
      // 「Alt+1 〜 Alt+9」は 1 まとまり（区切りの / を入れない）
      const keys = r.keys.includes('〜') ? r.keys.map(keyHtml).join('') : ks.join('');
      parts.push(`<div class="sc-row"><dt class="sc-keys">${keys}</dt><dd>${labelHtml(r.label)}</dd></div>`);
    }
    parts.push('</dl></section>');
  }
  return parts.join('');
}

export interface ShortcutsUI {
  open(from?: HTMLElement | null): void;
  close(): void;
  readonly isOpen: boolean;
}

/** index.html の #shortcuts-dialog を使う。キー ? と、#btn-shortcuts（ⓘ の吹き出しの中）で開く。 */
export function createShortcuts(): ShortcutsUI {
  const dlg = document.getElementById('shortcuts-dialog') as HTMLDialogElement;
  const body = dlg.querySelector<HTMLElement>('.sc-body')!;
  body.innerHTML = shortcutsHtml();
  let returnTo: HTMLElement | null = null;

  function open(from?: HTMLElement | null) {
    if (dlg.open) return;
    // 開いている吹き出し（プリセット・ⓘ）は先に閉じる。閉じた後のフォーカスは、その吹き出しを開いたボタンへ戻す
    const opener = document.getElementById('preset-pop') ? document.getElementById('btn-presets') : document.querySelector('.about-pop:not([hidden])') ? document.getElementById('btn-about') : null;
    document.dispatchEvent(new Event('am:close-popups'));
    returnTo = from ?? opener ?? (document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null);
    dlg.showModal();
    body.scrollTop = 0;
    dlg.querySelector<HTMLElement>('[data-sc-close]')?.focus();
  }
  function close() { if (dlg.open) dlg.close(); }

  // close は遅れて届くことがある。閉じた直後に開き直した回を止めないよう、いま開いていれば何もしない。
  dlg.addEventListener('close', () => {
    if (dlg.open) return;
    const r = returnTo;
    returnTo = null;
    if (r && r.isConnected) r.focus();
  });
  dlg.querySelector('[data-sc-close]')!.addEventListener('click', close);
  dlg.addEventListener('click', (e) => { if (e.target === dlg) close(); }); // 外（背景）を押したら閉じる

  window.addEventListener('keydown', (e) => {
    // 配列によっては ? が key '/'・shiftKey で届く（code は Slash）。どちらでも開く
    if (!isHelpKey(e) || e.ctrlKey || e.metaKey || e.altKey || e.isComposing) return;
    if (typingIn(e.target) || document.querySelector('dialog[open]')) return;
    e.preventDefault();
    open();
  });

  return { open, close, get isOpen() { return dlg.open; } };
}
