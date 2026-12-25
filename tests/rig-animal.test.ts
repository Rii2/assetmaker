// Run with: node --experimental-strip-types --no-warnings tests/rig-animal.test.ts
// 獣人・斜め・四足の素体と、後から足した動きの試験（約束は docs/assetmaker/animal-contract.md）。確認用の PNG は tests/out/rig-animal/ へ。
import { mkdirSync } from 'node:fs';
import sharp from 'sharp';
import type { RGBAImage } from '../src/core/types.ts';
import { bakeFrames } from '../src/rig/auto.ts';
import { sampleAnimation, validateAnimation } from '../src/rig/anim.ts';
import { addVariants, buildCharacter, matchSlotName } from '../src/rig/assign.ts';
import { addCustomSlot, addVariant } from '../src/rig/character.ts';
import { allSlots, completeJoints, drawSlots, familyOf, isAnimal, motionFits, slotLabel, slotZ, usedBones } from '../src/rig/family.ts';
import { templateBox } from '../src/rig/fit.ts';
import { lipSyncMotion, mouthReadiness } from '../src/rig/lipsync.ts';
import { widenLimits, limitsFor } from '../src/rig/limits.ts';
import { buildMannequin, guideImage } from '../src/rig/mannequin.ts';
import { applyMat } from '../src/rig/math.ts';
import { mirrorPose } from '../src/rig/pose-edit.ts';
import { packCharacter, templateFromCharacter, unpackCharacter, parseTemplate, serializeTemplate } from '../src/rig/package.ts';
import { PRESET_ANIMATIONS, animationsFor } from '../src/rig/presets/index.ts';
import { POSE_LIBRARY } from '../src/rig/presets/poses.ts';
import { buildRigPsd } from '../src/rig/psd-out.ts';
import { itemsBounds, renderFrame } from '../src/rig/raster.ts';
import { applyGround, lowestPoint, solve } from '../src/rig/skeleton.ts';
import { sourceFromPsd } from '../src/rig/source.ts';
import { splitLimbs } from '../src/rig/split.ts';
import { createRigStore } from '../src/rig/store.ts';
import { BUILTIN_TEMPLATES } from '../src/rig/templates.ts';
import { targetGroups } from '../src/rig/ui-bones-model.ts';
import { HUMANOID_BONES, HUMANOID_SLOTS } from '../src/rig/types.ts';
import type { DrawItem, RigAnimation, RigCharacter, RigSource, RigSourceLayer, RigTemplate, Vec2 } from '../src/rig/types.ts';

let passes = 0; let failures = 0;
function check(name: string, ok: boolean, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
  if (ok) passes++; else failures++;
}
const OUT = 'tests/out/rig-animal';
mkdirSync(OUT, { recursive: true });
const byId = (id: string): RigTemplate => BUILTIN_TEMPLATES.find((t) => t.id === id)!;
const anim = (id: string): RigAnimation => PRESET_ANIMATIONS.find((a) => a.id === id)!;
/** 斜めの一覧でだけ同じ id の動きと替わる形（手を見せる動き。animationsFor が出す）と、それも入れた組み込みの動き全部。 */
const QUARTER_FORMS = animationsFor('quarter').filter((a) => !PRESET_ANIMATIONS.includes(a));
const ALL_ANIMATIONS = [...PRESET_ANIMATIONS, ...QUARTER_FORMS];
const puppets = new Map<string, RigCharacter>(BUILTIN_TEMPLATES.map((t) => [t.id, buildMannequin(t)]));
const NO_AUTO = { breath: 0, blink: 0, sway: 0 };
const unit = (t: RigTemplate): number => Math.hypot(t.joints.neck.x - t.joints.hip.x, t.joints.neck.y - t.joints.hip.y);

