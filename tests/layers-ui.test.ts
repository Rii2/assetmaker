// Run with: node --experimental-strip-types --no-warnings tests/layers-ui.test.ts
// レイヤー一覧の選択の計算（src/layers/selection.ts）。DOM なし。
import {
  canProcess, clickSelect, expandLayers, expandTargets, extendTo, moveCursor, pruneCollapsed, pruneSelection, rowGone,
  selectAllRows, summarize, visibleRows, type SelRow, type SelState,
} from '../src/layers/selection.ts';
import type { LayerKind } from '../src/layers/types.ts';

let failures = 0;
function check(name: string, ok: boolean, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
  if (!ok) failures++;
}
const eq = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** painted.psd に近い並び。0 非表示 / 1 半透明 / 2 ノイズ / 3 白地 / 4 グループ「キャラ」 / 5 影 / 6 光 / 7 塗り / 8 背景 / 9 空 / 10 文字 */
const mk = (parent: number, kind: LayerKind, group = false): SelRow => ({
  parent, isGroup: group, deleted: false, open: true, kind, hasPixels: kind === 'raster',
});
const base = (): SelRow[] => [
  mk(-1, 'raster'), mk(-1, 'raster'), mk(-1, 'raster'), mk(-1, 'raster'),
  mk(-1, 'group', true), mk(4, 'raster'), mk(4, 'raster'), mk(4, 'raster'),
  mk(-1, 'raster'), mk(-1, 'empty'), mk(-1, 'text'),
];
const none: SelState = { sel: [], anchor: -1 };

// ---- クリック -----------------------------------------------------------------------------------
{
  const rows = base();
  let s = clickSelect(rows, none, 2);
  check('クリック: その 1 行だけ', eq(s.sel, [2]) && s.anchor === 2);
  s = clickSelect(rows, s, 3);
  check('クリック: 別の行を押すと置き換わる', eq(s.sel, [3]));
  s = clickSelect(rows, s, 3);
  check('クリック: 選ばれている 1 行をもう一度押すと解除', eq(s.sel, []) && s.anchor === 3);
  s = clickSelect(rows, clickSelect(rows, none, 1), 3, { ctrl: true });
  s = clickSelect(rows, s, 1, { ctrl: false });
  check('クリック: 複数選択中に選択済みの行を押すと、その 1 行だけになる（解除ではない）', eq(s.sel, [1]));
  check('範囲外・消去済みの行を押しても変わらない', eq(clickSelect(rows, none, 99).sel, []) && eq(clickSelect(Object.assign(base(), { 2: { ...rows[2], deleted: true } }), none, 2).sel, []));
}

// ---- Ctrl ---------------------------------------------------------------------------------------
{
  const rows = base();
  let s = clickSelect(rows, none, 1);
  s = clickSelect(rows, s, 3, { ctrl: true });
  s = clickSelect(rows, s, 0, { ctrl: true });
  check('Ctrl: 足す（昇順）', eq(s.sel, [0, 1, 3]) && s.anchor === 0);
  s = clickSelect(rows, s, 1, { ctrl: true });
  check('Ctrl: 外す', eq(s.sel, [0, 3]));
  check('Ctrl: 1 枚だけ選んでいて同じ行を Ctrl+クリックで空になる', eq(clickSelect(rows, clickSelect(rows, none, 2), 2, { ctrl: true }).sel, []));
}

// ---- Shift の範囲 -------------------------------------------------------------------------------
{
  const rows = base();
  let s = clickSelect(rows, none, 1);
  s = clickSelect(rows, s, 4, { shift: true });
  check('Shift: 起点から押した行まで（グループを含む）', eq(s.sel, [1, 2, 3, 4]) && s.anchor === 1);
  s = clickSelect(rows, s, 0, { shift: true });
  check('Shift: 逆向きも取れる・起点は動かない', eq(s.sel, [0, 1]) && s.anchor === 1);
  s = clickSelect(rows, clickSelect(rows, none, 0), 2, { ctrl: true });
  s = clickSelect(rows, s, 5, { shift: true, ctrl: true });
  check('Ctrl+Shift: 今の選択に範囲を足す', eq(s.sel, [0, 2, 3, 4, 5]), JSON.stringify(s.sel));
  check('Shift: 起点が無いときは押した行だけ', eq(clickSelect(rows, none, 3, { shift: true }).sel, [3]));
  // 畳んだグループの中の行は範囲に入らない
  const folded = base();
  folded[4] = { ...folded[4], open: false };
  s = clickSelect(folded, clickSelect(folded, none, 3), 8, { shift: true });
  check('Shift: 畳んだグループの中身は範囲に入らない（グループ自身は入る）', eq(s.sel, [3, 4, 8]), JSON.stringify(s.sel));
  // 消去された行は範囲に入らない
  const del = base();
  del[2] = { ...del[2], deleted: true };
  s = clickSelect(del, clickSelect(del, none, 1), 3, { shift: true });
  check('Shift: 消去済みの行は範囲に入らない', eq(s.sel, [1, 3]), JSON.stringify(s.sel));
}

// ---- 見える行・消去・畳み ------------------------------------------------------------------------
{
  const rows = base();
  check('見える行: 全部（開いているとき）', visibleRows(rows).length === 11);
  rows[4] = { ...rows[4], open: false };
  check('見える行: 畳むと中身 3 行が消える', eq(visibleRows(rows), [0, 1, 2, 3, 4, 8, 9, 10]));
  rows[4] = { ...rows[4], open: true, deleted: true };
  check('消去: グループを消すと中身も見えない', eq(visibleRows(rows), [0, 1, 2, 3, 8, 9, 10]) && rowGone(rows, 6));
  check('selectAll: 見えている行すべて', eq(selectAllRows(rows), [0, 1, 2, 3, 8, 9, 10]));
  check('pruneSelection: 消えた行を外す', eq(pruneSelection(rows, [0, 4, 6, 8]), [0, 8]));
  const f = base();
  f[4] = { ...f[4], open: false };
  check('pruneCollapsed: 畳まれて見えない行を外す（グループ自身は残る）', eq(pruneCollapsed(f, [3, 4, 5, 7]), [3, 4]));
}

