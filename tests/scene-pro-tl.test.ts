// Run with: node --experimental-strip-types --no-warnings tests/scene-pro-tl.test.ts
// 11 動画のタイムラインで直す計算（docs/assetmaker/pro-ui-spec.md §10）の試験: 口を直す・まとめて動かす・四角・再生範囲・頭出し・叩いて決める速さ・引いた先・1 手ずつの操作。
// 行・吸着・選びは scene-timeline.test.ts。
import type { MouthShape } from '../src/rig/types.ts';
import * as E from '../src/scene/edit.ts';
import { addFace, removeSkinKey, setFaceClip, setSkinKey } from '../src/scene/faces.ts';
import { BPM_MAX, BPM_MIN, addMarker, setBeat } from '../src/scene/markers.ts';
import { sampleProject } from '../src/scene/sample.ts';
import { createSceneStore } from '../src/scene/store.ts';
import type { SceneStore } from '../src/scene/store.ts';
import { layoutOf } from '../src/scene/timeline.ts';
import { buildRows, snapTargets } from '../src/scene/timeline-model.ts';
import type { TlBlock, TlPoint, TlRow } from '../src/scene/timeline-model.ts';
import { SCENE_MAX_MARKERS, SCENE_MAX_MOUTH } from '../src/scene/types.ts';
import type { ActorItem, FaceClip, Line, MouthKey, SceneProject } from '../src/scene/types.ts';
import * as A from '../src/scene/ui-tl-acts.ts';
import * as D from '../src/scene/ui-tl-drag.ts';
import * as T from '../src/scene/ui-tl-model.ts';
import * as M from '../src/scene/ui-tl-mouth.ts';

let passes = 0;
let failures = 0;
function check(name: string, ok: boolean, detail = ''): void {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
  if (ok) passes++; else failures++;
}
const near = (a: number | null | undefined, b: number, tol = 1e-6): boolean => typeof a === 'number' && Math.abs(a - b) <= tol;
const must = (r: E.Added): { p: SceneProject; id: string } => { if (r.id === null) throw new Error('足せませんでした'); return { p: r.p, id: r.id }; };
const seeded = (seed: number) => (): number => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const freeze = <V>(v: V): V => { if (v && typeof v === 'object' && !ArrayBuffer.isView(v) && !Object.isFrozen(v)) { Object.freeze(v); for (const x of Object.values(v)) freeze(x); } return v; };
const key = (t: number, shape?: MouthShape, level?: number): MouthKey => ({ t, tag: shape === 'n' ? 'closed' : 'open', ...(shape ? { shape } : {}), ...(level === undefined ? {} : { level }) });
const show = (m: readonly MouthKey[] | null | undefined): string => m?.map((k) => `${Math.round(k.t * 1000) / 1000}${k.shape ?? (k.tag === 'closed' ? '-' : '+')}${k.level === undefined ? '' : `*${k.level}`}`).join(' ') ?? 'null';

const S = freeze(sampleProject());
const [c1, c2, c3] = S.cuts.map((c) => c.id);
const aki = S.cuts[1].items[0].id; const haru = S.cuts[1].items[1].id; const base = layoutOf(S).spans[1].start / 30;
const [l1, l2] = S.cuts[1].lines;
const actorOf = (p: SceneProject, cut = c2, id = aki): ActorItem => p.cuts.find((c) => c.id === cut)!.items.find((i) => i.id === id) as ActorItem;
const lineOf = (p: SceneProject, id = l1.id): Line => p.cuts.flatMap((c) => c.lines).find((l) => l.id === id)!;

