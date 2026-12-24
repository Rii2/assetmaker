// Run with: node --experimental-strip-types --no-warnings tests/rig-ui2.test.ts
// ③ 動きと着せ替え・④ 書き出しの純粋な部分（見積もりの文・スキン名・バリエーションの並び・RigExportJob の組み立てなど）。
import { addSkin, setActive, updateSkin } from '../src/rig/character.ts';
import { buildMannequin } from '../src/rig/mannequin.ts';
import { animationsFor } from '../src/rig/presets/index.ts';
import { BUILTIN_TEMPLATES } from '../src/rig/templates.ts';
import { AUTO_DEFAULT, RIG_EXPORT_DEFAULT } from '../src/rig/types.ts';
import type { RigExportMeasure } from '../src/rig/types.ts';
import {
  buildJob, defaultAnimIds, EXPORT_UI_DEFAULT, exportReason, hexToRgb, jobSig, KIND_META, KIND_ROWS, measureChunks, measureText, mimeOf, savedText, syncAnimIds, TOO_BIG_TEXT, isGameUi, usesAnims, usesFps,
} from '../src/rig/ui-export-model.ts';
import type { ExportUi } from '../src/rig/ui-export-model.ts';
import {
  addedLine, addedMotionText, ammotionFileName, autoPercent, canAddMotion, canAddSkin, canDuplicatePreset, checkMotionName, checkNewMotion, isSameLook, motionFileTooBig, duplicateMotionText, motionReadError, motionStatus, MOTION_TOO_BIG_ERROR, poseDiffBones,
  nextSkinName, NEW_MOTION_DEFAULT, NEW_MOTION_DURATIONS, openImageReason, OWN_EMPTY_TEXT, ownCountText, ownListSig, ownMotionSig, ownMotionsFor, psdBaseName, shouldRebuildOwn, skinIsCurrent, stepStatus, studioStatus, switchOn,
  totalVariants, variantRows, withAuto,
} from '../src/rig/ui-motion-model.ts';
import { AMMOTION_MAX_BYTES, duplicateMotion, motionFromJson, newMotion, setKeysAt } from '../src/rig/motion-edit.ts';
import { RIG_MAX_MOTIONS, RIG_NAME_MAX, RigError } from '../src/rig/types.ts';

let passes = 0;
let failures = 0;
function check(name: string, ok: boolean, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
  if (ok) passes++; else failures++;
}
const eq = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

const [FS, , SS] = BUILTIN_TEMPLATES;
const doll = buildMannequin(FS);
const ui = (p: Partial<ExportUi> = {}): ExportUi => ({ ...EXPORT_UI_DEFAULT, animIds: [], skinPick: [], ...p });

// ---- スキンの名前 ----
check('スキン名: 空なら「スキン 1」', nextSkinName([]) === 'スキン 1');
check('スキン名: 2 つあれば「スキン 3」', nextSkinName([{ name: '基本' }, { name: '色違い' }]) === 'スキン 3');
check('スキン名: 重なれば番号を進める', nextSkinName([{ name: 'スキン 2' }, { name: 'a' }]) === 'スキン 3' && nextSkinName([{ name: 'スキン 3' }, { name: 'スキン 4' }]) === 'スキン 5');
{
  const c2 = addSkin(doll, nextSkinName(doll.skins));
  check('addSkin に渡すと「スキン 3」で増える', c2.skins.length === 3 && c2.skins[2].name === 'スキン 3');
  check('今の見た目で保存した物は「今の見た目」', skinIsCurrent(c2, c2.skins[2]));
  check('人形の「基本」「色違い」は、今は片方だけが今の見た目', skinIsCurrent(doll, doll.skins[0]) !== skinIsCurrent(doll, doll.skins[1]));
  check('canAddSkin: 絵があれば足せる・32 個で足せない', canAddSkin(doll) && !canAddSkin({ ...doll, skins: Array.from({ length: 32 }, (_, i) => ({ id: `s${i}`, name: `n${i}`, pick: {} })) }));
}

