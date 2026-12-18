// Run with: node --experimental-strip-types --no-warnings tests/shell.test.ts
// index.html を文字列として調べる: 既存コードが掴む id が 1 回ずつ在る・契約の置き場がある・タブとパネルが 9 つずつ・id の重複が無い。
import { readFileSync } from 'node:fs';

let failures = 0;
function check(name: string, ok: boolean, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
  if (!ok) failures++;
}

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const ids = [...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]);
const count = (id: string) => ids.filter((x) => x === id).length;

// (a) 既存コードが $('…') / $<…>('…') / getElementById('…') で掴んでいる id
const grabbed = new Set<string>();
for (const f of ['main.ts', 'palette-ui.ts', 'layers-ui.ts', 'viewer.ts']) {
  const src = readFileSync(new URL(`../src/${f}`, import.meta.url), 'utf8');
  for (const m of src.matchAll(/(?:\$(?:<[^>()]*>)?|getElementById)\(\s*'([^']+)'\s*\)/g)) grabbed.add(m[1]);
  // bindRadio('id', …) / setRadio('id', …) も id で掴む
  for (const m of src.matchAll(/(?:bindRadio|setRadio)\(\s*'([^']+)'/g)) grabbed.add(m[1]);
}
check('main/palette/layers/viewer が掴む id を拾えた', grabbed.size > 60, `${grabbed.size} 件`);
const bad = [...grabbed].filter((id) => count(id) !== 1);
check('掴まれている id が全部 1 回ずつ存在する', bad.length === 0, bad.map((id) => `${id}×${count(id)}`).join(', '));

// (b) 契約 5.3 の置き場
const contract = ['ws-tabs', 'restore-panel', 'cutout-panel', 'color-panel', 'vecopt-panel', 'ai-status', 'history', 'file-card', 'tag-left', 'tag-right', 'btn-export-go', 'parts-panel', 'batch-panel', 'batch-stage'];
const missing = contract.filter((id) => count(id) !== 1);
check('契約 5.3 の id が 1 回ずつ存在する', missing.length === 0, missing.join(', '));
check('ws-tabs は role=tablist', /id="ws-tabs"[^>]*role="tablist"|role="tablist"[^>]*id="ws-tabs"/.test(html));
check('ai-status は hidden の button.status-chip', /<button[^>]*id="ai-status"[^>]*class="status-chip"[^>]*hidden|<button[^>]*class="status-chip"[^>]*id="ai-status"[^>]*hidden/.test(html));
check('restore-panel は空の div', /<div id="restore-panel"><\/div>/.test(html));
check('history は空の ol', /<ol[^>]*id="history"[^>]*><\/ol>/.test(html));

// (c) 9 つのタブと 9 つのパネル（契約 p345 §6・p67 §6）
const WS = ['import', 'restore', 'cutout', 'vector', 'color', 'layers', 'export', 'parts', 'batch'];
const tabIds = [...html.matchAll(/<button[^>]*role="tab"[^>]*data-ws="([^"]+)"/g)].map((m) => m[1]);
check('タブが 9 つ（順序どおり）', tabIds.join() === WS.join(), tabIds.join());
const panelIds = [...html.matchAll(/data-ws-panel="([^"]+)"/g)].map((m) => m[1]);
check('data-ws-panel が 9 つ（順序どおり）', panelIds.join() === WS.join(), panelIds.join());
// 置き場所: 空の div。色は欄の先頭・ベクターは欄の最後・切り抜きは欄の中
check('cutout-panel・color-panel・vecopt-panel は空の div', ['cutout-panel', 'color-panel', 'vecopt-panel'].every((id) => new RegExp(`<div id="${id}"></div>`).test(html)));
const panelBody = (ws: string) => html.split(`data-ws-panel="${ws}"`)[1].split('</section>')[0];
check('color-panel は色の欄の先頭', /^[^<]*>\s*<div id="color-panel"><\/div>/.test(panelBody('color')));
check('vecopt-panel はベクターの欄の最後', /<div id="vecopt-panel"><\/div>\s*$/.test(panelBody('vector')));
check('切り抜きの欄に「画像を開くと使えます」', /class="ws-empty">画像を開くと使えます</.test(panelBody('cutout')));
check('タブの Alt+数字が 1〜9 の順', WS.every((id, i) => new RegExp(`data-ws="${id}"[^>]*data-tip="[^"]*\\(Alt\\+${i + 1}\\)"`).test(html)));

// 枠のコード: ワークスペースの一覧・Alt+1〜7・第 2 波の区画
const wsSrc = readFileSync(new URL('../src/shell/workspaces.ts', import.meta.url), 'utf8');
const listed = /WORKSPACE_IDS: readonly WorkspaceId\[\] = \[([^\]]+)\]/.exec(wsSrc)?.[1].replace(/['\s]/g, '').split(',') ?? [];
check('WORKSPACE_IDS が 9 つ（順序どおり）', listed.join() === WS.join(), listed.join());
check('Alt+1〜9 を受ける', wsSrc.includes('Digit([1-9])'));
const mainSrc = readFileSync(new URL('../src/main.ts', import.meta.url), 'utf8');
for (const [tag, name] of [['P3', '色'], ['P4', '最適化'], ['P5', '切り抜き'], ['P6', 'パーツ'], ['P7', '一括']]) {
  const a = mainSrc.indexOf(`// ==== [${tag}] ${name} ====`), b = mainSrc.indexOf(`// ==== [${tag}] ${name} ここまで ====`);
  check(`main.ts に [${tag}] の区画（開始と終了）がある`, a > 0 && b > a);
}
const firstRegion = mainSrc.indexOf('// ==== [P3] 色 ====');
check('showCompare・getStageInput・applyCutout は区画より上で定義', ['function showCompare', 'function getStageInput', 'function applyCutout'].every((f) => { const i = mainSrc.indexOf(f); return i > 0 && i < firstRegion; }));

// p67 §6: 08・09 のタブの前の区切り・中央の差し替え・区画の並び・共通の口
const tabsBlock = html.split('id="ws-tabs"')[1].split('</nav>')[0];
check('07 と 08 の間に区切り（ws-sep）が 1 つある', (tabsBlock.match(/class="ws-sep"/g) ?? []).length === 1 && tabsBlock.indexOf('id="tab-export"') < tabsBlock.indexOf('class="ws-sep"') && tabsBlock.indexOf('class="ws-sep"') < tabsBlock.indexOf('id="tab-parts"'));
check('batch-stage は hidden の section（中央の .workspace の中）', /<section[^>]*id="batch-stage"[^>]*hidden/.test(html) && html.indexOf('id="batch-stage"') > html.indexOf('id="workspace"') && html.indexOf('id="batch-stage"') < html.indexOf('class="inspector"'));
check('parts-panel・batch-panel は空の div', /<div id="parts-panel"><\/div>/.test(html) && /<div id="batch-panel"><\/div>/.test(html));
check('パーツの欄に「画像を開くと使えます」', /class="ws-empty">画像を開くと使えます</.test(panelBody('parts')));
const stageSrc = readFileSync(new URL('../src/shell/stage.ts', import.meta.url), 'utf8');
const apiNames = ['getWorkingImage', 'onWorkingImageChange', 'setOverlay', 'vectorizeToSvg', 'openPsdInLayers', 'getCurrentSettings'];
check('StageApi に 6 つの口の型がある', apiNames.every((n) => new RegExp(`\\b${n}\\(`).test(stageSrc)));
check('main.ts が 6 つの口を実装して stageApi にまとめている', apiNames.every((n) => new RegExp(`function ${n}\\(`).test(mainSrc)) && /const stageApi: StageApi = \{/.test(mainSrc));
const cssSrc = readFileSync(new URL('../src/style.css', import.meta.url), 'utf8');
check('設定欄の出し分けに parts・batch がある', cssSrc.includes('.app[data-ws="parts"] .ws-panel:not([data-ws-panel="parts"])') && cssSrc.includes('.app[data-ws="batch"] .ws-panel:not([data-ws-panel="batch"])'));
check('空のとき 09 一括だけ画像なしで選べる（render・set・CSS）', /empty && id !== 'import' && id !== 'batch'/.test(wsSrc) && /isEmpty\(\) && id !== 'import' && id !== 'batch'/.test(wsSrc) && cssSrc.includes('.app[data-state="empty"][data-ws="batch"] .workspace'));
check('batch の間はビューアを隠して batch-stage を出す', cssSrc.includes('.app[data-ws="batch"] .workspace > :not(.batch-stage)'));

check('main#app に data-state と data-ws がある', /<main[^>]*id="app"[^>]*data-state="empty"[^>]*data-ws="import"/.test(html));

// (d) id の重複
const dup = [...new Set(ids.filter((id, i) => ids.indexOf(id) !== i))];
check('id の重複が無い', dup.length === 0, dup.join(', '));

// 仕様の文言・ページの題
check('ページの題', html.includes('<title>アセットメーカー — イラストの復元・ベクター化・PSD</title>'));
check('導入画面の見出し', html.includes('イラストを、使える素材に'));

console.log(failures ? `\n${failures} check(s) failed` : '\nAll checks passed');
process.exit(failures ? 1 : 0);
