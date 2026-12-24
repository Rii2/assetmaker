// Run with: node --experimental-strip-types --no-warnings tests/scene-timeline.test.ts
// 11 動画のタイムラインの計算（timeline-model）・サンプルの作品（sample）・キャラの姿勢（pose-track）の試験。
import type { RigCharacter, SolvedPose } from '../src/rig/types.ts';
import * as E from '../src/scene/edit.ts';
import { addFace, setSkinKey } from '../src/scene/faces.ts';
import { addMarker, beatTimes, setBeat } from '../src/scene/markers.ts';
import { PoseTrack, blendPose, castMotions, clipIndexAt, motionPose, skinnedCharacter } from '../src/scene/pose-track.ts';
import type { TrackInput } from '../src/scene/pose-track.ts';
import { addMannequin, sampleProject } from '../src/scene/sample.ts';
import type { Pick } from '../src/scene/store.ts';
import { FOCUS_ZOOM_MAX, ZOOM_MAX, ZOOM_MIN, buildRows, clampZoom, dropIndex, fitZoom, isPicked, isPointPicked, localOf, motionName, pickOf, pickOfPoint, snapBlock, snapHit, snapTargets, snapTo, stepFor, tickStep } from '../src/scene/timeline-model.ts';
import type { TlBlock, TlRow } from '../src/scene/timeline-model.ts';
import { layoutOf } from '../src/scene/timeline.ts';
import { SCENE_MAX_SECONDS } from '../src/scene/types.ts';
import type { ActorItem, MouthKey, SceneProject } from '../src/scene/types.ts';

let passes = 0;
let failures = 0;
function check(name: string, ok: boolean, detail = ''): void {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
  if (ok) passes++; else failures++;
}
const near = (a: number, b: number, e = 1e-9): boolean => Math.abs(a - b) <= e;
const must = (r: E.Added): { p: SceneProject; id: string } => { if (r.id === null) throw new Error('足せませんでした'); return { p: r.p, id: r.id }; };
const S = sampleProject();
const [c1, c2, c3] = S.cuts.map((c) => c.id);
const a2 = S.cuts[1].items[0] as ActorItem;