// ---- 1. 口を直す（§10.2） ----
{
  const word = freeze([key(0, 'n'), key(0.2, 'a'), key(0.5, 'i', 0.3), key(1, 'n')]);
  check('口の塊: 次の印まで・最後はセリフの終わりまで', JSON.stringify(M.mouthSpans({ mouth: word, duration: 1.5 }).map((s) => [s.i, s.start, s.end, s.label, s.shut])) === JSON.stringify([[0, 0, 0.2, '閉じ', true], [1, 0.2, 0.5, 'あ', false], [2, 0.5, 1, 'い（小）', false], [3, 1, 1.5, '閉じ', true]]));
  check('口の塊: セリフの外の印は出さない・番号はずれない', M.mouthSpans({ mouth: word, duration: 0.6 }).map((s) => `${s.i}:${s.end}`).join() === '0:0.2,1:0.5,2:0.6' && M.mouthSpans({ mouth: [], duration: 1 }).length === 0);

  check('境目: 1 コマに吸着する', show(M.moveEdge(word, 1, 0.314, 1.5, 30)) === '0n 0.3a 0.5i*0.3 1n', show(M.moveEdge(word, 1, 0.314, 1.5, 30)));
  check('境目: 隣の塊を 1 コマより短くしない', near(M.moveEdge(word, 1, -9, 1.5, 30)![1].t, 1 / 30) && near(M.moveEdge(word, 1, 9, 1.5, 30)![1].t, 0.5 - 1 / 30) && near(M.moveEdge(word, 3, 99, 1.5, 30)![3].t, 1.5 - 1 / 30));
  check('境目: 頭から始まる最初の塊には無い・頭より後ろから始まるなら頭まで引ける', !M.canMoveEdge(word, 0) && M.moveEdge(word, 0, 1, 1.5, 30) === null && M.canMoveEdge([key(0.2, 'a')], 0) && near(M.moveEdge([key(0.2, 'a'), key(0.4, 'n')], 0, -1, 1, 30)![0].t, 0) && !M.canMoveEdge(word, 4) && !M.canMoveEdge([], 0));
  const tight = [key(0, 'a'), key(1 / 30, 'i'), key(2 / 30, 'n')]; check('境目: 1 コマずつの所では、どちらへ引いても同じ所・1 コマの間も無ければ動かさない', [-1, 1].every((t) => show(M.moveEdge(tight, 1, t, 1, 30)) === show(tight)) && M.moveEdge([key(0, 'a'), key(0.02, 'i'), key(0.04, 'n')], 1, 1, 1, 30) === null);

  check('形: 替える・「閉じ」は閉じた印になる・開いた形へ戻せる', show(M.setShape(word, 1, 'o')) === '0n 0.2o 0.5i*0.3 1n' && M.setShape(word, 1, 'n')[1].tag === 'closed' && M.setShape(word, 0, 'e')[0].tag === 'open' && M.setShape(word, 0, 'e')[0].shape === 'e');
  check('形: 小さく開いた口は小さいまま・閉じると大きさは消える・同じ形なら同じ物', show(M.setShape(word, 2, 'u')) === '0n 0.2a 0.5u*0.3 1n' && !('level' in M.setShape(word, 2, 'n')[2]) && M.setShape(word, 1, 'a') === word && M.setShape(word, 9, 'a') === word);
  check('形: 形の無い「開き」「閉じ」にも、形を付けられる', M.setShape([key(0)], 0, 'a')[0].shape === 'a' && M.setShape([{ t: 0, tag: 'closed' }], 0, 'n')[0].shape === 'n');
  const small = M.setSmall(word, 1, true); check('大きさ: 小さく・ふつうに戻す（名前も「小」になる）', M.isSmall(small[1]) && M.mouthSpans({ mouth: small, duration: 1.5 })[1].label === 'あ（小）' && !('level' in M.setSmall(small, 1, false)[1]) && M.setSmall(word, 0, true) === word && M.setSmall([key(0)], 0, true).length === 1 && M.setSmall(word, 2, true) === word);

  const cut = M.splitMouth(word, 0.3, 1.5, 30); check('分ける: 同じ形の 2 つになり、後ろを指す', cut?.i === 2 && show(cut.mouth) === '0n 0.2a 0.3a 0.5i*0.3 1n', show(cut?.mouth));
  check('分ける: 境目・1 コマに満たない切れ端・外では分けない', M.splitMouth(word, 0.2, 1.5, 30) === null && M.splitMouth(word, 0.21, 1.5, 30) === null && M.splitMouth(word, 1.5, 1.5, 30) === null && M.splitMouth(word, 9, 1.5, 30) === null && M.splitMouth([key(0.5, 'a')], 0.1, 1, 30) === null && M.splitMouth([], 0, 1, 30) === null);
  check('分ける: 口の印の上限では分けない', M.splitMouth(Array.from({ length: SCENE_MAX_MOUTH }, (_, i) => key(i / 30, 'a')), SCENE_MAX_MOUTH / 30 + 1, 999, 30) === null);
  check('消す: 前の塊が延びる・最初を消すと次が頭まで延びる・最後の 1 つは消せない', show(M.dropMouth(word, 2)?.mouth) === '0n 0.2a 1n' && M.dropMouth(word, 2)?.i === 1 && show(M.dropMouth(word, 0)?.mouth) === '0a 0.5i*0.3 1n' && M.dropMouth(word, 0)?.i === 0 && M.dropMouth([key(0, 'a')], 0) === null && M.dropMouth(word, 9) === null);
  check('字: 細い塊では短く・もっと細ければ出さない', M.mouthText('あ（小）', 60) === 'あ（小）' && M.mouthText('あ（小）', 20) === 'あ' && M.mouthText('閉じ', 30) === '閉じ' && M.mouthText('閉じ', 16) === '閉' && M.mouthText('閉じ', 8) === '');

  // でたらめに直し続けても: 印は時刻の順・どの塊も 1 コマ以上・頭は動かない
  const rnd = seeded(11); let bad = ''; let n = 0;
  for (let round = 0; round < 60 && !bad; round++) {
    const fps = [12, 24, 30, 60][round % 4]; const seconds = Math.round((1 + rnd() * 3) * fps) / fps; let m: readonly MouthKey[] = [key(0, 'n'), key(Math.round(0.4 * fps) / fps, 'a')];
    for (let k = 0; k < 60 && !bad; k++) {
      const i = Math.floor(rnd() * m.length); const t = rnd() * seconds; const act = Math.floor(rnd() * 4); const was = show(m);
      if (act === 0) m = M.splitMouth(m, t, seconds, fps)?.mouth ?? m; else if (act === 1) m = M.moveEdge(m, i, t, seconds, fps) ?? m; else if (act === 2) m = M.setShape(m, i, 'aiueon'[Math.floor(rnd() * 6)] as MouthShape); else if (rnd() < 0.3) m = M.dropMouth(m, i)?.mouth ?? m;
      n++;
      const spans = M.mouthSpans({ mouth: m, duration: seconds });
      if (m[0].t !== 0 || spans.length !== m.length || spans.some((s) => s.end - s.start < 1 / fps - 1e-6) || spans.at(-1)!.end !== seconds) bad = `${act}: ${was} → ${show(m)}（${fps} コマ・${seconds} 秒）`;
    }
  }
  check(`口: でたらめに ${n} 回直しても、すき間も重なりも、1 コマより短い塊も出来ない`, bad === '', bad);
}