// ---- 素体 ----
{
  check('素体は 11 種・id が重ならない', BUILTIN_TEMPLATES.length === 11 && new Set(BUILTIN_TEMPLATES.map((t) => t.id)).size === 11);
  check('素体: 全部の骨の関節を持ち、キャンバスの中にある', BUILTIN_TEMPLATES.every((t) => HUMANOID_BONES.every((b) => { const j = t.joints[b.id]; return !!j && j.x >= 0 && j.x <= t.width && j.y >= 0 && j.y <= t.height; })));
  check('素体: 四足と獣人は isAnimal・人は違う', BUILTIN_TEMPLATES.every((t) => isAnimal(t) === /^(beast|quad-)/.test(t.id)));
  const bad: string[] = [];
  for (const t of BUILTIN_TEMPLATES) {
    const c = puppets.get(t.id)!;
    const need = t.family === 'quadruped' ? ['head', 'body', 'hips', 'neck', 'muzzle', 'jaw', 'tail', 'tailMid', 'tailTip', 'animalEarL', 'animalEarR', 'armUpperL', 'handR', 'legUpperL', 'footR']
      : isAnimal(t) ? ['head', 'body', 'muzzle', 'jaw', 'tail', 'tailMid', 'tailTip', 'animalEarL', 'animalEarR', 'armUpperL', 'handR', 'footL'] : ['head', 'body', 'armUpperL', 'footR'];
    for (const s of need) if (!c.slots[s]?.variants.length) bad.push(`${t.id} ${s}`);
    const draw = new Set(drawSlots(t).map((d) => d.id));
    for (const s of Object.keys(c.slots)) if (!draw.has(s)) bad.push(`${t.id} 余分 ${s}`);
    if (c.family !== t.family || c.view !== t.view) bad.push(`${t.id} family/view`);
    const g = guideImage(t);
    if (g.width !== t.width || g.height !== t.height) bad.push(`${t.id} guide`);
  }
  check('人形: 体つきに合うスロットだけに絵がある・下敷きが作れる', bad.length === 0, bad.join(', '));
  check('人の素体の並びと z は前のまま（動物のスロットを足しても、前からのスロットの z は 10 刻み）', HUMANOID_SLOTS.filter((s) => s.z % 10 === 0).every((s, i) => s.z === (i + 1) * 10));
  const side = byId('beast-side'); const c = puppets.get('beast-side')!;
  check('獣人・横向き: 奥の腕は胴の後ろ・手前の腕は前', slotZ(c, side, 'armUpperL') < slotZ(c, side, 'body') && slotZ(c, side, 'armUpperR') > slotZ(c, side, 'body'));
  const q = byId('quarter-standard'); const cq = puppets.get('quarter-standard')!;
  check('斜め: 奥（右）の腕は胴の後ろ・手前（左）は前', slotZ(cq, q, 'armUpperR') < slotZ(cq, q, 'body') && slotZ(cq, q, 'armUpperL') > slotZ(cq, q, 'body'));
}

// ---- 動きの数と共有 ----
{
  const n = (t: string) => animationsFor(byId(t).view, byId(t).family);
  check('動き: 正面・斜め・横向き・四足のどれにも 20 種以上', ['front-standard', 'quarter-standard', 'side-standard', 'quad-standard'].every((t) => n(t).length >= 20), ['front-standard', 'quarter-standard', 'side-standard', 'quad-standard'].map((t) => `${t} ${n(t).length}`).join('・'));
  check('動き: 人と獣人で同じ物が使える（骨格の型と向きが同じ）', n('front-standard').map((a) => a.id).join() === n('beast-front').map((a) => a.id).join() && n('side-standard').map((a) => a.id).join() === n('beast-side').map((a) => a.id).join());
  check('動き: 正面の物は、歩き・走りを除いて斜めでも使える', n('front-standard').filter((a) => !n('quarter-standard').some((q) => q.id === a.id)).map((a) => a.id).join() === 'walk,run');
  check('動き: 斜めで形が替わるのは、手を見せる 7 つとしゃがみだけ・ほかの向きは元の物のまま', QUARTER_FORMS.map((a) => a.id).join() === 'jump,attack,joy,wave,crouch,cast,shrug,victory' && ['front-standard', 'side-standard', 'quad-standard'].every((t) => n(t).every((a) => PRESET_ANIMATIONS.includes(a))), QUARTER_FORMS.map((a) => a.id).join());
  // 替わるのは腕の角度と、前腕・手の描く順だけ（id・名前・長さ・繰り返し・組・向き・ほかの骨と絵は、元と 1 つも違わない）。肩をすくめるは、奥の手と持ち物の描く順だけ。しゃがみは、脚と腰の高さだけ（腕も描く順も元のまま）
  const turned = (a: RigAnimation): RegExp => (a.id === 'crouch' ? /^$/ : a.id === 'shrug' ? /^(hand|item)R$/ : /^(armLower|hand)[LR]$/);
  const moved = (a: RigAnimation, x: RigAnimation['tracks'][number]): boolean => (a.id === 'crouch' ? /^((legUpper|legLower|foot)[LR]|hip)$/.test(x.bone) : /^arm(Upper|Lower)[LR]$/.test(x.bone) && x.prop === 'rot');
  const but = (a: RigAnimation): string => JSON.stringify(Object.entries({ ...a, tracks: a.tracks.filter((x) => !moved(a, x)), slotTracks: (a.slotTracks ?? []).filter((s) => !turned(a).test(s.slot)) }).sort(([x], [y]) => (x < y ? -1 : 1)));
  const rows = (a: RigAnimation): string => a.tracks.filter((x) => a.id !== 'crouch' || !moved(a, x)).map((x) => `${x.bone}.${x.prop}`).sort().join();
  check('斜めのしゃがみ: 太ももとすねを縮めない（角度と腰の高さだけ）', QUARTER_FORMS.find((a) => a.id === 'crouch')!.tracks.filter((x) => /^(leg|foot|hip)/.test(x.bone)).every((x) => x.prop === 'rot' || (x.bone === 'hip' && x.prop === 'ty')));
  check('斜めの形: 腕の角度と前腕・手の描く順（しゃがみは脚と腰）のほかは、同じ id の元の動きと同じ', QUARTER_FORMS.every((a) => but(a) === but(anim(a.id)) && rows(a) === rows(anim(a.id))), QUARTER_FORMS.filter((a) => but(a) !== but(anim(a.id)) || rows(a) !== rows(anim(a.id))).map((a) => a.id).join());
  check('動き: 四足の動きは人に出ない・人の動きは四足に出ない', n('quad-standard').every((a) => a.family === 'quadruped') && n('side-standard').every((a) => a.family === 'humanoid'));
  check('動き: 待機が先頭', n('quad-standard')[0].id === 'quad-idle' && n('quarter-standard')[0].id === 'idle');
  check('自分の動き: 正面で作った物は斜めでも使える・逆は不可・四足と人は混ざらない', motionFits({ family: 'humanoid', views: ['front'], builtin: false }, 'quarter') && !motionFits({ family: 'humanoid', views: ['quarter'], builtin: false }, 'front') && !motionFits({ family: 'humanoid', views: ['side'], builtin: false }, 'side', 'quadruped'));
  check('動き: 検査が全部空', ALL_ANIMATIONS.every((a) => validateAnimation(a).length === 0));
  const names = new Map<string, string[]>();
  for (const t of BUILTIN_TEMPLATES) { const l = n(t.id).map((a) => a.name); names.set(t.id, l.filter((x, i) => l.indexOf(x) !== i)); }
  check('動き: 同じ素体の一覧で名前が重ならない', [...names.values()].every((l) => l.length === 0), [...names].filter(([, l]) => l.length).map(([k, l]) => `${k}: ${l.join()}`).join(' / '));
}

