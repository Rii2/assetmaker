// Run with: node --experimental-strip-types --no-warnings tests/rig-stage.test.ts
// ステージの純粋な部分（src/rig/stage-model.ts）の試験。DOM・CSS は読まない。
import { applyMat } from '../src/rig/math.ts';
import { BUILTIN_TEMPLATES } from '../src/rig/templates.ts';
import { buildMannequin } from '../src/rig/mannequin.ts';
import { solve } from '../src/rig/skeleton.ts';
import { setJoint } from '../src/rig/character.ts';
import { usedBones } from '../src/rig/family.ts';
import {
  advanceClock, stepBone, clampToCanvas, clampZoom, fitView, fitZoom, hitJoint, hitSlot, HOLD_SECONDS, infoText, itemBox, nudgeDelta, partCount,
  smoothAt, timeText, toScreen, toWorld, wheelFactor, zoomAt, zoomBy, zoomPercent, ZOOM_MAX, ZOOM_MIN,
  accumulateRotation, canReusePose, createPrevTracker, keyFlushesRot, sliderKeyTime, handlePoint, HANDLE_LEN, snapStudioTime, studioKeyTarget, isRotatable, limitHits, onionTimes, PINNABLE, rotationDelta, rotStep, snapTime, studioBoneOrder, togglePin,
} from '../src/rig/stage-model.ts';
import { limitsFor } from '../src/rig/limits.ts';
import { KEY_SNAP } from '../src/rig/pose-types.ts';
import { boneOrder } from '../src/rig/family.ts';
import type { Clock, KeyNode, ViewXform } from '../src/rig/stage-model.ts';
import type { SnapMotionTimeFn } from '../src/rig/pose-types.ts';
import type { FramePose, RigAnimation } from '../src/rig/types.ts';
import type { DrawItem, Vec2 } from '../src/rig/types.ts';

let passes = 0;
let failures = 0;
function check(name: string, ok: boolean, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
  if (ok) passes++; else failures++;
}
const near = (a: number, b: number, e = 1e-6) => Math.abs(a - b) <= e;

// ---- 全体が収まる倍率 ----
{
  const z = fitZoom(600, 900, 1000, 800);
  check('fitZoom: 余白 32 px を残して収まる', near(z, (800 - 64) / 900), `${z}`);
  const v = fitView(600, 900, 1000, 800);
  check('fitView: 外接が上下左右 32 px 以上の余白で収まる', v.ox >= 32 - 1e-9 && v.oy >= 32 - 1e-9 && v.ox + 600 * v.zoom <= 1000 - 32 + 1e-9 && v.oy + 900 * v.zoom <= 800 - 32 + 1e-9);
  check('fitView: 真ん中に置く', near(v.ox, (1000 - 600 * v.zoom) / 2) && near(v.oy, (800 - 900 * v.zoom) / 2));
  check('fitZoom: 小さな絵は大きくなりすぎない（800% まで）', fitZoom(10, 10, 1000, 800) === ZOOM_MAX);
  check('fitZoom: 巨大な絵は 10% で止まる', fitZoom(100000, 100000, 500, 500) === ZOOM_MIN);
  check('fitZoom: 窓が 0 のときは 1', fitZoom(600, 900, 0, 0) === 1);
  const tiny = fitView(600, 900, 40, 40);
  check('fitView: 余白が取れない小さな窓でも有限', Number.isFinite(tiny.zoom) && tiny.zoom >= ZOOM_MIN);
}

