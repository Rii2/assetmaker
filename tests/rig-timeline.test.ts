// Run with: node --experimental-strip-types --no-warnings tests/rig-timeline.test.ts
// TIMELINE: タイムラインの純粋な計算（timeline-model.ts・timeline-axis.ts・timeline-select.ts・timeline-lanes.ts）の試験。
import { readFileSync } from 'node:fs';
import { boneOrder, boneDef } from '../src/rig/family.ts';
import { listRefs, moveRefs, scaleRefs } from '../src/rig/key-ops.ts';
import { newMotion, setDuration, setKeysAt } from '../src/rig/motion-edit.ts';
import { KEY_SNAP } from '../src/rig/pose-types.ts';
import type { AnyRef } from '../src/rig/pose-types.ts';
import { setAlpha, setSwap, setZ } from '../src/rig/slot-keys.ts';
import {
  BAR_MIN_PX, EDGE_PX, MAX_PPS, barDrag, barHit, barSpan, clampWin, edgeSpeed, fullWin, isFull, laneOffset, laneVars, laneWidth, minSpan, panWin, revealWin, ticksIn, winX, zoomWin,
} from '../src/rig/timeline-axis.ts';
import type { TimeWin } from '../src/rig/timeline-axis.ts';
import { BLOCK_EDGE, BLOCK_TEXT_MIN, blockAt, blockText, eventFlags, eventLabel, flagTexts, isBlock, isFlag, rowMarks, slotRowsOf, swapBlocks, toneOf, zStep } from '../src/rig/timeline-lanes.ts';
import { isFixedMark, rangeDrag, rangeWith, refsInBox, scaleFactor, selectionSpan, usedFactor } from '../src/rig/timeline-select.ts';
import {
  ALL_BONES, BAND_H, BAR_H, CLOSED_H, COMPACT_W, DONE_W, GROUPS, HIT_TOL, KEEP_STAGE_H, MORE_W, NAME_MIN_W, OPEN_MAX_H, ROW_H, SOUND_H, TOP_ITEMS, TRACK_PAD,
  adjacentMarkIndex, buildMarks, buildRows, dragDt, fitHeight, groupLabel, hitMark, markPart, markSelected, planTopRow, pruneSelection, pxPerSec, refId, sameKeyTimes, selectMark, snapT, ticks,
  placePop, rovingIndex, rulerKeyTarget, snapNear, stepKeyTime, timeToX, totalHeight, xToTime,
} from '../src/rig/timeline-model.ts';
import { labelFor } from '../src/rig/family.ts';
import { FACE_CONTROLS, REST_BONE } from '../src/rig/types.ts';
import { rangeParts } from '../src/rig/ui-timeline-ruler.ts';
import type { FramePose, RigAnimation } from '../src/rig/types.ts';

let passes = 0;
let failures = 0;
function check(name: string, ok: boolean, detail = ''): void {
  if (ok) { passes++; console.log(`  PASS  ${name}`); } else { failures++; console.log(`  FAIL  ${name}${detail ? ' — ' + detail : ''}`); }
}
const near = (a: number, b: number, e = 1e-9): boolean => Math.abs(a - b) <= e;
const boneName = (v: 'front' | 'side') => (b: string): string => labelFor(v, boneDef(b)!.name);
const pose = (rots: Record<string, number>): FramePose => ({ bones: Object.fromEntries(Object.entries(rots).map(([k, v]) => [k, { ...REST_BONE, rot: v }])), slots: {} });
const base = (dur = 2, loop = false): RigAnimation => newMotion('front', { name: 't', duration: dur, loop, id: 'user-00000001' });

// ---- 時刻 ↔ x ----
{
  for (const [dur, w] of [[1, 300], [2, 640], [20, 900], [0.25, 120]] as const) {
    let ok = true;
    for (let i = 0; i <= 20; i++) { const t = (dur * i) / 20; if (!near(xToTime(timeToX(t, dur, w), dur, w), t, 1e-9)) ok = false; }
    check(`時刻 → x → 時刻の往復（長さ ${dur} 秒・幅 ${w}）`, ok);
  }
  check('0 秒は左の余白・長さは右の余白', near(timeToX(0, 2, 500), TRACK_PAD) && near(timeToX(2, 2, 500), 500 - TRACK_PAD));
  check('範囲の外は端に収まる', timeToX(-1, 2, 500) === TRACK_PAD && timeToX(9, 2, 500) === 500 - TRACK_PAD && xToTime(-50, 2, 500) === 0 && xToTime(9999, 2, 500) === 2);
  check('1 秒の px', near(pxPerSec(2, 500), (500 - TRACK_PAD * 2) / 2));
  check('吸着: 1/24 の倍数・0〜長さ', near(snapT(0.51, 2), 12 / 24) && snapT(-1, 2) === 0 && snapT(9, 2) === 2 && near(snapT(0.03, 2), 1 / 24));
  check('吸着: 数でない値は 0', snapT(NaN, 2) === 0);
}

// ---- 目盛り ----
{
  const t = ticks(2, 640);
  check('2 秒・幅 640: 0.25 秒ごと = 9 本', t.length === 9, String(t.length));
  check('太線は 0・1・2 秒の 3 本でラベルは "0" "1" "2"', t.filter((x) => x.major).length === 3 && t.filter((x) => x.label !== null).map((x) => x.label).join() === '0,1,2');
  check('細線にはラベルが無い', t.filter((x) => !x.major).every((x) => x.label === null));
  check('時刻は昇順', t.every((x, i) => i === 0 || x.t > t[i - 1].t));
  const dense = ticks(20, 300);
  check('20 秒・幅 300: 細線を省く（1 秒 14 px → 0.25 秒は 3.5 px）', dense.every((x) => x.major) && dense.length === 21, String(dense.length));
  check('20 秒・幅 300: 数字を間引く（1 秒 14 px < 28 → 2 秒おき）', dense.filter((x) => x.label !== null).length === 11, dense.filter((x) => x.label !== null).map((x) => x.label).join());
  const sparse = ticks(1.5, 700);
  check('1.5 秒: 細線は 1.5 まで（7 本）', sparse.length === 7 && near(sparse[6].t, 1.5), String(sparse.length));
  check('長さ 0 は空', ticks(0, 500).length === 0);
  // 境目: 0.25 秒が 5 px になる幅
  const w5 = (dur: number): number => 5 * 4 * dur + TRACK_PAD * 2; // 1 秒 20 px
  check('細線の境目: 0.25 秒 = 5 px で出す・4.9 px で省く', ticks(4, w5(4)).some((x) => !x.major) && !ticks(4, w5(4) - 0.4 * 4).some((x) => !x.major));
}

