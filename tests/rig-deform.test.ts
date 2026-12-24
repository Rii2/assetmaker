// Run with: node --experimental-strip-types --no-warnings tests/rig-deform.test.ts
// なめらかな変形（関節の曲げ・揺れの鎖・保存・再生と書き出しの一致）の試験。docs/assetmaker/p11-contract.md。
import { addCustomSlot, addVariant, applySkin, emptyCharacter, moveSlot, removeCustomSlot, setActive } from '../src/rig/character.ts';
import { bakeFrames, createAuto, stepAuto } from '../src/rig/auto.ts';
import { frameCount, frameTime, sampleAnimation } from '../src/rig/anim.ts';
import { slotGeom, slotRig } from '../src/rig/deform/items.ts';
import { softItems } from '../src/rig/deform/gl-draw.ts';
import { meshBounds, meshRestPoint } from '../src/rig/deform/mesh.ts';
import { deformFromUnknown, setDeform, setSlotDeform } from '../src/rig/deform/plan.ts';
import { createTimeline, stagePose } from '../src/rig/deform/timeline.ts';
import { slotDef, usedBones } from '../src/rig/family.ts';
import { buildMannequin } from '../src/rig/mannequin.ts';
import { packCharacter, unpackCharacter } from '../src/rig/package.ts';
import { PRESET_ANIMATIONS, animationsFor } from '../src/rig/presets/index.ts';
import { alphaBounds, itemsBounds, renderFrame } from '../src/rig/raster.ts';
import { makeColorSkins } from '../src/rig/recolor.ts';
import { lowestPoint, solve } from '../src/rig/skeleton.ts';
import { hitSlot, itemBox } from '../src/rig/stage-model.ts';
import { BUILTIN_TEMPLATES } from '../src/rig/templates.ts';
import { AUTO_DEFAULT } from '../src/rig/types.ts';
import { deformRow, knobToStiff, stiffToKnob } from '../src/rig/ui-deform-model.ts';
import type { RGBAImage } from '../src/core/types.ts';
import type { Attachment, DrawItem, FramePose, PngCodec, RigAnimation, RigCharacter, Vec2 } from '../src/rig/types.ts';

let passes = 0; let failures = 0;
function check(name: string, ok: boolean, detail = ''): void {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
  if (ok) passes++; else failures++;
}

// ---- 試験用の絵 ------------------------------------------------------------------------------
type P = readonly [number, number];
interface Art { image: RGBAImage; x: number; y: number }
/** 太さの変わる折れ線を塗った絵（縁はなめらか）。 */
function tube(pts: readonly P[], r: readonly number[], fill: readonly number[]): Art {
  const M = Math.max(...r) + 3;
  const x0 = Math.floor(Math.min(...pts.map((p) => p[0])) - M); const y0 = Math.floor(Math.min(...pts.map((p) => p[1])) - M);
  const width = Math.ceil(Math.max(...pts.map((p) => p[0])) + M) - x0; const height = Math.ceil(Math.max(...pts.map((p) => p[1])) + M) - y0;
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    let best = Infinity;
    for (let i = 0; i + 1 < pts.length; i++) {
      const dx = pts[i + 1][0] - pts[i][0]; const dy = pts[i + 1][1] - pts[i][1]; const px = x + x0 + 0.5 - pts[i][0]; const py = y + y0 + 0.5 - pts[i][1];
      const t = Math.max(0, Math.min(1, (px * dx + py * dy) / (dx * dx + dy * dy)));
      best = Math.min(best, Math.hypot(px - dx * t, py - dy * t) - (r[i] + (r[i + 1] - r[i]) * t));
    }
    const a = Math.max(0, Math.min(1, 0.5 - best));
    if (a > 0) data.set([fill[0], fill[1], fill[2], a * 255], (y * width + x) * 4);
  }
  return { image: { data, width, height }, x: x0, y: y0 };
}
function box(x: number, y: number, w: number, h: number, fill: readonly number[]): Art {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) data.set([fill[0], fill[1], fill[2], 255], i * 4);
  return { image: { data, width: w, height: h }, x, y };
}