// ---- 全部の素体 × 合う動き ----
{
  const JOINTS = ['armLowerL', 'armLowerR', 'legLowerL', 'legLowerR', 'handL', 'handR', 'footL', 'footR'];
  // 地面から離れる動きと、しりもち・寝転びまで行く動きは、沈みの線だけを見る
  const noTail = (it: DrawItem): boolean => !it.slot.startsWith('tail');
  const HEAD = new Set(HUMANOID_SLOTS.filter((s) => { for (let b: string | null = s.bone; b; b = HUMANOID_BONES.find((x) => x.id === b)?.parent ?? null) if (b === 'neck') return true; return false; }).map((s) => s.id));
  const bad: Record<string, string[]> = { nan: [], empty: [], far: [], gap: [], lock: [], sink: [], head: [] };
  let frames = 0;
  for (const t of BUILTIN_TEMPLATES) {
    const c = puppets.get(t.id)!;
    const quad = t.family === 'quadruped';
    const u = unit(t);
    const body = (items: DrawItem[]): DrawItem[] => items.filter((it) => noTail(it) && !(quad && HEAD.has(it.slot)));
    const rest = lowestPoint(body(solve(c, t, null).items))!;
    for (const a of animationsFor(t.view, t.family)) {
      bakeFrames(c, t, a, 12, NO_AUTO).forEach((f, i) => {
        frames++;
        const tag = `${t.id}/${a.id}#${i}`;
        for (const b of Object.values(f.bones)) if (![b.rot, b.tx, b.ty, b.sx, b.sy].every(Number.isFinite)) bad.nan.push(tag);
        const sol = solve(c, t, f);
        const box = itemsBounds(sol.items);
        if (!box || box.w <= 0) { bad.empty.push(tag); return; }
        if (box.x < -0.7 * t.width || box.x + box.w > 1.7 * t.width || box.y < -0.5 * t.height || box.y + box.h > 1.35 * t.height) bad.far.push(`${tag} ${box.x},${box.y} ${box.w}×${box.h}`);
        for (const j of JOINTS) {
          const parent = HUMANOID_BONES.find((x) => x.id === j)!.parent!;
          const p = applyMat(sol.bones[parent], c.joints[j]); const k = applyMat(sol.bones[j], c.joints[j]);
          if (Math.hypot(p.x - k.x, p.y - k.y) > 0.5) bad.gap.push(`${tag} ${j}`);
        }
        const low = lowestPoint(body(sol.items))!;
        if (a.ground === 'lock' && Math.abs(low - rest) > 2) bad.lock.push(`${tag} ${(low - rest).toFixed(1)}`);
        if (low > rest + 0.08 * u) bad.sink.push(`${tag} ${(low - rest).toFixed(1)}`);
        if (quad && a.ground === 'lock') { const h = lowestPoint(sol.items.filter((it) => HEAD.has(it.slot)))!; if (h > rest + 2) bad.head.push(`${tag} ${(h - rest).toFixed(1)}`); }
      });
    }
  }
  const say = (k: string): string => `${bad[k].length ? bad[k].length + ' 件: ' + bad[k].slice(0, 5).join(' | ') : ''}`;
  check(`全部の素体 × 合う動き（${frames} コマ）: 値が有限`, !bad.nan.length, say('nan'));
  check('どのコマも空でない', !bad.empty.length, say('empty'));
  check('キャンバスから大きくはみ出さない', !bad.far.length, say('far'));
  check('ひじ・ひざ・手首・足首が離れない', !bad.gap.length, say('gap'));
  check('接地の動き: 一番低い点が基準 ±2px（しっぽと、四足の頭を除く）', !bad.lock.length, say('lock'));
  check('どの動きも、体が地面へ 8% より沈まない', !bad.sink.length, say('sink'));
  check('四足の接地の動き: 頭が地面より下へ出ない（頭の大きい SD でも）', !bad.head.length, say('head'));
}