// ---- 「今の見た目で上書き」の選べる・選べない ----
{
  const c0 = doll;
  check('上書き: 人形の「基本」は pick が一部だけ → 選べる', !isSameLook(c0, c0.skins[0]));
  const c1 = updateSkin(c0, c0.skins[0].id);
  check('上書きした直後は今の見た目と同じ → 選べない', isSameLook(c1, c1.skins[0]));
  const c2 = setActive(c1, 'eyeL', 1);
  check('見た目を変えると選べる', !isSameLook(c2, c2.skins[0]));
  check('上書きは名前・id・並びを変えない', eq(c1.skins.map((s) => [s.id, s.name]), c0.skins.map((s) => [s.id, s.name])));
}

// ---- 開いている画像を足す ----
check('openImageReason: 画像を開いていなければ理由・開いていれば null', openImageReason(false) === '画像を開くと使えます' && openImageReason(true) === null);

// ---- バリエーションの並び ----
{
  const rows = variantRows(doll, FS);
  const counts = rows.map((r) => r.count);
  check('バリエーションの行は絵のあるスロットだけ', rows.length === Object.values(doll.slots).filter((s) => s.variants.length > 0).length && rows.length > 10, `${rows.length} 行`);
  check('多い順に並ぶ', counts.every((n, i) => i === 0 || counts[i - 1] >= n), counts.join(','));
  check('先頭は 2 つ以上ある物', rows[0].count >= 2);
  const same = rows.filter((r) => r.count === 1).map((r) => r.slotId);
  check('同じ数の中は手前の絵が先（前髪は後ろ髪より前）', same.indexOf('hairFront') < 0 || same.indexOf('hairBack') < 0 || same.indexOf('hairFront') < same.indexOf('hairBack'));
  check('今の名前を出す', rows.every((r) => r.activeName.length > 0));
  const off = { ...doll, slots: { ...doll.slots, eyeL: { ...doll.slots.eyeL, active: -1 } } };
  check('出していない行は「なし」', variantRows(off, FS).find((r) => r.slotId === 'eyeL')?.activeName === 'なし');
  const side = buildMannequin(SS);
  check('横向きは呼び名が（奥）（手前）', variantRows(side, SS).some((r) => /（奥）|（手前）/.test(r.label)));
  check('totalVariants', totalVariants(doll) === Object.values(doll.slots).reduce((n, s) => n + s.variants.length, 0));
}

// ---- 状態の文・自動の動き ----
check('状態: 歩き・スキン 2', motionStatus('歩き', 2) === '歩き・スキン 2');
check('状態: スキンなしなら動きだけ・動きなしは基準の姿勢', motionStatus('歩き', 0) === '歩き' && motionStatus(null, 0) === '基準の姿勢' && motionStatus(null, 1) === '基準の姿勢・スキン 1');
check('自動の動き: 0〜2 に収める', withAuto(AUTO_DEFAULT, 'breath', 3).breath === 2 && withAuto(AUTO_DEFAULT, 'blink', -1).blink === 0 && withAuto(AUTO_DEFAULT, 'sway', NaN).sway === 0);
check('自動の動き: 他の項目は変えない', eq(withAuto(AUTO_DEFAULT, 'blink', 0), { breath: 1, blink: 0, sway: 1 }));
check('自動の動き: 入れ直しは前の強さ・無ければ 1', switchOn(0) === 1 && switchOn(1.5) === 1.5);
check('強さの表示', autoPercent(1) === '100%' && autoPercent(0.5) === '50%' && autoPercent(2) === '200%');
check('PSD の名前から拡張子を外す', psdBaseName('髪型A.psd') === '髪型A' && psdBaseName('a.b.PSD') === 'a.b' && psdBaseName('noext') === 'noext');
check('足した行: notes を「・」でつなぐ・無ければ枚数', addedLine(['12 枚を足しました', '2 枚は合わず'], 12) === '12 枚を足しました・2 枚は合わず' && addedLine([], 5) === '5 枚を足しました' && addedLine([], 0) === '足せる絵がありませんでした');

