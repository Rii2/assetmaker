// Run with: node --experimental-strip-types --no-warnings tests/rig-face.test.ts
// 顔の動き（向き・視線・まぶた・まゆ）の試験。docs/assetmaker/face-contract.md。
import { bakeFrames } from '../src/rig/auto.ts';
import { frameTime, sampleAnimation, validateAnimation } from '../src/rig/anim.ts';
import { removeAttachment } from '../src/rig/character.ts';
import { setDeform } from '../src/rig/deform/plan.ts';
import { stagePose } from '../src/rig/deform/timeline.ts';
import { boneDef, boneOrder, pickAttachment, variantTag, wornAlts } from '../src/rig/family.ts';
import { eyeShape, eyeWarp } from '../src/rig/face/eye.ts';
import { FACE_KEYS, FACE_PRESETS, faceAt, faceFromUnknown, fullFace, presetOf, setFace } from '../src/rig/face/params.ts';
import { dirText, keyFace, lidText, padKey, padValue, shownFace } from '../src/rig/face/ui-face-model.ts';
import { faceSupport, headShape, rigidFace, rigidFaceMotion, turnField } from '../src/rig/face/warp.ts';
import { buildMannequin } from '../src/rig/mannequin.ts';
import { duplicateMotion, motionFromJson, motionToJson, newMotion, setDuration } from '../src/rig/motion-edit.ts';
import { packCharacter, unpackCharacter } from '../src/rig/package.ts';
import { mirrorPose } from '../src/rig/pose-edit.ts';
import { PRESET_ANIMATIONS, animationsFor } from '../src/rig/presets/index.ts';
import { renderFrame } from '../src/rig/raster.ts';
import { solve, solveStill } from '../src/rig/skeleton.ts';
import { BUILTIN_TEMPLATES } from '../src/rig/templates.ts';
import { ALL_BONES } from '../src/rig/timeline-model.ts';
import { AUTO_DEFAULT, FACE_CONTROLS } from '../src/rig/types.ts';
import type { RGBAImage } from '../src/core/types.ts';
import type { FramePose, PngCodec, RigCharacter, RigFace, RigTemplate, SlotPose, SolvedPose } from '../src/rig/types.ts';

let passes = 0; let failures = 0;
function check(name: string, ok: boolean, detail = ''): void {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
  if (ok) passes++; else failures++;
}
const T = (id: string): RigTemplate => BUILTIN_TEMPLATES.find((t) => t.id === id)!;
const FS = T('front-standard'); const SD = T('front-sd'); const SIDE = BUILTIN_TEMPLATES.find((t) => t.view === 'side' && t.family === 'humanoid')!;
const NOTHING: FramePose = { bones: {}, slots: {} };
const OFF = { breath: 0, blink: 0, sway: 0 };
const draw = (s: SolvedPose, t: RigTemplate): RGBAImage => renderFrame(s.items, { x: 0, y: 0, w: t.width, h: t.height }, { scale: 0.5 });
const same = (a: RGBAImage, b: RGBAImage): boolean => a.data.length === b.data.length && a.data.every((v, i) => v === b.data[i]);

/** アニメ調の目（白目・瞳・太いまつ毛・細い下の線）。w × h の楕円。 */
function animeEye(w: number, h: number): RGBAImage {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const u = (x + 0.5 - w / 2) / (w / 2 - 1); const v = (y + 0.5 - h / 2) / (h / 2 - 1); const d = u * u + v * v;
    if (d > 1) continue;
    let c = [252, 252, 252];
    const i = ((x + 0.5 - w / 2) / (w * 0.24)) ** 2 + ((y + 0.5 - h * 0.54) / (h * 0.4)) ** 2;
    if (i < 1) c = i < 0.25 ? [36, 24, 24] : [120, 72, 40];
    const top = h / 2 - Math.sqrt(Math.max(0, 1 - u * u)) * (h / 2 - 1); const low = h - top;
    if (y + 0.5 < top + h * 0.13) c = [30, 22, 26];
    if (y + 0.5 > low - h * 0.04) c = [90, 56, 56];
    data.set([...c, 255], (y * w + x) * 4);
  }
  return { data, width: w, height: h };
}

