// 名前付きプリセット（入れ物・各場所の丸め・要約）の試験。node --experimental-strip-types --no-warnings tests/presets.test.ts
import { PRESET_LIMIT, PRESET_NAME_MAX, cleanPresetName, createSettingsLibrary } from '../src/presets/library.ts';
import {
  PRESET_KEYS, cutoutPresetOf, sanitizeCutoutPreset, sanitizeRestorePreset, sanitizeVectorPreset,
  summarizeCutout, summarizeRestore, summarizeVector, type RestorePresetValue,
} from '../src/presets/places.ts';
import { DEFAULT_SETTINGS } from '../src/cutout/state.ts';

let failures = 0;
function check(name: string, ok: boolean, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
  if (!ok) failures++;
}
const eq = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const mem = (init: Record<string, string> = {}) => {
  const m = new Map(Object.entries(init));
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), raw: m };
};
const RS: RestorePresetValue = { params: { mode: 'illustration', scale: 2, denoise: 'conservative', device: 'auto', model: null }, finish: { strength: 0.7, colorLock: true, sharpen: 0 } };
const mkLib = (storage = mem(), key = PRESET_KEYS.restore) => createSettingsLibrary<RestorePresetValue>({ key, sanitize: sanitizeRestorePreset, storage });
const withMode = (mode: string, scale = 2): RestorePresetValue => ({ ...RS, params: { ...RS.params, mode, scale } as unknown as RestorePresetValue['params'] });

// ---- 名前 ------------------------------------------------------------------------------------
check('cleanPresetName: 前後の空白を除く・16 字まで・空は ""', cleanPresetName('  あ い  ') === 'あ い' && cleanPresetName('あ'.repeat(20)) === 'あ'.repeat(16) && cleanPresetName('   ') === '' && cleanPresetName(5) === '' && cleanPresetName(null) === '' && PRESET_NAME_MAX === 16);
check('cleanPresetName: 絵文字（サロゲートペア）を 1 字として数える', [...cleanPresetName('😀'.repeat(20))].length === 16);

// ---- 保存・上書き・並び -----------------------------------------------------------------------
{
  const lib = mkLib();
  check('はじめは空', lib.list().length === 0);
  const a = lib.save('イラスト用', withMode('illustration', 4));
  const b = lib.save('ドット', withMode('pixel', 4));
  check('save: 新しい順（後に保存した物が先頭）・replaced=false', eq(lib.list().map((x) => x.name), ['ドット', 'イラスト用']) && !a.replaced && !b.replaced);
  const c = lib.save(' イラスト用 ', withMode('anime', 3));
  const l = lib.list();
  check('save: 同じ名前（前後の空白は無視）は上書き・id はそのまま・先頭へ・replaced=true', c.replaced && c.entry.id === a.entry.id && l.length === 2 && l[0].name === 'イラスト用' && l[0].value.params.mode === 'anime');
  let err = '';
  try { lib.save('   ', RS); } catch (e) { err = (e as Error).message; }
  check('save: 空の名前は Error', err !== '' && lib.list().length === 2);
  let err2 = '';
  try { lib.save('x', { params: { mode: 'bogus' } } as unknown as RestorePresetValue); } catch (e) { err2 = (e as Error).message; }
  check('save: 読めない値は Error（保存しない）', err2 !== '' && lib.list().length === 2);
  check('save: 17 字以上の名前は 16 字に切る', lib.save('あ'.repeat(30), RS).entry.name.length === 16);
}

// ---- 上限 ------------------------------------------------------------------------------------
{
  const lib = mkLib();
  for (let i = 0; i < PRESET_LIMIT; i++) lib.save(`p${i}`, RS);
  check(`上限 ${PRESET_LIMIT} 件まで入る`, lib.list().length === PRESET_LIMIT);
  let err = '';
  try { lib.save('あふれる', RS); } catch (e) { err = (e as Error).message; }
  check('上限を超える新しい名前は Error（古い物を黙って消さない）', err.includes(String(PRESET_LIMIT)) && lib.list().length === PRESET_LIMIT && !lib.list().some((x) => x.name === 'あふれる'));
  check('上限でも同じ名前の上書きはできる', lib.save('p3', withMode('anime')).replaced && lib.list().length === PRESET_LIMIT);
}