// ---- timeline-model: 行 ----
const FULL = ((): SceneProject => {
  let p = must(E.addSound(S, { name: '鐘', mime: 'audio/wav', bytes: new Uint8Array(4), duration: 1.5 })).p; const s = p.sounds[0].id;
  p = must(E.addImage(p, { name: '町', mime: 'image/png', bytes: new Uint8Array(4), width: 10, height: 10 })).p;
  p = must(E.addImageItem(p, c2, p.images[0].id)).p; p = must(E.addShake(p, c2, 6.3, { duration: 2 })).p; p = must(E.addClip(p, c2, s, 1)).p;
  p = must(E.addClip(p, null, s, 2)).p; p = E.place(p, c2, a2.id, 1, { x: 0.8 }, true); return E.setKeyEase(p, c2, a2.id, 1, 'step');
})();
const rows = buildRows(FULL, c2); const lay = layoutOf(FULL);
const row = (rs: readonly TlRow[], kind: TlRow['kind'], i = 0): TlRow => rs.filter((r) => r.kind === kind)[i];
{
  check('行の並び: カット・カメラ・置いた物（いちばん多いカットの数）・セリフ・効果音・BGM', rows.map((r) => r.kind).join() === 'cuts,camera,item,item,item,lines,sounds,music');
  check('何も置いていない作品でも、置いた物の行が 1 つある', buildRows(E.newProject(), 'c1').filter((r) => r.kind === 'item').length === 1);
  const cuts = row(rows, 'cuts').blocks;
  check('カットの塊: 名前・すき間なく並び、終わりが全体の長さ', cuts.map((b) => b.label).join() === '題名,出会い,別れ' && cuts[0].start === 0 && cuts.every((b, i) => i === 0 || b.start === cuts[i - 1].end) && near(cuts[2].end, lay.seconds));
  check('置いた物の見出しは、今のカットの名前', row(rows, 'item', 0).label === 'アキ' && row(rows, 'item', 1).label === 'ハル' && row(rows, 'item', 2).label === '町' && row(buildRows(FULL, c3), 'item', 0).label === 'ハル' && row(buildRows(FULL, c3), 'item', 1).label === '');
  const span = lay.spans[1]; const from = span.start / 30; const to = (span.start + span.frames) / 30;
  const mo = row(rows, 'item', 0).blocks.filter((b) => b.cutId === c2);
  check('動きの塊: 次の動きまで続き、最後はカットの終わりまで', mo.map((b) => b.label).join() === '待機,手を振る,待機' && near(mo[0].start, from) && near(mo[0].end, from + 0.5) && near(mo[1].end, mo[2].start) && near(mo[2].end, to) && mo.every((b) => b.kind === 'motion' && b.itemId === a2.id));
  check('動きの塊: 頭の動きは動かせない・途中の動きは動かせる', !mo[0].move && mo[1].move);
  const im = row(rows, 'item', 2).blocks; check('絵の塊: カットの間ずっと', im.length === 1 && im[0].kind === 'item' && near(im[0].start, from) && near(im[0].end, to));
  const shake = row(rows, 'camera').blocks[0]; check('揺れの塊: カットの終わりで切れる', near(shake.start, from + 6.3, 1e-6) && near(shake.end, to));
  const keys = row(rows, 'item', 0).keys; check('キーの印: 全体の時刻・パッと変わる印・1 つだけなら出さない', keys.length === 2 && near(keys[1].at, from + 1) && keys[1].step && !keys[0].step && row(rows, 'item', 1).keys.length === 0);
  check('カメラのキーの印: 動かしたカットだけ', row(rows, 'camera').keys.map((k) => k.cutId).join() === [c2, c2].join());
  const ln = row(rows, 'lines').blocks; check('セリフの塊: 話し手の名前と文・時刻', ln.length === 4 && ln[1].label === 'アキ: やあ、ここが新しいスタジオだよ。' && ln[0].label === 'はじめての動画' && near(ln[1].start, from + S.cuts[1].lines[0].start) && near(ln[1].end - ln[1].start, S.cuts[1].lines[0].duration));
  const se = row(rows, 'sounds').blocks[0]; check('効果音の塊: 名前・音の長さ', se.label === '鐘' && near(se.start, from + 1) && near(se.end - se.start, 1.5));
  const bgm = row(rows, 'music').blocks[0]; check('BGM の塊: 繰り返すなら全体の終わりまで', near(bgm.start, 2) && near(bgm.end, lay.seconds) && bgm.cutId === null);
  const voiced = E.setLine(FULL, c2, FULL.cuts[1].lines[0].id, { soundId: FULL.sounds[0].id });
  check('声のあるセリフは、引いて長さを変えられない', row(buildRows(voiced, c2), 'lines').blocks.map((b) => b.resize).join() === 'true,false,true,true');
  const hid = E.setItem(FULL, c2, a2.id, { hidden: true }); check('隠した物の塊は薄くする', row(buildRows(hid, c2), 'item', 0).blocks.filter((b) => b.cutId === c2).every((b) => b.dim === true));
  const all = rows.flatMap((r) => r.blocks); check('塊: 長さがあり、同じ行の中で鍵が重ならない', all.every((b) => b.end > b.start) && rows.every((r) => new Set(r.blocks.map((b) => b.key)).size === r.blocks.length));
  const m = FULL.cast[0]; check('動きの名前: 無い動き・基準の姿勢も言葉で出る', motionName(m, null) === '立つ' && motionName(m, 'zzz') === '（無い動き）' && motionName(undefined, 'x') === '動き' && motionName(m, 'walk') !== '（無い動き）');
}
// ---- timeline-model: 吸い付き・置く先 ----
{
  const t = snapTargets(rows, 3.21, a2.motions[1].id);
  check('吸い付く時刻: 小さい順・重ならない・0 と再生位置とカットの境目を含む', t.every((v, i) => i === 0 || v > t[i - 1]) && t.includes(0) && t.includes(3.21) && row(rows, 'cuts').blocks.every((b) => t.includes(b.end)));
  const solo = row(rows, 'sounds').blocks[0]; check('自分の端には吸い付かない', snapTargets(rows, 0, solo.key).every((v) => !near(v, solo.end)) && snapTargets(rows, 0, '').some((v) => near(v, solo.end)));
  check('近い目印に付く・遠ければそのまま・0 なら付かない', snapTo(1.04, [0, 1, 2], 0.1) === 1 && snapTo(1.5, [0, 1, 2], 0.1) === 1.5 && snapTo(1.04, [0, 1, 1.05], 0.1) === 1.05 && snapTo(1.04, [1], 0) === 1.04);
  check('塊: 頭か尻の近い方が付く', near(snapBlock(1.05, 0.5, [1], 0.1), 1) && near(snapBlock(1.05, 0.5, [1.6], 0.1), 1.1) && near(snapBlock(1.05, 0.5, [1, 1.56], 0.1), 1.06) && near(snapBlock(3, 0.5, [1], 0.1), 3));
  const l = layoutOf(S); const mid = (i: number): number => (l.spans[i].start + l.spans[i].frames / 2) / 30;
  check('カットを置く先: ほかのカットの真ん中を越えた数', dropIndex(l, c1, 0) === 0 && dropIndex(l, c1, mid(1) + 0.1) === 1 && dropIndex(l, c1, 999) === 2 && dropIndex(l, c3, mid(0) - 0.1) === 0 && dropIndex(l, c3, mid(0) + 0.1) === 1);
  let ok = true; for (const c of S.cuts) for (let at = -1; at < l.seconds + 2; at += 0.13) { const to = dropIndex(l, c.id, at); const q = E.moveCut(S, c.id, to); if (q.cuts[to].id !== c.id) ok = false; }
  check('カットを置く先は、そのまま並べ替えに使える', ok);
  ok = true; for (let f = 0; f < l.frames; f++) { const r = localOf(l, f / 30); const s = l.spans.find((x) => x.cut.id === r.cutId)!; if (f < s.start || f >= s.start + s.frames || !near(s.start / 30 + r.t, f / 30, 1e-9)) ok = false; }
  check('全体の時刻 → カットの中の時刻: 境目は次のカットの 0 秒', ok && localOf(l, l.spans[1].start / 30).cutId === c2 && localOf(l, -3).t === 0 && localOf(l, 999).cutId === c3);
  ok = true; let last = Infinity; for (let z = ZOOM_MIN; z <= ZOOM_MAX; z *= 1.07) { const s = tickStep(z); if (s * z < 56 && s < 300) ok = false; if (s > last) ok = false; last = s; }
  check('目盛り: 1 つ 56 px 以上・拡大するほど細かい', ok && tickStep(600) === 0.1 && tickStep(56) === 1);
  check('全体が幅に収まる拡大率・範囲の中', [[900, 12], [300, 0.2], [200, SCENE_MAX_SECONDS]].every(([w, sec]) => { const z = fitZoom(w, sec); return z >= ZOOM_MIN && z <= ZOOM_MAX && (z === ZOOM_MIN || z * sec <= w); }) && clampZoom(1e9) === ZOOM_MAX);
  const blocks = rows.flatMap((r) => r.blocks); const others = blocks.filter((b) => b.kind !== 'cut');
  check('選ぶ: 塊を選ぶと、その塊だけが選ばれている', others.every((b) => others.filter((x) => isPicked(pickOf(b), x)).length === 1 && isPicked(pickOf(b), b)) && JSON.stringify(pickOf(blocks[0])) === '{"kind":"cut"}');
  const step = (kind: TlBlock['kind']): number => stepFor(pickOf(blocks.find((b) => b.kind === kind)!));
  check('選ぶと、右の欄の合う段が開く', step('motion') === 3 && step('item') === 3 && step('line') === 4 && step('sound') === 4 && step('music') === 4 && step('cut') === 2 && step('shake') === 2 && stepFor({ kind: 'key', who: null, t: 0 }) === 2 && stepFor({ kind: 'key', who: 'n1', t: 0 } as Pick) === 3);
}
// ---- timeline-model: 約束と違う所 ----
{
  const got = snapBlock(1, 1, [1, 2.05], 0.1);
  check('塊: 頭が目印にぴったり合っているなら、尻の近くの目印へずれない', got === 1, `${got}（1 のまま）`);
  let bad = 0; let n = 0; let ex = '';
  for (let i = 0; i < 90; i++) for (let j = 1; j < 90; j++) { const start = i / 30; const len = j / 30; const r = snapBlock(start, len, [start + 0.04], 0.1); if (len < 0.14) continue; n++; if (!near(r, start + 0.04, 1e-9)) { bad++; ex ||= `頭 ${i}/30 秒・長さ ${j}/30 秒`; } }
  check('塊: 頭の近くにだけ目印があれば、いつもそこに付く', bad === 0, `${n} 通りのうち ${bad} 通りで付かない（例: ${ex}）`);
}
{
  // カットを短くした後（中の物は消さずに残す）
  const p = E.setCutDuration(must(E.addShake(FULL, c2, 3)).p, c2, 2); const rs = buildRows(p, c2); const l = layoutOf(p); const s = l.spans[1]; const end = (s.start + s.frames) / 30;
  const inside = (kind: TlRow['kind']): TlBlock[] => rs.filter((r) => r.kind === kind).flatMap((r) => r.blocks).filter((b) => b.cutId === c2 && b.end > end + 1e-9);
  check('短くしたカット: 動きの塊は、はみ出さない', inside('item').length === 0);
  const back = rs.flatMap((r) => r.blocks).filter((b) => b.end <= b.start);
  check('短くしたカット: 塊の終わりが始まりより前にならない', back.length === 0, back.map((b) => `${b.label} ${b.start.toFixed(2)}→${b.end.toFixed(2)}`).join('・'));
  const keys = rs.flatMap((r) => r.keys).filter((k) => k.cutId === c2 && k.at > end + 1e-9);
  check('短くしたカット: キーの印が、次のカットの上に出ない', keys.length === 0, `${keys.length} 個（${keys.map((k) => k.at.toFixed(2)).join('・')} 秒・カットの終わり ${end.toFixed(2)} 秒）`);
  const over = inside('lines'); check('短くしたカット: セリフの塊が、次のカットの上に出ない', over.length === 0, over.map((b) => `${b.start.toFixed(2)}→${b.end.toFixed(2)}`).join('・') + ` 秒（カットの終わり ${end.toFixed(2)} 秒）`);
  let q = must(E.addClip(FULL, null, FULL.sounds[0].id, 11)).p; for (const c of q.cuts) q = E.setCutDuration(q, c.id, 1);
  const m = row(buildRows(q, c2), 'music').blocks.filter((b) => b.end <= b.start);
  check('全体を短くしても、BGM の塊の長さが負にならない', m.length === 0, m.map((b) => `${b.start.toFixed(2)}→${b.end.toFixed(2)}`).join('・'));
}

