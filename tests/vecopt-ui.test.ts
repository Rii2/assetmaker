// Run with: node --experimental-strip-types --no-warnings tests/vecopt-ui.test.ts
// 最適化パネルの「画面に依存しない」部分（src/vecopt/model.ts）: 設定の正規化・プリセットの判定・弱くする・表の書式・要求の番号。
import {
  createSeq, detectPreset, diffText, fmtDelta, fmtInt, fmtSize, loadVecopt, optionsKey, reportRows, sanitizeOptions, sanitizeVecopt,
  saveVecopt, strengthScore, summaryText, warnPlan, weakerPreset, VECOPT_KEY,
} from '../src/vecopt/model.ts';
import { OPTIMIZE_PRESETS, type OptimizeReport } from '../src/vecopt/types.ts';

let failures = 0;
function check(name: string, ok: boolean, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
  if (!ok) failures++;
}
const eq = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

// ---- 1. 設定の正規化 ---------------------------------------------------------------------------
{
  const d = sanitizeVecopt(null);
  check('空の保存値 → OFF・標準・値は標準のプリセットと同じ', d.on === false && d.preset === 'standard' && eq(d.opts, OPTIMIZE_PRESETS.standard));
  check('細かく設定は閉・区画は開いたまま', d.fine === false && d.open === true);
  const bad = sanitizeVecopt({ on: 'yes', preset: 'zzz', opts: { simplify: 9, smooth: -3, cornerAngle: 12, minArea: 999, precision: 7.6, dedupe: 'x' }, open: 1, fine: 'a' });
  check('範囲外は端へ・型違いは既定へ', bad.on === false && bad.opts.simplify === 1 && bad.opts.smooth === 0 && bad.opts.cornerAngle === 90 && bad.opts.minArea === 50 && bad.opts.precision === 3 && bad.opts.dedupe === true && bad.open === true && bad.fine === false, JSON.stringify(bad.opts));
  check('NaN・Infinity は既定の値', eq(sanitizeOptions({ simplify: NaN, smooth: Infinity, cornerAngle: NaN, minArea: NaN, precision: NaN }), OPTIMIZE_PRESETS.standard));
  check('角は 5 刻みに丸める', sanitizeOptions({ cornerAngle: 132 }).cornerAngle === 130 && sanitizeOptions({ cornerAngle: 133 }).cornerAngle === 135 && sanitizeOptions({ cornerAngle: 200 }).cornerAngle === 175);
  check('削減・滑らかさは 0.01 刻み', sanitizeOptions({ simplify: 0.123456 }).simplify === 0.12);
  const s = sanitizeVecopt({ on: true, preset: 'strong' });
  check('preset だけ保存されていたらそのプリセットの値', s.on === true && s.preset === 'strong' && eq(s.opts, OPTIMIZE_PRESETS.strong));
  const c = sanitizeVecopt({ preset: 'custom', opts: OPTIMIZE_PRESETS.light });
  check("'custom' と保存されていれば、値がプリセットと同じでもカスタムのまま", c.preset === 'custom');
  const m = sanitizeVecopt({ preset: 'light', opts: { ...OPTIMIZE_PRESETS.strong } });
  check('preset と値が食い違うときは値に従う（強）', m.preset === 'strong');
  const m2 = sanitizeVecopt({ preset: 'light', opts: { ...OPTIMIZE_PRESETS.light, simplify: 0.3 } });
  check('どのプリセットとも違う値ならカスタム', m2.preset === 'custom');
}

// ---- 2. 保存と読み込み -------------------------------------------------------------------------
{
  const mem = new Map<string, string>();
  const st = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v) };
  check('保存が無ければ既定（OFF）', loadVecopt(st).on === false);
  const s = sanitizeVecopt({ on: true, preset: 'strong', fine: true, open: false });
  saveVecopt(st, s);
  check('保存の鍵は assetmaker.vecopt', mem.has('assetmaker.vecopt') && VECOPT_KEY === 'assetmaker.vecopt');
  check('保存して読むと同じ', eq(loadVecopt(st), s));
  mem.set(VECOPT_KEY, '{壊れた');
  check('壊れた JSON は既定（例外を出さない）', loadVecopt(st).on === false);
  const thrower = { getItem: () => { throw new Error('denied'); } };
  check('storage が使えなくても既定', loadVecopt(thrower).on === false);
  check('保存に失敗しても例外を出さない', (() => { try { saveVecopt({ setItem: () => { throw new Error('quota'); } }, s); return true; } catch { return false; } })());
}