// ---- 2. まとめて動かす・消す（§10.5） ----
const FULL = freeze(((): { p: SceneProject; faces: string[]; sounds: string[]; marks: string[] } => {
  let p: SceneProject = must(E.addSound(S, { name: '鐘', mime: 'audio/wav', bytes: new Uint8Array(4), duration: 0.5 })).p; const s = p.sounds[0].id;
  const step = (r: E.Added): string => { p = r.p; return r.id!; };
  const faces = [step(addFace(p, c2, aki, 1, { name: '笑い' })), step(addFace(p, c2, aki, 3, { name: '怒り', duration: 1 }))];
  const sounds = [step(E.addClip(p, c2, s, 1)), step(E.addClip(p, c2, s, 2)), step(E.addClip(p, c3, s, 1))];
  const marks = [step(addMarker(p, 1)), step(addMarker(p, 3)), step(addMarker(p, 5))];
  return { p, faces, sounds, marks };
})());
const ref = { face: (i: number): T.TlRef => ({ kind: 'face', cutId: c2, itemId: aki, id: FULL.faces[i] }), sound: (i: number): T.TlRef => ({ kind: 'sound', cutId: i < 2 ? c2 : c3, id: FULL.sounds[i] }), mark: (i: number): T.TlRef => ({ kind: 'marker', cutId: null, id: FULL.marks[i] }), line: (l: Line): T.TlRef => ({ kind: 'line', cutId: c2, id: l.id }) };
const starts = (p: SceneProject, refs: readonly T.TlRef[]): string => refs.map((r) => Math.round((T.refStart(p, r) ?? NaN) * 1000) / 1000).join();
{
  const two = [ref.sound(0), ref.sound(1)];
  check('足し引き: 押した物を足す・もう一度で外す', T.toggleRef(two, ref.sound(2)).length === 3 && T.toggleRef(two, { ...ref.sound(0) }).map((r) => r.id).join() === FULL.sounds[1]);
  check('仲間: 同じカットの、同じ種類だけ（目印は全部が仲間）', T.sameGroup(two[0], two[1]) && !T.sameGroup(ref.sound(0), ref.sound(2)) && !T.sameGroup(ref.sound(0), ref.line(l1)) && T.sameGroup(ref.mark(0), ref.mark(2)));
  check('一緒に選べるのは、セリフ・効果音・表情・目印だけ', T.refOf({ kind: 'cut', cutId: c1, id: c1 }) === null && T.refOf({ kind: 'mouth', cutId: c2, id: l1.id }) === null && T.refOf({ kind: 'skin', cutId: c2, itemId: aki, id: '' }) === null && T.refOf(null) === null && T.refOfPick({ kind: 'item', id: aki }, c2) === null && [ref.face(0), ref.sound(0), ref.mark(0), ref.line(l1)].every((r) => T.sameRef(T.refOfPick(T.pickOfRef(r), c2)!, r)));

  const right = T.moveRefs(FULL.p, two, 0.5)!; check('動かす: 間を保ったまま、同じだけ動く（元の作品はそのまま）', starts(right, two) === '1.5,2.5' && starts(FULL.p, two) === '1,2' && starts(right, [ref.sound(2), ref.face(0)]) === starts(FULL.p, [ref.sound(2), ref.face(0)]));
  check('動かす: 端で止まり、間は縮まない', starts(T.moveRefs(FULL.p, two, -9)!, two) === '0,1' && ((): boolean => { const q = T.moveRefs(FULL.p, two, 99)!; const [a, b] = [T.refStart(q, two[0])!, T.refStart(q, two[1])!]; return near(b, S.cuts[1].duration - 1 / 30) && near(b - a, 1); })());
  check('動かす: 1 コマに満たなければ同じ物・もう無い物だけなら null', T.moveRefs(FULL.p, two, 0.01) === FULL.p && T.moveRefs(FULL.p, [{ kind: 'sound', cutId: c2, id: 'zz' }], 1) === null);
  const lines = [ref.line(l1), ref.line(l2)]; const ln = T.moveRefs(FULL.p, lines, 0.4)!; check('動かす: セリフ 2 つ', near(lineOf(ln, l1.id).start, l1.start + 0.4) && near(lineOf(ln, l2.id).start, l2.start + 0.4) && near(lineOf(ln, l1.id).duration, l1.duration));
  // 進む向きの先頭から置く: 間と同じだけ動かしても、仲間の元の場所とぶつからない
  const fs = [ref.face(0), ref.face(1)]; const ms = [ref.mark(0), ref.mark(1)];
  check('動かす: 仲間の間と同じだけ動かしても、途中でぶつからない', starts(T.moveRefs(FULL.p, fs, 2)!, fs) === '3,5' && starts(T.moveRefs(FULL.p, fs, -1)!, fs) === '0,2' && starts(T.moveRefs(T.moveRefs(FULL.p, ms, 1)!, ms, -2)!, ms) === '0,2');
  check('動かす: ほかの表情・目印と同じ時刻には置けない（null）', T.moveRefs(FULL.p, ms, 2) === null && T.moveRefs(FULL.p, [ref.face(0)], 2) === null && T.moveRefs(FULL.p, ms, 2 + 1 / 30) !== null);
  const marks = [0, 1, 2].map(ref.mark); check('動かす: 目印は作品の終わりまで', near(T.refStart(T.moveRefs(FULL.p, marks, 999)!, marks[2]), layoutOf(S).seconds) && starts(T.moveRefs(FULL.p, marks, -999)!, marks) === '0,2,4');

  const mixed = [ref.sound(0), ref.face(1), ref.mark(1), ref.line(l1)]; const q = T.removeRefs(FULL.p, mixed);
  check('消す: 種類が混ざっていても、選んだ物だけ消える', mixed.every((r) => T.refStart(q, r) === null) && [ref.sound(1), ref.sound(2), ref.face(0), ref.mark(0), ref.mark(2), ref.line(l2)].every((r) => T.refStart(q, r) !== null) && T.removeRefs(q, mixed) === q);

  // 前のカットから続いている表情（負の時刻）
  const cut = must(E.splitCut(FULL.p, c2, 3.5)); const late = cut.p.cuts[2].items[0] as ActorItem; const f = late.faces!.find((x) => x.name === '怒り')!;
  const moved = (T.moveFace(cut.p, cut.id, late.id, f.id, 1).cuts[2].items[0] as ActorItem).faces!.find((x) => x.id === f.id)!;
  check('分けたカットの表情: 動かすと、見えている長さのまま動く', f.start < 0 && near(f.duration! + f.start, 0.5) && near(moved.start, 1) && near(moved.duration, 0.5, 0.02), `${f.start.toFixed(2)}＋${f.duration} → ${moved.start.toFixed(2)}＋${moved.duration?.toFixed(2)}`);
}