const [FS, , SS] = BUILTIN_TEMPLATES;
const J = FS.joints;
const p = (k: string): P => [J[k].x, J[k].y];
/** 長い髪・しっぽ・猫の耳・スカートの人。split = 腕と脚をひじ・ひざで分ける。 */
function demo(split: boolean): RigCharacter {
  let c = emptyCharacter(FS, 'demo', FS.width, FS.height);
  const v = (id: string, a: Art): void => { c = addVariant(c, id, '基本', a.image, a.x, a.y); };
  const HAIR = [196, 120, 70]; const SKIN = [255, 224, 200]; const CLOTH = [90, 140, 215];
  v('hairBack', box(J.head.x - 60, 60, 120, 370, HAIR));
  v('tail', tube([p('tail'), [J.tail.x + 60, J.tail.y + 30], [J.tail.x + 130, J.tail.y + 10], [J.tail.x + 160, J.tail.y - 70], [J.tail.x + 120, J.tail.y - 125]], [10, 16, 20, 20, 8], HAIR));
  for (const s of ['L', 'R']) {
    const up = `armUpper${s}`; const lo = `armLower${s}`; const lu = `legUpper${s}`; const ll = `legLower${s}`;
    if (split) {
      v(up, tube([p(up), p(lo)], [20, 15], CLOTH)); v(lo, tube([p(lo), p(`hand${s}`)], [15, 11], SKIN));
      v(lu, tube([p(lu), p(ll)], [28, 21], CLOTH)); v(ll, tube([p(ll), p(`foot${s}`)], [21, 14], SKIN));
    } else {
      v(up, tube([p(up), p(lo), p(`hand${s}`)], [20, 15, 11], CLOTH));
      v(lu, tube([p(lu), p(ll), p(`foot${s}`)], [28, 21, 14], CLOTH));
    }
    const d = s === 'L' ? -1 : 1;
    v(`ear${s}`, tube([[J.head.x + d * 38, 78], [J.head.x + d * 66, 6]], [18, 4], HAIR));
  }
  v('neck', box(J.neck.x - 16, 165, 32, 75, SKIN));
  v('body', box(J.chest.x - 52, 232, 104, 240, CLOTH));
  v('skirt', box(J.hip.x - 70, 470, 140, 140, [215, 90, 110]));
  v('head', tube([[300, 112], [300, 128]], [56, 52], SKIN));
  return c;
}
const RIGID = demo(false);
const ONE = setDeform(RIGID, { enabled: true });
const TWO = setDeform(demo(true), { enabled: true });
const posed = (rot: Record<string, number>): FramePose => ({ bones: Object.fromEntries(Object.entries(rot).map(([k, r]) => [k, { rot: r, tx: 0, ty: 0, sx: 1, sy: 1 }])), slots: {} });
const item = (items: readonly DrawItem[], slot: string): DrawItem => items.find((i) => i.slot === slot)!;
const same = (a: RGBAImage, b: RGBAImage): number => { let d = 0; for (let i = 0; i < a.data.length; i++) d = Math.max(d, Math.abs(a.data[i] - b.data[i])); return a.data.length === b.data.length ? d : 999; };
const preset = (id: string): RigAnimation => PRESET_ANIMATIONS.find((a) => a.id === id)!;
/** 基準の点が、変形の後どこへ行くか。 */
function moved(it: DrawItem, x: number, y: number): Vec2 | null {
  if (!it.mesh) return { x: it.m[0] * x + it.m[2] * y + it.m[4], y: it.m[1] * x + it.m[3] * y + it.m[5] };
  const { rest, tris } = it.mesh.grid; const { xy } = it.mesh;
  for (let k = 0; k < tris.length; k += 3) {
    const a = tris[k] * 2; const b = tris[k + 1] * 2; const c = tris[k + 2] * 2;
    const e1x = rest[b] - rest[a]; const e1y = rest[b + 1] - rest[a + 1]; const e2x = rest[c] - rest[a]; const e2y = rest[c + 1] - rest[a + 1];
    const det = e1x * e2y - e1y * e2x; const dx = x - rest[a]; const dy = y - rest[a + 1];
    const u = (dx * e2y - dy * e2x) / det; const w = (e1x * dy - e1y * dx) / det;
    if (u < -1e-6 || w < -1e-6 || u + w > 1 + 1e-6) continue;
    return { x: xy[a] + (xy[b] - xy[a]) * u + (xy[c] - xy[a]) * w, y: xy[a + 1] + (xy[b + 1] - xy[a + 1]) * u + (xy[c + 1] - xy[a + 1]) * w };
  }
  return null;
}

// ---- 1. 前と同じ所 ----------------------------------------------------------------------------
{
  const R = { x: 0, y: -60, w: 640, h: 980 };
  const rest = solve(ONE, FS, posed({})).items;
  check('動かしていない姿勢では網を付けない', rest.every((i) => !i.mesh));
  check('動かしていない姿勢は、硬いパーツと同じ画素', same(renderFrame(rest, R, { scale: 0.5 }), renderFrame(solve(RIGID, FS, posed({})).items, R, { scale: 0.5 })) === 0);
  const walk = bakeFrames(RIGID, FS, preset('walk'), 12, AUTO_DEFAULT);
  const off = bakeFrames(setDeform(ONE, { enabled: false }), FS, preset('walk'), 12, AUTO_DEFAULT);
  check('変形を持たない・切ったキャラクターは、同じ姿勢・網なし', JSON.stringify(walk) === JSON.stringify(off) && walk.every((f) => !f.soft && solve(RIGID, FS, f).items.every((i) => !i.mesh)));
  const rot = posed({ armUpperL: 40, armLowerL: -70 });
  check('ひじから離れた所は、硬いパーツと同じ位置（手首）', (() => {
    const a = moved(item(solve(ONE, FS, rot).items, 'armUpperL'), J.handL.x, J.handL.y)!; const b = solve(TWO, FS, rot).bones.handL;
    return Math.hypot(a.x - (b[0] * J.handL.x + b[2] * J.handL.y + b[4]), a.y - (b[1] * J.handL.x + b[3] * J.handL.y + b[5])) < 0.6;
  })());
}

