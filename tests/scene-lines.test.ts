// Run with: node --experimental-strip-types --no-warnings tests/scene-lines.test.ts
// 11 動画の話す人とセリフ（docs/assetmaker/pro-contract.md §12.5〜12.8）の試験: 話す人の控え・台本から作り直す・声の重なり・名前を変える。
import * as E from '../src/scene/edit.ts';
import { sampleProject } from '../src/scene/sample.ts';
import type { Line, SceneProject } from '../src/scene/types.ts';

let passes = 0;
let failures = 0;
function check(name: string, ok: boolean, detail = ''): void {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
  if (ok) passes++; else failures++;
}
const must = (r: E.Added): { p: SceneProject; id: string } => { if (r.id === null) throw new Error('足せませんでした'); return { p: r.p, id: r.id }; };
const freeze = <V>(v: V): V => { if (v && typeof v === 'object' && !ArrayBuffer.isView(v) && !Object.isFrozen(v)) { Object.freeze(v); for (const x of Object.values(v)) freeze(x); } return v; };
const J = JSON.stringify;

const S = freeze(sampleProject());
const [c1, c2, c3] = S.cuts.map((c) => c.id);
const [aki, haru] = S.cuts[1].items.map((i) => i.id);
const [akiCast, haruCast] = S.cast.map((c) => c.id);
const [l1, l2] = S.cuts[1].lines;
const lineOf = (p: SceneProject, id = l1.id): Line => p.cuts.flatMap((c) => c.lines).find((l) => l.id === id)!;
const who = (p: SceneProject, id = l1.id): string => { const l = lineOf(p, id); return `${l.actorId ?? '-'}/${l.away ?? '-'}/${l.speaker}`; };

// ---- 1. 話す人の控え（§12.5） ----
{
  // 用意: 人の居ない c1・2 人の居る c2・ハルだけの c3
  check('（用意）c1 には人が居ない・c3 にはハルだけ', !S.cuts[0].items.some((i) => i.kind === 'actor') && J(S.cuts[2].items.flatMap((i) => (i.kind === 'actor' ? [i.castId] : []))) === J([haruCast]) && l1.actorId === aki && l2.actorId === haru);
  const out = E.moveLineToCut(S, c2, l1.id, c1, 0.5);
  check('その人の居ないカットへ移すと、話す人が外れて、出演者を控える・出す名前はそのまま', who(out) === `-/${akiCast}/アキ`, who(out));
  const back = E.moveLineToCut(out, c1, l1.id, c2, l1.start);
  check('元のカットへ戻すと、話す人に戻って、控えは消える（前とまったく同じセリフ）', J(lineOf(back)) === J(l1) && !('away' in lineOf(back)), who(back));
  const via = E.moveLineToCut(E.moveLineToCut(out, c1, l1.id, c3, 0.5), c3, l1.id, c2, l1.start);
  check('居ないカットを 2 つ回っても、戻れば話す人に戻る', who(E.moveLineToCut(out, c1, l1.id, c3, 0.5)) === `-/${akiCast}/アキ` && who(via) === `${aki}/-/アキ`, who(via));
  const h = E.moveLineToCut(S, c2, l2.id, c3, 0.5); check('その人の居るカットへ移した時は、控えない', lineOf(h, l2.id).actorId === S.cuts[2].items.find((i) => i.kind === 'actor')!.id && !('away' in lineOf(h, l2.id)));

  const nar = must(E.addLine(S, c1, 1, { text: 'むかしむかし' })); const nm = E.moveLineToCut(nar.p, c1, nar.id, c2, 0); const named = E.moveLineToCut(E.setLine(nar.p, c1, nar.id, { speaker: 'アキ' }), c1, nar.id, c2, 0);
  check('初めからナレーションのセリフには、人を付けない（名前だけ同じでも）', who(nm, nar.id) === '-/-/' && who(named, nar.id) === '-/-/アキ', `${who(nm, nar.id)}・${who(named, nar.id)}`);

  const other = must(E.addActor(out, c1, haruCast)); const put = must(E.addActor(other.p, c1, akiCast)); const twin = must(E.addActor(put.p, c1, akiCast));
  check('その人をカットに置くと、話す人に戻る・別の人を置いても戻らない', who(other.p) === `-/${akiCast}/アキ` && who(put.p) === `${put.id}/-/アキ`, `${who(other.p)}・${who(put.p)}`);
  check('もう 1 人置いても、話す人は替わらない', who(twin.p) === `${put.id}/-/アキ`);
  check('ほかのカットに置いた時は、控えのまま', who(must(E.addActor(out, c3, akiCast)).p) === `-/${akiCast}/アキ`);

  const none = E.setLine(out, c1, l1.id, { actorId: null }); check('ナレーションを選ぶと、控えは消える（元に戻せる 1 手になる）', none !== out && !('away' in lineOf(none)) && lineOf(none).actorId === null);
  const some = E.setLine(other.p, c1, l1.id, { actorId: other.id }); check('別の人を選ぶと、控えは消える', who(some) === `${other.id}/-/ハル`, who(some));
  const edited = E.setLine(out, c1, l1.id, { text: 'かえた文', volume: 0.5, speaker: 'あき' }); check('文・音量・名前を直しても、控えは残る', who(edited) === `-/${akiCast}/あき`, who(edited));
  const gone = E.removeCast(out, akiCast); check('出演者を消すと、控えも消える・出す名前は残る', who(gone) === '-/-/アキ', who(gone));
  check('別の出演者を消しても、控えは残る', who(E.removeCast(out, haruCast)) === `-/${akiCast}/アキ`);

  // ほかの、話す人が外れる道
  const cut = E.removeItem(S, c2, aki); const again = must(E.addActor(cut, c2, akiCast)); check('カットから人を消して、置き直した時も、話す人に戻る', who(cut) === `-/${akiCast}/アキ` && who(again.p) === `${again.id}/-/アキ` && lineOf(again.p, l2.id).actorId === haru, `${who(cut)}・${who(again.p)}`);
  const dup = must(E.duplicateCut(out, c1)); const copy = E.cutOf(dup.p, dup.id)!.lines.find((l) => l.text === l1.text)!; check('控えの在るカットを複製しても、控えは付いて行く', copy.away === akiCast && copy.actorId === null);
  const split = must(E.splitCut(out, c1, 0.4)); const later = E.cutOf(split.p, split.id)!.lines.find((l) => l.text === l1.text)!; check('分けたカットの後ろへ移ったセリフにも、控えは付いて行く', later.away === akiCast);
}

console.log(`\n${passes} passed, ${failures} failed`);
process.exit(failures ? 1 : 0);