// ---- 3. 四角で選ぶ ----
{
  const rows = buildRows(FULL.p, c2); const at = rows.map((_, i) => ({ top: i * 25, bottom: i * 25 + 25 })); const y = (kind: TlRow['kind'], n = 0): number => at[rows.indexOf(rows.filter((r) => r.kind === kind)[n])].top + 12;
  const names = (refs: readonly T.TlRef[]): string => refs.map((r) => r.kind).join();
  const all = T.rectRefs(rows, at, 0, 99, 0, 9999, 0.1); check('四角: 全部を囲むと、一緒に選べる物だけが全部入る', names(all) === 'marker,marker,marker,face,face,line,line,line,line,sound,sound,sound', names(all));
  check('四角: 掛かった行だけ・掛かった時刻だけ（引く向きはどちらでも同じ）', T.rectRefs(rows, at, base + 0.9, base + 1.6, y('sounds'), y('sounds') + 2, 0.1).map((r) => r.id).join() === FULL.sounds[0] && JSON.stringify(T.rectRefs(rows, at, base + 2.6, base + 0.9, y('sounds') + 2, y('sounds'), 0.1)) === JSON.stringify([ref.sound(0), ref.sound(1)]));
  check('四角: 旗は、旗の幅に掛かれば入る', T.rectRefs(rows, at, 1.05, 1.2, y('marks'), y('marks') + 1, 0.1).length === 1 && T.rectRefs(rows, at, 1.15, 1.2, y('marks'), y('marks') + 1, 0.1).length === 0);
  const hid = rows.map((r, i) => (r.kind === 'faces' ? { top: at[i].bottom + 3, bottom: at[i].bottom } : at[i]));
  check('四角: 上に付いた目印の後ろへ隠れた行（上の端が、下の端より下）は選ばない・ほかの行は同じ', names(T.rectRefs(rows, hid, 0, 99, 0, 9999, 0.1)) === 'marker,marker,marker,line,line,line,line,sound,sound,sound', names(T.rectRefs(rows, hid, 0, 99, 0, 9999, 0.1)));
  check('四角: 物の無い所・カットの行では、何も選ばない', T.rectRefs(rows, at, 0, 99, y('cuts'), y('cuts') + 1, 0.1).length === 0 && T.rectRefs(rows, at, 0, 0.05, y('sounds'), y('sounds') + 1, 0.1).length === 0);
}

// ---- 4. 再生範囲・頭出し・叩いて決める（§10.3・§10.4・§10.6） ----
{
  const r = (x: readonly [number, number]): string => x.join('-');
  check('範囲: I = ここから（終わりが無い・前にあるなら最後まで）', r(T.rangeIn(null, 10, 100)) === '10-100' && r(T.rangeIn([0, 50], 10, 100)) === '10-50' && r(T.rangeIn([0, 5], 10, 100)) === '10-100' && r(T.rangeIn(null, 99, 100)) === '99-100');
  check('範囲: O = このコマまで（始めが後ろにあるなら頭から）', r(T.rangeOut(null, 10, 100)) === '0-11' && r(T.rangeOut([5, 50], 10, 100)) === '5-11' && r(T.rangeOut([20, 50], 10, 100)) === '0-11' && r(T.rangeOut([5, 50], 99, 100)) === '5-100' && r(T.rangeOut([10, 50], 10, 100)) === '10-11');
  check('範囲: 目盛りを引く向きはどちらでも・1 コマより短くしない・外へ出ない', r(T.rangeOf(10, 30, 100)) === '10-30' && r(T.rangeOf(30, 10, 100)) === '10-30' && r(T.rangeOf(10, 10, 100)) === '10-11' && r(T.rangeOf(-9, 999, 100)) === '0-100' && r(T.rangeOf(100, 100, 100)) === '99-100');

  const l = layoutOf(FULL.p); const stops = [0, 30, l.spans[1].start, 90, 150, l.spans[2].start, l.frames - 1].sort((a, b) => a - b);
  const fwd: number[] = []; for (let f = 0, k = 0; k < 20; k++) { const n = T.stopFrame(FULL.p, f, 1); if (n === f) break; fwd.push(n); f = n; }
  const back: number[] = []; for (let f = l.frames - 1, k = 0; k < 20; k++) { const n = T.stopFrame(FULL.p, f, -1); if (n === f) break; back.push(n); f = n; }
  check('頭出し: 目印とカットの頭を順にたどる・行きと帰りで同じ所に止まる', fwd.join() === stops.slice(1).join() && back.join() === stops.slice(0, -1).reverse().join(), fwd.join());
  check('頭出し: 端では動かない', T.stopFrame(FULL.p, 0, -1) === 0 && T.stopFrame(FULL.p, l.frames - 1, 1) === l.frames - 1);

  const tap = (gap: number, n: number, from = 1000): number[] => { let t: number[] = []; for (let i = 0; i < n; i++) t = T.addTap(t, from + i * gap); return t; };
  check('叩く: 4 回目で決まる・平均の速さ', T.tapBpm(tap(500, 3)) === null && T.tapBpm(tap(500, 4)) === 120 && T.tapBpm(tap(600, 8)) === 100 && T.tapBpm([]) === null);
  check('叩く: 揺れても、間の平均で落ち着く', T.tapBpm([0, 520, 980, 1510, 1990, 2500]) === 120);
  check('叩く: 間が空いたら数え直す・新しい 16 回だけ見る', T.addTap(tap(500, 6), 1000 + 5 * 500 + 2600).length === 1 && T.addTap(tap(500, 6), 1000 + 5 * 500 + 2400).length === 7 && tap(500, 40).length === 16);
  check('叩く: 速すぎ・遅すぎは範囲の端・同じ時刻では決めない', T.tapBpm(tap(50, 6)) === BPM_MAX && T.tapBpm(tap(2100, 5)) === BPM_MIN && T.tapBpm([5, 5, 5, 5]) === null);
}