// ---- 値 ----
{
  check('faceFromUnknown: 壊れた値は捨てて -1〜1 に収める・全部 0 なら無し', JSON.stringify(faceFromUnknown({ turnX: 5, lidL: 'a', gazeY: NaN, browL: -0.25, x: 1 })) === '{"turnX":1,"browL":-0.25}' && faceFromUnknown({ turnX: 0 }) === undefined && faceFromUnknown([1]) === undefined && faceFromUnknown(null) === undefined);
  const c = buildMannequin(SD);
  const a = setFace(c, { lidL: 0.5 });
  check('setFace: 変わらなければ同じ物・0 に戻すと項目ごと消える', setFace(c, { turnX: 0 }) === c && setFace(a, { lidL: 0.5 }) === a && a.face?.lidL === 0.5 && !('face' in setFace(a, { lidL: 0 })) && !('face' in setFace(a, null)));
  const f = faceAt({ face: { turnX: 0.5, lidL: 0.4 } }, { bones: { faceTurn: { rot: 0, tx: 0.7, ty: -0.2, sx: 1, sy: 1 }, lidL: { rot: 0, tx: 0, ty: 0.2, sx: 1, sy: 1 } }, slots: {} });
  check('faceAt: いつもの顔に動きのキーを足し、端で止める', f.turnX === 1 && f.turnY === -0.2 && Math.abs(f.lidL - 0.6) < 1e-9);
  check('つまみは骨の並びに入らないが、名前とタイムラインの行はある', FACE_CONTROLS.every((b) => boneDef(b.id) === b && !boneOrder().includes(b) && ALL_BONES.includes(b.id)));
  check('表情の見本: 値が -1〜1・どれも互いに違い、当てると presetOf がその名前を返す', FACE_PRESETS.every((p) => FACE_KEYS.every((k) => Math.abs(fullFace(p.face)[k]) <= 1) && presetOf({ ...fullFace(p.face), turnX: 0.3 }) === p.id));
}

// ---- 描いたままなら何も変わらない ----
for (const t of [FS, SD, SIDE]) {
  const c = buildMannequin(t);
  const p = sampleAnimation(animationsFor(t.view)[0], 0.4);
  const a = solve(c, t, p); const b = solve({ ...c, face: { turnX: 0 } as RigFace }, t, p);
  check(`${t.id}: 顔が描いたままなら網を付けない・画素が同じ`, a.items.every((i, k) => !i.mesh && i.m === a.items[k].m) && same(draw(a, t), draw(b, t)));
  check(`${t.id}: solveStill は、顔が無ければ基準の姿勢`, same(draw(solveStill(c, t), t), draw(solve(c, t, null), t)));
}

