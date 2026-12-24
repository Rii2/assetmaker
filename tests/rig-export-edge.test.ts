// Run with: node --experimental-strip-types --no-warnings tests/rig-export-edge.test.ts
// 書き出しの境目（pro-contract.md §9 の見直しで見つけた物）: まぶたで閉じる動きと名指し・名前の読みの語・写しだけが残った目のまばたき・
// 色違いを着たままの書き出し・動きの終わりちょうどの合図のコマ・パーツ別の選ぶ絵の一覧・自分で足したパーツの行（@名前）。
import { RigAsset } from '../src/rig/web/amrig-player.js';
import type { RigDoc } from '../src/rig/web/amrig-player.js';
import { PartsAsset } from '../src/rig/web/amparts-player.js';
import { motionFits, mouthName, pickAttachment, variantTag, wornAlts } from '../src/rig/family.ts';
import { collectLook, planAtlas } from '../src/rig/export/look.ts';
import { buildWebDoc, webJson } from '../src/rig/export/web.ts';
import { buildDragonBones } from '../src/rig/export/dragonbones.ts';
import { frameEvents } from '../src/rig/export/events.ts';
import { drawPartSheet, planParts } from '../src/rig/export/partsheet.ts';
import { runGame } from '../src/rig/export/game.ts';
import { measureExport, runExport } from '../src/rig/export/run.ts';
import type { ExportEngine } from '../src/rig/export/run.ts';
import { itemsBounds, renderFrame } from '../src/rig/raster.ts';
import { bakeFrames, createAuto, stepAuto } from '../src/rig/auto.ts';
import { frameCount, frameTime, sampleAnimation, sampleKeys, validateAnimation } from '../src/rig/anim.ts';
import { solve } from '../src/rig/skeleton.ts';
import { rigidFace, rigidFaceMotion } from '../src/rig/face/warp.ts';
import { setFace } from '../src/rig/face/params.ts';
import { addCustomSlot, addVariant, applySkin, emptyCharacter, removeAttachment, setActive } from '../src/rig/character.ts';
import { characterPalette, hueRecipes, makeColorSkins } from '../src/rig/recolor.ts';
import { buildMannequin } from '../src/rig/mannequin.ts';
import { PRESET_ANIMATIONS } from '../src/rig/presets/index.ts';
import { BUILTIN_TEMPLATES } from '../src/rig/templates.ts';
import { RIG_EXPORT_DEFAULT, RIG_FPS_CHOICES, VARIANT_TAG_WORDS } from '../src/rig/types.ts';
import type { Attachment, BoneTrack, Key, PngCodec, RigAnimation, RigCharacter, RigExportJob, Skin, SlotWant, SwapKey } from '../src/rig/types.ts';
import type { RGBAImage } from '../src/core/types.ts';

let passes = 0;
let failures = 0;
function check(name: string, ok: boolean, detail = ''): void {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
  if (ok) passes++; else failures++;
}
const solid = (w: number, h: number, c: number): RGBAImage => { const data = new Uint8ClampedArray(w * h * 4); for (let i = 0; i < data.length; i += 4) data.set([c, 90, 200 - (c % 200), 255], i); return { data, width: w, height: h }; };
const front = BUILTIN_TEMPLATES.find((t) => t.id === 'front-sd')!;
const motion = (over: Partial<RigAnimation>): RigAnimation => ({ version: 1, id: 'user-1', name: '動き', family: 'humanoid', views: ['front'], duration: 2, loop: false, tracks: [], builtin: false, ...over });
const docOf = (c: RigCharacter, anims: RigAnimation[], over: Partial<RigExportJob> = {}): RigDoc => {
  const job: RigExportJob = { ...RIG_EXPORT_DEFAULT, kind: 'web', ...over };
  const look = collectLook(c, front, job, anims), atlas = planAtlas(look, 1, 4096);
  return JSON.parse(webJson(buildWebDoc({ job, character: c, template: front, anims, look, atlas, pageNames: atlas.layout.pages.map((_, i) => `p${i}.png`) }))) as RigDoc;
};
const add = (c: RigCharacter, slot: string, names: string[]): RigCharacter => {
  const at = c.slots[slot]!.variants[0];
  return names.reduce((q, name, i) => addVariant(q, slot, name, solid(10 + i * 2, 6 + i, 30 + i * 9), at.x + i, at.y), c);
};
/** 左右の目に「笑い目」「ウィンク」、口に 6 形の絵を足す（目には、もともと「閉じ目」がある）。 */
const cast = (): RigCharacter => {
  let c = buildMannequin(front);
  for (const s of ['eyeL', 'eyeR']) c = add(c, s, ['笑い目', 'ウィンク']);
  c = add(c, 'mouth', ['あ', 'い', 'う（小）', 'え', 'お', 'ん']);
  for (const s of ['eyeL', 'eyeR', 'mouth']) c = setActive(c, s, 0);
  return c;
};
/** 色違いのスキンを 1 つ作って着る。 */
const dyed = (c: RigCharacter): { c: RigCharacter; skin: Skin } => {
  const pal = characterPalette(c, 6);
  const r = makeColorSkins(c, hueRecipes(pal.map((p) => p.rgb), pal.map(() => true), 1, '赤')).character;
  const skin = r.skins[r.skins.length - 1];
  return { c: applySkin(r, skin.id), skin };
};
const still = { breath: 0, blink: 0, sway: 0 };
const nameIn = (items: readonly { slot: string }[], slot: string): string | null => {
  const it = items.find((x) => x.slot === slot) as { attachment?: { name: string }; image?: { name: string } } | undefined;
  return it ? (it.attachment ?? it.image)!.name : null;
};