// ---- 5. 引いた先（吸着・1 手の名前） ----
{
  const rows = buildRows(setBeat(FULL.p, { bpm: 60, offset: 0.25 }), c2); const row = (k: TlRow['kind']): TlRow => rows.find((r) => r.kind === k)!; const tg = snapTargets(rows, 0.7, 'x'); const tol = 0.05;
  const flag: TlPoint = row('marks').points![0];
  const m = D.dragPoint(FULL.p, flag, 1.23, tg, tol); check('目印: 拍に付いて、付いた相手を返す', near(T.refStart(m.next, ref.mark(0)), Math.round(2.25 * 30) / 30) && near(m.snap, 2.25) && m.label === '目印を動かす' && JSON.stringify(m.pick) === JSON.stringify({ kind: 'marker', id: FULL.marks[0] }));
  const free = D.dragPoint(FULL.p, flag, 1.23, tg, 0); check('目印: Alt（許し 0）なら付かない', near(T.refStart(free.next, ref.mark(0)), Math.round(2.23 * 30) / 30) && free.snap === null);
  check('目印: 別の目印の所へは動かない', D.dragPoint(FULL.p, flag, 2, [], 0).next === FULL.p);
  const stuck = (dt: number): boolean => D.dragPoint(FULL.p, flag, dt, [], 0).stuck === true;
  check('目印: 別の目印の所では「置けなかった」印（引いている間は、置けた所のまま待つ）・1 コマ隣・元の所・作品の端では付かない', stuck(2) && stuck(4) && ![0, 0.01, 2 - 1 / 30, 2 + 1 / 30, 2.5, -99, 99].some(stuck), [0, 0.01, 2 - 1 / 30, 2, 2 + 1 / 30, 2.5, 4, -99, 99].map((t) => `${t.toFixed(2)}:${stuck(t)}`).join(' '));

  const worn = setSkinKey(setSkinKey(FULL.p, c2, aki, 1, 'skin2'), c2, aki, 4, 'skin1'); const dia = buildRows(worn, c2).find((r) => r.kind === 'skins')!.points![0];
  const s = D.dragPoint(worn, dia, 0.5, [], 0); check('着替え: カットの中の時刻で動き、選びも新しい時刻を指す', actorOf(s.next).skinKeys!.map((k) => k.t).join() === '1.5,4' && s.pick?.kind === 'skin' && s.pick.t === 1.5 && s.label === '着替えの時刻');
  const edge = D.dragPoint(worn, dia, 99, [], 0); check('着替え: カットの外へは出ない（選びも、置いた所を指す）', edge.pick?.kind === 'skin' && near(edge.pick.t, S.cuts[1].duration - 1 / 30) && actorOf(edge.next).skinKeys!.some((k) => near(k.t, S.cuts[1].duration - 1 / 30)));

  const [smile, angry]: TlBlock[] = row('faces').blocks; const faceOf = (p: SceneProject, i: number): FaceClip => actorOf(p).faces!.find((x) => x.id === FULL.faces[i])!;
  const fm = D.dragFace(FULL.p, angry, 0.52, [base + 3.5], tol); check('表情: 引いて動かす・頭が付く・長さはそのまま', near(faceOf(fm.next, 1).start, 3.5) && near(faceOf(fm.next, 1).duration, 1) && near(fm.snap, base + 3.5) && fm.label === '表情の時刻');
  check('表情: カットの頭で止まる・元の所へ戻せば何もしない', near(faceOf(D.dragFace(FULL.p, angry, -99, [], 0).next, 1).start, 0) && D.dragFace(FULL.p, angry, 0.01, [], 0).next === FULL.p);
  const held = (dt: number): boolean => D.dragFace(FULL.p, angry, dt, [], 0).stuck === true;
  check('表情: ほかの表情と同じ始まりでは「置けなかった」印・通り過ぎれば置ける・元の所・カットの端では付かない', held(-2) && D.dragFace(FULL.p, angry, -2, [], 0).next === FULL.p && ![0, 0.01, -2 + 1 / 30, -2 - 1 / 30, -2.5, -99, 99].some(held), [0, -2 + 1 / 30, -2, -2 - 1 / 30, -99, 99].map((t) => `${t.toFixed(2)}:${held(t)}`).join(' '));
  // 前のカットから続いている段を、次の段の頭へ引く: 始まりは断られるのに長さだけ縮んで、見えない段になってはいけない
  const cut = must(E.splitCut(must(addFace(FULL.p, c2, aki, 5, { name: '次', duration: 1 })).p, c2, 3.5)); const after = buildRows(cut.p, cut.id).find((r) => r.kind === 'faces')!.blocks.filter((b) => b.cutId === cut.id);
  const over = D.dragFace(cut.p, after[0], 1.5, [], 0); check('分けたカットで続いている表情を、次の表情の頭へ引いても、消えない', after.length === 2 && near(after[1].start - after[0].start, 1.5) && over.stuck === true && over.next === cut.p && [0, -1].every((dt) => { const r = D.dragFace(cut.p, after[0], dt, [], 0); return !r.stuck && r.next === cut.p; }), `${after.map((b) => `${b.label} ${b.start.toFixed(2)}〜${b.end.toFixed(2)}`).join('・')} → ${over.stuck}`);
  const wide = D.resizeFace(FULL.p, angry, 0.5, [], 0); check('表情: 右の端で長さ・カットの終わりで止まる・1 コマより短くならない', near(faceOf(wide.next, 1).duration, 1.5) && wide.label === '表情の長さ' && near(faceOf(D.resizeFace(FULL.p, angry, 99, [], 0).next, 1).duration, S.cuts[1].duration - 3) && near(faceOf(D.resizeFace(FULL.p, angry, -99, [], 0).next, 1).duration, 1 / 30));
  const trimmed = D.resizeFace(FULL.p, smile, -0.5, [], 0); check('表情: 長さを決めていない段を縮めると決まり、次の表情まで戻すと「決めない」に戻る', faceOf(FULL.p, 0).duration === null && near(faceOf(trimmed.next, 0).duration, 1.5) && faceOf(D.resizeFace(FULL.p, smile, 0, [], 0).next, 0).duration === null && D.resizeFace(setFaceClip(FULL.p, c2, aki, FULL.faces[0], { duration: 2 }), smile, 0, [], 0).next.cuts[1] !== undefined);

  const pair = [ref.sound(0), ref.sound(1)]; const x = { kind: 'sound' as const, start: base + 1, end: base + 1.5 };
  const g = D.dragGroup(FULL.p, pair, x, 0.48, [base + 2], tol)!; check('まとめて: 掴んだ物の端が付き、仲間も同じだけ動く', starts(g.next, pair) === '1.5,2.5' && near(g.snap, base + 2) && g.label === '2 個をまとめて動かす', starts(g.next, pair));
  check('まとめて: 動かせる仲間が 1 つだけなら、ふつうの手の名前', D.dragGroup(FULL.p, [ref.sound(0)], x, 0.3, [], 0)?.label === '効果音の時刻');
  check('まとめて: 置けない所では null（呼ぶ側は、前の所のまま待つ）', D.dragGroup(FULL.p, [ref.mark(0), ref.mark(1)], { kind: 'marker', start: 1, end: 1 }, 2, [], 0) === null);

  const talk = E.setLineMouth(FULL.p, c2, l1.id, [key(0, 'n'), key(0.5, 'a'), key(1, 'i')], false);
  const e = D.dragMouthEdge(talk, c2, l1.id, 1, 0.21); check('口の境目: コマに合い、再生位置も境目へ付いてくる・手で直した印が付く', near(lineOf(e.next).mouth[1].t, 0.7, 0.02) && e.frame === Math.round((base + l1.start + lineOf(e.next).mouth[1].t) * 30) && lineOf(e.next).mouthByHand === true && lineOf(talk).mouthByHand !== true && e.label === '口の境目');
  check('口の境目: 動かせない所・無いセリフ・元のコマへ戻した時は何もしない', D.dragMouthEdge(talk, c2, l1.id, 1, 0.01).next === talk && D.dragMouthEdge(talk, c2, l1.id, 0, 1).next === talk && D.dragMouthEdge(talk, c2, 'zz', 1, 1).next === talk && D.dragMouthEdge(talk, c2, l1.id, 9, 1).next === talk);
}

