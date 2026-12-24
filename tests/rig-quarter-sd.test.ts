// Run with: node --experimental-strip-types --no-warnings tests/rig-quarter-sd.test.ts
// 組み込みの素体「斜めの SD」の試験（約束は docs/assetmaker/pro-contract.md §8）。確認用の PNG は tests/out/rig-quarter-sd/ へ。
import { createHash } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import sharp from 'sharp';
import type { RGBAImage } from '../src/core/types.ts';
import { sampleAnimation, validateAnimation } from '../src/rig/anim.ts';
import { bakeFrames } from '../src/rig/auto.ts';
import { templateOf } from '../src/batch/rig-port.ts';
import { motionEvents } from '../src/rig/export/web.ts';
import { slotZ } from '../src/rig/family.ts';
import { DEFAULT_LIMITS, limitsFor, widenLimits } from '../src/rig/limits.ts';
import { buildMannequin, guideImage } from '../src/rig/mannequin.ts';
import { applyMat } from '../src/rig/math.ts';
import { applyPoseAt, newMotion } from '../src/rig/motion-edit.ts';
import { PRESET_ANIMATIONS, animationsFor } from '../src/rig/presets/index.ts';
import { POSE_LIBRARY } from '../src/rig/presets/poses.ts';
import { itemsBounds, renderFrame } from '../src/rig/raster.ts';
import { applyGround, lowestPoint, solve } from '../src/rig/skeleton.ts';
import { setZ } from '../src/rig/slot-keys.ts';
import { createRigStore } from '../src/rig/store.ts';
import { BUILTIN_TEMPLATES } from '../src/rig/templates.ts';
import { AUTO_DEFAULT, HUMANOID_BONES, HUMANOID_SLOTS } from '../src/rig/types.ts';
import type { DrawItem, RigAnimation, RigCharacter, RigTemplate } from '../src/rig/types.ts';
import { addMannequin } from '../src/scene/sample.ts';
import { newProject } from '../src/scene/edit.ts';

let passes = 0; let failures = 0;
function check(name: string, ok: boolean, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
  if (ok) passes++; else failures++;
}
const OUT = 'tests/out/rig-quarter-sd';
mkdirSync(OUT, { recursive: true });
const byId = (id: string): RigTemplate => BUILTIN_TEMPLATES.find((t) => t.id === id)!;
const T = byId('quarter-sd');
const M = buildMannequin(T);
const ANIMS = animationsFor(T.view, T.family);

// ---- 素体 ----
{
  const ids = BUILTIN_TEMPLATES.map((t) => t.id);
  check('並び: quarter-standard のすぐ後ろ・先頭 3 つは前のまま', ids.indexOf('quarter-sd') === ids.indexOf('quarter-standard') + 1 && ids.slice(0, 3).join() === 'front-standard,front-sd,side-standard', ids.join());
  check('型: 人・斜め・640×648・組み込み・重なりは斜めの物と同じ', T.name === '斜めの SD' && T.family === 'humanoid' && T.view === 'quarter' && T.anatomy === undefined && T.width === 640 && T.height === 648 && T.builtin
    && JSON.stringify(T.z) === JSON.stringify(byId('quarter-standard').z));
  const want: Record<string, [number, number]> = {
    root: [321, 623], hip: [336, 445], chest: [338, 391], neck: [339, 339], head: [336, 319],
    eyeL: [317, 248], eyeR: [398, 248], browL: [318, 220], browR: [404, 225], mouth: [356, 297],
    hairBack: [326, 192], hairSideL: [278, 194], hairSideR: [429, 212], hairFront: [352, 144],
    armUpperL: [296, 353], armLowerL: [277, 407], handL: [259, 449], armUpperR: [362, 356], armLowerR: [382, 410], handR: [399, 451],
    legUpperL: [309, 461], legLowerL: [298, 518], footL: [287, 590], legUpperR: [363, 452], legLowerR: [355, 506], footR: [352, 580],
    skirt: [336, 449], tail: [318, 457], cape: [334, 346],
  };
  const off = Object.entries(want).filter(([b, [x, y]]) => T.joints[b]?.x !== x || T.joints[b]?.y !== y).map(([b]) => b);
  check('関節: 絵から取った位置のまま・全部の骨がある', off.length === 0 && HUMANOID_BONES.every((b) => !!T.joints[b.id]), off.join());
  const head = (T.joints.head.y - T.joints.hairFront.y + 9) / (T.joints.root.y - T.joints.hairFront.y + 6);
  check('SD の頭身（約 2.6・頭が全身の 1/3 より大きい）', head > 1 / 3 && head < 0.45, (1 / head).toFixed(2));
}

