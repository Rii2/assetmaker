// Run with: node --experimental-strip-types --no-warnings tests/scene-timeline.test.ts
// 11 動画のタイムラインの計算（timeline-model）・サンプルの作品（sample）・キャラの姿勢（pose-track）の試験。
import type { RigCharacter, SolvedPose } from '../src/rig/types.ts';
import * as E from '../src/scene/edit.ts';
import { PoseTrack, blendPose, castMotions, clipIndexAt, motionPose, skinnedCharacter } from '../src/scene/pose-track.ts';
import type { TrackInput } from '../src/scene/pose-track.ts';
import { addMannequin, sampleProject } from '../src/scene/sample.ts';
import type { Pick } from '../src/scene/store.ts';
import { ZOOM_MAX, ZOOM_MIN, buildRows, clampZoom, dropIndex, fitZoom, isPicked, localOf, motionName, pickOf, snapBlock, snapTargets, snapTo, stepFor, tickStep } from '../src/scene/timeline-model.ts';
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