// ---- 2. 曲げ ---------------------------------------------------------------------------------
{
  let worst = 0;
  for (const deg of [30, 75, 120, -110]) for (const [u, l] of [['armUpperL', 'armLowerL'], ['legUpperR', 'legLowerR']]) {
    const items = solve(TWO, FS, posed({ [u]: -20, [l]: deg })).items;
    for (let d = -10; d <= 10; d += 2) {
      const q = { x: J[l].x + d, y: J[l].y + 3 };
      const a = moved(item(items, u), q.x, q.y); const b = moved(item(items, l), q.x, q.y);
      if (a && b) worst = Math.max(worst, Math.hypot(a.x - b.x, a.y - b.y));
    }
  }
  check('分けた腕・脚の継ぎ目がずれない（同じ基準の点は同じ所へ）', worst < 1.2, `最大 ${worst.toFixed(2)} 画素`);

  let holes = 0; let ratio = Infinity;
  const area = (img: RGBAImage): number => { let n = 0; for (let i = 3; i < img.data.length; i += 4) n += img.data[i] / 255; return n; };
  const only = (c: RigCharacter, pose: FramePose): RGBAImage => { const it = solve(c, FS, pose).items.filter((i) => i.slot === 'armUpperL'); return renderFrame(it, itemsBounds(it)!); };
  const flat = area(only(ONE, posed({})));
  for (const deg of [45, 90, 135, -90]) {
    const img = only(ONE, posed({ armLowerL: deg }));
    ratio = Math.min(ratio, area(img) / flat);
    // 外とつながっていない透明な点 = 絵の中の穴
    const { width: w, height: h, data } = img; const seen = new Uint8Array(w * h); const st = [0];
    seen[0] = 1;
    while (st.length) { const k = st.pop()!; const x = k % w; for (const n of [x > 0 ? k - 1 : -1, x < w - 1 ? k + 1 : -1, k - w, k + w]) if (n >= 0 && n < w * h && !seen[n] && data[n * 4 + 3] < 128) { seen[n] = 1; st.push(n); } }
    for (let k = 0; k < w * h; k++) if (!seen[k] && data[k * 4 + 3] < 128) holes++;
  }
  check('曲げても絵に穴があかない', holes === 0, `${holes} 点`);
  check('曲げても腕がやせない（面積が 9 割以上）', ratio > 0.9, ratio.toFixed(3));

  const items = solve(ONE, FS, posed({ armUpperL: 60, armLowerL: -80, chest: 12, neck: -10 })).items;
  const b = itemsBounds(items)!; const big = renderFrame(items, { x: b.x - 40, y: b.y - 40, w: b.w + 80, h: b.h + 80 }); const ab = alphaBounds(big)!;
  check('外接の中に絵が全部入る', ab.x >= 40 && ab.y >= 40 && ab.x + ab.w <= 40 + b.w && ab.y + ab.h <= 40 + b.h, JSON.stringify([ab, b]));
  const hand = moved(item(items, 'armUpperL'), J.handL.x, J.handL.y - 12)!;
  check('曲がった先を押すと、その腕が選べる', hitSlot([item(items, 'armUpperL')], hand) === 'armUpperL');
  const arm = item(items, 'armUpperL'); const back = meshRestPoint(arm.mesh!, hand.x, hand.y)!;
  check('動かした点から元の絵の点へ戻せる', Math.hypot(back.x - J.handL.x, back.y - (J.handL.y - 12)) < 0.5);
  const bx = itemBox(arm); const mb = meshBounds(arm.mesh!)!;
  check('選んだ枠は、変形した絵の外接', bx.x === mb[0] && bx.y === mb[1]);
  check('1 枚の腕でも、ひじと手首を掴める（硬いままなら出さない）', usedBones(ONE).has('armLowerL') && usedBones(ONE).has('handL') && !usedBones(RIGID).has('armLowerL') && !usedBones(setSlotDeform(ONE, 'armUpperL', { mode: 'rigid' })).has('armLowerL'));
  check('「硬い」にしたパーツは網を付けない', !item(solve(setSlotDeform(ONE, 'armUpperL', { mode: 'rigid' }), FS, posed({ armUpperL: 60, armLowerL: -80 })).items, 'armUpperL').mesh);
  check('頭と顔は曲げない', !item(items, 'head').mesh);
}

// ---- 3. 再生と書き出しの一致・繰り返し ------------------------------------------------------------
{
  const walk = preset('walk');
  const a = createTimeline(ONE, FS, walk, AUTO_DEFAULT); const b = createTimeline(ONE, FS, walk, AUTO_DEFAULT);
  const ts = [0.5, 0.1, 0.83, 0.1, 0.5]; const key = (f: FramePose): string => JSON.stringify([f.bones, f.slots, Object.entries(f.soft ?? {}).map(([k, v]) => [k, [...v]])]);
  const B = new Map(ts.slice().sort().map((t) => [t, key(b.poseAt(t))]));
  check('どの順で聞いても、同じ時刻は同じ姿勢', ts.every((t) => key(a.poseAt(t)) === B.get(t)));
  const fr = bakeFrames(ONE, FS, walk, 24, AUTO_DEFAULT);
  check('書き出しのコマ = 画面が描く時刻の姿勢', fr.length === frameCount(walk, 24) && fr.every((f, i) => key(f) === key(stagePose(ONE, FS, walk, AUTO_DEFAULT, frameTime(walk, 24, i)))));
  check('揺れる物に鎖の角度が付く', ['hairBack', 'tail', 'skirt', 'earL', 'earR'].every((s) => (fr[0].soft?.[s]?.length ?? 0) > 0));

  let seam = 0; let step = 0; let top = 0; let bad = ''; let low = 0;
  for (const an of animationsFor('front')) {
    const f = bakeFrames(ONE, FS, an, 30, AUTO_DEFAULT);
    for (let i = 0; i < f.length; i++) for (const [s, v] of Object.entries(f[i].soft ?? {})) {
      const n = f[(i + 1) % f.length].soft![s]; let d = 0;
      for (let k = 0; k < v.length; k++) { d = Math.max(d, Math.abs(v[k] - n[k])); top = Math.max(top, Math.abs(v[k])); if (!Number.isFinite(v[k])) bad = `${an.id} ${s}`; }
      if (i < f.length - 1) { if (d > step) step = d; } else if (an.loop) seam = Math.max(seam, d);
    }
    if (an.ground === 'lock') for (const x of f) low = Math.max(low, Math.abs(lowestPoint(solve(ONE, FS, x).items)! - lowestPoint(solve(ONE, FS, null).items)!));
  }
  check('全部の動きで、揺れが数でなくならない', bad === '', bad);
  check('全部の動きで、1/30 秒に 1 節 9 度より速く振れない（震えない）', step < 9, `最大 ${step.toFixed(1)} 度`);
  check('全部の動きで、1 節の曲がりが上限の中', top <= 16.01, `最大 ${top.toFixed(1)} 度`);
  check('繰り返しのつなぎ目で跳ねない', seam < 4, `最大 ${seam.toFixed(1)} 度`);
  check('接地する動きは、足もとの高さが変わらない', low < 0.5, `最大 ${low.toFixed(2)} 画素`);

  const none = bakeFrames(ONE, FS, walk, 24, { breath: 0, blink: 0, sway: 0 });
  check('「揺れ」を切ると鎖は動かず、関節は曲がる', none.every((f) => !f.soft) && none.some((f) => item(solve(ONE, FS, f).items, 'armUpperL').mesh));
  const strong = bakeFrames(setSlotDeform(ONE, 'tail', { amp: 2 }), FS, walk, 24, AUTO_DEFAULT); const off = bakeFrames(setSlotDeform(ONE, 'tail', { amp: 0 }), FS, walk, 24, AUTO_DEFAULT);
  const peak = (f: FramePose[]): number => Math.max(...f.flatMap((x) => [...x.soft!.tail].map(Math.abs)));
  check('揺れの大きさが効く（2 倍・0）', peak(strong) > peak(fr) * 1.4 && peak(off) === 0, `${peak(fr).toFixed(1)} → ${peak(strong).toFixed(1)}`);
  const calm = bakeFrames(setDeform(ONE, { wind: 0 }), FS, null, 12, { breath: 0, blink: 0, sway: 1 }); const windy = bakeFrames(setDeform(ONE, { wind: 1 }), FS, null, 12, { breath: 0, blink: 0, sway: 1 });
  check('風が無ければ、止まっている間は揺れない・あれば揺れる', peak(calm) < 1e-6 && peak(windy) > 0.2, `${peak(calm)} ${peak(windy).toFixed(2)}`);
}