// ---- 人形の形 ----
{
  const rect = (id: string) => { const a = M.slots[id].variants[0]; return { x0: a.x, y0: a.y, x1: a.x + a.image.width, y1: a.y + a.image.height }; };
  const meet = (a: string, b: string): boolean => { const p = rect(a); const q = rect(b); return p.x0 < q.x1 && q.x0 < p.x1 && p.y0 < q.y1 && q.y0 < p.y1; };
  const loose = [['head', 'neck'], ['neck', 'body'], ['body', 'armUpperL'], ['body', 'armUpperR'], ['body', 'hips'], ['hips', 'legUpperL'], ['hips', 'legUpperR'],
    ...['L', 'R'].flatMap((s) => [[`armUpper${s}`, `armLower${s}`], [`armLower${s}`, `hand${s}`], [`legUpper${s}`, `legLower${s}`], [`legLower${s}`, `foot${s}`]])].filter(([a, b]) => !meet(a, b));
  check('手足の付け根と関節の絵が重なる', loose.length === 0, loose.join(' / '));
  const z = (s: string): number => slotZ(M, T, s);
  check('奥（右）の腕と脚は胴の後ろ・手前（左）の腕は胴の前', ['armUpperR', 'armLowerR', 'handR', 'legUpperR', 'legLowerR', 'footR'].every((s) => z(s) < z('body'))
    && ['armUpperL', 'armLowerL', 'handL'].every((s) => z(s) > z('body')) && z('legUpperL') > z('hips'));
  const fx = (T.joints.eyeL.x + T.joints.eyeR.x) / 2;
  check('顔は右向き（目の真ん中と口が頭の中心より右）', fx > T.joints.head.x && T.joints.mouth.x > T.joints.head.x);
  // 奥の横髪が奥の目にかぶらない（不透明な画素どうしが重ならない）
  const eye = M.slots.eyeR.variants[0]; const hair = M.slots.hairSideR.variants[0]; let over = 0;
  for (let y = 0; y < eye.image.height; y++) for (let x = 0; x < eye.image.width; x++) {
    const hx = eye.x + x - hair.x; const hy = eye.y + y - hair.y;
    if (hx < 0 || hy < 0 || hx >= hair.image.width || hy >= hair.image.height) continue;
    if (eye.image.data[(y * eye.image.width + x) * 4 + 3] > 200 && hair.image.data[(hy * hair.image.width + hx) * 4 + 3] > 200) over++;
  }
  check('奥の横髪が奥の目にかぶらない', over === 0, `${over} 画素`);
  // 奥の眉は、基準の姿勢では前髪に隠れる（前髪の右の端の外に、短い太い線が残らない）。前髪が短い絵で見えた時に、切れ端に見えない長さはある
  const brow = M.slots.browR.variants[0]; const bangs = M.slots.hairFront.variants[0]; let bare = 0;
  for (let y = 0; y < brow.image.height; y++) for (let x = 0; x < brow.image.width; x++) {
    if (brow.image.data[(y * brow.image.width + x) * 4 + 3] < 128) continue;
    const hx = brow.x + x - bangs.x; const hy = brow.y + y - bangs.y;
    if (hx < 0 || hy < 0 || hx >= bangs.image.width || hy >= bangs.image.height || bangs.image.data[(hy * bangs.image.width + hx) * 4 + 3] <= 200) bare++;
  }
  check('奥の眉が前髪の外へはみ出さない', bare === 0, `${bare} 画素`);
  const short = brow.image.width / M.slots.browL.variants[0].image.width;
  check('奥の眉は手前の眉より短い（6〜9 割の長さ）', short > 0.6 && short < 0.9, short.toFixed(2));
  const g = guideImage(T);
  check('下敷きはキャンバスの大きさ', g.width === 640 && g.height === 648);
}

