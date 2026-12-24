// Run with: node --experimental-strip-types --no-warnings tests/rig-game.test.ts
// ゲーム向けの書き出し（web・dragonbones・parts）の試験。契約は docs/assetmaker/game-contract.md。依存なしで走る。
import { setFace } from '../src/rig/face/params.ts';
import { rigidFaceMotion } from '../src/rig/face/warp.ts';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { packAtlas } from '../src/rig/export/atlas.ts';
import { collectLook, planAtlas } from '../src/rig/export/look.ts';
import { buildWebDoc, motionEvents, webJson } from '../src/rig/export/web.ts';
import { thinKeys } from '../src/rig/export/dragonbones.ts';
import { measureGame, runGame } from '../src/rig/export/game.ts';
import type { GameFiles } from '../src/rig/export/game.ts';
import type { PartsDoc } from '../src/rig/export/partsheet.ts';
import { decodePng, encodePng, streamDeflate, streamInflate } from '../src/rig/png-browser.ts';
import { renderFrame } from '../src/rig/raster.ts';
import type { RGBAImage } from '../src/core/types.ts';
import { motionFromUnknown } from '../src/rig/motion-edit.ts';
import { PartsAsset } from '../src/rig/web/amparts-player.js';
import { addCustomSlot, addSkin, addVariant, applySkin, emptyCharacter, setActive, setJoints, setPoseMatch } from '../src/rig/character.ts';
import { makeColorSkins } from '../src/rig/recolor.ts';
import { bakeFrames, createAuto, stepAuto } from '../src/rig/auto.ts';
import { sampleAnimation } from '../src/rig/anim.ts';
import { lowestPoint, solve } from '../src/rig/skeleton.ts';
import { buildMannequin } from '../src/rig/mannequin.ts';
import { BUILTIN_TEMPLATES } from '../src/rig/templates.ts';
import { PRESET_ANIMATIONS } from '../src/rig/presets/index.ts';
import { HUMANOID_BONES, RIG_EXPORT_DEFAULT, RigError } from '../src/rig/types.ts';
import type { PngCodec, RigAnimation, RigCharacter, RigExportFile, RigExportJob, RigTemplate, SolvedPose } from '../src/rig/types.ts';
import { RigAsset } from '../src/rig/web/amrig-player.js';
import type { RigDoc, RigItem } from '../src/rig/web/amrig-player.js';

let passes = 0;
let failures = 0;
function check(name: string, ok: boolean, detail = ''): void {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
  if (ok) passes++; else failures++;
}

const JOB: RigExportJob = { ...RIG_EXPORT_DEFAULT, kind: 'web', allVariants: true };
const fits = (a: RigAnimation, t: RigTemplate): boolean => a.family === t.family && a.views.includes(t.view);
function docOf(c: RigCharacter, t: RigTemplate, anims: readonly RigAnimation[], job: RigExportJob = JOB): RigDoc {
  const look = collectLook(c, t, job, anims);
  const atlas = planAtlas(look, job.scale, job.maxSheet);
  return JSON.parse(webJson(buildWebDoc({ job, character: c, template: t, anims, look, atlas, pageNames: atlas.layout.pages.map((_, i) => `p${i}.png`) }))) as RigDoc;
}
/** 再生プログラムの並びと、編集画面の計算の並びの、いちばん大きなずれ（画素）。並び・絵・濃さが違えば Infinity。 */
function gap(items: readonly RigItem[], s: SolvedPose): number {
  if (items.length !== s.items.length) return Infinity;
  let worst = 0;
  for (let i = 0; i < items.length; i++) {
    const a = items[i], b = s.items[i];
    if (a.slot !== b.slot || a.image.id !== b.attachment.id || Math.abs(a.alpha - b.alpha) > 1e-3) return Infinity;
    const x = b.attachment.x, y = b.attachment.y, w = b.attachment.image.width, h = b.attachment.image.height;
    for (const [px, py] of [[x, y], [x + w, y], [x, y + h], [x + w, y + h]]) {
      const dx = (a.matrix[0] - b.m[0]) * px + (a.matrix[2] - b.m[2]) * py + a.matrix[4] - b.m[4];
      const dy = (a.matrix[1] - b.m[1]) * px + (a.matrix[3] - b.m[3]) * py + a.matrix[5] - b.m[5];
      worst = Math.max(worst, Math.hypot(dx, dy));
    }
  }
  return worst;
}

