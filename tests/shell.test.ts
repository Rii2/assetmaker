// Run with: node --experimental-strip-types --no-warnings tests/shell.test.ts
// index.html を文字列として調べる: 既存コードが掴む id が 1 回ずつ在る・契約の置き場がある・タブは 4 つの組に入り、パネルは 10 個・id の重複が無い。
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
const contract = ['ws-groups', 'ws-tabs', 'home-cards', 'home-now-rows', 'hero-drafts', 'next', 'restore-panel', 'cutout-panel', 'color-panel', 'vecopt-panel', 'ai-status', 'history', 'file-card', 'tag-left', 'tag-right', 'btn-export-go', 'parts-panel', 'batch-panel', 'batch-stage', 'rig-panel', 'rig-stage', 'scene-panel', 'scene-stage'];
const missing = contract.filter((id) => count(id) !== 1);
check('契約 5.3 の id が 1 回ずつ存在する', missing.length === 0, missing.join(', '));
check('ws-tabs は role=tablist', /id="ws-tabs"[^>]*role="tablist"|role="tablist"[^>]*id="ws-tabs"/.test(html));
check('ai-status は hidden の button.status-chip', /<button[^>]*id="ai-status"[^>]*class="status-chip"[^>]*hidden|<button[^>]*class="status-chip"[^>]*id="ai-status"[^>]*hidden/.test(html));
check('restore-panel は空の div', /<div id="restore-panel"><\/div>/.test(html));
check('history は空の ol', /<ol[^>]*id="history"[^>]*><\/ol>/.test(html));

// (c) 上の段の 4 つの組・下の段の 9 つのタブ・10 個のパネル（契約 docs/assetmaker/entrance-contract.md）
const WS = ['import', 'restore', 'cutout', 'vector', 'color', 'layers', 'export', 'parts', 'batch', 'rig', 'scene'];
const { WS_GROUPS, groupOf, readLastTabs, dropText } = await import('../src/shell/groups.ts');
const tabIds = [...html.matchAll(/<button[^>]*role="tab"[^>]*data-ws="([^"]+)"/g)].map((m) => m[1]);
const groupIds = [...html.matchAll(/<button[^>]*data-group="([^"]+)"/g)].map((m) => m[1]);
check('上の段は 4 つの組（整える・分ける・動かす・まとめて）', groupIds.join() === 'polish,split,move,bulk' && groupIds.join() === WS_GROUPS.map((g) => g.id).join() && WS_GROUPS.map((g) => g.name).join() === '整える,分ける,動かす,まとめて');
check('下の段のタブは、組の並びのとおり（最初の画面と書き出しは入らない）', tabIds.join() === WS_GROUPS.flatMap((g) => [...g.tabs]).join() && [...tabIds, 'import', 'export'].sort().join() === [...WS].sort().join(), tabIds.join());
check('タブと組に番号を出さない', !html.includes('ws-num') && !/<(?:h[1-3]|b|small|button)[^>]*>\s*(?:0[1-9]|1[01]) /.test(html));
check('groupOf: 画面から組・最初の画面と書き出しは null', groupOf('cutout') === 'polish' && groupOf('parts') === 'split' && groupOf('scene') === 'move' && groupOf('batch') === 'bulk' && groupOf('import') === null && groupOf('export') === null);
check('readLastTabs: 壊れた値・ほかの組の画面は、組の左端になる', JSON.stringify(readLastTabs(null)) === JSON.stringify({ polish: 'restore', split: 'layers', move: 'rig', bulk: 'batch' }) && readLastTabs({ polish: 'vector', move: 'cutout' }).polish === 'vector' && readLastTabs({ polish: 'vector', move: 'cutout' }).move === 'rig');
check('dropText: 落とすと何が起きるかを言う', dropText('import', false) === '絵を開く' && dropText('cutout', true) === 'この絵に替える' && dropText('cutout', false) === '絵を開く' && dropText('rig', true).startsWith('絵を開く'));
const panelIds = [...html.matchAll(/data-ws-panel="([^"]+)"/g)].map((m) => m[1]);
check('data-ws-panel が 10 個（最初の画面のほか・順序どおり）', panelIds.join() === WS.filter((id) => id !== 'import').join(), panelIds.join());
// 置き場所: 空の div。色は欄の先頭・ベクターは欄の最後・切り抜きは欄の中
check('cutout-panel・color-panel・vecopt-panel は空の div', ['cutout-panel', 'color-panel', 'vecopt-panel'].every((id) => new RegExp(`<div id="${id}"></div>`).test(html)));
const panelBody = (ws: string) => html.split(`data-ws-panel="${ws}"`)[1].split('</section>')[0];
check('color-panel は色の欄の先頭', /^[^<]*>\s*<div id="color-panel"><\/div>/.test(panelBody('color')));
check('vecopt-panel はベクターの欄の最後', /<div id="vecopt-panel"><\/div>\s*$/.test(panelBody('vector')));
check('切り抜きの欄に「画像を開くと使えます」', /class="ws-empty">画像を開くと使えます</.test(panelBody('cutout')));
check('タブの Alt+数字は、画面の並び（WORKSPACE_IDS）のまま', WS.every((id, i) => !tabIds.includes(id) || new RegExp(`data-ws="${id}"[^>]*data-tip="[^"]*\\(Alt\\+${i === 10 ? '-' : (i + 1) % 10}\\)"`).test(html)));

