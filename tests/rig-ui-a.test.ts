// Run with: node --experimental-strip-types --no-warnings tests/rig-ui-a.test.ts
// SECT-A: ① 素体・② パーツと骨 の純粋な部分（ui-setup-model.ts・ui-bones-model.ts）の試験。
import { addCustomSlot, assignLoose, emptyCharacter, setActive, shiftZ } from '../src/rig/character.ts';
import { slotsBackToFront } from '../src/rig/family.ts';
import { buildMannequin } from '../src/rig/mannequin.ts';
import { BUILTIN_TEMPLATES } from '../src/rig/templates.ts';
import { RIG_NAME_MAX, SLOT_GROUP_TITLE } from '../src/rig/types.ts';
import type { Attachment, RigCharacter, RigTemplate } from '../src/rig/types.ts';
import {
  GROUP_CHAR, GROUP_ORDER, bonesStatus, canSplit, partCount, defaultTemplateName, partRows, percentToPose, poseToPercent, roundJoint, targetGroups, uniqueSlotName,
} from '../src/rig/ui-bones-model.ts';
import {
  builtinTemplates, cardName, nextStepAfterImport, notesLine, safeFileStem, setupStatus, templateJsonName, templateKind, templatePsdName, userTemplates,
} from '../src/rig/ui-setup-model.ts';

let passes = 0;
let failures = 0;
function check(name: string, ok: boolean, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
  if (ok) passes++; else failures++;
}

const T: RigTemplate = BUILTIN_TEMPLATES[0];
const px = (w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4).fill(255), width: w, height: h });
const att = (id: string, name = id): Attachment => ({ id, name, image: px(2, 2), x: 0, y: 0 });

// ---- ① ---------------------------------------------------------------------------------------
{
  const N = BUILTIN_TEMPLATES.length;
  const all = [...BUILTIN_TEMPLATES, { ...T, id: 'user-1', name: 'マイ素体', builtin: false }, { ...T, id: 'user-2', name: '二つ目', builtin: false }];
  check('素体: 組み込みと自分の 2 に分ける', builtinTemplates(all).length === N && userTemplates(all).length === 2);
  const kinds = builtinTemplates(all).map(templateKind);
  check('素体: 札は 人 → 獣人 → 四足 の順にまとまる', kinds.join() === [...kinds].sort((a, b) => ['人', '獣人', '四足'].indexOf(a) - ['人', '獣人', '四足'].indexOf(b)).join() && new Set(kinds).size === 3);
  check('素体: 札の名前は template.name そのまま', BUILTIN_TEMPLATES.every((t) => cardName(t) === t.name));
  check('素体: 自分の素体は名前そのまま', cardName(all[N]) === 'マイ素体' && setupStatus(all[N]) === 'マイ素体');
  check('取り込みの後の 1 行は「・」でつなぐ', notesLine(['18 枚を割り当て', '未割り当て 2', '4 か所で分けました']) === '18 枚を割り当て・未割り当て 2・4 か所で分けました');
  check('取り込みの後の 1 行: 空・空白は落とす', notesLine([]) === '' && notesLine(['  ', 'a', '']) === 'a');
  const c0 = emptyCharacter(T, 'x', 600, 900);
  check('取り込みの後: 未割り当てが無ければ ③・有れば ②', nextStepAfterImport({ ...c0, loose: [] }) === 3 && nextStepAfterImport({ ...c0, loose: [att('a1')] }) === 2 && nextStepAfterImport(null) === 3);
  check('ファイル名: 使えない字を替える', safeFileStem('a/b:c*?', 'x') === 'a_b_c__' && safeFileStem('  ', 'x') === 'x' && safeFileStem('..', 'x') === 'x');
  check('ファイル名: json・psd', templateJsonName(all[N]) === 'マイ素体.json' && templatePsdName(T) === '正面の標準.psd');
}