// ---- 見積もりの文 ----
const m1: RigExportMeasure = { frames: 24, cellW: 212, cellH: 340, sheets: [{ name: 'a.png', w: 1272, h: 1360 }], files: 2, tooBig: false };
check('見積もり: 仕様の例の文のとおり', measureText(m1) === '24 コマ・1 コマ 212 × 340 px・シート 1,272 × 1,360 px・2 ファイル', measureText(m1));
check('見積もり: シートが無い種類は省く', measureText({ ...m1, sheets: [], files: 1 }) === '24 コマ・1 コマ 212 × 340 px・1 ファイル');
check('見積もり: シートが複数なら枚数と最大', measureText({ ...m1, sheets: [{ name: 'a', w: 100, h: 200 }, { name: 'b', w: 300, h: 150 }], files: 4 }).includes('シート 2 枚（最大 300 × 200 px）'));
check('見積もり: 切れ目ごとに分かれる', measureChunks(m1).length === 4 && measureChunks(m1).every((s) => !s.includes('・')));
check('見積もり: 桁区切り', measureText({ ...m1, frames: 12000 }).startsWith('12,000 コマ'));

// ---- RigExportJob の組み立て ----
const front = animationsFor('front');
const side = animationsFor('side');
check('向きの数: 正面 14 以上・横向き 8 以上・顔だけの動きのほかは重ならない', front.length >= 14 && side.length >= 8 && !front.some((a) => a.group !== 'face' && side.includes(a)));
const skinIds = ['skin1', 'skin2'];
{
  const j = buildJob(ui({ animIds: ['walk'] }), skinIds, AUTO_DEFAULT, front);
  check('既定: シート・12 コマ・100%・余白 2・透明', j.kind === 'sheet' && j.fps === 12 && j.scale === 1 && j.padding === 2 && j.background === null && j.maxSheet === RIG_EXPORT_DEFAULT.maxSheet);
  check('既定: スキンは今の見た目 = skinIds 空', j.skinIds.length === 0 && eq(j.animIds, ['walk']));
  check('既定: 自動の動きは ③ のまま', eq(j.auto, AUTO_DEFAULT));
  const j2 = buildJob(ui({ animIds: ['walk', 'run'], skinMode: 'all' }), skinIds, AUTO_DEFAULT, front);
  check('スキン全部 = 全 id', eq(j2.skinIds, skinIds));
  const j3 = buildJob(ui({ animIds: ['walk'], skinMode: 'pick', skinPick: ['skin2', 'gone'] }), skinIds, AUTO_DEFAULT, front);
  check('スキンを選ぶ = 選んだ物（無い id は落とす）', eq(j3.skinIds, ['skin2']));
  const j4 = buildJob(ui({ animIds: ['walk'], autoOn: false }), skinIds, { breath: 1.5, blink: 1, sway: 2 }, front);
  check('自動の動きを切る = 全部 0', eq(j4.auto, { breath: 0, blink: 0, sway: 0 }));
  const j5 = buildJob(ui({ animIds: ['walk'] }), skinIds, { breath: 1.5, blink: 0, sway: 2 }, front);
  check('自動の動きは ③ の強さをそのまま写す', eq(j5.auto, { breath: 1.5, blink: 0, sway: 2 }));
  const j6 = buildJob(ui({ animIds: ['walk', 'side-walk'] }), skinIds, AUTO_DEFAULT, front);
  check('向きにない id は落とす', eq(j6.animIds, ['walk']));
  const j7 = buildJob(ui({ kind: 'package', animIds: ['walk'], skinMode: 'all' }), skinIds, AUTO_DEFAULT, front);
  check('キャラクター・PSD は animIds・skinIds を空にする', j7.animIds.length === 0 && j7.skinIds.length === 0);
  const j8 = buildJob(ui({ animIds: ['walk'], bgMode: 'color', bgColor: '#336699', flipX: true, scale: 2, fps: 30, sheetLayout: 'all-in-one', padding: 8 }), [], AUTO_DEFAULT, front);
  check('背景色・反転・大きさ・コマ数・並べ方・余白', eq(j8.background, [0x33, 0x66, 0x99]) && j8.flipX && j8.scale === 2 && j8.fps === 30 && j8.sheetLayout === 'all-in-one' && j8.padding === 8);
  check('jobSig は設定が同じなら同じ・違えば違う', jobSig(j) === jobSig(buildJob(ui({ animIds: ['walk'] }), skinIds, AUTO_DEFAULT, front)) && jobSig(j) !== jobSig(j8));
}
check('色の読み取り', eq(hexToRgb('#ff0080'), [255, 0, 128]) && eq(hexToRgb('zzz'), [255, 255, 255]));