// ---- カーソルの移動 -----------------------------------------------------------------------------
{
  const rows = base();
  check('↓: 次の行', moveCursor(rows, 2, 1) === 3);
  check('↑: 前の行', moveCursor(rows, 2, -1) === 1);
  check('端で止まる', moveCursor(rows, 0, -1) === 0 && moveCursor(rows, 10, 1) === 10);
  check('カーソルが無いとき: ↓ は先頭・↑ は末尾', moveCursor(rows, -1, 1) === 0 && moveCursor(rows, -1, -1) === 10);
  rows[4] = { ...rows[4], open: false };
  check('畳んだグループの中は飛ばす', moveCursor(rows, 4, 1) === 8);
  check('空の一覧', moveCursor([], -1, 1) === -1);
  // Shift+↓
  let s = clickSelect(base(), none, 1);
  s = extendTo(base(), s, moveCursor(base(), 1, 1));
  s = extendTo(base(), s, moveCursor(base(), 2, 1));
  check('Shift+↓ を 2 回: 起点から 3 行', eq(s.sel, [1, 2, 3]) && s.anchor === 1);
  s = extendTo(base(), s, 2);
  check('Shift+↑ で戻る', eq(s.sel, [1, 2]));
}

// ---- グループの展開・重複・加工できる枚数 -------------------------------------------------------
{
  const rows = base();
  check('グループを選ぶと中の 3 枚（グループ自身は数えない）', eq(expandLayers(rows, [4]), [5, 6, 7]));
  check('グループと中の 1 枚を両方選んでも重複しない', eq(expandLayers(rows, [4, 6, 2]), [2, 5, 6, 7]));
  check('畳んでいても中身は対象', eq(expandLayers(Object.assign(base(), { 4: { ...rows[4], open: false } }), [4]), [5, 6, 7]));
  check('加工できる種類は raster だけ', canProcess(rows[0]) && !canProcess(rows[4]) && !canProcess(rows[9]) && !canProcess(rows[10]));
  check('expandTargets: 空・文字・グループを除く', eq(expandTargets(rows, [8, 9, 10, 4]), [5, 6, 7, 8]));
  const s = summarize(rows, [8, 9, 10, 4]);
  check('summarize: 選択 6 枚・加工できるのは 4 枚', s.rows === 4 && s.layers === 6 && s.processable === 4, JSON.stringify(s));
  check('summarize: 何も選んでいない', eq(summarize(rows, []), { rows: 0, layers: 0, processable: 0 }));
  // 消去
  const del = base();
  del[5] = { ...del[5], deleted: true };
  check('消去した中身は数えない', eq(expandLayers(del, [4]), [6, 7]));
  del[4] = { ...del[4], deleted: true };
  check('グループごと消すと対象は 0・選択からも外れる', eq(expandLayers(del, [4]), []) && summarize(del, [4, 2]).rows === 1);
  // 加工できないレイヤーだけ
  check('文字だけ選ぶと加工できるのは 0 枚', summarize(rows, [10]).processable === 0 && summarize(rows, [10]).layers === 1);
  // 入れ子のグループ
  const nested: SelRow[] = [mk(-1, 'group', true), mk(0, 'group', true), mk(1, 'raster'), mk(0, 'raster'), mk(-1, 'raster')];
  check('入れ子のグループも中の画素レイヤーまで開く', eq(expandLayers(nested, [0]), [2, 3]));
  check('深いグループを選んでから外側も選んでも重複しない', eq(expandLayers(nested, [1, 0]), [2, 3]));
}

// ---- 10 アニメへ渡す（パネルは DOM が要るので、書きぶりを読んで確かめる。実動作は scripts/e2e-handoff.mjs の a）----
{
  const { readFileSync } = await import('node:fs');
  const panel = readFileSync(new URL('../src/layers/panel.ts', import.meta.url), 'utf8');
  const ui = readFileSync(new URL('../src/layers-ui.ts', import.meta.url), 'utf8');
  check('「動きへ送る（10 アニメ）」は「編集した PSD を保存」のすぐ下・同じ見た目', /data-r="save-psd">編集した PSD を保存<\/button>\s*\$\{host\.sendToRig \? '<button type="button" class="btn btn-secondary btn-block" data-act="to-rig" data-r="to-rig"[^>]*>動きへ送る（10 アニメ）</.test(panel));
  check('選べないのは保存と同じとき（保存中・送っている間・書き出し中）', /const making = saving \|\| sending \|\| exporting !== null;/.test(panel) && /el\.savePsd\.disabled = making/.test(panel) && /el\.toRig\.disabled = making/.test(panel));
  check('渡すファイルの名前は .psd で終わる・別の PSD に替わっていたら渡さない', /if \(epoch === docEpoch\) host\.sendToRig\(new File\(\[bytes\], `\$\{layers\.baseName \|\| 'image'\}\.psd`/.test(panel));
  check('渡す PSD は保存する PSD と同じ物（savePsd も psdBytes を使う）', /savePsd\(\) \{\s*host\.save\(new Blob\(\[await api\.psdBytes\(\)\]/.test(ui));
}

if (failures) {
  console.log(`\nFAIL（${failures} 件）`);
  process.exit(1);
}
console.log('\nALL PASS');