// ---- 拡大 ----
{
  const v: ViewXform = { zoom: 1.5, ox: 20, oy: -10 };
  const p = { x: 300, y: 200 };
  const before = toWorld(v, p.x, p.y);
  const w = zoomAt(v, 3, p.x, p.y);
  const after = toWorld(w, p.x, p.y);
  check('zoomAt: ポインタの下の点が動かない', near(before.x, after.x, 1e-9) && near(before.y, after.y, 1e-9) && w.zoom === 3);
  check('zoomAt: 800% で止まる', zoomAt(v, 99, 0, 0).zoom === ZOOM_MAX);
  check('zoomAt: 10% で止まる', zoomAt(v, 0.001, 0, 0).zoom === ZOOM_MIN);
  const up = zoomBy(v, wheelFactor(-100), p.x, p.y);
  const down = zoomBy(v, wheelFactor(100), p.x, p.y);
  check('wheelFactor: 上へ回すと拡大・下へで縮小', up.zoom > v.zoom && down.zoom < v.zoom);
  check('wheelFactor: 行・ページ単位でも同じ向き', wheelFactor(-3, 1) > 1 && wheelFactor(-1, 2) > 1);
  check('wheelFactor: 極端な値でも暴れない', wheelFactor(-1e9) < 3 && wheelFactor(1e9) > 0.3);
  let z: ViewXform = { zoom: 1, ox: 0, oy: 0 };
  for (let i = 0; i < 60; i++) z = zoomBy(z, wheelFactor(-100), 100, 100);
  check('ホイールを回し続けても 800% で止まる', z.zoom === ZOOM_MAX);
  for (let i = 0; i < 120; i++) z = zoomBy(z, wheelFactor(100), 100, 100);
  check('回し戻し続けても 10% で止まる', z.zoom === ZOOM_MIN);
  const s = toScreen(v, 10, 20);
  const back = toWorld(v, s.x, s.y);
  check('toScreen と toWorld は逆', near(back.x, 10) && near(back.y, 20));
  check('zoomPercent', zoomPercent(1) === '100%' && zoomPercent(0.1) === '10%' && zoomPercent(8) === '800%' && zoomPercent(1.256) === '126%');
  check('clampZoom: 有限でない値は 1', clampZoom(NaN) === 1 && clampZoom(Infinity) === 1);
  check('smoothAt: 2 倍以上はにじませない', smoothAt(1.99) && !smoothAt(2) && !smoothAt(8));
}

// ---- 時刻の進め方 ----
{
  let c: Clock = { t: 0, hold: 0 };
  c = advanceClock(c, 0.3, 1, true);
  check('繰り返す: 進む', near(c.t, 0.3) && c.hold === 0);
  c = advanceClock(c, 0.9, 1, true);
  check('繰り返す: 長さで折り返す', near(c.t, 0.2, 1e-9));
  c = advanceClock({ t: 0.5, hold: 0 }, 2.5, 1, true);
  check('繰り返す: 何周分でも折り返す', near(c.t, 0, 1e-9) || near(c.t, 1, 1e-9));

  let n: Clock = { t: 0.75, hold: 0 };
  n = advanceClock(n, 0.25, 1, false);
  check('繰り返さない: 終わりで止まって hold が 0.6 秒', n.t === 1 && near(n.hold, HOLD_SECONDS));
  n = advanceClock(n, 0.5, 1, false);
  check('繰り返さない: 止まっている間は時刻が動かない', n.t === 1 && near(n.hold, HOLD_SECONDS - 0.5, 1e-9), `${n.hold}`);
  n = advanceClock(n, 0.2, 1, false);
  check('繰り返さない: 0.6 秒たつと最初へ戻る（残りは新しい周に使う）', near(n.t, 0.1, 1e-9) && n.hold === 0, `${n.t}`);
  const big = advanceClock({ t: 0.5, hold: 0 }, 1.0, 1, false);
  check('繰り返さない: 1 回の dt が長くても止まりを数える', big.t === 1 || (big.t >= 0 && big.t <= 1));
  const big2 = advanceClock({ t: 0, hold: 0 }, 1.0 + HOLD_SECONDS + 0.25, 1, false);
  check('繰り返さない: dt が 1 周 + 止まり + 0.25 なら 0.25 のところ', near(big2.t, 0.25, 1e-9) && big2.hold === 0, `${big2.t}`);
  const free = advanceClock({ t: 2, hold: 0 }, 0.5, 0, true);
  check('動きなし（長さ 0）: 経つだけ', near(free.t, 2.5));
  check('負・NaN の dt は進めない', advanceClock({ t: 0.4, hold: 0 }, -1, 1, true).t === 0.4 && advanceClock({ t: 0.4, hold: 0 }, NaN, 1, true).t === 0.4);
  check('timeText: 「0.42 / 1.00 秒」', timeText(0.42, 1) === '0.42 / 1.00 秒', timeText(0.42, 1));
  check('timeText: 長さを超えたら長さ・負は 0', timeText(5, 1) === '1.00 / 1.00 秒' && timeText(-1, 1) === '0.00 / 1.00 秒');
  check('timeText: 動きなし', timeText(0, 0) === '動きなし');
  check('timeText: 長い動きでも桁が崩れない', timeText(12.345, 12.5) === '12.35 / 12.50 秒' || timeText(12.345, 12.5) === '12.34 / 12.50 秒');
}