// ---- 既定のアニメーション・書き出せない理由 ----
check('既定のアニメ: 再生中の物・なしなら先頭（待機）', eq(defaultAnimIds('walk', front), ['walk']) && eq(defaultAnimIds(null, front), [front[0].id]) && front[0].id === 'idle' && eq(defaultAnimIds('side-walk', front), ['idle']) && eq(defaultAnimIds(null, []), []));
check('syncAnimIds: 一覧の順・無い物は落とす', eq(syncAnimIds(['run', 'walk', 'x'], front), front.filter((a) => a.id === 'walk' || a.id === 'run').map((a) => a.id)));
{
  const job0 = buildJob(ui(), skinIds, AUTO_DEFAULT, front);
  check('理由: アニメーション 0 個', exportReason(ui(), job0, 2, null) === 'アニメーションを 1 つ選びます');
  const u = ui({ animIds: ['walk'], skinMode: 'pick' });
  check('理由: スキンを選ぶで 0 個', exportReason(u, buildJob(u, skinIds, AUTO_DEFAULT, front), 2, null) === 'スキンを 1 つ選びます');
  const u2 = ui({ animIds: ['walk'] });
  const j2 = buildJob(u2, skinIds, AUTO_DEFAULT, front);
  check('理由: 大きすぎる', exportReason(u2, j2, 2, { ...m1, tooBig: true }) === TOO_BIG_TEXT && TOO_BIG_TEXT === '大きすぎます。大きさかコマ数を下げてください');
  check('理由: 通れば null', exportReason(u2, j2, 2, m1) === null && exportReason(u2, j2, 2, null) === null);
  check('理由: キャラクター・PSD はアニメーションが 0 でも書き出せる', exportReason(ui({ kind: 'package' }), job0, 0, null) === null && exportReason(ui({ kind: 'psd' }), job0, 0, null) === null);
}

// ---- Godot ----
{
  const u = ui({ kind: 'godot', animIds: ['idle', 'walk'], fps: 24, scale: 2, padding: 4, flipX: true, bgMode: 'color', bgColor: '#102030', skinMode: 'all' });
  const j = buildJob(u, skinIds, AUTO_DEFAULT, front);
  check('Godot: 動き・スキンを選べる（シートと同じ job）', j.kind === 'godot' && eq(j.animIds, ['idle', 'walk']) && eq(j.skinIds, skinIds));
  check('Godot: fps・大きさ・余白・背景・反転・シートの上限が job に載る', j.fps === 24 && j.scale === 2 && j.padding === 4 && j.flipX && eq(j.background, [16, 32, 48]) && j.maxSheet === RIG_EXPORT_DEFAULT.maxSheet);
  check('Godot: 動き 0 個は書き出せない・大きすぎも止める', exportReason(ui({ kind: 'godot' }), buildJob(ui({ kind: 'godot' }), skinIds, AUTO_DEFAULT, front), 2, null) === 'アニメーションを 1 つ選びます' && exportReason(u, j, 2, { ...m1, tooBig: true }) === TOO_BIG_TEXT);
  const mg: RigExportMeasure = { frames: 24, cellW: 212, cellH: 340, sheets: [{ name: 'a.png', w: 1272, h: 1360 }], files: 3, tooBig: false };
  check('Godot: 見積もりは他の種類と同じ形（シート 1 枚・3 ファイル）', measureText(mg) === '24 コマ・1 コマ 212 × 340 px・シート 1,272 × 1,360 px・3 ファイル');
  check('Godot: 複数枚なら「シート N 枚」', measureText({ ...mg, sheets: [{ name: 'a', w: 4096, h: 4096 }, { name: 'b', w: 2048, h: 4096 }], files: 4 }).includes('シート 2 枚（最大 4,096 × 4,096 px）'));
}

