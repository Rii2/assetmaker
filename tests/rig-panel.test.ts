// Run with: node --experimental-strip-types --no-warnings tests/rig-panel.test.ts
// 10 アニメの枠の、画面を触らない部分（src/rig/panel-model.ts）の試験。
import { readFileSync } from 'node:fs';
import { addVariant, emptyCharacter } from '../src/rig/character.ts';
import { BUILTIN_TEMPLATES } from '../src/rig/templates.ts';
import {
  CLOSE_MESSAGE, PREFS_DEFAULT, PREFS_KEY, addPngVariant, alphaBounds, amcharFileName, baseName, buildOptions, clampName, cleanPrefs, cropImage, errorCodeOf, errorText, fileKind,
  MAX_PACKAGE_BYTES, MAX_PNG_BYTES, REPLACE_CLEAN_MESSAGE, REPLACE_MESSAGE, TOO_LARGE_FILE_TEXT, tooLargeFile, tooLargeImage,
  TO_LAYERS_MESSAGE, fitToCanvas, menuDisabled, hiddenNote, historyKey, idleIdFor, placeVariant, psdOptions, readPrefs, redoTip, safeFileBase, stepAfterLoad, undoTip,
} from '../src/rig/panel-model.ts';
import { RigError } from '../src/rig/types.ts';
import type { RigCharacter } from '../src/rig/types.ts';
import type { RGBAImage } from '../src/core/types.ts';

let passes = 0;
let failures = 0;
function check(name: string, ok: boolean, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
  if (ok) passes++; else failures++;
}
const img = (w: number, h: number, boxes: { x: number; y: number; w: number; h: number }[] = []): RGBAImage => {
  const data = new Uint8ClampedArray(w * h * 4);
  for (const b of boxes) for (let y = b.y; y < b.y + b.h; y++) for (let x = b.x; x < b.x + b.w; x++) { const o = (y * w + x) * 4; data[o] = 200; data[o + 1] = 10; data[o + 2] = 20; data[o + 3] = 255; }
  return { data, width: w, height: h };
};

// ---- 拡張子 ----
check('fileKind: psd・PSD・.amchar・png・その他', fileKind('a.psd') === 'psd' && fileKind('A.PSD') === 'psd' && fileKind('x.AmChar') === 'amchar' && fileKind('p.png') === 'png' && fileKind('p.jpg') === 'other' && fileKind('psd') === 'other' && fileKind('a.psd.txt') === 'other' && fileKind('') === 'other');
check('fileKind: 名前に点が多くても最後の拡張子', fileKind('my.char.v2.amchar') === 'amchar' && fileKind(' a.psd ') === 'psd');

// ---- 失敗の文 ----
check('errorText: 仕様 §3 の 5 つ', errorText('bad_file') === 'この PSD は開けませんでした' && errorText('too_large') === '大きすぎます' && errorText('empty') === '絵のあるレイヤーがありません' && errorText('unsupported') === '新しい版で作られたファイルです' && errorText('internal') === '失敗しました。もう一度試してください');
check('errorText: cancelled・.amchar・png の言い換え', errorText('cancelled') === '中止しました' && errorText('bad_file', 'amchar') === 'この .amchar は開けませんでした' && errorText('bad_file', 'png') === 'この PNG は開けませんでした' && errorText('empty', 'png') === '絵のある部分がありません');
check('errorText: 開けない PSD と、絵の無い PSD は、次にすることも言う', errorText('bad_file', 'psd', 'x') === 'この PSD は開けませんでした。描いたソフトで、PSD に書き出し直してください' && errorText('empty', 'psd') === '絵のあるレイヤーがありません。レイヤーに分けた PSD を選んでください'
  && errorText('empty', 'psd-build', 'x') === '絵のあるレイヤーがありません。名前の付いたレイヤー（「頭」「胴体」など）に描いてから、開いてください。「ガイド」に描いた絵は入りません' && errorText('internal', 'psd-build') === errorText('internal'));
check('errorCodeOf: RigError は code・ふつうの Error や文字列は internal', errorCodeOf(new RigError('too_large', 'x')) === 'too_large' && errorCodeOf(new Error('x')) === 'internal' && errorCodeOf('x') === 'internal' && errorCodeOf(null) === 'internal' && errorCodeOf({ code: 'nope' }) === 'internal');

