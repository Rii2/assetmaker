// Run with: node --experimental-strip-types --no-warnings tests/rig-timeline.test.ts
// TIMELINE: タイムラインの純粋な計算（timeline-model.ts）の試験。
import { boneOrder, boneDef } from '../src/rig/family.ts';
import { setKeysAt } from '../src/rig/motion-edit.ts';
import { newMotion } from '../src/rig/motion-edit.ts';
import { KEY_SNAP } from '../src/rig/pose-types.ts';
import {
  ALL_BONES, CLOSED_H, COMPACT_W, DONE_W, GROUPS, HIT_TOL, MORE_W, NAME_MIN_W, OPEN_MAX_H, ROW_H, TOP_ITEMS, TRACK_PAD,
  adjacentMarkIndex, buildMarks, buildRows, dragDt, groupLabel, hitMark, markSelected, movedRef, planTopRow, pruneSelection, pxPerSec, refId, selectMark, snapT, ticks,
  placePop, rovingIndex, rulerKeyTarget, snapNear, stepKeyTime, timeToX, totalHeight, xToTime,
} from '../src/rig/timeline-model.ts';
import { labelFor } from '../src/rig/family.ts';
import { FACE_CONTROLS, REST_BONE } from '../src/rig/types.ts';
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
  // 高さ
  check('畳んだ時の全体は 72', CLOSED_H === 72 && totalHeight(1) === 72);
  check('開くと最大 240 で止まる', totalHeight(8) === 32 + 16 + 8 * ROW_H && totalHeight(30) === OPEN_MAX_H && totalHeight(30) === 240);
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
  check('movedRef は吸着して収める', near(movedRef({ bone: 'head', prop: 'rot', t: 0.5 }, 0.26, 2).t, snapT(0.76, 2)) && movedRef({ bone: 'head', prop: 'rot', t: 1.9 }, 1, 2).t === 2);
  check('KEY_SNAP は 1/24', KEY_SNAP === 1 / 24);
}

// ---- 上の行の畳み ----
{
  const ids = TOP_ITEMS.map((i) => i.id);
  const p375 = planTopRow(375);
  check('375: 全部畳む（名前と終わると …）', p375.compact && p375.visible.length === 0 && p375.folded.length === ids.length);
  check(`境目 ${COMPACT_W}: 以下は全部畳む・より広ければ並べ始める`, planTopRow(COMPACT_W).compact && !planTopRow(COMPACT_W + 1).compact);
  // 並べる物の幅の合計が入る境目
  const need = (n: number): number => {
    const items = TOP_ITEMS.slice(0, n);
    const more = n < TOP_ITEMS.length;
    return 16 + NAME_MIN_W + items.reduce((s, i) => s + i.w, 0) + DONE_W + (more ? MORE_W : 0) + (1 + items.length + 1 + (more ? 1 : 0) - 1) * 6;
  };
  check('全部が入る最小幅で全部並ぶ・1 px 足りないと 1 つ畳む', planTopRow(need(9)).folded.length === 0 && planTopRow(need(9) - 1).folded.length >= 1);
  check('畳むのは右から（ポーズ集が最初）', planTopRow(need(9) - 1).folded[0] === 'poses' && planTopRow(need(9) - 1).visible[0] === 'duration');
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
  check('movedRef: snap に従う', movedRef({ bone: 'hip', prop: 'rot', t: 0.3 }, -0.185, 1, snap).t === 0.1125);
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

console.log(`\n${passes} 件 PASS・${failures} 件 FAIL`);
if (failures > 0) process.exit(1);