// ---- 繰り返しのつなぎ目・耳としっぽが無いとき ----
{
  const jump: string[] = [];
  for (const a of ALL_ANIMATIONS.filter((x) => x.loop)) {
    const p = sampleAnimation(a, 0); const q = sampleAnimation(a, a.duration - 1e-6);
    for (const [b, v] of Object.entries(p.bones)) if (Math.abs(v.rot - (q.bones[b]?.rot ?? 0)) > 0.05 || Math.abs(v.ty - (q.bones[b]?.ty ?? 0)) > 1e-3) jump.push(`${a.id}.${b}`);
  }
  check('繰り返す動き: 終わりと始めの姿勢が同じ', jump.length === 0, jump.slice(0, 5).join(', '));
  const ends = QUARTER_FORMS.filter((x) => !x.loop).flatMap((a) => [0, a.duration].flatMap((time) => { const p = sampleAnimation(a, time); return [...Object.entries(p.bones).filter(([, v]) => Math.abs(v.rot) + Math.abs(v.tx) + Math.abs(v.ty) + Math.abs(v.sx - 1) + Math.abs(v.sy - 1) > 1e-6), ...Object.entries(p.slots).filter(([, s]) => s.z)].map(([k]) => `${a.id}@${time} ${k}`); }));
  check('斜めの形で 1 回きりの物: 基準の姿勢と描く順で始まり、終わる', ends.length === 0, ends.slice(0, 5).join(', '));
  // 人の素体（耳・しっぽ・下あごの絵が無い）では、その骨のトラックがあっても絵は 1 画素も変わらない
  const only = new Set(['earL', 'earR', 'tail', 'tailMid', 'tailTip', 'jaw']);
  const t = byId('front-standard'); const c = puppets.get(t.id)!;
  const hasTail = !!c.slots.tail?.variants.length;
  const cut = (a: RigAnimation): RigAnimation => ({ ...a, tracks: a.tracks.filter((x) => !only.has(x.bone)) });
  const region = { x: 0, y: 0, w: t.width, h: t.height };
  const diff = ['talk', 'surprise', 'tail-wag', 'down'].filter((id) => { const a = anim(id); const time = a.duration * 0.4; const [x, y] = [a, cut(a)].map((m) => renderFrame(solve(c, t, sampleAnimation(m, time)).items, region, { scale: 0.3 }).data); return x.some((v, i) => v !== y[i]); });
  check('耳・しっぽの無い人では、そのトラックは何も変えない', !hasTail && diff.length === 0, diff.join());
}