// ---- 行 ----
{
  const bn = boneName('front');
  const rows0 = buildRows({ view: 'front', openAll: false, openGroups: new Set(), compact: false, boneName: bn });
  check('既定は「全部」の 1 行', rows0.length === 1 && rows0[0].id === 'all' && rows0[0].kind === 'all' && rows0[0].label === '全部' && !rows0[0].expanded && rows0[0].expandable);
  const rows1 = buildRows({ view: 'front', openAll: true, openGroups: new Set(), compact: false, boneName: bn });
  check('全部を開くと 1 + 7 区分', rows1.length === 8 && rows1.slice(1).every((r) => r.kind === 'group'));
  check('区分の並びと名前（正面）', rows1.slice(1).map((r) => r.label).join() === '体,頭,左腕,右腕,左脚,右脚,揺れ物', rows1.slice(1).map((r) => r.label).join());
  const rowsSide = buildRows({ view: 'side', openAll: true, openGroups: new Set(), compact: false, boneName: boneName('side') });
  check('区分の名前（横向き）は奥・手前', rowsSide.slice(1).map((r) => r.label).join() === '体,頭,奥の腕,手前の腕,奥の脚,手前の脚,揺れ物');
  const rows2 = buildRows({ view: 'front', openAll: true, openGroups: new Set(['armL', 'body']), compact: false, boneName: bn });
  check('区分を開くと骨が続く（体 3・左腕 3）', rows2.length === 8 + 3 + 3);
  const iBody = rows2.findIndex((r) => r.id === 'g:body');
  check('体の下に root・hip・chest の順', rows2.slice(iBody + 1, iBody + 4).map((r) => r.id).join() === 'b:root,b:hip,b:chest');
  const iArm = rows2.findIndex((r) => r.id === 'g:armL');
  check('左腕の骨の名前は labelFor の画面名', rows2.slice(iArm + 1, iArm + 4).map((r) => r.label).join() === '上腕（左）,前腕（左）,手（左）', rows2.slice(iArm + 1, iArm + 4).map((r) => r.label).join());
  const rows3 = buildRows({ view: 'side', openAll: true, openGroups: new Set(['armL']), compact: false, boneName: boneName('side') });
  const j = rows3.findIndex((r) => r.id === 'g:armL');
  check('横向きの骨の名前は（奥）', rows3[j + 1].label === '上腕（奥）', rows3[j + 1].label);
  check('深さ: 全部 0・区分 1・骨 2', rows2[0].depth === 0 && rows2[1].depth === 1 && rows2[iBody + 1].depth === 2);
  const rc = buildRows({ view: 'front', openAll: true, openGroups: new Set(['armL']), compact: true, boneName: bn });
  check('狭い幅（compact）は全部の 1 行だけ・開けない', rc.length === 1 && !rc[0].expandable && !rc[0].expanded);
  // 骨と、顔の操作つまみの網羅
  const ids = [...boneOrder(), ...FACE_CONTROLS].map((b) => b.id);
  check('7 区分の骨は重ならず、全部の骨が入る', ALL_BONES.length === ids.length && new Set(ALL_BONES).size === ids.length && ids.every((i) => ALL_BONES.includes(i)), `${ALL_BONES.length}/${ids.length}`);
  check('区分は 7', GROUPS.length === 7 && groupLabel('front', 'armR') === '右腕' && groupLabel('side', 'legR') === '手前の脚');
  check('全部の行の骨は全部', rows0[0].bones === ALL_BONES);
  // 高さ。上の行と目盛りの間に「見えている範囲の帯」（10 px・pro-ui-spec.md §3.1）が入ったので、どれも 10 px 高い。
  // 上限も 10 px 上げて、前と同じく「全部 + 7 区分」の 8 行がスクロール無しで見える所に置く
  check('畳んだ時の全体は 82（上の行 32 + 範囲の帯 10 + 目盛り 16 + 行 24）', CLOSED_H === 82 && totalHeight(1) === 82 && BAR_H === 10);
  check('開くと最大 250 で止まる（8 行までは、そのまま見える）', totalHeight(8) === 32 + 10 + 16 + 8 * ROW_H && totalHeight(30) === OPEN_MAX_H && totalHeight(30) === 250);
  check('音の行の分は、24 px の行と別に足す', totalHeight(1, SOUND_H) === 82 + 32 && totalHeight(8, SOUND_H) === 250);
  check('行の高さ 24', ROW_H === 24);
}

// ---- 印のまとめ ----
{
  let a = base(2);
  a = setKeysAt(a, 0.5, pose({ armUpperL: 30, head: 5 }), ['armUpperL', 'head']);
  a = setKeysAt(a, 1, pose({ armUpperL: 60 }), ['armUpperL']);
  a = setKeysAt(a, 0.5 + 1e-9, pose({ chest: 3 }), ['chest']); // 吸着で同じ時刻
  const all = buildMarks(a, ALL_BONES);
  check('全部: 同じ時刻は 1 つの印（0.5 と 1.0 の 2 つ）', all.length === 2 && near(all[0].t, 0.5, 1e-6) && near(all[1].t, 1, 1e-6), JSON.stringify(all.map((m) => m.t)));
  check('0.5 の印は 3 つのキー（上腕・頭・胸）', all[0].refs.length === 3 && all[0].refs.map((r) => r.bone).sort().join() === 'armUpperL,chest,head');
  const arm = buildMarks(a, ['armUpperL', 'armLowerL', 'handL']);
  check('左腕の区分: 上腕のキー 2 つだけ', arm.length === 2 && arm.every((m) => m.refs.length === 1 && m.refs[0].bone === 'armUpperL'));
  check('骨の行: 頭は 0.5 の 1 つ', buildMarks(a, ['head']).length === 1);
  check('キーの無い骨の行は空', buildMarks(a, ['tail']).length === 0);
  check('root は rot・tx・ty の 3 つが 1 つの印に', (() => { const r = setKeysAt(base(1), 0.5, { bones: { root: { ...REST_BONE, tx: 1, ty: 2, rot: 3 } }, slots: {} }, ['root']); const m = buildMarks(r, ['root']); return m.length === 1 && m[0].refs.length === 3; })());
  check('補間: 全部同じなら値・違えば mixed', all[1].ease === 'inOut' && (() => {
    const b2: RigAnimation = { ...a, tracks: a.tracks.map((tr) => (tr.bone === 'head' ? { ...tr, keys: tr.keys.map((k) => ({ ...k, ease: 'linear' as const })) } : tr)) };
    return buildMarks(b2, ALL_BONES)[0].ease === 'mixed';
  })());
  // 選び
  const m0 = all[0];
  let sel = selectMark(new Set(), m0, false);
  check('印を押す → その印の全部のキーが選ばれる', sel.size === 3 && markSelected(m0, sel) && !markSelected(all[1], sel));
  sel = selectMark(sel, all[1], true);
  check('Shift で足す', sel.size === 4 && markSelected(all[1], sel));
  sel = selectMark(sel, all[1], true);
  check('Shift でもう一度押すと外す', sel.size === 3 && !markSelected(all[1], sel));
  sel = selectMark(sel, all[1], false);
  check('Shift なしは入れ替える', sel.size === 1 && markSelected(all[1], sel) && !markSelected(m0, sel));
  // 区分の印を押すと、その中の骨のキーだけ選ばれ、全部の行の印は一部だけ → 選ばれた扱いにならない
  const armSel = selectMark(new Set(), arm[0], false);
  check('区分の印を選ぶと、全部の行の印は「一部だけ」で選びにならない', armSel.size === 1 && !markSelected(all[0], armSel));
  // 選びの掃除
  const refs = new Map(all[0].refs.map((r) => [refId(r), r] as const));
  const gone = pruneSelection({ ...a, tracks: a.tracks.filter((t) => t.bone !== 'head') }, refs);
  check('消えたキーは選びから外す', gone.size === 2 && ![...gone.values()].some((r) => r.bone === 'head'));
  // 一部だけの選び（畳んだ行にも、中で選んだ物があると分かるように）
  check('区分の中だけを選ぶと、全部の行の印は「一部だけ」・区分の印と、別の時刻の印は違う', markPart(all[0], armSel) && !markPart(arm[0], armSel) && !markPart(all[1], armSel));
  check('何も選んでいない・全部を選んだ・中が 1 つの印は、「一部だけ」にならない', !markPart(all[0], new Set()) && !markPart(all[0], new Set(all[0].refs.map(refId))) && !markPart(arm[0], selectMark(new Set(), arm[1], false)));
}