// ---- 1. 再生プログラム = 編集画面 ---------------------------------------------------------------
{
  let worst = 0, worstAt = '', cases = 0;
  for (const t of BUILTIN_TEMPLATES) {
    const c0 = buildMannequin(t);
    // 描いた姿勢が素体と違うキャラクター（姿勢の寄せが効く）
    const c: RigCharacter = { ...c0, joints: { ...c0.joints, armLowerL: { x: c0.joints.armLowerL.x + 9, y: c0.joints.armLowerL.y - 14 }, footR: { x: c0.joints.footR.x - 6, y: c0.joints.footR.y } } };
    const anims = PRESET_ANIMATIONS.filter((a) => fits(a, t));
    const asset = new RigAsset(docOf(c, t, anims));
    for (const own of anims) {
      const a = rigidFaceMotion(c, t, own); // 顔の動きは、骨のキーに直した物が渡る（tests/rig-face.test.ts）
      const hero = asset.create({ play: a.id });
      const auto = createAuto(1);
      let time = 0;
      // 1 コマの長さが揃わない再生（60fps・30fps・飛び）
      const steps = [0.016, 0.017, 0.033, 0.016, 0.05, 0.016, 0.008, 0.1];
      for (let i = 0; time < Math.max(a.duration * 1.6, 3.4); i++) {
        const dt = steps[i % steps.length];
        time += dt;
        hero.update(dt);
        // 時刻の進み方は別に確かめて、姿勢は同じ時刻で比べる（切り替えのキーの真上では、足し算の端数で 1 コマ分かれる）
        const lap = a.loop ? Math.abs(hero.time() - (time % a.duration)) : Math.abs(hero.time() - Math.min(time, a.duration));
        if (Math.min(lap, Math.abs(lap - a.duration)) > 1e-6) worst = Infinity;
        const now = sampleAnimation(a, hero.time()), pose = stepAuto(auto, c, t, now, dt, JOB.auto), bones = { ...pose.bones };
        // まぶたを動かす動きの間の自動のまばたき: 「閉じ」の絵に、焼き込んだまぶたの分は掛からない（編集画面で元の動きを見た時と同じ。1e でも確かめる）
        for (const [eye, lid] of [['eyeL', 'lidL'], ['eyeR', 'lidR']]) if (pose.slots[eye]?.tag === 'closed' && now.slots[eye]?.tag !== 'closed' && own.tracks.some((x) => x.bone === lid) && bones[eye]) bones[eye] = { ...bones[eye], sy: 1 };
        const s = solve(c, t, { ...pose, bones });
        const g = gap(hero.items(), s);
        cases++;
        if (g > worst) { worst = g; worstAt = `${t.id}/${a.id} ${time.toFixed(3)} 秒`; }
      }
    }
  }
  check('全部の素体 × 全部のプリセットで、編集画面と同じ絵になる（自動の動き・接地こみ）', worst < 0.15 && cases > 1000, `${cases} コマ・最大のずれ ${worst.toFixed(4)} px（${worstAt}）`);
}
// ---- 1b. でたらめなキャラクターと動きでも同じ -----------------------------------------------------
// 関節をずらす・基準の寄せ・重なり順・自分のスロット・出さないスロット・スキン・全部の変わり方・1 回転を超える角度・透け・印・接地を混ぜる（種は固定）。
{
  let seed = 20261223;
  const R = (): number => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  const I = (n: number): number => Math.floor(R() * n);
  const one = <T>(a: readonly T[]): T => a[I(a.length)];
  const EASE = ['linear', 'in', 'out', 'inOut', 'step', undefined] as const;
  const times = (dur: number, n: number): number[] => [...new Set(Array.from({ length: n }, () => Math.round(R() * dur * 100) / 100))].filter((t) => t <= dur).sort((x, y) => x - y);
  const motion = (k: number, view: RigTemplate['view'], slots: string[]): RigAnimation => {
    const dur = Math.round((0.25 + R() * 1.5) * 1000) / 1000;
    const keys = (v: () => number) => times(dur, 1 + I(6)).map((t) => ({ t, v: v(), ease: one(EASE) }));
    const tracks = HUMANOID_BONES.flatMap((b) => (['rot', 'tx', 'ty', 'sx', 'sy'] as const).filter(() => R() < 0.15)
      .map((prop) => ({ bone: b.id, prop, keys: keys(() => (prop === 'rot' ? (R() - 0.5) * (R() < 0.2 ? 900 : 120) : prop[0] === 't' ? (R() - 0.5) * 0.6 : 0.05 + R() * 2)) })));
    const slotTracks = slots.filter(() => R() < 0.3).map((slot) => ({
      slot, alpha: keys(() => one([0, 1, R()])), tags: times(dur, 3).map((t) => ({ t, tag: one(['closed', 'open', null] as const) })), z: times(dur, 2).map((t) => ({ t, z: Math.round((R() - 0.5) * 400) })),
    }));
    return motionFromUnknown({ version: 1, id: `user-${k}`, name: `動き ${k}`, family: 'humanoid', views: [view], duration: dur, loop: R() < 0.5, tracks, slotTracks, ...(R() < 0.4 ? { ground: 'lock' } : {}), builtin: false });
  };
  let worst = 0, wrong = '', frames = 0;
  for (let n = 0; n < 10; n++) {
    const t = BUILTIN_TEMPLATES[n % BUILTIN_TEMPLATES.length];
    let c: RigCharacter = buildMannequin(t);
    c = setPoseMatch(setJoints(c, Object.fromEntries(HUMANOID_BONES.filter(() => R() < 0.3).map((b) => [b.id, { x: c.joints[b.id].x + (R() - 0.5) * 30, y: c.joints[b.id].y + (R() - 0.5) * 30 }]))), one([0, 0.5, 1]));
    c = { ...c, z: Object.fromEntries(Object.keys(c.slots).filter(() => R() < 0.3).map((k) => [k, I(40) * 10])) };
    const extra = addCustomSlot(c, '剣', one(HUMANOID_BONES).id), im = c.slots.body.variants[0];
    c = addVariant(extra.character, extra.slotId, '基本', im.image, im.x, im.y);
    for (let k = 0; k < 2; k++) {
      for (const id of Object.keys(c.slots)) if (R() < 0.2) c = setActive(c, id, I(c.slots[id].variants.length + 1) - 1);
      c = addSkin(c, one(['default', '基本']));
    }
    const ms = [motion(0, t.view, Object.keys(t.joints).length ? Object.keys(c.slots).filter((k) => !k.startsWith('custom')) : []), motion(1, t.view, [])];
    const asset = new RigAsset(docOf(c, t, ms));
    ms.forEach((m, mi) => {
      for (const skin of [null, ...c.skins.map((k) => k.id)]) {
        const w = skin ? applySkin(c, skin) : c, h = asset.create({ play: asset.motions[mi].id, ...(skin ? { skin } : {}) }), st = createAuto(1);
        for (let i = 0; i < 40; i++) {
          const dt = one([0.016, 0.033, 0.05]);
          h.update(dt);
          const e: SolvedPose['items'] = solve(w, t, stepAuto(st, w, t, sampleAnimation(m, h.time()), dt, JOB.auto)).items, g = h.items();
          frames++;
          if (e.length !== g.length || e.some((x, k) => x.slot !== g[k].slot || x.attachment.id !== g[k].image.id || Math.abs(x.alpha - g[k].alpha) > 1e-3)) { wrong ||= `${n}/${m.id}/${skin} ${i}`; continue; }
          e.forEach((x, k) => {
            const q = g[k].matrix, a = x.attachment;
            for (const [px, py] of [[a.x, a.y], [a.x + a.image.width, a.y + a.image.height]]) worst = Math.max(worst, Math.hypot((q[0] - x.m[0]) * px + (q[2] - x.m[2]) * py + q[4] - x.m[4], (q[1] - x.m[1]) * px + (q[3] - x.m[3]) * py + q[5] - x.m[5]));
          });
        }
      }
    });
  }
  check('でたらめなキャラクターと動きでも、編集画面と同じ絵になる', !wrong && worst < 0.5, `${frames} コマ・最大のずれ ${worst.toFixed(3)} px ${wrong}`);
}
// ---- 1c. 接地: 足の裏より下まで垂れる物（たてがみ・手綱）と、しっぽに付けた物があっても同じ ---------------------
{
  let worst = 0, at = '', frames = 0, over = 0;
  for (const [id, bone, below, ids] of [['quad-standard', 'neck', 60, ['quad-idle', 'quad-eat']], ['quad-sd', 'head', 40, ['quad-walk', 'quad-eat']], ['quad-standard', 'tailTip', 60, ['quad-lie', 'quad-sit']], ['beast-side', 'tailTip', 60, ['side-down']]] as const) {
    const t = BUILTIN_TEMPLATES.find((x) => x.id === id)!, own = addCustomSlot(buildMannequin(t), '垂れる物', bone), j = t.joints[bone];
    const floor = lowestPoint(solve(own.character, t, null).items.filter((x) => !x.slot.startsWith('tail')))!, h = Math.round(floor - j.y) + below;
    const c = addVariant(own.character, own.slotId, '基本', { width: 12, height: h, data: new Uint8ClampedArray(12 * h * 4).fill(255) }, j.x, j.y);
    const anims = PRESET_ANIMATIONS.filter((a) => fits(a, t) && a.ground === 'lock' && (ids as readonly string[]).includes(a.id)), asset = new RigAsset(docOf(c, t, anims));
    for (const a of anims) {
      const hero = asset.create({ play: a.id }), auto = createAuto(1);
      for (let i = 0; i < Math.max(a.duration, 1) * 14; i++) {
        hero.update(0.07);
        const s = solve(c, t, stepAuto(auto, c, t, sampleAnimation(a, hero.time()), 0.07, JOB.auto)), g = gap(hero.items(), s);
        frames++;
        if (lowestPoint(s.items.filter((x) => x.slot === own.slotId))! > floor + 1) over++;
        if (g > worst) { worst = g; at = `${id}/${a.id} ${bone} ${hero.time().toFixed(2)} 秒`; }
      }
    }
  }
  check('接地: 足の裏より下まで垂れる物・しっぽに付けた物があっても、編集画面と同じ絵になる（首を起こしすぎない・体を持ち上げない）', worst < 0.15 && frames > 150 && over > 100, `${frames} コマ（垂れる物が地面より下 ${over}）・最大のずれ ${worst.toFixed(3)} px（${at}）`);
}
// ---- 1d. 接地の基準の低い点は、着せ替えたときだけ測り直す。覚えても、毎コマ測り直しても 1 ビットも違わない ----------
{
  type Inner = { _stand: unknown; _standing(): unknown; _mats: unknown };
  let seed = 41;
  const R = (): number => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; }, one = <T>(a: readonly T[]): T => a[Math.floor(R() * a.length)];
  const t = BUILTIN_TEMPLATES.find((x) => x.id === 'quad-standard')!, own = addCustomSlot(buildMannequin(t), '垂れる物', 'neck'), j = t.joints.neck;
  let c = own.character;
  for (const [k, h] of [60, 420, 560].entries()) c = addSkin(setActive(addVariant(c, own.slotId, `長さ ${h}`, { width: 12, height: h, data: new Uint8ClampedArray(12 * h * 4).fill(255) }, j.x, j.y), own.slotId, k), `長さ ${h}`);
  const doc = docOf(c, t, PRESET_ANIMATIONS.filter((a) => fits(a, t) && ['quad-idle', 'quad-eat', 'quad-lie', 'quad-run'].includes(a.id)));
  let wrong = '', measured = 0, looks = 0, frames = 0;
  for (let n = 0; n < 4; n++) {
    const pair = [0, 1].map(() => { const asset = new RigAsset(doc); return { asset, hero: asset.create({ seed: n + 1 }) }; });
    const kept = pair[0].hero as unknown as Inner, fresh = pair[1].hero as unknown as Inner, own1 = kept._standing;
    kept._standing = () => { measured++; return own1.call(kept); };
    const both = (f: (x: (typeof pair)[number]) => void): void => pair.forEach((x) => { fresh._stand = null; f(x); });
    looks++;
    for (let i = 0; i < 150; i++) {
      const r = R(), m = one(doc.motions).id, k = one(doc.skins).id, y = Math.floor(R() * 900), s = one([own.slotId, 'itemL', 'tail', 'body']), dt = one([0, 0.016, 0.05]);
      if (r < 0.1) both((x) => x.hero.play(m, { fade: (y % 2) * 0.2, layer: y % 5 ? 0 : 1 }));
      else if (r < 0.22) { looks++; both((x) => x.hero.setSkin(k)); }
      else if (r < 0.28) { looks++; both((x) => x.hero.setSlot(s, y % 3 ? x.asset.slot(s)!.images[0] : null)); }
      else if (r < 0.34) { looks++; both((x) => x.hero.setSlot(s, x.asset.addImage(s, { image: { width: 20, height: 40 }, x: 300, y }))); }
      else if (r < 0.36) both((x) => x.asset.addImage(own.slotId, { image: { width: 9, height: 900 }, x: 300, y: 300 }));
      both((x) => x.hero.update(dt));
      const [a, b] = pair.map((x) => { fresh._stand = null; const list = x.hero.items(); return JSON.stringify([(x.hero as unknown as Inner)._mats, list.map((q) => [q.slot, q.image.id, q.matrix, q.alpha, q.z])]); });
      frames++;
      if (a !== b) wrong ||= `${n} 体目の ${i} 手`;
    }
  }
  check('接地: 基準の低い点は着せ替えたときだけ測り直し、出る姿勢は毎コマ測り直したときと 1 ビットも違わない', !wrong && measured > 4 && measured <= looks, wrong || `${frames} コマ・測ったのは ${measured} 回（着せ替えは ${looks} 回）`);
}
// ---- 1e. いつもの顔が半目・見開きでも、「閉じ」の絵はつぶれない・伸びない（自動のまばたき・混ぜ・重ね・着せ替え）---------
{
  let seed = 9;
  const R = (): number => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; }, one = <T>(a: readonly T[]): T => a[Math.floor(R() * a.length)];
  const t = BUILTIN_TEMPLATES.find((x) => x.id === 'front-sd')!, idle = PRESET_ANIMATIONS.find((a) => a.id === 'idle' && fits(a, t))!;
  // 目の骨に付けたほかのパーツ（PSD の取り込みで付く、まつ毛など）も持たせる
  const own = addCustomSlot(buildMannequin(t), 'まつ毛', 'eyeL'), lash = own.slotId, c0 = addVariant(own.character, lash, '基本', { width: 40, height: 8, data: new Uint8ClampedArray(40 * 8 * 4).fill(255) }, t.joints.eyeL.x - 20, t.joints.eyeL.y - 24);
  const anims = PRESET_ANIMATIONS.filter((a) => fits(a, t) && ['idle', 'walk', 'hit', 'joy', 'surprise'].includes(a.id)), tall = (m: readonly number[]): number => Math.hypot(m[2], m[3]);
  const eye = (items: readonly RigItem[], slot: string): RigItem => items.find((x) => x.slot === slot)!;
  const plain = docOf(c0, t, anims);
  let off = 0, at = '', shut = 0, blinks = 0, editor = 0, kept = true, before = 0, lashes = 0;
  for (const [lidL, lidR] of [[0.45, 0.7], [-1, 0.2]]) {
    const c = setFace(c0, { lidL, lidR }), doc = docOf(c, t, anims), lid = { eyeL: lidL, eyeR: lidR };
    const scale = (v: number): number => (v > 0 ? 1 - 0.88 * v : 1 - 0.14 * v);
    // 足した項目は lids だけ: 骨の sy は、まぶたの分こみのまま（前の版の再生プログラムは、今までと同じ絵を出す）
    const bare = JSON.parse(JSON.stringify(doc)) as RigDoc;
    for (const m of bare.motions) delete m.lids;
    kept &&= doc.motions.every((m) => m.lids) && Math.abs((bare.motions[0].bones.eyeL.sy ?? [[0, 1]])[0][1] - scale(lidL)) < 1e-4;
    // ふつうの顔のキャラクターと同じ操作をして、目の縦の長さを比べる
    const [a, b, old] = [plain, doc, bare].map((d) => new RigAsset(d).create({ seed: 1 }));
    for (let i = 0; i < 900; i++) {
      const r = R(), m = one(plain.motions).id, fade = one([0, 0.15, 0.4]), layer = one([0, 0, 1]), im = one(plain.slots.find((x) => x.id === 'eyeL')!.images), back = one([true, true, false]);
      for (const h of [a, b, old]) { if (r < 0.05) h.play(m, layer ? { fade, layer, bones: ['eyeL', 'eyeR', 'armUpperL'] } : { fade }); else if (r < 0.06) h.setSlot('eyeL', im); else if (r < 0.09 && back) h.setLook(new RigAsset(plain).create({ play: null }).look()); h.update(1 / 30); }
      for (const slot of ['eyeL', 'eyeR'] as const) {
        const p = eye(a.items(), slot), q = eye(b.items(), slot), closed = q.image.tag === 'closed';
        const d = p.image.id === q.image.id ? Math.abs(tall(q.matrix) / tall(p.matrix) - (closed ? 1 : scale(lid[slot]))) : Infinity;
        if (closed) shut++;
        if (d > off) { off = d; at = `${b.playing()} ${slot} ${q.image.name} ${i}`; }
      }
      lashes = Math.max(lashes, Math.abs(tall(eye(b.items(), lash).matrix) / tall(eye(a.items(), lash).matrix) - 1));
    }
    // 待機のまばたき: 編集画面の「閉じ」の絵と同じ高さ。lids の無い前の JSON は、今までどおり動く（閉じた絵がつぶれるのも同じ）
    const h = new RigAsset(doc).create({ play: 'idle' }), prev = new RigAsset(bare).create({ play: 'idle' }), st = createAuto(1);
    for (let i = 0; i < 360; i++) {
      h.update(1 / 30); prev.update(1 / 30);
      const s = solve(c, t, stepAuto(st, c, t, sampleAnimation(idle, h.time()), 1 / 30, JOB.auto)), g = eye(h.items(), 'eyeL'), w = s.items.find((x) => x.slot === 'eyeL')!;
      if (g.image.id !== w.attachment.id) editor = Infinity;
      const mine = eye(h.items(), lash).matrix, want = s.items.find((x) => x.slot === lash)!.m;
      lashes = Math.max(lashes, ...mine.map((v, k) => Math.abs(v - want[k])));
      if (g.image.tag !== 'closed') continue;
      blinks++; editor = Math.max(editor, Math.abs(tall(g.matrix) - tall(w.m)));
      before = Math.max(before, Math.abs(tall(eye(prev.items(), 'eyeL').matrix) / tall(g.matrix) - scale(lidL)));
    }
  }
  // ふつうの顔でも、まぶたを動かす動き（半目・ジト目など）の間の自動のまばたきは、閉じた絵をつぶさない
  let lidded = 0, squash = 0, which = '';
  for (const a of PRESET_ANIMATIONS.filter((x) => fits(x, t) && ['face-half', 'face-jito', 'face-down', 'face-doubt', 'face-turn'].includes(x.id))) {
    const h = new RigAsset(docOf(c0, t, [a])).create({ play: a.id }), st = createAuto(1);
    for (let i = 0; i < 360; i++) {
      h.update(1 / 30);
      const s = solve(c0, t, stepAuto(st, c0, t, sampleAnimation(a, h.time()), 1 / 30, JOB.auto)), g = eye(h.items(), 'eyeL'), w = s.items.find((x) => x.slot === 'eyeL')!;
      lashes = Math.max(lashes, Math.abs(tall(eye(h.items(), lash).matrix) - tall(s.items.find((x) => x.slot === lash)!.m))); // 位置は、顔の向きと視線を骨の動きに写す分だけ違う
      if (g.image.tag !== 'closed' || w.attachment.id !== g.image.id) continue;
      lidded++; const d = Math.abs(tall(g.matrix) - tall(w.m)); if (d > squash) { squash = d; which = `${a.id} ${h.time().toFixed(2)} 秒`; }
    }
  }
  check('ふつうの顔でも、まぶたを動かす動きの間のまばたきは、編集画面の「閉じ」の絵と同じ高さ', lidded > 20 && squash < 1e-4, `${lidded} 回・ずれ ${squash.toFixed(6)} ${which}`);
  // 閉じ目の衣装を着たまま書き出しても、内訳は付く: 閉じ目はつぶれず、開いた目の衣装に替えると半目になる
  const wake = addSkin(setFace(c0, { lidL: 0.6, lidR: 0.6 }), 'ふだん'), closedAt = c0.slots.eyeL!.variants.findIndex((v) => v.name === '閉じ目'), nap = addSkin(['eyeL', 'eyeR'].reduce((c, s) => setActive(c, s, closedAt), wake), '寝顔');
  const doze = new RigAsset(docOf(nap, t, [idle])).create({ play: 'idle', auto: { breath: 0, blink: 0, sway: 0 } }), worn = ['寝顔', 'ふだん'].map((skin) => { doze.setSkin(skin); doze.update(0); const e = eye(doze.items(), 'eyeL'); return `${e.image.name} ${tall(e.matrix).toFixed(3)}`; }).join('・');
  check('半目の顔のキャラクターを、閉じ目の衣装のまま書き出しても、ふだんの衣装に替えると半目になる', closedAt >= 0 && worn === '閉じ目 1.000・基本 0.472', worn);
  check('半目・見開きの顔でも、「閉じ」の絵はつぶれず伸びず、開いた絵だけがまぶたの分になる（でたらめな切り替え・重ね・着せ替え）', off < 1e-4 && shut > 200, `閉じた絵 ${shut} 回・倍率のずれ 最大 ${off.toFixed(6)}（${at}）`);
  check('半目・見開きの顔の自動のまばたきは、編集画面の「閉じ」の絵と同じ高さ', editor < 1e-4 && blinks > 10, `${blinks} 回・ずれ ${editor.toFixed(6)}`);
  check('半目・見開きの顔でも、まぶたを動かす動きの間も、目の骨に付けたほかのパーツ（まつ毛など）は、まぶたの分でつぶれない（編集画面と同じ）', lashes < 1e-4, `ずれ 最大 ${lashes.toFixed(6)}`);
  // ふつうの顔: まぶたを動かさない動きには付かず、まぶたを動かす動き（半目など）にだけ付く
  const half = PRESET_ANIMATIONS.find((a) => a.id === 'face-half' && fits(a, t) && a.tracks.some((x) => x.bone === 'lidL'))!;
  const only = [c0, setFace(c0, { gazeX: 0.5, browL: 0.4 })].every((c) => docOf(c, t, [idle, half]).motions.every((m) => ('lids' in m) === (m.id === half.id)));
  check('目の内訳（lids）は、半目・見開きの顔か、まぶたを動かす動きにだけ付き、骨の sy は今までどおり。lids の無い前の JSON も今までどおり動く', kept && before < 1e-4 && plain.motions.every((m) => !('lids' in m)) && only);
}

