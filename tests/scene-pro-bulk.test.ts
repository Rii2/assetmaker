// Run with: node --experimental-strip-types --no-warnings tests/scene-pro-bulk.test.ts
// 11 動画の目印と拍・タイムラインの吸着・収録した声をまとめて割り当てる計算（docs/assetmaker/pro-contract.md §7.4・§7.5）の試験。
import * as E from '../src/scene/edit.ts';
import * as K from '../src/scene/markers.ts';
import { buildRows, snapTargets, snapTo } from '../src/scene/timeline-model.ts';
import { layoutOf } from '../src/scene/timeline.ts';
import { sampleProject } from '../src/scene/sample.ts';
import { CUT_MAX, SCENE_MAX_MARKERS, SCENE_MAX_SECONDS, SCENE_NAME_MAX } from '../src/scene/types.ts';
import type { SceneProject } from '../src/scene/types.ts';
import { matchRecordings, matchSpans } from '../src/scene/voices-bulk.ts';

let passes = 0;
let failures = 0;
function check(name: string, ok: boolean, detail = ''): void {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
  if (ok) passes++; else failures++;
}
const must = (r: E.Added): { p: SceneProject; id: string } => { if (r.id === null) throw new Error('足せませんでした'); return { p: r.p, id: r.id }; };
const round = (xs: readonly number[]): string => xs.map((x) => Math.round(x * 1000) / 1000).join();
const S = sampleProject(); const [c1, c2, c3] = S.cuts.map((c) => c.id); const seconds = layoutOf(S).seconds;
const marks = (p: SceneProject): string => (p.markers ?? []).map((m) => `${m.name}@${Math.round(m.t * 1000) / 1000}`).join();

// ---- 目印 ----
{
  const a = must(K.addMarker(S, 3.01)); const b = must(K.addMarker(a.p, 1, ' サビ\n前 ')); const c = must(K.addMarker(b.p, 2));
  check('目印: コマの頭に打つ・時刻の順に並ぶ・名前が無ければ番号', marks(c.p) === 'サビ 前@1,目印 3@2,目印 1@3', marks(c.p));
  const again = K.addMarker(c.p, 3, '別名'); check('目印: もう打ってある所なら、その目印を返す（作品はそのまま）', again.id === a.id && again.p === c.p);
  check('目印: 作品の外の時刻は、頭と終わりに収める', marks(K.addMarker(S, -5).p) === '目印 1@0' && marks(K.addMarker(S, 9999).p) === `目印 1@${Math.round(seconds * 1000) / 1000}` && marks(K.addMarker(S, Number.NaN).p) === '目印 1@0');
  check('目印: 動かす（並び直る）・別の目印の上には動かさない・動かなければそのまま', marks(K.moveMarker(c.p, a.id, 0.5)) === '目印 1@0.5,サビ 前@1,目印 3@2' && K.moveMarker(c.p, a.id, 1) === c.p && K.moveMarker(c.p, a.id, 3.001) === c.p && K.moveMarker(c.p, 'p999', 1) === c.p);
  check('目印: 名前を直す（空なら元のまま・長すぎれば切る）', marks(K.renameMarker(c.p, a.id, '落ち')) === 'サビ 前@1,目印 3@2,落ち@3' && K.renameMarker(c.p, a.id, ' ') === c.p && K.renameMarker(c.p, 'p999', 'x') === c.p && [...K.renameMarker(c.p, a.id, 'あ'.repeat(90)).markers![2].name].length === SCENE_NAME_MAX);
  const none = K.removeMarker(K.removeMarker(K.removeMarker(c.p, a.id), b.id), c.id);
  check('目印: 消す・最後の 1 つで項目ごと無くなる', !('markers' in none) && K.removeMarker(c.p, 'p999') === c.p && marks(K.removeMarker(c.p, b.id)) === '目印 3@2,目印 1@3');
  let full = S; for (let i = 0; i < SCENE_MAX_MARKERS; i++) full = must(K.addMarker(full, i / 30)).p;
  check(`目印: ${SCENE_MAX_MARKERS} 個まで`, full.markers!.length === SCENE_MAX_MARKERS && K.addMarker(full, seconds).id === null && K.addMarker(full, seconds).p === full && K.addMarker(full, 1).id !== null);
  check('目印: 元の作品を書き換えない', !('markers' in S) && marks(a.p) === '目印 1@3');

  const p = K.setBeat(c.p, { bpm: 100, offset: 0.5 });
  const cuts: [string, SceneProject][] = [['足す', must(E.addCut(p, c1)).p], ['消す', E.removeCut(p, c1)], ['長くする', E.setCutDuration(p, c1, 9)], ['短くする', E.setCutDuration(p, c1, 0.5)], ['並べ替える', E.moveCut(p, c3, 0)], ['複製', must(E.duplicateCut(p, c2)).p], ['分ける', must(E.splitCut(p, c2, 1)).p], ['中身に合わせる', E.fitCut(E.setCutDuration(p, c2, 30), c2)]];
  const moved = cuts.filter(([, q]) => q === p || marks(q) !== marks(p) || JSON.stringify(q.beat) !== JSON.stringify(p.beat)).map(([n]) => n);
  check(`目印と拍: カットの長さや並びを変えても、全体の時刻のまま（${cuts.map(([n]) => n).join('・')}）`, moved.length === 0, moved.join());
}