// ---- 1. まぶたで閉じる動き: 名指し・元のキーの時刻を落とさない ----------------------------------
{
  const c = cast();
  const lids = (['lidL', 'lidR'] as const).map((bone) => ({ bone, prop: 'ty' as const, keys: [{ t: 0, v: 0 }, { t: 0.4, v: 1 }, { t: 1.2, v: 1 }, { t: 1.6, v: 0 }, { t: 2, v: 0 }] }));
  const eyeL: SwapKey[] = [{ t: 0.1, tag: null, pick: '笑い目' }, { t: 0.7, tag: null }, { t: 1.42, tag: null, pick: 'ウィンク' }, { t: 1.45, tag: 'open' }, { t: 1.7, tag: null, pick: null }, { t: 1.9, tag: null }];
  const eyeR: SwapKey[] = [{ t: 0.3, tag: null, pick: '無い名前' }, { t: 0.8, tag: 'open' }, { t: 1, tag: null, pick: '閉じ目' }, { t: 1.5, tag: null }];
  for (const loop of [false, true]) {
    const a = motion({ loop, tracks: lids, slotTracks: [{ slot: 'eyeL', tags: eyeL }, { slot: 'eyeR', tags: eyeR }] });
    const flat = rigidFaceMotion(c, front, a);
    check(`まぶた（${loop ? '繰り返し' : '1 回'}）: 骨のキーに直した動きは正しい`, validateAnimation(flat).length === 0, validateAnimation(flat).join(' / '));
    const row = flat.slotTracks!.find((s) => s.slot === 'eyeL')!.tags!;
    check(`まぶた（${loop ? '繰り返し' : '1 回'}）: 名指しのキーが、名前も時刻もそのまま残る`, eyeL.filter((g) => g.pick !== undefined).every((g) => row.some((k) => k.t === g.t && k.pick === g.pick)), JSON.stringify(row));
    check(`まぶた（${loop ? '繰り返し' : '1 回'}）: 名指しの効いている間は「閉じ」の印を付けず、名指しが終わったら閉じ目になる`, row.every((k) => k.tag !== 'closed' || k.pick === undefined) && row.some((k) => k.tag === 'closed' && Math.abs(k.t - 0.7) < 1e-9));
    const doc = docOf(c, [a]);
    const hero = new RigAsset(doc).create({ auto: still });
    // まぶたの閉じ始め・終わりは 1/15 秒の格子に丸まるので、格子の時刻と、元のキーの時刻で比べる
    const times = [...Array.from({ length: 30 }, (_, i) => i / 15), ...eyeL.map((g) => g.t), ...eyeR.map((g) => g.t)];
    let wrong = '', worst = 0;
    for (const t of times) {
      hero.seek(t); hero.update(0);
      const pose = sampleAnimation(a, t), want = solve(c, front, pose).items, got = hero.items();
      for (const s of ['eyeL', 'eyeR']) if (nameIn(want, s) !== nameIn(got, s)) wrong ||= `${t} ${s} 本体 ${nameIn(want, s)} / player ${nameIn(got, s)}`;
      // 目のつぶれ具合: 閉じた絵を出している間は つぶさない・それ以外は、まぶたの分だけつぶす（本体は網で、同じ条件で動かす）
      for (const s of ['eyeL', 'eyeR'] as const) {
        const it = got.find((x) => x.slot === s); if (!it) continue;
        const lid = pose.bones[s === 'eyeL' ? 'lidL' : 'lidR'].ty, sy = Math.hypot(it.matrix[2], it.matrix[3]);
        if (Number.isInteger(Math.round(t * 15 * 1e6) / 1e6)) worst = Math.max(worst, Math.abs(sy - (variantTag(it.image.name) === 'closed' ? 1 : 1 - 0.88 * lid)));
      }
    }
    check(`まぶた（${loop ? '繰り返し' : '1 回'}）: Web の目の絵が編集画面と同じ`, !wrong, wrong || `${times.length} 時刻`);
    check(`まぶた（${loop ? '繰り返し' : '1 回'}）: 名指しの絵もまぶたの分だけつぶれ、閉じた絵はつぶれない`, worst < 1e-3, worst.toFixed(4));
  }
  // 印だけの動きは、前と同じ形（1/15 秒の格子・t と tag だけ）
  const plain = rigidFaceMotion(c, front, motion({ tracks: lids, slotTracks: [{ slot: 'eyeL', tags: [{ t: 1.42, tag: 'open' }] }] })).slotTracks!.find((s) => s.slot === 'eyeL')!.tags!;
  check('まぶた: 印だけの動きは、前と同じ {t, tag} の列', plain.every((k) => Object.keys(k).join() === 't,tag' && Number.isInteger(Math.round(k.t * 15 * 1e6) / 1e6)) && plain.some((k) => k.tag === 'closed') && plain.some((k) => k.tag === 'open'), JSON.stringify(plain));
  // コマごとに直す形式（DragonBones）
  const pose = { bones: { lidL: { rot: 0, tx: 0, ty: 1, sx: 1, sy: 1 } }, slots: { eyeL: { tag: null, pick: '笑い目' } } };
  const r = rigidFace(c, front, pose);
  check('rigidFace: 名指しの効いている目は、印を付けずにまぶたの分だけつぶす', r.slots.eyeL.tag === null && r.slots.eyeL.pick === '笑い目' && Math.abs(r.bones.eyeL.sy - 0.12) < 1e-9 && rigidFace(c, front, { ...pose, slots: { eyeL: { tag: null, pick: '閉じ目' } } }).bones.eyeL.sy === 1 && rigidFace(c, front, { ...pose, slots: { eyeL: { pick: '無い名前' } } }).slots.eyeL.tag === 'closed', JSON.stringify(r.slots.eyeL));
}