// ---- 元に戻した後の選び（キーの時刻の並びが同じか）----
{
  let a = base(2);
  for (const t of [0.5, 1, 1.5]) a = setKeysAt(a, t, pose({ armUpperL: t * 40, head: 5 }), ['armUpperL', 'head']);
  a = { ...setAlpha(a, 'eyeL', 0.5, 0.4), events: [{ t: 0.5, name: 'step' }, { t: 1, name: 'hit' }] };
  const of = (m: RigAnimation, k: (r: AnyRef) => boolean): AnyRef[] => listRefs(m).filter(k);
  const arm = of(a, (r) => r.kind === 'bone' && r.bone === 'armUpperL' && r.t > 0.4), head = of(a, (r) => r.kind === 'bone' && r.bone === 'head'), hit = of(a, (r) => r.kind === 'event' && r.name === 'hit');
  const up = moveRefs(a, arm.slice(0, 2), 0.25), flag = moveRefs(a, hit, 0.25);
  check('用意: 腕のキー 3 つ・頭 3 つ・合図 1 つ', arm.length === 3 && head.length === 3 && hit.length === 1 && up.refs.length === 2 && flag.refs.length === 1, JSON.stringify([arm.length, head.length, hit.length]));
  check('選んだ行のキーが動いていれば「違う」（どちら向きでも・動いた後の指し方でも）', !sameKeyTimes(up.anim, a, up.refs) && !sameKeyTimes(a, up.anim, arm));
  check('ほかの行だけが動いたなら「同じ」', sameKeyTimes(up.anim, a, head) && sameKeyTimes(up.anim, a, hit) && sameKeyTimes(flag.anim, a, arm));
  check('合図の行も同じ決まり', !sameKeyTimes(flag.anim, a, flag.refs));
  check('値だけが変わったなら「同じ」', sameKeyTimes(setKeysAt(a, 1, pose({ armUpperL: 77 }), ['armUpperL']), a, arm));
  check('キーが増えた・減ったなら「違う」', !sameKeyTimes(setKeysAt(a, 1.75, pose({ armUpperL: 7 }), ['armUpperL']), a, arm) && !sameKeyTimes({ ...a, tracks: a.tracks.filter((t) => t.bone !== 'armUpperL') }, a, arm));
}

// ---- 当たり判定 ----
{
  const dur = 2, w = 500;
  const a = setKeysAt(setKeysAt(base(dur), 0.5, pose({ head: 4 }), ['head']), 0.75, pose({ head: 8 }), ['head']);
  const marks = buildMarks(a, ['head']);
  const x5 = timeToX(0.5, dur, w);
  check('印の真上で当たる', hitMark(marks, x5, dur, w)?.t !== undefined && near(hitMark(marks, x5, dur, w)!.t, 0.5, 1e-6));
  check('許す範囲の中（±HIT_TOL）で当たる', hitMark(marks, x5 + HIT_TOL, dur, w) !== null && hitMark(marks, x5 - HIT_TOL, dur, w) !== null);
  check('許す範囲の外は外れ', hitMark(marks, x5 + HIT_TOL + 1, dur, w) === null && hitMark(marks, x5 - HIT_TOL - 1, dur, w) === null);
  const mid = (timeToX(0.5, dur, w) + timeToX(0.75, dur, w)) / 2;
  check('2 つの間は近い方（同じ距離は先の物）', near(hitMark(marks, mid - 1, dur, w, 100)!.t, 0.5, 1e-6) && near(hitMark(marks, mid + 1, dur, w, 100)!.t, 0.75, 1e-6));
  check('印が無ければ null', hitMark([], 100, dur, w) === null);
}

// ---- ドラッグ ----
{
  const dur = 2, w = 500;
  const pps = pxPerSec(dur, w);
  check('動かさなければ 0', dragDt(0.5, 0, dur, w, 0.5, 0.5) === 0);
  const dt = dragDt(0.5, pps * 0.26, dur, w, 0.5, 0.5);
  check('0.26 秒ぶん動かすと 1/24 に吸着（0.25 秒 = 6/24）', near(dt, 6 / 24, 1e-9), String(dt));
  check('吸着後の時刻は 1/24 の倍数', near(((0.5 + dt) * 24) % 1, 0, 1e-9));
  check('左へ行き過ぎたら、一番早いキーが 0 で止まる', near(dragDt(1, -pps * 5, dur, w, 0.5, 1), -0.5, 1e-9));
  check('右へ行き過ぎたら、一番遅いキーが長さで止まる', near(dragDt(1, pps * 5, dur, w, 0.5, 1.5), 0.5, 1e-9));
  // 選びの引き継ぎは、moveRefs（key-ops.ts）が返す指し方に替わった。吸着したずらしを渡せば、行き先の時刻の指し方が返る（前の movedRef と同じ事を、画面が本当に使う方で見る）
  const m1 = setKeysAt(setKeysAt(base(2), 0.5, pose({ head: 4 }), ['head']), 1.875, pose({ head: 8 }), ['head']);
  const to = (t: number, by: number): AnyRef[] => moveRefs(m1, [{ kind: 'bone', bone: 'head', prop: 'rot', t }], dragDt(t, by * pps, dur, w, t, t)).refs;
  check('動かした後の指し方は、吸着して収めた行き先の時刻', near(to(0.5, 0.26)[0].t, snapT(0.76, 2)) && to(1.875, 1)[0].t === 2, JSON.stringify([to(0.5, 0.26), to(1.875, 1)]));
  check('KEY_SNAP は 1/24', KEY_SNAP === 1 / 24);
}