// ---- 拍 ----
{
  const beat = { bpm: 120, offset: 0.25, beats: 4 };
  check('拍: 範囲の中の拍だけ・両端を含む・最初の拍より前には無い', round(K.beatTimes(beat, 0, 2)) === '0.25,0.75,1.25,1.75' && round(K.beatTimes(beat, 0.75, 1.75)) === '0.75,1.25,1.75' && round(K.beatTimes(beat, 0.76, 1.7)) === '1.25' && K.beatTimes(beat, 2, 1).length === 0 && round(K.barTimes(beat, 0, 7)) === '0.25,2.25,4.25,6.25', round(K.beatTimes(beat, 0, 2)));
  const long = K.beatTimes({ bpm: 128, offset: 0.1, beats: 4 }, 0, SCENE_MAX_SECONDS);
  check('拍: いちばん長い作品の終わりでも、ずれない', long.length === 1280 && Math.abs(long[1279] - (0.1 + (1279 * 60) / 128)) < 1e-9 && K.beatTimes({ bpm: 300, offset: 0, beats: 4 }, 0, 1e12).length === SCENE_MAX_SECONDS * 5 + 1, `${long.length} 拍・最後 ${long[long.length - 1].toFixed(6)} 秒`);
  check('拍: 正していない拍（0 以下の速さや拍子）を渡しても、空で終わる', [K.beatTimes({ ...beat, bpm: -120 }, 0, 9), K.beatTimes({ ...beat, bpm: 0 }, 0, 9), K.barTimes({ ...beat, beats: -4 }, 0, 9), K.barTimes({ ...beat, beats: 0 }, 0, 9), K.beatTimes({ ...beat, offset: Number.NaN }, 0, 9)].every((x) => x.length === 0));
  const p = K.setBeat(S, {});
  check('拍: 決める・直す（言わなかった項目は今の値）・消す', JSON.stringify(p.beat) === JSON.stringify(K.BEAT_DEFAULT) && JSON.stringify(K.setBeat(p, { bpm: 90 }).beat) === '{"bpm":90,"offset":0,"beats":4}' && !('beat' in K.setBeat(p, null)) && K.setBeat(S, null) === S && K.setBeat(p, { bpm: 120 }) === p);
  check('拍: 速さ 30〜300・小節の拍 1〜16・ずれは 0 から', JSON.stringify(K.setBeat(S, { bpm: 5, offset: -1, beats: 0 }).beat) === '{"bpm":30,"offset":0,"beats":1}' && JSON.stringify(K.setBeat(S, { bpm: 9999, beats: 99 }).beat) === '{"bpm":300,"offset":0,"beats":16}' && K.setBeat(S, { bpm: Number.NaN }) === S);
  const here = K.setBeatHere(p, 5.3); const on = here.beat!;
  check('拍:「ここを 1 拍目に」= その時刻が小節の頭になり、前にも拍が並ぶ', Math.abs(on.offset - 1.3) < 1e-9 && K.barTimes(on, 0, 9).some((t) => Math.abs(t - 5.3) < 1e-6) && K.beatTimes(on, 0, 5).length > 5 && JSON.stringify(K.setBeatHere(S, 0.4).beat) === '{"bpm":120,"offset":0.4,"beats":4}', `ずれ ${on.offset}`);
}