// ---- 目を読む ----
for (const [w, h] of [[40, 44], [90, 84], [220, 200]]) {
  const img = animeEye(w, h); const s = eyeShape(img)!;
  const ix0 = w / 2 - w * 0.24; const ix1 = w / 2 + w * 0.24;
  check(`eyeShape ${w}×${h}: 瞳の左右`, !!s.iris && Math.abs(s.iris.x0 - ix0) <= w * 0.06 + 1 && Math.abs(s.iris.x1 - ix1) <= w * 0.06 + 1, `${s.iris?.x0}〜${s.iris?.x1}（本当は ${ix0.toFixed(1)}〜${ix1.toFixed(1)}）`);
  const mid = Math.round(w / 2);
  check(`eyeShape ${w}×${h}: まつ毛の太さ`, Math.abs(s.lash[mid] - s.top[mid] - h * 0.13) <= h * 0.05 + 1, (s.lash[mid] - s.top[mid]).toFixed(1));
  // 折り返しが無い（右の点は右・下の点は下のまま）。まつ毛のすぐ下の斜めの所だけ、1 画素に満たない重なりを許す
  const slack = 0.35 + w * 0.0025;
  let fold = 0; let moved = 0;
  for (const gx of [-1, -0.4, 0, 1]) for (const gy of [-1, 0, 1]) for (const lid of [-1, 0, 0.3, 0.7, 1]) {
    const f = eyeWarp(s, gx, gy, lid);
    for (let y = 1; y < h - 2; y += 2) for (let x = 1; x < w - 2; x += 2) {
      const p = f(x, y); const q = f(x + 2, y); const r = f(x, y + 2);
      if (q[0] - p[0] < -slack || r[1] - p[1] < -slack) fold++;
      moved++;
    }
  }
  check(`eyeWarp ${w}×${h}: 視線とまぶたの組み合わせで裏返らない`, fold === 0, `${fold} / ${moved}`);
  const g = eyeWarp(s, 1, 0, 0); const cy = Math.round(h * 0.55);
  const l = g(s.iris!.x0 + 1, cy); const r = g(s.iris!.x1 - 1, cy);
  check(`eyeWarp ${w}×${h}: 横を見ても瞳の幅は同じ・右へ動く`, Math.abs(r[0] - l[0] - (s.iris!.x1 - s.iris!.x0 - 2)) < w * 0.03 && l[0] > s.iris!.x0 + 1 + w * 0.04, (l[0] - s.iris!.x0 - 1).toFixed(2));
  // 視線だけなら、輪郭の点は 1 つも動かない
  let edge = 0;
  for (const [gx, gy] of [[1, 0], [-1, 0], [0, -1], [1, -1]]) {
    const f = eyeWarp(s, gx, gy, 0);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const a = (xx: number, yy: number): number => (xx < 0 || yy < 0 || xx >= w || yy >= h ? 0 : img.data[(yy * w + xx) * 4 + 3]);
      if (a(x, y) < 128 || (a(x - 1, y) >= 128 && a(x + 1, y) >= 128 && a(x, y - 1) >= 128 && a(x, y + 1) >= 128)) continue;
      const p = f(x + 0.5, y + 0.5);
      if (Math.hypot(p[0] - x - 0.5, p[1] - y - 0.5) > 0.6) edge++;
    }
  }
  check(`eyeWarp ${w}×${h}: 視線では目の輪郭が動かない`, edge === 0, `${edge}`);
  const half = eyeWarp(s, 0, 0, 0.5);
  check(`eyeWarp ${w}×${h}: 半目でまつ毛の太さは同じ・瞳の下半分は動かない`,
    Math.abs(half(mid, s.lash[mid])[1] - half(mid, s.top[mid])[1] - (s.lash[mid] - s.top[mid])) < 0.6 && Math.abs(half(mid, h * 0.8)[1] - h * 0.8) < 1e-6 && half(mid, s.top[mid])[1] > s.top[mid] + h * 0.25);
}
check('eyeShape: 白目の無い点の目は、瞳なしとして目ごと動かす', (() => {
  const d = new Uint8ClampedArray(20 * 24 * 4); for (let i = 0; i < 20 * 24; i++) d.set([20, 20, 20, 255], i * 4);
  const s = eyeShape({ data: d, width: 20, height: 24 })!; const f = eyeWarp(s, 1, 0, 0);
  return s.iris === null && f(10, 12)[0] > 10.5 && Math.abs(f(0, 12)[0] - f(10, 12)[0] + 10) < 1e-9;
})());
check('eyeShape: 絵が無ければ null', eyeShape({ data: new Uint8ClampedArray(64), width: 4, height: 4 }) === null);