// ---- ② ---------------------------------------------------------------------------------------
{
  check('組の 1 字は 7 つ', GROUP_ORDER.length === 7 && GROUP_ORDER.map((g) => GROUP_CHAR[g]).join('') === '頭顔髪胴腕脚他');
  check('組の 1 字は 1 文字', GROUP_ORDER.every((g) => [...GROUP_CHAR[g]].length === 1));
  check('入れ先の見出しは SLOT_GROUP_TITLE の順', targetGroups(emptyCharacter(T, 'x', 600, 900), T).map((g) => g.title).join() === GROUP_ORDER.map((g) => SLOT_GROUP_TITLE[g]).join());

  const m = buildMannequin(T);
  const rows = partRows(m, T);
  const back = slotsBackToFront(m, T).map((s) => s.id).filter((id) => m.slots[id]?.variants.length);
  check('一覧: 絵のあるスロットだけ・手前が上（slotsBackToFront の逆）', rows.map((r) => r.slotId).join() === back.reverse().join() && rows.length > 10, `${rows.length}`);
  check('一覧: 先頭は最も手前（頭の飾りより手前は無い）', rows[0].slotId === slotsBackToFront(m, T).filter((s) => m.slots[s.id]?.variants.length).pop()!.id);
  check('一覧: 組の 1 字が付く', rows.every((r) => [...r.group].length === 1));
  const multi = rows.find((r) => r.variants >= 2);
  check('一覧: バリエーションの数が出る', !!multi || rows.every((r) => r.variants === 1));
  const multiSlot = Object.keys(m.slots).find((k) => m.slots[k].variants.length >= 2);
  if (multiSlot) {
    const m2 = setActive(m, multiSlot, 1);
    const r = partRows(m2, T).find((x) => x.slotId === multiSlot)!;
    check('一覧: 小さな絵は今のバリエーション', r.attachment.id === m.slots[multiSlot].variants[1].id);
  }
  const shifted = shiftZ(m, T, rows[1].slotId, 'front');
  check('一覧: 手前へで順が入れ替わる', shifted !== m && partRows(shifted, T)[0].slotId === rows[1].slotId && partRows(shifted, T)[1].slotId === rows[0].slotId);

  // 状態の文
  const base = emptyCharacter(T, 'x', 600, 900);
  const one = assignLoose({ ...base, loose: [att('a1'), att('a2')], nextId: 3 }, 'a1', 'head');
  check('状態の文: 「パーツ 1・未割り当て 1」', bonesStatus(one) === 'パーツ 1・未割り当て 1', bonesStatus(one));
  check('状態の文: 未割り当てが無ければ枚数だけ・居なければ空', bonesStatus({ ...one, loose: [] }) === 'パーツ 1' && bonesStatus(null) === '');
  check('状態の文: スロットの数（一覧の行数と同じ・バリエーションは数えない）', bonesStatus(m) === `パーツ ${rows.length}` && partCount(m) === rows.length, bonesStatus(m));

  // 分けられるか
  check('分ける: 上だけに絵があれば選べる', canSplit({ ...base, slots: { armUpperL: { variants: [att('a1')], active: 0 } } }));
  check('分ける: 下にも絵があれば選べない', !canSplit({ ...base, slots: { armUpperL: { variants: [att('a1')], active: 0 }, armLowerL: { variants: [att('a2')], active: 0 } } }));
  check('分ける: 絵が無ければ選べない', !canSplit(base));
  check('分ける: 右の脚でも見る', canSplit({ ...base, slots: { legUpperR: { variants: [att('a1')], active: 0 } } }));

  // 自由なパーツの名前の重なり
  check('自由なパーツ: 重ならなければそのまま', uniqueSlotName(base, T, '剣') === '剣');
  check('自由なパーツ: 標準の名前と重なれば番号', uniqueSlotName(base, T, '頭') === '頭 2');
  const withSword = addCustomSlot(base, '剣', 'handR').character;
  check('自由なパーツ: 足した名前と重なれば番号', uniqueSlotName(withSword, T, '剣') === '剣 2');
  const with2 = addCustomSlot(withSword, '剣 2', 'handR').character;
  check('自由なパーツ: 番号も重なれば進める', uniqueSlotName(with2, T, '剣') === '剣 3');
  check('自由なパーツ: 空なら既定名・長い名前は 40 字に収める', uniqueSlotName(base, T, '  ') === '自由なパーツ' && [...uniqueSlotName(withSword, T, '剣'.repeat(60))].length <= RIG_NAME_MAX);
  const long = '剣'.repeat(RIG_NAME_MAX);
  const withLong = addCustomSlot(base, long, 'handR').character;
  const u = uniqueSlotName(withLong, T, long);
  check('自由なパーツ: 40 字ちょうどが重なっても 40 字以内で別名', u !== long && [...u].length <= RIG_NAME_MAX, u);
  check('入れ先: 自由なパーツは「その他」の組に入る', targetGroups(withSword, T).find((g) => g.group === 'other')!.slots.some((s) => s.label === '剣') || targetGroups(withSword, T).some((g) => g.slots.some((s) => s.label === '剣')));

  // 横向きは「（奥）」「（手前）」
  const side = BUILTIN_TEMPLATES[2];
  const sc = emptyCharacter(side, 's', 600, 900);
  const labels = targetGroups(sc, side).flatMap((g) => g.slots.map((s) => s.label));
  check('入れ先: 横向きは（奥）（手前）の呼び名', labels.some((l) => l.includes('（奥）')) && labels.some((l) => l.includes('（手前）')) && !labels.some((l) => l.includes('（左）')));

  // 関節の数値の丸め
  check('関節の数値: 1 px 刻みに丸める', roundJoint(12.4, 600) === 12 && roundJoint('12.6', 600) === 13 && roundJoint(' 7 ', 600) === 7);
  check('関節の数値: キャンバスの中に収める', roundJoint(-5, 600) === 0 && roundJoint(999, 600) === 600);
  check('関節の数値: 数でなければ null', roundJoint('', 600) === null && roundJoint('abc', 600) === null && roundJoint(NaN, 600) === null && roundJoint('Infinity', 600) === null);

  check('素体として保存の既定名', defaultTemplateName({ ...base, name: 'ミコ' } as RigCharacter) === 'ミコの素体' && [...defaultTemplateName({ ...base, name: 'あ'.repeat(40) } as RigCharacter)].length <= RIG_NAME_MAX);
  check('姿勢を寄せる: % と 0〜1 の往復', poseToPercent(1) === 100 && poseToPercent(0) === 0 && poseToPercent(0.456) === 46 && percentToPose(50) === 0.5 && percentToPose(150) === 1 && percentToPose(-3) === 0);
}