// ---- 名前・ファイル名 ----
check('clampName: 前後の空白を除く・40 字まで・サロゲートを割らない', clampName('  あ  ') === 'あ' && [...clampName('a'.repeat(60))].length === 40 && [...clampName('😀'.repeat(50))].length === 40 && clampName('😀'.repeat(50)).endsWith('😀'));
check('safeFileBase: 使えない字は _・空は character・末尾の点を除く', safeFileBase('a/b:c') === 'a_b_c' && safeFileBase('') === 'character' && safeFileBase('  ') === 'character' && safeFileBase('x.') === 'x' && safeFileBase('日本語') === '日本語');
check('amcharFileName: 拡張子つき・40 字に収める', amcharFileName('ミナ') === 'ミナ.amchar' && amcharFileName('a?b') === 'a_b.amchar' && [...amcharFileName('x'.repeat(100))].length === 40 + '.amchar'.length);
check('baseName: 拡張子とフォルダを除く', baseName('C:\\x\\hero.psd') === 'hero' && baseName('a/b/eye closed.png') === 'eye closed' && baseName('noext') === 'noext' && baseName('a.b.png') === 'a.b');

// ---- 取り込みの設定 ----
check('cleanPrefs: 既定・壊れた値は既定へ', JSON.stringify(cleanPrefs(null)) === JSON.stringify(PREFS_DEFAULT) && JSON.stringify(cleanPrefs({ splitLimbs: 1, joints: 'x' })) === JSON.stringify(PREFS_DEFAULT) && PREFS_DEFAULT.splitLimbs && PREFS_DEFAULT.fillHidden && PREFS_DEFAULT.joints === 'auto');
check('cleanPrefs: 正しい値は通る', JSON.stringify(cleanPrefs({ splitLimbs: false, fillHidden: false, joints: 'fit', guess: false, order: 'psd', autoTemplate: false })) === '{"splitLimbs":false,"fillHidden":false,"joints":"fit","guess":false,"order":"psd","autoTemplate":false}' && cleanPrefs({ order: 'template' }).order === 'template');
check('cleanPrefs: 前の版の記録（形から当てる・重なりの順・素体の自動えらびが無い）は、無い項目だけ初めの値', JSON.stringify(cleanPrefs({ splitLimbs: false, fillHidden: false, joints: 'fit' })) === '{"splitLimbs":false,"fillHidden":false,"joints":"fit","guess":true,"order":"auto","autoTemplate":true}');
check('cleanPrefs: 新しい項目の初めの値は 入・自動・絵に合わせて選ぶ・壊れた値もそこへ', PREFS_DEFAULT.guess && PREFS_DEFAULT.order === 'auto' && PREFS_DEFAULT.autoTemplate && JSON.stringify(cleanPrefs({ guess: 'no', order: 'PSD', autoTemplate: 0 })) === JSON.stringify(PREFS_DEFAULT));
const mem = (v: string | null) => ({ getItem: (k: string) => (k === PREFS_KEY ? v : null) });
check('readPrefs: 保存から読む・壊れた JSON・null の storage は既定', readPrefs(mem('{"joints":"template"}')).joints === 'template' && readPrefs(mem('{oops')).joints === 'auto' && readPrefs(null).fillHidden === true && readPrefs(mem(null)).splitLimbs === true);
check('psdOptions: PSD のときは fillHidden が false・ほかはそのまま', (() => { const p = psdOptions({ splitLimbs: true, fillHidden: true, joints: 'fit' }); return p.fillHidden === false && p.splitLimbs && p.joints === 'fit'; })());
{
  const p = cleanPrefs({ splitLimbs: false, joints: 'fit', guess: false, order: 'template', autoTemplate: false });
  check('buildOptions: worker に渡すのは組み立ての設定だけ（画面だけの autoTemplate を混ぜない）', JSON.stringify(buildOptions(p)) === '{"splitLimbs":false,"fillHidden":true,"joints":"fit","guess":false,"order":"template"}' && JSON.stringify(psdOptions(p)) === '{"splitLimbs":false,"fillHidden":false,"joints":"fit","guess":false,"order":"template"}');
  // 09 一括は psdOptions をそのまま覚え書きの照らし合わせに使う。項目の無い設定に、項目を足さない（済んだ物をやり直さない）
  check('buildOptions: 渡された物に無い項目は足さない', JSON.stringify(psdOptions({ splitLimbs: true, fillHidden: true, joints: 'auto' })) === '{"splitLimbs":true,"fillHidden":false,"joints":"auto"}');
}