// ---- 吸着 ----
{
  const plain = buildRows(S, c2); let p = must(K.addMarker(S, 1.5)).p; const m = p.markers![0].id; p = must(K.addMarker(p, 4.4)).p; const rows = buildRows(p, c2);
  // 目印を打つと、いちばん上に目印の行が 1 本だけ増える（pro-ui-spec.md §10.1）。ほかの行は、吸い付く時刻（marks）のほかは同じ
  check('吸着: 目印も拍も無い作品のタイムラインは、今までと同じ', plain.every((r) => !('marks' in r) && r.kind !== 'marks') && rows[0].kind === 'marks' && JSON.stringify(rows.slice(1).map(({ marks: _m, ...r }) => r)) === JSON.stringify(plain));
  const extra = snapTargets(rows, 0, '').filter((t) => !snapTargets(plain, 0, '').includes(t)); check('吸着: 目印に吸い付く', round(extra) === '1.5,4.4' && snapTo(4.43, snapTargets(rows, 0, ''), 0.05) === 4.4, round(extra));
  check('吸着: 動かしている物の、今いる所には吸い付かない', !snapTargets(rows, 0, m, 1.5).includes(1.5) && snapTargets(rows, 0, m, 1.5).includes(p.markers![1].t));
  const b = snapTargets(buildRows(K.setBeat(S, { bpm: 60, offset: 0.35 }), c2), 0, ''); const far = Math.ceil(seconds) + 20.35;
  check('吸着: 拍に吸い付く・最後のカットを伸ばす時のために、終わりの先にも', snapTo(2.32, b, 0.05) === 2.35 && snapTo(far + 0.05, b, 0.06) === far && b.at(-1)! > seconds + CUT_MAX - 2, `作品は ${seconds} 秒・いちばん先の拍は ${b.at(-1)} 秒`);
}