// ---- 1b. まぶたで閉じる動き: 「閉じ」の絵との境目で、目のつぶれをつながない（閉じる手前で目が開かない・閉じた絵がつぶれない）------
{
  const c = cast();
  const lids = (keys: Key[]): BoneTrack[] => ['lidL', 'lidR'].map((bone) => ({ bone, prop: 'ty', keys }));
  const line = (flat: RigAnimation): Key[] => flat.tracks.find((x) => x.bone === 'eyeL' && x.prop === 'sy')?.keys ?? [];
  /** player で 1/240 秒ごとに見た、左目の絵と縦の倍率（何も出していない時刻は飛ばす）。 */
  const watch = (who: RigCharacter, a: RigAnimation): { t: number; shut: boolean; sy: number }[] => {
    const hero = new RigAsset(docOf(who, [a])).create({ auto: still });
    return Array.from({ length: Math.round(a.duration * 240) }, (_, i) => {
      const t = i / 240; hero.seek(t); hero.update(0);
      const it = hero.items().find((x) => x.slot === 'eyeL');
      return it ? [{ t, shut: variantTag(it.image.name) === 'closed', sy: Math.hypot(it.matrix[2], it.matrix[3]) }] : [];
    }).flat();
  };
  const blink = lids([{ t: 0, v: 0 }, { t: 0.4, v: 1 }, { t: 0.6, v: 1 }, { t: 1, v: 0 }]);
  for (const loop of [false, true]) {
    const label = loop ? '繰り返し' : '1 回', a = motion({ duration: 1, loop, tracks: blink }), rows = watch(c, a);
    const from = rows.findIndex((r) => r.shut), to = rows.map((r) => r.shut).lastIndexOf(true), down = rows.slice(0, from), up = rows.slice(to + 1);
    const back = down.find((r, i) => i > 0 && r.sy > down[i - 1].sy + 1e-6) ?? up.find((r, i) => i > 0 && r.sy < up[i - 1].sy - 1e-6);
    check(`まぶたの境目（${label}）: 閉じるまで目が開き直さず、開き始めてから閉じ直さない`, from > 0 && up.length > 0 && !back && down[down.length - 1].sy < 0.4 && up[0].sy < 0.4, back ? `${back.t.toFixed(3)} 秒で ${back.sy.toFixed(3)}` : `閉じる直前 ${down[down.length - 1].sy.toFixed(3)}・開いた直後 ${up[0].sy.toFixed(3)}`);
    const flat2 = rows.slice(from, to + 1).find((r) => !r.shut || Math.abs(r.sy - 1) > 1e-6);
    check(`まぶたの境目（${label}）: 閉じた絵は、出ている間ずっとつぶれない`, from > 0 && !flat2, flat2 ? `${flat2.t.toFixed(3)} 秒で ${flat2.sy.toFixed(3)}` : `${to + 1 - from} 時刻`);
    // 格子（1/15 秒）の上の値は、コマごとに直した値のまま。止めるのは、絵が替わる直前のキーだけ（印と同じ時刻で替わる）
    const flat = rigidFaceMotion(c, front, a), keys = line(flat), turns = flat.slotTracks!.find((s) => s.slot === 'eyeL')!.tags!.filter((g) => g.t > 0).map((g) => g.t);
    const moved = keys.find((k) => Math.abs(k.v - (rigidFace(c, front, sampleAnimation(a, k.t)).bones.eyeL?.sy ?? 1)) > 1e-5);
    check(`まぶたの境目（${label}）: 格子の値は変えず、絵が替わる直前のキーだけを止める`, keys.length === 16 && !moved && turns.length === 2 && keys.every((k, i) => k.ease === (turns.includes(keys[i + 1]?.t) ? 'step' : 'linear')) && validateAnimation(flat).length === 0, keys.map((k) => `${k.v}${k.ease === 'step' ? '|' : ''}`).join(' '));
  }
  // いつもの顔が半目で、動きの印や名指しで閉じる: 替わる時刻が格子の外でも、印と同じ時刻で替わる（半目 = 1 - 0.88 × 0.5 = 0.56・閉じた絵 = 1）
  const half = setFace(c, { lidL: 0.5, lidR: 0.5 });
  const swaps: [string, SwapKey[]][] = [
    ['格子の外で閉じて開く', [{ t: 0.38, tag: 'closed' }, { t: 1.25, tag: null }]],
    ['1 つの格子の中で閉じて開く', [{ t: 0.41, tag: 'closed' }, { t: 0.45, tag: null }]],
    ['閉じたまま終わる', [{ t: 1.51, tag: 'closed' }]],
    ['閉じて始まる', [{ t: 0, tag: 'closed' }, { t: 0.47, tag: null }]],
    ['閉じたまま、1 つの格子の中だけ開く', [{ t: 0, tag: 'closed' }, { t: 0.41, tag: null }, { t: 0.45, tag: 'closed' }]],
    ['閉じたまま、終わりの手前だけ開く', [{ t: 0, tag: 'closed' }, { t: 1.96, tag: null }]],
    ['名指し', [{ t: 0.33, tag: null, pick: '閉じ目' }, { t: 0.71, tag: null, pick: '笑い目' }, { t: 1.12, tag: 'closed', pick: null }, { t: 1.62, tag: 'open' }]],
  ];
  for (const loop of [false, true]) {
    let wrong = '', shut = 0, open = 0;
    for (const [label, tags] of swaps) for (const r of watch(half, motion({ loop, slotTracks: [{ slot: 'eyeL', tags }] }))) {
      if (r.shut) shut++; else open++;
      if (Math.abs(r.sy - (r.shut ? 1 : 0.56)) > 1e-4) wrong ||= `${label}: ${r.t.toFixed(3)} 秒の${r.shut ? '閉じた絵' : '半目'}が ${r.sy.toFixed(3)}`;
    }
    check(`まぶたの境目（${loop ? '繰り返し' : '1 回'}）: いつもの顔が半目でも、替わる所で半目と閉じ目が混ざらない`, !wrong && shut > 400 && open > 1000, wrong || `閉じ目 ${shut}・半目 ${open} 時刻`);
  }
  // 元の「閉じ」の印が格子の外で終わり、その時まぶたがまだ深い所: 開いた絵は、まぶたの分だけつぶれて出る
  const deep = watch(c, motion({ duration: 1, tracks: lids([{ t: 0, v: 0.9, ease: 'linear' }, { t: 0.56, v: 0.9, ease: 'linear' }, { t: 0.6, v: 0.5, ease: 'linear' }, { t: 1, v: 0.5 }]), slotTracks: [{ slot: 'eyeL', tags: [{ t: 0, tag: 'closed' }, { t: 0.56, tag: null }] }] }));
  const odd = deep.find((r) => (r.shut ? Math.abs(r.sy - 1) > 1e-6 : r.sy < 0.2 || r.sy > 0.561));
  check('まぶたの境目: 印が格子の外で終わっても、閉じた絵はつぶれず、開いた絵は大きく開かない', !odd && deep.some((r) => r.shut) && deep.some((r) => !r.shut && r.sy < 0.25), odd ? `${odd.t.toFixed(3)} 秒 ${odd.sy.toFixed(3)}` : `${deep.length} 時刻`);
  // 今の絵そのものが「閉じ」の目: 「開き」の絵もある組でも、まぶたの動きの間、閉じた絵はつぶれない
  const asleep: RigCharacter = { ...c, slots: { ...c.slots, ...Object.fromEntries(['eyeL', 'eyeR'].map((s) => [s, { variants: [{ ...c.slots[s]!.variants[0], name: '開き目' }, c.slots[s]!.variants.find((v) => variantTag(v.name) === 'closed')!], active: 1 }])) } };
  const nap = watch(asleep, motion({ duration: 1, tracks: blink })), pressed = nap.find((r) => !r.shut || Math.abs(r.sy - 1) > 1e-6);
  check('まぶたの境目: 今の絵が「閉じ」の目は、「開き」の絵があっても、まばたきの間ずっとつぶれない', !pressed && nap.length === 240, pressed ? `${pressed.t.toFixed(3)} 秒で ${pressed.sy.toFixed(3)}` : `${nap.length} 時刻`);
  // 組み込みの動き: いつもの顔のまぶたは動かないので、開いた絵は決まった値・閉じた絵は 1
  let eyes = 0, spots = 0, mixed = '';
  for (const id of ['front-sd', 'quad-standard']) for (const lid of [0.45, 0.7]) {
    const t = BUILTIN_TEMPLATES.find((x) => x.id === id)!, who = setFace(buildMannequin(t), { lidL: lid, lidR: lid });
    for (const a of PRESET_ANIMATIONS) {
      if (!motionFits(a, t.view, t.family) || a.tracks.some((x) => /^(lid|eye)[LR]$/.test(x.bone) && x.prop !== 'tx') || !a.slotTracks?.some((s) => /^eye[LR]$/.test(s.slot) && s.tags)) continue;
      const flat = rigidFaceMotion(who, t, a);
      for (const s of ['eyeL', 'eyeR']) {
        if (!who.slots[s]?.variants.some((v) => variantTag(v.name) === 'closed')) continue;
        const keys = flat.tracks.find((x) => x.bone === s && x.prop === 'sy')?.keys ?? [{ t: 0, v: 1 }], only = { ...flat, tracks: [] };
        eyes++;
        for (let i = 0; i < a.duration * 120; i++) {
          const at = i / 120, shut = variantTag(pickAttachment(s, who.slots[s], sampleAnimation(only, at).slots[s])?.name ?? '') === 'closed', v = sampleKeys(keys, at);
          spots++;
          if (Math.abs(v - (shut ? 1 : 1 - 0.88 * lid)) > 1e-4) mixed ||= `${id}/${a.id} ${s} まぶた ${lid}: ${at.toFixed(3)} 秒の${shut ? '閉じた絵' : '開いた絵'}が ${v.toFixed(3)}`;
        }
      }
    }
  }
  check('まぶたの境目: 組み込みの動きの全部で、いつもの顔のまぶたと閉じ目が混ざらない', !mixed && eyes > 50, mixed || `目 ${eyes}・${spots} 時刻`);
  // 変えない物: 「閉じ」の絵の無い目・まぶたの動いていない動き（目に自分の伸び縮みがあって、印で閉じる物）は、格子のキーを直線でつないだまま
  const bare: RigCharacter = { ...c, slots: { ...c.slots, eyeL: { variants: c.slots.eyeL!.variants.filter((v) => variantTag(v.name) !== 'closed'), active: 0 } } };
  const tags: SwapKey[] = [{ t: 0.51, tag: 'closed' }, { t: 1.4, tag: null }], stretch: BoneTrack = { bone: 'eyeL', prop: 'sy', keys: [{ t: 0, v: 1 }, { t: 1, v: 1.3 }, { t: 2, v: 1 }] };
  const kept = ([[bare, lids([{ t: 0, v: 0 }, { t: 0.7, v: 1 }, { t: 2, v: 0 }]), 'まぶた'], [setFace(bare, { lidL: 0.5 }), [], 'いつもの顔'], [c, [{ bone: 'faceTurn', prop: 'tx', keys: [{ t: 0, v: 0.3 }] }, stretch], '自分の伸び縮み']] as [RigCharacter, BoneTrack[], string][])
    .filter(([who, tracks]) => { const a = motion({ tracks, slotTracks: [{ slot: 'eyeL', tags }] }), keys = line(rigidFaceMotion(who, front, a)); return keys.length !== 31 || keys.some((k) => k.ease !== 'linear' || Math.abs(k.v - (rigidFace(who, front, sampleAnimation(a, k.t)).bones.eyeL?.sy ?? 1)) > 1e-5); });
  check('まぶたの境目: 「閉じ」の絵の無い目と、まぶたの動いていない動きのキーは、前のまま', kept.length === 0, kept.map(([, , label]) => label).join());
}