// ---- 顔の向き ----
for (const t of [FS, SD]) {
  const c = buildMannequin(t); const g = headShape(c, t);
  let fold = 0;
  for (const tx of [-1, -0.5, 0.5, 1]) for (const ty of [-1, 0, 1]) for (const d of [-0.36, 0, 0.2]) for (const hair of [false, true]) {
    const f = turnField(g, tx, ty, d, hair); const st = g.rx / 10;
    for (let y = g.cy - g.ry * 1.6; y < g.cy + g.ry * 3; y += st) for (let x = g.cx - g.rx * 1.6; x < g.cx + g.rx * 1.6; x += st) {
      const p = f(x, y);
      if (f(x + st, y)[0] <= p[0] || f(x, y + st)[1] <= p[1]) fold++;
    }
  }
  check(`${t.id}: 顔の向きの面は、どこも裏返らない`, fold === 0, `${fold}`);
  const f = turnField(g, 1, 0, 0, false); const m = turnField(g, -1, 0, 0, false);
  const e = c.joints.eyeL; const near = f(g.cx - 20, e.y); const far = m(g.cx + 20, e.y);
  check(`${t.id}: 左右を向くと鏡写し・右を向くと顔の部品が右へ`, Math.abs((near[0] - g.cx) + (far[0] - g.cx)) < 1e-6 && f(g.cx, e.y)[0] > g.cx + g.rx * 0.1);
  // 頭と、その上の目・口は同じ面に乗る（ずれない）
  const s = solve(setFace(c, { turnX: 0.8, turnY: -0.4 }), t, NOTHING, { match: 0 });
  const at = (slot: string): NonNullable<SolvedPose['items'][number]['mesh']> => s.items.find((i) => i.slot === slot)!.mesh!;
  const w = turnField(g, 0.8, -0.4, 0, false);
  let off = 0;
  for (const slot of ['head', 'mouth', 'eyeL', 'browR']) { const q = at(slot); for (let k = 0; k < q.grid.rest.length; k += 2) { const p = w(q.grid.rest[k], q.grid.rest[k + 1]); off = Math.max(off, Math.hypot(q.xy[k] - p[0], q.xy[k + 1] - p[1])); } }
  check(`${t.id}: 頭・口・目・まゆが同じ面に乗る`, off < 1e-3, off.toFixed(5));
  check(`${t.id}: 体と腕は動かない`, s.items.filter((i) => /^(body|arm|leg|hand|foot|hips)/.test(i.slot)).every((i) => !i.mesh));
}
{
  const c = setFace(buildMannequin(SIDE), { turnX: 1, turnY: 1 });
  const s = solve(c, SIDE, NOTHING, { match: 0 });
  check('真横: 顔の向きは掛けず、欄に訳を出す', s.items.every((i) => !i.mesh) && /真横/.test(faceSupport(c).turn ?? '') && faceSupport(c).gaze === null);
  const q = setFace(buildMannequin(SIDE), { gazeX: 1 });
  check('真横でも視線は動く', !!solve(q, SIDE, NOTHING, { match: 0 }).items.find((i) => i.slot === 'eyeR')?.mesh);
}

// ---- まぶたと閉じた目の絵 ----
{
  const c = buildMannequin(SD);
  const eye = (f: RigFace, cc = c): { tag: string | null; mesh: boolean } => { const it = solve(setFace(cc, f), SD, NOTHING, { match: 0 }).items.find((i) => i.slot === 'eyeL')!; return { tag: variantTag(it.attachment.name), mesh: !!it.mesh }; };
  check('半目は今の絵のまま下ろす・ほとんど閉じたら閉じた目の絵', eye({ lidL: 0.5 }).tag === null && eye({ lidL: 0.5 }).mesh && eye({ lidL: 0.9 }).tag === 'closed' && !eye({ lidL: 0.9 }).mesh);
  const bare = [...c.slots.eyeL.variants, ...c.slots.eyeR.variants].filter((v) => variantTag(v.name) === 'closed').reduce((x, v) => removeAttachment(x, v.id), c);
  check('閉じた目の絵が無ければ、まぶたで閉じる', eye({ lidL: 1 }, bare).tag === null && eye({ lidL: 1 }, bare).mesh);
  const poses = bakeFrames({ ...bare, deform: undefined }, SD, animationsFor('front')[0], 24, AUTO_DEFAULT);
  check('まばたき: 閉じた目の絵が無いとき、まぶたのつまみが動く（目の絵をつぶさない）', poses.some((p) => (p.bones.lidL?.ty ?? 0) > 0.6) && poses.every((p) => (p.bones.eyeL?.sy ?? 1) === 1));
}