// ---- 3. プリセットの判定（カスタムになる条件）-----------------------------------------------------
{
  check('3 つのプリセットの値はそれぞれのプリセット', detectPreset(OPTIMIZE_PRESETS.light) === 'light' && detectPreset(OPTIMIZE_PRESETS.standard) === 'standard' && detectPreset(OPTIMIZE_PRESETS.strong) === 'strong');
  const edits: [string, Partial<typeof OPTIMIZE_PRESETS.standard>][] = [
    ['削減を 1 動かす', { simplify: 0.51 }], ['滑らかさ', { smooth: 0.21 }], ['角', { cornerAngle: 135 }], ['小さな図形', { minArea: 3 }],
    ['桁', { precision: 1 }], ['重なり除去', { dedupe: false }], ['同じ色まとめ', { mergeSameColor: false }], ['直線化', { straighten: false }], ['path 修復', { repair: false }],
  ];
  for (const [n, e] of edits) check(`標準から「${n}」を動かすとカスタム`, detectPreset({ ...OPTIMIZE_PRESETS.standard, ...e }) === 'custom');
  check('動かして元へ戻せばまたプリセット', detectPreset({ ...OPTIMIZE_PRESETS.standard, simplify: 0.5000000001 }) === 'standard');
}

// ---- 4. 「弱くする」の次の段 ---------------------------------------------------------------------
{
  check('強 → 標準', weakerPreset(OPTIMIZE_PRESETS.strong) === 'standard');
  check('標準 → 弱', weakerPreset(OPTIMIZE_PRESETS.standard) === 'light');
  check('弱 → なし（最適化を切るのを勧める）', weakerPreset(OPTIMIZE_PRESETS.light) === null);
  check('強さの順（弱 < 標準 < 強）', strengthScore(OPTIMIZE_PRESETS.light) < strengthScore(OPTIMIZE_PRESETS.standard) && strengthScore(OPTIMIZE_PRESETS.standard) < strengthScore(OPTIMIZE_PRESETS.strong));
  check('標準より少し強いカスタム → 標準', weakerPreset({ ...OPTIMIZE_PRESETS.standard, simplify: 0.6 }) === 'standard');
  check('標準より少し弱いカスタム → 弱', weakerPreset({ ...OPTIMIZE_PRESETS.standard, simplify: 0.4 }) === 'light');
  check('弱より弱いカスタム → なし', weakerPreset({ ...OPTIMIZE_PRESETS.light, simplify: 0.1 }) === null);
  check('強より強いカスタム → 強', weakerPreset({ ...OPTIMIZE_PRESETS.strong, simplify: 1, smooth: 1 }) === 'strong');
  // 何度押しても最後は null に落ちる（無限に続かない）
  let o = { ...OPTIMIZE_PRESETS.strong, simplify: 1, smooth: 1, minArea: 50 };
  let steps = 0;
  for (let id = weakerPreset(o); id && steps < 10; id = weakerPreset(o), steps++) o = { ...OPTIMIZE_PRESETS[id] };
  check('強 → … → 弱 で止まる', steps === 3 && weakerPreset(o) === null, `steps=${steps}`);
}