// ---- 自分の動き（スタジオ）----
{
  const front = newMotion('front', { name: '手を振る', duration: 1.5, loop: true });
  const front2 = newMotion('front', { name: 'うなずく', duration: 1, loop: false });
  const side = newMotion('side', { name: '横の動き', duration: 1, loop: true });
  const both = { ...newMotion('front', { name: '両方', duration: 1, loop: true }), views: ['front', 'side'] as ('front' | 'side')[] };
  const preset = animationsFor('front')[0];
  const all = [front, side, front2, both, preset];
  check('向きで選ぶ: 正面は 3 つ（並びは store のまま・プリセットは入らない）', eq(ownMotionsFor(all, 'front').map((m) => m.name), ['手を振る', 'うなずく', '両方']));
  check('向きで選ぶ: 横向きは 2 つ', eq(ownMotionsFor(all, 'side').map((m) => m.name), ['横の動き', '両方']));
  check('向きで選ぶ: 0 個なら空', ownMotionsFor([], 'front').length === 0 && ownMotionsFor([preset], 'front').length === 0);
  check('数の文', ownCountText(0) === '0' && ownCountText(7) === '7' && ownCountText(-1) === '0');
  check('空の説明は仕様のとおり', OWN_EMPTY_TEXT === 'まだありません。新しく作るか、プリセットを複製して直せます');
  check('上限: 199 個なら足せる・200 個で足せない', canAddMotion(RIG_MAX_MOTIONS - 1) && !canAddMotion(RIG_MAX_MOTIONS));
  check('足した知らせ', addedMotionText('手を振る') === '「手を振る」を足しました');
  check('書き出す名前（記号は _ に・空は motion）', ammotionFileName('手を振る') === '手を振る.ammotion' && ammotionFileName('a/b:c') === 'a_b_c.ammotion' && ammotionFileName('///') === '_.ammotion' && ammotionFileName('  ') === 'motion.ammotion');
  // 複製のボタン
  check('複製のボタン: プリセットを選んでいる時だけ', canDuplicatePreset(preset) && !canDuplicatePreset(front) && !canDuplicatePreset(null) && !canDuplicatePreset(undefined));
  const dup = duplicateMotion(preset);
  check('プリセットの複製 → 自分の動き（builtin でない・名前は（コピー））', !dup.builtin && dup.name === `${preset.name}（コピー）` && dup.baseId === preset.id && dup.id !== preset.id);
  check('複製した物は、その向きの自分の動きに出る', ownMotionsFor([dup], 'front').length === 1);
}
// ---- 新しい動きの入力 ----
{
  check('既定: 「新しい動き」・1 秒・繰り返し 入', NEW_MOTION_DEFAULT.name === '新しい動き' && NEW_MOTION_DEFAULT.duration === 1 && NEW_MOTION_DEFAULT.loop === true);
  check('長さの選択肢は 0.5・1・1.5・2・3 秒', eq([...NEW_MOTION_DURATIONS], [0.5, 1, 1.5, 2, 3]) && NEW_MOTION_DURATIONS.includes(NEW_MOTION_DEFAULT.duration));
  const ok = checkNewMotion({ name: '  手を振る  ', duration: 1.5, loop: false });
  check('入力が正しければ ok・名前は前後の空白を落とす', ok.ok && ok.name === '手を振る' && ok.duration === 1.5 && ok.loop === false);
  check('名前が空・空白だけは不可', !checkNewMotion({ name: '', duration: 1, loop: true }).ok && !checkNewMotion({ name: '   　 ', duration: 1, loop: true }).ok);
  check('長さは選択肢の外は不可（0・2.5・NaN）', ![0, 2.5, NaN, 99].some((d) => checkNewMotion({ name: 'a', duration: d, loop: true }).ok));
  const long = checkNewMotion({ name: 'あ'.repeat(RIG_NAME_MAX + 10), duration: 1, loop: true });
  check('名前は RIG_NAME_MAX までで切る', long.ok && long.name.length === RIG_NAME_MAX);
  check('作った動きは newMotion に渡せる（長さ・繰り返し・向き）', (() => {
    if (!ok.ok) return false;
    const m = newMotion('side', { name: ok.name, duration: ok.duration, loop: ok.loop });
    return m.name === '手を振る' && m.duration === 1.5 && !m.loop && eq([...m.views], ['side']) && !m.builtin && m.id.startsWith('user-');
  })());
  check('名前を変える: 空は不可・前後の空白は落とす', checkMotionName('  ') === null && checkMotionName('') === null && checkMotionName(' 新 ') === '新' && checkMotionName('あ'.repeat(99))?.length === RIG_NAME_MAX);
}
// ---- スタジオの状態の文 ----
check('スタジオの文は「スタジオ・<名前>」', studioStatus('手を振る') === 'スタジオ・手を振る');
check('状態の文: スタジオ中は名前つき・外は今までどおり', stepStatus(true, '手を振る', 2) === 'スタジオ・手を振る' && stepStatus(false, '歩き', 2) === '歩き・スキン 2' && stepStatus(false, null, 0) === '基準の姿勢');
check('状態の文: スタジオでも名前が無ければ基準の姿勢', stepStatus(true, null, 0) === '基準の姿勢');