// ---- 収録の声 → セリフ ----
interface L { cutId: string; id: string; text: string; speaker: string }
const LINES: readonly L[] = [['こんにちは、ずんだもんなのだ！', 'ずんだもん'], ['今日はいい天気ですね。', '四国めたん'], ['うん。', 'ずんだもん'], ['それじゃあ、長い旅のはじまりなのだ。まずは駅まで歩いて行くのだ。', 'ずんだもん'], ['うん。', '四国めたん'], ['ＡＢＣマートは、10時にあくんだって！', '四国めたん']].map(([text, speaker], i) => ({ cutId: 'c1', id: `l${i}`, text, speaker }));
/** 結果を「行→ファイル（訳）」に。 */
const match = (lines: readonly L[], names: readonly string[]): string => matchRecordings(lines, names.map((name) => ({ name, duration: 1 }))).map((m) => `${m.line}→${m.file}${{ text: '文', number: '番', order: '順' }[m.why]}`).join(' ');
const mixed = <T>(xs: readonly T[], order: readonly number[]): T[] => order.map((i) => xs[i]);
{
  // VOICEVOX・AivisSpeech の書き出し（文は途中で切れる）
  const vv = ['001_ずんだもん（ノーマル）_こんにちは、ずんだも….wav', '002_四国めたん（ノーマル）_今日はいい天気ですね….wav', '003_ずんだもん（ノーマル）_うん。.wav', '004_ずんだもん（あまあま）_それじゃあ、長い旅の….wav', '005_四国めたん（ノーマル）_うん。.wav', '006_四国めたん（ツンツン）_ＡＢＣマートは、１….wav'];
  check('VOICEVOX の名前: 途中で切れた文も当たる', match(LINES, vv) === '0→0文 1→1文 2→2文 3→3文 4→4文 5→5文', match(LINES, vv));
  const shuffled = match(LINES, mixed(vv, [4, 2, 5, 0, 3, 1])); check('VOICEVOX の名前: 渡す順がばらばらでも同じ・同じ文は話す人で分ける', shuffled === '0→3文 1→5文 2→1文 3→4文 4→0文 5→2文', shuffled);
  const nfd = match(LINES, vv.map((n) => n.normalize('NFD'))); check('VOICEVOX の名前: 濁点が分かれた名前（Mac から来た物）でも当たる', nfd === match(LINES, vv), nfd);
  const slide = match(LINES, vv.slice(1).map((n, i) => `${String(i + 1).padStart(3, '0')}${n.slice(3)}`)); check('VOICEVOX の名前: 1 つ足りなくて番号がずれていても、文で当てる', slide === '1→0文 2→1文 3→2文 4→3文 5→4文', slide);
  const same = Array.from({ length: 3 }, (_, i) => ({ ...LINES[2], id: `s${i}` }));
  check('同じ文・同じ人が続く時は、番号の若い順に上から', match(same, ['010_ずんだもん（ノーマル）_うん。.wav', '002_ずんだもん（ノーマル）_うん。.wav', '003_ずんだもん（ノーマル）_うん。.wav']) === '0→1文 1→2文 2→0文');
  const edited = match(LINES.slice(0, 3).map((l, i) => (i === 1 ? { ...l, text: '明日は雨がふるらしいよ。' } : l)), vv.slice(0, 3)); check('文を直した後の声（文が合わない）は、残ったセリフに番号で当てる', edited === '0→0文 1→1番 2→2文', edited);
  const retake = match(LINES.slice(0, 2), [vv[0], '007_ずんだもん（ノーマル）_こんにちは、ずんだも….wav', '読めない名前.wav']); check('録り直しで同じ文が 2 つある時、余った方を関係のないセリフには回さない', retake === '0→0文 1→2順', retake);
  const free = match(LINES, ['テイク2 今日はいい天気ですね.wav', 'C:\\録音\\こんにちは、ずんだもんなのだ！.wav', 'めたん うん.mp3']); check('自分で付けた名前: 文がそのまま・途中に入っていれば当たる（短い文は、入っているだけでは当てない）', free.startsWith('0→1文 1→0文') && !free.includes('2文'), free);
  check('短い文の取り違えをしない: 「うん」は「うんどうかい」に当たらない・途中で切れた文は 6 字から', match([LINES[2], { ...LINES[0], text: 'うんどうかいの日' }], ['うんどうかいの日.wav']) === '1→0文' && match([{ ...LINES[0], text: '今日は寒いね' }, { ...LINES[0], text: '今日はいい天気ですね' }], ['今日は….wav']) === '0→0順' && match([{ ...LINES[0], text: '今日は寒いね' }, { ...LINES[0], text: '今日はいい天気ですね' }], ['今日はいい天….wav']) === '1→0文');
}
{
  // 番号だけ
  const n = (xs: readonly (string | number)[]): string[] => xs.map((x) => `${x}.wav`);
  check('番号だけ: 番号がセリフの行になる（渡す順には依らない・抜けた所は空く）', match(LINES, n(['3', '1', '6'])) === '0→1番 2→0番 5→2番' && match(LINES, n(['line_002', 'line_004'])) === '1→0番 3→1番' && match(LINES, n(['セリフ０３', 'セリフ０１'])) === '0→1番 2→0番', match(LINES, n(['3', '1', '6'])));
  check('番号だけ: 0 番から始まる物は 0 番が 1 行目', match(LINES, n(['0', '1', '2'])) === '0→0番 1→1番 2→2番' && match(LINES, ['録音.wav', '録音 (1).wav', '録音 (2).wav']) === '0→0番 1→1番 2→2番', match(LINES, ['録音.wav', '録音 (1).wav', '録音 (2).wav']));
  for (const [who, xs] of [['Windows の録音アプリ', ['録音', '録音 (2)', '録音 (3)']], ['iPhone の録音', ['新規録音', '新規録音 2', '新規録音 3']]] as const)
    check(`番号だけ: 元の名前の次が 2 番の付け方（${who}）は、上から順`, match(LINES, n(xs)) === '0→0番 1→1番 2→2番', match(LINES, n(xs)));
  check('番号だけ: 作品の番号と行の番号が両方あれば、行の番号を見る', match(LINES, n(['ep2_01', 'ep2_03', 'ep2_02'])) === '0→0番 1→2番 2→1番', match(LINES, n(['ep2_01', 'ep2_03', 'ep2_02'])));
  check('番号だけ: 行の数を超える番号（録音機の通し番号・日付）は信じず、番号の若い順に上から', match(LINES, n(['REC012', 'REC010', 'REC011'])) === '0→1順 1→2順 2→0順' && match(LINES, n(['20261223_153012', '20261223_152900', '20261224_080000'])) === '0→1順 1→0順 2→2順' && match(LINES, n(['REC9', 'REC10', 'REC011'])) === '0→0順 1→1順 2→2順', match(LINES, n(['20261223_153012', '20261223_152900', '20261224_080000'])));
  check('番号だけ: 録音機の REC001〜 は、そのまま行の番号', match(LINES, n(['REC003', 'REC001', 'REC002'])) === '0→1番 1→2番 2→0番');
  const some = match(LINES, ['001_ずんだもん（ノーマル）_こんにちは、ずんだも….wav', '004_ずんだもん（ノーマル）_ぜんぜん違う文….wav', '002_四国めたん（ノーマル）_これも違う….wav']); check('番号だけ: 文で当たった物と、番号のずれが合う時だけ信じる', some === '0→0文 1→2番 3→1番', some);
  const shifted = match(LINES, ['011_ずんだもん（ノーマル）_こんにちは、ずんだも….wav', '013_ずんだもん（ノーマル）_違う文….wav']); check('番号だけ: 11 番から始まる書き出しでも、当たった文に番号を合わせる', shifted === '0→0文 2→1番', shifted);
}
{
  // でたらめな順・余り・端
  const names = ['い.wav', 'ろ.wav', 'は.wav']; check('並びの順: 文も番号も無ければ、渡された順に上から', match(LINES, names) === '0→0順 1→1順 2→2順' && match(LINES, [...names].reverse()) === '0→0順 1→1順 2→2順');
  const many = Array.from({ length: 20 }, (_, i) => `${100 + i}.wav`);
  check('1 つのセリフに 1 つだけ・多すぎる声は余る・足りなければ空く', match(LINES, many).split(' ').length === LINES.length && match(LINES.slice(0, 2), ['い.wav']) === '0→0順' && match([], ['1.wav']) === '' && match(LINES, []) === '');
  // どんな名前でも: 行もファイルも 1 回ずつ・範囲の中・同じ入力なら同じ答え
  let seed = 5; const rnd = (): number => { seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff; return seed / 0x7fffffff; }; const bits = ['うん', '。', '…', '001', '12', '_', '（', '）', ' ', 'A', 'こんにちは、ずんだも', '今日はいい天気ですね', '𠮟', '\u0000', '(', '[', '*', '9'.repeat(30), 'が', '.']; const bad: string[] = [];
  const word = (): string => Array.from({ length: Math.floor(rnd() * 6) }, () => bits[Math.floor(rnd() * bits.length)]).join('');
  for (let k = 0; k < 600; k++) {
    const lines = Array.from({ length: Math.floor(rnd() * 8) }, (_, i) => ({ cutId: 'c', id: `l${i}`, text: word(), speaker: word() })); const files = Array.from({ length: Math.floor(rnd() * 8) }, () => ({ name: `${word()}.wav`, duration: 1 })); const copy = JSON.stringify([lines, files]);
    const r = matchRecordings(lines, files); const inside = r.every((m, i) => m.line >= 0 && m.line < lines.length && m.file >= 0 && m.file < files.length && (i === 0 || r[i - 1].line < m.line));
    const ok = inside && new Set(r.map((m) => m.file)).size === r.length && JSON.stringify([lines, files]) === copy && JSON.stringify(matchRecordings(lines, files)) === JSON.stringify(r);
    if (!ok) bad.push(copy);
  }
  check('でたらめな名前と文 600 組: 1 つに 1 つだけ・行の順・引数を書き換えない', bad.length === 0, bad[0] ?? '');
  const big = Array.from({ length: 500 }, (_, i) => ({ cutId: 'c', id: `l${i}`, text: `${i} 番目のセリフです。長さもそれなりに在ります。`, speaker: '' })); const t0 = performance.now(); const all = matchRecordings(big, big.map((l, i) => ({ name: `${String(i + 1).padStart(3, '0')}_ずんだもん（ノーマル）_${l.text}.wav`, duration: 1 })).reverse());
  check('500 個のセリフと 500 個の声でも、全部当たる', all.length === 500 && all.every((m) => m.file === 499 - m.line && m.why === 'text'), `${(performance.now() - t0).toFixed(0)} ms`);
}