// ---- 4. 1 コマずつ進める口（stepAuto）-------------------------------------------------------------
{
  const run = preset('run'); const s = createAuto(1); let far = 0; let jump = 0; let prev: Float32Array | null = null;
  const c0 = setDeform(ONE, { wind: 0 }); const t0 = createTimeline(c0, FS, run, AUTO_DEFAULT);
  for (let i = 0; i <= 60 * 8; i++) {
    const t = i / 60; const f = stepAuto(s, c0, FS, sampleAnimation(run, t), i ? 1 / 60 : 0, AUTO_DEFAULT);
    const h = f.soft?.hairBack;
    if (h && prev) for (let k = 0; k < h.length; k++) jump = Math.max(jump, Math.abs(h[k] - prev[k]));
    if (h && t > 6) { const r = t0.poseAt(t).soft!.hairBack; for (let k = 0; k < h.length; k++) far = Math.max(far, Math.abs(h[k] - r[k])); }
    if (h) prev = h;
  }
  check('1 コマずつ進めても、髪が鎖で揺れる（なめらかに）', prev !== null && jump < 5, `1 コマの最大 ${jump.toFixed(1)} 度`);
  check('1 コマずつ進めた揺れは、繰り返しの揺れに落ち着く', far < 2.5, `差の最大 ${far.toFixed(1)} 度`);
}
{
  // 走りの途中で絵が替わる: 色違いの写し（絵は別の物・網の形は同じ）なら揺れは続き、形の違う絵なら初めから
  const run = preset('run'); const made = makeColorSkins(setDeform(ONE, { wind: 0.5 }), [{ name: '緑', sources: [[196, 120, 70], [215, 90, 110]], targets: [[60, 200, 90], [80, 90, 210]] }]).character; const green = applySkin(made, made.skins[0].id);
  /** i コマ目に who(i) を出して進める。cut = 後ろ髪の揺れだけを、わざと初めからにするコマ。 */
  const play = (who: (i: number) => RigCharacter, cut = -1): { soft: string[]; hair: string[]; move: number[]; live: ReturnType<typeof createAuto> } => {
    const live = createAuto(1); const soft: string[] = []; const hair: string[] = []; const move: number[] = []; let prev: Float32Array | null = null;
    for (let i = 0; i < 120; i++) {
      if (i === cut) delete live.soft!.chains.hairBack;
      const c = who(i); const f = stepAuto(live, c, FS, sampleAnimation(run, i / 60), i ? 1 / 60 : 0, AUTO_DEFAULT); const xy = item(solve(c, FS, f).items, 'hairBack')?.mesh?.xy;
      soft.push(JSON.stringify(Object.entries(f.soft ?? {}).map(([k, v]) => [k, ...v]))); hair.push(JSON.stringify([...(f.soft?.hairBack ?? [])]));
      let far = 0; if (xy && prev?.length === xy.length) for (let k = 0; k < xy.length; k += 2) far = Math.max(far, Math.hypot(xy[k] - prev[k], xy[k + 1] - prev[k + 1]));
      move.push(far); prev = xy ? new Float32Array(xy) : prev;
    }
    return { soft, hair, move, live };
  };
  const equal = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && a.every((x, i) => x === b[i]);
  const plain = play(() => made); const swaps = [31, 44, 58, 73].map((at) => ({ at, r: play((i) => (i < at ? made : green)) })); const most = Math.max(...plain.move.slice(30)); const pop = Math.max(...swaps.map(({ at, r }) => r.move[at]));
  const softs = Object.keys(plain.live.soft!.chains);
  check('着替え: 色違いのスキンに替えたコマでも、髪・しっぽ・スカートの揺れは替えない時とぴったり同じ', softs.length >= 3 && softs.every((k) => green.slots[k].variants[green.slots[k].active].name === '基本 緑') && swaps.every(({ r }) => equal(r.soft, plain.soft)) && pop <= most, `${softs.join()}・後ろ髪の 1 コマの動き ${pop.toFixed(1)} 画素（替えない時の最大 ${most.toFixed(1)}）`);
  check('着替え: 1 コマごとに替えても・元の見た目に戻しても同じ', equal(play((i) => (i > 40 && i % 2 ? green : made)).soft, plain.soft));
  const now = green.slots.hairBack.variants[green.slots.hairBack.active];
  check('着替え: 形を比べるのは替わったコマだけ（その後は、新しい絵の網を持つ）', swaps[0].r.live.soft!.chains.hairBack.nodes === slotGeom(green, FS, slotDef(green, 'hairBack')!, now).geom!.nodes && plain.live.soft!.chains.hairBack.nodes !== swaps[0].r.live.soft!.chains.hairBack.nodes);
  // 形の違う絵: 長さだけが違う（節の数は同じ）・ずっと短い
  const cut = 50; const other = (h: number): RigCharacter => { const a = box(J.head.x - 60, 60, 120, h, [196, 120, 70]); const c = addVariant(made, 'hairBack', '別の形', a.image, a.x, a.y); return setActive(c, 'hairBack', c.slots.hairBack.variants.length - 1); };
  const nodes = (c: RigCharacter): string => { const g = slotGeom(c, FS, slotDef(c, 'hairBack')!, c.slots.hairBack.variants[c.slots.hairBack.active]).geom!; return `${g.cols}×${g.n}`; };
  const shapes = [372, 200].map(other); const began = shapes.map((c) => { const who = (i: number): RigCharacter => (i < cut ? made : c); const r = play(who); return equal(r.hair, play(who, cut).hair) && r.hair[cut] !== plain.hair[cut]; });
  check('形の違う絵に替えた時は、今までどおり揺れの初めから', nodes(shapes[0]) === nodes(made) && nodes(shapes[1]) !== nodes(made) && began.every(Boolean), `列×節 ${nodes(made)} → ${shapes.map(nodes).join()}`);
  // しまっている間に着替えた髪（形は同じ）は、しまう前の揺れの続きにしない
  const off = [1, 25].map((n) => { const who = (i: number): RigCharacter => (i < cut ? made : i < cut + n ? setActive(green, 'hairBack', -1) : green); return equal(play(who).hair, play(who, cut + n).hair); });
  check('しまっている間に着替えて戻した絵は、今までどおり揺れの初めから', off.every(Boolean));
}