// ---- 1f. 着ている色違いに、対になる写しが 1 枚も無いスロットでも、名指しの「基本」は着ている色のまま ----------------
{
  const t = BUILTIN_TEMPLATES.find((x) => x.id === 'front-sd')!, slots = ['eyeL', 'hairFront', 'body'], auto = { breath: 0, blink: 1, sway: 0 };
  const block = (h: number, rgb: readonly number[]): RGBAImage => { const data = new Uint8ClampedArray(8 * h * 4); for (let i = 0; i < data.length; i += 4) data.set([...rgb, 255], i); return { data, width: 8, height: h }; };
  const motion = (pick?: string): RigAnimation => motionFromUnknown({ version: 1, id: 'user-1', name: '名指し', family: 'humanoid', views: ['front'], duration: 2, loop: true, tracks: [], builtin: false,
    slotTracks: slots.map((slot) => ({ slot, tags: [{ t: 0, tag: null }, { t: 0.5, tag: null, ...(pick ? { pick } : {}) }, { t: 1.5, tag: null }] })) });
  // 赤だけを緑に塗る。前髪と体には印の絵が無く、目の「閉じ」は黒いので、どのスロットにも対になる写しが無い
  const plain = addSkin(slots.reduce((c, s) => addVariant(c, s, '基本', block(8, [220, 40, 40]), 100, 100), emptyCharacter(t, 'x', 400, 400)), '元');
  const dye = (c: RigCharacter): RigCharacter => makeColorSkins(c, [{ name: '緑', sources: [[220, 40, 40]], targets: [[40, 200, 60]] }]).character;
  const wear = (c: RigCharacter, name: string): RigCharacter => applySkin(c, c.skins.find((s) => s.name === name)!.id);
  const blinks = wear(dye(addVariant(plain, 'eyeL', '閉じ', block(3, [20, 20, 20]), 100, 104)), '緑'), hand = addSkin(wear(dye(plain), '緑'), '手作り');
  const only = (...names: string[]): RigExportJob => ({ ...JOB, allVariants: false, skinIds: hand.skins.filter((s) => names.includes(s.name)).map((s) => s.id) });
  /** 編集画面と違う絵を出したコマの数と、出た目の絵の名前。 */
  const compare = (w: RigCharacter, doc: RigDoc, a: RigAnimation, skin?: string): { wrong: number; eyes: string } => {
    const hero = new RigAsset(doc).create({ auto, ...(skin ? { skin } : {}) }), st = createAuto(1), eyes = new Set<string>(); let wrong = 0;
    for (let i = 0; i < 1200; i++) {
      hero.update(1 / 30);
      const want = solve(w, t, stepAuto(st, w, t, sampleAnimation(a, hero.time()), 1 / 30, auto)).items, got = hero.items();
      if (want.length !== got.length || want.some((x, k) => x.slot !== got[k].slot || x.attachment.id !== got[k].image.id)) wrong++;
      eyes.add(got.find((x) => x.slot === 'eyeL')!.image.name);
    }
    return { wrong, eyes: [...eyes].sort().join() };
  };
  const named = motion('基本'), d1 = docOf(blinks, t, [named], only()), r1 = compare(blinks, d1, named);
  check('色違いを着たままスキンなしで書き出しても、名指しの「基本」の間は着ている色のまま（閉じ目を塗らない目も、まばたきしない）', r1.wrong === 0 && r1.eyes === '基本 緑,閉じ' && JSON.stringify(d1.slots.find((x) => x.id === 'eyeL')!.alts) === '[]', `${r1.wrong} / 1200 コマ・${r1.eyes}`);
  const d2 = docOf(hand, t, [named], only('元', '手作り')), r2 = ['手作り', '元'].map((n) => compare(wear(hand, n), d2, named, n));
  check('塗った絵を着た手作りのスキンだけを書き出しても、名指しの「基本」は着ている色のまま。元のスキンは元の色', r2.every((r) => r.wrong === 0) && r2.map((r) => r.eyes).join('・') === '基本 緑・基本' && JSON.stringify(d2.skins.map((s) => s.alts ?? null)) === '[null,{"eyeL":[],"hairFront":[],"body":[]}]', r2.map((r) => `${r.wrong} / 1200 コマ・${r.eyes}`).join(' ／ '));
  // 同じスロットの行が 2 本に分かれた動き（絵の行と、透けの行）: 項目ごとに合わせる
  const parted: RigAnimation = { ...motion(), id: 'user-2', slotTracks: [{ slot: 'body', tags: [{ t: 0, tag: null }, { t: 1, tag: 'open' }] }, { slot: 'body', alpha: [{ t: 0, v: 1, ease: 'linear' }, { t: 2, v: 0.5, ease: 'linear' }] }] }, row = docOf(hand, t, [parted], only('元')).motions[0].slots?.body;
  check('同じスロットの行が 2 本に分かれていても、絵の替わりと透けの両方が Web に入る', row?.tag?.length === 2 && (row.alpha?.length ?? 0) >= 2, JSON.stringify(row));
  // 書くのは、色違いを着ていて、名指しの動きがある時だけ
  const none = [docOf(blinks, t, [motion()], only()), docOf(hand, t, [motion()], only('元', '手作り')), docOf(wear(blinks, '元'), t, [named], only()), docOf(hand, t, [named], only('元'))];
  check('写しの無い色違いの印（空の alts）は、色違いを着ていない・名指しの動きが無い書き出しには書かない', none.every((d) => !JSON.stringify(d).includes('"alts"')));
}