// ---- 5. 表の数字の書式 -----------------------------------------------------------------------------
{
  check('桁区切り「12,340」', fmtInt(12340) === '12,340' && fmtInt(0) === '0' && fmtInt(987) === '987');
  check('減った割合は U+2212 の「−32%」', fmtDelta(12340, 8410) === '−32%', fmtDelta(12340, 8410));
  check('増えたら「+4%」', fmtDelta(100, 104) === '+4%');
  check('変わらない・丸めて 0 は「0%」（「−0%」にしない）', fmtDelta(100, 100) === '0%' && fmtDelta(1000, 999) === '0%');
  check('前が 0 のときは「—」', fmtDelta(0, 5) === '—' && fmtDelta(0, 0) === '—');
  check('割合は四捨五入', fmtDelta(1024, 987) === '−4%' && fmtDelta(412 * 1024, 281 * 1024) === '−32%');
  check('サイズ「412 KB」（半角の空き）', fmtSize(412 * 1024) === '412 KB' && fmtSize(281 * 1024 + 200) === '281 KB');
  check('1 KB 未満は B・1 MB 以上は MB', fmtSize(812) === '812 B' && fmtSize(2.5 * 1048576) === '2.5 MB' && fmtSize(1048576) === '1.0 MB');
  const rep: OptimizeReport = {
    before: { nodes: 12340, shapes: 1024, bytes: 412 * 1024 },
    after: { nodes: 8410, shapes: 987, bytes: 281 * 1024 },
    removed: { anchors: 0, duplicates: 0, tiny: 0, merged: 0, repaired: 0, straightened: 0 }, ms: 10,
  };
  const rows = reportRows(rep);
  check('表は 節点・図形・サイズ の 3 行', rows.map((r) => r.label).join() === '節点,図形,サイズ');
  check('節点「12,340 → 8,410  −32%」', rows[0].before === '12,340' && rows[0].after === '8,410' && rows[0].delta === '−32%');
  check('図形「1,024 → 987  −4%」', rows[1].before === '1,024' && rows[1].after === '987' && rows[1].delta === '−4%');
  check('サイズ「412 KB → 281 KB  −32%」', rows[2].before === '412 KB' && rows[2].after === '281 KB' && rows[2].delta === '−32%');
  check('見出しの右: OFF は「オフ」', summaryText(false, true, rep) === 'オフ');
  check('見出しの右: 計算前は「計算中」・図形なしは「オン」', summaryText(true, true, null) === '計算中' && summaryText(true, false, null) === 'オン');
  check('見出しの右: できたら「サイズ −32%」（バイトの減り）', summaryText(true, true, rep) === 'サイズ −32%', summaryText(true, true, rep));
  check('見出しの右: 失敗のときは「失敗」（計算中ではない）', summaryText(true, true, null, true) === '失敗' && summaryText(true, true, rep, true) === '失敗' && summaryText(false, true, null, true) === 'オフ');
  check('形の差「形の差 0.4%」', eq(diffText({ mean: 0.1, p99: 3, changed: 0.004, warn: null }), { text: '形の差 0.4%', warn: false }));
  check('警告は diff.warn をそのまま', eq(diffText({ mean: 2, p99: 30, changed: 0.024, warn: '形が変わっています（2.4%）' }), { text: '形が変わっています（2.4%）', warn: true }));
  check('diff が無いときは「形の差 —」', eq(diffText(null), { text: '形の差 —', warn: false }));
}

// ---- 5b. 警告の手当て ---------------------------------------------------------------------------
{
  const std = OPTIMIZE_PRESETS.standard;
  check('細かさ 2 以上・弱くできる → 「弱くする」だけ', eq(warnPlan(std), { precision: false, weaker: true, advice: false }));
  check('細かさ 2 以上・弱くできない（弱） → 「オフを勧める」', eq(warnPlan(OPTIMIZE_PRESETS.light), { precision: false, weaker: false, advice: true }));
  check('細かさ 0・1 → 先に「細かさを 2 に戻す」（オフを勧める行は出さない）', warnPlan({ ...OPTIMIZE_PRESETS.light, precision: 0 }).precision && !warnPlan({ ...OPTIMIZE_PRESETS.light, precision: 0 }).advice && warnPlan({ ...std, precision: 1 }).precision);
  check('強（細かさ 1）は「細かさ」と「弱くする」の両方', eq(warnPlan(OPTIMIZE_PRESETS.strong), { precision: true, weaker: true, advice: false }));
}

// ---- 6. 要求の番号（連打しても古い結果を出さない）---------------------------------------------------
{
  const q = createSeq();
  const a = q.next(), b = q.next(), c = q.next();
  check('最後の番号だけが現在', !q.isCurrent(a) && !q.isCurrent(b) && q.isCurrent(c) && q.current() === c);
  check('設定の鍵: 同じ設定は同じ・すき間埋めが違えば違う', optionsKey(OPTIMIZE_PRESETS.standard, false) === optionsKey({ ...OPTIMIZE_PRESETS.standard }, false) && optionsKey(OPTIMIZE_PRESETS.standard, false) !== optionsKey(OPTIMIZE_PRESETS.standard, true));
  check('設定の鍵: 桁が違えば違う', optionsKey(OPTIMIZE_PRESETS.standard, false) !== optionsKey({ ...OPTIMIZE_PRESETS.standard, precision: 1 }, false));
}

console.log(failures ? `\nFAIL（${failures} 件）` : '\nALL PASS');
process.exit(failures ? 1 : 0);