// ---- 名前の読み取り ----
{
  const layer = (name: string, x: number, y: number, w = 20, h = 20): RigSourceLayer => ({ name, path: [], x, y, hidden: false, image: { width: w, height: h, data: new Uint8ClampedArray(w * h * 4).fill(255) } });
  const read = (t: RigTemplate, layers: RigSourceLayer[]): RigCharacter => buildCharacter({ name: 'x', width: t.width, height: t.height, skipped: 0, layers } as RigSource, t, { joints: 'template', splitLimbs: false, fillHidden: false }).character;
  const bad: string[] = [];
  for (const t of BUILTIN_TEMPLATES) {
    const src = drawSlots(t).map((s) => layer(slotLabel(t, s), 300, 300));
    const c = read(t, src);
    drawSlots(t).forEach((s, i) => { const got = Object.entries(c.slots).find(([, v]) => v.variants.some((a) => a.image === src[i].image))?.[0]; if (got !== s.id) bad.push(`${t.id} ${src[i].name} → ${got}`); });
  }
  check('素体の PSD に出る名前は、読み込むと全部同じスロットへ戻る', bad.length === 0, bad.slice(0, 6).join(', '));
  const cases: [string, string, string][] = [['しっぽの先', 'side', 'tailTip'], ['尻尾', 'side', 'tail'], ['マズル', 'front', 'muzzle'], ['下あご', 'front', 'jaw'], ['猫耳（左）', 'front', 'animalEarL'], ['Front Leg L', 'side', 'armUpperL'], ['hind paw R', 'side', 'footR'], ['前脚（手前）', 'side', 'armUpperR'], ['腕（手前）', 'quarter', 'armUpperL'], ['腕（奥）', 'quarter', 'armUpperR'], ['たてがみ', 'side', 'hairBack']];
  const miss = cases.filter(([n, v, s]) => matchSlotName(n, v as 'side')?.slot !== s).map(([n, v]) => `${n}(${v}) → ${matchSlotName(n, v as 'side')?.slot}`);
  check(`動物の部分の名前の表 ${cases.length} 例`, miss.length === 0, miss.join(', '));
  check('「耳」は、獣人では動物の耳・人では人の耳', !!read(byId('beast-front'), [layer('耳（左）', 200, 50)]).slots.animalEarL && !!read(byId('front-standard'), [layer('耳（左）', 200, 50)]).slots.earL);
  // 左右も前後も書いていない四足
  const t = byId('quad-standard'); const m = puppets.get(t.id)!;
  const plain: Record<string, string> = { armUpper: '脚', legUpper: '脚', armLower: 'すね', legLower: 'すね', hand: '足先', foot: '足先', animalEar: '耳' };
  const order = ['head', 'animalEarR', 'armUpperR', 'armLowerR', 'handR', 'legUpperR', 'legLowerR', 'footR', 'body', 'animalEarL', 'armUpperL', 'armLowerL', 'handL', 'legUpperL', 'legLowerL', 'footL', 'tail'];
  const src = order.map((id) => { const a = m.slots[id].variants[0]; return { ...layer(plain[id.slice(0, -1)] ?? ({ head: '頭', body: '胴', tail: 'しっぽ' } as Record<string, string>)[id], a.x, a.y), image: a.image }; });
  const c = read(t, src);
  const wrong = order.filter((id, i) => !c.slots[id]?.variants.some((a) => a.image === src[i].image));
  check('四足: 「脚」「すね」「足先」だけの名前でも、前後と手前・奥を位置と重なりで分ける', wrong.length === 0, wrong.join());
  // 前へ大きく突き出した持ち物があっても、前後の境は動かない
  const c2 = read(t, [layer('持ち物（手前）', 700, 100, 600, 40), ...src]);
  const wrong2 = order.filter((id, i) => !c2.slots[id]?.variants.some((a) => a.image === src[i].image));
  check('四足: 長い持ち物があっても、脚の前後を取り違えない', wrong2.length === 0, wrong2.join());
  // 替え絵の PSD に前脚が 1 枚だけ
  const leg = m.slots.armUpperR.variants[0];
  const alt = { ...layer('脚', leg.x, leg.y), image: { ...leg.image, data: leg.image.data.slice() } };
  const av = addVariants(m, t, { name: 'v', width: t.width, height: t.height, skipped: 0, layers: [alt] } as RigSource, '替え').character;
  const at = Object.entries(av.slots).find(([, v]) => v.variants.some((a) => a.image === alt.image))?.[0] ?? '';
  check('四足の替え絵: 前脚 1 枚だけの PSD でも、前脚に入る', /^armUpper/.test(at), at);
  // 自分で足したパーツの名前・パーツの種類は、動物の名前の表より先
  const h = byId('front-standard'); const hc = puppets.get(h.id)!;
  const own = addCustomSlot(hc, 'マズル', 'head'); const pic = layer('マズル', 280, 130);
  const oc = addVariants(own.character, h, { name: 'v', width: h.width, height: h.height, skipped: 0, layers: [pic] } as RigSource, '替え').character;
  check('自分で足した「マズル」という名前のパーツには、そのパーツへ入る', !!oc.slots[own.slotId]?.variants.length && (oc.slots.muzzle?.variants.length ?? 0) === (hc.slots.muzzle?.variants.length ?? 0));
  check('人の「口もと」（種類 = 口）は、マズルに取られない', matchSlotName('口もと', 'front')?.slot !== 'muzzle' && !read(h, [{ ...layer('口もと', 290, 150), kind: 'mouth' } as RigSourceLayer]).slots.muzzle?.variants.length);
}