// ---- 消して戻す ------------------------------------------------------------------------------
{
  const lib = mkLib();
  const ids = ['a', 'b', 'c', 'd'].map((n) => lib.save(n, RS).entry.id); // 並びは d c b a
  const gone = lib.remove(ids[1]); // b（index 2）
  check('remove: 消した物（位置つき）を返す', !!gone && gone.name === 'b' && gone.index === 2 && eq(lib.list().map((x) => x.name), ['d', 'c', 'a']));
  check('remove: 無い id は null', lib.remove('nope') === null);
  check('restore: 元の位置へ戻る', lib.restore(gone!) && eq(lib.list().map((x) => x.name), ['d', 'c', 'b', 'a']));
  check('restore: 同じ物をもう一度は false（重ならない）', !lib.restore(gone!) && lib.list().length === 4);
  const g2 = lib.remove(ids[3])!; // 先頭 d
  lib.save('new', RS);
  check('restore: 位置が範囲を超えても末尾までに収める', lib.restore({ ...g2, index: 99 }) && lib.list()[lib.list().length - 1].name === 'd');
  const g3 = lib.remove(ids[0])!;
  lib.save('a', RS); // 同じ名前を作ってしまった
  check('restore: 同じ名前が今在れば false', !lib.restore(g3));
}

// ---- 保存値が壊れている ----------------------------------------------------------------------
{
  const bad: Record<string, string> = {
    'null': 'null', '数': '5', '配列': '[1,2]', '文字列': '"x"', '壊れた JSON': '{{{', '版違い': JSON.stringify({ v: 2, items: [{ id: 'a', name: 'n', value: RS, savedAt: 1 }] }),
    'items が配列でない': JSON.stringify({ v: 1, items: 'x' }), '空文字': '',
  };
  let ok = true;
  const detail: string[] = [];
  for (const [k, raw] of Object.entries(bad)) {
    const lib = mkLib(mem({ [PRESET_KEYS.restore]: raw }));
    try { if (lib.list().length !== 0) { ok = false; detail.push(k); } lib.save('復旧', RS); if (lib.list().length !== 1) { ok = false; detail.push(`${k}(保存)`); } } catch { ok = false; detail.push(`${k}(throw)`); }
  }
  check('壊れた保存値（null・数・配列・文字列・壊れた JSON・版違い）は空として読み、止まらず、保存し直せる', ok, detail.join());
  const mixed = mkLib(mem({ [PRESET_KEYS.restore]: JSON.stringify({ v: 1, items: [
    null, 5, { id: 'a', name: '良', value: RS, savedAt: 1 }, { id: 'a', name: '同じid', value: RS, savedAt: 2 }, { id: 'b', name: '', value: RS }, { id: 'c', name: '悪', value: { params: { mode: 'x' } } },
    { id: 'd', name: '良', value: RS }, { name: 'idなし', value: RS }, { id: 'e', name: '丸め', value: { params: { mode: 'general', scale: 99 }, finish: { strength: 5 } }, savedAt: 'x' },
  ] }) }));
  const l = mixed.list();
  check('壊れた項目だけ捨てる（空の名前・値が読めない・同じ id・同じ名前・id なし）。範囲外は丸めて残す', eq(l.map((x) => x.id), ['a', 'e']) && l[1].value.params.scale === 4 && l[1].value.finish.strength === 1 && l[1].savedAt === 0);
  const noStorage = createSettingsLibrary<RestorePresetValue>({ key: 'k', sanitize: sanitizeRestorePreset, storage: null });
  let threw = false;
  try { noStorage.save('x', RS); } catch { threw = true; }
  check('保存先が無いとき: list は空・save は Error（アプリは止まらない）', noStorage.list().length === 0 && threw);
  const throwing = createSettingsLibrary<RestorePresetValue>({ key: 'k', sanitize: sanitizeRestorePreset, storage: { getItem: () => { throw new Error('denied'); }, setItem: () => { throw new Error('quota'); } } });
  let t2 = '';
  try { throwing.save('x', RS); } catch (e) { t2 = (e as Error).message; }
  check('getItem・setItem が例外でも list は空・save は日本語の Error', throwing.list().length === 0 && t2.includes('保存できません'));
}

