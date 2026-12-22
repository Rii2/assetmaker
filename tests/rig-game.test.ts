// Run with: node --experimental-strip-types --no-warnings tests/rig-game.test.ts
// ゲーム向けの書き出し（web・dragonbones・parts）の試験。契約は docs/assetmaker/game-contract.md。依存なしで走る。
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { packAtlas } from '../src/rig/export/atlas.ts';
import { collectLook, planAtlas } from '../src/rig/export/look.ts';
import { buildWebDoc, motionEvents, webJson } from '../src/rig/export/web.ts';
import { addSkin, addVariant, applySkin, setActive } from '../src/rig/character.ts';
import { bakeFrames, createAuto, stepAuto } from '../src/rig/auto.ts';
import { sampleAnimation } from '../src/rig/anim.ts';
import { solve } from '../src/rig/skeleton.ts';
import { buildMannequin } from '../src/rig/mannequin.ts';
import { BUILTIN_TEMPLATES } from '../src/rig/templates.ts';
import { PRESET_ANIMATIONS } from '../src/rig/presets/index.ts';
import { RIG_EXPORT_DEFAULT } from '../src/rig/types.ts';
import type { RigAnimation, RigCharacter, RigExportJob, RigTemplate, SolvedPose } from '../src/rig/types.ts';
import { RigAsset } from '../src/rig/web/amrig-player.js';
import type { RigDoc, RigItem } from '../src/rig/web/amrig-player.js';

let passes = 0;
let failures = 0;
function check(name: string, ok: boolean, detail = ''): void {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
  if (ok) passes++; else failures++;
}
const OUT = 'tests/out/rig-game';
mkdirSync(OUT, { recursive: true });

const JOB: RigExportJob = { ...RIG_EXPORT_DEFAULT, kind: 'web', allVariants: true };
const fits = (a: RigAnimation, t: RigTemplate): boolean => a.family === t.family && a.views.includes(t.view);
function docOf(c: RigCharacter, t: RigTemplate, anims: readonly RigAnimation[], job: RigExportJob = JOB): RigDoc {
  const look = collectLook(c, t, job);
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
    for (const a of anims) {
      const hero = asset.create({ play: a.id });
      const auto = createAuto(1);
      let time = 0;
      // 1 コマの長さが揃わない再生（60fps・30fps・飛び）
      const steps = [0.016, 0.017, 0.033, 0.016, 0.05, 0.016, 0.008, 0.1];
      for (let i = 0; time < Math.max(a.duration * 1.6, 3.4); i++) {
        const dt = steps[i % steps.length];
        time += dt;
        hero.update(dt);
        const s = solve(c, t, stepAuto(auto, c, t, sampleAnimation(a, time), dt, JOB.auto));
        const g = gap(hero.items(), s);
        cases++;
        if (g > worst) { worst = g; worstAt = `${t.id}/${a.id} ${time.toFixed(3)} 秒`; }
      }
    }
  }
  check('全部の素体 × 全部のプリセットで、編集画面と同じ絵になる（自動の動き・接地こみ）', worst < 0.15 && cases > 1000, `${cases} コマ・最大のずれ ${worst.toFixed(4)} px（${worstAt}）`);
}
console.log(`\n${passes} 件 PASS・${failures} 件 FAIL`);
if (failures) process.exit(1);
void [readFileSync, writeFileSync, runInNewContext, packAtlas, motionEvents, addSkin, addVariant, applySkin, setActive, bakeFrames];