// ---- 関節合わせ・分ける ----
{
  const t = byId('beast-front'); const src = sourceFromPsd(buildRigPsd(puppets.get(t.id)!, t), 'b');
  const full = buildCharacter(src, t, { joints: 'fit', splitLimbs: false, fillHidden: false }).character;
  const noTail = buildCharacter({ ...src, layers: src.layers.filter((l) => ![l.name, ...l.path].some((n) => n.startsWith('しっぽ'))) }, t, { joints: 'fit', splitLimbs: false, fillHidden: false }).character;
  const d = Math.max(...['head', 'hip', 'armUpperL', 'footR', 'neck'].map((b) => Math.hypot(full.joints[b].x - noTail.joints[b].x, full.joints[b].y - noTail.joints[b].y)));
  check('獣人: しっぽの絵が無くても、体の関節合わせは変わらない', d < 2, d.toFixed(1));
  const box = templateBox(t);
  check('templateBox: 動物の素体はしっぽを数えない', box.x > t.joints.tailTip.x);
  // 脚が 1 枚の四足
  const q = byId('quad-standard'); const m = puppets.get(q.id)!;
  const one: Record<string, typeof m.slots[string]> = { ...m.slots };
  for (const [u, l] of [['armUpperR', 'armLowerR'], ['legUpperR', 'legLowerR']]) {
    const [a, b] = [m.slots[u].variants[0], m.slots[l].variants[0]];
    const x0 = Math.min(a.x, b.x); const y0 = Math.min(a.y, b.y); const w = Math.max(a.x + a.image.width, b.x + b.image.width) - x0; const h = Math.max(a.y + a.image.height, b.y + b.image.height) - y0;
    const img = renderFrame([{ slot: u, attachment: a, m: [1, 0, 0, 1, 0, 0], alpha: 1 }, { slot: l, attachment: b, m: [1, 0, 0, 1, 0, 0], alpha: 1 }], { x: x0, y: y0, w, h });
    one[u] = { active: 0, variants: [{ ...a, image: img, x: x0, y: y0 }] };
    delete one[l];
  }
  const r = splitLimbs({ ...m, slots: one }, q);
  check('四足: 1 枚の前脚・後ろ脚を、ひじ・ひざで分ける', r.count === 2 && !!r.character.slots.armLowerR && !!r.character.slots.legLowerR);
}

// ---- 古い保存・素体として保存・往復 ----
{
  const png = {
    async encode(im: RGBAImage) { return new Uint8Array(await sharp(Buffer.from(im.data.buffer, im.data.byteOffset, im.data.byteLength), { raw: { width: im.width, height: im.height, channels: 4 } }).png().toBuffer()); },
    async decode(b: Uint8Array) { const { data, info } = await sharp(Buffer.from(b)).ensureAlpha().raw().toBuffer({ resolveWithObject: true }); return { data: new Uint8ClampedArray(data.buffer, data.byteOffset, data.byteLength), width: info.width, height: info.height } as RGBAImage; },
  };
  const NEW = ['jaw', 'earL', 'earR', 'tailMid', 'tailTip'];
  const old: Record<string, Vec2> = Object.fromEntries(Object.entries(byId('front-standard').joints).filter(([b]) => !NEW.includes(b)));
  const filled = completeJoints(old);
  check('completeJoints: 前からの関節はそのまま・足りない 5 本だけ補う', Object.keys(old).length === HUMANOID_BONES.length - 5 && Object.entries(old).every(([b, p]) => filled[b] === p) && NEW.every((b) => Number.isFinite(filled[b].x + filled[b].y)));
  for (const id of ['quad-standard', 'beast-side', 'quarter-standard']) {
    const t = byId(id); const c = puppets.get(id)!;
    const back = await unpackCharacter(await packCharacter(c, t, png), png);
    check(`.amchar の往復（${id}）: 骨格の型・向き・スロット・関節が残る`, back.character.family === t.family && back.character.view === t.view && Object.keys(back.character.slots).sort().join() === Object.keys(c.slots).sort().join() && Math.abs(back.character.joints.tailTip.x - c.joints.tailTip.x) < 0.01);
    const mine = parseTemplate(serializeTemplate(templateFromCharacter(c, '私の', t)));
    check(`素体として保存（${id}）: 骨格の型・体つき・重なりが残る`, mine.family === t.family && isAnimal(mine) === isAnimal(t) && slotZ({ ...c, z: {} }, mine, 'armUpperL') === slotZ({ ...c, z: {} }, t, 'armUpperL'));
  }
  // 前の版の .amchar（足した関節が無い）
  const t = byId('front-standard'); const c = puppets.get(t.id)!;
  const back = await unpackCharacter(await packCharacter({ ...c, joints: old }, { ...t, joints: old }, png), png);
  check('前の版のキャラクター（足した関節が無い）も開けて、動きが描ける', HUMANOID_BONES.every((b) => !!back.character.joints[b.id]) && !!itemsBounds(solve(back.character, back.template ?? t, sampleAnimation(anim('talk'), 0.5)).items));
}