// ---- 上の行の畳み ----
{
  const ids = TOP_ITEMS.map((i) => i.id);
  const p375 = planTopRow(375);
  check('375: 全部畳む（名前と終わると …）', p375.compact && p375.visible.length === 0 && p375.folded.length === ids.length);
  check(`境目 ${COMPACT_W}: 以下は全部畳む・より広ければ並べ始める`, planTopRow(COMPACT_W).compact && !planTopRow(COMPACT_W + 1).compact);
  // 上の行に 3 つ（仕上がり・グラフ・通り道）足して 12 個（pro-ui-spec.md §3.1）。並びは仕様の図のとおり
  check('並びは仕様の図のとおり（12 個）', ids.join() === 'duration,loop,ground,finish,graph,onion,copy,paste,poses,limits,trail,mirror', ids.join());
  // 並べる物の幅の合計が入る境目。`…` には、畳んだ物のほかにいつも入る物があるので、全部が並んでいても `…` の分を取る
  const all = TOP_ITEMS.length;
  const need = (n: number): number => {
    const items = TOP_ITEMS.slice(0, n);
    return 16 + NAME_MIN_W + items.reduce((s, i) => s + i.w, 0) + MORE_W + DONE_W + (1 + items.length + 2 - 1) * 6;
  };
  check('全部が入る最小幅で全部並ぶ・1 px 足りないと 1 つ畳む', planTopRow(need(all)).folded.length === 0 && planTopRow(need(all) - 1).folded.length === 1);
  check('畳むのは右から（左右の写しが最初）', planTopRow(need(all) - 1).folded[0] === 'mirror' && planTopRow(need(all) - 1).visible[0] === 'duration');
  let mono = true;
  let prev = -1;
  for (let w = COMPACT_W + 1; w <= 1400; w += 7) { const n = planTopRow(w).visible.length; if (n < prev) mono = false; prev = n; }
  check('幅を広げて畳む数が増えない（単調）', mono);
  for (const w of [480, 560, 640, 760, 900, 1100]) {
    const p = planTopRow(w);
    const used = p.visible.length ? need(p.visible.length) : 16 + NAME_MIN_W + DONE_W + MORE_W + 3 * 6;
    check(`幅 ${w}: 並べた分が収まる（並べ ${p.visible.length}・畳み ${p.folded.length}）`, used <= w && p.visible.length + p.folded.length === ids.length, `${used} > ${w}`);
  }
  check('畳んだ物は右から順に並ぶ', (() => { const p = planTopRow(700); return [...p.visible, ...p.folded].join() === ids.join(); })());
}

// ---- 修正: 時刻の吸着がキーの時刻・長さに乗る（格子の外のキー）----
{
  const times = [0, 0.1125, 0.3, 0.9875, 1];
  check('吸着: キーの時刻（0.1125）にちょうど乗る', snapNear(times, 1, 0.115) === 0.1125 && snapNear(times, 1, 0.1) === 0.1125);
  check('吸着: 格子の方が近ければ格子（0.125 は格子・0.17 は 4/24）', snapNear(times, 1, 0.125) === 0.125 && near(snapNear(times, 1, 0.17), 4 / 24) && snapNear(times, 1, 0.118) === 0.1125);
  check('吸着: 長さ・0 に乗る（長さが格子の外でも）', snapNear([], 0.9, 0.89) === 0.9 && snapNear([], 0.9, 0.01) === 0 && snapNear([], 0.9, 5) === 0.9 && snapNear([], 0.9, -3) === 0);
  check('吸着: 数でない値は 0', snapNear(times, 1, NaN) === 0);
  const snap = (t: number): number => snapNear(times, 1, t);
  const dt = dragDt(0.3, -0.185 * pxPerSec(1, 500), 1, 500, 0.3, 0.3, snap);
  check('ドラッグ: 行き先がキーの時刻に乗る（0.3 → 0.1125）', near(0.3 + dt, 0.1125), String(dt));
  check('ドラッグ: snap を渡さなければ今まで通り格子', near(0.3 + dragDt(0.3, 0.2 * pxPerSec(1, 500), 1, 500, 0.3, 0.3), 12 / 24));
  const hip: RigAnimation = { ...base(1), tracks: [{ bone: 'hip', prop: 'rot', keys: [{ t: 0.3, v: 1 }] }, { bone: 'head', prop: 'rot', keys: [{ t: 0.1125, v: 1 }] }] };
  check('動かした後の指し方: snap に従う（格子の外のキーの時刻ちょうど）', near(moveRefs(hip, [{ kind: 'bone', bone: 'hip', prop: 'rot', t: 0.3 }], dt).refs[0].t, 0.1125));
}

// ---- 修正: ←→ の前後のキー（格子の外のキーを飛ばさない）----
{
  const times = [0, 0.1125, 0.25, 0.3, 0.9875];
  check('←: 0.125（格子）から 0.1125 へ', stepKeyTime(times, 0.125, -1) === 0.1125);
  check('←: 0.1125 から 0 へ（前へ進めない不具合が出ない）', stepKeyTime(times, 0.1125, -1) === 0);
  check('→: 0.1125 から 0.25 へ・0.25 から 0.3 へ', stepKeyTime(times, 0.1125, 1) === 0.25 && stepKeyTime(times, 0.25, 1) === 0.3);
  check('→: 0.3 の次は 0.9875（格子の外）', stepKeyTime(times, 0.3, 1) === 0.9875);
  check('端: 0 で ← は無し・最後で → は無し', stepKeyTime(times, 0, -1) === undefined && stepKeyTime(times, 0.9875, 1) === undefined);
  check('今のキーそのものは飛ばす（1e-4 以内）', stepKeyTime(times, 0.25 + 5e-5, 1) === 0.3 && stepKeyTime(times, 0.25 - 5e-5, -1) === 0.1125);
  check('昇順でない入力でも同じ', stepKeyTime([0.3, 0, 0.1125], 0.2, -1) === 0.1125 && stepKeyTime([0.3, 0, 0.1125], 0.2, 1) === 0.3);
  // 全部のキーをたどると全部に止まる
  const seen: number[] = [];
  for (let t: number | undefined = 0; t !== undefined; t = stepKeyTime(times, t, 1)) seen.push(t);
  check('→ で全部のキーに止まる', seen.join() === times.join(), seen.join());
}

// ---- 修正: 目盛りのキー・roving tabindex ----
{
  check('目盛り: → は 1 コマ進む・← は 1 コマ戻る', near(rulerKeyTarget('ArrowRight', 0.5, 2)!, 0.5 + KEY_SNAP) && near(rulerKeyTarget('ArrowLeft', 0.5, 2)!, 0.5 - KEY_SNAP));
  check('目盛り: 0 と長さで止まる・Home / End', rulerKeyTarget('ArrowLeft', 0, 2) === 0 && rulerKeyTarget('ArrowRight', 2, 2) === 2 && rulerKeyTarget('Home', 1, 2) === 0 && rulerKeyTarget('End', 1, 2) === 2);
  check('目盛り: 関係ないキーは null', rulerKeyTarget('a', 1, 2) === null && rulerKeyTarget('Enter', 1, 2) === null);
  const a = setKeysAt(setKeysAt(setKeysAt(base(2), 0, pose({ hip: 1 }), ['hip']), 0.5, pose({ hip: 2 }), ['hip']), 1.5, pose({ hip: 3 }), ['hip']);
  const marks = buildMarks(a, ['hip']);
  check('roving: 選びが無ければ今の時刻に一番近い印', rovingIndex(marks, new Set(), 0.4) === 1 && rovingIndex(marks, new Set(), 1.4) === 2 && rovingIndex(marks, new Set(), 0) === 0);
  check('roving: 同じ距離なら先の印', rovingIndex(marks, new Set(), 1.0) === 1);
  const selIds = new Set(marks[2].refs.map(refId));
  check('roving: 選んでいる印が先（時刻に関係なく）', rovingIndex(marks, selIds, 0) === 2);
  check('roving: 印が無い行は -1', rovingIndex([], new Set(), 0) === -1);
  check('roving: Tab で入る印は行に 1 つだけ', marks.filter((_, i) => i === rovingIndex(marks, new Set(), 0.7)).length === 1);
  check('前後の印の添字（端で止まる）', adjacentMarkIndex(3, 1, -1) === 0 && adjacentMarkIndex(3, 0, -1) === 0 && adjacentMarkIndex(3, 1, 1) === 2 && adjacentMarkIndex(3, 2, 1) === 2);
}