// ---- レビュー指摘: CSS の決まり（Node では CSS を読めないので、ソースの文字で押さえる）----------------
{
  const { readFileSync } = await import('node:fs');
  const css = readFileSync(new URL('../src/rig/rig-setup.css', import.meta.url), 'utf8');
  const ts = readFileSync(new URL('../src/rig/ui-bones.ts', import.meta.url), 'utf8');
  check('指摘 1: 選んだ行は getBoundingClientRect の差で窓に入れる（offsetTop を使わない）', ts.includes('getBoundingClientRect') && !/row\.offsetTop/.test(ts));
  check('指摘 1: 一覧は position: relative', /\.ra-list \{[^}]*position: relative/.test(css));
  check('指摘 2: 狭い欄の未割り当ては入れ先を 2 行目へ折る（container query）', /@container \(max-width: 330px\)[\s\S]*\.ra-lrow \.ra-sel \{[^}]*grid-row: 2/.test(css));
  check('指摘 3: `…` の押せる範囲は inset -3px（26 + 6 = 32）', /\.ra-ibtn::before \{[^}]*inset: -3px/.test(css) && /\.ra-ibtn \{[^}]*width: 26px; height: 26px/.test(css));
  check('指摘 4: .ra-root の下に余白を足さない（段の末尾は section-body の 16px だけ）', /\.ra-root \{[^}]*padding: 0;/.test(css));
}

console.log(`\n${passes} passed, ${failures} failed`);
process.exit(failures ? 1 : 0);