// ---- 5. 飾り・替えの絵 ---------------------------------------------------------------------------
{
  const r = addCustomSlot(ONE, 'リボン', 'hairBack'); const rib = box(J.head.x - 12, 330, 24, 24, [200, 30, 60]);
  const c = addVariant(r.character, r.slotId!, '基本', rib.image, rib.x, rib.y);
  const f = bakeFrames(c, FS, preset('run'), 12, AUTO_DEFAULT)[3]; const it = solve(c, FS, f).items;
  const a = moved(item(it, 'hairBack'), J.head.x, 342)!; const b = moved(item(it, r.slotId!), J.head.x, 342)!;
  check('髪に付けた飾りは、髪と一緒に動く', Math.hypot(a.x - b.x, a.y - b.y) < 0.6 && !f.soft![r.slotId!], `${Math.hypot(a.x - b.x, a.y - b.y).toFixed(2)} 画素`);
  const hid = bakeFrames(setActive(ONE, 'tail', -1), FS, preset('walk'), 12, AUTO_DEFAULT)[0];
  check('出していないパーツは計算しない', !hid.soft!.tail);
}

// ---- 6. 画面の描き方の控え（WebGL が無いとき）-------------------------------------------------------
{
  const it = solve(ONE, FS, posed({ armLowerL: 80, chest: 10 })).items;
  const s = softItems(it, [0.5, 0, 0, 0.5, 20, 30], 1, 400, 520)!; const want = renderFrame(it, { x: (s.x - 20) * 2, y: (s.y - 30) * 2, w: s.image.width * 2, h: s.image.height * 2 }, { scale: 0.5 });
  check('控えの描き方は、書き出しと同じ絵', same(s.image, want) <= 2, `${same(s.image, want)}`);
}

// ---- 7. 保存 ---------------------------------------------------------------------------------
{
  const png: PngCodec = {
    async encode(im) { const o = new Uint8Array(8 + im.data.length); new DataView(o.buffer).setUint32(0, im.width); new DataView(o.buffer).setUint32(4, im.height); o.set(im.data, 8); return o; },
    async decode(d) { const v = new DataView(d.buffer, d.byteOffset); return { width: v.getUint32(0), height: v.getUint32(4), data: new Uint8ClampedArray(d.slice(8)) }; },
  };
  const c = setSlotDeform(setDeform(ONE, { wind: 1.2 }), 'tail', { mode: 'soft', amp: 1.5, stiff: 2, pin: 0.2 });
  const back = (await unpackCharacter(await packCharacter(c, FS, png), png)).character;
  check('保存して開くと、変形の設定が戻る', JSON.stringify(back.deform) === JSON.stringify(c.deform), JSON.stringify(back.deform));
  const old = (await unpackCharacter(await packCharacter(RIGID, FS, png), png)).character;
  check('前の版のキャラクターは、変形なしのまま開く', old.deform === undefined && !('deform' in old));
  const ids = new Set(['tail', 'body']);
  check('知らない版・形の違う物は、変形なしにする', [undefined, null, 3, [], {}, { version: 2, enabled: true, wind: 1, slots: {} }].every((v) => deformFromUnknown(v, ids) === undefined));
  check('形の足りない設定を持つキャラクターは、硬いパーツとして動く', solve({ ...RIGID, deform: { enabled: true } } as unknown as RigCharacter, FS, posed({ armLowerL: 60 })).items.every((i) => !i.mesh));
  const cl = deformFromUnknown({ version: 1, enabled: true, wind: 99, slots: { tail: { mode: 'x', amp: -5, pin: 'a', stiff: 100 }, nope: { amp: 1 }, body: 7 } }, ids)!;
  check('範囲の外の値は収め、知らないスロットは捨てる', cl.wind === 2 && JSON.stringify(cl.slots) === '{"tail":{"amp":0,"stiff":4}}', JSON.stringify(cl));
  check('変わらない編集は同じ物を返す', setDeform(ONE, { enabled: true }) === ONE && setSlotDeform(ONE, 'tail', {}) === ONE && setSlotDeform(ONE, 'nope', { amp: 1 }) === ONE);
  const reset = setSlotDeform(c, 'tail', { mode: undefined, amp: undefined, stiff: undefined, pin: undefined });
  check('自動に戻すと、そのパーツの設定が消える', Object.keys(reset.deform!.slots).length === 0);
}