// ---- timeline-model: 目印・表情・衣装・口の行（docs/assetmaker/pro-ui-spec.md §10.1） ----
/** 1 人目（アキ）にだけ衣装がある作品（人形は、どちらも 2 つ持っている）。 */
const DRESS: SceneProject = { ...S, cast: S.cast.map((m, i) => ({ ...m, character: { ...m.character, skins: i === 0 ? [{ id: 's1', name: '夏服', pick: {} }, { id: 's2', name: '冬服', pick: {} }] : [] } })) };
{
  const b2 = S.cuts[1].items[1] as ActorItem; const l1 = S.cuts[1].lines[0]; const l2 = S.cuts[1].lines[1]; const l0 = S.cuts[0].lines[0];
  const rowsOf = (p: SceneProject, pick?: Pick, cut = c2): TlRow[] => buildRows(p, cut, layoutOf(p), pick);
  const kinds = (p: SceneProject, pick?: Pick, cut = c2): string => rowsOf(p, pick, cut).map((r) => r.kind).join();
  const PLAIN = 'cuts,camera,item,item,lines,sounds,music'; const base = layoutOf(S).spans[1].start / 30; const len = S.cuts[1].duration;
  check('新しい物を使っていない作品は、行が増えない（カット・カメラ・照明・話す人の居ないセリフを選んでも）', kinds(S) === PLAIN && kinds(S, { kind: 'cut' }) === PLAIN && kinds(S, { kind: 'camera' }) === PLAIN && kinds(S, { kind: 'line', id: l0.id }, c1) === PLAIN && rowsOf(S).every((r) => !r.points && !r.marks && !r.hint), kinds(S));

  const marked = addMarker(addMarker(S, 4, 'サビ').p, 1).p; const mr = rowsOf(marked)[0];
  check('目印: いちばん上に 1 行・時刻の順・名前（付けなければ番号）・全体の時刻', kinds(marked) === `marks,${PLAIN}` && mr.label === '目印' && mr.points!.map((x) => `${x.label}@${x.at}`).join() === '目印 2@1,サビ@4' && mr.points!.every((x) => x.kind === 'marker' && x.cutId === null && x.t === x.at) && mr.blocks.length === 0);

  check('表情と衣装の行: 選んだ人のすぐ下に、足し方の 1 行つきで出る', kinds(S, { kind: 'item', id: b2.id }) === 'cuts,camera,item,item,faces,skins,lines,sounds,music' && /表情を足せます/.test(row(rowsOf(S, { kind: 'item', id: b2.id }), 'faces').hint ?? ''));
  const own = (['item', 'motion', 'face', 'skin', 'key'] as const).map((k) => kinds(S, (k === 'item' ? { kind: k, id: a2.id } : k === 'key' ? { kind: k, who: a2.id, t: 0 } : k === 'skin' ? { kind: k, itemId: a2.id, t: 0 } : { kind: k, itemId: a2.id, id: 'x' }) as Pick));
  check('表情と衣装の行: その人の動き・表情・着替え・キーを選んでいる時も出たまま', own.every((k) => k === 'cuts,camera,item,faces,skins,item,lines,sounds,music'), own.join(' / '));
  let q = must(addFace(S, c2, a2.id, 1, { name: '笑い', face: { lidL: 0.5 } })).p; q = must(addFace(q, c2, a2.id, 3, { name: '怒り', duration: 1, face: { browTilt: -1 } })).p; q = must(addFace(q, c3, S.cuts[2].items[0].id, 0, { name: '驚き' })).p;
  const fr = row(rowsOf(q), 'faces');
  check('表情の塊: 選んでいなくても出る・長さを決めない物は次の表情まで・全体の時刻・長さも場所も引ける', kinds(q) === 'cuts,camera,item,faces,item,lines,sounds,music' && fr.blocks.map((b) => b.label).join() === '笑い,怒り,驚き' && near(fr.blocks[0].start, base + 1) && near(fr.blocks[0].end, base + 3) && near(fr.blocks[1].end, base + 4) && near(fr.blocks[2].end, layoutOf(q).seconds) && fr.blocks.every((b) => b.move && b.resize && b.kind === 'face' && !!b.itemId) && !fr.hint, fr.blocks.map((b) => `${b.label} ${b.start.toFixed(2)}→${b.end.toFixed(2)}`).join('・'));
  const cutUp = must(E.splitCut(q, c2, 3.5)); const parts = row(rowsOf(cutUp.p), 'faces').blocks.filter((b) => b.label === '怒り'); const joint = base + 3.5;
  check('分けたカット: 続いている表情は、それぞれのカットの中だけに出る（つなぎ目で切れ目なく並ぶ）', parts.length === 2 && near(parts[0].end, joint) && near(parts[1].start, joint) && near(parts[1].end, base + 4) && parts[0].cutId === c2 && parts[1].cutId === cutUp.id, parts.map((b) => `${b.start.toFixed(2)}→${b.end.toFixed(2)}`).join('・'));

  check('衣装の行: 着替えの無い人を選んでも出ない・在る人なら足し方の 1 行つきで出る', kinds(DRESS, { kind: 'item', id: b2.id }) === 'cuts,camera,item,item,faces,lines,sounds,music' && kinds(DRESS, { kind: 'item', id: a2.id }) === 'cuts,camera,item,faces,skins,item,lines,sounds,music' && /着替えられます/.test(row(rowsOf(DRESS, { kind: 'item', id: a2.id }), 'skins').hint ?? ''));
  const worn = setSkinKey(setSkinKey(DRESS, c2, a2.id, 2, 's2'), c2, a2.id, 3, null); const sr = row(rowsOf(worn), 'skins');
  check('衣装の ◆: 選んでいなくても出る・時刻・衣装の名前', kinds(worn) === 'cuts,camera,item,skins,item,lines,sounds,music' && sr.points!.map((x) => x.label).join() === '冬服,取り込んだときの見た目' && near(sr.points![0].at, base + 2) && sr.points![0].t === 2 && sr.points![0].itemId === a2.id && !sr.hint);

  const say: Pick = { kind: 'line', id: l1.id }; const m = row(rowsOf(S, say), 'mouth');
  check('口の行: 話す人の居るセリフを選ぶと、セリフのすぐ下に出る・口を選んでいる間も出たまま', kinds(S, say) === 'cuts,camera,item,item,lines,mouth,sounds,music' && kinds(S, { kind: 'mouth', lineId: l1.id, i: 0 }) === kinds(S, say) && kinds(S, say, c3) === PLAIN);
  check('口の塊: セリフの頭から終わりまで、すき間なく並ぶ・番号は口の印の番号', near(m.blocks[0].start, base + l1.start + l1.mouth[0].t) && near(m.blocks.at(-1)!.end, base + l1.start + l1.duration) && m.blocks.every((b, i) => i === 0 || near(b.start, m.blocks[i - 1].end)) && m.blocks.every((b) => b.kind === 'mouth' && b.id === l1.id && l1.mouth[b.i!].t === b.start - base - l1.start || near(l1.mouth[b.i!].t, b.start - base - l1.start, 1e-9)), `${m.blocks.length} 個`);
  const vowels: MouthKey[] = (['n', 'a', 'i', 'u', 'e', 'o'] as const).map((shape, i) => ({ t: i / 5, tag: shape === 'n' ? 'closed' : 'open', shape })); const named = row(rowsOf(E.setLineMouth(S, c2, l1.id, vowels, false), say), 'mouth').blocks;
  const plain = row(rowsOf(E.setLineMouth(S, c2, l1.id, [{ t: 0, tag: 'closed' }, { t: 0.2, tag: 'open' }, { t: 0.4, tag: 'closed' }], false), say), 'mouth').blocks;
  check('口の塊: 字は形の名前（形の無い口は「開き」）・閉じた口に印', named.map((b) => b.label).join() === '閉じ,あ,い,う,え,お' && named.map((b) => b.shut).join() === 'true,false,false,false,false,false' && plain.map((b) => b.label).join() === '閉じ,開き,閉じ' && m.blocks.map((b) => b.label).join('') === l1.mouth.map((k) => ({ n: '閉じ', a: 'あ', i: 'い', u: 'う', e: 'え', o: 'お' })[k.shape!] + (k.level !== undefined && k.level < 0.5 && k.shape !== 'n' ? '（小）' : '')).join(''), [named, plain, m.blocks].map((x) => x.map((b) => b.label).join()).join(' ／ '));
  const cutLine = E.setCutDuration(S, c2, l1.start + 0.5); const mc = row(buildRows(cutLine, c2, layoutOf(cutLine), say), 'mouth').blocks;
  check('口の塊: 短くしたカットでは、次のカットの上に出ない', mc.length > 0 && mc.every((b) => b.end <= base + l1.start + 0.5 + 1e-9));
  const mute = E.setLineMouth(S, c2, l1.id, [], true); check('口の行: 口の動きが無いセリフでは、そう書く', /口の動きがありません/.test(row(rowsOf(mute, say), 'mouth').hint ?? ''));

  // 吸着（目印・拍・カットの端・今の時刻）
  const t = snapTargets(rowsOf(setBeat(marked, { bpm: 100, offset: 0.1 })), 3.21, ''); const beats = beatTimes({ bpm: 100, offset: 0.1, beats: 4 }, 0, layoutOf(S).seconds);
  check('吸い付く時刻: 目印・拍・カットの端・今の時刻', [1, 4, 3.21, base, base + len, ...beats].every((x) => t.some((v) => near(v, x))) && t.every((v, i) => i === 0 || v > t[i - 1]));
  const both = rowsOf(worn, say); const ends = snapTargets(both, 0, ''); check('吸い付く時刻: 表情の端・着替えの時刻には付く・細かい口の印には付かない', ends.some((v) => near(v, base + 2)) && snapTargets(rowsOf(q), 0, '').some((v) => near(v, base + 4)) && !ends.some((v) => near(v, m.blocks[3].start)));
  check('吸い付く時刻: 一緒に引く仲間には付かない', !snapTargets(rowsOf(q), 0, new Set([fr.blocks[1].key])).some((v) => near(v, base + 4)) && !snapTargets(both, 0, `${a2.id}:2`).some((v) => near(v, base + 2)));
  check('付いた相手: ぴったり重なった時だけ、その時刻を返す', snapHit([0, 1, 2], 1) === 1 && snapHit([0, 1, 2], 0.5, 2) === 2 && snapHit([0, 1, 2], 1.01) === null && snapHit([], 0) === null);

  // 選び
  const points = [...mr.points!, ...sr.points!];
  check('選ぶ: 旗・◆ を選ぶと、それだけが選ばれている', points.every((x) => points.filter((y) => isPointPicked(pickOfPoint(x), y)).length === 1 && isPointPicked(pickOfPoint(x), x)) && !points.some((x) => isPointPicked({ kind: 'none' }, x)));
  const small = [...fr.blocks, ...m.blocks]; check('選ぶ: 表情・口の塊も、選んだ 1 つだけ', small.every((b) => small.filter((x) => isPicked(pickOf(b), x)).length === 1) && JSON.stringify(pickOf(m.blocks[2])) === JSON.stringify({ kind: 'mouth', lineId: l1.id, i: m.blocks[2].i }) && JSON.stringify(pickOf(fr.blocks[0])) === JSON.stringify({ kind: 'face', itemId: a2.id, id: fr.blocks[0].id }));
  check('選ぶと、右の欄の合う段が開く（表情・着替え = 3・口 = 4・目印 = 2）', stepFor(pickOf(fr.blocks[0]), q) === 3 && stepFor(pickOfPoint(sr.points![0]), worn) === 3 && stepFor(pickOf(m.blocks[0]), S) === 4 && stepFor(pickOfPoint(mr.points![0]), marked) === 2);
  check('拡大: ふだんの上限はそのまま・口を直す時だけ、もっと広げられる', clampZoom(1e9) === ZOOM_MAX && clampZoom(1e9, FOCUS_ZOOM_MAX) === FOCUS_ZOOM_MAX && FOCUS_ZOOM_MAX > ZOOM_MAX && clampZoom(0, FOCUS_ZOOM_MAX) === ZOOM_MIN && l2.duration * FOCUS_ZOOM_MAX > 1000);
}