// ---- キャンバスの外へ出さない ----
{
  const a = clampToCanvas({ x: -5, y: 1000 }, 600, 900);
  check('clampToCanvas: 外は縁へ', a.x === 0 && a.y === 900);
  const b = clampToCanvas({ x: 123.5, y: 456.25 }, 600, 900);
  check('clampToCanvas: 中はそのまま', b.x === 123.5 && b.y === 456.25);
  const c = clampToCanvas({ x: NaN, y: Infinity }, 600, 900);
  check('clampToCanvas: 有限でない値は 0', c.x === 0 && c.y === 0);
}

// ---- 関節をキーで選ぶ（] [）----
{
  const order = ['root', 'hip', 'chest', 'head'];
  check('stepBone: ] で次・[ で前', stepBone(order, 'hip', 1) === 'chest' && stepBone(order, 'hip', -1) === 'root');
  check('stepBone: 最後の次は最初・最初の前は最後', stepBone(order, 'head', 1) === 'root' && stepBone(order, 'root', -1) === 'head');
  check('stepBone: 選んでいなければ ] は最初・[ は最後', stepBone(order, null, 1) === 'root' && stepBone(order, null, -1) === 'head');
  check('stepBone: 並びに無い骨は選んでいない扱い', stepBone(order, 'nope', 1) === 'root');
  check('stepBone: 空の並びは null', stepBone([], 'x', 1) === null);
  const c = buildMannequin(BUILTIN_TEMPLATES[0]);
  const used = usedBones(c);
  const ids = [...used];
  let cur: string | null = null; const seen: string[] = [];
  for (let i = 0; i < ids.length; i++) { cur = stepBone(ids, cur, 1); seen.push(cur as string); }
  check('stepBone: 人形の関節を ] で一周すると全部を 1 回ずつ通って最初へ戻る', new Set(seen).size === ids.length && stepBone(ids, seen[seen.length - 1], 1) === seen[0], `${ids.length}`);
}

// ---- 矢印 ----
{
  const l = nudgeDelta('ArrowLeft', false);
  const d = nudgeDelta('ArrowDown', true);
  check('nudgeDelta: 1 px・Shift で 10 px', l?.x === -1 && l.y === 0 && d?.y === 10 && d.x === 0);
  check('nudgeDelta: 矢印以外は null', nudgeDelta('a', false) === null);
}

// ---- 左上の 1 行 ----
{
  const t = BUILTIN_TEMPLATES[0];
  const c = buildMannequin(t);
  const n = partCount(c);
  check('partCount: 絵のあるスロットの数', n > 10 && n === Object.values(c.slots).filter((s) => s.variants.length > 0).length, `${n}`);
  check('infoText: 名前・パーツ・スキン', infoText(t, c) === `${t.name}・パーツ ${n}・スキン ${c.skins.length}`, infoText(t, c));
  check('infoText: スキンが無ければ省く', infoText(t, { ...c, skins: [] }) === `${t.name}・パーツ ${n}`);
}

