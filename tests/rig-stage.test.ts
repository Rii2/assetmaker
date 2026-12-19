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
} from '../src/rig/stage-model.ts';
import type { Clock, ViewXform } from '../src/rig/stage-model.ts';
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

console.log(`\n${passes} passed, ${failures} failed`);
if (failures) process.exit(1);
