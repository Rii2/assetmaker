// Run with: node --experimental-strip-types --no-warnings tests/scene-lines.test.ts
// 11 動画の話す人とセリフ（docs/assetmaker/pro-contract.md §12.5〜12.8）の試験: 話す人の控え・台本から作り直す・声の重なり・名前を変える。
import * as E from '../src/scene/edit.ts';
import { addMarker, setBeat } from '../src/scene/markers.ts';
import { addMannequin, sampleProject } from '../src/scene/sample.ts';
import { buildFromScript, dollLook, parseScript } from '../src/scene/script.ts';
import type { Built, ScriptOptions } from '../src/scene/script.ts';
import { CUT_MAX, SCENE_MAX_SECONDS } from '../src/scene/types.ts';
import type { ActorItem, Cut, Line, SceneProject } from '../src/scene/types.ts';
import { idleLabels } from '../src/scene/ui-tl-model.ts';
import { sampleCamera } from '../src/scene/view.ts';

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
  const nameless = E.setLine(out, c1, l1.id, { speaker: '' }); check('名前を消してあっても、ナレーションを選ぶと控えは消える', who(E.setLine(nameless, c1, l1.id, { actorId: null })) === '-/-/' && who(nameless) === `-/${akiCast}/`);
  const some = E.setLine(other.p, c1, l1.id, { actorId: other.id }); check('別の人を選ぶと、控えは消える', who(some) === `${other.id}/-/ハル`, who(some));
  const edited = E.setLine(out, c1, l1.id, { text: 'かえた文', volume: 0.5, speaker: 'あき' }); check('文・音量・名前を直しても、控えは残る', who(edited) === `-/${akiCast}/あき`, who(edited));
  const gone = E.removeCast(out, akiCast); check('出演者を消すと、控えも消える・出す名前は残る', who(gone) === '-/-/アキ', who(gone));
  check('別の出演者を消しても、控えは残る', who(E.removeCast(out, haruCast)) === `-/${akiCast}/アキ`);

  // ほかの、話す人が外れる道
  const cut = E.removeItem(S, c2, aki); const again = must(E.addActor(cut, c2, akiCast)); check('カットから人を消して、置き直した時も、話す人に戻る', who(cut) === `-/${akiCast}/アキ` && who(again.p) === `${again.id}/-/アキ` && lineOf(again.p, l2.id).actorId === haru, `${who(cut)}・${who(again.p)}`);
  check('人を消した時の知らせ: 話すセリフの数と、戻し方', E.leftText(S, c2, aki) === '「アキ」のセリフ 1 個は残ります。「アキ」を置くと、また話します' && E.leftText(must(E.addLine(S, c2, 1, { text: 'もう 1 つ', actorId: aki })).p, c2, aki).includes('セリフ 2 個'), E.leftText(S, c2, aki));
  const pic = must(E.addImage(S, { name: '木', mime: 'image/png', bytes: new Uint8Array(4), width: 10, height: 10 })); const tree = must(E.addImageItem(pic.p, c2, pic.id)); check('話すセリフの無い人・絵・無い物を消した時は、何も言わない', E.leftText(must(E.addActor(S, c1, akiCast)).p, c1, must(E.addActor(S, c1, akiCast)).id) === '' && E.leftText(tree.p, c2, tree.id) === '' && E.leftText(S, c2, 'zz') === '');
  // 人の居ないカットの、タイムラインの行の見出し
  const lone = must(E.addImageItem(pic.p, c1, pic.id)).p; check('人の居ないカットを開いている間は、行の見出しに、ほかのカットの名前を借りる', idleLabels(S, c1).join() === 'アキ,ハル' && idleLabels(lone, c1).join() === 'アキ,ハル', `${idleLabels(S, c1).join()} / ${idleLabels(lone, c1).join()}`);
  check('人の居るカットでは借りない・どこにも何も無い作品では「キャラと絵」', idleLabels(S, c2).length === 0 && idleLabels(S, c3).length === 0 && idleLabels(E.newProject(), 'c1').join() === 'キャラと絵');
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

  // 後から足した人形
  const join = (p: SceneProject, w: string): SceneProject => { const r = must(addMannequin(p, w)); return freeze(buildFromScript(r.p, parseScript(`${w}「やあ」`), { ...OPT, cast: { [w]: r.id }, skins: { [w]: dollLook(r.p, r.id) } }, r.p.cuts[0].id).p); };
  const one = join(E.newProject(), 'イ'); const two = join(one, 'ロ'); const four = join(join(two, 'ハ'), 'ニ'); const alt = four.cast[0].character.skins.at(-1)!.id; const last = (p: SceneProject): string => worn(p.cuts.slice(-1));
  check('人形を 1 人ずつ後から足しても、1 人おきに色違い', worn(four.cuts) === `イ=今,ロ=${alt},ハ=今,ニ=${alt}`, worn(four.cuts));
  check('残った 1 人が色違いなら、足した人は取り込んだ見た目', last(join(E.removeCast(two, two.cast[0].id), 'ハ')) === 'ハ=今' && last(join(E.removeCast(two, two.cast[1].id), 'ハ')) === `ハ=${alt}`);
  const mine = freeze({ ...one, cast: one.cast.map((m) => ({ ...m, character: { ...m.character, name: '自分のキャラ' } })) }); check('自分のキャラクターは、数に入れない', last(join(mine, 'ロ')) === 'ロ=今', last(join(mine, 'ロ')));
  let many = E.newProject(); const given = new Map<string, string | null>(); for (const w of ['イ', 'ロ', 'ハ']) { const r = must(addMannequin(many, w)); given.set(r.id, dollLook(r.p, r.id, given)); many = r.p; } check('一度に 3 人足した時は、今までどおり 2 人目だけ色違い', J([...given.values()]) === J([null, alt, null]));

  // 作り直したカットの名前
  const names = (b: Built): string => b.p.cuts.map((c) => c.name).join(); const mixed = parseScript('アキ「いち」\n# 夜の道\nハル「に」\n---\nアキ「さん」');
  check('作り直したカットの名前は「カット 1」から・題の在る場面は題', names(all) === 'カット 1,カット 2' && names(buildFromScript(S, mixed, { ...OPT, unit: 'scene', replace: true }, c1)) === 'カット 1,夜の道,カット 3', `${names(all)} / ${names(buildFromScript(S, mixed, { ...OPT, unit: 'scene', replace: true }, c1))}`);
  check('後ろに足す時の番号は、続きから', names(more) === 'カット 1,カット 2,カット 3,カット 4', names(more));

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