// ---- 2. 書き出し一式（本物の handler と同じ道）---------------------------------------------------
const read = (f: string): string => readFileSync(new URL(`../src/rig/web/${f}`, import.meta.url), 'utf8');
const GAME: GameFiles = { player: read('amrig-player.js'), partsPlayer: read('amparts-player.js'), demo: read('demo.html') };
const png: PngCodec = { encode: (i) => encodePng(i, streamDeflate), decode: (b) => decodePng(b, streamInflate) };
const dec = new TextDecoder();
const find = (files: readonly RigExportFile[], re: RegExp): RigExportFile => { const f = files.find((x) => re.test(x.name)); if (!f) throw new Error(`${re} がありません: ${files.map((x) => x.name).join(', ')}`); return f; };
const json = <T>(files: readonly RigExportFile[], re: RegExp): T => JSON.parse(dec.decode(find(files, re).data)) as T;
const front = BUILTIN_TEMPLATES.find((t) => t.id === 'front-sd')!;
const side = BUILTIN_TEMPLATES.find((t) => t.id === 'side-standard')!;
const presets = (t: RigTemplate, ...ids: string[]): RigAnimation[] => ids.map((id) => PRESET_ANIMATIONS.find((a) => a.id === id && fits(a, t))!);
const run = (c: RigCharacter, t: RigTemplate, anims: RigAnimation[], job: Partial<RigExportJob>): Promise<RigExportFile[]> => runGame({ ...JOB, ...job, animIds: anims.map((a) => a.id) }, c, t, anims, png, GAME);