// ---- 1c. 同じ境目を DragonBones で: 30 コマのキーを直線でつなぐのは、「閉じ」の絵と替わらない間だけ -----------------------
{
  interface DbKey { duration: number; tweenEasing?: number; y?: number; value?: number }
  interface DbAnim { duration: number; bone: { name: string; translateFrame?: DbKey[]; rotateFrame?: DbKey[]; scaleFrame?: DbKey[] }[]; slot: { name: string; displayFrame?: DbKey[]; colorFrame?: DbKey[] }[] }
  interface DbEye { shut: boolean; sy: number; f: number }
  const c = cast(), lids = (keys: Key[], sides = ['lidL', 'lidR']): BoneTrack[] => sides.map((bone) => ({ bone, prop: 'ty', keys }));
  /** 再生側の読み方（rig-game.test.ts の dbKey と同じ）: tweenEasing 0 = 次のキーへ直線・無い = 次のキーまで止める。f = コマ（小数も）。 */
  const at = (keys: DbKey[] | undefined, f: number, rest: number, get: (k: DbKey) => number): number => {
    if (!keys) return rest;
    let i = 0, from = 0;
    while (i + 1 < keys.length && f >= from + keys[i].duration) from += keys[i++].duration;
    return i + 1 < keys.length && keys[i].tweenEasing === 0 ? get(keys[i]) + ((get(keys[i + 1]) - get(keys[i])) * (f - from)) / keys[i].duration : get(keys[i]);
  };
  const build = (who: RigCharacter, anims: RigAnimation[]): { an: DbAnim; eye(slot: string): DbEye[] }[] => {
    const job: RigExportJob = { ...RIG_EXPORT_DEFAULT, kind: 'dragonbones', auto: still }, look = collectLook(who, front, job, anims), atlas = planAtlas(look, 1, 4096);
    const arm = (JSON.parse(buildDragonBones({ job, character: who, template: front, anims, look, atlas, pageNames: atlas.layout.pages.map((_, i) => `p${i}.png`), name: 'x' }).ske) as { armature: { skin: { slot: { name: string; display: ({ name: string } | null)[] }[] }[]; animation: DbAnim[] }[] }).armature[0];
    // 1/240 秒ごと（1 コマを 8 つに分ける）に見た、目の絵と縦の倍率
    return arm.animation.map((an) => ({ an, eye: (slot) => Array.from({ length: an.duration * 8 }, (_, i): DbEye => {
      const f = i / 8, art = arm.skin[0].slot.find((x) => x.name === slot)!.display[at(an.slot.find((x) => x.name === slot)?.displayFrame, f, 0, (k) => k.value ?? 0)];
      return { f, shut: variantTag(art?.name.slice(slot.length + 1) ?? '') === 'closed', sy: at(an.bone.find((x) => x.name === slot)?.scaleFrame, f, 1, (k) => k.y ?? 1) };
    }) }));
  };
  /** つなぐのをやめたキー（最後のキーは除く）の場所。 */
  const cuts = (an: DbAnim): string[] => [...an.bone.flatMap((b) => (['translateFrame', 'rotateFrame', 'scaleFrame'] as const).map((k) => [`${b.name}.${k}`, b[k]] as const)), ...an.slot.map((x) => [`${x.name}.colorFrame`, x.colorFrame] as const)]
    .flatMap(([name, keys]) => (keys ?? []).slice(0, -1).flatMap((k, i, all) => (k.tweenEasing === 0 ? [] : [`${name}@${all.slice(0, i).reduce((n, q) => n + q.duration, 0)}+${k.duration}`])));
  const blink = lids([{ t: 0, v: 0 }, { t: 0.4, v: 1 }, { t: 0.6, v: 1 }, { t: 1, v: 0 }]);
  for (const loop of [false, true]) {
    const [r] = build(c, [motion({ duration: 1, loop, tracks: blink })]), rows = r.eye('eyeL'), label = loop ? '繰り返し' : '1 回';
    const from = rows.findIndex((x) => x.shut), to = rows.map((x) => x.shut).lastIndexOf(true), down = rows.slice(0, from), up = rows.slice(to + 1);
    const back = down.find((x, i) => i > 0 && x.sy > down[i - 1].sy + 1e-6) ?? up.find((x, i) => i > 0 && x.sy < up[i - 1].sy - 1e-6), flat = rows.slice(from, to + 1).find((x) => !x.shut || x.sy !== 1);
    check(`DragonBones のまぶたの境目（${label}）: 閉じるまで目が開き直さず、閉じた絵はつぶれず、開き始めてから閉じ直さない`, from > 0 && up.length > 0 && !back && !flat && down[down.length - 1].sy < 0.3 && up[0].sy < 0.3, back ?? flat ? `${((back ?? flat)!.f / 30).toFixed(3)} 秒で ${(back ?? flat)!.sy.toFixed(3)}` : `閉じる直前 ${down[down.length - 1].sy}・開いた直後 ${up[0].sy}`);
    check(`DragonBones のまぶたの境目（${label}）: つながないのは、絵が替わる直前の 1 コマだけ`, cuts(r.an).join() === ['eyeL', 'eyeR'].flatMap((s) => [from / 8 - 1, to / 8 + 1 / 8 - 1].map((f) => `${s}.scaleFrame@${f}+1`)).join(), cuts(r.an).join());
  }
  // いつもの顔が半目で、動きの印や名指しで閉じる（半目 = 0.56・閉じた絵 = 1 のどちらかだけ）
  const swaps: SwapKey[][] = [
    [{ t: 0.38, tag: 'closed' }, { t: 1.25, tag: null }], [{ t: 0.41, tag: 'closed' }, { t: 0.45, tag: null }], [{ t: 1.51, tag: 'closed' }], [{ t: 0, tag: 'closed' }, { t: 0.47, tag: null }], [{ t: 0, tag: 'closed' }, { t: 1.96, tag: null }],
    [{ t: 0.33, tag: null, pick: '閉じ目' }, { t: 0.71, tag: null, pick: '笑い目' }, { t: 1.12, tag: 'closed' }, { t: 1.62, tag: 'open' }],
  ];
  const half = build(setFace(c, { lidL: 0.5 }), swaps.flatMap((tags, i) => [false, true].map((loop) => motion({ id: `user-${i}${loop}`, name: `${i}${loop}`, loop, slotTracks: ['eyeL', 'eyeR'].map((slot) => ({ slot, tags })) }))));
  const rows = half.flatMap((r, i) => r.eye('eyeL').map((x) => ({ ...x, i }))), odd = rows.find((x) => x.sy !== (x.shut ? 1 : 0.56));
  check('DragonBones のまぶたの境目: いつもの顔が半目でも、替わる所で半目と閉じ目が混ざらない', !odd && rows.filter((x) => x.shut).length > 1000 && rows.filter((x) => !x.shut).length > 2000, odd ? `${odd.i} 番目 ${(odd.f / 30).toFixed(3)} 秒の${odd.shut ? '閉じた絵' : '半目'}が ${odd.sy}` : `${rows.length} 時刻`);
  check('DragonBones のまぶたの境目: まぶたを使わない右目は、印で閉じてもつながないキーが無い', half.every((r) => cuts(r.an).every((x) => x.startsWith('eyeL.scaleFrame@')) && cuts(r.an).length > 0), half.flatMap((r) => cuts(r.an)).filter((x) => !x.startsWith('eyeL')).join());
  // 組み込みの「ウインク」: 閉じる手前と開く手前
  const [wink] = build(c, [PRESET_ANIMATIONS.find((a) => a.id === 'face-wink')!]), eye = wink.eye('eyeR'), jump = eye.find((x, i) => i > 0 && i % 8 !== 0 && Math.abs(x.sy - eye[i - 1].sy) > 0.05);
  check('DragonBones の「ウインク」: コマの間で目が跳ばず、閉じた絵はつぶれない', !jump && eye.some((x) => x.shut) && eye.every((x) => !x.shut || x.sy === 1), jump ? `${(jump.f / 30).toFixed(3)} 秒で ${jump.sy.toFixed(3)}` : cuts(wink.an).join());
  // 目に自分の伸び縮みがあって印で閉じる動き（まぶたは動いていない）は、つないだまま
  const [own] = build(c, [motion({ tracks: [{ bone: 'eyeL', prop: 'sy', keys: [{ t: 0, v: 1 }, { t: 1, v: 1.3 }, { t: 2, v: 1 }] }, ...lids([{ t: 0, v: 0 }, { t: 1, v: 1 }], ['lidR'])], slotTracks: [{ slot: 'eyeL', tags: [{ t: 0.51, tag: 'closed' }, { t: 1.4, tag: null }] }] })]);
  check('DragonBones のまぶたの境目: まぶたの動いていない目は、印で閉じても、前のまま直線でつなぐ', cuts(own.an).every((x) => x.startsWith('eyeR.scaleFrame@')) && cuts(own.an).length === 1 && own.an.bone.find((b) => b.name === 'eyeL')!.scaleFrame!.length > 5, cuts(own.an).join());
  // つぶすかは、出ている絵で決まる（rig-face.test.ts の rigidFace と同じ決まりが、両方の書き出しに出る）: 半目 0.6 で、閉じの印が付いて外れる動き
  const shutAt = c.slots.eyeL!.variants.findIndex((v) => variantTag(v.name) === 'closed'), only = (keep: number): RigCharacter => ({ ...c, slots: { ...c.slots, eyeL: { variants: [c.slots.eyeL!.variants[keep]], active: 0 } } });
  const marks = motion({ slotTracks: [{ slot: 'eyeL', tags: [{ t: 0.5, tag: 'closed' }, { t: 1.2, tag: null }] }] });
  for (const [label, who, want] of [['今の絵が「閉じ」の目はつぶれない', setActive(c, 'eyeL', shutAt), 1], ['「閉じ」の絵しか無い目もつぶれない', only(shutAt), 1], ['「閉じ」の絵の無い目は、印が付いてもつぶれたまま', only(0), 0.472]] as [string, RigCharacter, number][]) {
    const w = setFace(who, { lidL: 0.6 }), hero = new RigAsset(docOf(w, [marks])).create({ auto: still }), db = build(w, [marks])[0].eye('eyeL').map((x) => x.sy);
    const web = db.map((_, i) => { hero.seek(i / 240); hero.update(0); const m = hero.items().find((x) => x.slot === 'eyeL')!.matrix; return Math.hypot(m[2], m[3]); });
    const far = (list: number[]): number => list.reduce((n, v) => (Math.abs(v - want) > Math.abs(n - want) ? v : n), want);
    check(`半分閉じたまぶた: ${label}（Web・DragonBones とも、どの時刻も）`, db.length === 480 && Math.abs(far(web) - want) < 1e-3 && Math.abs(far(db) - want) < 1e-3, `欲しい値 ${want}・一番遠い値 Web ${far(web).toFixed(3)} / DragonBones ${far(db).toFixed(3)}`);
  }
}