// ---- 前からの 10 種の人形は 1 画素も変わらない（この素体を足す前に取った指紋）----
{
  const BEFORE: Record<string, string> = {
    'front-standard': '6ab084fb7ad5866f', 'front-sd': '17bd3891be9f6705', 'side-standard': '24fc55c01a19192c', 'quarter-standard': '01b919903cbd1d93',
    'beast-front': 'b212b1fd31eda397', 'beast-sd': '34ba67b6089f060c', 'beast-quarter': '98513c53b3ee229b', 'beast-side': 'dbc70acb5eb77e13',
    'quad-standard': 'aed664b021b3a97d', 'quad-sd': '188bcfc2679990ce',
  };
  const bad: string[] = [];
  for (const [id, was] of Object.entries(BEFORE)) {
    const t = byId(id); const h = createHash('sha256');
    for (const variants of [true, false]) {
      const c = buildMannequin(t, { variants });
      h.update(JSON.stringify({ ...c, slots: Object.fromEntries(Object.entries(c.slots).map(([k, s]) => [k, { active: s.active, v: s.variants.map((a) => [a.id, a.name, a.x, a.y, a.image.width, a.image.height]) }])) }));
      for (const s of Object.values(c.slots)) for (const a of s.variants) h.update(a.image.data);
    }
    h.update(guideImage(t).data);
    const now = h.digest('hex').slice(0, 16);
    if (now !== was) bad.push(`${id} ${now}`);
  }
  check('前からの素体の人形と下敷きの画素・位置が同じ', bad.length === 0, bad.join(', '));
}