// ---- sample ----
for (const [name, w, h] of [['縦', 1080, 1920], ['横', 1920, 1080], ['正方形', 1080, 1080]] as const) for (const fps of [24, 30]) {
  const p = sampleProject(E.newProject({ width: w, height: h, fps }));
  const late = p.cuts.flatMap((c) => c.lines.filter((l) => l.start < 0 || l.start + l.duration > c.duration + 1e-9).map((l) => l.text));
  const lap = p.cuts.some((c) => c.lines.some((l, i) => i > 0 && l.start < c.lines[i - 1].start + c.lines[i - 1].duration - 1e-9));
  check(`サンプル（${name}・${fps} コマ）: 大きさと速さは元の作品・セリフが全部入る・重ならない`, p.width === w && p.height === h && p.fps === fps && late.length === 0 && !lap && p.cuts.every((c) => c.lines.length > 0), late.join());
  const bad: string[] = [];
  for (const c of p.cuts) for (const i of c.items) if (i.kind === 'actor') { const m = p.cast.find((x) => x.id === i.castId); const ids = new Set(m ? castMotions(m).map((a) => a.id) : []); if (!i.motions.length) bad.push('動きなし'); for (const x of i.motions) if (!x.motionId || !ids.has(x.motionId) || x.start >= c.duration) bad.push(String(x.motionId)); }
  check(`サンプル（${name}・${fps} コマ）: 動きが全部ある・話し手がそのカットに居る`, bad.length === 0 && p.cuts.every((c) => c.lines.every((l) => l.actorId === null || c.items.some((i) => i.id === l.actorId && i.name === l.speaker))), bad.join());
}