// ---- 8. 設定の欄 ------------------------------------------------------------------------------
{
  const row = (c: RigCharacter, s: string | null) => deformRow(c, FS, s);
  check('欄: 選んでいない・切っているときは出さない', row(ONE, null) === null && row(RIGID, 'tail') === null);
  check('欄: 自動の決め方（しっぽ = 揺れる・腕 = 曲がる・頭 = 硬い）', row(ONE, 'tail')!.knobs === 'soft' && row(ONE, 'armUpperL')!.knobs === 'bend' && row(ONE, 'head')!.knobs === 'none');
  check('欄: 手直しがあれば「自動に戻す」', row(setSlotDeform(ONE, 'tail', { amp: 2 }), 'tail')!.custom && !row(ONE, 'tail')!.custom);
  check('かたさのつまみ: 真ん中が 1・端が 1/4 と 4', stiffToKnob(1) === 0 && knobToStiff(100) === 4 && knobToStiff(-100) === 0.25 && [-100, -45, 0, 70].every((k) => stiffToKnob(knobToStiff(k)) === k));
}

// ---- 8b. 見直しで見つかった所 ---------------------------------------------------------------------
{
  // 道のりの計算が、絵の大きさによって終わらなくならない
  const t0 = performance.now(); let n = 0;
  for (let w = 150; w <= 2000; w = Math.round(w * 1.13)) for (const id of ['tail', 'earL']) {
    const s = w / 180; const o = id === 'tail' ? J.tail : J.head;
    const a = tube([[o.x, o.y], [o.x + 60 * s, o.y + 30 * s], [o.x + 130 * s, o.y + 10 * s], [o.x + 150 * s, o.y - 70 * s]], [8 * s, 14 * s, 16 * s, 5 * s], [9, 9, 9]);
    const c = addVariant(emptyCharacter(FS, 'x', 4000, 4000), id, '基本', a.image, a.x, a.y);
    if (slotRig(setDeform(c, { enabled: true }), FS, id, c.slots[id].variants[0])) n++;
    if (performance.now() - t0 > 60000) break;
  }
  check('しっぽ・耳の道のりは、どの大きさの絵でもすぐ終わる', n > 30, `${n} 枚・${((performance.now() - t0) / 1000).toFixed(1)} 秒（絵を作る時間も含む）`);

  let shake = 0; let who = '';
  for (const id of ['hairBack', 'tail', 'skirt', 'earL', 'earR']) {
    const c = setSlotDeform(ONE, id, { stiff: 4 });
    for (const an of ['idle', 'walk', 'run', 'attack', 'down']) {
      const tl = createTimeline(c, FS, preset(an), AUTO_DEFAULT); let p0: Float32Array | null = null; let p1: Float32Array | null = null;
      for (let t = 0; t < Math.min(1, tl.duration); t += 1 / 120) {
        const v = tl.poseAt(t).soft![id];
        // 行ったり来たり（2 階の差）
        if (p0 && p1) for (let k = 0; k < v.length; k++) { const d = Math.abs(v[k] - 2 * p1[k] + p0[k]); if (d > shake) { shake = d; who = `${an} ${id}`; } }
        p0 = p1; p1 = v;
      }
    }
  }
  check('いちばんかたくしても震えない', shake < 1.5, `${shake.toFixed(2)} 度（${who}）`);

  const r = addCustomSlot(ONE, '杖', 'handL'); const staff = box(J.handL.x - 5, J.handL.y - 250, 10, 300, [90, 60, 30]); const held = addVariant(r.character, r.slotId!, '基本', staff.image, staff.x, staff.y);
  const it = item(solve(held, FS, posed({ armLowerL: 50, handL: 40 })).items, r.slotId!);
  check('手に持たせた自由なパーツは曲がらない', !it.mesh);
  check('自由なパーツを消すと、その手直しも消える・移すと付いて行く', !removeCustomSlot(setSlotDeform(held, r.slotId!, { mode: 'bend' }), r.slotId!).deform!.slots[r.slotId!]
    && moveSlot(setSlotDeform(ONE, 'tail', { amp: 2 }), 'tail', 'cape').deform!.slots.cape?.amp === 2);

  const rb = addCustomSlot(ONE, 'リボン', 'hairBack'); const rib = box(J.head.x - 12, 330, 24, 24, [200, 30, 60]);
  const stiffHair = setSlotDeform(addVariant(rb.character, rb.slotId!, '基本', rib.image, rib.x, rib.y), 'hairBack', { mode: 'rigid' });
  const f = bakeFrames(stiffHair, FS, preset('run'), 12, AUTO_DEFAULT)[3]; const its = solve(stiffHair, FS, f).items;
  check('髪を硬くすると、飾りも一緒に硬いまま動く', !item(its, rb.slotId!).mesh && JSON.stringify(item(its, rb.slotId!).m) === JSON.stringify(item(its, 'hairBack').m) && Math.abs(f.bones.hairBack?.rot ?? 0) > 0.1);

  const live = createAuto(1); let c = ONE; const tail: number[] = [];
  for (let i = 0; i < 240; i++) { if (i === 120) c = setSlotDeform(c, 'tail', { stiff: 0.25 }); const x = stepAuto(live, c, FS, sampleAnimation(preset('jump'), (i / 60) % 0.9), 1 / 60, AUTO_DEFAULT); tail.push(x.soft!.tail[0]); }
  const live2 = createAuto(1); let far = 0; let pop = 0;
  for (let i = 0; i < 240; i++) { const x = stepAuto(live2, ONE, FS, sampleAnimation(preset('jump'), (i / 60) % 0.9), 1 / 60, AUTO_DEFAULT); far = Math.max(far, Math.abs(x.soft!.tail[0] - tail[i])); if (i) pop = Math.max(pop, Math.abs(tail[i] - tail[i - 1])); }
  check('1 コマずつ進めている途中でかたさを変えても効く・跳ねない', far > 0.5 && pop < 4, `${far.toFixed(1)} / ${pop.toFixed(1)} 度`);

  const zero: RigCharacter = { ...TWO, joints: { ...TWO.joints, armLowerL: { ...TWO.joints.armUpperL } } };
  check('ひじが肩と同じ所にあっても、前腕は自分の骨で動く', !item(solve(zero, FS, posed({ armLowerL: 60, handL: 1 })).items, 'armLowerL').mesh);

  let over = 0;
  for (const deg of [20, 45, 70, 100]) for (const id of ['armUpperL', 'hairBack', 'tail']) {
    const pose = posed({ root: deg, armLowerL: 40 }); pose.soft = Object.fromEntries(Object.entries(bakeFrames(ONE, FS, preset('down'), 6, AUTO_DEFAULT)[3].soft!));
    const i = solve(ONE, FS, pose).items.filter((x) => x.slot === id); const b = itemsBounds(i)!; const im = renderFrame(i, { x: b.x - 30, y: b.y - 30, w: b.w + 60, h: b.h + 60 }); const a = alphaBounds(im)!;
    over = Math.max(over, 30 - a.x, 30 - a.y, a.x + a.w - 30 - b.w, a.y + a.h - 30 - b.h);
  }
  check('回した絵の外接も、絵からはみ出さない', over <= 0, `${over} 画素`);
}