// ---- 修正: `…` の小窓の開く向きと max-height ----
{
  check('小窓: 上に入れば上（今まで通り）', (() => { const r = placePop(500, 40, 300); return r.dir === 'up' && r.maxH === 300; })());
  check('小窓: 上に入らず下に入れば下', (() => { const r = placePop(100, 400, 300); return r.dir === 'down' && r.maxH === 300; })());
  check('小窓: どちらも入らなければ広い方・max-height はその空き', (() => { const a = placePop(250, 120, 300); const b = placePop(90, 200, 300); return a.dir === 'up' && a.maxH === 250 && b.dir === 'down' && b.maxH === 200; })());
  check('小窓: 空きが負でも壊れない（0）', placePop(-5, -9, 300).maxH === 0);
  check('小窓: 375×667 相当（上 180・下 40・必要 300）は上で 180 に収めてスクロール', (() => { const r = placePop(180, 40, 300); return r.dir === 'up' && r.maxH === 180; })());
  // 開いた窓の高さは、どの空きでも max-height 以下
  let ok = true;
  for (let up = 0; up <= 400; up += 37) for (let down = 0; down <= 400; down += 41) { const r = placePop(up, down, 300); if (r.maxH > 300 || r.maxH > Math.max(up, down, 300) || (r.dir === 'up' ? r.maxH > Math.max(up, 300) : r.maxH > Math.max(down, 300))) ok = false; }
  check('小窓: max-height は必要な高さを越えない', ok);
}

// ---- 拡大と送り（timeline-axis.ts）----
{
  const dur = 20, w = 1000, full = fullWin(dur);
  const same = (a: TimeWin, b: TimeWin, e = 1e-9): boolean => near(a.from, b.from, e) && near(a.to, b.to, e);
  check('全体: 帯の幅は時間軸の幅・ずれは 0・CSS の値は 0 と 1', isFull(full, dur) && near(laneWidth(full, dur, w), w) && laneOffset(full, w) === 0 && laneVars(full, dur).o === 0 && near(laneVars(full, dur).z, 1));
  check('全体の x は、拡大の無い時の x と同じ', [0, 0.3, 7, 20].every((t) => near(winX(t, full, w), timeToX(t, dur, w))));
  const z = zoomWin(full, 5, 2, dur, w);
  check('5 秒を中心に 2 倍: 10 秒ぶんが見えて、5 秒の x は動かない', near(z.to - z.from, 10) && near(winX(5, z, w), timeToX(5, dur, w)), JSON.stringify(z));
  check('拡大した時: 窓の頭は左の余白・終わりは右の余白', near(winX(z.from, z, w), TRACK_PAD) && near(winX(z.to, z, w), w - TRACK_PAD));
  check('帯の中の x から時刻への往復（拡大していても、今の関数に帯の幅を渡すだけ）', [z.from, 5, 6.25, z.to].every((t) => near(xToTime(winX(t, z, w) + laneOffset(z, w), dur, laneWidth(z, dur, w)), t, 1e-9)));
  const v = laneVars(z, dur);
  check('CSS の値: 左 = (幅 − 20) × o・幅 = (幅 − 20) × z + 20 が、帯のずれと幅に合う', near((w - 20) * v.o, -laneOffset(z, w)) && near((w - 20) * v.z + 20, laneWidth(z, dur, w)));
  let deep: TimeWin = full;
  for (let i = 0; i < 40; i++) deep = zoomWin(deep, 7, 1.5, dur, w);
  check('拡大は 1 秒 600 px まで・中心の時刻は見えている', near((w - 20) / (deep.to - deep.from), MAX_PPS, 1e-6) && deep.from <= 7 && deep.to >= 7, JSON.stringify(deep));
  let back: TimeWin = deep;
  for (let i = 0; i < 40; i++) back = zoomWin(back, 7, 1 / 1.5, dur, w);
  check('縮小は全体まで', isFull(back, dur) && same(back, full));
  check('短い動きで、もう 1 秒 600 px より広い時は拡大しない', minSpan(1, w) === 1 && isFull(zoomWin(fullWin(1), 0.5, 3, 1, w), 1));
  check('窓の外の時刻を中心にしたら、近い方の端を残す', near(zoomWin(z, 19, 2, dur, w).to, z.to));
  check('送り: 端で止まり、見える長さは変わらない', same(panWin(z, -99, dur, w), { from: 0, to: 10 }) && same(panWin(z, 99, dur, w), { from: 10, to: 20 }) && same(panWin(z, 1, dur, w), { from: z.from + 1, to: z.to + 1 }));
  check('数でない値でも壊れない', isFull(clampWin({ from: NaN, to: NaN }, dur, w), dur));
  check('長さが変わったら、窓を中に収める', same(clampWin({ from: 12, to: 18 }, 4, w), { from: 0, to: 4 }));
  // 見える所へ送る
  const win: TimeWin = { from: 4, to: 8 };
  check('見えている時刻なら送らない', revealWin(win, 4, dur, w) === win && revealWin(win, 8, dur, w) === win && revealWin(win, 6, dur, w) === win);
  check('右へ出たら、左から 1 割の所に', same(revealWin(win, 8.5, dur, w), { from: 8.1, to: 12.1 }));
  check('左へ出たら、右から 1 割の所に・再生の折り返しなら左から 1 割', same(revealWin(win, 3.8, dur, w), { from: 0.2, to: 4.2 }) && same(revealWin(win, 2, dur, w, true), { from: 1.6, to: 5.6 }));
  check('折り返して 0 秒へ戻ったら、頭から', same(revealWin(win, 0, dur, w, true), { from: 0, to: 4 }));
  // 端へ来たら送る
  check('端: 真ん中では送らない・右の端は右へ・左の端は左へ・外へ行くほど速い・上限あり', edgeSpeed(500, w) === 0 && edgeSpeed(EDGE_PX, w) === 0 && edgeSpeed(w - 5, w) > 0 && edgeSpeed(5, w) < 0 && edgeSpeed(w + 40, w) > edgeSpeed(w, w) && edgeSpeed(w + 9999, w) === 0.8 && edgeSpeed(-9999, w) === -0.8);
}

// ---- 見えている範囲の帯 ----
{
  const dur = 20, w = 1000, win: TimeWin = { from: 5, to: 10 };
  const s = barSpan(win, dur, w);
  check('帯: つまみの左右は、全体の中の時刻の位置', near(s.x0, timeToX(5, dur, w)) && near(s.x1, timeToX(10, dur, w)));
  const thin = barSpan({ from: 19.9, to: 20 }, dur, 200);
  check('帯: 細すぎる時は 26 px まで広げ、はみ出さない', near(thin.x1 - thin.x0, BAR_MIN_PX) && near(thin.x1, 190));
  check('帯の当たり: 端・真ん中・外', barHit(s.x0, win, dur, w) === 'from' && barHit(s.x0 - 5, win, dur, w) === 'from' && barHit(s.x1, win, dur, w) === 'to' && barHit((s.x0 + s.x1) / 2, win, dur, w) === 'body' && barHit(s.x0 - 40, win, dur, w) === 'out' && barHit(s.x1 + 40, win, dur, w) === 'out');
  check('帯の当たり: 細い時も、真ん中をつかめる', barHit((thin.x0 + thin.x1) / 2, { from: 19.9, to: 20 }, dur, 200) === 'body');
  const px = (sec: number): number => (sec / dur) * (w - 20);
  const near2 = (a: TimeWin, from: number, to: number): boolean => near(a.from, from, 1e-9) && near(a.to, to, 1e-9);
  check('帯: 真ん中を引く = 送り・左の端 = 頭だけ・右の端 = 終わりだけ', near2(barDrag('body', win, px(2), dur, w), 7, 12) && near2(barDrag('from', win, px(-3), dur, w), 2, 10) && near2(barDrag('to', win, px(4), dur, w), 5, 14));
  check('帯: 端は 0・長さ・いちばん狭い所で止まる', near2(barDrag('from', win, -9999, dur, w), 0, 10) && near2(barDrag('to', win, 9999, dur, w), 5, 20) && near(barDrag('from', win, 9999, dur, w).from, 10 - minSpan(dur, w)) && near(barDrag('to', win, -9999, dur, w).to, 5 + minSpan(dur, w)));
}