// ---- 1 本の長い録音 → セリフ ----
{
  const spans = (xs: readonly (readonly [number, number])[]): { from: number; to: number }[] => xs.map(([from, to]) => ({ from, to })); const cut = (lines: number, xs: readonly (readonly [number, number])[]): string => matchSpans(lines, spans(xs)).map((m) => `${m.line}:${m.span.from}-${m.span.to}`).join(' ');
  check('長い録音: 上から順に 1 つずつ', cut(3, [[0, 1], [2, 3], [4, 5]]) === '0:0-1 1:2-3 2:4-5');
  check('長い録音: 区間が多ければ、間の短い所からつなぐ（息つぎ）', cut(3, [[0, 1], [1.2, 2], [4, 5], [7, 8], [8.3, 9]]) === '0:0-2 1:4-5 2:7-9' && cut(1, [[0, 1], [5, 6], [9, 10]]) === '0:0-10' && cut(2, [[0, 1], [2, 3], [4, 5]]) === '0:0-3 1:4-5', cut(3, [[0, 1], [1.2, 2], [4, 5], [7, 8], [8.3, 9]]));
  check('長い録音: 区間が少なければ、ある分だけ', cut(5, [[0, 1], [2, 3]]) === '0:0-1 1:2-3' && cut(3, []) === '' && cut(0, [[0, 1]]) === '');
  const given = spans([[4, 5], [0, 1], [Number.NaN, 2], [3, 3], [2, 3]]); const copy = JSON.stringify(given);
  check('長い録音: 順がばらばらでも、読めない区間があっても・渡した物は書き換えない', matchSpans(3, given).map((m) => m.span.from).join() === '0,2,4' && JSON.stringify(given) === copy);

  // またいではいけない所（もう手で決めた区間）を渡す
  type Pairs = readonly (readonly [number, number])[]; const past = (lines: number, xs: Pairs, walls: Pairs): string => matchSpans(lines, spans(xs), spans(walls)).map((m) => `${m.line}:${m.span.from}-${m.span.to}`).join(' ');
  const rest: Pairs = [[0, 1], [2.8, 3.8], [6, 7], [9, 10]]; const held = past(3, rest, [[1.4, 2.4]]);
  check('長い録音: もう決めた区間をはさむ 2 つは、間が一番短くてもつながない（ほかの短い所をつなぐ）', held === '0:0-1 1:2.8-3.8 2:6-10' && cut(3, rest) === '0:0-3.8 1:6-7 2:9-10', held);
  const over = past(2, [[0, 1], [1.2, 2], [4, 5], [7, 8]], [[2.5, 3.5], [5.5, 6.5]]); check('長い録音: つなげずに余った後ろの区間は、当てない', over === '0:0-2 1:4-5' && past(1, [[0, 1], [3, 4]], [[1.5, 2.5]]) === '0:0-1', over);
  const walls = spans([[5.5, 6.5], [Number.NaN, 99], [1.1, 1.1], [1.15, 1.05], [-Infinity, Infinity], [2.5, 3.5]]); const before = JSON.stringify(walls); const same = matchSpans(2, spans([[0, 1], [1.2, 2], [4, 5], [7, 8]]), walls).map((m) => `${m.line}:${m.span.from}-${m.span.to}`).join(' ');
  check('長い録音: 決めた区間は、順がばらばらでも、読めない物が混ざってもよい・渡した物は書き換えない', same === '0:0-2 1:4-5' && JSON.stringify(walls) === before, same);
  let seed = 7; const rnd = (): number => { seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff; return seed / 0x7fffffff; }; const bad: string[] = []; let hard = 0;
  for (let k = 0; k < 600; k++) {
    let t = 0; const all = Array.from({ length: 2 + Math.floor(rnd() * 9) }, () => { const from = t + 0.1 + rnd(); t = from + 0.1 + rnd(); return { from, to: t }; }); const done = all.filter(() => rnd() < 0.3); const left = all.filter((x) => !done.includes(x)); const n = 1 + Math.floor(rnd() * 5);
    const crosses = (r: { span: { from: number; to: number } }[]): boolean => r.some((m) => done.some((w) => w.from < m.span.to && w.to > m.span.from)); const r = matchSpans(n, left, done); if (crosses(matchSpans(n, left))) hard++;
    if (crosses(r) || r.length > n || r.some((m, i) => m.line !== i || (i > 0 && r[i - 1].span.to > m.span.from)) || JSON.stringify(matchSpans(n, left, [])) !== JSON.stringify(matchSpans(n, left))) bad.push(JSON.stringify([n, left, done]));
  }
  check('でたらめな録音 600 本: 決めた区間を 1 つも含まない・上から 1 つずつ・空の並びなら省いた時と同じ', bad.length === 0 && hard > 50, bad[0] ?? `渡さなければ含んでしまう物 ${hard} 本`);
  // 時間は PC の混み具合で変わるので、決めた区間を見た回数で確かめる（つなぐたびに全部の間を数え直すと 640 万回。1,500 個に分かれた録音では、表を描くたびに 0.4 秒かかる）
  let looks = 0; const talk = Array.from({ length: 600 }, (_, i) => ({ from: i * 2, to: i * 2 + 1 + ((i * 7919) % 97) / 100 })); const mine = talk.filter((_, i) => i % 30 === 29).map((w) => ({ to: w.to, get from() { looks++; return w.from; } }));
  const long = matchSpans(100, talk.filter((_, i) => i % 30 !== 29), mine); check('長い録音: 区間が多くても、決めた区間との重なりを数え直さない（区間 580 個・決めた区間 20 個で 4 万回まで）', long.length === 100 && looks < 40000, `${looks} 回`);
}

console.log(`\n${passes} passed, ${failures} failed`);
if (failures) process.exit(1);