// ---- 画面と書き出しが同じ ----
for (const deform of [true, false]) {
  const base = setDeform(setFace(buildMannequin(SD), { gazeX: 0.4, lidL: 0.2, lidR: 0.2, browTilt: 0.5 }), { enabled: deform });
  const a = PRESET_ANIMATIONS.find((x) => x.id === 'face-turn')!;
  const frames = bakeFrames(base, SD, a, 12, OFF);
  let bad = 0;
  for (const i of [0, 7, 19, 33, 46]) {
    const at = frameTime(a, 12, i);
    const live = deform ? stagePose(base, SD, a, OFF, at) : sampleAnimation(a, at);
    if (!same(draw(solve(base, SD, frames[i]), SD), draw(solve(base, SD, live), SD))) bad++;
  }
  check(`変形${deform ? 'あり' : 'なし'}: 顔の動きが、画面と書き出しで同じ画素`, bad === 0, `${bad}`);
}

// ---- 保存 ----
{
  const png: PngCodec = {
    async encode(i) { const b = new Uint8Array(8 + i.data.length); new DataView(b.buffer).setUint32(0, i.width); new DataView(b.buffer).setUint32(4, i.height); b.set(i.data, 8); return b; },
    async decode(b) { const v = new DataView(b.buffer, b.byteOffset); return { width: v.getUint32(0), height: v.getUint32(4), data: new Uint8ClampedArray(b.slice(8)) }; },
  };
  const c = setFace(buildMannequin(SD), { turnX: 0.3, lidR: 0.5, browL: -0.2 });
  const m = duplicateMotion(PRESET_ANIMATIONS.find((x) => x.id === 'face-jito')!, { id: 'user-12345678' });
  const r = await unpackCharacter(await packCharacter(c, SD, png, [m]), png);
  check('.amchar: いつもの顔と、顔のキーの入った動きが戻る', JSON.stringify(r.character.face) === JSON.stringify(c.face) && JSON.stringify(r.motions[0]?.tracks) === JSON.stringify(m.tracks));
  const plain = await unpackCharacter(await packCharacter(buildMannequin(SD), SD, png, []), png);
  check('.amchar: 顔の無いファイルは描いたまま', !('face' in plain.character));
  check('.ammotion: 顔のキーが戻る', JSON.stringify(motionFromJson(motionToJson(m)).tracks) === JSON.stringify(m.tracks));
}

// ---- スタジオ ----
{
  const c = buildMannequin(SD);
  const m0 = newMotion('front', { name: 'x', duration: 2, loop: true, id: 'user-00000001' });
  const m1 = keyFace(c, SD, m0, 0.5, { gazeX: 0.6, lidL: 0.3, browL: 0.5, browTilt: -0.4 });
  const f = shownFace(c, SD, m1, 0.5);
  check('keyFace: 打った値がその時刻で読める', Math.abs(f.gazeX - 0.6) < 1e-6 && Math.abs(f.lidL - 0.3) < 1e-6 && Math.abs(f.browL - 0.5) < 1e-3 && Math.abs(f.browTilt + 0.4) < 1e-3, JSON.stringify(f));
  check('keyFace: 触っていない顔の項目と体にはキーを打たない・動きとして正しい', m1.tracks.every((x) => ['gaze', 'lidL', 'browL', 'browR'].includes(x.bone)) && !m1.tracks.some((x) => x.bone === 'gaze' && x.prop !== 'tx') && validateAnimation(m1).length === 0, m1.tracks.map((x) => `${x.bone}.${x.prop}`).join());
  check('keyFace: 初めて打っても、0 秒は直す前の顔のまま', ((z) => Object.values(z).every((v) => Math.abs(v) < 1e-6))(shownFace(c, SD, m1, 0)), JSON.stringify(shownFace(c, SD, m1, 0)));
  const m2 = keyFace(c, SD, m1, 1.2, { gazeX: -0.6 });
  check('keyFace: 2 つ目のキーで、間が動く・繰り返しは閉じている', shownFace(c, SD, m2, 0.85).gazeX < 0.5 && validateAnimation(m2).length === 0 && validateAnimation(setDuration(m2, 1, 'scale')).length === 0);
  check('shownFace: スタジオでなければ、いつもの顔', shownFace(setFace(c, { lidR: 0.5 }), SD, null, 3).lidR === 0.5);
  const p = mirrorPose({ bones: { gaze: { rot: 0, tx: 0.6, ty: 0.2, sx: 1, sy: 1 }, lidL: { rot: 0, tx: 0, ty: 0.7, sx: 1, sy: 1 } }, slots: {} }, 'front');
  check('左右の写し: 視線が逆・まぶたが入れ替わる', p.bones.gaze.tx === -0.6 && p.bones.gaze.ty === 0.2 && p.bones.lidR?.ty === 0.7 && !p.bones.lidL);
}