// ---- 種類の段 ----
check('種類の段は 3・3・2・2・2・合計が種類の数', eq(KIND_ROWS, [3, 3, 2, 2, 2]) && KIND_ROWS.reduce((a, b) => a + b, 0) === KIND_META.length);
{
  const rows: string[][] = [];
  let at = 0;
  for (const n of KIND_ROWS) { rows.push(KIND_META.slice(at, at + n).map((k) => k.kind)); at += n; }
  check('1 段目 = ゲーム用（シート・Godot・連番）', eq(rows[0], ['sheet', 'godot', 'frames']));
  check('2 段目 = ゲーム用（Web ゲーム・DragonBones・パーツ別シート）', eq(rows[1], ['web', 'dragonbones', 'parts']));
  check('3 段目 = 共有用（GIF・APNG）', eq(rows[2], ['gif', 'apng']));
  check('4 段目 = 動画（MP4・WebM）', eq(rows[3], ['mp4', 'webm']));
  check('5 段目 = 保存用（キャラクター・PSD）', eq(rows[4], ['package', 'psd']));
}

// ---- 種類・ファイル ----
check('種類は 12（Godot はシートの次）・説明は仕様のとおり', KIND_META.length === 12 && KIND_META[1].kind === 'godot' && KIND_META[1].name === 'Godot' && KIND_META[0].desc === 'PNG とコマの位置の JSON。ゲーム用' && KIND_META[6].desc === '256 色・確認や SNS 用' && KIND_META[11].desc === '素体の名前のレイヤーで書き出す');
check('Godot: 説明は 1 行・状態の行は「Godot」', KIND_META[1].desc.length <= 40 && KIND_META[1].status === 'Godot');
check('アニメーションを使う種類', usesAnims('sheet') && usesAnims('godot') && usesAnims('frames') && usesAnims('gif') && usesAnims('apng') && usesAnims('mp4') && usesAnims('webm') && !usesAnims('package') && !usesAnims('psd'));
check('ゲーム向けの 3 種もアニメーションを使う・コマ数を使うのはパーツ別シートだけ', (['web', 'dragonbones', 'parts'] as const).every((k) => usesAnims(k) && isGameUi(k)) && usesFps('parts') && usesFps('sheet') && !usesFps('web') && !usesFps('dragonbones') && !usesFps('psd'));
{
  const anims = [{ id: 'idle' }, { id: 'walk' }];
  const ui: ExportUi = { ...EXPORT_UI_DEFAULT, kind: 'web', animIds: ['walk'], skinMode: 'pick', skinPick: ['s2'], bgMode: 'color', flipX: true };
  const all = buildJob(ui, ['s1', 's2'], { breath: 1, blink: 1, sway: 1 }, anims);
  check('ゲーム向け: 全部入れるときはスキンを選ばない・背景と反転は使わない', all.allVariants === true && all.skinIds.length === 0 && all.background === null && all.flipX === false && exportReason(ui, all, 2, null) === null);
  const one = buildJob({ ...ui, allVariants: false }, ['s1', 's2'], { breath: 1, blink: 1, sway: 1 }, anims);
  check('ゲーム向け: 全部入れないときは選んだスキンだけ', one.allVariants === false && eq(one.skinIds, ['s2']));
  check('ほかの種類の依頼は今までどおり（allVariants を持たない）', !('allVariants' in buildJob({ ...ui, kind: 'sheet' }, ['s1', 's2'], { breath: 1, blink: 1, sway: 1 }, anims)));
  check('見積もり: 骨のまま渡す種類はコマの大きさを出さない', eq(measureChunks({ frames: 0, cellW: 0, cellH: 0, sheets: [{ name: 'a.png', w: 512, h: 400 }], files: 6, tooBig: false }), ['シート 512 × 400 px', '6 ファイル']));
}
check('MIME', mimeOf('a.png') === 'image/png' && mimeOf('a.GIF') === 'image/gif' && mimeOf('a.json') === 'application/json' && mimeOf('a.zip') === 'application/zip' && mimeOf('a.amchar') === 'application/octet-stream' && mimeOf('a.psd') === 'image/vnd.adobe.photoshop' && mimeOf('a.mp4') === 'video/mp4' && mimeOf('a.webm') === 'video/webm');
check('保存の知らせ', savedText('人形.zip') === '人形.zip を保存しました');