// ---- 組み込みの動き全部 ----
{
  const JOINTS = ['armLowerL', 'armLowerR', 'legLowerL', 'legLowerR', 'handL', 'handR', 'footL', 'footR'];
  const unit = Math.hypot(T.joints.neck.x - T.joints.hip.x, T.joints.neck.y - T.joints.hip.y);
  const rest = lowestPoint(solve(M, T, null).items.filter((it) => !it.slot.startsWith('tail')))!;
  const bad: Record<string, string[]> = { valid: [], nan: [], limit: [], empty: [], far: [], gap: [], lock: [], sink: [] };
  let frames = 0;
  for (const a of ANIMS) {
    if (validateAnimation(a).length) bad.valid.push(a.id);
    bakeFrames(M, T, a, 24, AUTO_DEFAULT, { seed: 1 }).forEach((f, i) => {
      frames++;
      const tag = `${a.id}#${i}`;
      if (!Object.values(f.bones).every((b) => [b.rot, b.tx, b.ty, b.sx, b.sy].every(Number.isFinite))) bad.nan.push(tag);
      const lim = widenLimits(limitsFor(T), f); // スタジオで引く時と同じく、今の姿勢まで広げた可動域
      for (const [b, v] of Object.entries(f.bones)) if (lim[b] && (v.rot < lim[b][0] - 1e-9 || v.rot > lim[b][1] + 1e-9)) bad.limit.push(`${tag} ${b} ${v.rot.toFixed(1)}`);
      const sol = solve(M, T, f);
      const box = itemsBounds(sol.items);
      if (!box || box.w <= 0) { bad.empty.push(tag); return; }
      if (box.x < -0.7 * T.width || box.x + box.w > 1.7 * T.width || box.y < -0.5 * T.height || box.y + box.h > 1.35 * T.height) bad.far.push(tag);
      for (const j of JOINTS) {
        const parent = HUMANOID_BONES.find((x) => x.id === j)!.parent!;
        const p = applyMat(sol.bones[parent], M.joints[j]); const k = applyMat(sol.bones[j], M.joints[j]);
        if (Math.hypot(p.x - k.x, p.y - k.y) > 0.5) bad.gap.push(`${tag} ${j}`);
      }
      const low = lowestPoint(sol.items.filter((it) => !it.slot.startsWith('tail')))!;
      if (a.ground === 'lock' && Math.abs(low - rest) > 2) bad.lock.push(`${tag} ${(low - rest).toFixed(1)}`);
      if (low > rest + 0.08 * unit) bad.sink.push(`${tag} ${(low - rest).toFixed(1)}`);
    });
  }
  check('正面の動きは歩き・走りを除いて全部使える・歩きと走りは斜め用', animationsFor('front', 'humanoid').filter((a) => !ANIMS.some((q) => q.id === a.id)).map((a) => a.id).join() === 'walk,run' && ['quarter-walk', 'quarter-run'].every((id) => ANIMS.some((a) => a.id === id)));
  check('可動域は quarter-standard と同じ（斜めの既定）', limitsFor(T) === DEFAULT_LIMITS.quarter && limitsFor(byId('quarter-standard')) === limitsFor(T));
  const names: Record<string, string> = { valid: 'validateAnimation が空', nan: '値が有限', limit: '可動域（今の姿勢まで広げた物）の中', empty: 'どのコマも空でない', far: 'キャンバスから大きくはみ出さない', gap: 'ひじ・ひざ・手首・足首が離れない', lock: '接地の動き: 一番低い点が基準 ±2px', sink: '地面へ 8% より沈まない' };
  for (const [k, n] of Object.entries(names)) check(`組み込み ${ANIMS.length} 種・${frames} コマ: ${n}`, bad[k].length === 0, bad[k].slice(0, 5).join(' | '));
}