// ---- 当たり（人形で）----
for (const t of BUILTIN_TEMPLATES) {
  const c = buildMannequin(t);
  const sol = solve(c, t, null);
  const ids = usedBones(c);
  const pos: Record<string, Vec2> = {};
  for (const id of ids) pos[id] = applyMat(sol.bones[id], c.joints[id] ?? t.joints[id]);
  const v = fitView(c.width, c.height, 800, 700);
  // 関節
  const el = 'armLowerL' in pos ? 'armLowerL' : [...ids][0];
  const s = toScreen(v, pos[el].x, pos[el].y);
  check(`${t.id}: 関節の真上は当たる`, hitJoint(pos, ids, v, s.x, s.y) === el);
  check(`${t.id}: 関節から 11 px は当たる`, hitJoint(pos, ids, v, s.x + 11, s.y) !== null);
  const far = hitJoint(pos, ids, v, s.x + 200, s.y + 200);
  check(`${t.id}: 遠くは当たらない`, far === null || far !== el);
  check(`${t.id}: 当たりは画面の画素（拡大しても 12 px）`, (() => {
    const v2 = zoomAt(v, v.zoom * 4, s.x, s.y);
    const s2 = toScreen(v2, pos[el].x, pos[el].y);
    return hitJoint(pos, ids, v2, s2.x + 11, s2.y) === el && hitJoint(pos, ids, v2, s2.x + 14, s2.y) !== el;
  })());
  check(`${t.id}: ids に無い骨は当たらない`, hitJoint(pos, [], v, s.x, s.y) === null);
  // スロット
  const front = [...sol.items].reverse();
  let any = 0;
  let ok = 0;
  for (const it of front) {
    const box = itemBox(it);
    // 絵の中の α > 16 の画素を 1 つ探して当てる
    const a = it.attachment;
    let found: Vec2 | null = null;
    for (let y = 0; y < a.image.height && !found; y += 3) for (let x = 0; x < a.image.width; x += 3) {
      if (a.image.data[(y * a.image.width + x) * 4 + 3] > 200) { found = applyMat(it.m, { x: a.x + x + 0.5, y: a.y + y + 0.5 }); break; }
    }
    if (!found) continue;
    any++;
    const hit = hitSlot(sol.items, found);
    // 手前の別の絵に隠れていなければ、そのスロット自身が当たる
    const cover = sol.items.slice(sol.items.indexOf(it) + 1).some((o) => hitSlot([o], found as Vec2) !== null);
    if (cover ? hit !== null : hit === it.slot) ok++;
    if (box.w <= 0 || box.h <= 0) ok--;
  }
  check(`${t.id}: 全スロットの絵の上を押すとそのスロット（手前が勝つ）`, any >= 10 && ok === any, `${ok}/${any}`);
  check(`${t.id}: 絵の無い所は null`, hitSlot(sol.items, { x: -50, y: -50 }) === null && hitSlot(sol.items, { x: c.width + 50, y: c.height + 50 }) === null);
}

// ---- α のしきい値（16 以下は当たらない）----
{
  const t = BUILTIN_TEMPLATES[0];
  const c = buildMannequin(t);
  const sol = solve(c, t, null);
  const base = sol.items[0];
  const w = 4; const h = 4;
  const data = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) { data[i * 4 + 3] = i % 2 === 0 ? 16 : 17; }
  const item: DrawItem = { slot: 'x', alpha: 1, m: [1, 0, 0, 1, 0, 0], attachment: { ...base.attachment, id: 'tmp', x: 10, y: 20, image: { width: w, height: h, data } } };
  check('α = 16 は当たらない', hitSlot([item], { x: 10.5, y: 20.5 }) === null);
  check('α = 17 は当たる', hitSlot([item], { x: 11.5, y: 20.5 }) === 'x');
  check('絵の外（左上の手前）は当たらない', hitSlot([item], { x: 9.5, y: 20.5 }) === null && hitSlot([item], { x: 14.5, y: 20.5 }) === null);
  const rot: DrawItem = { ...item, m: [0, 1, -1, 0, 100, 0] };
  const box = itemBox(rot);
  check('itemBox: 90 度回すと縦横が入れ替わる', near(box.w, h) && near(box.h, w), JSON.stringify(box));
}

// ---- setJoint とのつながり（外へ出さない・Shift で子も）----
{
  const t = BUILTIN_TEMPLATES[0];
  const c = buildMannequin(t);
  const out = setJoint(c, 'armLowerL', clampToCanvas({ x: -999, y: 99999 }, c.width, c.height));
  check('関節を外へ引いても縁で止まる', out.joints.armLowerL.x === 0 && out.joints.armLowerL.y === c.height);
  const a = c.joints.armLowerL;
  const withKids = setJoint(c, 'armLowerL', { x: a.x + 10, y: a.y + 5 }, { withChildren: true });
  const alone = setJoint(c, 'armLowerL', { x: a.x + 10, y: a.y + 5 });
  check('Shift: 先の関節（手）も一緒に動く', withKids.joints.handL.x === c.joints.handL.x + 10 && alone.joints.handL.x === c.joints.handL.x);
}