// 枠のコード: ワークスペースの一覧・Alt+1〜7・第 2 波の区画
const wsSrc = readFileSync(new URL('../src/shell/workspaces.ts', import.meta.url), 'utf8');
const listed = /WORKSPACE_IDS: readonly WorkspaceId\[\] = \[([^\]]+)\]/.exec(wsSrc)?.[1].replace(/['\s]/g, '').split(',') ?? [];
check('WORKSPACE_IDS が 11 個（順序どおり）', listed.join() === WS.join(), listed.join());
check('Alt+1〜9・Alt+0 を受ける', wsSrc.includes('Digit([0-9])') && wsSrc.includes('(Number(m[1]) + 9) % 10') && wsSrc.includes("e.code !== 'Minus'"));
const mainSrc = readFileSync(new URL('../src/main.ts', import.meta.url), 'utf8');
for (const [tag, name] of [['P3', '色'], ['P4', '最適化'], ['P5', '切り抜き'], ['P6', 'パーツ'], ['P7', '一括'], ['P9', 'アニメ'], ['P11', '動画'], ['P13', '入口']]) {
  const a = mainSrc.indexOf(`// ==== [${tag}] ${name} ====`), b = mainSrc.indexOf(`// ==== [${tag}] ${name} ここまで ====`);
  check(`main.ts に [${tag}] の区画（開始と終了）がある`, a > 0 && b > a);
}
const firstRegion = mainSrc.indexOf('// ==== [P3] 色 ====');
check('showCompare・getStageInput・applyCutout は区画より上で定義', ['function showCompare', 'function getStageInput', 'function applyCutout'].every((f) => { const i = mainSrc.indexOf(f); return i > 0 && i < firstRegion; }));

// p67 §6: 中央の差し替え・区画の並び・共通の口
check('batch-stage は hidden の section（中央の .workspace の中）', /<section[^>]*id="batch-stage"[^>]*hidden/.test(html) && html.indexOf('id="batch-stage"') > html.indexOf('id="workspace"') && html.indexOf('id="batch-stage"') < html.indexOf('class="inspector"'));
check('parts-panel・batch-panel は空の div', /<div id="parts-panel"><\/div>/.test(html) && /<div id="batch-panel"><\/div>/.test(html));
check('パーツの欄に「画像を開くと使えます」', /class="ws-empty">画像を開くと使えます</.test(panelBody('parts')));
const stageSrc = readFileSync(new URL('../src/shell/stage.ts', import.meta.url), 'utf8');
const apiNames = ['getWorkingImage', 'onWorkingImageChange', 'setOverlay', 'vectorizeToSvg', 'openPsdInLayers', 'getCurrentSettings'];
check('StageApi に 6 つの口の型がある', apiNames.every((n) => new RegExp(`\\b${n}\\(`).test(stageSrc)));
check('main.ts が 6 つの口を実装して stageApi にまとめている', apiNames.every((n) => new RegExp(`function ${n}\\(`).test(mainSrc)) && /const stageApi: StageApi = \{/.test(mainSrc));
const cssSrc = readFileSync(new URL('../src/style.css', import.meta.url), 'utf8');
check('設定欄の出し分けに parts・batch・rig がある', cssSrc.includes('.app[data-ws="parts"] .ws-panel:not([data-ws-panel="parts"])') && cssSrc.includes('.app[data-ws="batch"] .ws-panel:not([data-ws-panel="batch"])') && cssSrc.includes('.app[data-ws="rig"] .ws-panel:not([data-ws-panel="rig"])'));
check('空のとき、最初の画面・一括・アニメ・動画だけ画像なしで選べる（render・set・CSS）', /standalone = \(id: WorkspaceId\) => id === 'import' \|\| id === 'batch' \|\| id === 'rig' \|\| id === 'scene'/.test(wsSrc) && /isEmpty\(\) && !standalone\(current\)/.test(wsSrc) && /isEmpty\(\) && !standalone\(id\)/.test(wsSrc) && cssSrc.includes('.app[data-state="empty"][data-ws="batch"] .workspace') && cssSrc.includes('.app[data-state="empty"][data-ws="rig"] .workspace'));
check('batch の間はビューアを隠して batch-stage を出す', cssSrc.includes('.app[data-ws="batch"] .workspace > :not(.batch-stage)'));
check('rig の間はビューアを隠して rig-stage を出す', cssSrc.includes('.app[data-ws="rig"] .workspace > :not(.rig-stage)'));

// p9 §5.1: 10 アニメの枠
check('rig-stage は hidden の section（中央の .workspace の中）・rig-panel は空の div', /<section[^>]*id="rig-stage"[^>]*hidden/.test(html) && html.indexOf('id="rig-stage"') > html.indexOf('id="workspace"') && html.indexOf('id="rig-stage"') < html.indexOf('class="inspector"') && /<div id="rig-panel"><\/div>/.test(html));
check('アニメのタブ: tab-rig・名前「アニメ」・data-tip「アニメ (Alt+0)」', /id="tab-rig" data-ws="rig"[^>]*data-tip="アニメ \(Alt\+0\)"><span class="ws-name">アニメ<\/span>/.test(html));
check('rig の間はベクター化を走らせない（deferRun）・window.__am.rig を出す', /return ws === 'import' \|\| [^;]*ws === 'rig' \|\| ws === 'scene' \|\| \(ws === 'layers'/.test(mainSrc) && /get rig\(\) \{ return rigPanel; \}/.test(mainSrc));
check('rig-stage・rig-panel の上へのドロップは既存のドロップ処理が横取りしない', mainSrc.includes("closest('#rig-stage, #rig-panel, #scene-stage, #scene-panel')") && /if \(inRigArea\(e\)\) return;/.test(mainSrc));
check('scene-stage は hidden の section・scene-panel は空の div・見ている間はほかを隠す', /<section[^>]*id="scene-stage"[^>]*hidden/.test(html) && /<div id="scene-panel"><\/div>/.test(html) && cssSrc.includes('.app[data-ws="scene"] .workspace > :not(.scene-stage)') && cssSrc.includes('.app[data-state="empty"][data-ws="scene"] .workspace'));
check('main.ts: 08 の sendToRig から 10 の importFromParts を呼ぶ', /sendToRig: \(\) => sendToRig\(\)/.test(mainSrc) && /shell\.set\('rig'\);\s*void loadRig\(\)\.then\([^\n]*importFromParts\(\)/.test(mainSrc));
const rigSrc = readFileSync(new URL('../src/rig/panel.ts', import.meta.url), 'utf8');
check('src/rig/panel.ts に RigHost・RigPanel・createRigPanel（契約 §5.2 の口）', ['root: HTMLElement', 'stage: HTMLElement', 'shell: Shell', 'hasParts(): boolean', 'getPartsSource(): Promise<RigSource | null>', 'setActive(on: boolean): void', 'importFromParts(): Promise<void>', 'isBusy(): boolean', 'readonly debug: unknown', 'export function createRigPanel(host: RigHost): RigPanel'].every((t) => rigSrc.includes(t)) && /import type \{ Shell \} from '\.\.\/shell\/workspaces\.ts'/.test(rigSrc));

check('main#app に data-state と data-ws がある', /<main[^>]*id="app"[^>]*data-state="empty"[^>]*data-ws="import"/.test(html));

// (d) id の重複
const dup = [...new Set(ids.filter((id, i) => ids.indexOf(id) !== i))];
check('id の重複が無い', dup.length === 0, dup.join(', '));

// 仕様の文言・ページの題
check('ページの題', html.includes('<title>アセットメーカー — イラストの復元・ベクター化・PSD</title>'));
check('最初の画面の見出し', html.includes('何をしますか？'));

// ---- T8-SHELL: 履歴の保存・仕事の札・ショートカットの一覧・最初の画面 ----
const { SHORTCUTS, GROUPS, lintShortcuts, shortcutsHtml, isHelpKey } = await import('../src/shell/shortcuts.ts');
const lint = lintShortcuts();
// 「演じる」の欄は、スタジオと同じ字のキー（I・O・Esc）を別の意味で先に受けるので、同じ組に並べず「アニメ（演じる）」に分けた（組は 8 つ → 9 つ）
check('ショートカットの表: 同じ組でキーが重ならない・文言とキーが空でない・組が決まった 9 つ', lint.length === 0 && GROUPS.join() === '共通,表示,色・レイヤー,切り抜き,パーツ,一括,アニメ,アニメ（演じる）,動画', lint.join(' / '));
check('ショートカットの表: 9 つの組すべてに 1 つ以上ある', GROUPS.every((g) => SHORTCUTS.some((x) => x.group === g)));
check('ショートカットの表に Alt+1〜9 と Alt+0（10 アニメ）がある', SHORTCUTS.some((x) => x.keys.join('') === 'Alt+1〜Alt+9') && SHORTCUTS.some((x) => x.keys.join('') === 'Alt+0' && /アニメ/.test(x.label)));
check('ショートカットの表に ? ・5（並べる）・P（画素表示）がある', SHORTCUTS.some((x) => x.keys.includes('?')) && SHORTCUTS.some((x) => x.keys.includes('5') && /並べる/.test(x.label)) && SHORTCUTS.some((x) => x.keys.includes('P') && /画素/.test(x.label)));
check('重なりの検査が重なりを見つける（検査の検査）', lintShortcuts([{ group: '共通', keys: ['A'], label: 'x' }, { group: '共通', keys: ['A'], label: 'y' }]).length === 1 && lintShortcuts([{ group: '共通', keys: ['A'], label: ' ' }]).length === 1);
// 短い全角かっこの中は折り返さない塊（<span class="nw">）にする。塊の印と折り返してよい印（wbr）を除けば全部の文言が入っている
check('一覧の HTML に全部の文言が入る（折り返さない塊の印を除いて）', SHORTCUTS.every((x) => shortcutsHtml().replace(/<span class="nw">|<\/span>|<wbr>/g, '').replaceAll('\u00a0', ' ').includes(x.label.replace(/&/g, '&amp;'))));
check('一覧の数と単位の間（1 コマ・10 px）は、折れない空白', !/\d (?=\S)/.test(shortcutsHtml().replace(/<[^>]*>/g, '')) && shortcutsHtml().includes('1\u00a0コマ'));
check('アニメの組: タイムラインの中の ← →・口と合図の Enter も載せる', SHORTCUTS.some((x) => x.group === 'アニメ' && x.keys.join('') === '←→' && x.label.includes('タイムラインの中では前・次のキーの時刻へ')) && SHORTCUTS.some((x) => x.group === 'アニメ' && x.keys.join('') === 'Enter' && /口の形か合図/.test(x.label)));
check('再生範囲は「始め・終わり」と呼ぶ（「頭」と書かない）', !SHORTCUTS.some((x) => x.label.includes('再生範囲の頭')) && SHORTCUTS.filter((x) => x.label.includes('再生範囲の始め・終わり')).length === 2);
// 載せたキーが実際にコードにある（keydown を読んで拾った物の裏取り）
const read = (f: string) => readFileSync(new URL(`../src/${f}`, import.meta.url), 'utf8');
const src = { main: mainSrc, pal: read('palette-ui.ts'), brush: read('cutout/brush.ts'), parts: read('parts/panel.ts'), layers: read('layers-ui.ts'), lpanel: read('layers/panel.ts'), viewer: read('viewer.ts') };
check('載せたキーの裏取り: Ctrl+O・Ctrl+S・0・+・-・Alt+数字・Ctrl+V', /key\.toLowerCase\(\) === 'o'/.test(src.main) && /key\.toLowerCase\(\) === 's'/.test(src.main) && /e\.key === '0'/.test(src.main) && /e\.key === '\+'/.test(src.main) && /e\.key === '-'/.test(src.main) && wsSrc.includes('Digit([0-9])') && /addEventListener\('paste'/.test(src.main));
check('載せたキーの裏取り: 色（Delete・Backspace・Esc・Ctrl+Z/Y）・レイヤー一覧（F2・H・Ctrl+A・Space・Home・End）', /'Delete' \|\| e\.key === 'Backspace'/.test(src.pal) && /e\.key === 'Escape' && selected\.size/.test(src.pal) && ["case 'F2'", "case 'h'", "case 'a'", "case ' '", "case 'Home'", "case 'End'", "case 'ArrowLeft'"].every((k) => src.layers.includes(k)));
check('載せたキーの裏取り: 切り抜きの筆（X・[・]）・パーツ（X・Enter・Delete・Alt・F2）・仕切り線（← → Home End）・加工の Enter', /'x' \|\| e\.key === 'X'/.test(src.brush) && src.brush.includes("e.key === '['") && src.brush.includes("e.key === ']'") && /k === 'x' \|\| k === 'X'/.test(src.parts) && src.parts.includes("k === 'Enter'") && src.parts.includes("k === 'Delete'") && src.parts.includes("e.key === 'Alt'") && src.parts.includes("'F2'") && ['ArrowLeft', 'ArrowRight', 'Home', 'End'].every((k) => src.viewer.includes(`e.key === '${k}'`)) && src.lpanel.includes("e.key !== 'Enter'"));
// 字を打つ所の見分けは 1 つだけ（画面ごとに書くと、つまみの後だけ Ctrl+Z が効かないような違いが出る）
check('アニメの枠・タイムライン・この一覧は、字を打つ所の見分けを shell/typing.ts の物にする', ['rig/panel.ts', 'rig/ui-timeline-keys.ts', 'shell/shortcuts.ts'].every((f) => /import \{ typingIn \} from '[^']*typing\.ts'/.test(read(f)) && !/const typing(In)? =/.test(read(f))));
check('アニメのステージと動画は、Space を受ける部品の見分けを shell/typing.ts の ownsSpace にする（マウスで押した後の Space は再生）', ['rig/stage.ts', 'scene/panel.ts'].every((f) => /import \{ ownsSpace, typingIn \} from '[^']*typing\.ts'/.test(read(f)) && /ownsSpace\((t|e\.target)\)/.test(read(f)) && !read(f).includes("matches(':focus-visible')")) && /matches\(':focus-visible'\) && !byMouse/.test(read('shell/typing.ts')));
// アニメのタイムラインと時刻のキー（pro-ui-spec.md §2.6・§3.9）。演じる（§5.4）と動画（§10.6）の新しいキーは、それぞれの画面の試験が見る
const tlKeys = read('rig/ui-timeline-keys.ts'), rigStage = read('rig/stage.ts');
const animeKeys = new Set(SHORTCUTS.filter((x) => x.group === 'アニメ').flatMap((x) => x.keys));
check('アニメの組に、時刻・タイムラインのキーが全部ある', [',', '.', '<', '>', 'F', 'T', 'Ctrl+A', 'Ctrl+C', 'Ctrl+X', 'Ctrl+V', 'Ctrl+Shift+V', 'Ctrl+D', 'Delete', 'I', 'O', 'M', 'G', '+', '-', 'Home', 'End'].every((k) => animeKeys.has(k)));
check('載せたキーの裏取り: タイムライン（Ctrl+A/C/X/V/D・Delete・Home/End・+/-・I/O/M/G・Shift+←→）と、ステージ（, . < > F T）', ["'axvd'", "k === 'c'", "case 'Delete': case 'Backspace'", "case 'Home'", "case 'End'", "case '+'", "case '-'", "case 'i': case 'o': case 'm': case 'g'", 'act.nudge', "case 'Enter'", 'act.open'].every((k) => tlKeys.includes(k)) && ["key === 'f' || key === 't'", "key !== ',' && key !== '.' && key !== '<' && key !== '>'"].every((k) => rigStage.includes(k)));
check('演じる（A I U E O・Q W・R・Esc）と、動画（M・I O・, .・< >・↑ ↓・Enter）のキーがある', ['A', 'I', 'U', 'E', 'O', 'Q', 'W', 'R', 'Esc'].every((k) => SHORTCUTS.some((x) => x.group === 'アニメ（演じる）' && x.keys.includes(k))) && ['M', 'I', 'O', ',', '.', '<', '>', '↑', '↓', 'Enter'].every((k) => SHORTCUTS.some((x) => x.group === '動画' && x.keys.includes(k))));
const shortSrc = readFileSync(new URL('../src/shell/shortcuts.ts', import.meta.url), 'utf8');
check('? は入力中と dialog が開いている間は効かない・ⓘ の吹き出しにも入口がある', /isHelpKey\(e\)/.test(shortSrc) && shortSrc.includes("typingIn(e.target) || document.querySelector('dialog[open]')") && /id="btn-shortcuts"/.test(html) && /<dialog[^>]*id="shortcuts-dialog"/.test(html) && /<symbol id="i-keyboard"/.test(html));
check('下の帯に #jobs（#stats の次・role=status は付けない）', /id="stats"[^>]*><\/div>\s*<div class="jobs" id="jobs" hidden><\/div>/.test(html) && !/id="jobs"[^>]*role=/.test(html));
check('Shell に setJob（ws・{text, ratio?}）がある・札は 2 つまで・「ほか」', /setJob\(ws: WorkspaceId, job: \{ text: string; ratio\?: number \} \| null\): void/.test(wsSrc) && wsSrc.includes('slice(0, 2)') && wsSrc.includes('ほか'));
const goals = [...html.matchAll(/<button[^>]*class="home-card"[^>]*data-goal="([^"]+)"/g)].map((m) => m[1]);
check('最初の画面: 目的の札が 6 枚・外に送らないことの一文・作品と照明の入口', goals.join() === 'restore,cutout,rig,scene,batch,open' && html.includes('画像は外に送りません') && ['btn-hero-work', 'btn-hero-light', 'btn-hero-scene-light', 'btn-sample', 'btn-work-save'].every((id) => count(id) === 1));
const { nextPlan, NEXT_LABEL } = await import('../src/shell/next-plan.ts');
const none = { restore: false, cutout: null, parts: false, psd: false, character: false } as const;
const all = { restore: true, cutout: 'bg', parts: true, psd: true, character: true } as const;
check('次にすること: 結果が無い画面には出ない', WS.every((id) => nextPlan(id as 'rig', none) === null));
check('次にすること: 復元 → 背景を消す → パーツに分ける → アニメで動かす → 動画に入れる・PSD はアニメへ', (['restore', 'cutout', 'parts', 'layers', 'rig'] as const).map((id) => nextPlan(id, all)?.main).join() === 'cutout,parts,rig,rig,scene');
check('次にすること: 色・ベクター・動画・一括・書き出し・最初の画面では出ない', (['color', 'vector', 'scene', 'batch', 'export', 'import'] as const).every((id) => nextPlan(id, all) === null));
check('次にすること: 「ほかの行き先」に同じ行き先を並べない・文言がある', (['restore', 'cutout', 'parts', 'layers', 'rig'] as const).every((id) => { const p = nextPlan(id, all)!; const ids = [p.main, ...p.others]; return new Set(ids).size === ids.length && ids.every((x) => NEXT_LABEL[x]) && p.done !== ''; }));
check('次にすること: アニメからは、顔と表情へも進める', nextPlan('rig', all)?.others.join() === 'face,batch,export');
check('次にすること: 線画を取り出したときは「線画ができました」', nextPlan('cutout', { ...all, cutout: 'line' })?.done === '線画ができました');
check('次にすること: 線画 → 下塗りする', nextPlan('cutout', { ...all, cutout: 'line' })?.main === 'flat');
check('履歴の行: 2 行目（h-detail）と「PNG で保存」（h-save）', mainSrc.includes("'h-detail'") && mainSrc.includes("'icon-btn h-save'") && mainSrc.includes('この段を PNG で保存'));
check('isHelpKey: key ? か、code Slash + Shift（key が / のとき）で true・Shift 無しの / は false',
  isHelpKey({ key: '?' }) && isHelpKey({ key: '/', code: 'Slash', shiftKey: true }) && !isHelpKey({ key: '/', code: 'Slash', shiftKey: false }) && !isHelpKey({ key: 'a', code: 'KeyA', shiftKey: true }));
check('表示の切替の文言: 「（比較・元・結果・輪郭）」は折り返さない塊（nw）に入る', shortcutsHtml().includes('<span class="nw">（比較・元・結果・輪郭）</span>'));
check('パーツの [ ] は AI の候補があるとき「狭く・広く」', SHORTCUTS.some((x) => x.group === 'パーツ' && x.keys.join('') === '[]' && /狭く・広く/.test(x.label)));
const decSrc = readFileSync(new URL('../src/decode.ts', import.meta.url), 'utf8');
check('読み込みの上限は 2,400 万画素', /MAX_SOURCE_PIXELS = 24_000_000/.test(decSrc));

console.log(failures ? `\n${failures} check(s) failed` : '\nAll checks passed');
process.exit(failures ? 1 : 0);