// ---- 取り込み後の行き先 ----
check('idleIdFor: 正面 = idle・横向き = side-idle', idleIdFor('front') === 'idle' && idleIdFor('side') === 'side-idle');
const ch = (loose: number) => ({ loose: Array.from({ length: loose }, () => ({})) }) as unknown as RigCharacter;
check('stepAfterLoad: 未割り当てがあれば 2・無ければ 3', stepAfterLoad(ch(2)) === 2 && stepAfterLoad(ch(0)) === 3);
check('stepAfterLoad: 未割り当てが全部、隠してあった絵（取り込みの知らせで分かる）なら 3・ほかの知らせだけなら 2', stepAfterLoad(ch(2), ['5 枚を割り当て', hiddenNote(2)]) === 3 && stepAfterLoad(ch(2), ['5 枚を割り当て', '未割り当て 2']) === 2);

// ---- 元に戻す ----
check('undoTip / redoTip', undoTip('関節を動かす') === '元に戻す: 関節を動かす（Ctrl+Z）' && undoTip(null) === '元に戻す（Ctrl+Z）' && redoTip() === 'やり直す（Ctrl+Shift+Z）');
const k = (key: string, o: Partial<{ ctrlKey: boolean; metaKey: boolean; shiftKey: boolean; altKey: boolean }> = {}) => ({ key, ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, ...o });
check('historyKey: Ctrl+Z = undo・Ctrl+Shift+Z / Ctrl+Y = redo', historyKey(k('z', { ctrlKey: true })) === 'undo' && historyKey(k('Z', { ctrlKey: true, shiftKey: true })) === 'redo' && historyKey(k('y', { ctrlKey: true })) === 'redo' && historyKey(k('z', { metaKey: true })) === 'undo');
check('historyKey: 修飾なし・Alt 付き・Ctrl+Shift+Y・別のキーは null', historyKey(k('z')) === null && historyKey(k('z', { ctrlKey: true, altKey: true })) === null && historyKey(k('y', { ctrlKey: true, shiftKey: true })) === null && historyKey(k('a', { ctrlKey: true })) === null);

// ---- 絵を足す位置 ----
{
  check('alphaBounds: 外接・全部透明は null', JSON.stringify(alphaBounds(img(10, 8, [{ x: 2, y: 3, w: 4, h: 2 }]))) === '{"x":2,"y":3,"w":4,"h":2}' && alphaBounds(img(5, 5)) === null);
  const src = img(10, 8, [{ x: 2, y: 3, w: 4, h: 2 }]);
  const c = cropImage(src, { x: 2, y: 3, w: 4, h: 2 });
  check('cropImage: 大きさと画素', c.width === 4 && c.height === 2 && c.data.length === 32 && c.data[3] === 255 && c.data[31] === 255);
  check('cropImage: 全体のときは同じ物を返す', cropImage(src, { x: 0, y: 0, w: 10, h: 8 }) === src);
  const canvas = { width: 10, height: 8 };
  const same = placeVariant(canvas, src, { x: 0, y: 0 });
  check('placeVariant: キャンバスと同じ大きさ → 余白を切って位置そのまま', !!same && same.x === 2 && same.y === 3 && same.image.width === 4 && same.image.height === 2);
  const small = img(6, 6, [{ x: 1, y: 1, w: 4, h: 2 }]);
  const mid = placeVariant({ width: 100, height: 200 }, small, { x: 50, y: 80 });
  check('placeVariant: 違う大きさ → 切った絵の中心を今の絵の中心に合わせる', !!mid && mid.x === 48 && mid.y === 79 && mid.image.width === 4 && mid.image.height === 2, JSON.stringify(mid && { x: mid.x, y: mid.y }));
  const none = placeVariant({ width: 100, height: 200 }, small, null);
  check('placeVariant: 目標が無ければキャンバスの中心', !!none && none.x === 48 && none.y === 99);
  const odd = placeVariant({ width: 100, height: 200 }, img(6, 6, [{ x: 0, y: 0, w: 3, h: 3 }]), { x: 10.5, y: 10.5 });
  check('placeVariant: 小数の中心は整数に丸める', !!odd && Number.isInteger(odd.x) && Number.isInteger(odd.y));
  check('placeVariant: 全部透明は null', placeVariant(canvas, img(10, 8), null) === null && placeVariant({ width: 3, height: 3 }, img(6, 6), null) === null);
}