// ---- スタジオ: 時刻の吸着 ----
{
  check('snapTime: 1/24 秒の格子に吸着（0.51 → 12/24）', near(snapTime(0.51, 1), 12 / 24) && near(snapTime(0.49, 1), 12 / 24));
  check('snapTime: 0 未満は 0・長さを超えたら長さ', snapTime(-3, 1) === 0 && snapTime(9, 1) === 1);
  check('snapTime: 長さが格子に合わなくても長さを超えない（0.3 秒）', snapTime(0.3, 0.3) <= 0.3 && snapTime(0.29, 0.3) <= 0.3);
  check('snapTime: 吸着した時刻は 1/24 の整数倍', near(snapTime(0.7, 2) / KEY_SNAP, Math.round(snapTime(0.7, 2) / KEY_SNAP)));
  check('snapTime: 有限でない入力は 0', snapTime(Number.NaN, 1) === 0 && snapTime(Number.POSITIVE_INFINITY, 1) === 0);
}

// ---- スタジオ: 回す取っ手の位置と角度 ----
{
  const h = handlePoint({ x: 100, y: 100 }, { x: 100, y: 200 });
  check('handlePoint: 子の関節の向きへ 36 px 先', near(h.x, 100) && near(h.y, 100 + HANDLE_LEN) && HANDLE_LEN === 36);
  const h2 = handlePoint({ x: 0, y: 0 }, { x: 30, y: 40 });
  check('handlePoint: 斜めでも関節から 36 px（向きは目印の向き）', near(Math.hypot(h2.x, h2.y), 36) && near(h2.x / h2.y, 30 / 40));
  const h3 = handlePoint({ x: 5, y: 5 }, { x: 5, y: 5 });
  check('handlePoint: 向きが決まらないときは真上', near(h3.x, 5) && near(h3.y, 5 - 36));
  check('handlePoint: 目印が無いときも真上', near(handlePoint({ x: 0, y: 0 }, null).y, -36));
  const piv = { x: 50, y: 50 };
  check('rotationDelta: 右 → 下 = +90 度（画面で時計回りが正）', near(rotationDelta(piv, { x: 100, y: 50 }, { x: 50, y: 100 }), 90));
  check('rotationDelta: 右 → 上 = -90 度', near(rotationDelta(piv, { x: 100, y: 50 }, { x: 50, y: 0 }), -90));
  check('rotationDelta: 半径が違っても角度だけ', near(rotationDelta(piv, { x: 60, y: 50 }, { x: 50, y: 150 }), 90));
  check('rotationDelta: 真後ろへ回しても -180〜180 に収まる', Math.abs(rotationDelta(piv, { x: 100, y: 50 }, { x: 0, y: 51 })) <= 180);
  check('rotationDelta: 関節と同じ点なら 0', rotationDelta(piv, piv, { x: 1, y: 1 }) === 0);
  check('rotStep: ← = -1・→ = +1・Shift で 5 度・ほかは null', rotStep('ArrowLeft', false) === -1 && rotStep('ArrowRight', false) === 1 && rotStep('ArrowRight', true) === 5 && rotStep('ArrowLeft', true) === -5 && rotStep('ArrowUp', false) === null);
}

// ---- スタジオ: 可動域の端の判定 ----
{
  const t = BUILTIN_TEMPLATES[0];
  const lim = limitsFor(t);
  const [lo, hi] = lim.armLowerL;
  const pose = { bones: { armLowerL: { rot: lo, tx: 0, ty: 0, sx: 1, sy: 1 }, armUpperL: { rot: 10, tx: 0, ty: 0, sx: 1, sy: 1 } }, slots: {} };
  const hits = limitHits(pose, lim, ['armLowerL', 'armUpperL']);
  check('limitHits: 下限ちょうどの骨だけ・端は lo', hits.length === 1 && hits[0].bone === 'armLowerL' && hits[0].edge === 'lo');
  const near05 = { bones: { armLowerL: { rot: hi - 0.4, tx: 0, ty: 0, sx: 1, sy: 1 } }, slots: {} };
  check('limitHits: 端から 0.5 度以内は当たり（上限 = hi）', limitHits(near05, lim, ['armLowerL'])[0]?.edge === 'hi');
  const far = { bones: { armLowerL: { rot: hi - 0.6, tx: 0, ty: 0, sx: 1, sy: 1 } }, slots: {} };
  check('limitHits: 0.6 度離れたら当たりではない', limitHits(far, lim, ['armLowerL']).length === 0);
  check('limitHits: 可動域を外している（null）ときは空', limitHits(pose, null, ['armLowerL']).length === 0);
  check('limitHits: 可動域の無い骨（root）は当たらない', limitHits({ bones: { root: { rot: 0, tx: 0, ty: 0, sx: 1, sy: 1 } }, slots: {} }, lim, ['root']).length === 0);
}