// ---- 上げた手が見える（斜めの腕は頭の奥に描かれる。正面と同じ角度のままだと、頭の大きい素体で手が頭の後ろに隠れる）----
{
  const RAISED = ['jump', 'attack', 'joy', 'wave', 'cast']; // 斜めの形に替わる動きのうち、元の形だと手が頭の後ろへ入る物（一覧の作りの試験は rig-animal）
  const SHOWN = [...RAISED, 'victory']; // 顔の高さへ手を上げる物（勝利は、元の形だと上げたこぶしが奥の目に掛かる）
  const parent = new Map(HUMANOID_BONES.map((b) => [b.id, b.parent]));
  const ON_HEAD = new Set(HUMANOID_SLOTS.filter((s) => { for (let b: string | null | undefined = s.bone; b; b = parent.get(b)) if (b === 'head') return true; return false; }).map((s) => s.id));
  /** 絵 1 枚のうち、その上に描かれる絵 over に隠れる割合。 */
  const hidden = (it: DrawItem, over: DrawItem[]): number => {
    const box = itemsBounds([it]);
    if (!box || !over.length) return 0;
    const me = renderFrame([it], box).data; const on = renderFrame(over, box).data; let all = 0; let n = 0;
    for (let i = 3; i < me.length; i += 4) if (me[i] >= 128) { all++; if (on[i] >= 128) n++; }
    return all ? n / all : 0;
  };
  /** 動きの全部のコマでの一番大きい値: head = 手が頭と髪に隠れる割合・face = 目と口が腕と手に隠れる割合。 */
  const worst = (c: RigCharacter, t: RigTemplate, a: RigAnimation, fps: number): { head: number; face: number } => {
    const out = { head: 0, face: 0 };
    for (const f of bakeFrames(c, t, a, fps, AUTO_DEFAULT, { seed: 1 })) {
      const items = solve(c, t, f).items;
      items.forEach((it, k) => {
        if (/^hand[LR]$/.test(it.slot)) out.head = Math.max(out.head, hidden(it, items.slice(k + 1).filter((x) => ON_HEAD.has(x.slot))));
        if (/^(eye[LR]|mouth)$/.test(it.slot)) out.face = Math.max(out.face, hidden(it, items.slice(k + 1).filter((x) => /^(arm|hand)/.test(x.slot))));
      });
    }
    return out;
  };
  const pc = (v: number): string => `${Math.round(v * 100)}%`;
  const get = (id: string): RigAnimation => ANIMS.find((a) => a.id === id)!;
  const front = (id: string): RigAnimation => PRESET_ANIMATIONS.find((a) => a.id === id)!; // 正面の形（斜めの形に替わる前）
  // PSD から読んだキャラは、PSD の並びが描く順になる（奥の腕が一番後ろ・手前の腕は頭より前）
  const psd: RigCharacter = { ...M, z: { armUpperR: 10, armLowerR: 40, handR: 50, hairBack: 60, body: 112, head: 150, eyeL: 160, eyeR: 170, mouth: 250, hairSideL: 295, hairSideR: 300, hairFront: 320, armUpperL: 340, armLowerL: 350, handL: 360 } };
  const who: [string, RigCharacter, RigTemplate][] = [...['quarter-sd', 'quarter-standard', 'beast-quarter'].map((id): [string, RigCharacter, RigTemplate] => [id, buildMannequin(byId(id)), byId(id)]), ['PSD の並び', psd, T]];
  const over: string[] = []; const hid: string[] = []; const face: string[] = []; let top = { v: 0, tag: '' };
  for (const [name, c, t] of who) for (const a of ANIMS) {
    const raised = SHOWN.includes(a.id); const w = worst(c, t, a, raised ? 24 : 8); const tag = `${name} ${a.name}`;
    if (w.head > 0.6) over.push(`${tag} ${pc(w.head)}`);
    if (w.head > top.v) top = { v: w.head, tag };
    if (raised && w.head > 0.05) hid.push(`${tag} ${pc(w.head)}`);
    if (raised && w.face > 0) face.push(`${tag} ${pc(w.face)}`);
  }
  check(`斜めの 3 つの素体と PSD の並び × 全部の動き ${ANIMS.length} 種: 手が、頭と髪の後ろに 6 割より多く隠れない`, over.length === 0, over.slice(0, 8).join(' | ') || `一番は ${top.tag} ${pc(top.v)}`);
  check('手を上げる 6 つ: 手が頭と髪に隠れない', hid.length === 0, hid.join(' | '));
  check('手を上げる 6 つ: 目と口に、腕と手が掛からない', face.length === 0, face.join(' | '));
  // 測り方の確かめ: 正面の形のままなら、斜めの SD では 5 つとも引っ掛かる
  const before = RAISED.map((id) => `${id} ${pc(worst(M, T, front(id), 24).head)}`);
  check('正面の形のままなら、5 つとも手が 6 割より多く隠れる（上の検査が見落とさない）', before.every((x) => parseInt(x.split(' ')[1], 10) > 60), before.join('・'));
  const fist = worst(M, T, front('victory'), 24).face; const palm = worst(psd, T, front('shrug'), 24).head;
  check('正面の形のままなら、勝利はこぶしが目に掛かり、肩をすくめるは PSD の並びで奥の手が 6 割より多く隠れる', fist > 0.1 && palm > 0.6, `${pc(fist)}・${pc(palm)}`);
  // 肩をすくめるは、PSD の並びのためだけの直し: 素体の順のキャラの絵は 1 画素も変わらない（奥の手に盾を持たせても）。PSD の並びに後から足した盾（z は素体の 95）は、胴の前へ出ない
  const plate: RGBAImage = { width: 90, height: 110, data: new Uint8ClampedArray(90 * 110 * 4).fill(255) };
  const armed = (c: RigCharacter): RigCharacter => ({ ...c, slots: { ...c.slots, itemR: { variants: [{ id: 'a900', name: '盾', image: plate, x: c.joints.handR.x - 45, y: c.joints.handR.y - 50 }], active: 0 } } });
  const print = (c: RigCharacter, t: RigTemplate, a: RigAnimation): string => { const h = createHash('sha256'); for (const f of bakeFrames(c, t, a, 12, AUTO_DEFAULT, { seed: 1 })) h.update(renderFrame(solve(c, t, f).items, { x: 0, y: 0, w: t.width, h: t.height }).data); return h.digest('hex'); };
  const moved = who.slice(0, 3).flatMap(([name, c, t]): [string, RigCharacter, RigTemplate][] => [[name, c, t], [`${name} + 盾`, armed(c), t]]).filter(([, c, t]) => print(c, t, front('shrug')) !== print(c, t, get('shrug'))).map(([name]) => name);
  check('肩をすくめる: 素体の順のキャラでは、盾を持っていても絵が 1 画素も変わらない', moved.length === 0, moved.join());
  const order = solve(armed(psd), T, sampleAnimation(get('shrug'), 0.6)).items.map((it) => it.slot).filter((s) => /^(hairBack|handR|itemR|body)$/.test(s)).join();
  check('肩をすくめる: PSD の並びに足した盾は、手の前・胴の後ろのまま', order === 'hairBack,handR,itemR,body', order);
  const lim = limitsFor(T); const out: string[] = [];
  for (const id of SHOWN) for (const tr of get(id).tracks) if (tr.prop === 'rot' && lim[tr.bone]) for (const k of tr.keys) if (k.v < lim[tr.bone][0] || k.v > lim[tr.bone][1]) out.push(`${id} ${tr.bone} ${k.v}`);
  check('手を上げる 6 つ: 決めた角度が、広げる前の可動域の中', out.length === 0, out.join(' | '));
  // ポーズ集の「両手を上げる」: 当てた時と同じく、骨のキーと描く順のキーを打った動きで見る
  const posed = (id: string): RigAnimation => {
    const { pose } = POSE_LIBRARY.find((p) => p.id === id)!; let a = applyPoseAt(newMotion('quarter', { name: '試し', duration: 1, loop: false }), 0, pose)!;
    for (const [slot, s] of Object.entries(pose.slots)) if (s.z !== undefined) a = setZ(a, slot, 0, s.z);
    return a;
  };
  const up = posed('pose-hands-up-quarter');
  const ups = who.map(([name, c, t]) => ({ name, now: worst(c, t, up, 2), was: worst(c, t, posed('pose-hands-up'), 2).head }));
  check('ポーズ集の「両手を上げる」: 斜めの 3 つの素体と PSD の並びで、手が頭と髪に隠れない・目と口に掛からない', ups.every((x) => x.now.head === 0 && x.now.face === 0), ups.map((x) => `${x.name} ${pc(x.now.head)}・${pc(x.now.face)}`).join(' | '));
  check('正面の形のままなら、斜めの SD と PSD の並びで手が 6 割より多く隠れる', ups[0].was > 0.6 && ups[3].was > 0.6, ups.map((x) => `${x.name} ${pc(x.was)}`).join(' | '));
  const wide = up.tracks.filter((tr) => tr.prop === 'rot' && lim[tr.bone] && tr.keys.some((k) => k.v < lim[tr.bone][0] || k.v > lim[tr.bone][1])).map((tr) => tr.bone);
  check('ポーズ集の「両手を上げる」: 広げる前の可動域の中・動きとして正しい', wide.length === 0 && validateAnimation(up).length === 0, wide.join());
  // 攻撃: 当たりの合図は 1 回・正面と近い時刻。その瞬間から、振り下ろした手が何にも隠れない（正面の形は、胴の後ろへ入る）
  const at = get('attack'); const strike: string[] = [];
  for (const [name, c, t] of who) {
    const hit = motionEvents(c, t, at).filter((e) => e.name === 'hit');
    if (hit.length !== 1 || hit[0].t < 0.2 || hit[0].t > 0.3) { strike.push(`${name} ${JSON.stringify(hit)}`); continue; }
    for (const dt of [0, 0.05, 0.1]) {
      const items = solve(c, t, sampleAnimation(at, hit[0].t + dt)).items; const k = items.findIndex((it) => it.slot === 'handR'); const v = hidden(items[k], items.slice(k + 1));
      if (v > 0.05) strike.push(`${name} ${(hit[0].t + dt).toFixed(2)} 秒 ${pc(v)}`);
    }
  }
  check('攻撃: 当たりの合図が 1 回・その時の手が見える', strike.length === 0, strike.join(' | '));
}