// ---- 2. 名前の読みの語: player = 正本（types.ts の VARIANT_TAG_WORDS）-----------------------------
{
  // 元の絵が無く、色の写しだけが 2 枚当たる時は、名前の読みで選ぶ（ここだけ player が自分で名前を読む）
  const words = [...VARIANT_TAG_WORDS.closed, ...VARIANT_TAG_WORDS.open, '閉眼', '半目', 'い', 'ん', 'mouth', 'n', 'small', '笑い目', 'Blink', 'ｂｌｉｎｋ', 'closed eye', '閉', 'shut', 'mouth.a', '口：い', '口［う］', '口【え・小】', 'お1', 'n２', 'viseme_aa', '口:1'];
  const tails = ['（左の目のほう） 赤', '（小） 赤', '（開き） 赤', '（閉じ） 赤', '（とじ目のほう） 赤', ' 赤', '（い） 赤い'];
  let cases = 0, wrong = '';
  for (const slot of ['eyeL', 'mouth']) for (const w of words) for (const p of tails) for (const q of tails) {
    if (p === q) continue;
    const list: Attachment[] = ['基本 赤', `${w}${p}`, `${w}${q}`].map((name, i) => ({ id: `v${i}`, name, image: solid(1, 1, 0), x: 0, y: 0 }));
    const skins: Skin[] = [{ id: 's', name: 's', pick: { [slot]: 'v0' }, alts: { [slot]: ['v1', 'v2'] } }];
    const doc = {
      format: 'assetmaker-rig', version: 1, unit: 1, origin: { x: 0, y: 0 }, pages: [], motions: [], auto: {}, skins, bones: [{ id: 'root', name: 'r', parent: null, x: 0, y: 0 }],
      slots: [{ id: slot, name: slot, bone: 'root', z: 0, images: ['v0', 'v1', 'v2'], use: 'v0' }],
      images: list.map((v) => { const m = mouthName(v.name); return { id: v.id, name: v.name, tag: variantTag(v.name), ...(m.shape ? { shape: m.shape } : {}), ...(m.half ? { half: true } : {}), page: 0, src: [0, 0, 1, 1], at: [0, 0, 1, 1] }; }),
    } as unknown as RigDoc;
    const asset = new RigAsset(doc);
    const hero = asset.create({ play: null }) as unknown as { _imageOf(s: unknown, w: SlotWant): { id: string } | null };
    const content = { variants: list, active: 0 };
    const a = pickAttachment(slot, content, { pick: w }, wornAlts(skins, slot, content)), b = hero._imageOf(asset.slots[0], { pick: w });
    cases++;
    if (a?.id !== b?.id) wrong ||= `${slot} 名指し「${w}」 [${list.map((v) => v.name).join(' | ')}] → 本体 ${a?.name} / player ${asset.image(b?.id ?? '')?.name}`;
  }
  check('player の名前の読みは、正本の語と同じ', !wrong && cases > 1000, wrong || `${cases} 通り`);
}

// ---- 3. 色違いを着た目: 元の絵を消して、写しだけが残っていても、名指しの間は自動でつぶさない -----------------
{
  // 閉じた絵の無い目は、まばたきで目の骨を縦につぶす。名指しが効いている間は止める（auto.ts の pickHolds）。その「効いている」は、着ている色の写しも見て決める
  let c = buildMannequin(front);
  for (const s of ['eyeL', 'eyeR']) c = setActive(add({ ...c, slots: { ...c.slots, [s]: { variants: [c.slots[s]!.variants[0]], active: 0 } } }, s, ['見開き']), s, 0);
  const d = dyed(c);
  c = d.c;
  for (const s of ['eyeL', 'eyeR']) c = removeAttachment(c, c.slots[s]!.variants.find((v) => v.name === '見開き')!.id);
  const auto = { breath: 0, blink: 1, sway: 0 };
  const held = motion({ loop: true, slotTracks: ['eyeL', 'eyeR'].map((slot) => ({ slot, tags: [{ t: 0, tag: null, pick: '見開き' }] })) });
  for (const [label, over] of [['スキンを選ぶ', { skinIds: [d.skin.id] }], ['着たまま（スキンを選ばない）', {}], ['全部の絵', { allVariants: true }]] as [string, Partial<RigExportJob>][]) {
    const run = (a: RigAnimation): { wrong: string; least: number; name: string | null } => {
      const doc = docOf(c, [a], over);
      const hero = new RigAsset(doc).create({ auto }), st = createAuto(1);
      if (over.allVariants) hero.setSkin(d.skin.id);
      let wrong = '', least = 1;
      for (let i = 0; i < 400; i++) {
        hero.update(0.033);
        const want = solve(c, front, stepAuto(st, c, front, sampleAnimation(a, hero.time()), 0.033, auto)).items, got = hero.items();
        for (const s of ['eyeL', 'eyeR']) {
          const p = want.find((x) => x.slot === s), q = got.find((x) => x.slot === s);
          if (p?.attachment.name !== q?.image.name || !p || !q || p.m.some((v, k) => Math.abs(v - q.matrix[k]) > 1e-2)) wrong ||= `${i} コマ目 ${s} 本体 ${p?.attachment.name} ${p?.m[3].toFixed(3)} / player ${q?.image.name} ${q?.matrix[3].toFixed(3)}`;
          if (q) least = Math.min(least, Math.hypot(q.matrix[2], q.matrix[3]));
        }
      }
      return { wrong, least, name: nameIn(hero.items(), 'eyeL') };
    };
    // 名指しが無い時のまばたきは、本体は網（まぶた）・player は目の骨の伸び縮みで描くので、行列は比べず、つぶれる事だけを見る
    const on = run(held), off = run(motion({ loop: true }));
    check(`写しだけが残った目（${label}）: 名指しの間はつぶさない（名指しが無ければ、まばたきする）`, !on.wrong && /^見開き.* 赤/.test(on.name ?? '') && on.least > 0.99 && off.least < 0.5, on.wrong || `${on.name}・一番つぶれた時 名指し ${on.least.toFixed(2)} / 無し ${off.least.toFixed(2)}`);
  }
}