// ---- スタジオ: オニオンの前後のキー ----
{
  check('onionTimes: 今の時刻の直前と直後', JSON.stringify(onionTimes([0, 0.25, 0.5, 1], 0.4)) === JSON.stringify({ prev: 0.25, next: 0.5 }));
  check('onionTimes: キーの上にいるときはそのキーを含めず前後を取る', JSON.stringify(onionTimes([0, 0.25, 0.5, 1], 0.5)) === JSON.stringify({ prev: 0.25, next: 1 }));
  check('onionTimes: 先頭では前が無く・末尾では後ろが無い', onionTimes([0, 1], 0).prev === null && onionTimes([0, 1], 0).next === 1 && onionTimes([0, 1], 1).next === null);
  check('onionTimes: 並びが前後してもよい・キーが無ければ両方 null', onionTimes([1, 0, 0.5], 0.7).prev === 0.5 && onionTimes([], 0.3).prev === null && onionTimes([], 0.3).next === null);
}

// ---- スタジオ: [ ] の順・ピン ----
{
  const t = BUILTIN_TEMPLATES[0];
  const c = buildMannequin(t);
  const all = boneOrder().map((b) => b.id);
  const used = usedBones(c);
  const order = studioBoneOrder(all, used);
  check('studioBoneOrder: 絵のある骨だけ・親子順のまま', order.every((b) => used.has(b)) && order.join() === all.filter((b) => order.includes(b)).join());
  check('studioBoneOrder: 掴める骨（手首・腰）と回せる骨（上腕・髪）は入り、目・眉・口は入らない', ['handL', 'hip', 'root', 'armUpperL', 'head'].every((b) => !used.has(b) || order.includes(b)) && !order.some((b) => /^(eye|brow)|^mouth$/.test(b)));
  check('isRotatable: root・目・眉・口は回せない・上腕・手・髪は回せる', !isRotatable('root') && !isRotatable('eyeL') && !isRotatable('browR') && !isRotatable('mouth') && isRotatable('armUpperL') && isRotatable('handL') && isRotatable('hairFront'));
  const first = order[0];
  const last = order[order.length - 1];
  check('stepBone: スタジオの順でも ] は最初から・最後の次は最初・[ は最後から', stepBone(order, null, 1) === first && stepBone(order, last, 1) === first && stepBone(order, null, -1) === last);
  check('togglePin: 手先・足先だけ付く・もう一度で外れる・元の配列は変えない', (() => {
    const base = ['footL', 'footR'];
    const a = togglePin(base, 'handL');
    const b = togglePin(a, 'footL');
    return a.join() === 'footL,footR,handL' && b.join() === 'footR,handL' && base.join() === 'footL,footR';
  })());
  check('togglePin: 腰・ひざなどは付かない（並びはそのまま）', togglePin(['footL'], 'hip').join() === 'footL' && togglePin(['footL'], 'legLowerL').join() === 'footL');
  check('PINNABLE は手先・足先の 4 つ', PINNABLE.join() === 'handL,handR,footL,footR');
}