// ---- 拡大した時の目盛り ----
{
  const dur = 20, w = 1000;
  check('全体を見ている時は、今までと同じ目盛り', JSON.stringify(ticksIn(fullWin(dur), dur, w)) === JSON.stringify(ticks(dur, w)));
  const near1 = ticksIn({ from: 4, to: 6 }, dur, w); // 1 秒 490 px
  check('1 秒 490 px: 1 コマごとの線・0.25 秒ごとの数字', near1.length === 49 && near1.filter((t) => t.label !== null).map((t) => t.label).join() === '4,4.25,4.5,4.75,5,5.25,5.5,5.75,6', near1.filter((t) => t.label !== null).map((t) => t.label).join());
  const mid = ticksIn({ from: 0, to: 10 }, dur, w); // 1 秒 98 px → 1 コマは 4 px
  check('1 秒 98 px: 0.25 秒ごとの線・0.5 秒ごとの数字', mid.length === 41 && mid.filter((t) => t.label !== null).length === 21 && mid[1].t === 0.25);
  check('前後の画面の分も作る（0〜長さの中だけ）', ticksIn({ from: 1, to: 6 }, dur, w, 1)[0].t === 0 && near(ticksIn({ from: 1, to: 6 }, dur, w, 1).at(-1)!.t, 11));
}

// ---- 四角の選び・選びの帯（timeline-select.ts）----
{
  let a = base(2);
  for (const t of [0.25, 0.5, 1, 1.5]) a = setKeysAt(a, t, pose({ armUpperL: t * 10, head: 5 + t }), t === 1 ? ['head'] : ['armUpperL', 'head']);
  const rows = [
    { top: 0, bottom: 24, marks: buildMarks(a, ALL_BONES) },
    { top: 24, bottom: 48, marks: buildMarks(a, ['armUpperL']) },
    { top: 48, bottom: 72, marks: buildMarks(a, ['head']) },
  ];
  const pick = (box: { t0: number; t1: number; y0: number; y1: number }, tol = 0): string[] => [...refsInBox(rows, box, tol).values()].map((r) => (r.kind === 'bone' ? `${r.bone}@${Math.round(r.t * 100) / 100}` : '?')).sort();
  check('四角: 掛かった行の、掛かった時刻だけ', pick({ t0: 0.4, t1: 1.2, y0: 50, y1: 60 }).join() === 'head@0.5,head@1', pick({ t0: 0.4, t1: 1.2, y0: 50, y1: 60 }).join());
  check('四角: 行をまたぐ・同じキーは 1 つ', pick({ t0: 0.4, t1: 0.6, y0: 0, y1: 72 }).join() === 'armUpperL@0.5,head@0.5');
  check('四角: 右下から左上へ引いても同じ', pick({ t0: 1.2, t1: 0.4, y0: 60, y1: 50 }).join() === 'head@0.5,head@1');
  check('四角: 印の端に掛かれば選ぶ（tol）・行の境目ちょうどは隣の行に入れない', pick({ t0: 0.52, t1: 0.9, y0: 24, y1: 48 }).length === 0 && pick({ t0: 0.52, t1: 0.9, y0: 24, y1: 48 }, 0.03).join() === 'armUpperL@0.5');
  check('四角: 何も無い所は空', refsInBox(rows, { t0: 1.6, t1: 1.9, y0: 0, y1: 72 }).size === 0);
  const refs = [...refsInBox(rows, { t0: 0.2, t1: 1.1, y0: 0, y1: 72 }).values()];
  check('選びの帯: いちばん早い時刻〜遅い時刻', JSON.stringify(selectionSpan(refs)) === JSON.stringify({ from: 0.25, to: 1 }));
  check('選びの帯: 1 つの時刻だけなら出さない（骨がいくつあっても）', selectionSpan([...refsInBox(rows, { t0: 0.4, t1: 0.6, y0: 0, y1: 72 }).values()]) === null && selectionSpan([]) === null);
  // 伸び縮み
  check('端を引いた倍率: 右の端・左の端（軸は反対の端）', near(scaleFactor(0.25, 1, 1.75), 2) && near(scaleFactor(1, 0.25, 0.625), 0.5));
  check('端を引いた倍率: 裏返さない・幅が無ければ 1', scaleFactor(0.25, 1, 0) === 0 && scaleFactor(1, 1, 5) === 1);
  const r1 = scaleRefs(a, refs, 0.25, 1.5);
  check('本当の倍率: 頼んだとおり', near(usedFactor(refs, r1.refs, 0.25, 1.5), 1.5));
  const r2 = scaleRefs(a, refs, 0.25, 9);
  check('本当の倍率: 長さで止まった分（(2 − 0.25) ÷ 0.75）', near(usedFactor(refs, r2.refs, 0.25, 9), 1.75 / 0.75, 1e-6), String(usedFactor(refs, r2.refs, 0.25, 9)));
  check('本当の倍率: 動かなければ 1', usedFactor(refs, refs, 0.25, 1.5) === 1);
  const loop = setKeysAt(setKeysAt(base(2, true), 0, pose({ hip: 3 }), ['hip']), 1, pose({ hip: 9 }), ['hip']);
  const all = listRefs(loop), rl = scaleRefs(loop, all, 0, 0.5);
  check('本当の倍率: 繰り返す動きの両端は動かない（間のキーから求める）', all.length === 3 && near(usedFactor(all, rl.refs, 0, 0.5), 0.5), JSON.stringify(rl.refs));
  const lm = buildMarks(loop, ['hip']);
  check('動かない印: 繰り返す動きの 0 秒と終わり・ほかは動く・1 回きりなら全部動く', lm.length === 3 && isFixedMark(loop, lm[0]) && !isFixedMark(loop, lm[1]) && isFixedMark(loop, lm[2]) && !isFixedMark({ ...loop, loop: false }, lm[0]));
  const ev: AnyRef = { kind: 'event', name: 'hit', t: 0, n: 0 };
  check('動かない印: 合図と絵の差し替えは 0 秒でも動く', !isFixedMark(loop, { t: 0, refs: [ev] }) && !isFixedMark(loop, { t: 0, refs: [{ kind: 'swap', slot: 'mouth', t: 0 }] }) && isFixedMark(loop, { t: 0, refs: [{ kind: 'alpha', slot: 'mouth', t: 0 }] }));
}