// ---- ③ 自分の動きの一覧を作り直す判断（引いている間は作り直さない）----
{
  const a = newMotion('front', { name: '動き A', duration: 1, loop: true, id: 'user-0000000a' });
  const b = newMotion('front', { name: '動き B', duration: 1, loop: true, id: 'user-0000000b' });
  const s0 = ownListSig([a, b], 'front');
  check('作り直し: 初回は作る', shouldRebuildOwn(null, s0));
  const keyed = { ...a, tracks: [{ bone: 'hip', prop: 'rot' as const, keys: [{ t: 0, v: 1 }, { t: 1, v: 1 }] }] };
  check('作り直し: 中のキーだけ変わったら作り直さない', !shouldRebuildOwn(s0, ownListSig([keyed, b], 'front')));
  check('作り直し: 長さ・繰り返しだけ変わっても作り直さない', !shouldRebuildOwn(s0, ownListSig([{ ...a, duration: 2, loop: false }, b], 'front')));
  check('作り直し: 名前が変われば作り直す', shouldRebuildOwn(s0, ownListSig([{ ...a, name: '動き C' }, b], 'front')));
  check('作り直し: 数が変われば作り直す（足す・消す）', shouldRebuildOwn(s0, ownListSig([a], 'front')) && shouldRebuildOwn(s0, ownListSig([a, b, { ...b, id: 'user-0000000c' }], 'front')));
  check('作り直し: 並びが変われば作り直す', shouldRebuildOwn(s0, ownListSig([b, a], 'front')));
  check('作り直し: 向きが変われば作り直す', shouldRebuildOwn(s0, ownListSig([a, b], 'side')) || ownListSig([a, b], 'front') !== ownListSig([a, b], 'side'));
  check('作り直し: その向きで使えない動きが変わっても作り直さない', (() => { const side = { ...b, views: ['side'] as const }; return !shouldRebuildOwn(ownListSig([a, side], 'front'), ownListSig([a, { ...side, name: 'x' }], 'front')); })());
  check('作り直し: プリセット（builtin）が増えても一覧は変わらない', !shouldRebuildOwn(s0, ownListSig([a, b, { ...a, id: 'walk', builtin: true }], 'front')));
}