check('errorText: PNG の too_large は「大きすぎます（長辺 4096px まで）」・ほかは「大きすぎます」', errorText('too_large', 'png') === '大きすぎます（長辺 4096px まで）' && errorText('too_large') === '大きすぎます' && errorText('too_large', 'psd') === '大きすぎます');
check('tooLargeFile: PNG は 64 MB・.psd と .amchar は 512 MB を超えたら断る（ちょうどは通す）', MAX_PNG_BYTES === 64 * 1024 * 1024 && MAX_PACKAGE_BYTES === 512 * 1024 * 1024 && !tooLargeFile('png', MAX_PNG_BYTES) && tooLargeFile('png', MAX_PNG_BYTES + 1) && !tooLargeFile('psd', 100 * 1024 * 1024) && !tooLargeFile('amchar', MAX_PACKAGE_BYTES) && tooLargeFile('psd', MAX_PACKAGE_BYTES + 1));
check('tooLargeImage: 長辺 4096 まで通し、4097 から断る', !tooLargeImage({ width: 4096, height: 4096 }) && tooLargeImage({ width: 4097, height: 10 }) && tooLargeImage({ width: 10, height: 5000 }));
check('確かめの文', CLOSE_MESSAGE === '今のキャラクターを閉じますか。保存していない変更は消えます');
check('入れ替える時の文: 保存していない変更がある時だけ、消えることを言う', REPLACE_MESSAGE === '今のキャラクターを入れ替えますか。保存していない変更は消えます' && REPLACE_CLEAN_MESSAGE === '今のキャラクターを入れ替えますか');
check('errorText: 大きすぎる PSD は、何がどこまでかと次にすることを出す（読む側の文のまま）', errorText('too_large', 'psd', TOO_LARGE_FILE_TEXT) === TOO_LARGE_FILE_TEXT && /512 MB まで/.test(TOO_LARGE_FILE_TEXT) && /開いてください$/.test(TOO_LARGE_FILE_TEXT));