// ---- 口パク・接地・ポーズ ----
{
  const mouth = [{ t: 0.1, tag: 'open' as const }, { t: 0.3, tag: 'closed' as const }];
  const f = lipSyncMotion('front', { name: 'x', duration: 0.5, mouth }); const s = lipSyncMotion('side', { name: 'x', duration: 0.5, mouth, family: 'quadruped' });
  const at = (a: RigAnimation, t: number) => sampleAnimation(a, t).bones.jaw;
  check('口パク: 下あごも動く（正面は下へ・四足は回る）・閉じると戻る', at(f, 0.2).ty > 0.01 && at(s, 0.2).rot > 5 && Math.abs(at(f, 0.45)?.ty ?? 0) < 1e-6 && s.family === 'quadruped' && validateAnimation(s).length === 0);
  const quadC = puppets.get('quad-standard')!;
  check('口パク: 下あごの絵があれば使える', mouthReadiness(quadC) === 'ok');
  const t = byId('quad-sd'); const c = puppets.get('quad-sd')!;
  const down = { bones: { neck: { rot: 100, tx: 0, ty: 0, sx: 1, sy: 1 } }, slots: {} };
  const g = applyGround(c, t, down);
  check('接地: 頭が地面にめり込む四足は、首が起きる', g.bones.neck.rot < 100 && down.bones.neck.rot === 100, `${g.bones.neck.rot.toFixed(0)}`);
  const m = mirrorPose(sampleAnimation(anim('think'), 0.5), 'quarter');
  check('左右を入れ替える: 斜めは正面と同じ（符号が逆）', Math.abs(m.bones.armUpperR.rot + sampleAnimation(anim('think'), 0.5).bones.armUpperL.rot) < 1e-6);
  const bad = POSE_LIBRARY.filter((p) => { const tt = BUILTIN_TEMPLATES.find((x) => x.family === (p.family ?? 'humanoid') && p.views.includes(x.view)); return !tt || !itemsBounds(solve(puppets.get(tt.id)!, tt, p.pose).items); });
  check('ポーズ集: どれも合う素体がある', bad.length === 0, bad.map((p) => p.id).join());
  const lim = limitsFor(byId('front-standard'));
  const kick = sampleAnimation(anim('kick'), 0.45);
  check('widenLimits: 外の姿勢だけ広げる', widenLimits(lim, kick).legUpperR[0] <= kick.bones.legUpperR.rot && widenLimits(lim, kick).head === lim.head);
}

// ---- 入れ先の候補 ----
{
  const ids = (id: string): string[] => targetGroups(puppets.get(id)!, byId(id)).flatMap((g) => g.slots.map((s) => s.id));
  const labels = (id: string): string[] => targetGroups(puppets.get(id)!, byId(id)).flatMap((g) => g.slots.map((s) => s.label));
  check('入れ先: 四足にスカートや人の耳を出さない・人には全部（獣耳を付けられる）', !ids('quad-standard').includes('skirt') && !ids('quad-standard').includes('earL') && ids('front-standard').length === allSlots(null).length);
  check('入れ先: 呼び名が重ならない', BUILTIN_TEMPLATES.every((t) => new Set(labels(t.id)).size === labels(t.id).length));
  check('四足の骨の呼び名', familyOf('quadruped').bones.find((b) => b.id === 'armUpperL')!.name.includes('前脚') && usedBones(puppets.get('quad-standard')!).has('tailTip'));
}

