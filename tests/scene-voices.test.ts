// 収録した声の割り当て表（src/scene/ui-voices-model.ts）: 自動の割り当ての上に、手で直した所を重ねる。
//   node --experimental-strip-types --no-warnings tests/scene-voices.test.ts
import { addCut, addLine, newProject, setLineVoice } from '../src/scene/edit.ts';
import { matchRecordings, matchSpans } from '../src/scene/voices-bulk.ts';
import { NO_EDITS, bulkLines, bulkRows, dropPiece, edited, pickPiece, samePiece, skipLine, sparePieces } from '../src/scene/ui-voices-model.ts';
import type { BulkEdits, BulkLine, BulkRow, BulkSource, Piece } from '../src/scene/ui-voices-model.ts';

let pass = 0; let fail = 0;
function check(name: string, ok: boolean, detail = ''): void {
  if (ok) { pass++; console.log(`PASS ${name}`); } else { fail++; console.log(`FAIL ${name}${detail ? ` … ${detail}` : ''}`); }
}
const all = (): boolean => true;
const line = (text: string, voiced = false, speaker = 'アキ', cut = 1): BulkLine => ({ cutId: `c${cut}`, id: text, text, speaker, cut, voiced });
/** 行ごとの音の番号（無ければ -）。 */
const filesOf = (rows: readonly BulkRow[]): string => rows.map((r) => (r.piece ? r.piece.file + 1 : '-')).join('');
const whyOf = (rows: readonly BulkRow[]): string => rows.map((r) => ({ text: 'T', number: 'N', order: 'O', hand: 'H' })[r.why ?? 'text'] ?? '').map((s, i) => (rows[i].why ? s : '-')).join('');
const timesOf = (rows: readonly BulkRow[]): string => rows.map((r) => (r.piece ? r.piece.from : '-')).join(' ');
const span = (from: number, to = from + 0.8) => ({ from, to });
const noOverlap = (rows: readonly BulkRow[]): boolean => {
  const xs = rows.flatMap((r) => (r.piece ? [r.piece] : [])).sort((a, b) => a.file - b.file || a.from - b.from);
  return xs.every((x, i) => i === 0 || x.file !== xs[i - 1].file || x.from >= xs[i - 1].to - 1e-9);
};

// ---- 表に出すセリフ ----
{
  let p = newProject(); const c1 = p.cuts[0].id;
  const a = addLine(p, c1, 1, { text: 'おはよう' }); p = a.p;
  const b = addLine(p, c1, 0, { text: 'ねえ' }); p = b.p;
  p = addLine(p, c1, 2, { text: '  ' }).p;
  const c = addCut(p, null); p = addLine(c.p, c.id!, 0, { text: 'またね' }).p;
  p = setLineVoice(p, c1, b.id!, { mime: 'audio/wav', bytes: new Uint8Array(4), duration: 1, mouth: [] });
  const l = bulkLines(p);
  check('カットの順・時刻の順に、文のあるセリフだけ', l.map((x) => x.text).join() === 'ねえ,おはよう,またね', JSON.stringify(l.map((x) => x.text)));
  check('何番目のカットか・もう声があるか', l.map((x) => `${x.cut}${x.voiced ? '声' : ''}`).join() === '1声,1,2', JSON.stringify(l));
}