// ---- 向きで素体を拾う所は、今と同じ物を拾う ----
{
  const orphan = { ...buildMannequin(byId('quarter-standard')), templateId: 'gone' };
  const s = createRigStore({ templates: BUILTIN_TEMPLATES }); s.commit(orphan, '試験');
  check('素体が消えた斜めのキャラは quarter-standard', s.template.id === 'quarter-standard' && templateOf(orphan, null).id === 'quarter-standard', s.template.id);
  check('斜めの SD のキャラは quarter-sd', templateOf(M, null).id === 'quarter-sd');
  const pick = (view: string): string => { const r = addMannequin(newProject(), '人', view); return r.p.cast[0].template!.id; };
  check('11 の見本の素体: 正面・斜め・横向きは前と同じ', pick('front') === 'front-standard' && pick('quarter') === 'quarter-standard' && pick('side') === 'side-standard');
}

// ---- 確認用の絵（代表の時刻。接地する動きは、画面・書き出しと同じく接地を通してから描く。通さないと「倒れる」の頭が地面の下に描かれる）----
{
  const BG = [236, 238, 242] as [number, number, number];
  const cells: RGBAImage[] = []; const cut: string[] = [];
  for (const [id, k] of [['rest', 0], ['idle', 0.5], ['quarter-walk', 0.25], ['quarter-walk', 0.75], ['quarter-run', 0.1], ['quarter-run', 0.6], ['attack', 0.3], ['attack', 0.55], ['jump', 0.2], ['jump', 0.5], ['wave', 0.3], ['down', 0.95], ['wave', 0.5], ['joy', 0.25], ['cast', 0.5]] as const) {
    const a = ANIMS.find((x) => x.id === id);
    const p = a ? sampleAnimation(a, a.duration * k) : null;
    const im = renderFrame(solve(M, T, p?.ground ? applyGround(M, T, p) : p).items, { x: -40, y: -60, w: T.width + 80, h: T.height + 80 }, { background: BG });
    const { width: w, height: h, data: d } = im;
    for (let i = 0; i < w * h; i++) if ((i < w || i >= w * (h - 1) || i % w === 0 || i % w === w - 1) && BG.some((v, j) => d[i * 4 + j] !== v)) { cut.push(`${id} ${k}`); break; }
    cells.push(im);
  }
  const cw = cells[0].width; const ch = cells[0].height; const cols = 4; const rows = Math.ceil(cells.length / cols);
  const data = new Uint8ClampedArray(cw * cols * ch * rows * 4).fill(255);
  cells.forEach((im, i) => { for (let y = 0; y < ch; y++) data.set(im.data.subarray(y * cw * 4, (y + 1) * cw * 4), ((Math.floor(i / cols) * ch + y) * cw * cols + (i % cols) * cw) * 4); });
  await sharp(Buffer.from(data.buffer), { raw: { width: cw * cols, height: ch * rows, channels: 4 } }).png().toFile(`${OUT}/motions.png`);
  check(`確認用の絵 ${cells.length} コマ: 体が絵の端で切れていない`, cut.length === 0, cut.join(', '));
}

console.log(`\n${passes} passed, ${failures} failed`);
process.exit(failures ? 1 : 0);