// ---- 素体が消えたとき・関節の補い・左右写し・接地 ----
{
  const q = puppets.get('quad-standard')!; const b = puppets.get('beast-front')!;
  const pick = (c: RigCharacter): RigTemplate => { const s = createRigStore({ templates: BUILTIN_TEMPLATES }); s.commit({ ...c, templateId: 'gone' }, '試験'); return s.template; };
  check('素体が消えた四足・獣人・人は、同じ骨格と体つきの素体で代わりをする', pick(q).family === 'quadruped' && isAnimal(pick(b)) && pick(b).family === 'humanoid' && pick(b).view === 'front' && !isAnimal(pick(puppets.get('front-standard')!)), [pick(q).id, pick(b).id].join());

  const some = Object.fromEntries(['hip', 'chest', 'neck', 'head', 'tail', 'eyeL', 'eyeR'].map((k) => [k, byId('front-sd').joints[k]])) as Record<string, Vec2>;
  const done = completeJoints({ ...some, tail: { x: some.tail.x, y: byId('front-sd').height - 2 } });
  const ks = Object.keys(done);
  check('関節の補い: 元の関節の範囲を出ない・骨の並びになる', Object.values(done).every((p) => p.y <= byId('front-sd').height - 2) && ks.join() === HUMANOID_BONES.map((x) => x.id).filter((k) => ks.includes(k)).join());

  const p = sampleAnimation(anim('quarter-run'), 0.1); const mm = mirrorPose(p, 'quarter');
  check('斜めの左右写し: 脚は手前と奥を入れ替えるだけで、ひざが逆へ曲がらない・2 回で元へ戻る', mm.bones.legLowerL.rot === p.bones.legLowerR.rot && mm.bones.legLowerR.rot === p.bones.legLowerL.rot && mm.bones.armUpperL.rot === -p.bones.armUpperR.rot && JSON.stringify(mirrorPose(mm, 'quarter').bones.legUpperL) === JSON.stringify(p.bones.legUpperL));

  const lip = lipSyncMotion('front', { name: 'a', duration: 1, mouth: [{ t: 0.2, tag: 'open' }] }).tracks.find((x) => x.bone === 'jaw')!;
  const jawAt = (time: number): number => Math.abs(sampleAnimation({ ...anim('talk'), duration: 1, loop: false, tracks: [lip], slotTracks: [] }, time).bones.jaw.ty);
  check('口パク: 声の終わりまで開いていて、最後に閉じる', jawAt(0.6) > 0.01 && Math.abs(jawAt(0.6) - jawAt(0.9)) < 1e-9 && jawAt(1) < 1e-9, [0.6, 0.9, 1].map(jawAt).join());

  // しっぽの先に付けた飾り・足より下まで垂れるたてがみは、体を持ち上げない
  const t = byId('quad-standard'); const floor = lowestPoint(solve(q, t, null).items.filter((it) => !/^tail/.test(it.slot)))!;
  const sq = (h: number): RGBAImage => ({ width: 12, height: h, data: new Uint8ClampedArray(12 * h * 4).fill(255) });
  const bell = addCustomSlot(q, '鈴', 'tailTip'); const withBell = addVariant(bell.character, bell.slotId, '基本', sq(40), t.joints.tailTip.x, t.joints.tailTip.y);
  const mane = addCustomSlot(q, '長いたてがみ', 'neck'); const withMane = addVariant(mane.character, mane.slotId, '基本', sq(Math.round(floor - t.joints.neck.y) + 60), t.joints.neck.x, t.joints.neck.y);
  const pose = sampleAnimation(anim('quad-idle'), 0.7); const lie = sampleAnimation(anim('quad-lie'), 0.7);
  const same = (c: RigCharacter, f: typeof pose): boolean => JSON.stringify(applyGround(c, t, f)) === JSON.stringify(applyGround(q, t, f));
  check('接地: しっぽに付けた飾りは数えない', same(withBell, lie));
  const nk = applyGround(withMane, t, pose).bones.neck.rot - pose.bones.neck.rot;
  check('接地: 立っているときから足より下へ垂れる物があっても、首を起こしすぎない', Math.abs(nk) < 15, nk.toFixed(1));
}

// ---- 確認用の絵 ----
{
  const cells: RGBAImage[] = [];
  for (const [id, a, k] of [['beast-front', 'laugh', 0.3], ['beast-quarter', 'quarter-run', 0.7], ['beast-side', 'side-kick', 0.5], ['beast-sd', 'surprise', 0.25], ['quad-standard', 'quad-run', 0.4], ['quad-standard', 'quad-sit', 0.2], ['quad-sd', 'quad-happy', 0.1], ['quarter-standard', 'think', 0.4]] as const) {
    const t = byId(id); const c = puppets.get(id)!;
    const s = 300 / t.height;
    cells.push(renderFrame(solve(c, t, sampleAnimation(anim(a), anim(a).duration * k)).items, { x: t.width / 2 - 150 / s, y: -20 / s, w: 300 / s, h: 340 / s }, { scale: s, background: [236, 238, 242] }));
  }
  const cw = Math.max(...cells.map((x) => x.width)); const ch = Math.max(...cells.map((x) => x.height)); const cols = 4; const rows = Math.ceil(cells.length / cols);
  const data = new Uint8ClampedArray(cw * cols * ch * rows * 4).fill(255);
  cells.forEach((im, i) => { for (let y = 0; y < im.height; y++) data.set(im.data.subarray(y * im.width * 4, (y + 1) * im.width * 4), ((Math.floor(i / cols) * ch + y) * cw * cols + (i % cols) * cw) * 4); });
  await sharp(Buffer.from(data.buffer), { raw: { width: cw * cols, height: ch * rows, channels: 4 } }).png().toFile(`${OUT}/sample.png`);
}

console.log(`\n${passes} passed, ${failures} failed`);
process.exit(failures ? 1 : 0);