// ---- 4. 色違いを着たまま、スキンを選ばずに書き出す: 名指しと口の形も、着ている色の絵になる ---------------------
{
  const { c, skin } = dyed(cast());
  const a = motion({
    loop: true, slotTracks: [
      { slot: 'mouth', tags: [{ t: 0, tag: 'closed', shape: 'n' }, { t: 0.2, tag: 'open', shape: 'a' }, { t: 0.4, tag: 'open', shape: 'i' }, { t: 0.6, tag: null, pick: 'お' }, { t: 0.8, tag: 'open', shape: 'u', level: 0.3 }, { t: 1, tag: null }, { t: 1.2, tag: 'open' }] },
      { slot: 'eyeL', tags: [{ t: 0.3, tag: null, pick: '笑い目' }, { t: 1.1, tag: null }, { t: 1.4, tag: 'closed' }] },
    ],
  });
  const bare = docOf(c, [a]);
  check('着たまま: 選んでいないスキンは一覧に出さない', bare.skins.length === 0);
  for (const [label, doc] of [['スキンを選ばない', bare], ['スキンを選ぶ', docOf(c, [a], { skinIds: [skin.id] })], ['この色を含まないスキンを選ぶ', docOf(c, [a], { skinIds: [c.skins[0].id] })]] as [string, RigDoc][]) {
    const w = label.startsWith('この色') ? applySkin(c, c.skins[0].id) : c;
    const hero = new RigAsset(doc).create({ auto: still });
    let wrong = '', copies = 0;
    for (let i = 0; i < 40; i++) {
      const t = i * 0.05; hero.seek(t); hero.update(0);
      const want = solve(w, front, sampleAnimation(a, t)).items;
      for (const s of ['mouth', 'eyeL']) if (nameIn(want, s) !== nameIn(hero.items(), s)) wrong ||= `${t.toFixed(2)} ${s} 本体 ${nameIn(want, s)} / player ${nameIn(hero.items(), s)}`;
      if (/ 赤/.test(nameIn(want, 'mouth') ?? '')) copies++; // 目の「笑い目」は写しを作らない絵（recolor.ts の pickedArts）なので、口だけで数える
    }
    check(`着たまま（${label}）: どの時刻も編集画面と同じ絵`, !wrong && copies === (w === c ? 40 : 0), wrong || `口が色の写し ${copies} / 40`);
  }
  // 新しい指し方を使わない動きの中身は、前と同じ（足した項目が無い）
  const old = docOf(c, [motion({ loop: true, slotTracks: [{ slot: 'eyeL', tags: [{ t: 0.3, tag: 'closed' }] }] })]);
  check('着たまま: 印だけの動きには、写しの一覧を足さない', old.slots.every((s) => !('alts' in s)) && bare.slots.filter((s) => 'alts' in s).map((s) => s.id).sort().join() === 'eyeL,mouth', bare.slots.filter((s) => 'alts' in s).map((s) => s.id).join());
}

// ---- 4a. 色違いを着て「基本」を名指し: スキンの今の絵（Skin.alts には無い）も、着ている色のまま。印の絵の無い髪や体も -------------
/** 「基本」だけのキャラクター（印や口の形の絵が 1 枚も無いので、色違いのスキンに alts が付かない）。 */
const plain = (): RigCharacter => { const m = buildMannequin(front); return add(Object.values(m.slots).flatMap((v) => v.variants.slice(1)).reduce((x, v) => removeAttachment(x, v.id), m), 'eyeR', ['笑い目']); };
for (const [nth, twice, alone] of [['', false, false], ['・着たまま作った 2 つ目の色', true, false], ['・印や形の絵が無い', false, true]] as const) {
  const first = dyed(alone ? plain() : cast()), { c, skin } = twice ? dyed(first.c) : first;
  const slots = twice ? ['eyeL', 'hairFront', 'body'] : ['eyeL', 'mouth', 'hairFront', 'body']; // 2 つ目の口の写しは、上限（24 枚）に入らない
  const own = (s: string): string => c.slots[s]!.variants.find((v) => v.id === skin.pick[s])!.name;
  const a = motion({ loop: true, slotTracks: [...slots.map((slot) => ({ slot, tags: [{ t: 0.5, tag: null, pick: '基本' }, { t: 1.5, tag: null }] })), { slot: 'eyeR', tags: [{ t: 0.5, tag: null, pick: '笑い目' }] }] });
  check(`名指しの基本${nth}: スキンの一覧（alts）に髪と体は無い・今の絵は一覧に入れない`, slots.filter((s) => skin.alts?.[s]).join() === (alone ? '' : twice ? 'eyeL' : 'eyeL,mouth') && !!skin.alts === !alone && slots.every((s) => !skin.alts?.[s]?.includes(skin.pick[s]!)));
  for (const [label, over, wear] of [['スキンを選ぶ', { skinIds: [skin.id] }, true], ['全部のスキンを選ぶ', { skinIds: c.skins.map((s) => s.id) }, true], ['着たまま（スキンを選ばない）', {}, true], ['全部の絵', { allVariants: true }, true], ['全部の絵・元のスキン', { allVariants: true }, false]] as [string, Partial<RigExportJob>, boolean][]) {
    const w = wear ? c : applySkin(c, c.skins[0].id), doc = docOf(c, [a], over);
    const hero = new RigAsset(doc).create({ auto: still, ...(doc.skins.length ? { skin: wear ? skin.id : c.skins[0].id } : {}) });
    let wrong = '', copies = 0;
    for (let i = 0; i < 40; i++) {
      hero.seek(i * 0.05); hero.update(0);
      const want = solve(w, front, sampleAnimation(a, i * 0.05)).items;
      for (const s of slots) { if (nameIn(want, s) !== nameIn(hero.items(), s)) wrong ||= `${i} ${s} 本体 ${nameIn(want, s)} / player ${nameIn(hero.items(), s)}`; if (/^基本 赤/.test(own(s)) && nameIn(want, s) === own(s)) copies++; }
      if (i >= 10 && nameIn(want, 'eyeR') !== '笑い目') wrong ||= `写しを作っていない絵: ${nameIn(want, 'eyeR')}`;
    }
    check(`名指しの基本（${label}${nth}）: どの時刻も${wear ? '着ている色' : '元の色'}・player も同じ`, !wrong && copies === (wear ? slots.length * 40 : 0), wrong || `色の写し ${copies} / ${slots.length * 40}`);
  }
}
{
  // 番号が付いただけの別の絵（色違いを作る直前に足した、変わる色の無い「前髪 2」）は、着ていても写しに数えない（id は写しの続き番号に見える）
  const grey = solid(12, 8, 0); for (let i = 0; i < grey.data.length; i += 4) grey.data.set([90, 90, 90], i);
  const arts: [string, string, RGBAImage][] = [['hairBack', '前髪', solid(12, 8, 180)], ['eyeL', '基本', solid(6, 6, 180)], ['eyeL', '閉じ', solid(6, 3, 180)], ['hairBack', '前髪', grey]];
  const { c, skin } = dyed(setActive(arts.reduce((x, [slot, name, image]) => addVariant(x, slot, name, image, 280, 100), emptyCharacter(front, 'x', front.width, front.height)), 'hairBack', 1));
  const a = motion({ slotTracks: [{ slot: 'hairBack', tags: [{ t: 0.5, tag: null, pick: '前髪' }, { t: 1.5, tag: null }] }] });
  const got = [{ skinIds: [skin.id] }, {}, { allVariants: true }].map((over) => {
    const doc = docOf(c, [a], over), hero = new RigAsset(doc).create({ auto: still, ...(doc.skins.length ? { skin: skin.id } : {}) });
    return [0.2, 1, 1.8].map((t) => { hero.seek(t); hero.update(0); return `${nameIn(solve(c, front, sampleAnimation(a, t)).items, 'hairBack')}=${nameIn(hero.items(), 'hairBack')}`; }).join();
  });
  check('名指しの基本: 番号が付いただけの塗っていない絵を着ている時は、名指しの絵（元の絵）・player も同じ', !!skin.alts?.eyeL && c.slots.hairBack!.variants.length === 2 && got.every((x) => x === '前髪 2=前髪 2,前髪=前髪,前髪 2=前髪 2'), got.join(' / '));
  // スキンの指す絵が一覧に無いデータ（手で直した JSON など）でも、player は止まらない（そのスロットだけ、何も出さない）
  const doc = docOf(c, [a], { skinIds: [skin.id] }); let lost = '';
  try {
    const hero = new RigAsset({ ...doc, skins: doc.skins.map((s) => ({ ...s, pick: { ...s.pick, hairBack: 'a999' } })) }).create({ auto: still, skin: skin.id });
    lost = [0.2, 1].map((t) => { hero.seek(t); hero.update(0); return `${nameIn(hero.items(), 'hairBack')}・${nameIn(hero.items(), 'eyeL')}`; }).join();
  } catch (e) { lost = String(e); }
  check('player: スキンの指す絵が一覧に無くても、名指しの所で止まらない', /^null・基本 赤 1,null・基本 赤 1$/.test(lost), lost);
}

