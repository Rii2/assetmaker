// Run with: node --experimental-strip-types --no-warnings tests/scene-lines.test.ts
// 11 動画の話す人とセリフ（docs/assetmaker/pro-contract.md §12.5〜12.8）の試験: 話す人の控え・台本から作り直す・声の重なり・名前を変える。
import * as E from '../src/scene/edit.ts';
import { sampleProject } from '../src/scene/sample.ts';
import { buildFromScript, parseScript } from '../src/scene/script.ts';
import type { Built, ScriptOptions } from '../src/scene/script.ts';
import type { ActorItem, Cut, Line, SceneProject } from '../src/scene/types.ts';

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

// ---- 2. 台本から作り直す（§12.6） ----
{
  const s = parseScript('アキ「おはよう」\nハル「おはようございます」'); const OPT: ScriptOptions = { unit: 'line', cast: { アキ: akiCast, ハル: haruCast }, look: 'subtitle', vertical: true, shots: true, replace: false };
  const blank = freeze({ ...E.newProject(), cast: S.cast, nextId: 100 }); const red = S.cast[1].character.skins.at(-1)!.id;
  const worn = (cuts: readonly Cut[]): string => [...new Set(cuts.flatMap((c) => c.items.map((i) => `${i.name}=${(i as ActorItem).skinId ?? '今'}`)))].join();
  const first = freeze(buildFromScript(blank, s, { ...OPT, skins: { ハル: red } }, 'c1')); check('（用意）1 度目: ハルだけ色違い', worn(first.p.cuts) === `アキ=今,ハル=${red}`, worn(first.p.cuts));
  const again = (o: Partial<ScriptOptions>, p = first.p): Built => buildFromScript(p, s, { ...OPT, ...o }, p.cuts[0].id);
  const all = again({ replace: true }); const more = again({});
  check('作り直しても・後ろに足しても、ハルは色違いのまま', worn(all.p.cuts) === `アキ=今,ハル=${red}` && worn(more.p.cuts.slice(first.p.cuts.length)) === `アキ=今,ハル=${red}`, `${worn(all.p.cuts)} / ${worn(more.p.cuts)}`);
  const lastCut = first.p.cuts.at(-1)!; const akiItem = lastCut.items.find((i) => i.name === 'アキ')!; const dressed = E.setItem(first.p, lastCut.id, akiItem.id, { skinId: red });
  check('最後に着ていた衣装を使う（手で替えた人も）', worn(again({ replace: true }, dressed).p.cuts) === `アキ=${red},ハル=${red}`, worn(again({ replace: true }, dressed).p.cuts));
  const lost = { ...first.p, cast: first.p.cast.map((m) => (m.id === haruCast ? { ...m, character: { ...m.character, skins: [] } } : m)) }; check('無くなった衣装なら、今の見た目', worn(again({ replace: true }, lost).p.cuts) === 'アキ=今,ハル=今');
  check('skins で渡した衣装が勝つ', worn(again({ replace: true, skins: { ハル: null } }).p.cuts) === 'アキ=今,ハル=今');

  // 頭の空のカット
  check('まっさらな作品なら、空の「カット 1」を残さない', first.p.cuts.length === 2 && first.p.cuts[0].lines[0]?.text === 'おはよう' && first.first === first.p.cuts[0].id && first.made === 2, first.p.cuts.map((c) => `${c.name}(${c.lines.length})`).join());
  check('置き換えても、背景の色は引き継ぐ', J(buildFromScript(E.setCut(blank, 'c1', { bg: { color: '#123456' } }), s, OPT, 'c1').p.cuts[0].bg) === J({ ...blank.cuts[0].bg, color: '#123456' }));
  const img = must(E.addImage(blank, { name: '絵', mime: 'image/png', bytes: new Uint8Array(4), width: 10, height: 10 })); const snd = must(E.addSound(blank, { name: '音', mime: 'audio/wav', bytes: new Uint8Array(4), duration: 1 }));
  const kept: [string, SceneProject][] = [
    ['人', must(E.addActor(blank, 'c1', akiCast)).p], ['絵', must(E.addImageItem(img.p, 'c1', img.id)).p], ['セリフ', must(E.addLine(blank, 'c1', 0, { text: '題' })).p], ['効果音', must(E.addClip(snd.p, 'c1', snd.id, 0)).p],
    ['背景の絵', E.setCut(img.p, 'c1', { bg: { kind: 'image', imageId: img.id } })], ['音楽', must(E.addClip(snd.p, null, snd.id, 0)).p], ['効果', must(E.addEffect(blank, 'c1', 0, 'rain')).p], ['揺れ', must(E.addShake(blank, 'c1', 0)).p], ['カメラの動き', E.applyCameraMove(blank, 'c1', 'zoom-in')], ['空のカット 2 つ', must(E.addCut(blank, 'c1')).p],
  ];
  const cutOff = kept.filter(([, p]) => { const b = buildFromScript(p, s, OPT, 'c1'); return b.made !== 2 || !p.cuts.every((c, i) => b.p.cuts[i] === c); }).map(([n]) => n); check(`何か入っているカットは消さない（${kept.map(([n]) => n).join('・')}）`, cutOff.length === 0, cutOff.join());
  const e = buildFromScript(blank, parseScript(''), OPT, 'c1'); check('カットを 1 つも作れなければ、空のカットもそのまま', e.p === blank && e.made === 0);

  // 出す名前
  const own = buildFromScript(blank, parseScript('ユイ「やあ」\nユイ（ふむ）\nだれかの声。\nケン「おう」'), { ...OPT, unit: 'scene', cast: { ユイ: akiCast, ケン: null } }, 'c1').p.cuts[0];
  check('自分のキャラを当てても、セリフの名前は台本に書いた名前・ナレーションは空', own.lines.map((l) => `${l.speaker}:${l.actorId ? '人' : '-'}`).join() === 'ユイ:人,ユイ:人,:-,ケン:-' && own.items[0].name === 'アキ', own.lines.map((l) => `${l.speaker}:${l.actorId ? '人' : '-'}`).join());
}