// ---- ファイルを 1 本ずつ ----
const five = ['おはよう', 'いい天気だね', 'どこへ行く？', '海がいいな', 'よし、行こう'].map((t) => line(t));
{
  const named = [{ name: '海がいいな.wav', duration: 1 }, { name: 'おはよう.wav', duration: 2 }, { name: 'メモ.wav', duration: 3 }];
  const src: BulkSource = { kind: 'files', files: named };
  const auto = bulkRows(five, all, src, NO_EDITS);
  const same = matchRecordings(five, named).every((m) => auto[m.line].piece?.file === m.file && auto[m.line].why === m.why);
  check('直していなければ、自動の割り当てのまま', same && auto.length === 5, filesOf(auto));
  check('文で当たった行と、並びの順で当てた行', auto[0].why === 'text' && auto[3].why === 'text' && auto[1].why === 'order', whyOf(auto));
  check('ファイル全部を付ける（頭から終わりまで）', auto[0].piece!.from === 0 && auto[0].piece!.to === 2);
}
{
  const files = ['a', 'b', 'c', 'd', 'e'].map((n, i) => ({ name: `${n}.wav`, duration: i + 1 })); const src: BulkSource = { kind: 'files', files };
  const rows = (e: BulkEdits): BulkRow[] => bulkRows(five, all, src, e); const auto = rows(NO_EDITS);
  const piece = (i: number): Piece => ({ file: i, from: 0, to: files[i].duration });
  check('手がかりが無ければ、並びの順', filesOf(auto) === '12345' && whyOf(auto) === 'OOOOO', filesOf(auto));

  const swap = pickPiece(auto, NO_EDITS, 1, piece(3));
  check('ほかの行の音を選ぶと入れ替わり、残りは動かない', filesOf(rows(swap)) === '14325' && whyOf(rows(swap)) === 'OHOHO', `${filesOf(rows(swap))} ${whyOf(rows(swap))}`);
  const none = pickPiece(auto, NO_EDITS, 1, null);
  check('「付けない」にした行だけが空き、残りは動かない', filesOf(rows(none)) === '1-345', filesOf(rows(none)));
  check('外した音は、使っていない音に出る', sparePieces(rows(none), src, none).map((x) => x.file).join() === '1');
  const back = pickPiece(rows(none), none, 1, piece(1));
  check('外した音を、また選べる', filesOf(rows(back)) === '12345' && !sparePieces(rows(back), src, back).length, filesOf(rows(back)));
  check('同じ音を選び直しても、何も覚えない', pickPiece(auto, NO_EDITS, 1, piece(1)) === NO_EDITS && !edited(NO_EDITS) && edited(none));

  const skip = skipLine(NO_EDITS, 1);
  check('録っていないセリフを飛ばすと、下の音が 1 つずつずれる', filesOf(rows(skip)) === '1-234', filesOf(rows(skip)));
  const drop = dropPiece(auto, NO_EDITS, 1);
  check('音を飛ばすと、下の音が 1 つずつ上がる', filesOf(rows(drop)) === '1345-', filesOf(rows(drop)));
  check('飛ばした後に選び直した行は、そのまま', filesOf(rows(pickPiece(rows(skip), skip, 1, piece(4)))) === '15234', filesOf(rows(pickPiece(rows(skip), skip, 1, piece(4)))));
  const two = skipLine(pickPiece(auto, NO_EDITS, 4, piece(0)), 1);
  check('手で選んだ行は、ほかの行をずらしても動かない', rows(two)[4].piece?.file === 0 && rows(two)[0].piece?.file === 4, filesOf(rows(two)));
}
{
  // ファイルが少ない・多い
  const few: BulkSource = { kind: 'files', files: [{ name: 'a.wav', duration: 1 }, { name: 'b.wav', duration: 1 }] };
  const r = bulkRows(five, all, few, NO_EDITS);
  check('ファイルが足りなければ、下の行は空き', filesOf(r) === '12---' && !sparePieces(r, few, NO_EDITS).length, filesOf(r));
  const moved = pickPiece(r, NO_EDITS, 4, { file: 1, from: 0, to: 1 });
  check('空いていた行へ移すと、元の行が空く', filesOf(bulkRows(five, all, few, moved)) === '1---2', filesOf(bulkRows(five, all, few, moved)));
  const many: BulkSource = { kind: 'files', files: ['x10', 'x9', 'x8', 'x7', 'x6', 'x5', 'x4'].map((name) => ({ name, duration: 1 })) };
  const m = bulkRows(five, all, many, NO_EDITS);
  check('余ったファイルは、使っていない音に出る', sparePieces(m, many, NO_EDITS).length === 2, filesOf(m));
  const d = dropPiece(m, NO_EDITS, 4);
  check('最後の行の音を飛ばすと、余っていた音が入る', bulkRows(five, all, many, d)[4].piece !== null && !samePiece(bulkRows(five, all, many, d)[4].piece, m[4].piece), filesOf(bulkRows(five, all, many, d)));
}
{
  // 声の無いセリフだけ
  const some = five.map((l, i) => ({ ...l, voiced: i === 1 })); const on = (i: number): boolean => !some[i].voiced;
  const src: BulkSource = { kind: 'files', files: [{ name: 'いい天気だね.wav', duration: 1 }, { name: 'z.wav', duration: 1 }] };
  const r = bulkRows(some, on, src, NO_EDITS);
  check('声のあるセリフは表に出さず、その文の名前の音をほかへ回さない', r.length === 4 && r[0].piece?.file === 1 && r.slice(1).every((x) => !x.piece) && sparePieces(r, src, NO_EDITS)[0]?.file === 0, JSON.stringify(r));
  check('行の番号は、全部のセリフの中の番号のまま', r.map((x) => x.line).join() === '0,2,3,4');
}

