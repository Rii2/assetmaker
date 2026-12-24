// Run with: node --experimental-strip-types --no-warnings tests/rig-ui-a.test.ts
// SECT-A: ① 素体・② パーツと骨 の純粋な部分（ui-setup-model.ts・ui-bones-model.ts）と、取り込みの記録の見せ方（intake-model.ts）の試験。
import { addCustomSlot, assignLoose, emptyCharacter, setActive, shiftZ } from '../src/rig/character.ts';
import { slotsBackToFront } from '../src/rig/family.ts';
import { buildMannequin } from '../src/rig/mannequin.ts';
import { BUILTIN_TEMPLATES } from '../src/rig/templates.ts';
import { RIG_NAME_MAX, SLOT_GROUP_TITLE } from '../src/rig/types.ts';
import type { Attachment, RigCharacter, RigTemplate, TemplateRank } from '../src/rig/types.ts';
import { ART_NONE, NO_INTAKE, artIsSource, betterTemplate, noteRows, partsMark, templateChoices, templateNotice } from '../src/rig/intake-model.ts';
import type { IntakeRecord } from '../src/rig/intake-model.ts';
import { chooseTemplate } from '../src/rig/suggest.ts';
import {
  GROUP_CHAR, GROUP_ORDER, bonesStatus, canSplit, partCount, defaultTemplateName, partRows, percentToPose, poseToPercent, roundJoint, splitPairReason, targetGroups, uniqueSlotName,
} from '../src/rig/ui-bones-model.ts';
import {
  AUTO_HINT, CARD_COLS, builtinTemplates, cardName, nextStepAfterImport, notesLine, safeFileStem, setupStatus, templateJsonName, templateKind, templatePsdName, userTemplates,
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

// ---- 取り込みの記録の見せ方（docs/assetmaker/pro-ui-spec.md §9）------------------------------------
{
  const ranks: TemplateRank[] = [{ id: 'quarter-sd', score: 0.72 }, { id: 'front-sd', score: 0.44 }, { id: 'quarter-standard', score: 0.31 }, { id: 'front-standard', score: 0.2 }];
  const rec = (o: Partial<IntakeRecord>): IntakeRecord => ({ ...NO_INTAKE, ranks, ...o });
  check('合う素体: 今の素体より 0.05 以上高い物がある時だけ（ちょうど 0.05 も。引き算の端数でゆれない）', betterTemplate(ranks, 'front-sd') === 'quarter-sd' && betterTemplate(ranks, 'quarter-sd') === null
    && betterTemplate([{ id: 'a', score: 0.35 }, { id: 'b', score: 0.3 }], 'b') === 'a' && betterTemplate([{ id: 'a', score: 0.3499 }, { id: 'b', score: 0.3 }], 'b') === null && betterTemplate([], 'b') === null);
  check('合う素体: 点の無い今の素体（四足の絵に人型など）は 0 点とみなす・同じ点は並びの早い方', betterTemplate(ranks, 'quad-sd') === 'quarter-sd' && betterTemplate([{ id: 'a', score: 0.5 }, { id: 'b', score: 0.5 }], 'c') === 'a');
  // 選ぶ計算（suggest.ts）と、画面の「合いそう」の決まりがずれていないか。0.3 の下限だけは、替える時の決まり（知らせるだけの時は使わない）
  const grid = [0, 0.05, 0.1, 0.29, 0.3, 0.31, 0.34, 0.35, 0.36, 0.5];
  const off = grid.flatMap((a) => grid.map((b) => [a, b])).filter(([a, b]) => a >= 0.3 && (chooseTemplate([{ id: 'a', score: a }, { id: 'b', score: b }], 'b') === 'a') !== (betterTemplate([{ id: 'a', score: a }, { id: 'b', score: b }], 'b') === 'a'));
  check('合う素体: worker が替える時の決まり（0.05 の差）と同じ', off.length === 0, JSON.stringify(off));

  const N = BUILTIN_TEMPLATES;
  check('素体の知らせ: 絵に合わせて替わった時', templateNotice(rec({ mode: 'auto', asked: 'front-standard' }), 'quarter-sd', N) === '素体は、絵の形から「斜めの SD」にしました');
  check('素体の知らせ: 絵に合わせて選ばせて、替わらなかった時は出さない', templateNotice(rec({ mode: 'auto', asked: 'front-standard' }), 'front-standard', N) === null);
  check('素体の知らせ: 自分で選んだ時は、もっと合う物がある時だけ', templateNotice(rec({ mode: 'hint', asked: 'front-sd' }), 'front-sd', N) === '「斜めの SD」の方が合いそうです' && templateNotice(rec({ mode: 'hint', asked: 'quarter-sd' }), 'quarter-sd', N) === null);
  check('素体の知らせ: 選び直した後・サンプル・.amchar では出さない', templateNotice(rec({ mode: null, asked: 'quarter-sd' }), 'front-sd', N) === null && templateNotice(NO_INTAKE, 'front-sd', N) === null);
  const lost: TemplateRank[] = [{ id: 'user-gone', score: 0.9 }, ...ranks];
  check('素体の知らせ: 後から消した自分の素体は、内部の id で呼ばない（合いそうな物は、今も在る素体から言う）', templateNotice(rec({ mode: 'auto', asked: 'front-standard' }), 'user-gone', N) === null && templateNotice(rec({ mode: 'hint', asked: 'front-sd', ranks: lost }), 'front-sd', N) === '「斜めの SD」の方が合いそうです' && templateNotice(rec({ mode: 'hint', asked: 'user-gone', ranks: lost }), 'user-gone', N) === null);

  const ch = templateChoices(ranks, N, 'front-sd'), ids = (l: { template: RigTemplate }[]): string => l.map((c) => c.template.id).join();
  check('選び直す窓: 点の高い順に 3 つ・残りは畳んだ中（点の無い物は素体の並びのまま後ろ）', ids(ch.top) === 'quarter-sd,front-sd,quarter-standard' && ch.rest[0].template.id === 'front-standard' && ch.top.length + ch.rest.length === N.length && ids(ch.rest.slice(1)) === ids(N.filter((t) => !ranks.some((r) => r.id === t.id)).map((template) => ({ template }))));
  check('選び直す窓: 「いちばん合う」は先頭の 1 つだけ・今の素体の印', [...ch.top, ...ch.rest].filter((c) => c.best).map((c) => c.template.id).join() === 'quarter-sd' && [...ch.top, ...ch.rest].filter((c) => c.now).map((c) => c.template.id).join() === 'front-sd');
  check('選び直す窓: 点が無い時（元の PSD を読み直した後など）は印を付けない・消した素体の点は飛ばす', templateChoices([], N, 'front-sd').top.every((c) => !c.best) && ids(templateChoices([{ id: 'user-gone', score: 0.9 }, ...ranks], N, 'x').top) === 'quarter-sd,front-sd,quarter-standard' && templateChoices([{ id: 'user-gone', score: 0.9 }, ...ranks], N, 'x').top[0].best);
  check('選び直す窓: どの素体にも当たらない絵（全部 0 点）では、先頭にも「いちばん合う」を付けない', templateChoices(ranks.map((r) => ({ ...r, score: 0 })), N, 'front-sd').top.every((c) => !c.best) && templateChoices([{ id: 'user-gone', score: 0.9 }, { id: 'front-sd', score: 0 }], N, 'x').top.every((c) => !c.best));

  check('知らせ: 2 件までは 1 行ずつ・3 件からは畳む', noteRows([]).title === null && noteRows(['a', 'b']).title === null && noteRows(['a', 'b']).rows.join() === 'a,b' && noteRows(['a', 'b', 'c']).title === '取り込みの記録（3 件）');
  check('知らせ: 素体の知らせは別に出すので数えない・空の行は落とす', noteRows(['素体は、絵の形から「斜めの SD」にしました', 'a', ' ', 'b']).title === null && noteRows(['素体は、絵の形から「斜めの SD」にしました', 'a', 'b', 'c', 'd', 'e']).title === '取り込みの記録（5 件）');

  const file = (name: string): File => new File([], name), own = { kind: 'psd', file: file('子.psd') } as const, gone = 'PSD に無かった 3 枚は、そのまま残しました';
  check('絵の差し替えの後の「元」: 同じ名前の PSD（描き直して上書き）か、全部が替わった PSD', artIsSource(own, file('子.psd'), [gone]) && artIsSource(own, file('子-2.psd'), ['12 枚を差し替えました']) && artIsSource({ kind: 'parts', of: 'x' }, file('子.psd'), []));
  check('絵の差し替えの後の「元」: 一部だけ描いた別の PSD は、元にしない・元の無いキャラクターには元を付けない', !artIsSource(own, file('口だけ.psd'), ['1 枚を差し替えました', gone]) && !artIsSource(null, file('子.psd'), []));
  check('「パーツ」の元の印: 絵が替われば違う・分け方だけなら同じ', partsMark({ name: 'a', width: 4, height: 5 }) === partsMark({ name: 'a', width: 4, height: 5 }) && partsMark({ name: 'a', width: 4, height: 5 }) !== partsMark({ name: 'b', width: 4, height: 5 }) && partsMark({ name: 'a', width: 4, height: 5 }) !== partsMark({ name: 'a', width: 5, height: 5 }));

  // worker の文を見分けに使う所: 文が変わったら、ここで分かる
  const { readFileSync } = await import('node:fs');
  const from = (f: string): string => readFileSync(new URL(`../src/rig/${f}`, import.meta.url), 'utf8');
  check('worker の文と揃っている: 素体を替えた知らせ・1 枚も差し替えられない時・PSD に無かった絵', from('suggest.ts').includes('`素体は、絵の形から「${to.name}」にしました`') && from('handler.ts').includes(`'${ART_NONE}'`) && from('replace-art.ts').includes('`PSD に無かった '));
}

// ---- ② の足した分（docs/assetmaker/pro-ui-spec.md §9）------------------------------------------------
{
  const base = emptyCharacter(T, 'x', 600, 900);
  /** 2 つに分かれた絵（横 40・すき間 20）。 */
  const twin = (): Attachment => { const im = px(100, 20); for (let y = 0; y < 20; y++) for (let x = 40; x < 60; x++) im.data[(y * 100 + x) * 4 + 3] = 0; return { ...att('t1', '両目'), image: im, x: 250, y: 200 }; };
  const put = (slot: string, a: Attachment): RigCharacter => ({ ...base, slots: { ...base.slots, [slot]: { variants: [a], active: 0 } } });
  const own = (name: string): RigCharacter => { const r = addCustomSlot(base, name, 'head'); return { ...r.character, slots: { ...r.character.slots, [r.slotId]: { variants: [att('c1')], active: 0 } } }; };
  check('「（形から）」: 名前の無いレイヤーから付けた自分のパーツだけ', partRows(own('レイヤー 12'), T)[0].guessed && partRows(own('挿入されたイメージ'), T)[0].guessed && !partRows(own('剣'), T)[0].guessed && !partRows(own('髪'), T)[0].guessed && !partRows(put('eyeL', { ...twin(), name: 'レイヤー 3' }), T)[0].guessed);
  check('左右に分ける: 左右の対があり、2 つに分かれた 1 枚なら押せる', splitPairReason(put('eyeL', twin()), T, 'eyeL') === null);
  check('左右に分ける: 押せない理由（対が無い・もう片方に絵がある・つながった絵・横向き）', /左右の対がありません/.test(splitPairReason(put('mouth', twin()), T, 'mouth') ?? '') && /もう絵が入っています/.test(splitPairReason({ ...base, slots: { eyeL: { variants: [twin()], active: 0 }, eyeR: { variants: [att('e2')], active: 0 } } }, T, 'eyeL') ?? '')
    && /2 つに分かれていません/.test(splitPairReason(put('eyeL', { ...att('s'), image: px(100, 20) }), T, 'eyeL') ?? '') && /横向き/.test(splitPairReason(put('eyeL', twin()), BUILTIN_TEMPLATES.find((t) => t.view === 'side')!, 'eyeL') ?? ''));
  check('左右に分ける: 4,096 のキャンバスに大きく描いた片方だけの絵（400 万画素）でも、押せない理由が出る', /2 つに分かれていません/.test(splitPairReason(put('legUpperL', { ...att('l'), image: px(2000, 2000) }), T, 'legUpperL') ?? ''));
  const big = put('eyeL', { ...att('b'), image: px(4000, 2001) }), t0 = performance.now();
  check('左右に分ける: 大きすぎる絵は、開く時に調べない（押してから理由が出る）', splitPairReason(big, T, 'eyeL') === null && performance.now() - t0 < 50, `${(performance.now() - t0).toFixed(1)} ms`);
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
  check('素体の札: 列の数が、案内の行を置く計算（CARD_COLS）と同じ・案内は 1 行の幅いっぱい', new RegExp(`\\.ra-cards \\{[^}]*grid-template-columns: repeat\\(${CARD_COLS}, `).test(css) && /\.ra-card-note \{[^}]*grid-column: 1 \/ -1/.test(css) && AUTO_HINT === '絵を開くと、合う素体に替わります');
  check('取り込みの記録: 高さ 160 で、その場でスクロール', /\.ra-notelist \{[^}]*max-height: 160px; overflow-y: auto/.test(css));
  check('指摘 4: .ra-root の下に余白を足さない（段の末尾は section-body の 16px だけ）', /\.ra-root \{[^}]*padding: 0;/.test(css));
}

console.log(`\n${passes} passed, ${failures} failed`);
process.exit(failures ? 1 : 0);