// ---- 部品のまま渡す形式 ----
{
  const c = setFace(buildMannequin(SD), { turnX: 0.7, turnY: 0.3 }); const s = solve(c, SD, NOTHING, { match: 0 }); const r = solve({ ...c, face: undefined }, SD, rigidFace(c, SD, NOTHING), { match: 0 });
  let worst = 0;
  for (const slot of ['eyeL', 'eyeR', 'mouth', 'browL', 'browR']) {
    const a = s.items.find((i) => i.slot === slot)!; const b = r.items.find((i) => i.slot === slot)!; const q = a.mesh!;
    let x = 0; let y = 0; let u = 0; let v = 0; const n = q.xy.length / 2;
    for (let k = 0; k < n; k++) { x += q.xy[k * 2]; y += q.xy[k * 2 + 1]; const px = q.grid.rest[k * 2]; const py = q.grid.rest[k * 2 + 1]; u += b.m[0] * px + b.m[2] * py + b.m[4]; v += b.m[1] * px + b.m[3] * py + b.m[5]; }
    worst = Math.max(worst, Math.hypot(x - u, y - v) / n);
  }
  check('rigidFace: 目・口・まゆの真ん中が、網で描いた物と頭の幅の 3% 以内', worst < headShape(c, SD).rx * 0.06, `${worst.toFixed(2)} px`);
  // まぶたの分だけつぶすのは、編集画面（solve）が網を付けた目だけ: 今の絵そのものが「閉じ」ならつぶさない・「閉じ」の絵の無い目は、閉じの印が付いていてもつぶす
  const man = buildMannequin(SD); const [openEye, shutEye] = [false, true].map((shut) => man.slots.eyeL.variants.find((v) => (variantTag(v.name) === 'closed') === shut)!);
  let cases = 0; let soft = 0; let wrong = '';
  for (const names of [['基本'], ['閉じ目'], ['基本', '閉じ目'], ['基本', '笑い目'], ['基本', '閉じ目', '笑い目', '開き目']]) for (let active = -1; active < names.length; active++) {
    const eyes: RigCharacter = { ...man, slots: { ...man.slots, eyeL: { variants: names.map((name, i) => ({ ...(variantTag(name) === 'closed' ? shutEye : openEye), id: `e${i}`, name })), active } } };
    for (const want of [undefined, { tag: null }, { tag: 'closed' }, { tag: 'open' }, { tag: null, pick: null }, { tag: null, pick: '閉じ目' }, { tag: null, pick: '笑い目' }, { tag: 'closed', pick: '無い名前' }] as (SlotPose | undefined)[]) for (const lid of [-0.5, 0.3, 0.6, 0.9]) for (const usual of [true, false]) {
      const who = usual ? setFace(eyes, { lidL: lid }) : eyes; const pose: FramePose = { bones: usual ? {} : { lidL: { rot: 0, tx: 0, ty: lid, sx: 1, sy: 1 } }, slots: want ? { eyeL: want } : {} };
      const it = solve(who, SD, pose, { match: 0 }).items.find((i) => i.slot === 'eyeL'); const flat = rigidFace(who, SD, pose);
      const art = pickAttachment('eyeL', who.slots.eyeL, flat.slots.eyeL, wornAlts(who.skins, 'eyeL', who.slots.eyeL)); const sy = flat.bones.eyeL.sy;
      const k = lid > 0 ? 1 - 0.88 * lid : 1 - 0.14 * lid;
      cases++; if (it?.mesh) soft++;
      if (it?.attachment.id !== art?.id || (it && Math.abs(sy - (it.mesh ? k : 1)) > 1e-9)) wrong ||= `[${names.join()}] 今の絵 ${names[active]}・${JSON.stringify(want)}・まぶた ${lid}: 画面 ${it?.attachment.name}${it?.mesh ? '（つぶす）' : ''} / 書き出し ${art?.name} ${sy.toFixed(3)}`;
    }
  }
  check('rigidFace: まぶたの分だけつぶす目は、編集画面で網が付く目と同じ（今の絵・印・名指しの組み合わせ）', !wrong && cases === 960 && soft > 250, wrong || `${cases} 通り（つぶす ${soft}）`);
  const plain = animationsFor('front')[0];
  check('rigidFaceMotion: 顔の動きが無ければ同じ物', rigidFaceMotion(buildMannequin(SD), SD, plain) === plain);
  const bad = PRESET_ANIMATIONS.filter((a) => a.group === 'face').map((a) => rigidFaceMotion(buildMannequin(SD), SD, a)).filter((a) => validateAnimation(a).length || a.tracks.some((t) => FACE_CONTROLS.some((b) => b.id === t.bone)));
  check('rigidFaceMotion: 直した動きは正しく、つまみのキーを残さない', bad.length === 0, bad.map((a) => a.id).join());
}