// ---- pose-track ----
const input = (p: SceneProject, cut: number, item: number): TrackInput => { const c = p.cuts[cut]; const it = c.items[item] as ActorItem; return { member: p.cast.find((m) => m.id === it.castId)!, item: it, lines: c.lines.filter((l) => l.actorId === it.id), fps: p.fps }; };
const sig = (s: SolvedPose): string => JSON.stringify([s.bones, s.items.map((i) => [i.slot, i.attachment.id, i.m, i.alpha])]);
{
  // 人形は髪を持つので、前のコマに依る揺れも入る
  const base = S.cast[0].character;
  for (const [name, i] of [['アキ（動きが 3 つ）', 0], ['ハル', 1]] as const) {
    const inp = input(S, 1, i); const n = Math.round(S.cuts[1].duration * 30) + 10;
    const front = new PoseTrack(inp); const a = Array.from({ length: n }, (_, f) => sig(front.solve(f)));
    const back = new PoseTrack(inp); let ok = true; for (let f = n - 1; f >= 0; f--) if (sig(back.solve(f)) !== a[f]) ok = false;
    const any = new PoseTrack(inp); let same = true; for (let k = 0; k < 300; k++) { const f = (k * 7919 + 13) % n; if (sig(any.solve(f)) !== a[f]) same = false; }
    check(`姿勢（${name}）: 頭から順・後ろから・でたらめに見ても、同じコマは同じ姿勢`, ok && same, `${n} コマ`);
    check(`姿勢（${name}）: 動いている`, new Set(a).size > n / 2);
  }
  const one = new PoseTrack(input(S, 1, 0)); check('姿勢: 負のコマは最初のコマ・小数のコマは切り捨て', sig(one.solve(-5)) === sig(one.solve(0)) && sig(one.solve(10.9)) === sig(one.solve(10)));
  const m = one;
  check('作り直しの要らない入力が分かる', m.matches(input(S, 1, 0)) && m.matches(input(E.setCut(S, c2, { name: 'x' }), 1, 0)) && !m.matches(input(E.setLine(S, c2, S.cuts[1].lines[0].id, { start: 1 }), 1, 0))
    && !m.matches(input(E.putMotion(S, c2, a2.id, 1, null).p, 1, 0)) && !m.matches(input(S, 1, 1)) && m.matches(input(E.place(S, c2, a2.id, 0, { x: 0 }), 1, 0)));
  check('着せ替えなしなら、元のキャラそのもの', skinnedCharacter(base, null) === base);
}
/** 口に「開き」「閉じ」の 2 枚があるキャラ。 */
function talker(p: SceneProject): SceneProject {
  const c = p.cast[1].character; const v = c.slots.mouth.variants[0];
  const character: RigCharacter = { ...c, slots: { ...c.slots, mouth: { ...c.slots.mouth, variants: [{ ...v, id: 'mouth-c', name: '閉じ' }, { ...v, id: 'mouth-o', name: '開き' }] } } };
  return { ...p, cast: p.cast.map((m, i) => (i === 1 ? { ...m, character } : m)) };
}
const isOpen = (s: SolvedPose): boolean => s.items.some((i) => i.attachment.id === 'mouth-o');
{
  const p = talker(S); const inp = input(p, 1, 1); const line = inp.lines[0]; const tr = new PoseTrack(inp);
  const open = Array.from({ length: Math.round(p.cuts[1].duration * 30) }, (_, f) => isOpen(tr.solve(f)));
  const from = Math.round(line.start * 30); const to = Math.round((line.start + line.duration) * 30);
  check('口: セリフの前と後は閉じている', !open.slice(0, from).some(Boolean) && !open.slice(to).some(Boolean) && to < open.length);
  const talk = open.slice(from, to); check('口: セリフの間は開いたり閉じたりする', talk.filter(Boolean).length > 5 && talk.some((v, i) => i > 0 && talk[i - 1] && !v), `${talk.filter(Boolean).length} / ${talk.length} コマで開く`);
  check('口: ほかの人のセリフでは開かない', (() => { const q = E.setLine(p, c2, line.id, { actorId: a2.id }); const t = new PoseTrack(input(q, 1, 1)); return !open.some((_, f) => isOpen(t.solve(f))); })());
  // 開きの絵が無いキャラは、口の骨を伸ばす
  const c = S.cast[1].character; const shut = { ...S, cast: S.cast.map((m, i) => (i === 1 ? { ...m, character: { ...c, slots: { ...c.slots, mouth: { ...c.slots.mouth, variants: [c.slots.mouth.variants[0]] } } } } : m)) };
  const plain = new PoseTrack(input(shut, 1, 1)); const still = new PoseTrack({ ...input(shut, 1, 1), lines: [] });
  const mouth = (t: PoseTrack, f: number): string => JSON.stringify(t.solve(f).items.filter((i) => i.slot === 'mouth').map((i) => i.m));
  const moved = Array.from({ length: open.length }, (_, f) => mouth(plain, f) !== mouth(still, f));
  check('口: 開きの絵が無くても、セリフの間だけ口が動く', moved.slice(from, to).filter(Boolean).length > 5 && !moved.slice(0, from).some(Boolean) && !moved.slice(to).some(Boolean));
}
{
  // 24 秒の声（ナレーションの録音など）。0.5 秒ごとに開いて閉じる
  let p = talker(S); p = E.setCutDuration(p, c2, 30);
  const mouth: MouthKey[] = Array.from({ length: 96 }, (_, i) => ({ t: i / 4, tag: i % 2 ? 'closed' as const : 'open' as const }));
  p = E.setLine(p, c2, p.cuts[1].lines[1].id, { start: 0, duration: 24, mouth });
  p = { ...p, fps: 12 }; const inp = input(p, 1, 1); const tr = new PoseTrack({ ...inp, item: { ...inp.item, auto: { breath: 0, blink: 0, sway: 0 } } });
  const count = (a: number, b: number): number => { let n = 0; for (let f = a * 12; f < b * 12; f++) if (isOpen(tr.solve(f))) n++; return n; };
  const head = count(0, 19); const tail = count(20, 24);
  check('口: 20 秒より長いセリフでも、終わりまで口が動く', head > 0 && tail > 0, `0〜19 秒は ${head} コマ・20〜24 秒は ${tail} コマで開く`);
}
{
  // カットを分けた後ろでは、歩きが -0.1 秒から始まる。4 周ぶん前から歩いていたのと同じ姿勢のはず（髪は助走 1 秒の間の動きで決まる）
  const inp = input(S, 1, 0); const from = (start: number): PoseTrack => new PoseTrack({ ...inp, lines: [], item: { ...inp.item, motions: [{ id: 'v1', motionId: 'walk', start, speed: 1, blend: 0 }] } });
  const a = from(-0.1).pose(0).bones; const b = from(-0.1 - 0.9 * 4).pose(0).bones;
  const worst = Object.keys(b).map((k) => ({ k, d: Math.abs((a[k]?.rot ?? 0) - b[k].rot) })).sort((x, y) => y.d - x.d)[0];
  check('分けたカットの頭で、髪が跳ねない', worst.d < 1, `${worst.k} が ${worst.d.toFixed(1)} 度ずれる`);
}
{
  const list = castMotions(S.cast[0]); const find = (id: string) => list.find((a) => a.id === id) ?? null;
  const clips = [{ id: 'v1', motionId: 'idle', start: 0, speed: 1, blend: 0.2 }, { id: 'v2', motionId: 'walk', start: 1, speed: 2, blend: 0.5 }];
  check('効いている動き: 始まる時刻ちょうどから', clipIndexAt(clips, 0.99) === 0 && clipIndexAt(clips, 1) === 1 && clipIndexAt(clips, -0.1) === -1);
  const rot = (t: number, b: string): number => motionPose(clips, t, find).bones[b]?.rot ?? 0;
  let jump = 0; for (const b of ['armUpperL', 'legUpperL', 'legUpperR', 'chest']) for (let t = 0.8; t < 1.7; t += 0.01) jump = Math.max(jump, Math.abs(rot(t + 0.01, b) - rot(t, b)));
  check('動きの移り変わりで、骨が急に飛ばない', jump < 12, `0.01 秒で最大 ${jump.toFixed(1)} 度`);
  const walk = [{ ...clips[1], start: 0, blend: 0, speed: 1 }]; check('動きの速さ 2 倍 = 半分の時間で同じ姿勢', JSON.stringify(motionPose([{ ...walk[0], speed: 2 }], 0.2, find)) === JSON.stringify(motionPose(walk, 0.4, find)));
  check('知らない動き・動きなしは、基準の姿勢', Object.keys(motionPose([{ ...clips[0], motionId: 'zzz' }], 1, find).bones).length === 0 && Object.keys(motionPose([], 1, find).bones).length === 0);
  const a = motionPose(walk, 0.1, find); const b = motionPose(walk, 0.5, find); const h = blendPose(a, b, 0.5);
  check('混ぜる: 0 と 1 は元の姿勢・半分は真ん中', blendPose(a, b, 0) === a && blendPose(a, b, 1) === b && near(h.bones.legUpperL.rot, (a.bones.legUpperL.rot + b.bones.legUpperL.rot) / 2));
  const side = must(addMannequin(S, '横', 'side')).p.cast.at(-1)!; check('使える動きは、向きの合う物だけ', castMotions(side).length > 0 && castMotions(side).every((x) => x.views.includes('side')) && list.every((x) => x.views.includes('front')));
}

console.log(`\n${passes} passed, ${failures} failed`);
if (failures) process.exit(1);