// ---- PNG を足す（復号を待つ間に変わる）----
{
  const c0 = addVariant(emptyCharacter(BUILTIN_TEMPLATES[0], '口', 100, 100), 'mouth', '基本', img(10, 10, [{ x: 0, y: 0, w: 10, h: 10 }]), 40, 40);
  const png = img(6, 6, [{ x: 1, y: 1, w: 4, h: 4 }]);
  const a = addPngVariant(c0, 'mouth', '笑顔', png);
  const b = 'character' in a ? addPngVariant(a.character, 'mouth', '怒り', png) : a;
  check('addPngVariant: 続けて 2 枚足すと両方残り、後の絵を出す', 'character' in b && b.character.slots.mouth.variants.map((v) => v.name).join() === '基本,笑顔,怒り' && b.character.slots.mouth.active === 2);
  check('addPngVariant: 違う大きさの絵は、今の絵の中心に置く', 'character' in a && a.character.slots.mouth.variants[1].x === 43 && a.character.slots.mouth.variants[1].y === 43);
  check('addPngVariant: 全部透明 → empty・知らないスロット → refused', JSON.stringify([addPngVariant(c0, 'mouth', 'x', img(4, 4)), addPngVariant(c0, 'nazo', 'x', png)]) === '[{"fail":"empty"},{"fail":"refused"}]');
  const src = readFileSync(new URL('../src/rig/panel.ts', import.meta.url), 'utf8');
  const body = src.slice(src.indexOf('async addImageVariant('), src.indexOf('pickFile,', src.indexOf('async addImageVariant(')));
  check('addImageVariant: 復号の後は、今のキャラクターに足す・替わっていたら足さない', /const now = store\.character;[\s\S]*at !== loads[\s\S]*addPngVariant\(now,/.test(body));
}
// ---- 開いている画像を足す・メニュー・06 とのやりとり ----
{
  const cv = { width: 600, height: 900 };
  const fit = (width: number, height: number) => JSON.stringify(fitToCanvas(cv, { width, height }));
  const full = '{"width":600,"height":900}';
  check('fitToCanvas: 同じ比で大きさが違えばキャンバスの大きさ（拡大も縮小も）', fit(1200, 1800) === full && fit(300, 450) === full);
  check('fitToCanvas: 端数で 1 px ずれた物は同じ比', fit(683, 1024) === full && fit(682, 1024) === full);
  check('fitToCanvas: 同じ大きさ・違う比は変えない', fit(600, 900) === 'null' && fit(600, 800) === 'null' && fit(900, 600) === 'null' && fit(1024, 1024) === 'null');
  check('fitToCanvas: 小さな絵は 1 px の差でも比が違えば変えない・0 は変えない', fit(9, 12) === 'null' && fit(7, 9) === 'null' && fit(0, 0) === 'null');
  const d = (character: boolean, busy: boolean) => Object.entries(menuDisabled({ character, busy })).filter(([, v]) => v).map(([k2]) => k2).join();
  check('menuDisabled: キャラクターが居なければ「開く…」だけ選べる', d(false, false) === 'save,layers,art,batch,close');
  check('menuDisabled: 居れば全部・処理中は、ほかの画面へ渡す物と、絵の差し替えが選べない', d(true, false) === '' && d(true, true) === 'layers,art,batch');
  const panel = readFileSync(new URL('../src/rig/panel.ts', import.meta.url), 'utf8');
  check('メニュー: 保存・開く…・レイヤーで開く・絵だけ差し替える…・一括へ送る・閉じる の順', /save: el\([^\n]*'保存（\.amchar）'\),\s*open: el\([^\n]*'開く…'\),\s*layers: el\([^\n]*'レイヤーで開く'\),\s*art: el\([^\n]*'絵だけ差し替える…'\),\s*batch: el\([^\n]*'一括へ送る'\),\s*close: el\([^\n]*'閉じる'\)/.test(panel));
  check('PSD を開く: キャラクターが居れば 3 択を通す（触っていないサンプルは、そのまま入れ替える）', /kind === 'psd' && store\.character && !\(intake\.record\.sample && !intake\.record\.edited\)[\s\S]*askReplace\(isDirty\(\)\)[\s\S]*how === 'art'\) await intake\.replaceArt\(file\)[\s\S]*how !== 'new'\) return/.test(panel));
  check('レイヤーで開く: 画像を開いていれば確かめる → PSD を書き出す → openPsdInLayers', /getWorkingImage\(\) && !\(await confirm\(TO_LAYERS_MESSAGE[\s\S]*kind: 'psd'[\s\S]*openPsdInLayers\(f\.data, f\.name\)/.test(panel) && TO_LAYERS_MESSAGE.startsWith('今の絵を閉じて'));
  check('RigPanel.openFile は画面で開くのと同じ入口（確かめ・大きさの検査つき）', /openFile: \(file\) => actions\.openFile\(file\)/.test(panel));
}
const noVideo = 'このブラウザは動画を作れません（WebCodecs がありません）';
check('errorText: 書き出し・素体の読み込みは、投げた側の理由をそのまま出す', errorText('unsupported', 'export', noVideo) === noVideo && errorText('bad_file', 'template', 'テンプレートの JSON を読めません') === 'テンプレートの JSON を読めません');
check('errorText: 理由の文が無い・想定外の失敗は今までの文', errorText('unsupported', 'export') === '新しい版で作られたファイルです' && errorText('internal', 'export', 'x is undefined') === '失敗しました。もう一度試してください' && errorText('bad_file', 'amchar', 'なんとか') === 'この .amchar は開けませんでした');

console.log(`\n${passes} 件 PASS・${failures} 件 FAIL`);
if (failures) process.exit(1);