// ---- 書き出し・読み込み ----------------------------------------------------------------------
{
  const a = mkLib();
  a.save('一', withMode('illustration', 4));
  a.save('二', withMode('pixel', 6));
  const json = a.exportJson();
  const parsed = JSON.parse(json);
  check('exportJson: v・place・items を持つ JSON', parsed.v === 1 && parsed.place === PRESET_KEYS.restore && parsed.items.length === 2);
  const b = mkLib();
  const r = b.importJson(json);
  check('importJson: 書き出した物を読める（件数・順・中身）', r.added === 2 && r.skipped === 0 && r.error === null && eq(b.list().map((x) => x.name), ['二', '一']) && b.list()[1].value.params.scale === 4);
  const r2 = b.importJson(json);
  check('importJson: 同じ名前は読まずに数える', r2.added === 0 && r2.skipped === 2 && r2.error === null && b.list().length === 2);
  const withBad = JSON.stringify({ v: 1, place: PRESET_KEYS.restore, items: [{ id: 'x', name: '良い', value: RS }, { id: 'y', name: '悪い', value: 5 }, 7, { name: '', value: RS }] });
  const c = mkLib();
  const r3 = c.importJson(withBad);
  check('importJson: 壊れた項目は読まずに数える', r3.added === 1 && r3.skipped === 3 && c.list().length === 1);
  check('importJson: JSON でない・オブジェクトでない・items が無い → error=invalid', ['{{{', '5', 'null', '[]', '{"v":1}', ''].every((t) => { const x = mkLib().importJson(t); return x.error === 'invalid' && x.added === 0; }));
  const rv = mkLib().importJson(JSON.stringify({ v: 2, place: PRESET_KEYS.restore, items: [{ id: 'x', name: 'n', value: RS }] }));
  check('importJson: 知らない版は読まず（error=version・items は skipped に数える）', rv.error === 'version' && rv.added === 0 && rv.skipped === 1);
  const cut = createSettingsLibrary({ key: PRESET_KEYS.cutout, sanitize: sanitizeCutoutPreset, storage: mem() });
  const rp = cut.importJson(json);
  check('importJson: 別の場所の物（復元の物を切り抜きで）は読まない（error=place）', rp.error === 'place' && rp.added === 0 && cut.list().length === 0);
  const full = mkLib();
  for (let i = 0; i < PRESET_LIMIT - 1; i++) full.save(`q${i}`, RS);
  const rf = full.importJson(json);
  check('importJson: 上限までで止め、残りは skipped', rf.added === 1 && rf.skipped === 1 && full.list().length === PRESET_LIMIT);
  const guard = mkLib();
  const rg = guard.importJson(JSON.stringify({ v: 1, place: PRESET_KEYS.restore, items: [{ id: '__proto__', name: '__proto__', value: RS }, { id: 'constructor', name: 'constructor', value: { ...RS, __proto__: { x: 1 } } }] }));
  check('importJson: __proto__ などの名前でも壊れない', rg.error === null && guard.list().length === 2 && ({} as Record<string, unknown>).x === undefined);
}

// ---- 02 復元 sanitize ------------------------------------------------------------------------
{
  const s = sanitizeRestorePreset({ params: { mode: 'pixel', scale: 5, denoise: 'bogus', device: 'x', model: 5 }, finish: { strength: 'a', sharpen: -3, colorLock: 'yes' }, extra: 1 });
  check('復元: ドット絵の倍率は選べる値へ（5 は近い 4 か 6）・知らない値は既定', !!s && [4, 6].includes(s.params.scale) && s.params.denoise === 'conservative' && s.params.device === 'auto' && s.params.model === null && s.finish.strength === 0.7 && s.finish.sharpen === 0 && s.finish.colorLock === true);
  check('復元: 知らない鍵は捨てる', !!s && !('extra' in s) && eq(Object.keys(s).sort(), ['finish', 'params']));
  const g = sanitizeRestorePreset({ params: { mode: 'general', scale: 99, model: 'realesrgan-x4' }, finish: { strength: 9, sharpen: 0.456, colorLock: false } });
  check('復元: 倍率は 2..4・強さ 0..1・シャープは 0.01 刻み・モデル名は残す', !!g && g.params.scale === 4 && g.finish.strength === 1 && g.finish.sharpen === 0.46 && g.finish.colorLock === false && g.params.model === 'realesrgan-x4');
  check('復元: 種類が読めない・型違いは null', [null, 5, [], 'x', {}, { params: null }, { params: { mode: 'x' } }, { params: [] }].every((v) => sanitizeRestorePreset(v) === null));
  check('復元: 2 倍より小さい・小数の倍率は 2..4 の整数へ', sanitizeRestorePreset({ params: { mode: 'anime', scale: 0.2 } })!.params.scale === 2 && sanitizeRestorePreset({ params: { mode: 'anime', scale: 2.6 } })!.params.scale === 3);
}