// ---- 時刻の吸着（約束 SnapMotionTimeFn を呼ぶ）----
{
  // 約束どおりの偽物: 1/24 秒の格子・全部のキーの時刻・0・長さのうち一番近い物
  const fake: SnapMotionTimeFn = (anim, t) => {
    const dur = anim ? anim.duration : Infinity;
    const cands = [0, dur, Math.round(t * 24) / 24, ...(anim?.tracks ?? []).flatMap((tr) => tr.keys.map((k) => k.t))].filter((x) => Number.isFinite(x));
    return cands.reduce((b, c) => (Math.abs(c - t) < Math.abs(b - t) ? c : b), cands[0]);
  };
  const anim = {
    version: 1, id: 'user-x', name: 'x', family: 'humanoid', views: ['front'], duration: 1.3, loop: false, builtin: false,
    tracks: [{ bone: 'armUpperL', keys: [{ t: 0, rot: 0 }, { t: 0.1125, rot: 10 }, { t: 1.3, rot: 0 }] }],
  } as unknown as RigAnimation;
  check('snapStudioTime: キーの時刻（格子の外の 0.1125）に立てる', near(snapStudioTime(anim, 0.115, fake), 0.1125));
  check('snapStudioTime: 1 回きりの動きの長さ（1.3・格子の外）に立てる', near(snapStudioTime(anim, 1.299, fake), 1.3));
  check('snapStudioTime: 長さを超える・負の時刻は収める', snapStudioTime(anim, 99, fake) === 1.3 && snapStudioTime(anim, -3, fake) === 0);
  check('snapStudioTime: NaN は 0・吸着が範囲外を返しても収める', snapStudioTime(anim, Number.NaN, fake) === 0 && snapStudioTime(anim, 0.5, () => 5) === 1.3);
  check('snapStudioTime: 動きなし（null）は 0', snapStudioTime(null, 0.7, fake) === 0);
}

// ---- 取っ手の角度の積み上げ（180 度で巻き戻さない）----
{
  const pivot = { x: 0, y: 0 };
  const at = (deg: number): Vec2 => ({ x: 100 * Math.cos(deg * Math.PI / 180), y: 100 * Math.sin(deg * Math.PI / 180) });
  let acc = 0;
  let last = at(-170);
  for (let a = -150; a <= 170; a += 20) { acc = accumulateRotation(acc, pivot, last, at(a)); last = at(a); }
  check('accumulateRotation: -170 → +170 を 0 度側へ 20 度ずつ回すと 340 度（巻き戻さない）', near(acc, 340, 1e-6), `${acc}`);
  check('（比較）一度に -170 → +170 を測ると -20 度（rotationDelta は最短）', near(rotationDelta(pivot, at(-170), at(170)), -20, 1e-6));
  let acc2 = 0;
  let l2 = at(170);
  for (const a of [-170, -150, -130]) { acc2 = accumulateRotation(acc2, pivot, l2, at(a)); l2 = at(a); }
  check('accumulateRotation: ±180 をまたいで進むと 20 度ずつ積む（60 度）', near(acc2, 60, 1e-6), `${acc2}`);
  let acc3 = 0;
  let l3 = at(0);
  for (let a = 30; a <= 210; a += 30) { acc3 = accumulateRotation(acc3, pivot, l3, at(a)); l3 = at(a); }
  check('accumulateRotation: 200 度を超えて回せる（210 度）', near(acc3, 210, 1e-6));
  for (let a = 180; a >= 0; a -= 30) { acc3 = accumulateRotation(acc3, pivot, l3, at(a)); l3 = at(a); }
  check('accumulateRotation: 戻せば元の 0 度へ戻る', near(acc3, 0, 1e-6), `${acc3}`);
}

// ---- 時刻スライダーのキー・保留を積むキー ----
{
  check('sliderKeyTime: → は 1/24 秒・Shift+→ は 1 秒', near(sliderKeyTime('ArrowRight', false, 0.5, 20)!, 0.5 + 1 / 24) && near(sliderKeyTime('ArrowRight', true, 0.5, 20)!, 1.5));
  check('sliderKeyTime: ← は戻る・0 と長さで止まる', near(sliderKeyTime('ArrowLeft', false, 0.5, 20)!, 0.5 - 1 / 24) && sliderKeyTime('ArrowLeft', false, 0, 1) === 0 && sliderKeyTime('ArrowRight', true, 0.5, 1) === 1);
  check('sliderKeyTime: Home = 0・End = 長さ・ほかのキーは null', sliderKeyTime('Home', false, 0.7, 2) === 0 && sliderKeyTime('End', false, 0.7, 2) === 2 && sliderKeyTime('a', false, 0.7, 2) === null);
  check('keyFlushesRot: Tab・Delete・Enter・文字は先に積む', ['Tab', 'Delete', 'Enter', 'k', ' '].every((k) => keyFlushesRot(k, true)));
  check('keyFlushesRot: 修飾キー・Esc・ステージが受ける ←→ は積まない', ['Shift', 'Control', 'Escape'].every((k) => !keyFlushesRot(k, true)) && !keyFlushesRot('ArrowRight', true) && !keyFlushesRot('ArrowLeft', true));
  check('keyFlushesRot: ステージが受けない ←→（タイムライン・欄）は積む', keyFlushesRot('ArrowRight', false));
}