// ---- 4b. 口の形の印（shape・half）は、要る書き出しにだけ付く（新しい指し方の無いデータは、書き出しのバイトが前と同じ。契約書 §0）------
{
  const mouthOf = (names: string[]): RigCharacter => { const c = buildMannequin(front); return setActive(add({ ...c, slots: { ...c.slots, mouth: { variants: [c.slots.mouth!.variants[0]], active: 0 } } }, 'mouth', names), 'mouth', 0); };
  const flap = motion({ loop: true, duration: 1, slotTracks: [{ slot: 'mouth', tags: [{ t: 0, tag: 'closed' }, { t: 0.3, tag: 'open' }, { t: 0.6, tag: null }] }] });
  const got = ([[['あ', '閉じ'], false], [['あ'], false], [['開き', '閉じ', 'い', 'お'], false], [['い', '閉じ'], true], [['あ', 'ん'], true], [['笑顔'], false]] as [string[], boolean][]).map(([names, need]) => {
    const c = mouthOf(names), doc = docOf(c, [flap]), hero = new RigAsset(doc).create({ auto: still });
    let wrong = '';
    for (const t of [0.1, 0.4, 0.7]) { hero.seek(t); hero.update(0); const w = nameIn(solve(c, front, sampleAnimation(flap, t)).items, 'mouth'), g = nameIn(hero.items(), 'mouth'); if (w !== g) wrong ||= `[${names}] ${t} 本体 ${w} / player ${g}`; }
    return wrong || (doc.images.some((x) => 'shape' in x || 'half' in x) !== need ? `[${names}] の印が${need ? '無い' : '余分'}` : '');
  });
  check('web: 開き・閉じの印だけで決まる口には、形の印を付けない（母音の絵が代わりに出る口には付ける）・どちらも編集画面と同じ絵', got.every((x) => !x), got.filter(Boolean).join(' / ') || `${got.length} 組`);
}

// ---- 5. 合図のコマ番号: いちばん近い時刻のコマ（終わりちょうどは、最後のコマ）-------------------------------
{
  const c = buildMannequin(front);
  let cases = 0, ends = 0, wrong = '';
  for (const loop of [false, true]) for (const fps of RIG_FPS_CHOICES) for (let d = 5; d <= 230; d += 7) {
    const a = motion({ loop, duration: d / 100 });
    const n = frameCount(a, fps);
    const marks = [0, 0.031, a.duration * 0.37, a.duration * 0.5, a.duration - 0.004, a.duration].filter((t) => t >= 0 && t <= a.duration);
    for (const t of marks) {
      const [e] = frameEvents(c, front, { ...a, events: [{ t, name: 'x' }] }, n, fps);
      const far = (i: number): number => Math.abs(frameTime(a, fps, i) - e.t);
      let best = 0; for (let i = 1; i < n; i++) if (far(i) < far(best)) best = i;
      cases++;
      if (far(e.frame) > far(best) + 1e-6) wrong ||= `${loop ? '繰り返し' : '1 回'} 長さ ${a.duration}・${fps} コマ/秒・${n} コマ・合図 ${e.t} → ${e.frame}（近いのは ${best}）`;
      if (t === a.duration) { ends++; if (e.frame !== n - 1) wrong ||= `終わりの合図が最後のコマでない: 長さ ${a.duration}・${fps} コマ/秒 → ${e.frame} / ${n - 1}`; }
    }
  }
  check('合図のコマ番号は、いちばん近い時刻のコマ・終わりちょうどは最後のコマ', !wrong && ends > 300, wrong || `${cases} 件（終わりちょうど ${ends}）`);
  // パーツ別シートも、同じ数え方。再生プログラムでも、そのコマで届く
  const lone: RigCharacter = { ...c, slots: { head: c.slots.head } };
  let marks = 0, lasts = 0, off = '';
  for (const loop of [false, true]) for (const fps of RIG_FPS_CHOICES) for (const duration of [0.92, 1.04, 0.9, 0.62, 0.5]) {
    const a = motion({ loop, duration, events: [{ t: 0, name: 'a' }, { t: duration / 2, name: 'b' }, { t: duration, name: 'c' }] });
    const job: RigExportJob = { ...RIG_EXPORT_DEFAULT, kind: 'parts', fps, scale: 0.1, auto: still };
    const { doc } = planParts({ job, character: lone, template: front, anims: [a], look: collectLook(lone, front, job, [a]), dir: 'x' });
    const got = doc.motions[0].events!.map((e) => e.frame), want = frameEvents(c, front, a, doc.frames, fps).map((e) => e.frame);
    const hero = new PartsAsset(doc).create(), heard: number[] = [];
    hero.on('event', () => { heard.push(hero.frame()); });
    for (let i = 0; i < doc.frames * 4 + 4 && heard.length < 3; i++) hero.update(1 / (fps * 4));
    marks += got.length; if (got[2] === doc.frames - 1) lasts++;
    if (got.join() !== want.join() || heard.join() !== got.join()) off ||= `${loop ? '繰り返し' : '1 回'} 長さ ${duration}・${fps} コマ/秒・${doc.frames} コマ: シートの数え方 ${want} / パーツ別 ${got} / 届いたコマ ${heard}`;
  }
  check('合図（パーツ別）: コマ番号はシートと同じ・終わりちょうどは最後のコマ・再生プログラムもそのコマで知らせる', !off && lasts === marks / 3, off || `${marks} 件`);
}

// ---- 6. パーツ別: 動きの中で勝手に替わる絵は、選ぶ絵の一覧に並べない ----------------------------------------
{
  let c = cast();
  const extra = addCustomSlot(c, '涙', 'head');
  c = addVariant(extra.character, extra.slotId, '小さい', solid(4, 6, 140), 60, 60);
  c = setActive(addVariant(c, extra.slotId, '大きい', solid(6, 10, 160), 60, 60), extra.slotId, 0);
  const talk = motion({
    duration: 1, loop: true, slotTracks: [
      { slot: 'mouth', tags: [{ t: 0, tag: 'closed', shape: 'n' }, { t: 0.2, tag: 'open', shape: 'a' }, { t: 0.4, tag: 'open', shape: 'i' }, { t: 0.6, tag: 'open', shape: 'u' }] },
      { slot: 'eyeL', tags: [{ t: 0.3, tag: null, pick: '笑い目' }] }, { slot: '@涙', tags: [{ t: 0.5, tag: null, pick: '大きい' }] },
    ],
  });
  const plan = (who: RigCharacter, anims: RigAnimation[], over: Partial<RigExportJob> = {}) => {
    const job: RigExportJob = { ...RIG_EXPORT_DEFAULT, kind: 'parts', fps: 10, scale: 0.25, auto: still, ...over };
    const p = planParts({ job, character: who, template: front, anims, look: collectLook(who, front, job, anims), dir: 'x' });
    return { p, names: (id: string): string => p.doc.slots.find((s) => s.id === id)!.variants.map((v) => v.name).join() };
  };
  const now = plan(c, [talk]);
  check('パーツ別: 今の見た目だけなら、形や名前で出る絵を並べない', now.names('mouth') === '基本' && now.names('eyeL') === '基本' && now.names(extra.slotId) === '小さい', `${now.names('mouth')} / ${now.names('eyeL')} / ${now.names(extra.slotId)}`);
  const mouth = now.p.sheets.find((s) => now.p.doc.slots[s.slot].id === 'mouth')!;
  check('パーツ別: 並べなくても、コマの中では形の絵に替わる', mouth.items.map((x) => x?.attachment.name).join() === 'ん,ん,あ,あ,い,い,う（小）,う（小）,う（小）,う（小）', mouth.items.map((x) => x?.attachment.name).join());
  const all = plan(c, [talk], { allVariants: true });
  check('パーツ別: 全部の絵を入れる時は、これまでどおり並べる', all.names('mouth') === '基本,い,う（小）,え,お,ん' && all.names('eyeL') === '基本,笑い目,ウィンク', `${all.names('mouth')} / ${all.names('eyeL')}`);
  // 新しい指し方を使わない動き: 「閉じ」の絵が無く「ん」がある口（閉じの印で「ん」が出る）でも、前と同じ一覧
  let vowel = buildMannequin(front);
  vowel = { ...vowel, slots: { ...vowel.slots, mouth: { variants: [vowel.slots.mouth!.variants[0]], active: 0 } } };
  vowel = setActive(add(vowel, 'mouth', ['い', 'ん']), 'mouth', 0);
  check('パーツ別: 母音の絵だけの口も、印だけの動きなら前と同じ一覧', plan(vowel, [motion({ slotTracks: [{ slot: 'mouth', tags: [{ t: 0.5, tag: 'open' }, { t: 1, tag: 'closed' }] }] })]).names('mouth') === '基本', plan(vowel, [motion({})]).names('mouth'));
  // スキンを選んだ時: どれかのスキンの「今の絵」は並べる
  const worn = plan(c, [talk], { skinIds: c.skins.map((s) => s.id) });
  check('パーツ別: スキンの絵は並べる', worn.names('hairFront') === '基本,ショート' && worn.p.doc.skins.length === 2 && worn.p.doc.skins[1].pick.hairFront === 1, worn.names('hairFront'));
}