// ---- 03 切り抜き sanitize --------------------------------------------------------------------
{
  const c = sanitizeCutoutPreset({ task: 'line', method: 'pick', border: { tolerance: 500, contiguous: 'x' }, pick: { tolerance: -4 }, refine: { shift: 9, feather: 0.3 }, line: { source: 'both', width: 999, colorMode: 'custom', customColor: '#ABC' }, brush: { size: 5 }, strokes: [1], backdrop: { bg: 'dark' } });
  check('切り抜き: 範囲外は今の正し方で丸める（範囲 100・つながり 既定・ずらし 5・ぼかし 0.5 刻み・線の幅 40・色は #aabbcc）', !!c && c.border.tolerance === 100 && c.border.contiguous === true && c.pick.tolerance === 0 && c.refine.shift === 5 && c.refine.feather === 0.5 && c.line.width === 40 && c.line.customColor === '#aabbcc' && c.task === 'line' && c.method === 'pick' && c.line.source === 'both');
  check('切り抜き: 筆・下地・ブラシ・知らない鍵は入れない', !!c && eq(Object.keys(c).sort(), ['border', 'line', 'method', 'pick', 'refine', 'task']));
  const d = cutoutPresetOf({ ...DEFAULT_SETTINGS, line: { ...DEFAULT_SETTINGS.line, lightExact: 0.123, widthExact: 7.7 } });
  check('切り抜き: 自動を切った直後の「正確な値」は持たない', !('lightExact' in d.line) && !('widthExact' in d.line));
  check('切り抜き: 型違い（null・数・配列）は null、空の {} は既定値の設定', sanitizeCutoutPreset(null) === null && sanitizeCutoutPreset(5) === null && sanitizeCutoutPreset([]) === null && sanitizeCutoutPreset({})?.task === 'bg');
  check('切り抜き: 方法が null（未選択）のまま保存できる・知らない方法は null', sanitizeCutoutPreset({ method: null })!.method === null && sanitizeCutoutPreset({ method: 'x' })!.method === null);
}

// ---- 04 ベクター sanitize --------------------------------------------------------------------
{
  const v = sanitizeVectorPreset({
    opts: { upscale: 3, denoise: 1, colors: 1, speckle: 99.4, smoothness: 0.01, cornerAngle: 133, layering: 'x', removeBackground: true, quantizer: 'wu', protect: { skin: true, nope: true }, fixedPalette: [{ r: 1, g: 2, b: 3 }, { r: 3, g: 2, b: 1 }], paletteEdits: { merges: [] }, lineArt: {} },
    method: 'ai', gapFiller: true, preset: 'photo', palette: '  暖色  ', optimize: { on: true, preset: 'strong', opts: { simplify: 9, cornerAngle: 3 }, open: false }, extra: 1,
  });
  check('ベクター: 範囲外を丸める（拡大 3→自動・色数 1→自動・ノイズ除去 60・なめらかさ 0.2・角 135・重ね方 既定）', !!v && v.opts.upscale === 0 && v.opts.colors === 0 && v.opts.speckle === 60 && v.opts.smoothness === 0.2 && v.opts.cornerAngle === 135 && v.opts.layering === 'stacked' && v.opts.denoise === false && v.opts.removeBackground === true);
  check('ベクター: 固定パレットの色・色の編集・線画の鍵は持たず、パレットは名前だけ', !!v && !('fixedPalette' in v.opts) && !('paletteEdits' in v.opts) && !('lineArt' in v.opts) && v.palette === '暖色');
  check('ベクター: 方式・保護の知っている鍵・組み込みの印・最適化（open・fine は持たない）', !!v && v.opts.quantizer === 'wu' && eq(v.opts.protect, { skin: true }) && v.method === 'ai' && v.gapFiller === true && v.preset === 'photo' && v.optimize.on === true && v.optimize.opts.simplify === 1 && v.optimize.opts.cornerAngle === 90 && !('open' in v.optimize) && !('extra' in v));
  const e = sanitizeVectorPreset({ opts: {} });
  check('ベクター: 空の opts は既定（既定の方式・保護は鍵を作らない）', !!e && e.opts.upscale === 0 && e.opts.speckle === 1 && e.opts.smoothness === 0.5 && e.opts.cornerAngle === 130 && !('quantizer' in e.opts) && !('protect' in e.opts) && e.method === 'classic' && e.preset === '' && !('palette' in e) && e.optimize.on === false && e.optimize.preset === 'standard');
  check('ベクター: opts が無い・型違いは null', [null, 5, [], {}, { opts: 5 }, { opts: [] }].every((x) => sanitizeVectorPreset(x) === null));
  check('ベクター: 知らない組み込み名は ""', sanitizeVectorPreset({ opts: {}, preset: 'weird' })!.preset === '');
}