{
  console.log('-- 再生範囲');
  const j = (r: readonly number[] | null): string => (r ? r.join('〜') : 'なし');
  check('I = 頭・O = 終わり（まだ無ければ、反対の端は動きの端）', j(rangeWith(null, 'from', 0.5, 2)) === '0.5〜2' && j(rangeWith(null, 'to', 1.5, 2)) === '0〜1.5');
  check('続けて打つと、反対の端は残る', j(rangeWith([0.5, 2], 'to', 1.5, 2)) === '0.5〜1.5' && j(rangeWith([0.5, 1.5], 'from', 1, 2)) === '1〜1.5');
  check('反対の端を越えたら、そちらは動きの端まで広げる（打った時刻を必ず使う）', j(rangeWith([0.5, 1], 'from', 1.5, 2)) === '1.5〜2' && j(rangeWith([1, 1.5], 'to', 0.5, 2)) === '0〜0.5');
  check('全体と同じ・幅の無い範囲は、範囲なし', rangeWith(null, 'from', 0, 2) === null && rangeWith(null, 'to', 2, 2) === null && rangeWith(null, 'from', 2, 2) === null && rangeWith(null, 'to', 0, 2) === null);
  check('端を引く: 反対の端の 1 コマ手前で止まる・動きの外へ出ない', j(rangeDrag([0.5, 1], 'from', 3, 2)) === `${1 - KEY_SNAP}〜1` && j(rangeDrag([0.5, 1], 'to', 0, 2)) === `0.5〜${0.5 + KEY_SNAP}` && j(rangeDrag([0.5, 1], 'to', 9, 2)) === '0.5〜2' && j(rangeDrag([0.5, 1], 'from', -1, 2)) === '0〜1');
}

// ---- 口の塊・絵の行・合図（timeline-lanes.ts）----
{
  let a = setKeysAt(base(2), 0.5, pose({ head: 4 }), ['head']);
  a = setSwap(a, 'mouth', 0.25, { shape: 'a' });
  a = setSwap(a, 'mouth', 0.5, { shape: 'i', level: 0.3 });
  a = setSwap(a, 'mouth', 1, { shape: 'n' });
  a = setSwap(a, 'mouth', 1.5, { pick: '笑い口' });
  const b = swapBlocks(a, 'mouth');
  check('口の塊: キーから次のキーまで・最後は終わりまで', b.map((x) => `${x.t}-${x.end}`).join() === '0.25-0.5,0.5-1,1-1.5,1.5-2', b.map((x) => `${x.t}-${x.end}`).join());
  check('口の塊: 字は swapLabel', b.map((x) => x.label).join() === 'あ,い（小）,閉じ,笑い口');
  check('口の塊: 色の組は形ごとに別', b.map((x) => x.tone).join() === 'a,i,n,pick' && toneOf({ pick: null }) === 'off' && toneOf({ tag: 'closed' }) === 'n' && toneOf({ tag: 'open' }) === 'a' && toneOf({ tag: null }) === 'keep');
  check('塊の字: 入れば全部・細ければ頭の字・14 px より細ければ出さない', blockText('い（小）', 60) === 'い（小）' && blockText('い（小）', 30) === 'い' && blockText('い（小）', BLOCK_TEXT_MIN) === 'い' && blockText('い（小）', BLOCK_TEXT_MIN - 0.1) === '');
  check('塊の字: 長い名前は … で縮める・1 字しか入らなければ頭の字', blockText('長い名前の口の絵', 6 + 11 * 5) === '長い名前…' && blockText('出さない', 6 + 11 * 3) === '出さ…' && blockText('長い名前の口の絵', 6 + 11) === '長');
  let fits = true;
  for (let px = 0; px <= 200; px++) { const s = blockText('長い名前の口の絵', px); if (s && [...s].length * 11 > Math.max(px, 14)) fits = false; }
  check('塊の字: どの幅でも、塊からはみ出さない', fits);
  // 塊の当たり（2 秒・幅 420 = 1 秒 200 px。塊の境目は x = 60・110・210・310・410）
  const at = (x: number): string => { const r = blockAt(b, x, 2, 420); return r ? `${r.block.label}${r.edge ? '|端' : ''}` : '無し'; };
  check('塊の当たり: 中は塊・左の端は端・境目の少し手前も右の塊の端', at(80) === 'あ' && at(60) === 'あ|端' && at(112) === 'い（小）|端' && at(110 - BLOCK_EDGE) === 'い（小）|端' && at(110 - BLOCK_EDGE - 1) === 'あ' && at(400) === '笑い口', [80, 60, 112, 105, 104, 400].map(at).join());
  check('塊の当たり: 初めの塊より前と、終わりより後ろは空き', at(30) === '無し' && at(419) === '無し');
  const thin = swapBlocks(setSwap(setSwap(base(2), 'mouth', 1, { shape: 'a' }), 'mouth', 1 + KEY_SNAP, { shape: 'i' }), 'mouth'); // 8 px の塊
  check('細い塊（8 px）でも、真ん中は中・端は端', blockAt(thin, 210 + 4.5, 2, 420)!.edge === false && blockAt(thin, 210 + 4.5, 2, 420)!.block === thin[0] && blockAt(thin, 211, 2, 420)!.edge && blockAt(thin, 217, 2, 420)!.block === thin[1]);
  // 絵の行
  a = setAlpha(a, 'eyeL', 0.5, 0.4);
  a = setZ(a, 'armUpperL', 1, 30);
  a = setSwap(a, 'eyeL', 0.75, { tag: 'closed' });
  const rows = slotRowsOf(a, ['armUpperL', 'eyeL'], (s) => ({ armUpperL: '上腕（左）', eyeL: '目（左）' })[s] ?? s);
  check('絵の行: 口の絵を除いた、キーのある行だけ・スロットの並びの順・中は 絵→透明度→描く順', rows.map((r) => `${r.label}/${r.sub}`).join() === '上腕（左）/描く順,目（左）/絵,目（左）/透明度', rows.map((r) => `${r.label}/${r.sub}`).join());
  const bn = boneName('front');
  const lay = (open: string[], openAll = true): ReturnType<typeof buildRows> => buildRows({ view: 'front', openAll, openGroups: new Set(open), compact: false, boneName: bn, mouth: true, slots: rows });
  check('行の並び: 口 → 全部 → 7 区分 → 絵', lay([]).map((r) => r.id).join() === 'mouth,all,g:body,g:head,g:armL,g:armR,g:legL,g:legR,g:sway,g:slots' && lay([]).at(-1)!.label === '絵');
  check('絵の区分を開くと、1 つずつの行', lay(['slots']).slice(-3).map((r) => r.id).join() === 's:armUpperL|z,s:eyeL|swap,s:eyeL|alpha' && lay(['slots']).at(-1)!.depth === 2);
  check('口の行は、全部を閉じていても出る・絵の区分は出ない', lay([], false).map((r) => r.id).join() === 'mouth,all');
  check('絵のキーが無ければ、前と同じ並び', buildRows({ view: 'front', openAll: true, openGroups: new Set(), compact: false, boneName: bn, mouth: false, slots: [] }).length === 8);
  check('狭い幅では、口の行も絵の区分も出さない（全部の 1 行だけ）', buildRows({ view: 'front', openAll: true, openGroups: new Set(['slots']), compact: true, boneName: bn, mouth: true, slots: rows }).map((r) => r.id).join() === 'all');
  const [mouthRow, allRow] = lay([]), marks = rowMarks(a, allRow);
  check('全部の印: 骨と絵のキー（口の絵は入れない）', marks.map((m) => m.t).join() === '0.5,0.75,1' && marks[0].refs.map((r) => r.kind).sort().join() === 'alpha,bone', JSON.stringify(marks.map((m) => m.refs.map(refId))));
  check('補間しないキーだけの印は step・骨や透明度と一緒なら、そちらの補間', marks[1].ease === 'step' && marks[2].ease === 'step' && marks[0].ease === 'inOut');
  check('口の行の印は塊', rowMarks(a, mouthRow).length === 4 && rowMarks(a, mouthRow).every(isBlock));
  check('絵の区分の印は、絵のキー全部・1 行の印は、その行のキーだけ', rowMarks(a, lay([]).at(-1)!).length === 3 && rowMarks(a, lay(['slots']).at(-1)!).map((m) => refId(m.refs[0])).join() === '@eyeL|alpha|0.500000');
  // 描く順の 1 つ手前・奥
  const order = [{ slot: 'body', z: 40 }, { slot: 'armUpperL', z: 90 }, { slot: 'face', z: 170 }, { slot: 'hair', z: 175 }];
  check('手前へ: すぐ手前の物を 1 つだけ越える', JSON.stringify(zStep(order, 'armUpperL', 0, 1)) === JSON.stringify({ z: 81, over: 'face' }) && 90 + 81 < 175);
  check('奥へ: すぐ奥の物を 1 つだけ越える（今の足し分から）', JSON.stringify(zStep(order, 'armUpperL', 5, -1)) === JSON.stringify({ z: 5 - 51, over: 'body' }));
  check('手前に何も無い・範囲（200）を越える・知らないスロットは、そのまま', zStep(order, 'hair', 0, 1).over === null && zStep([{ slot: 'x', z: 0 }, { slot: 'y', z: 500 }], 'x', 0, 1).over === null && zStep(order, '？', 7, 1).z === 7);
  // 合図
  const flags = eventFlags([{ t: 0.2, name: 'step' }, { t: 0.7, name: 'step' }, { t: 0.7, name: 'hit' }, { t: 0.9, name: 'ドア' }]);
  check('合図の旗は、旗とだけ見分けられる', flags.every(isFlag) && !flags.some(isBlock) && !swapBlocks(a, 'mouth').some(isFlag));
  check('合図の旗: 画面の名前・知らない名前は書いたまま・1 つずつ別に指せる', flags.map((f) => f.label).join() === '足音,足音,当たり,ドア' && new Set(flags.map((f) => refId(f.refs[0]))).size === 4 && eventLabel('land') === '着地');
  check('旗の名前は、次の旗に当たらない時だけ出す', flagTexts(flags, [20, 50, 100, 400], 430).join() === 'false,true,true,false' && flagTexts(flags, [20, 60, 120, 400], 500).join() === 'true,true,true,true');
}