// ---- 6. 選んでいる物への操作（1 つの操作 = 1 手） ----
{
  const said: string[] = []; const say = (m: string): void => { said.push(m); };
  const talk = E.setLineMouth(FULL.p, c2, l1.id, [key(0, 'n'), key(0.5, 'a'), key(1.5, 'i')], false); const f0 = Math.round((base + l1.start) * 30);
  const open = (p: SceneProject, i: number | null, frame: number): SceneStore => { const st = createSceneStore(p); st.setView({ frame }); if (i !== null) st.setView({ pick: { kind: 'mouth', lineId: l1.id, i } }); said.length = 0; return st; };
  const now = (st: SceneStore): string => show(lineOf(st.project).mouth); const undoAll = (st: SceneStore): number => { let n = 0; while (st.canUndo) { st.undo(); n++; } return n; };
  const picked = (st: SceneStore): number | null => (st.view.pick.kind === 'mouth' ? st.view.pick.i : null);

  const a = open(talk, 1, f0 + 30); A.shapeMouth(a, 'o'); check('口の形: 1 手・手で直した印・選んだまま', now(a) === '0n 0.5o 1.5i' && a.undoLabel === '口の形' && lineOf(a.project).mouthByHand === true && picked(a) === 1);
  a.undo(); check('口の形: 元に戻すと、手で直した印も消える', now(a) === '0n 0.5a 1.5i' && lineOf(a.project).mouthByHand !== true);
  const b = open(talk, 1, f0 + 30); check('S: 口を選んでいれば口を分けて、後ろを選ぶ（カットは分けない）', A.splitPickedMouth(b, say) && now(b) === '0n 0.5a 1a 1.5i' && picked(b) === 2 && b.project.cuts.length === 3 && b.undoLabel === '口を分ける' && undoAll(b) === 1);
  const c = open(talk, 1, f0); check('S: 再生位置が境目なら、分けずに知らせる（カットも分けない）', A.splitPickedMouth(c, say) && !c.canUndo && /再生位置/.test(said[0] ?? ''), said.join());
  const d = open(talk, null, f0 + 30); d.setView({ pick: { kind: 'line', id: l1.id } }); check('S: 口を選んでいなければ、何もしない（カットを分ける方へ）', !A.splitPickedMouth(d, say) && !d.canUndo && said.length === 0);
  const e = open(talk, 1, f0 + 30); A.dropPickedMouth(e, say); check('消す: 前の形が延びて、前を選ぶ', now(e) === '0n 1.5i' && picked(e) === 0 && e.undoLabel === '口を消す');
  A.dropPickedMouth(e, say); A.dropPickedMouth(e, say); check('消す: 最後の 1 つは残して、代わりのやり方を知らせる', now(e) === '0i' && /「閉じ」/.test(said.at(-1) ?? ''), said.join());
  const g = open(talk, 1, f0 + 9); A.startMouthHere(g, say); check('ここから始める: 境目が今の時刻へ', now(g) === '0n 0.3a 1.5i' && g.undoLabel === '口の境目', now(g));
  A.startMouthHere(g, say); const far = open(talk, 1, f0 + 60); const same = said.length; A.startMouthHere(far, say); check('ここから始める: もうそこから始まっている・離れた所では、訳を知らせて動かさない', undoAll(g) === 1 && !far.canUndo && same === 0 && /途中へ動かしてから/.test(said[0] ?? ''), said.join());
  const h = open(talk, 1, f0 + 30); A.sizeMouth(h, true); check('小さく開く・ふつうに開く', now(h) === '0n 0.5a*0.35 1.5i' && (A.sizeMouth(h, false), now(h) === '0n 0.5a 1.5i') && undoAll(h) === 2);

  // 元に戻す・やり直すの後の選び（panel.ts の history と同じ順で呼ぶ）
  const step = (st: SceneStore, d: 'undo' | 'redo'): void => { const was = { project: st.project, view: st.view }; st[d](); A.repick(st, was); };
  const last = open(talk, 2, f0 + 60); A.splitPickedMouth(last, say); const split = picked(last); step(last, 'undo');
  check('最後の口を分けて元に戻しても、口を選んだまま（次の S がカットを分けない・Delete がセリフを消さない）', split === 3 && picked(last) === 2 && A.splitPickedMouth(last, say) && last.project.cuts.length === 3 && picked(last) === 3, JSON.stringify(last.view.pick));
  const mid = open(talk, 1, f0 + 30); A.splitPickedMouth(mid, say); step(mid, 'undo'); const back1 = picked(mid); step(mid, 'redo');
  check('途中の口を分けて元に戻すと、分ける前の口（隣の口ではない）・やり直すと、分けた後ろ', back1 === 1 && picked(mid) === 2, `${back1} / ${picked(mid)}`);
  const drop = open(talk, 1, f0 + 30); A.dropPickedMouth(drop, say); step(drop, 'undo'); check('口を消して元に戻すと、消した口を選んでいる', now(drop) === now(open(talk, 1, f0)) && picked(drop) === 1);
  const away = open(talk, 1, f0 + 30); A.splitPickedMouth(away, say); away.setView({ frame: f0 + 100 }); step(away, 'undo'); check('再生位置がセリフの外でも、選んでいた口の所へ戻る', away.view.pick.kind === 'mouth' && picked(away) === 1, JSON.stringify(away.view.pick));
  const other = (i: number, frame: number): number | null => { const st = open(talk, 1, f0 + 30); A.splitPickedMouth(st, say); st.setView({ pick: { kind: 'mouth', lineId: l1.id, i }, frame }); step(st, 'undo'); return picked(st); };
  check('分けたのとは別の口を選んでから元に戻すと、その口を選んだまま（番号がずれても・再生位置がほかの口でも）', other(0, f0 + 60) === 0 && other(3, f0 + 5) === 2, `${other(0, f0 + 60)} / ${other(3, f0 + 5)}`);
  const shape = open(talk, 1, f0 + 60); A.shapeMouth(shape, 'o'); step(shape, 'undo'); check('口の数が変わらない手を戻した時は、選びはそのまま（再生位置が別の口でも）', picked(shape) === 1);
  const far2 = open(talk, 1, f0 + 30); A.shapeMouth(far2, 'o'); far2.setView({ cutId: c1 }); step(far2, 'undo'); const there = far2.view; far2.setView({ cutId: c1 }); step(far2, 'redo'); check('別のカットの手を戻した時は、口を選び直さない（そのカットが開くだけ）', there.cutId === c2 && there.pick.kind === 'none' && far2.view.pick.kind === 'none', JSON.stringify(there.pick));
  const two = setSkinKey(setSkinKey(FULL.p, c2, aki, 2, 'skin2'), c2, aki, 4, 'skin1'); const dress = (to: number): SceneStore => { const st = createSceneStore(two); st.setView({ cutId: c2, pick: { kind: 'skin', itemId: aki, t: 2 }, frame: Math.round((base + to) * 30) }); A.moveSkinHere(st); return st; };
  const at = (st: SceneStore): string => (st.view.pick.kind === 'skin' ? `◆${Math.round(st.view.pick.t * 100) / 100}` : st.view.pick.kind); const m3 = dress(3); const put3 = at(m3); step(m3, 'undo'); const un3 = at(m3); step(m3, 'redo');
  check('着替えを動かして元に戻しても、その ◆ を選んだまま（次の Delete がキャラを消さない）・やり直しても付いていく', put3 === '◆3' && un3 === '◆2' && at(m3) === '◆3', [put3, un3, at(m3)].join());
  const m4 = dress(4); const put4 = `${at(m4)}/${actorOf(m4.project).skinKeys!.length}`; step(m4, 'undo'); check('ほかの ◆ の上へ動かして入れ替えた手を戻すと、動かした方の ◆ を選ぶ', put4 === '◆4/1' && at(m4) === '◆2' && actorOf(m4.project).skinKeys!.length === 2, `${put4} → ${at(m4)}`);
  const both = createSceneStore(two); both.setView({ cutId: c2 }); both.commit(removeSkinKey(two, c2, aki, 4), '着替えを消す'); both.setView({ pick: { kind: 'skin', itemId: aki, t: 2 } }); step(both, 'undo'); check('別の ◆ が戻ってきた時は、選んでいた ◆ のまま', at(both) === '◆2' && actorOf(both.project).skinKeys!.length === 2, at(both));
  const fresh = createSceneStore(FULL.p); fresh.setView({ cutId: c2 }); fresh.commit(setSkinKey(FULL.p, c2, aki, 2, 'skin2'), '着替え'); fresh.setView({ pick: { kind: 'skin', itemId: aki, t: 2 } }); step(fresh, 'undo'); check('足した着替えを元に戻した時は、選び直す ◆ が無い（store の決まりのまま、持ち主へ）', at(fresh) === 'item');

  const worn = setSkinKey(FULL.p, c2, aki, 1, 'skin2'); const w = createSceneStore(worn); w.setView({ frame: Math.round((base + 2) * 30) }); w.setView({ pick: { kind: 'skin', itemId: aki, t: 1 } });
  A.moveSkinHere(w); check('着替え: 今の時刻へ動かす・選んだまま', actorOf(w.project).skinKeys![0].t === 2 && w.view.pick.kind === 'skin' && w.view.pick.t === 2 && w.undoLabel === '着替えの時刻' && (A.moveSkinHere(w), undoAll(w) === 1));

  const m = createSceneStore(S); m.setView({ frame: 45 }); const first = A.markHere(m, say); const again = A.markHere(m, say);
  check('M: 今の時刻に打って選ぶ・もう一度なら「名前を付ける」合図（手は積まない）', first === 'new' && again === 'again' && m.project.markers?.length === 1 && near(m.project.markers[0].t, 1.5) && m.view.pick.kind === 'marker' && m.undoLabel === '目印を打つ' && undoAll(m) === 1);
  const old = createSceneStore(addMarker(S, 1.5).p); old.setView({ frame: 45 }); check('M: 前からある目印の所では、まず選ぶ', A.markHere(old, say) === 'new' && old.view.pick.kind === 'marker' && !old.canUndo && A.markHere(old, say) === 'again');
  const many = createSceneStore({ ...S, markers: Array.from({ length: SCENE_MAX_MARKERS }, (_, i) => ({ id: `z${i}`, t: i / 30, name: '' })) }); many.setView({ frame: 250 }); said.length = 0;
  check('M: 上限なら、打てない訳と次の手を知らせる', A.markHere(many, say) === null && /200 個まで/.test(said[0] ?? '') && !many.canUndo, said.join());

  const r = createSceneStore(S); const n = layoutOf(S).frames; r.setView({ frame: 20 }); A.rangeHere(r, 'in'); const from = r.view.range?.join(); r.setView({ frame: 80 }); A.rangeHere(r, 'out');
  check('I・O: 今のコマから今のコマまで・元に戻す手には積まない', from === `20,${n}` && r.view.range?.join() === '20,81' && !r.canUndo);
  const del = createSceneStore(FULL.p); A.removeMany(del, [ref.sound(0), ref.mark(0), ref.face(0)]); check('まとめて消す: 1 手で戻る', del.undoLabel === '3 個を消す' && T.refStart(del.project, ref.mark(0)) === null && undoAll(del) === 1 && del.project === FULL.p);
}

// ---- 7. もう 1 人の表情・別のカットが動かない ----
{
  const q = must(addFace(FULL.p, c2, haru, 1, { name: '別の人' })); const other = actorOf(q.p, c2, haru).faces;
  const moved = T.moveRefs(q.p, [ref.face(0), ref.face(1)], 0.7)!; check('まとめて動かしても、ほかの人の表情・ほかのカットは同じ物のまま', actorOf(moved, c2, haru).faces === other && moved.cuts[0] === q.p.cuts[0] && moved.cuts[2] === q.p.cuts[2]);
}

console.log(`\n${passes} passed, ${failures} failed`);
if (failures) process.exit(1);