// ---- 要約 ------------------------------------------------------------------------------------
{
  const NB = ' ';
  const rs = summarizeRestore(sanitizeRestorePreset(RS)!);
  check('要約（復元）: 「イラスト 2× · 強さ 70%」・数と単位の間は改行させない', rs.replace(/\u00a0/g, ' ') === 'イラスト 2× · 強さ 70%' && rs.includes(`強さ${NB}70%`), rs);
  check('要約（復元）: ドット絵は強さを出さない', summarizeRestore(sanitizeRestorePreset(withMode('pixel', 4))!).replace(/ /g, ' ') === 'ドット絵 4×');
  check('要約（切り抜き）: 縁の色・色を選ぶ・AI・線画', summarizeCutout(sanitizeCutoutPreset({ method: 'border' })!).replace(/ /g, ' ') === '縁の色 · 範囲 12' && summarizeCutout(sanitizeCutoutPreset({ method: 'ai' })!) === '背景 · AI' && summarizeCutout(sanitizeCutoutPreset({ method: 'pick' })!).startsWith('色を選ぶ') && summarizeCutout(sanitizeCutoutPreset({ task: 'line' })!) === '線画 · 内側');
  check('要約（ベクター）: 組み込み名・色数・最適化', summarizeVector(sanitizeVectorPreset({ opts: { colors: 24 }, preset: 'illustration', optimize: { on: true } })!).replace(/ /g, ' ') === 'イラスト · 24 色 · 最適化' && summarizeVector(sanitizeVectorPreset({ opts: {} })!).startsWith('カスタム'));
  const longest = [
    summarizeRestore(sanitizeRestorePreset({ params: { mode: 'general', scale: 4 }, finish: { strength: 1 } })!),
    summarizeCutout(sanitizeCutoutPreset({ method: 'pick' })!),
    summarizeVector(sanitizeVectorPreset({ opts: { colors: 256 }, preset: 'lineart', optimize: { on: true } })!),
  ];
  check('要約は 20 字以内（行に収まる）', longest.every((t) => [...t].length <= 20), longest.map((t) => [...t].length).join());
}

{
  const { readFileSync } = await import('node:fs');
  const ui = readFileSync(new URL('../src/presets/ui.ts', import.meta.url), 'utf8');
  const css = readFileSync(new URL('../src/presets/presets.css', import.meta.url), 'utf8');
  const main = readFileSync(new URL('../src/main.ts', import.meta.url), 'utf8');
  check('当てた知らせに takeNote の一言を（）で添える', /takeNote\?\.\(\) \?\? null/.test(ui) && /を当てました\$\{note \? `（\$\{note\}）` : ''\}/.test(ui));
  check('04 は固定パレットが無いとき「固定パレットは無いため外しました」を返す', /vectorApplyNotes\.push\('固定パレットは無いため外しました'\)/.test(main) && /vectorApplyNotes\.push\('色の編集は外れました'\)/.test(main) && /takeNote: \(\) =>/.test(main));
  check('状態行は hidden 属性を使わず（style.css の display:none !important で場所ごと消える）、場所を常に確保する', !/pr-msg" hidden/.test(ui) && /\.pr-msg\.is-empty \{ visibility: hidden; \}/.test(css) && /min-height: 17px/.test(css));
}

if (failures > 0) { console.log(`\n${failures} 件失敗`); process.exit(1); }
console.log('\nすべて通りました');