// ---- 再生範囲の端と × の置き場所（選びの帯の取っ手と重ねない）----
{
  /** いつもの所からずらした後の、始め・終わり・× の [左, 右]。 */
  const parts = (r: readonly [number, number], w: number, s: readonly [number, number] | null) => {
    const p = rangeParts(r, w, s), x0 = p.x === 'right' ? r[1] + 10 : p.x === 'left' ? r[0] - 24 : r[1] - 20;
    return [[r[0] - 7, r[0]], [r[1], r[1] + 7], [x0, x0 + 14]].map(([l, e], i) => [l + p.shift[i], e + p.shift[i], p.reach[i][0], p.reach[i][1]]);
  };
  const far = rangeParts([100, 300], 600, [150, 250]), none = rangeParts([100, 300], 600, null);
  check('帯が無い時は、いつもの所（押せる所の広がりも 5 px）・帯の端が遠い時も、ずらさない', none.shift.join() === '0,0,0' && none.reach.flat().join() === '5,5,5,5,5,5' && none.x === 'right' && far.shift.join() === '0,0,0' && far.x === 'right');
  check('× は、右に入らなければ左・そこにも入らなければ中（今までどおり）', rangeParts([100, 590], 600, null).x === 'left' && rangeParts([10, 590], 600, null).x === 'in');
  check('端が同じ所なら、帯の取っ手は外・範囲の端は内に並ぶ', parts([100, 300], 600, [100, 300]).slice(0, 2).map((p) => p.slice(0, 2).join()).join(' ') === '100,107 293,300');
  const bad: string[] = [];
  let n = 0;
  for (const w of [260, 640]) for (const [a, b] of [[10, 100], [60, 70], [10, 22], [100, w - 10], [w - 22, w - 10], [10, w - 10], [80, 200]]) for (let s0 = 10; s0 <= w - 14; s0 += 3) for (let s1 = s0 + 4; s1 <= w - 10; s1 += 3) {
    n++;
    const mine = parts([a, b], w, [s0, s1]), seen = [...mine, [s0 - 9, s0], [s1, s1 + 9]];
    // 押せる所の広がりも、ほかの部品の見えている所にかぶせない
    if (mine.some(([l, r, x, y], i) => l < 0 || r > w || seen.some((q, j) => j !== i && l - x < q[1] - 1e-6 && q[0] < r + y - 1e-6))) bad.push([w, a, b, s0, s1].join());
  }
  check(`帯の端がどこに来ても、範囲の端 2 つと ×・帯の端 2 つが重ならず、時間軸の中に入る（${n} 通り）`, n > 10000 && bad.length === 0, `${bad.length} 通り: ${bad.slice(0, 4).join(' / ')}`);
  check('見えていない端（拡大して外へ出た物）は、引き戻さない', rangeParts([-80, 700], 600, [-80, 700]).shift.every((d, i) => i === 2 || Math.abs(d) <= 16) && parts([-80, 300], 600, [-80, 300])[0][1] <= 0);
}

// ---- 高さ ----
{
  check('決めた高さ: 絵に 160 px を残す・畳んだ時より低くしない', fitHeight(400, 700) === 400 && fitHeight(900, 700) === 700 - BAND_H - KEEP_STAGE_H && fitHeight(10, 700) === CLOSED_H && fitHeight(300, 200) === CLOSED_H);
  check('決めた高さ: 数でない値でも壊れない', fitHeight(NaN, 700) === OPEN_MAX_H);
  check('長さを変えても、窓は中に収まる（音に合わせて伸ばした後など）', isFull(clampWin(fullWin(1), setDuration(base(1), 1, 'trim').duration, 600), 1));
}

// 呼び名は 1 つ（pro-ui-spec §0）: 1 手の名前と欄の名前は「キーの間の動き方」
{
  const src = ['rig/ui-graph.ts', 'rig/ui-timeline-edit.ts', 'rig/ui-ease.ts', 'scene/ui-light.ts', 'scene/ui-item.ts', 'scene/ui-cut.ts'].map((f) => readFileSync(new URL(`../src/${f}`, import.meta.url), 'utf8')).join('\n');
  check('呼び名: 1 手と欄の名前に「補間を変える」「変わり方」「動き方」だけの物が無い', !/'[^'\n]*(補間|変わり方)[^'\n]*'/.test(src) && !/'動き方'/.test(src) && src.includes("'キーの間の動き方を変える'"));
}

console.log(`\n${passes} 件 PASS・${failures} 件 FAIL`);
if (failures > 0) process.exit(1);