// ---- 4. 名前を変える（§12.8） ----
{
  let p = E.moveLineToCut(S, c2, l1.id, c1, 0.5); // アキのセリフを 1 つ、アキの居ないカットに（控え）
  const a = must(E.addLine(p, c2, 0, { text: 'アキの 2 つ目', actorId: aki })); const hand = must(E.addLine(a.p, c2, 1, { text: '手で書いた名前', actorId: aki })); const bare = must(E.addLine(hand.p, c2, 2, { text: '名前なし', actorId: aki })); const nar = must(E.addLine(bare.p, c2, 3, { text: '地の文' }));
  p = E.setLine(E.setLine(E.setLine(nar.p, c2, hand.id, { speaker: 'アキ（回想）' }), c2, bare.id, { speaker: '' }), c2, nar.id, { speaker: 'アキ' });
  const twin = must(E.addActor(p, c2, akiCast)); p = freeze(E.setItem(twin.p, c2, twin.id, { name: 'アキの影' }));
  const q = E.renameCast(p, akiCast, 'ユイ'); const said = (id: string): string => lineOf(q, id).speaker; const item = (id: string): string => q.cuts[1].items.find((i) => i.id === id)!.name;
  check('出演者の名前を変えると、置いた人と、その人のセリフの名前も変わる（居ないカットへ移したセリフも）', q.cast[0].name === 'ユイ' && item(aki) === 'ユイ' && said(a.id) === 'ユイ' && said(l1.id) === 'ユイ', `${item(aki)}・${said(a.id)}・${said(l1.id)}`);
  check('手で書き替えた名前・空の名前・ナレーション・ほかの人は、そのまま', item(twin.id) === 'アキの影' && said(hand.id) === 'アキ（回想）' && said(bare.id) === '' && said(nar.id) === 'アキ' && item(haru) === 'ハル' && said(l2.id) === 'ハル');
  check('名前のほかは変わらない・関係の無いカットは同じ物', J({ ...q, cast: 0, cuts: q.cuts.map((c) => ({ ...c, items: c.items.map((i) => ({ ...i, name: '' })), lines: c.lines.map((l) => ({ ...l, speaker: '' })) })) }) === J({ ...p, cast: 0, cuts: p.cuts.map((c) => ({ ...c, items: c.items.map((i) => ({ ...i, name: '' })), lines: c.lines.map((l) => ({ ...l, speaker: '' })) })) }) && q.cuts[2] === p.cuts[2]);
  check('同じ名前・空の名前・居ない人なら、同じ作品のまま', E.renameCast(p, akiCast, 'アキ') === p && E.renameCast(p, akiCast, ' ') === p && E.renameCast(p, 'zz', 'x') === p);
  // 台本の名前のまま話している人は、キャラの名前を変えても、台本の名前
  const own = buildFromScript(S, parseScript('先輩「やあ」'), { unit: 'line', cast: { 先輩: akiCast }, look: 'subtitle', vertical: true, shots: true, replace: true }, c1).p; const r = E.renameCast(own, akiCast, 'ユイ').cuts[0]; check('台本に書いた名前は、キャラの名前を変えても残る', r.lines[0].speaker === '先輩' && r.items[0].name === 'ユイ', `${r.lines[0].speaker}・${r.items[0].name}`);
}

console.log(`\n${passes} passed, ${failures} failed`);
process.exit(failures ? 1 : 0);