// ---- ④ の見積もりの目印（自分の動きの長さ・中身）----
{
  const a = newMotion('front', { name: '動き A', duration: 1, loop: true, id: 'user-0000000a' });
  const sig1 = ownMotionSig([a]);
  check('見積もりの目印: 長さが変わると変わる', sig1 !== ownMotionSig([{ ...a, duration: 2 }]));
  check('見積もりの目印: loop が変わると変わる', sig1 !== ownMotionSig([{ ...a, loop: false }]));
  const keyed = { ...a, tracks: [{ bone: 'hip', prop: 'tx' as const, keys: [{ t: 0, v: 0 }, { t: 1, v: 0 }] }] };
  const moved = { ...a, tracks: [{ bone: 'hip', prop: 'tx' as const, keys: [{ t: 0, v: 0 }, { t: 1, v: 0.5 }] }] };
  check('見積もりの目印: トラック・キーの値が変わると変わる', sig1 !== ownMotionSig([keyed]) && ownMotionSig([keyed]) !== ownMotionSig([moved]));
  const eased = { ...keyed, tracks: [{ ...keyed.tracks[0], keys: [{ t: 0, v: 0, ease: 'linear' as const }, { t: 1, v: 0 }] }] };
  check('見積もりの目印: 補間（ease）だけが変わると変わる', ownMotionSig([keyed]) !== ownMotionSig([eased]));
  check('見積もりの目印: 接地（ground）だけが変わると変わる', sig1 !== ownMotionSig([{ ...a, ground: 'lock' as const }]));
  const sl = (alpha: number, z: number) => ({ ...a, slotTracks: [{ slot: 'head', alpha: [{ t: 0, v: alpha }], z: [{ t: 0, z }] }] });
  check('見積もりの目印: スロットのキーの値（alpha・z）だけが変わると変わる', ownMotionSig([sl(1, 0)]) !== ownMotionSig([sl(0.5, 0)]) && ownMotionSig([sl(1, 0)]) !== ownMotionSig([sl(1, 2)]));
  check('見積もりの目印: スロットのバリエーションの印だけが変わると変わる', ownMotionSig([{ ...a, slotTracks: [{ slot: 'head', tags: [{ t: 0, tag: null }] }] }]) !== ownMotionSig([{ ...a, slotTracks: [{ slot: 'head', tags: [{ t: 0, tag: 'a' as never }] }] }]));
  check('見積もりの目印: 同じ中身なら同じ（参照が違っても）', ownMotionSig([keyed]) === ownMotionSig([{ ...keyed }]));
  check('見積もりの目印: プリセットだけなら空（今までの動きを変えない）', ownMotionSig([{ ...a, builtin: true }]) === '');
}

check('重複の toast は名前つき', duplicateMotionText('歩き') === '同じ動きがもうあります（「歩き」）');
{
  const R = { rot: 0, tx: 0, ty: 0, sx: 1, sy: 1 };
  const L = { bones: { handL: R, handR: { ...R, sy: 1.2 } }, slots: {} };
  const Z = { bones: { handL: R, handR: R }, slots: {} };
  check('左右の写し・貼り付け: sy だけ違う骨も選ぶ', eq(poseDiffBones(L, Z), ['handR']) && poseDiffBones(Z, Z).length === 0);
  const m = setKeysAt(newMotion('front', { name: 'x', duration: 1, loop: false }), 0.5, L, poseDiffBones(Z, L), { props: ['rot', 'tx', 'ty', 'sx', 'sy'] as const });
  check('sy だけ違う姿勢を写すと、その骨の sy のキーが打たれる', m.tracks.some((tr) => tr.bone === 'handR' && tr.prop === 'sy'));
  check('大きすぎる知らせは読めない知らせと別の文', MOTION_TOO_BIG_ERROR.includes('大きすぎ') && MOTION_TOO_BIG_ERROR.includes('1MB') && motionReadError('x.ammotion', new RigError('bad_file', 'x')) !== (MOTION_TOO_BIG_ERROR as string) && !motionReadError('x.ammotion', new RigError('bad_file', 'x')).includes('大きすぎ'));
}
console.log('--- .ammotion の大きさの上限（1MB） ---');
{
  check('1MB ちょうどは読む・1 バイト超えは読まずに断る', !motionFileTooBig(AMMOTION_MAX_BYTES) && motionFileTooBig(AMMOTION_MAX_BYTES + 1) && AMMOTION_MAX_BYTES === 1024 * 1024);
  let code = '';
  try { motionFromJson('{}', AMMOTION_MAX_BYTES + 1); } catch (e) { code = (e as { code?: string }).code ?? 'other'; }
  check('motionFromJson は size が上限超えなら bad_file', code === 'bad_file', code);
}

console.log(`\n${failures ? 'FAIL' : 'ALL PASS'}  ${passes} 件 PASS・${failures} 件 FAIL`);
process.exit(failures ? 1 : 0);