// ---- 9. 素体（正面・SD・横向き）--------------------------------------------------------------------
for (const T of BUILTIN_TEMPLATES) {
  const c = setDeform(buildMannequin(T), { enabled: true }); let ok = true; let n = 0;
  for (const a of animationsFor(T.view)) for (const f of bakeFrames(c, T, a, 6, AUTO_DEFAULT)) for (const it of solve(c, T, f).items) if (it.mesh) { n++; if (!it.mesh.xy.every(Number.isFinite)) ok = false; }
  check(`素体「${T.name}」: 全部の動きで網の点が数のまま`, ok && n > 0, `${n} 枚`);
}
{
  const c = setDeform(buildMannequin(SS), { enabled: true }); const s = Object.keys(c.slots).find((k) => k === 'armUpperR')!;
  const att: Attachment = c.slots[s].variants[0];
  check('同じキャラクターでは、網を 1 度だけ作る', slotRig(c, SS, s, att) === slotRig(c, SS, s, att) && slotRig({ ...c }, SS, s, att) === slotRig(c, SS, s, att));
}

// ---- 10. 足首（つま先の形を保つ・継ぎ目を割らない）-------------------------------------------------------
{
  const SIDE = BUILTIN_TEMPLATES.find((t) => t.id === 'side-standard')!;
  const via = (m: readonly number[], x: number, y: number): Vec2 => ({ x: m[0] * x + m[2] * y + m[4], y: m[1] * x + m[3] * y + m[5] });
  const apart = (a: Vec2 | null, b: Vec2 | null): number => (a && b ? Math.hypot(a.x - b.x, a.y - b.y) : 999);
  /** 絵の不透明な点（3 画素おき）。 */
  const dots = (a: { image: RGBAImage; x: number; y: number }): P[] => { const o: P[] = []; for (let y = 1; y < a.image.height; y += 3) for (let x = 1; x < a.image.width; x += 3) if (a.image.data[(y * a.image.width + x) * 4 + 3] > 200) o.push([a.x + x, a.y + y]); return o; };
  const BENDS = [-60, -40, -20, 20, 40];
  /** 足首を曲げて、点（足の骨 or すねの骨に付くはずの所）がいちばんずれた幅。 */
  const drift = (c: RigCharacter, T: typeof SIDE, slot: string, bone: string, pts: readonly P[]): number => Math.max(...BENDS.map((deg) => { const s = solve(c, T, posed({ legLowerR: -deg, footR: deg })); const it = item(s.items, slot); return Math.max(...pts.map(([x, y]) => apart(moved(it, x, y), via(s.bones[bone], x, y)))); }));

  const bad: string[] = []; let worst = 0;
  for (const T of BUILTIN_TEMPLATES) {
    const c = setDeform(buildMannequin(T), { enabled: true }); const j = c.joints.footR; const all = dots(c.slots.footR.variants[0]); const far = Math.max(...all.map(([x]) => x - j.x));
    const d = drift(c, T, 'footR', 'footR', all.filter(([x]) => x - j.x > far * 0.65)); worst = Math.max(worst, d); if (d > 0.6) bad.push(`${T.name} ${d.toFixed(1)}`);
  }
  check('素体の全部で、足首を -60〜40 度曲げてもつま先の形が変わらない', bad.length === 0, bad.join('・') || `ずれ 最大 ${worst.toFixed(2)} 画素`);
  const base = setDeform(buildMannequin(SIDE), { enabled: true }); const j = base.joints.footR; const k = base.joints.legLowerR;
  check('靴（筒の無い足）は曲げずに足の骨に付き、すねはまっすぐのまま', item(solve(base, SIDE, posed({ footR: -50 })).items, 'footR').mesh === undefined && item(solve(base, SIDE, posed({ footR: -50 })).items, 'legLowerR').mesh === undefined);
  const plan = (c: RigCharacter, id: string): string => { const g = slotRig(c, SIDE, id, c.slots[id].variants[0]); return g?.kind === 'bend' ? g.plan.joints.filter((x) => !/^foot/.test(x.bone)).map((x) => `${x.bone} ${x.b0.toFixed(1)}/${x.reach.toFixed(1)}`).join() : ''; };
  const WANT = [['legUpperR', 'legLowerR 20.0/33.0'], ['legLowerR', 'legLowerR 20.0/33.0'], ['armLowerR', 'armLowerR 15.0/25.0,handR 11.0/18.6'], ['handR', 'handR 11.0/18.6']] as const;
  check('ひざ・手首の曲がる幅は、足首の測り方で変わらない', WANT.every(([id, want]) => plan(base, id) === want), WANT.map(([id]) => plan(base, id)).join('｜'));

  // 自分で描いた足: 長ぐつ（すねの途中まで筒）・平らに切り分けたはだし・すねと足が 1 枚
  const put = (c: RigCharacter, id: string, a: Art | null): RigCharacter => ({ ...c, slots: { ...c.slots, [id]: { variants: a ? [{ ...base.slots[id].variants[0], ...a }] : [], active: 0 } } });
  const g = SIDE.joints.root.y; const toe: P[] = [[j.x + 40, g - 8], [j.x + 55, g - 12], [j.x + 60, g - 6]];
  const over = (...a: Art[]): Art => { const x = Math.min(...a.map((q) => q.x)); const y = Math.min(...a.map((q) => q.y)); const width = Math.max(...a.map((q) => q.x + q.image.width)) - x; const height = Math.max(...a.map((q) => q.y + q.image.height)) - y; const data = new Uint8ClampedArray(width * height * 4); for (const q of a) for (let v = 0; v < q.image.height; v++) for (let u = 0; u < q.image.width; u++) { const i = (v * q.image.width + u) * 4; const o = ((v + q.y - y) * width + u + q.x - x) * 4; if (q.image.data[i + 3] > data[o + 3]) data.set(q.image.data.subarray(i, i + 4), o); } return { image: { data, width, height }, x, y }; };
  const SKIN = [255, 224, 200]; const sole = tube([[j.x, g - 13], [j.x + 62, g - 10]], [13, 9], SKIN); const instep = tube([[j.x, j.y], [j.x + 38, g - 12]], [14, 9], SKIN); const shin = tube([[k.x, k.y], [j.x, j.y]], [21, 14], SKIN);
  const mid: P = [k.x + (j.x - k.x) * 0.5, k.y + (j.y - k.y) * 0.5];
  const boot = put(base, 'footR', over(tube([mid, [j.x, j.y]], [22, 17], SKIN), instep, sole));
  const cuff: P[] = [[mid[0] - 12, mid[1]], [mid[0] + 12, mid[1]], [mid[0], mid[1] + 25]];
  check('長ぐつ: つま先は足に、筒の上はすねに付いて行く', drift(boot, SIDE, 'footR', 'footR', toe) < 0.6 && drift(boot, SIDE, 'footR', 'legLowerR', cuff) < 0.6, `${drift(boot, SIDE, 'footR', 'footR', toe).toFixed(2)}・${drift(boot, SIDE, 'footR', 'legLowerR', cuff).toFixed(2)} 画素`);
  const wide = [22, 24, 28].map((r) => { const b = put(base, 'footR', over(tube([mid, [j.x, j.y]], [r, r], SKIN), instep, sole)); return Math.max(drift(b, SIDE, 'footR', 'footR', toe), drift(b, SIDE, 'footR', 'legLowerR', cuff)); });
  check('すねより太い長ぐつ: 筒はすねに付いて行き（すねが横から抜けない）、つま先は足に付く', wide.every((v) => v < 0.6), `${wide.map((v) => v.toFixed(2)).join('・')} 画素`);
  const note = (c: RigCharacter, id: string): string => { const r = deformRow(c, SIDE, id)!; return `${r.knobs}:${r.note}`; }; const HARD = 'none:つま先がつぶれないように、足は硬いまま動きます';
  check('欄: 靴の足は、硬いまま動く本当の訳を言う（手で「曲がる」にしても）・長ぐつと、ほかの部位は今までどおり', note(base, 'footR') === HARD && note(setSlotDeform(base, 'footR', { mode: 'bend' }), 'footR') === HARD && note(boot, 'footR') === 'bend:自動では「曲がる」です' && note(setSlotDeform(base, 'head', { mode: 'bend' }), 'head') === 'none:曲がる関節が無いので、硬いまま動きます', `${note(base, 'footR')}・${note(boot, 'footR')}`);
  /** y で切り分ける（above = 上の側を残す）。 */
  const cut = (a: Art, y: number, above: boolean): Art => { const data = a.image.data.slice(); for (let v = 0; v < a.image.height; v++) if ((v + a.y < y) !== above) data.fill(0, v * a.image.width * 4, (v + 1) * a.image.width * 4); return { ...a, image: { ...a.image, data } }; };
  const whole = over(shin, instep, sole); const line = Math.round(j.y) - 4;
  const bare = put(put(base, 'legLowerR', cut(whole, line, true)), 'footR', cut(whole, line, false)); let gap = 0;
  for (const deg of BENDS) { const s = solve(bare, SIDE, posed({ legLowerR: -deg, footR: deg })).items; for (let x = -12; x <= 12; x += 3) gap = Math.max(gap, apart(moved(item(s, 'legLowerR'), j.x + x, line), moved(item(s, 'footR'), j.x + x, line))); }
  check('平らに切り分けたはだし: かかとの継ぎ目が割れず、つま先は変わらない', gap < 1.2 && drift(bare, SIDE, 'footR', 'footR', toe) < 0.6, `継ぎ目 ${gap.toFixed(2)}・つま先 ${drift(bare, SIDE, 'footR', 'footR', toe).toFixed(2)} 画素`);
  const one = put(put(base, 'legLowerR', whole), 'footR', null);
  check('すねと足が 1 枚の絵でも、つま先の形が変わらない', drift(one, SIDE, 'legLowerR', 'footR', toe) < 0.6, `${drift(one, SIDE, 'legLowerR', 'footR', toe).toFixed(2)} 画素`);
}

console.log(`\n${passes} 件成功・${failures} 件失敗`);
process.exit(failures ? 1 : 0);