// ---- 見本の動き ----
{
  const list = PRESET_ANIMATIONS.filter((a) => a.group === 'face');
  check('顔だけの動き: 10 種以上・正しい・腕と脚に触らない', list.length >= 10 && list.every((a) => validateAnimation(a).length === 0 && a.tracks.every((t) => !/^(arm|leg|hand|foot)/.test(t.bone))), `${list.length} 種`);
  check('顔の向きを使う動きは、真横には出さない', animationsFor('side').filter((a) => a.group === 'face').every((a) => ['face-glance', 'face-jito', 'face-half', 'face-wide'].includes(a.id)));
}

// ---- 欄の計算 ----
check('padValue: 端は ±1・真ん中は 0 に吸い付く', padValue(0, 100, 100, 100).x === -1 && padValue(0, 100, 100, 100).y === 1 && padValue(51, 49, 100, 100).x === 0 && padValue(51, 49, 100, 100).y === 0);
check('padKey: 矢印で 5%・Shift で 25%・0 で真ん中・ほかは null', padKey('ArrowRight', 0, 0, false)?.x === 0.05 && padKey('ArrowUp', 0, 0, true)?.y === -0.25 && padKey('0', 0.4, 0.4, false)?.x === 0 && padKey('a', 0, 0, false) === null && padKey('ArrowRight', 1, 0, true)?.x === 1);
check('文: 正面・右 50%・上 20%・見開く・閉じる', dirText(0, 0) === '正面' && dirText(0.5, -0.2) === '右 50%・上 20%' && lidText(-0.5) === '見開く 50%' && lidText(1) === '閉じる' && lidText(0) === '描いたまま');
check('試験の人形は全部の素体で、顔を最大に動かしても描ける', BUILTIN_TEMPLATES.every((t) => {
  const c: RigCharacter = setFace(buildMannequin(t), { turnX: 1, turnY: -1, gazeX: 1, gazeY: 1, lidL: 0.8, lidR: -1, browL: 1, browR: -1, browTilt: 1 });
  return solve(c, t, NOTHING).items.every((i) => !i.mesh || i.mesh.xy.every((v) => Number.isFinite(v)));
}));

console.log(`\n${failures === 0 ? 'ALL PASS' : 'FAILED'}  ${passes} 件 PASS・${failures} 件 FAIL`);
if (failures) process.exit(1);