// 話す人にしない見出し（§12.6 の最後）
{
  const read = (src: string, cast: string[] = []): string => { const s = parseScript(src, cast); return `${s.people.join('・')}/${s.notes}/${s.scenes.flatMap((x) => x.lines.map((l) => `${l.who}:${l.text}`)).join('|')}`; };
  const bad = (xs: readonly (readonly [string, string, string[]?])[]): string => xs.filter(([src, want, cast]) => read(src, cast) !== want).map(([src, , cast]) => `${src.replace(/\n/g, '⏎')} → ${read(src, cast)}`).join(' ／ ');
  const na = bad(['NA', 'Ｎａ', 'ＮＡ', 'na'].flatMap((n) => [[`${n}：ある日。`, '/0/:ある日。'], [`${n}: ある日。`, '/0/:ある日。'], [`${n}「ある日。」`, '/0/:ある日。'], [`${n}（静かに）：「ある日。」`, '/0/:ある日。'], [`${n}：彼は「はい」と言った。`, '/0/:彼は「はい」と言った。']] as const));
  check('NA はナレーション（全角・小文字・かぎかっこ・文の中のかぎかっこ）', na === '', na);
  const cue = bad(['SE', 'ＳＥ', 'se', 'BGM', 'ＢＧＭ', '効果音', '音', '音楽'].flatMap((n) => [`${n}：ドアの音`, `${n}: ドアの音`, `${n}「ドアの音」`, `${n}：「ドアの\n音」`, `${n}（遠くで）：ドアの音`, `${n}：チャイム「キンコン」`, `${n}：7:30 の時報`, `${n}：`].map((x) => [`アキ「やあ」\n${x}\nハル：うん`, 'アキ・ハル/1/アキ:やあ|ハル:うん'] as const)));
  check('SE・BGM・効果音・音・音楽は、話す人にせず、ト書きと同じに数える', cue === '', cue);
  const near = bad(['SE', 'ＳＥ', 'se', 'BGM', '効果音', '音楽'].flatMap((n) => [`${n}（ドアの音）`, `${n} ドアの音`, `${n}　ドアの音`, `${n}1：ドアの音`, `${n}２: ドアの音`, `${n} 1：ドアの音`, `${n}①「ドアの\n音」`, `${n}1（ドアの音）`, `${n}1 ドアの音`, `${n} ドア「バタ\nン」`, `${n} ドア。「バタ\nン」`, `${n}（遠くで）「ドアの\n音」`, `${n}1：ドア「バタン」と鳴る`, `${n} ドア：「バタン」と鳴る`].map((x) => [`アキ「やあ」\n${x}\nハル：うん`, 'アキ・ハル/1/アキ:やあ|ハル:うん'] as const)));
  check('見出しの後ろが、かっこ・空白・番号でも、音の指示', near === '', near);
  const prose = bad([...['音がする', '音 がする', '音（ドア）', '音楽が好き', 'BGMの話', 'SE', 'BGM2曲目が好き'].map((x) => [x, `/0/:${x}`] as const), ['SEさん「やあ」\nSEND：はい', 'SEさん・SEND/0/SEさん:やあ|SEND:はい'], ['音1：やあ', '音1/0/音1:やあ']]);
  check('音の指示に似た地の文と名前は、今までどおり', prose === '', prose);
  const own = bad([['SE（やあ）\nSE どうも', 'SE/0/SE:やあ|:SE どうも', ['SE']], ['SE1：やあ\nSE1（ふむ）\nSE2：ドアの音', 'SE1/1/SE1:やあ|SE1:ふむ', ['SE1']], ['SE「やあ」\nBGM：どうも', 'SE・BGM/0/SE:やあ|BGM:どうも', ['SE', 'BGM']], ['音：やあ\nNA「はい」', '音・NA/0/音:やあ|NA:はい', ['音', 'NA']], ['SE：ドアの音\nアキ：うん', 'アキ/1/アキ:うん', ['アキ']]]);
  check('出演者にその名前の人が居る時は、その人のセリフ', own === '', own);
  const kept = bad([['音羽「やあ」\nオト：はい\nセナ「うん」\nナ：え\n効果音係「どうぞ」\nBGM係：はい\n音楽家：ええ', '音羽・オト・セナ・ナ・効果音係・BGM係・音楽家/0/音羽:やあ|オト:はい|セナ:うん|ナ:え|効果音係:どうぞ|BGM係:はい|音楽家:ええ'], ['10:30 に着く', '/0/:10:30 に着く'], ['https://example.com/', '/0/:https://example.com/'], ['音がした。', '/0/:音がした。'], ['（ト書き）\nナレーション：え', '/1/:え']]);
  check('言葉の一部が同じ名前・時刻・URL・ふつうの文は、今までどおり', kept === '', kept);
  const he = '彼は「はい」と言った。'; const colon = bad([[`アキ：${he}`, `アキ/0/アキ:${he}`], [`アキ: ${he}`, `アキ/0/アキ:${he}`], ['アキ：彼は『はい』と', 'アキ/0/アキ:彼は『はい』と'], [`アキ（小声）：${he}`, `アキ/0/アキ:${he}`], [`山田 太郎：${he}`, `山田太郎/0/山田太郎:${he}`], [`ナレーション：${he}`, `/0/:${he}`], [`N：${he}`, `/0/:${he}`], ['アキ：10:30 に「駅」で', 'アキ/0/アキ:10:30 に「駅」で'], ['アキ：「はい」と言った。', 'アキ/0/アキ:「はい」と言った。'], ['アキ：「はい」「いいえ」', 'アキ/0/アキ:「はい」「いいえ」']]);
  check('「名前：」が、初めのかぎかっこより前に在れば、「：」の後ろは全部その人のセリフ', colon === '', colon);
  const quote = bad([['アキ：「はい」', 'アキ/0/アキ:はい'], ['アキ：「はい」。', 'アキ/0/アキ:はい'], ['アキ：「はい」（笑う）', 'アキ/0/アキ:はい'], ['アキ：（小声で）「はい」', 'アキ/0/アキ:はい'], ['アキ：「彼は「はい」と言った」', 'アキ/0/アキ:彼は「はい」と言った'], ['アキ：「あの\nさ」\nハル：うん', 'アキ・ハル/0/アキ:あの\nさ|ハル:うん'], ['アキ「あの\nさ」', 'アキ/0/アキ:あの\nさ'], ['アキ「はい」と言った。', 'アキ/0/アキ:はい|:と言った。'], ['アキ「時間：7時」', 'アキ/0/アキ:時間：7時'], ['「行こう：今」と言った。', '/0/:「行こう：今」と言った。'], ['https://example.com/「x」', '/0/:https://example.com/「x」'], ['SE: 「ドン」と鳴る\nアキ：うん', 'アキ/1/アキ:うん']]);
  check('「名前：「…」」・次の行へ続くセリフ・かぎかっこの中の「：」は、今までどおり', quote === '', quote);
  const b = buildFromScript(freeze(E.newProject()), parseScript('NA：朝。\nSE：ドアの音\nBGM：曲'), { unit: 'line', cast: {}, look: 'subtitle', vertical: true, shots: true, replace: false }, 'c1'); check('カットになるのは、NA だけ', b.made === 1 && b.p.cuts.length === 1 && b.p.cuts[0].lines[0].speaker === '' && b.p.cuts[0].items.length === 0);
}