// ---- 1 本の録音を切り分ける ----
{
  const spans = [span(0.5), span(2), span(3.5), span(5), span(6.5)]; const src: BulkSource = { kind: 'split', spans };
  const rows = (e: BulkEdits, s: BulkSource = src): BulkRow[] => bulkRows(five, all, s, e); const auto = rows(NO_EDITS);
  check('直していなければ、上から順（matchSpans と同じ）', JSON.stringify(auto.map((r) => ({ from: r.piece!.from, to: r.piece!.to }))) === JSON.stringify(matchSpans(5, spans).map((m) => m.span)), timesOf(auto));

  // 3 つ目のセリフを録り忘れた録音（区間は 4 つ）
  const four: BulkSource = { kind: 'split', spans: spans.slice(0, 4) };
  check('録り忘れたセリフを飛ばすと、下の行に正しく当たる', timesOf(rows(skipLine(NO_EDITS, 2), four)) === '0.5 2 - 3.5 5', timesOf(rows(skipLine(NO_EDITS, 2), four)));
  // 3 つ目の区間（3.5 秒）が、言い間違い
  const six: BulkSource = { kind: 'split', spans: [...spans, span(8)] }; const first = rows(NO_EDITS, six); const wrong = first.findIndex((r) => r.piece?.from === 3.5);
  check('区間が多い時は、間の短い所をつないで数を合わせる', first.every((r) => r.piece) && noOverlap(first) && wrong === 1, timesOf(first));
  check('言い間違いの区間を捨てると、どの行にも正しく当たる', timesOf(rows(dropPiece(first, NO_EDITS, wrong), six)) === '0.5 2 5 6.5 8', timesOf(rows(dropPiece(first, NO_EDITS, wrong), six)));

  // 手で選んだ行は、切り直しても戻らない
  const picked = pickPiece(auto, NO_EDITS, 1, auto[4].piece);
  check('選び直した行と入れ替えた行', timesOf(rows(picked)) === '0.5 6.5 3.5 5 2', timesOf(rows(picked)));
  const wide: BulkSource = { kind: 'split', spans: [{ from: 0.5, to: 2.8 }, { from: 3.5, to: 5.8 }, span(6.5)] };
  const again = rows(picked, wide);
  check('切り直しても、選び直した行はそのまま・ほかの行と重ならない', again[1].piece?.from === 6.5 && again[4].piece?.from === 2 && noOverlap(again), timesOf(again));
  const off = pickPiece(auto, NO_EDITS, 0, null);
  check('切り直しても、「付けない」はそのまま・捨てた区間は使わない', rows(off, wide)[0].piece === null && rows(off, wide).every((r) => !r.piece || r.piece.from >= 1.3 - 1e-9), timesOf(rows(off, wide)));
  check('使っていない区間を、表の選びに出す', sparePieces(rows(off), src, off).length === 1 && sparePieces(rows(off), src, off)[0].from === 0.5);
  {
    // 下の 4 行を手で決めると、残りの 1 行に 2 つの区間が残る。間の、もう決めた所まではつながない
    let e: BulkEdits = NO_EDITS; const mid: BulkSource = { kind: 'split', spans: spans.slice(0, 3) }; e = pickPiece(rows(e, mid), e, 1, { file: 0, ...spans[1] });
    e = pickPiece(rows(e, mid), pickPiece(rows(e, mid), e, 4, { file: 0, ...spans[1] }), 1, null);
    for (const i of [2, 3]) e = { ...e, hand: new Map(e.hand).set(i, null), drop: [] };
    const r = rows(e, mid);
    check('もう決めた区間をまたいでは、つながない（残りは、使っていない音に出る）', timesOf(r) === '0.5 - - - 2' && r[0].piece!.to < 2 && sparePieces(r, mid, e).map((x) => x.from).join() === '3.5', `${timesOf(r)} / ${JSON.stringify(sparePieces(r, mid, e))}`);
  }
  check('区間が 1 つも無ければ、全部空き', rows(NO_EDITS, { kind: 'split', spans: [] }).every((r) => !r.piece));
}
{
  // でたらめな順に直しても、1 つの音を 2 つの行に付けない
  let seed = 7; const rnd = (n: number): number => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
  let bad = '';
  for (let t = 0; t < 300 && !bad; t++) {
    const n = 2 + rnd(7); const src: BulkSource = t % 2 ? { kind: 'files', files: Array.from({ length: 1 + rnd(9) }, (_, i) => ({ name: `f${i}`, duration: 1 })) } : { kind: 'split', spans: Array.from({ length: 1 + rnd(9) }, (_, i) => span(i * 1.5, i * 1.5 + 0.5 + rnd(5) / 10)) };
    const ls = Array.from({ length: n }, (_, i) => line(`セリフ その${i}`)); let e: BulkEdits = NO_EDITS;
    for (let k = 0; k < 8; k++) {
      const rows = bulkRows(ls, all, src, e); const at = rnd(n); const spare = sparePieces(rows, src, e);
      if (rows.length !== n || !noOverlap(rows) || (src.kind === 'files' && new Set(rows.flatMap((r) => (r.piece ? [r.piece.file] : []))).size !== rows.filter((r) => r.piece).length)) { bad = `${t}/${k}: ${JSON.stringify(rows)}`; break; }
      const op = rnd(5);
      const want = op < 2 ? rows[rnd(n)].piece : op === 2 ? spare[0] ?? null : null;
      const next = op === 3 ? skipLine(e, at) : op === 4 ? dropPiece(rows, e, at) : pickPiece(rows, e, at, want);
      const got = bulkRows(ls, all, src, next);
      if (op < 3 && !samePiece(got[at].piece, want)) { bad = `${t}/${k}: 選んだ音にならない ${JSON.stringify([want, got[at]])}`; break; }
      if (op < 3 && src.kind === 'files' && rows.some((r, i) => i !== at && !samePiece(r.piece, want) && !samePiece(got[i].piece, r.piece))) { bad = `${t}/${k}: ほかの行が動いた ${filesOf(rows)} → ${filesOf(got)}`; break; }
      e = next;
    }
  }
  check('でたらめに直しても、同じ音を 2 つの行に付けない・選んだ行はそのとおり・ほかの行は動かない', !bad, bad);
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