// ---- 7. 自分で足したパーツの行（「@名前」）は、どの種類の書き出しでも効く ------------------------------------
{
  // 体から離れた所に、色の決まった四角を置く。前半は「小さい」（青）・後半は名指しで「大きい」（赤）・最後は出さない
  const block = (rgb: [number, number, number]): RGBAImage => { const data = new Uint8ClampedArray(40 * 40 * 4); for (let i = 0; i < data.length; i += 4) data.set([...rgb, 255], i); return { data, width: 40, height: 40 }; };
  let c = buildMannequin(front);
  const extra = addCustomSlot(c, '旗', 'root');
  c = addVariant(addVariant(extra.character, extra.slotId, '小さい', block([0, 0, 255]), 4, 4), extra.slotId, '大きい', block([255, 0, 0]), 4, 4);
  c = setActive(c, extra.slotId, 0);
  const a = motion({ id: 'user-flag', name: '旗', duration: 0.92, slotTracks: [{ slot: '@旗', tags: [{ t: 0.4, tag: null, pick: '大きい' }, { t: 0.8, tag: null, pick: null }] }], events: [{ t: 0.92, name: 'end' }] });
  const raw: PngCodec = { // 画素をそのまま入れる偽の PNG
    encode: async (i) => { const o = new Uint8Array(8 + i.data.length), v = new DataView(o.buffer); v.setUint32(0, i.width); v.setUint32(4, i.height); o.set(i.data, 8); return o; },
    decode: async (b) => { const v = new DataView(b.buffer, b.byteOffset); return { width: v.getUint32(0), height: v.getUint32(4), data: new Uint8ClampedArray(b.slice(8)) }; },
  };
  const engine: ExportEngine = { bake: bakeFrames, solve, itemsBounds, render: renderFrame, applySkin };
  const base: RigExportJob = { ...RIG_EXPORT_DEFAULT, animIds: [a.id], fps: 10, scale: 0.5, auto: still };
  const want = '青青青青赤赤赤赤無無無'; // 11 コマ（0〜0.9 秒と、最後の 0.92 秒）
  /** x, y, w, h の中にある、旗の色。 */
  const flag = (i: RGBAImage, x = 0, y = 0, w = i.width, h = i.height): string => {
    let red = 0, blue = 0;
    for (let v = y; v < y + h; v++) for (let u = x; u < x + w; u++) { const k = (v * i.width + u) * 4, d = i.data; if (d[k + 3] < 250) continue; if (d[k] > 250 && d[k + 1] < 5 && d[k + 2] < 5) red++; else if (d[k] < 5 && d[k + 1] < 5 && d[k + 2] > 250) blue++; }
    return red > 200 && blue === 0 ? '赤' : blue > 200 && red === 0 ? '青' : red + blue === 0 ? '無' : '混';
  };
  const text = (b: Uint8Array): string => new TextDecoder().decode(b);
  const got: Record<string, string> = {};
  const m = measureExport(base, c, front, [a], engine);
  for (const kind of ['sheet', 'godot'] as const) {
    const files = await runExport({ ...base, kind }, c, front, [a], engine, raw);
    const img = await raw.decode(files.find((f) => f.name.endsWith('.png'))!.data), cols = Math.floor(img.width / m.cellW);
    got[kind] = Array.from({ length: m.frames }, (_, i) => flag(img, (i % cols) * m.cellW, Math.floor(i / cols) * m.cellH, m.cellW, m.cellH)).join('');
    const mark = kind === 'sheet' ? JSON.parse(text(files.find((f) => f.name.endsWith('.json'))!.data)).meta.events[0].frame : +/"frame": (\d+)/.exec(text(files.find((f) => f.name.endsWith('.tscn'))!.data))![1];
    check(`合図（${kind}）: 動きの終わりちょうどの合図は、最後のコマに付く`, mark === m.frames - 1, `${mark} / ${m.frames} コマ`);
  }
  {
    const files = await runExport({ ...base, kind: 'sheet', trim: true }, c, front, [a], engine, raw);
    const img = await raw.decode(files.find((f) => f.name.endsWith('.png'))!.data);
    const { frames } = JSON.parse(text(files.find((f) => f.name.endsWith('.json'))!.data)) as { frames: { frame: { x: number; y: number; w: number; h: number } }[] };
    got['詰めたシート'] = frames.map(({ frame: f }) => flag(img, f.x, f.y, f.w, f.h)).join('');
    check('詰めたシート: 同じ絵のコマは同じ場所（3 種類の絵 = 3 か所）', new Set(frames.map((f) => `${f.frame.x},${f.frame.y}`)).size === 3);
  }
  got['連番'] = (await Promise.all((await runExport({ ...base, kind: 'frames' }, c, front, [a], engine, raw)).map(async (f) => flag(await raw.decode(f.data))))).join('');
  {
    const doc = docOf(c, [a]), hero = new RigAsset(doc).create({ auto: still });
    got['Web'] = Array.from({ length: 11 }, (_, i) => { hero.seek(i / 10); hero.update(0); return ({ 小さい: '青', 大きい: '赤' } as Record<string, string>)[nameIn(hero.items(), extra.slotId) ?? ''] ?? '無'; }).join('');
  }
  {
    const job: RigExportJob = { ...base, kind: 'parts' };
    const p = planParts({ job, character: c, template: front, anims: [a], look: collectLook(c, front, job, [a]), dir: 'x' });
    const sh = p.sheets.find((x) => p.doc.slots[x.slot].id === extra.slotId)!, img = await drawPartSheet(p, sh, async () => {});
    check('合図（パーツ別）: 動きの終わりちょうどの合図は、最後のコマに付く', p.doc.motions[0].events?.[0].frame === m.frames - 1, `${p.doc.motions[0].events?.[0].frame} / ${m.frames} コマ`);
    got['パーツ別'] = sh.items.map((_, i) => flag(img, (i % sh.cols) * sh.w, Math.floor(i / sh.cols) * sh.h, sh.w, sh.h)).join('');
  }
  {
    const files = await runGame({ ...base, kind: 'dragonbones' }, c, front, [a], raw, { player: '', partsPlayer: '', demo: '' });
    const arm = JSON.parse(text(files.find((f) => f.name.endsWith('_ske.json'))!.data)).armature[0] as { skin: { slot: { name: string; display: ({ name: string } | null)[] }[] }[]; animation: { slot: { name: string; displayFrame: { duration: number; value: number }[] }[] }[] };
    const show = arm.skin[0].slot.find((x) => x.name === extra.slotId)!.display.map((d) => (d ? (/小さい/.test(d.name) ? '青' : '赤') : '無'));
    // 30 コマ／秒の番号の列 → 0.1 秒ごとの色
    const at: number[] = arm.animation[0].slot.find((x) => x.name === extra.slotId)!.displayFrame.flatMap((k) => Array<number>(Math.max(1, k.duration)).fill(k.value));
    got['DragonBones'] = Array.from({ length: 11 }, (_, i) => { const v = at[Math.min(at.length - 1, i * 3)]; return v < 0 ? '無' : show[v]; }).join('');
  }
  const wrong = Object.entries(got).filter(([, v]) => v !== want);
  check('自分で足したパーツの行は、シート・Godot・詰めたシート・連番・Web・パーツ別・DragonBones の全部で、同じコマに出る', wrong.length === 0 && Object.keys(got).length === 7, wrong.length ? wrong.map(([k, v]) => `${k} ${v}`).join(' / ') : `${want} × ${Object.keys(got).length} 種類`);
}

console.log(`\n${passes} passed, ${failures} failed`);
if (failures) process.exit(1);