const hero0 = { ...buildMannequin(front), name: '勇者 A' };
{
  const anims = presets(front, 'idle', 'walk', 'attack', 'down', 'joy');
  const files = await run(hero0, front, anims, { kind: 'web' });
  check('web: ファイルの一式', files.map((f) => f.name).join() === '勇者 A.amrig.json,勇者 A.png,amrig-player.js,amrig-player.global.js,demo.html,README.txt', files.map((f) => f.name).join());
  const m = measureGame({ ...JOB, animIds: anims.map((a) => a.id) }, hero0, front, anims);
  const doc = json<RigDoc>(files, /\.amrig\.json$/);
  const page = await png.decode(find(files, /\.png$/).data);
  check('web: 見積もり = 実際（枚数・ページの大きさ）', m.files === files.length && m.sheets[0].w === page.width && m.sheets[0].h === page.height && doc.pages[0].w === page.width, `${page.width}×${page.height}`);
  check('web: 形式の名前と版・動きの数・スキンの数', doc.format === 'assetmaker-rig' && doc.version === 1 && doc.motions.length === 5 && doc.skins.length === hero0.skins.length);
  // 等倍なら、ページの画素は元の絵と 1 つも違わない（縁の 1 画素は透明）
  let bad = 0, seen = 0;
  for (const im of doc.images) {
    const slot = doc.slots.find((s) => s.images.includes(im.id))!;
    const src = hero0.slots[slot.id].variants.find((v) => v.id === im.id)!.image;
    for (let y = -1; y <= src.height; y++) for (let x = -1; x <= src.width; x++) {
      const o = ((im.src[1] + 1 + y) * page.width + im.src[0] + 1 + x) * 4;
      const inside = x >= 0 && y >= 0 && x < src.width && y < src.height;
      const p = inside ? (y * src.width + x) * 4 : -1;
      const a = inside ? src.data[p + 3] : 0;
      seen++;
      if (page.data[o + 3] !== a || (a > 0 && [0, 1, 2].some((k) => Math.abs(page.data[o + k] - src.data[p + k]) > (a < 255 ? 2 : 0)))) bad++;
    }
  }
  check('web: ページの画素 = 元の絵（等倍・縁は透明）', bad === 0 && seen > 10000, `${seen} 画素中 ${bad} 画素が違う`);
  // <script src> 用
  const box: { window: { AmRig?: { RigAsset: typeof RigAsset; load: unknown } } } = { window: {} };
  runInNewContext(dec.decode(find(files, /player\.global\.js$/).data), box);
  const made = new box.window.AmRig!.RigAsset(doc).create();
  check('web: <script src> 用の再生プログラムが window.AmRig になり、動く', made.playing() === 'idle' && made.items().length > 10);
  const demo = dec.decode(find(files, /^demo\.html$/).data);
  const scripts = [...demo.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((x) => x[1]);
  let parses = true;
  for (const x of scripts) { try { runInNewContext(`(function(){${x}\n})`, {}); } catch (e) { parses = false; console.log(e); } }
  check('web: demo.html は 1 つのファイルで完結（スクリプト 2 つが文法どおり・外のファイルを読まない・置き換えの残りなし）', scripts.length === 2 && parses && !/<(script|link|img)[^>]+(src|href)=/i.test(demo) && !/%(TITLE|PLAYER|DOC|IMAGES|JSON)%/.test(demo) && demo.includes('data:image/png;base64,'));
  check('web: README に動きの id と使い方', /walk（歩き）/.test(dec.decode(find(files, /README/).data)) && /AmRig\.load\("勇者 A\.amrig\.json"\)/.test(dec.decode(find(files, /README/).data)));
  const evil = await run({ ...hero0, name: '</script><b>&x' }, front, presets(front, 'idle'), { kind: 'web' });
  const ed = dec.decode(find(evil, /^demo\.html$/).data);
  check('web: 名前に </script> があっても demo が壊れない', ed.split('</script>').length === 3 && ed.includes('<title>&lt;/script&gt;&lt;b&gt;&amp;x</title>') && !/[<>]/.test(find(evil, /amrig\.json$/).name));
}
{
  // 半分の大きさ・上限の小さいページ
  const anims = presets(front, 'idle');
  const half = json<RigDoc>(await run(hero0, front, anims, { kind: 'web', scale: 0.5 }), /amrig\.json$/);
  const full = docOf(hero0, front, anims);
  const a = half.images[0], b = full.images[0];
  check('web: 縮めても、キャンバスの上の位置と大きさは同じ（1 画素以内）', a.id === b.id && Math.abs(a.at[0] + 2 - (b.at[0] + 1)) < 1.01 && a.src[2] < b.src[2] && Math.abs(a.at[2] - b.at[2]) < 4);
  const multi = await run(hero0, front, anims, { kind: 'web', maxSheet: 512 });
  const md = json<RigDoc>(multi, /amrig\.json$/);
  check('web: ページが上限に入らなければ増やす', md.pages.length > 1 && md.pages.every((p) => p.w <= 512 && p.h <= 512) && md.pages.map((p) => p.image).join() === multi.filter((f) => /\.png$/.test(f.name)).map((f) => f.name).join(), `${md.pages.length} 枚`);
  const err = await run(hero0, front, anims, { kind: 'web', maxSheet: 64 }).then(() => null, (e: unknown) => e);
  check('web: 1 枚の絵が上限より大きければ too_large・見積もりも tooBig', err instanceof RigError && err.code === 'too_large' && measureGame({ ...JOB, maxSheet: 64, animIds: ['idle'] }, hero0, front, anims).tooBig);
  const ac = new AbortController();
  const gone = await runGame({ ...JOB, animIds: ['idle'] }, hero0, front, anims, png, GAME, { signal: ac.signal, onProgress: (d) => { if (d === 3) ac.abort(); } }).then(() => null, (e: unknown) => e);
  check('web: 途中で止められる', gone instanceof RigError && gone.code === 'cancelled');
}

// ---- 3. 入れる絵の選び方 -------------------------------------------------------------------------
{
  const all = collectLook(hero0, front, { skinIds: [], allVariants: true });
  const cur = collectLook(hero0, front, { skinIds: [] });
  const count = (l: typeof all): number => l.slots.reduce((n, s) => n + s.images.length, 0);
  const total = Object.values(hero0.slots).reduce((n, s) => n + s.variants.length, 0);
  check('絵: 全部・今の見た目だけ（閉じ目と開いた口は残す）', count(all) === total && count(cur) < total && cur.skins.length === 0 && cur.slots.find((s) => s.def.id === 'eyeL')!.images.length === 2);
  const second = hero0.skins[1];
  const one = collectLook(hero0, front, { skinIds: [second.id] });
  const body = one.slots.find((s) => s.def.id === 'body')!;
  check('絵: スキンを 1 つ選ぶと、そのスキンの絵から始まる', one.skins.length === 1 && body.images.length === 1 && body.use === second.pick.body && body.images[0].id === second.pick.body);
}

// ---- 4. 再生プログラムの動かし方 -----------------------------------------------------------------
{
  const anims = presets(front, 'idle', 'walk', 'attack', 'wave', 'jump');
  const asset = new RigAsset(docOf(hero0, front, anims));
  const still = { auto: { breath: 0, blink: 0, sway: 0 } };
  const at = (h: ReturnType<typeof asset.create>, bone: string): number[] => { const p = h.point(bone)!; return [p.x, p.y]; };
  const far = (a: number[], b: number[]): number => Math.hypot(a[0] - b[0], a[1] - b[1]);

  const h = asset.create({ ...still, play: 'attack' });
  for (let i = 0; i < 12; i++) h.update(0.02);
  const before = at(h, 'handR');
  h.play('idle', { fade: 0.2 });
  h.update(0.0001);
  check('混ぜる: 替えた瞬間に絵が飛ばない', far(before, at(h, 'handR')) < 1.5, `${far(before, at(h, 'handR')).toFixed(3)} px`);
  h.update(0.1);
  const mid = at(h, 'handR');
  h.play('walk', { fade: 0.2 });
  h.update(0.0001);
  check('混ぜる: 混ぜている途中でさらに替えても飛ばない', far(mid, at(h, 'handR')) < 1.5);
  for (let i = 0; i < 30; i++) h.update(0.02);
  const plain = asset.create({ ...still, play: 'walk' });
  plain.update(h.time());
  check('混ぜる: 混ぜ終わったら、その動きだけの姿勢', far(at(h, 'handR'), at(plain, 'handR')) < 1e-6 && far(at(h, 'footL'), at(plain, 'footL')) < 1e-6);

  const log: string[] = [];
  const g = asset.create({ ...still, play: 'idle' });
  g.on('end', (e) => log.push(`end ${e.motion}`));
  g.on('event', (e) => log.push(`${e.name}`));
  g.play('attack', { then: 'idle', fade: 0 });
  for (let i = 0; i < 60; i++) g.update(1 / 60);
  check('1 回きり: 合図 hit が 1 回・終わったら then の動きへ', log.join() === 'hit,end attack' && g.playing() === 'idle', log.join());
  log.length = 0;
  g.play('walk', { fade: 0 });
  g.on('loop', () => log.push('loop'));
  for (let i = 0; i < 107; i++) g.update(1 / 60); // 0.9 秒 × 2 周
  check('繰り返し: 足音が 1 周に 2 回・1 周ごとに loop', log.filter((x) => x === 'step').length === 4 && log.filter((x) => x === 'loop').length === 1, log.join());
  const slow = asset.create({ ...still, play: 'walk' });
  let n = 0;
  slow.on('event', () => n++);
  for (let i = 0; i < 9; i++) slow.update(0.1);
  check('繰り返し: コマが粗くても足音を落とさない・2 回出さない', n === 2, String(n));

  const w = asset.create({ ...still, play: 'walk' });
  const ref = asset.create({ ...still, play: 'walk' });
  w.play('wave', { layer: 1, fade: 0 });
  for (let i = 0; i < 20; i++) { w.update(1 / 60); ref.update(1 / 60); }
  check('重ねる: 足は歩きのまま・腕は手を振る', far(at(w, 'footL'), at(ref, 'footL')) < 4 && Math.max(far(at(w, 'handR'), at(ref, 'handR')), far(at(w, 'handL'), at(ref, 'handL'))) > 20 && w.playing() === 'walk' && w.playing(1) === 'wave', `足 ${far(at(w, 'footL'), at(ref, 'footL')).toFixed(1)} px`);
  w.stop(1, { fade: 0.1 });
  for (let i = 0; i < 12; i++) { w.update(1 / 60); ref.update(1 / 60); }
  check('重ねる: 外したら元の動きに戻る', w.playing(1) === null && far(at(w, 'handR'), at(ref, 'handR')) < 1e-6);
  const legs = asset.create({ ...still, play: 'idle' });
  legs.play('attack', { layer: 2, fade: 0 });
  for (let i = 0; i < 90; i++) legs.update(1 / 60);
  check('重ねる: 1 回きりは終わったら自分で外れる', legs.playing(2) === null);

  const k = asset.create();
  const skin = hero0.skins[1];
  check('着せ替え: スキン（id でも名前でも）・スロット・出さない・無い名前は false', k.setSkin(skin.name) && k.items().find((i) => i.slot === 'body')!.image.id === skin.pick.body
    && k.setSlot('hairFront', null) && !k.items().some((i) => i.slot === 'hairFront') && !k.setSkin('無い') && !k.setSlot('hairFront', '無い') && !k.play('無い'));
  const saved = k.look();
  k.setSkin(hero0.skins[0].id);
  k.setLook(saved);
  check('着せ替え: look を覚えて戻せる', JSON.stringify(k.look()) === JSON.stringify(saved));
  const other = asset.create();
  check('着せ替え: 別の 1 体には影響しない', other.items().some((i) => i.slot === 'hairFront'));
  const added = asset.addImage('itemR', { name: '剣', image: { width: 10, height: 40 }, x: 5, y: 6 });
  check('着せ替え: 絵の無いスロット（持ち物）にも、あとから絵を足せる', other.setSlot('itemR', '剣') && other.items().find((i) => i.slot === 'itemR')!.image.id === added);

  // 進む動きで髪が揺れる
  const run1 = asset.create({ play: 'idle', auto: { breath: 0, blink: 0, sway: 1 } }), run2 = asset.create({ play: 'idle', auto: { breath: 0, blink: 0, sway: 1 } });
  let peak = 0;
  for (let i = 0; i < 40; i++) {
    run1.moveTo(i < 5 ? 0 : (i - 5) * 4);
    run1.update(1 / 60); run2.update(1 / 60);
    const a = run1.items().find((x) => x.slot === 'hairBack'), b = run2.items().find((x) => x.slot === 'hairBack');
    if (a && b) peak = Math.max(peak, Math.abs(a.matrix[1] - b.matrix[1]));
  }
  check('moveTo: 進み始めると髪が遅れて付いてくる・行きすぎない', peak > 0.005 && peak < 0.6, peak.toFixed(3));
  const tele = asset.create({ play: 'idle', auto: { breath: 0, blink: 0, sway: 1 } }), calm = asset.create({ play: 'idle', auto: { breath: 0, blink: 0, sway: 1 } });
  for (let i = 0; i < 20; i++) { tele.moveTo(i < 10 ? 0 : 5000); tele.update(1 / 60); calm.update(1 / 60); }
  check('moveTo: 遠くへ飛んでも髪は暴れない', Math.abs(tele.items().find((x) => x.slot === 'hairBack')!.matrix[1] - calm.items().find((x) => x.slot === 'hairBack')!.matrix[1]) < 1e-9);

  const bad = (over: object): string => { try { new RigAsset({ ...asset.doc, ...over } as RigDoc); return ''; } catch (e) { return (e as Error).message; } };
  check('知らない形式・版・機能は、わけを言って断る', /ではありません/.test(bad({ format: 'x' })) && /version 1/.test(bad({ version: 2 })) && /新しい再生プログラム/.test(bad({ needs: ['mesh'] })));

  // 描く命令（偽の Canvas）
  const calls: string[] = [];
  const ctx = { globalAlpha: 0.5, save() {}, restore() {}, translate() {}, scale(x: number) { calls.push(`scale ${x}`); }, rotate() {}, transform() {}, drawImage(...v: unknown[]) { calls.push(`draw ${v.length}`); } };
  const dr = new RigAsset(asset.doc, asset.doc.pages.map(() => ({}))).create();
  dr.draw(ctx, 10, 20, { scale: 0.5, flipX: true });
  check('draw: 全部の絵を 1 回ずつ・左右反転は横の倍率を負に', calls[0] === 'scale -0.5' && calls.filter((x) => x === 'draw 9').length === dr.items().length);
  const p1 = dr.point('handR', { scale: 0.5 })!, p2 = dr.point('handR', { scale: 0.5, flipX: true })!;
  check('point: 反転すると左右が入れ替わる・足もとは原点', Math.abs(p1.x + p2.x) < 1e-9 && p1.y === p2.y && Math.abs(dr.point('root')!.x) < 0.01);
}

// 見直しで見つかった所
{
  const anims = [...presets(front, 'idle', 'walk', 'attack', 'wave', 'joy'),
    { ...presets(front, 'idle')[0], id: 'spin', name: '1 回転', loop: false, duration: 0.4, tracks: [{ bone: 'hip', prop: 'rot' as const, keys: [{ t: 0, v: 0 }, { t: 0.4, v: 360 }] }] }];
  const asset = new RigAsset(docOf(hero0, front, anims));
  const still = { auto: { breath: 0, blink: 0, sway: 0 } };
  const at = (h: ReturnType<typeof asset.create>, bone: string): number[] => { const p = h.point(bone)!; return [p.x, p.y]; };
  const far = (a: number[], b: number[]): number => Math.hypot(a[0] - b[0], a[1] - b[1]);
  const hair = (h: ReturnType<typeof asset.create>): number => { const m = h.items().find((x) => x.slot === 'hairBack')!.matrix; return Math.atan2(m[1], m[0]) * 180 / Math.PI; };

  const s = asset.create({ play: 'walk', auto: { breath: 0, blink: 0, sway: 1 } });
  for (let i = 0; i < 20; i++) { s.moveTo(i * 5); s.update(1 / 60); }
  const a0 = hair(s);
  s.setSlot('hairFront', null);
  const a1 = hair(s);
  s.speed = 0; s.update(1 / 60);
  check('揺れ: 着せ替えた直後・止めている間も、髪の角度は変わらない', Math.abs(a0 - a1) < 1e-9 && Math.abs(a0 - hair(s)) < 1e-9 && Math.abs(a0) > 2, `${a0.toFixed(2)} 度`);

  const o = asset.create({ ...still, play: 'idle' });
  o.play('wave', { layer: 1, fade: 0 });
  for (let i = 0; i < 20; i++) o.update(1 / 60);
  let p = at(o, 'handR'), jump = 0;
  const go = (n: number): void => { for (let i = 0; i < n; i++) { o.update(1 / 240); const q = at(o, 'handR'); jump = Math.max(jump, far(p, q)); p = q; } };
  o.play('joy', { layer: 1, fade: 0.2 }); jump = Math.max(jump, far(p, at(o, 'handR'))); go(20);
  o.play('wave', { layer: 1, fade: 0.2 }); jump = Math.max(jump, far(p, at(o, 'handR'))); go(60);
  o.stop(1); go(10);
  o.play('wave', { layer: 1 }); go(60);
  o.stop(1); go(60);
  check('重ねる: 重ねた動きを替えても・外す途中で掛け直しても飛ばない（1/240 秒ごと）', jump < 25 && o.playing(1) === null, `1 コマで最大 ${jump.toFixed(1)} px`);

  const sp = asset.create({ ...still, play: 'spin' });
  sp.play('spin', { then: 'idle', restart: true, fade: 0 });
  let worst = 0;
  for (let i = 0; i < 90; i++) { sp.update(1 / 60); if (sp.playing() === 'idle') { const m = sp.items().find((x) => x.slot === 'body')!.matrix; worst = Math.max(worst, Math.abs(Math.atan2(m[1], m[0]) * 180 / Math.PI)); } }
  check('混ぜる: 1 回転して終わった動きのあと、逆に回って戻らない', worst < 5, `${worst.toFixed(1)} 度`);

  const log: string[] = [];
  const e = asset.create({ ...still, play: 'walk' });
  e.on('event', (x) => { log.push(x.name!); if (x.motion === 'walk') e.play('idle', { fade: 0 }); });
  e.on('loop', (x) => log.push(`loop ${x.motion}`));
  e.update(1.5);
  check('合図: 受けた所で動きを替えたら、前の動きの残りは来ない', log.join() === 'step', log.join());
  e.seek(NaN); e.update(0.01);
  check('seek: 数でない時刻は無視する', Number.isFinite(e.time()) && e.items().every((x) => x.matrix.every(Number.isFinite)));
  e.speed = -1;
  for (let i = 0; i < 200; i++) e.update(0.05);
  check('速さが負でも壊れない', e.items().every((x) => x.matrix.every(Number.isFinite)) && e.time() >= 0);

  const b1 = new RigAsset(asset.doc), b2 = new RigAsset(asset.doc);
  const added = b1.addImage('itemR', { image: { width: 4, height: 4 }, x: 0, y: 0 });
  check('addImage: 同じ中身から作った別の物に影響しない・ページの番号がぶつからない', b2.variants('itemR').length === 0 && b1.image(added)!.page === asset.doc.pages.length);

  // 目の骨に付けた、目のスロットでない絵もまばたきでつぶれる（編集画面と同じ）
  const noEye = { ...hero0, slots: Object.fromEntries(Object.entries(hero0.slots).filter(([k]) => k !== 'eyeL')) };
  check('まばたき: 目のスロットに絵が無くても、骨はつぶす', docOf(noEye, front, presets(front, 'idle')).auto.eyes.length === 2);
}
{
  // 色違いの閉じ目: 対を持つスキンを入れない書き出しでも、正しい色
  const eye = hero0.slots.eyeL, shut = eye.variants.find((v) => /閉じ/.test(v.name))!, open = eye.variants[0];
  const red = { ...open, id: 'rO', name: '目 赤' }, redShut = { ...shut, id: 'rC', name: '閉じ目 赤' };
  const c: RigCharacter = { ...hero0, slots: { ...hero0.slots, eyeL: { variants: [...eye.variants, red, redShut], active: 0 } }, skins: [
    { id: 'k0', name: '基本', pick: { eyeL: open.id } }, { id: 'k1', name: '赤', pick: { eyeL: 'rO' }, alts: { eyeL: ['rC'] } }, { id: 'k2', name: '赤 2', pick: { eyeL: 'rO' } }] };
  const l = collectLook(c, front, { skinIds: ['k0', 'k2'] });
  check('絵: 閉じ目の対は、選ばなかったスキンからも引く', JSON.stringify(l.skins[1].alts?.eyeL) === '["rC"]' && l.skins[0].alts === undefined);
}
{
  const crlf = await runGame({ ...JOB, kind: 'web', animIds: ['idle'] }, hero0, front, presets(front, 'idle'), png, { ...GAME, player: GAME.player.replace(/\n/g, '\r\n') });
  const box: { window: { AmRig?: unknown } } = { window: {} };
  runInNewContext(dec.decode(find(crlf, /player\.global\.js$/).data), box);
  check('web: 改行が CRLF の再生プログラムでも壊れない', box.window.AmRig !== undefined);
  const cut = await runGame({ ...JOB, kind: 'web', animIds: ['idle'] }, { ...hero0, name: `${'あ'.repeat(5)}\ud83d. ` }, front, presets(front, 'idle'), png, GAME);
  const d = json<RigDoc>(cut, /amrig\.json$/);
  check('名前: 切れた絵文字と末尾の「.」・空白を直す・JSON の名前 = ファイルの名前', cut.some((f) => f.name === d.pages[0].image) && encodeURIComponent(d.pages[0].image).length > 0 && !/[. ]$/.test(d.pages[0].image.replace(/\.png$/, '')));
  const own = motionFromUnknown({ ...presets(front, 'walk')[0], id: 'user-1', events: [{ t: 0.5, name: ' 剣 ' }, { t: 99, name: 'x' }, { t: 'a', name: 'y' }, null] });
  check('合図: 自分の動きの合図は、保存と読み込みで残る（読めない物だけ落とす）', JSON.stringify(own.events) === '[{"t":0.5,"name":"剣"}]');
  const end = motionEvents(hero0, front, { ...presets(front, 'walk')[0], duration: 2 / 3, events: [{ t: 2 / 3, name: 'fin' }] });
  check('合図: 終わりちょうどの合図は、書き出す長さの中に収まる', end[0].t <= 0.66667);
  const notes: string[] = [];
  await runGame({ ...JOB, kind: 'dragonbones', scale: 0.25, animIds: ['idle'] }, { ...hero0, deform: { enabled: true } } as RigCharacter, front, presets(front, 'idle'), png, GAME, { onNote: (x) => notes.push(x) });
  check('なめらかな変形のあるキャラクターは、入らないことを知らせる', notes.length === 1);
  const big = { ...hero0, slots: { ...hero0.slots, body: { ...hero0.slots.body, variants: Array.from({ length: 40 }, (_, i) => ({ id: `B${i}`, name: `b${i}`, x: 0, y: 0, image: { width: 1800, height: 2000, data: new Uint8ClampedArray(0) } })) } } };
  const m = measureGame({ ...JOB, kind: 'web', animIds: ['idle'] }, big as RigCharacter, front, presets(front, 'idle'));
  check('大きすぎる: 絵の合計が上限を超えたら、描く前に断る', m.tooBig);
}

// ---- 5. 合図 ---------------------------------------------------------------------------------------
{
  const c = buildMannequin(front), cs = buildMannequin(side);
  const ev = (id: string, t: RigTemplate, ch: RigCharacter): string => motionEvents(ch, t, presets(t, id)[0]).map((e) => `${e.name}@${e.t.toFixed(2)}`).join(' ');
  check('合図: 待機には無い・歩きは足音 2 回・ジャンプは着地・攻撃は振り抜き', ev('idle', front, c) === '' && (ev('walk', front, c).match(/step/g) ?? []).length === 2 && (ev('jump', front, c).match(/land/g) ?? []).length === 1 && /hit@0\.(2|3)/.test(ev('attack', front, c)),
    PRESET_ANIMATIONS.filter((a) => fits(a, front)).map((a) => a.id).map((x) => `${x}: ${ev(x, front, c) || 'なし'}`).join(' / '));
  check('合図: 横向きの歩き・走りも足音 2 回', ['side-walk', 'side-run'].every((x) => (ev(x, side, cs).match(/step/g) ?? []).length === 2), PRESET_ANIMATIONS.filter((a) => fits(a, side)).map((a) => a.id).map((x) => `${x}: ${ev(x, side, cs) || 'なし'}`).join(' / '));
  const own = { ...presets(front, 'walk')[0], events: [{ t: 0.4, name: '効果音' }, { t: 9, name: '外' }] };
  check('合図: 自分で付けた物があれば、それだけ（長さの外は落とす）', JSON.stringify(motionEvents(c, front, own)) === '[{"t":0.4,"name":"効果音"}]');
}

// ---- 6. DragonBones --------------------------------------------------------------------------------
// 相手の読み方（DragonBonesJS 5.7 の ObjectDataParser・Bone・Slot）を、ここに小さく書き直して確かめる。
interface DbFrame { duration: number; tweenEasing?: number; rotate?: number; x?: number; y?: number; value?: unknown; zOrder?: number[]; events?: { name: string }[] }
interface DbArmature {
  name: string; frameRate: number;
  bone: { name: string; parent?: string; transform: { x: number; y: number; skX?: number; skY?: number } }[];
  slot: { name: string; parent: string }[];
  skin: { name: string; slot: { name: string; display: ({ type: string; name: string; transform: { x: number; y: number } } | null)[] }[] }[];
  animation: { name: string; duration: number; playTimes: number; frame?: DbFrame[]; zOrder?: { frame: DbFrame[] }; bone: { name: string; translateFrame?: DbFrame[]; rotateFrame?: DbFrame[]; scaleFrame?: DbFrame[] }[]; slot: { name: string; displayFrame?: DbFrame[]; colorFrame?: DbFrame[] }[] }[];
  defaultActions: { gotoAndPlay: string }[];
}
interface DbTex { name: string; imagePath: string; width: number; height: number; scale?: number; SubTexture: { name: string; x: number; y: number; width: number; height: number }[] }
function dbKey(frames: DbFrame[], at: number): { a: DbFrame; b: DbFrame; u: number } {
  let start = 0;
  for (let i = 0; i < frames.length; i++) {
    const f = frames[i];
    if (i === frames.length - 1 || at < start + f.duration) return { a: f, b: frames[i + 1] ?? f, u: f.tweenEasing === 0 && f.duration > 0 ? (at - start) / f.duration : 0 };
    start += f.duration;
  }
  throw new Error('no frame');
}
const wrap = (d: number): number => { let r = d % 360; if (r > 180) r -= 360; if (r <= -180) r += 360; return r; };
type M6 = [number, number, number, number, number, number];
const concat = (p: M6, m: M6): M6 => [p[0] * m[0] + p[2] * m[1], p[1] * m[0] + p[3] * m[1], p[0] * m[2] + p[2] * m[3], p[1] * m[2] + p[3] * m[3], p[0] * m[4] + p[2] * m[5] + p[4], p[1] * m[4] + p[3] * m[5] + p[5]];
/** そのコマで出る絵: スロットの並び・表示・行列（絵の左上が原点）・大きさ。 */
function dbPose(arm: DbArmature, tex: DbTex[], anim: string, at: number, skinName = 'default'): { slot: string; tex: string; m: M6; w: number; h: number; alpha: number }[] {
  const an = arm.animation.find((x) => x.name === anim)!;
  const world = new Map<string, M6>();
  for (const b of arm.bone) {
    const tl = an.bone.find((x) => x.name === b.name);
    let x = b.transform.x, y = b.transform.y, r = b.transform.skY ?? 0, sx = 1, sy = 1;
    if (tl?.translateFrame) { const k = dbKey(tl.translateFrame, at); x += k.a.x! + (k.b.x! - k.a.x!) * k.u; y += k.a.y! + (k.b.y! - k.a.y!) * k.u; }
    if (tl?.rotateFrame) { const k = dbKey(tl.rotateFrame, at); r += k.a.rotate! + wrap(k.b.rotate! - k.a.rotate!) * k.u; }
    if (tl?.scaleFrame) { const k = dbKey(tl.scaleFrame, at); sx = k.a.x! + (k.b.x! - k.a.x!) * k.u; sy = k.a.y! + (k.b.y! - k.a.y!) * k.u; }
    const c = Math.cos((r * Math.PI) / 180), s = Math.sin((r * Math.PI) / 180);
    const local: M6 = [c * sx, s * sx, -s * sy, c * sy, x, y];
    world.set(b.name, b.parent ? concat(world.get(b.parent)!, local) : local);
  }
  // 重なり順（_parseZOrderFrame と同じ手順）
  let order = arm.slot.map((_, i) => i);
  const raw = an.zOrder ? dbKey(an.zOrder.frame, at).a.zOrder! : [];
  if (raw.length) {
    const n = arm.slot.length, z = new Array<number>(n).fill(-1), un: number[] = [];
    let o = 0;
    for (let i = 0; i < raw.length; i += 2) { while (o !== raw[i]) un.push(o++); z[o + raw[i + 1]] = o++; }
    while (o < n) un.push(o++);
    for (let i = n - 1; i >= 0; i--) if (z[i] === -1) z[i] = un.pop()!;
    order = z;
  }
  const out: ReturnType<typeof dbPose> = [];
  for (const i of order) {
    const sl = arm.slot[i], tl = an.slot.find((x) => x.name === sl.name);
    const idx = tl?.displayFrame ? (dbKey(tl.displayFrame, at).a.value as number) : 0;
    const from = arm.skin.find((k) => k.name === skinName)!.slot.find((x) => x.name === sl.name) ?? arm.skin[0].slot.find((x) => x.name === sl.name)!;
    const d = from.display[idx];
    let alpha = 1;
    if (tl?.colorFrame) { const k = dbKey(tl.colorFrame, at); const v = (f: DbFrame): number => (f.value as { aM: number }).aM; alpha = (v(k.a) + (v(k.b) - v(k.a)) * k.u) / 100; }
    if (!d || alpha <= 0) continue;
    const page = tex.find((t) => t.SubTexture.some((q) => q.name === d.name))!;
    const sub = page.SubTexture.find((q) => q.name === d.name)!, k = 1 / (page.scale ?? 1);
    const w = sub.width * k, h = sub.height * k;
    out.push({ slot: sl.name, tex: d.name, w, h, alpha, m: concat(world.get(sl.parent)!, [1, 0, 0, 1, d.transform.x - w / 2, d.transform.y - h / 2]) });
  }
  return out;
}
for (const [t, c, ids, scale] of [
  [front, hero0, ['idle', 'walk', 'attack', 'down', 'cry', 'cast'], 1],
  [side, { ...buildMannequin(side), name: 'side' }, ['side-walk', 'side-attack', 'side-down'], 0.5],
] as [RigTemplate, RigCharacter, string[], number][]) {
  const anims = PRESET_ANIMATIONS.filter((a) => fits(a, t) && ids.includes(a.id));
  const files = await run(c, t, anims, { kind: 'dragonbones', scale });
  const root = json<{ version: string; compatibleVersion: string; name: string; armature: DbArmature[] }>(files, /_ske\.json$/);
  const arm = root.armature[0];
  const tex = files.filter((f) => /_tex(_\d+)?\.json$/.test(f.name)).map((f) => JSON.parse(dec.decode(f.data)) as DbTex);
  let worst = 0, zs = 0, frames = 0, wrong = '';
  for (const a of anims) {
    const poses = bakeFrames(c, t, a, 30, JOB.auto);
    poses.forEach((p, i) => {
      const s = solve(c, t, p), got = dbPose(arm, tex, a.id, i);
      frames++;
      if (got.length !== s.items.length || got.some((g, k) => g.slot !== s.items[k].slot)) { wrong ||= `${a.id} ${i}`; return; }
      if (p.slots && Object.values(p.slots).some((q) => q.z)) zs++;
      const o = c.joints.root, e = 1 / scale;
      got.forEach((g, k) => {
        const at = s.items[k].attachment, m = s.items[k].m;
        // 絵の左上（縁の 1 画素の内側）と、左から 100 画素の点が、編集画面の同じ点に来る
        for (const [dx, dy] of [[0, 0], [100, 0], [0, 100]]) {
          const px = m[0] * (at.x + dx) + m[2] * (at.y + dy) + m[4] - o.x, py = m[1] * (at.x + dx) + m[3] * (at.y + dy) + m[5] - o.y;
          const qx = g.m[0] * (e + dx) + g.m[2] * (e + dy) + g.m[4], qy = g.m[1] * (e + dx) + g.m[3] * (e + dy) + g.m[5];
          worst = Math.max(worst, Math.hypot(px - qx, py - qy));
        }
      });
    });
  }
  check(`DragonBones（${t.id}・${scale * 100}%）: 全部のコマで、絵の並びと位置が編集画面と同じ`, !wrong && worst < 1.2, `${frames} コマ・最大のずれ ${worst.toFixed(3)} px・重なり順の切り替え ${zs} コマ ${wrong}`);
  check(`DragonBones（${t.id}）: 版・名前のそろい・最初の動き・回転のキーの差は 180 度未満`, root.version === '5.5' && root.compatibleVersion === '5.5' && tex.every((x) => x.name === root.name) && arm.defaultActions[0].gotoAndPlay === anims[0].id
    && arm.animation.every((a) => a.bone.every((b) => (b.rotateFrame ?? []).every((f, i, l) => i === 0 || Math.abs(f.rotate! - l[i - 1].rotate!) < 180))));
  check(`DragonBones（${t.id}）: どの列も長さが動きの長さと同じ`, arm.animation.every((a) => [...a.bone.flatMap((b) => [b.translateFrame, b.rotateFrame, b.scaleFrame]), ...a.slot.flatMap((s) => [s.displayFrame, s.colorFrame])]
    .every((l) => !l || l.length === 1 || l.slice(0, -1).reduce((n, f) => n + f.duration, 0) <= a.duration)));
  if (t === front) {
    const anim = bakeFrames(applySkin(c, c.skins[1].id), t, anims[0], 30, JOB.auto);
    const s = solve(applySkin(c, c.skins[1].id), t, anim[0]);
    const got = dbPose(arm, tex, anims[0].id, 0, c.skins[1].name);
    check('DragonBones: スキンを替えた絵の並びも同じ', got.length === s.items.length && got.every((g, i) => g.slot === s.items[i].slot && g.tex === `${s.items[i].slot}_${s.items[i].attachment.name}`));
    check('DragonBones: 合図が入る', arm.animation.find((a) => a.name === 'attack')!.frame!.some((f) => f.events?.[0].name === 'hit'));
  }
}
{
  const rows = Array.from({ length: 61 }, (_, i) => [i <= 30 ? i * 12 : 360 - (i - 30) * 2]);
  const ks = thinKeys(rows, 0.1, 150);
  check('間引き: 直線は端だけ・差が大きい所は割る', JSON.stringify(thinKeys(Array.from({ length: 20 }, (_, i) => [i]), 0.1)) === '[0,19]' && ks.every((k, i) => i === 0 || Math.abs(rows[k][0] - rows[ks[i - 1]][0]) <= 150) && ks.includes(30) && ks.length < 10);
}

// ---- 7. パーツ別シート -------------------------------------------------------------------------------
for (const [t, c, ids] of [[front, hero0, ['walk', 'cry', 'down']], [side, { ...buildMannequin(side), name: 'side' }, ['side-walk']]] as [RigTemplate, RigCharacter, string[]][]) {
  const anims = presets(t, ...ids);
  const files = await run(c, t, anims, { kind: 'parts', fps: 8, scale: 0.5 });
  const doc = json<PartsDoc>(files, /\.parts\.json$/);
  const images: Record<string, RGBAImage> = {};
  for (const f of files) if (/\.png$/.test(f.name)) images[f.name] = await png.decode(f.data);
  const m = measureGame({ ...JOB, kind: 'parts', fps: 8, scale: 0.5, animIds: anims.map((a) => a.id) }, c, t, anims);
  check(`パーツ（${t.id}）: 見積もり = 実際`, m.files === files.length && m.sheets.every((s) => images[s.name]?.width === s.w && images[s.name].height === s.h), `${m.sheets.length} 枚・${m.frames} コマ`);
  // 重ねた絵 = 1 枚で描いた絵
  const poses = anims.flatMap((a) => bakeFrames(c, t, a, 8, JOB.auto));
  const root = c.joints.root;
  let worst = 0, sum = 0, n = 0;
  poses.forEach((p, f) => {
    if (f % 5) return;
    const x0 = Math.min(...doc.slots.map((s) => s.x)), y0 = Math.min(...doc.slots.map((s) => s.y));
    const W = Math.max(...doc.slots.map((s) => s.x + s.w)) - x0, H = Math.max(...doc.slots.map((s) => s.y + s.h)) - y0;
    const acc = new Float64Array(W * H * 4);
    const seq = doc.order.find((r) => f >= r.from && f <= r.to)?.slots ?? doc.slots.map((_, i) => i);
    for (const i of seq) {
      const s = doc.slots[i];
      if (s.use < 0) continue;
      const im = images[s.variants[s.use].image], ox = (f % s.cols) * s.w, oy = Math.floor(f / s.cols) * s.h;
      for (let y = 0; y < s.h; y++) for (let x = 0; x < s.w; x++) {
        const q = ((oy + y) * im.width + ox + x) * 4, a = im.data[q + 3] / 255;
        if (a <= 0) continue;
        const o = ((s.y - y0 + y) * W + s.x - x0 + x) * 4;
        for (let k = 0; k < 3; k++) acc[o + k] = im.data[q + k] * a + acc[o + k] * (1 - a);
        acc[o + 3] = a + acc[o + 3] * (1 - a);
      }
    }
    const whole = renderFrame(solve(c, t, p).items, { x: root.x + x0 / 0.5, y: root.y + y0 / 0.5, w: W / 0.5, h: H / 0.5 }, { scale: 0.5 });
    for (let o = 0; o < acc.length; o += 4) {
      const wa = whole.data[o + 3] / 255;
      for (let k = 0; k < 3; k++) { const d = Math.abs(acc[o + k] - whole.data[o + k] * wa); worst = Math.max(worst, d); sum += d; n++; }
    }
  });
  check(`パーツ（${t.id}）: 重ねた絵 = 1 枚で描いた絵`, worst <= 4 && n > 0, `最大の差 ${worst.toFixed(1)} / 255・平均 ${(sum / n).toFixed(4)}`);
  if (t === front) {
    const hair = doc.slots.find((s) => s.id === 'hairFront')!;
    check('パーツ: 替えの絵は同じ大きさ・同じ並び。閉じ目は一覧に出さない', hair.variants.length === c.slots.hairFront.variants.length && new Set(hair.variants.map((v) => `${images[v.image].width}x${images[v.image].height}`)).size === 1 && doc.slots.find((s) => s.id === 'eyeL')!.variants.length === 1);
    const asset = new PartsAsset(doc, images);
    const h = asset.create();
    const seen: string[] = [];
    h.on('event', (e) => seen.push(e.name!));
    h.on('loop', () => seen.push('loop'));
    for (let i = 0; i < 60; i++) h.update(1 / 60);
    check('パーツの再生: コマが進む・足音・1 周', h.playing() === 'walk' && h.frame() >= doc.motions[0].from && h.frame() <= doc.motions[0].to && seen.filter((x) => x === 'step').length >= 2 && seen.includes('loop'), seen.join());
    h.play('down');
    for (let i = 0; i < 240; i++) h.update(1 / 60);
    check('パーツの再生: 1 回きりは最後のコマで止まる', h.frame() === doc.motions[2].to);
    let drawn = 0;
    h.draw({ save() {}, restore() {}, translate() {}, scale() {}, drawImage() { drawn++; } }, 0, 0);
    check('パーツの再生: 出しているスロットを全部描く・スキンと絵を替えられる', drawn === doc.slots.filter((s) => s.use >= 0).length && h.setSkin(c.skins[1].name) && h.setSlot('hairFront', hair.variants[1].name) && !h.setSlot('hairFront', '無い') && h.files().includes(hair.variants[1].image));
  }
}

// ---- 8. 詰め方 ---------------------------------------------------------------------------------------
{
  let s = 7;
  const rand = (): number => { s = (s * 16807) % 2147483647; return s / 2147483647; };
  let ok = true, fillRate = 1;
  for (let k = 0; k < 30; k++) {
    const rects = Array.from({ length: 1 + Math.floor(rand() * 60) }, () => ({ w: 1 + Math.floor(rand() * 200), h: 1 + Math.floor(rand() * 260) }));
    const l = packAtlas(rects, 512, 2)!;
    rects.forEach((r, i) => {
      const p = l.places[i], pg = l.pages[p.page];
      if (p.x < 0 || p.y < 0 || p.x + r.w > pg.w || p.y + r.h > pg.h || pg.w > 512 || pg.h > 512) ok = false;
      rects.forEach((q, j) => {
        const o = l.places[j];
        if (j > i && o.page === p.page && p.x < o.x + q.w + 2 && o.x < p.x + r.w + 2 && p.y < o.y + q.h + 2 && o.y < p.y + r.h + 2) ok = false;
      });
    });
    if (rects.length > 8 && l.pages.length === 1) fillRate = Math.min(fillRate, rects.reduce((n, r) => n + r.w * r.h, 0) / (l.pages[0].w * l.pages[0].h));
  }
  check('詰め方: 重ならない・2 画素あく・枠に入る（ばらばらの 30 組）', ok, `埋まり具合の最低 ${(fillRate * 100).toFixed(0)}%`);
  check('詰め方: 大きすぎる絵は null・空なら 0 枚', packAtlas([{ w: 513, h: 1 }], 512) === null && packAtlas([], 512)!.pages.length === 0);
}

console.log(`\n${passes} 件 PASS・${failures} 件 FAIL`);
if (failures) process.exit(1);
