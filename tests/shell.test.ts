// Run with: node --experimental-strip-types --no-warnings tests/shell.test.ts
// index.html を文字列として調べる: 既存コードが掴む id が 1 回ずつ在る・契約の置き場がある・タブとパネルが 6 つずつ・id の重複が無い。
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
const contract = ['ws-tabs', 'restore-panel', 'ai-status', 'history', 'file-card', 'tag-left', 'tag-right', 'btn-export-go'];
const missing = contract.filter((id) => count(id) !== 1);
check('契約 5.3 の id が 1 回ずつ存在する', missing.length === 0, missing.join(', '));
check('ws-tabs は role=tablist', /id="ws-tabs"[^>]*role="tablist"|role="tablist"[^>]*id="ws-tabs"/.test(html));
check('ai-status は hidden の button.status-chip', /<button[^>]*id="ai-status"[^>]*class="status-chip"[^>]*hidden|<button[^>]*class="status-chip"[^>]*id="ai-status"[^>]*hidden/.test(html));
check('restore-panel は空の div', /<div id="restore-panel"><\/div>/.test(html));
check('history は空の ol', /<ol[^>]*id="history"[^>]*><\/ol>/.test(html));

// (c) 6 つのタブと 6 つのパネル
const WS = ['import', 'restore', 'vector', 'color', 'layers', 'export'];
const tabIds = [...html.matchAll(/<button[^>]*role="tab"[^>]*data-ws="([^"]+)"/g)].map((m) => m[1]);
check('タブが 6 つ（順序どおり）', tabIds.join() === WS.join(), tabIds.join());
const panelIds = [...html.matchAll(/data-ws-panel="([^"]+)"/g)].map((m) => m[1]);
check('data-ws-panel が 6 つ（順序どおり）', panelIds.join() === WS.join(), panelIds.join());
check('main#app に data-state と data-ws がある', /<main[^>]*id="app"[^>]*data-state="empty"[^>]*data-ws="import"/.test(html));

// (d) id の重複
const dup = [...new Set(ids.filter((id, i) => ids.indexOf(id) !== i))];
check('id の重複が無い', dup.length === 0, dup.join(', '));

// 仕様の文言・ページの題
check('ページの題', html.includes('<title>アセットメーカー — イラストの復元・ベクター化・PSD</title>'));
check('導入画面の見出し', html.includes('イラストを、使える素材に'));

console.log(failures ? `\n${failures} check(s) failed` : '\nAll checks passed');
process.exit(failures ? 1 : 0);