// ---- 3. 声の重なり（§12.7） ----
{
  /** [始まり, 声の長さ（0 = 声なし・文の長さは 1 秒）] のセリフだけのカット c1（長さ sec）。 */
  const talk = (xs: readonly (readonly [number, number])[], sec: number, base = E.newProject()): { p: SceneProject; ids: string[] } => {
    let p = E.setCutDuration(base, 'c1', CUT_MAX); const ids: string[] = [];
    for (const [t, d] of xs) {
      const r = must(E.addLine(p, 'c1', t, { text: `セリフ ${ids.length}` })); ids.push(r.id);
      p = d ? E.setLineVoice(r.p, 'c1', r.id, { mime: 'audio/wav', bytes: new Uint8Array(4), duration: d, mouth: [{ t: 0, tag: 'closed' }, { t: d / 2, tag: 'open' }] }) : E.setLine(r.p, 'c1', r.id, { duration: 1 });
    }
    return { p: freeze(E.setCutDuration(p, 'c1', sec)), ids };
  };
  const starts = (p: SceneProject, ids: readonly string[]): string => ids.map((id) => Math.round(lineOf(p, id).start * 1000) / 1000).join();
  const fits = (p: SceneProject): boolean => p.cuts[0].lines.every((l) => l.start + l.duration <= p.cuts[0].duration + 1e-6);

  // 報告の形: 1 つ目と 2 つ目・3 つ目と 4 つ目が重なる（声の後ろに、字幕の 0.25 秒が付く）
  const a = talk([[0.4, 5.75], [4.4, 2], [8, 5], [11, 2]], 14); const r = E.pushLines(a.p, 'c1');
  check('重なりを数える（カットごと・全部）', E.overlaps(a.p, 'c1') === 2 && E.overlaps(a.p) === 2 && E.overlaps(r.p) === 0 && E.overlaps(a.p, 'zz') === 0);
  check('後ろへずらす: 重なったセリフから後ろを、間 0.15 秒以上空けて・重なっていない頭のセリフは動かない', starts(r.p, a.ids) === '0.4,6.567,10.167,15.567' && r.moved === 3 && r.left === 0, `${starts(r.p, a.ids)}・${r.moved} 個`);
  check('後ろのセリフとの間は保つ（2 つ目と 3 つ目は 3.6 秒のまま）', Math.abs(lineOf(r.p, a.ids[2]).start - lineOf(r.p, a.ids[1]).start - 3.6) < 1e-6);
  check('カットが足りなければ伸ばす・足りていれば変えない', fits(r.p) && r.p.cuts[0].duration > 17.8 && r.p.cuts[0].duration < 18.2 && E.pushLines(E.setCutDuration(a.p, 'c1', 40), 'c1').p.cuts[0].duration === 40, `${r.p.cuts[0].duration} 秒`);
  check('時刻と、カットの長さのほかは変わらない（声・口・長さ・字幕）', J(a.ids.map((id) => ({ ...lineOf(r.p, id), start: 0 }))) === J(a.ids.map((id) => ({ ...lineOf(a.p, id), start: 0 }))) && r.p.sounds === a.p.sounds && J({ ...r.p.cuts[0], duration: 0, lines: 0 }) === J({ ...a.p.cuts[0], duration: 0, lines: 0 }));
  const early = talk([[0, 2], [1, 20], [22, 1], [22.5, 0.5]], 24); const er = E.pushLines(early.p, 'c1').p; check('伸ばすのは、ずらしたセリフが入る所まで（伸ばしすぎない）', fits(er) && er.cuts[0].duration < Math.max(...er.cuts[0].lines.map((l) => l.start + l.duration)) + 0.3, `${starts(er, early.ids)}・${er.cuts[0].duration} 秒`);
  const twice = E.pushLines(r.p, 'c1'); check('もう一度押しても、何も変わらない（同じ作品のまま）', twice.p === r.p && twice.moved === 0 && twice.left === 0);
  const calm = talk([[0, 1], [1.5, 1], [5, 0]], 7).p; check('重なっていないカット・無いカットなら、同じ作品のまま', E.overlaps(calm) === 0 && E.pushLines(calm, 'c1').p === calm && E.pushLines(a.p, 'zz').p === a.p);

  const quiet = talk([[0, 0], [0.5, 0], [0.8, 2], [1, 0]], 5); const qr = E.pushLines(quiet.p, 'c1'); check('声の無いセリフどうしの重なりは、数えない・ずらさない。声が次の声の無いセリフに重なれば、ずらす', E.overlaps(quiet.p) === 1 && starts(qr.p, quiet.ids) === '0,0.5,0.8,3.2', starts(qr.p, quiet.ids));
  const nest = talk([[0, 8], [1, 1], [3, 1], [3, 1]], 9); const nr = E.pushLines(nest.p, 'c1'); check('長い声の中に 3 つ入っていても・同じ時刻に始まっていても、順に並ぶ', nr.left === 0 && nr.moved === 3 && E.overlaps(nr.p) === 0 && fits(nr.p), starts(nr.p, nest.ids));

  const pair = talk([[0, 5], [4, 0], [4, 4], [4.5, 4]], 10); const pr = E.pushLines(pair.p, 'c1'); check('同じ時刻に始まる 2 つ（声なしと声あり）が、ずらしても入れ替わらない・1 回で重なりが無くなる', pr.left === 0 && pr.p.cuts[0].lines.map((l) => l.id).join() === pair.ids.join() && E.pushLines(pr.p, 'c1').p === pr.p, `残り ${pr.left}・${starts(pr.p, pair.ids)}`);

  // 字幕の長さだけを手で変えたセリフ: 声が鳴っている所で見る
  const long = talk([[0, 1], [2, 1]], 6); const wide = E.setLine(long.p, 'c1', long.ids[0], { duration: 4 }); check('字幕だけを長く出しているセリフは、声の重なりに数えない', E.overlaps(wide) === 0 && E.pushLines(wide, 'c1').p === wide);
  const over = talk([[0, 3], [2, 1]], 6); const thin = E.setLine(over.p, 'c1', over.ids[0], { duration: 1 }); check('字幕だけを短くしても、声が鳴っていれば重なり', E.overlaps(thin) === 1 && lineOf(E.pushLines(thin, 'c1').p, over.ids[1]).start >= 3.15 - 1e-6);

  // 伸ばせない時
  const full = talk([[0, 60], [50, 30], [100, 15]], CUT_MAX); const f = E.pushLines(full.p, 'c1');
  check(`1 つのカットの上限（${CUT_MAX} 秒）: 入る所までずらして、残りを数える`, f.p.cuts[0].duration === CUT_MAX && f.moved === 2 && f.left === 1 && fits(f.p) && lineOf(f.p, full.ids[2]).start + lineOf(f.p, full.ids[2]).duration > CUT_MAX - 0.1 && Math.abs(lineOf(f.p, full.ids[2]).start - lineOf(f.p, full.ids[1]).start - 50) < 1e-6, `${starts(f.p, full.ids)}・残り ${f.left}`);
  const stuck = E.pushLines(f.p, 'c1'); check('もうずらせない時は、同じ作品のまま・残りの数だけ返す', stuck.p === f.p && stuck.moved === 0 && stuck.left === 1);
  let long2 = E.newProject(); while (long2.cuts.reduce((n, c) => n + c.duration, 0) < SCENE_MAX_SECONDS - CUT_MAX) { const x = must(E.addCut(long2, null)); long2 = E.setCutDuration(x.p, x.id, CUT_MAX); }
  const rest = SCENE_MAX_SECONDS - long2.cuts.reduce((n, c) => n + c.duration, 0) + long2.cuts[0].duration; const tight = talk([[0, 5], [2, 1]], 6, { ...long2, cuts: long2.cuts.map((c, i) => (i === 1 ? { ...c, duration: Math.min(CUT_MAX, c.duration) } : c)) });
  const packed = freeze({ ...tight.p, cuts: [...tight.p.cuts, ...Array.from({ length: Math.ceil(rest / CUT_MAX) }, (_, i) => ({ ...must(E.addCut(E.newProject(), null)).p.cuts[1], id: `z${i}`, duration: Math.min(CUT_MAX, rest - 6 - i * CUT_MAX) }))].filter((c) => c.duration > 0) }); const t = E.pushLines(packed, 'c1');
  check('全体の長さがいっぱい: カットは伸びず、縮みもせず、入る所まで', Math.abs(packed.cuts.reduce((n, c) => n + c.duration, 0) - SCENE_MAX_SECONDS) < 1e-6 && t.p.cuts[0].duration === 6 && t.left === 1 && fits(t.p) && t.moved === 1, `${starts(t.p, tight.ids)}・${t.p.cuts[0].duration} 秒`);

  // 「話す人に寄ったり引いたりする」のカメラ
  const script = parseScript('アキ「いち」\nハル「に」\nアキ「さん」\nハル「よん」\nハル「ご」\nアキ「ろく」'); const film = (fps: number, secs: readonly number[]): SceneProject => {
    let q = buildFromScript(E.setProject({ ...E.newProject(), cast: S.cast, nextId: 100 }, { fps }), script, { unit: 'scene', cast: { アキ: akiCast, ハル: haruCast }, look: 'subtitle', vertical: true, shots: true, replace: false }, 'c1').p; const id = q.cuts[0].id;
    q.cuts[0].lines.forEach((l, i) => { if (secs[i]) q = E.setLineVoice(q, id, l.id, { mime: 'audio/wav', bytes: new Uint8Array(4), duration: secs[i], mouth: [] }); }); return freeze(q);
  };
  /** セリフの間（頭・真ん中・次のセリフの寄りの前）に映っている構図。 */
  const views = (p: SceneProject): string => { const c = p.cuts[0]; const ls = [...c.lines].sort((x, y) => x.start - y.start); return ls.map((l, i) => { const end = Math.min(l.start + l.duration, i + 1 < ls.length ? ls[i + 1].start - 0.2 : Infinity); return [...new Set([l.start, (l.start + end) / 2, end].map((t) => { const v = sampleCamera(c.camera, t); return `${v.x.toFixed(2)}×${v.zoom}`; }))].join('→'); }).join(); };
  const off = [12, 24, 30, 60].filter((fps) => { const m = film(fps, [3, 4, 0, 3, 5]); const n = E.pushLines(m, m.cuts[0].id); return n.moved < 3 || n.left > 0 || views(n.p) !== views(film(fps, [])) || new Set(views(n.p).split(',')).size < 3 || n.p.cuts[0].camera.length !== m.cuts[0].camera.length || n.p.cuts[0].camera.some((k, i) => k.t !== E.snapSec(k.t, n.p.fps) || k.ease !== m.cuts[0].camera[i].ease); });
  check('ずらした後も、カメラは話している人に合う（どのコマ数でも・キーの数と動き方は同じ）', off.length === 0, off.join() || views(film(30, [])));
  const m0 = film(30, [3, 4, 0, 3, 5]); const cid = m0.cuts[0].id; const keysOf = (p: SceneProject): string => p.cuts[0].camera.map((k) => `${Math.round(k.t * 30)}${k.zoom === 2 ? '*' : ''}`).join(); const l3 = m0.cuts[0].lines[2];
  const byHand = freeze([0.8, l3.start + 0.3, l3.start - 0.3].reduce((p, t) => E.camera(p, cid, t, { zoom: 2 }, true), m0)); const hp = E.pushLines(byHand, cid).p; const hands = (p: SceneProject): string => p.cuts[0].camera.filter((k) => k.zoom === 2).map((k) => k.t).join();
  check('手で別の時刻に置いたカメラのキーは動かない・頭のキーも', hands(hp) === hands(byHand) && hands(hp).split(',').length === 3 && hp.cuts[0].camera[0] === byHand.cuts[0].camera[0], `${keysOf(byHand)} → ${keysOf(hp)}`);
  const starts3 = E.camera(m0, cid, l3.start, { zoom: 2 }, true); const sp = E.pushLines(starts3, cid).p; check('話し始めと同じコマに置いたキーは、セリフと一緒に動く', hands(sp) === String(lineOf(sp, l3.id).start) && lineOf(sp, l3.id).start > l3.start, hands(sp));
  const land = lineOf(hp, l3.id).start - 0.1; const met = E.camera(m0, cid, land, { zoom: 2 }, true); const mp = E.pushLines(met, cid).p; check('動かした先に手のキーが在れば、手のキーが残る（同じ時刻に 2 つ置かない）', hands(mp) === hands(met) && new Set(mp.cuts[0].camera.map((k) => k.t)).size === mp.cuts[0].camera.length, keysOf(mp));
  check('カメラのほかは、キーの無いカットと同じにずれる', J(E.pushLines(m0, cid).p.cuts[0].lines) === J(E.pushLines({ ...m0, cuts: [{ ...m0.cuts[0], camera: [m0.cuts[0].camera[0]] }] }, cid).p.cuts[0].lines));

  // 手で決めた口・拍・目印・ほかのカット
  const hand = E.setLineMouth(a.p, 'c1', a.ids[1], [{ t: 0, tag: 'closed' }, { t: 0.7, tag: 'open', shape: 'a' }], true); const hr = lineOf(E.pushLines(hand, 'c1').p, a.ids[1]); check('手で決めた口は、そのまま付いて行く（セリフの頭からの時刻）', hr.mouthByHand === true && J(hr.mouth) === J(lineOf(hand, a.ids[1]).mouth) && hr.start > 6);
  const beat = must(E.addCut(must(addMarker(setBeat(a.p, { bpm: 90, offset: 0.2 }), 5)).p, null)); const br = E.pushLines(beat.p, 'c1').p; check('拍と目印は、全体の時刻のまま・ほかのカットは同じ物', J([br.beat, br.markers]) === J([beat.p.beat, beat.p.markers]) && br.cuts[1] === beat.p.cuts[1] && starts(br, a.ids) === starts(r.p, a.ids));
  const both = talk([[0, 3], [1, 1]], 5); const two = { ...both.p, cuts: [...both.p.cuts, { ...both.p.cuts[0], id: 'c9', lines: both.p.cuts[0].lines.map((l) => ({ ...l, id: `${l.id}x` })) }] }; check('ずらすのは、言われたカットだけ', E.overlaps(two) === 2 && E.overlaps(E.pushLines(two, 'c1').p) === 1 && E.overlaps(E.pushLines(two, 'c1').p, 'c9') === 1);
  const bad = [12, 24, 25, 30, 60].filter((fps) => { const x = E.setProject(a.p, { fps }); const y = E.pushLines(x, 'c1'); const ls = y.p.cuts[0].lines; return y.left > 0 || !fits(y.p) || ls.some((l, i) => i > 0 && l.start - ls[i - 1].start - ls[i - 1].duration < 0.1) || E.pushLines(y.p, 'c1').p !== y.p; }); check('どのコマ数でも、重なりが残らない', bad.length === 0, bad.join());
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