// ---- dragJoint の prev の受け渡し ----
{
  const tr = createPrevTracker();
  const p1 = { bones: { a: { rot: 1, tx: 0, ty: 0, sx: 1, sy: 1 } }, slots: {} } as unknown as FramePose;
  const p2 = { bones: {}, slots: {} } as unknown as FramePose;
  check('prev: 1 回目の move は渡さない（undefined）', tr.get() === undefined);
  tr.set(p1);
  check('prev: 2 回目は前の move の戻り値', tr.get() === p1);
  tr.set(p2);
  check('prev: 3 回目は 2 回目の戻り値', tr.get() === p2);
  tr.reset();
  check('prev: 離す・Esc で捨てると次のドラッグの 1 回目は無し', tr.get() === undefined);
}

// ---- スタジオのキーを取ってよい target ----
{
  const mk = (kids: unknown[] = [], closestHit = false): KeyNode => ({ contains: (o) => o === undefined ? false : kids.includes(o), closest: () => (closestHit ? {} : null) });
  const body = mk();
  const canvasN = mk();
  const bandBtn = mk();
  const tlBtn = mk();
  const menuItem = mk([], true);
  const inspector = mk();
  const wrap = mk([canvasN, bandBtn, tlBtn, menuItem]);
  const timelineHost = mk([tlBtn, menuItem]);
  const env = { body, wrap, timelineHost };
  check('studioKeyTarget: body・null・canvas・ステージの帯は取る', studioKeyTarget(body, env) && studioKeyTarget(null, env) && studioKeyTarget(canvasN, env) && studioKeyTarget(bandBtn, env));
  check('studioKeyTarget: タイムラインの中は取らない', !studioKeyTarget(tlBtn, env));
  check('studioKeyTarget: メニュー（.ra-menu・[role=menu]）は取らない', !studioKeyTarget(menuItem, env) && !studioKeyTarget(mk([], true), env));
  check('studioKeyTarget: 右の欄（ステージの外）は取らない', !studioKeyTarget(inspector, env));
}

// ---- スタジオでも再生できる（再生を無効にする文は無い）----
{
  const { readFileSync } = await import('node:fs');
  const src = readFileSync(new URL('../src/rig/stage.ts', import.meta.url), 'utf8');
  check('スタジオで再生を止める文「ポーズを付けている間は止まります」は無い・フレームは studio でも時刻を進める', !src.includes('ポーズを付けている間は止まります') && /if \(c && !frozen\(\) && v\.playing && !isScrubbing\(\)\)/.test(src));
}

// ---- 止まっている間の姿勢の使い回し・溜めた矢印の 1 手 ----
{
  const mkA = (): RigAnimation => ({ version: 1, id: 'user-1', name: 'x', family: 'humanoid', views: ['front'], duration: 1, loop: false, builtin: false, tracks: [] });
  const a1 = mkA(), a2 = mkA();
  const last = { pose: null, t: 0.5, animId: 'user-1', anim: a1 };
  check('canReusePose: 同じ時刻・同じ動きなら使い回す', canReusePose(last, 0, 0.5, 'user-1', a1));
  check('canReusePose: 元に戻すで動きの中身が変わったら作り直す（id と時刻は同じ）', !canReusePose(last, 0, 0.5, 'user-1', a2));
  check('canReusePose: 進んだ・時刻や動きが違う・まだ無い', !canReusePose(last, 0.01, 0.5, 'user-1', a1) && !canReusePose(last, 0, 0.6, 'user-1', a1) && !canReusePose(last, 0, 0.5, 'b', a1) && !canReusePose(null, 0, 0, null, null));
  const { readFileSync } = await import('node:fs');
  const src = readFileSync(new URL('../src/rig/stage.ts', import.meta.url), 'utf8');
  check('元に戻すボタンの前に、② の矢印で溜めた関節の 1 手も積む（flushNudge）', /flushPending\(\): void \{ flushNudge\(\); \}/.test(src) && /onDocPointerDown = \(\): void => \{ flushNudge\(\); \}/.test(src));
}

console.log(`\n${passes} passed, ${failures} failed`);
if (failures) process.exit(1);
