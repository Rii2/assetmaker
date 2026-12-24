// Run with: node --experimental-strip-types --no-warnings tests/rig-export-pro.test.ts
// 書き出しの強化（pro-contract.md §9）: 再生プログラムと本体の一致・入れる絵の漏れ・DragonBones の番号・合図・音つきの動画（偽の符号化器）・
// 詰めたシート・60 コマ・09 一括。前の書き出しとのバイトの一致は tests/rig-export-pin.test.ts。
import { readFileSync } from 'node:fs';
import { RigAsset } from '../src/rig/web/amrig-player.js';
import type { RigDoc } from '../src/rig/web/amrig-player.js';
import { mouthName, pickAttachment, variantTag, wornAlts } from '../src/rig/family.ts';
import { bezierEase } from '../src/rig/curve.ts';
import { collectLook, planAtlas, shownFor, swapKeys } from '../src/rig/export/look.ts';
import { buildWebDoc, motionEvents, webJson } from '../src/rig/export/web.ts';
import { measureExport, runExport } from '../src/rig/export/run.ts';
import type { ExportEngine } from '../src/rig/export/run.ts';
import { runGame } from '../src/rig/export/game.ts';
import { planParts } from '../src/rig/export/partsheet.ts';
import type { GameFiles } from '../src/rig/export/game.ts';
import { motionSound } from '../src/rig/export/sound.ts';
import { webCodecsVideo } from '../src/rig/export/video.ts';
import type { VideoFactory, VideoOptions } from '../src/rig/export/video.ts';
import { decodePng, encodePng, streamDeflate, streamInflate } from '../src/rig/png-browser.ts';
import { bakeFrames, createAuto, stepAuto } from '../src/rig/auto.ts';
import { frameTime, readAhead, sampleAnimation } from '../src/rig/anim.ts';
import { DEFORM_DEFAULT } from '../src/rig/deform/plan.ts';
import { solve } from '../src/rig/skeleton.ts';
import { itemsBounds, renderFrame } from '../src/rig/raster.ts';
import { rigidFace } from '../src/rig/face/warp.ts';
import { addCustomSlot, addSkin, addVariant, applySkin, setActive } from '../src/rig/character.ts';
import { buildMannequin } from '../src/rig/mannequin.ts';
import { BUILTIN_TEMPLATES } from '../src/rig/templates.ts';
import { PRESET_ANIMATIONS } from '../src/rig/presets/index.ts';
import { batchBuild, parseRigSettings, pickMotions, RIG_BATCH_DEFAULT, RIG_BATCH_VERSION } from '../src/batch/rig-model.ts';
import { RIG_EXPORT_DEFAULT, RigError } from '../src/rig/types.ts';
import type { Attachment, PngCodec, RigAnimation, RigCharacter, RigExportFile, RigExportJob, RigExportSound, RigTemplate, Skin, SlotWant } from '../src/rig/types.ts';
import type { RGBAImage } from '../src/core/types.ts';

let passes = 0;
let failures = 0;
function check(name: string, ok: boolean, detail = ''): void {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
  if (ok) passes++; else failures++;
}
let seed = 20261223;
const R = (): number => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
const I = (n: number): number => Math.floor(R() * n);

const png: PngCodec = { encode: (i) => encodePng(i, streamDeflate), decode: (b) => decodePng(b, streamInflate) };
const read = (f: string): string => readFileSync(new URL(`../src/rig/web/${f}`, import.meta.url), 'utf8');
const GAME: GameFiles = { player: read('amrig-player.js'), partsPlayer: read('amparts-player.js'), demo: read('demo.html') };
const ENGINE: ExportEngine = { bake: bakeFrames, solve, itemsBounds, render: renderFrame, applySkin };
const dec = new TextDecoder();
const find = (files: readonly RigExportFile[], re: RegExp): RigExportFile => { const f = files.find((x) => re.test(x.name)); if (!f) throw new Error(`${re} がありません: ${files.map((x) => x.name).join(', ')}`); return f; };
const jsonOf = <T>(files: readonly RigExportFile[], re: RegExp): T => JSON.parse(dec.decode(find(files, re).data)) as T;
const solid = (w: number, h: number, c: number): RGBAImage => { const data = new Uint8ClampedArray(w * h * 4); for (let i = 0; i < data.length; i += 4) data.set([c, 90, 200 - (c % 200), 255], i); return { data, width: w, height: h }; };

const front = BUILTIN_TEMPLATES.find((t) => t.id === 'front-sd')!;
const preset = (id: string): RigAnimation => PRESET_ANIMATIONS.find((a) => a.id === id && a.views.includes('front'))!;
const motion = (over: Partial<RigAnimation>): RigAnimation => ({ version: 1, id: 'user-1', name: '口', family: 'humanoid', views: ['front'], duration: 1, loop: true, tracks: [], builtin: false, ...over });

// ---- 1. 再生プログラムの絵の選び方 = pickAttachment（総当たり）----------------------------------
{
  const LONG = 'ながいなまえ'.repeat(6) + '笑い目４'; // 40 字。写しは、元の名前の側が詰めてある
  const NAMES = ['基本', '閉じ', '閉じ（半）', '開き', '開き 半分', 'あ', 'あ（小）', 'い', '口_う', 'え', 'お（半）', 'ん', 'mouth-A', '笑い目', 'ぽかん', '基本 2', '基本（冬）', LONG];
  const copies = (n: string): string[] => [' 赤', '（開き） 緑'].map((t) => n.slice(0, 40 - t.length) + t);
  const image = (v: Attachment) => { const m = mouthName(v.name); return { id: v.id, name: v.name, tag: variantTag(v.name), ...(m.shape ? { shape: m.shape } : {}), ...(m.half ? { half: true } : {}), page: 0, src: [0, 0, 1, 1], at: [v.x, v.y, 1, 1] }; };
  const picks: (string | null | undefined)[] = [undefined, null, 'ない名前', '開き', 'あ', 'ａ', 'Mouth-A', '笑い目', 'あ 赤', '閉じ', '基本', '基本 2', LONG];
  const wants: SlotWant[] = [];
  for (const tag of [undefined, null, 'open', 'closed'] as const) for (const shape of [undefined, 'a', 'i', 'u', 'e', 'o', 'n'] as const) for (const level of [undefined, 0.2, 0.5, 1]) for (const pick of picks) {
    wants.push({ ...(tag !== undefined ? { tag } : {}), ...(shape ? { shape } : {}), ...(level !== undefined ? { level } : {}), ...(pick !== undefined ? { pick } : {}) });
  }
  let cases = 0, wrong = '', picked = 0, owned = 0, dyed = 0, bare = 0, cut = 0;
  for (let n = 0; n < 400; n++) {
    const slot = n % 4 === 0 ? 'eyeL' : 'mouth';
    const base = NAMES.filter(() => R() < (n % 3 === 0 ? 0.12 : 0.35));
    if (base.length === 0) base.push(NAMES[I(NAMES.length)]);
    const names = [...base, ...base.filter(() => R() < 0.3).flatMap((x) => copies(x).filter(() => R() < 0.6))].sort(() => R() - 0.5);
    const list: Attachment[] = names.map((name, i) => ({ id: `v${i}`, name, image: solid(1, 1, 0), x: R() < 0.15 ? 1 : 0, y: 0 }));
    const active = R() < 0.05 ? -1 : I(list.length);
    const alts = list.filter(() => R() < 0.4).map((v) => v.id);
    // 色違いのスキン: 写しの一覧がこのスロットに在る（目・口）か、ほかのスロットにだけ在る（髪など。塗った絵かどうかは id の続き番号でも決まる）か、どこにも無い（色の名前 = スキンの名前だけで決まる）
    const kind = active < 0 ? 1 : R(), far = `v${I(list.length + 6)}`, now = active >= 0 ? list[active].id : '';
    const skins: Skin[] = kind < 0.4 ? [{ id: 's', name: 's', pick: { [slot]: now }, alts: { [slot]: alts } }]
      : kind < 0.7 ? [{ id: 't', name: 't', pick: { [slot]: now } }, { id: 's', name: 's', pick: R() < 0.5 ? { [slot]: now, body: 'v3', eyeR: far } : { eyeR: far, [slot]: now }, alts: { eyeR: ['v99'] } }] : kind < 0.85 ? [{ id: 's', name: ['緑', '緑 2', '赤'][I(3)], pick: { [slot]: now } }] : [];
    const doc = {
      format: 'assetmaker-rig', version: 1, unit: 1, origin: { x: 0, y: 0 }, pages: [], motions: [], auto: {}, skins,
      bones: [{ id: 'root', name: 'r', parent: null, x: 0, y: 0 }],
      slots: [{ id: slot, name: slot, bone: 'root', z: 0, images: list.map((v) => v.id), use: active < 0 ? null : list[active].id }],
      images: list.map(image),
    } as unknown as RigDoc;
    const asset = new RigAsset(doc);
    const hero = asset.create({ play: null }) as unknown as { _imageOf(s: unknown, w: SlotWant | null): { id: string } | null };
    const content = { variants: list, active };
    const worn = wornAlts(skins, slot, content);
    for (const want of [null, ...wants]) {
      // 画面（skeleton.ts の solve）と同じ呼び方
      const a = pickAttachment(slot, content, want, want && (want.tag || want.shape || want.pick) ? worn : undefined);
      const b = hero._imageOf(asset.slots[0], want);
      cases++;
      if (a && active >= 0 && a.id !== list[active].id) picked++;
      if (a && worn?.includes(a.id) && want) owned++;
      if (a && worn && want?.pick && a.name !== want.pick && a === list[active] && !worn.includes(a.id) && list.some((v) => v.name === want.pick)) { dyed++; if (!skins.some((s) => s.alts)) bare++; }
      if (a && want?.pick === LONG && a.name !== LONG && LONG.startsWith(a.name.slice(0, 30))) cut++;
      if ((a?.id ?? null) !== (b?.id ?? null)) wrong ||= `${slot} [${names.join(',')}] active ${active} alts ${alts.join()} ${JSON.stringify(want)} → 本体 ${a?.name} / player ${asset.image(b?.id ?? '')?.name}`;
    }
  }
  check('player の絵の選び方は pickAttachment と同じ（絵の組み合わせ × 欲しい絵の組み合わせ）', !wrong && cases > 300000 && picked > 10000 && owned > 1000 && dyed > 400 && bare > 50 && cut > 50, wrong || `${cases} 通り（今の絵でない物を選んだ ${picked}・色の写し ${owned}・着ている色の今の絵 ${dyed}、うち一覧の無いスキン ${bare}・名前の側を詰めた写し ${cut}）`);
}

// ---- 2. 自由な曲線: player = bezierEase ------------------------------------------------------
{
  let worst = 0, cases = 0;
  for (let n = 0; n < 200; n++) {
    const curve = [R(), R() * 3 - 1, R(), R() * 3 - 1] as const;
    const doc = {
      format: 'assetmaker-rig', version: 1, unit: 100, origin: { x: 0, y: 0 }, pages: [], skins: [], slots: [], images: [], auto: {},
      bones: [{ id: 'root', name: 'r', parent: null, x: 0, y: 0 }],
      motions: [{ id: 'm', name: 'm', duration: 1, loop: false, bones: { root: { tx: [[0, 0, [...curve]], [1, 1]] } } }],
    } as unknown as RigDoc;
    const hero = new RigAsset(doc).create({ auto: { breath: 0, blink: 0, sway: 0 } });
    for (let k = 0; k <= 20; k++) {
      hero.seek(k / 20);
      hero.update(0);
      worst = Math.max(worst, Math.abs(hero.point('root')!.x / 100 - bezierEase(curve, k / 20)));
      cases++;
    }
  }
  check('player の自由な曲線は bezierEase と同じ値', worst < 1e-9 && cases > 4000, `${cases} 点・最大の差 ${worst.toExponential(1)}`);
}
// 倍率（sx・sy）だけは、曲線が行き過ぎても 0.01 で止まる: player も、コマに焼く書き出しも、編集画面（sampleAnimation）と同じ
{
  const c = buildMannequin(front), auto = { breath: 0, blink: 0, sway: 0 };
  let cases = 0, off = 0, held = 0, wrong = '';
  for (let n = 0; n < 60; n++) {
    const curve = [R(), R() * 3 - 1, R(), R() * 3 - 1].map((v) => Math.round(v * 1000) / 1000) as [number, number, number, number], v = (): number => Math.round((R() < 0.15 ? -R() : R() < 0.4 ? R() * 0.06 : R()) * 1e5) / 1e5;
    const keys = [{ t: 0, v: v(), curve }, { t: 1, v: v() }], a = motion({ id: 'm', loop: false, tracks: [{ bone: 'head', prop: 'sx', keys }, { bone: 'armUpperL', prop: 'sy', keys }, { bone: 'armUpperR', prop: 'rot', keys }] });
    const job: RigExportJob = { ...RIG_EXPORT_DEFAULT, kind: 'web', auto }, look = collectLook(c, front, job, [a]), atlas = planAtlas(look, 1, 4096);
    const doc = JSON.parse(webJson(buildWebDoc({ job, character: c, template: front, anims: [a], look, atlas, pageNames: atlas.layout.pages.map((_, i) => `p${i}.png`) }))) as RigDoc, hero = new RigAsset(doc).create({ play: doc.motions[0].id, auto });
    for (let k = 0; k <= 40; k++) {
      const t = k / 40, pose = sampleAnimation(a, t), want = solve(c, front, pose).items;
      hero.seek(t); hero.update(0);
      const got = hero.items(), free = keys[0].v + (keys[1].v - keys[0].v) * bezierEase(curve, t);
      if (keys.every((q) => q.v > 0) && free < 0 && pose.bones.head.sx > 0) held++;
      want.forEach((x, i) => { cases++; const q = got[i].matrix; if (x.slot !== got[i].slot || q.some((y, j) => Math.abs(y - x.m[j]) > (j < 4 ? 1e-4 : 0.05))) { off++; wrong ||= `${JSON.stringify(keys)} ${t} ${x.slot} ${x.m.map((y) => y.toFixed(4)).join()} / ${q.map((y) => y.toFixed(4)).join()}`; } });
    }
  }
  check('倍率の行き過ぎ: player は編集画面と同じ所で止まる', off === 0 && held > 50, wrong || `${cases} 枚・止めた時刻 ${held}`);
  const back = [0.34, 1.56, 0.64, 1] as [number, number, number, number];
  const squash = motion({ id: 'user-squash', tracks: [{ bone: 'head', prop: 'sx', keys: [{ t: 0, v: 1, curve: back }, { t: 0.5, v: 0.05 }, { t: 1, v: 1 }] }, { bone: 'body', prop: 'sy', keys: [{ t: 0, v: 1 }] }] });
  const db = jsonOf<{ armature: { animation: { bone: { name: string; scaleFrame?: { x: number; y: number }[] }[] }[] }[] }>(await runGame({ ...RIG_EXPORT_DEFAULT, kind: 'dragonbones', auto, animIds: [squash.id] }, c, front, [squash], png, GAME), /_ske\.json$/);
  const xs = db.armature[0].animation[0].bone.find((b) => b.name === 'head')!.scaleFrame!.map((f) => f.x);
  const shot = bakeFrames(c, front, squash, 60, auto).map((p) => p.bones.head.sx);
  check('倍率の行き過ぎ: コマに焼く書き出し（DragonBones・シートや動画のコマ）も 0.01 で止まる', Math.min(...xs) === 0.01 && Math.min(...shot) === 0.01 && shot.length === 60, `${xs.slice(0, 12).join()} / ${Math.min(...shot)}`);
}

// ---- 3. 口の 6 形・名指し・自分のパーツ・色違いを使うキャラクター ----------------------------------
function rich(): { c: RigCharacter; tear: string } {
  let c: RigCharacter = buildMannequin(front);
  const m = c.slots.mouth!.variants[0];
  ['あ', 'い', 'う（小）', 'え', 'お', 'ん'].forEach((name, i) => { c = addVariant(c, 'mouth', name, solid(8 + i, 6, 30 + i), m.x + i, m.y); });
  const e = c.slots.eyeL!.variants[0];
  c = addVariant(c, 'eyeL', '笑い目', solid(9, 4, 120), e.x, e.y);
  const extra = addCustomSlot(c, '涙', 'head');
  c = addVariant(extra.character, extra.slotId, '小さい', solid(4, 6, 140), e.x, e.y + 8);
  c = addVariant(c, extra.slotId, '大きい', solid(6, 10, 160), e.x, e.y + 8);
  c = setActive(c, extra.slotId, 0);
  c = setActive(c, 'mouth', 0);
  c = addSkin(c, '泣き顔');
  return { c, tear: extra.slotId };
}
const talk = motion({
  id: 'user-talk', duration: 2,
  tracks: [{ bone: 'head', prop: 'rot', keys: [{ t: 0, v: 0, curve: [0.34, 1.56, 0.64, 1] }, { t: 1, v: 12, curve: [0.36, 0, 0.66, -0.56] }, { t: 2, v: 0 }] }],
  slotTracks: [
    { slot: 'mouth', tags: [{ t: 0, tag: 'closed', shape: 'n' }, { t: 0.2, tag: 'open', shape: 'a' }, { t: 0.4, tag: 'open', shape: 'i', level: 0.45 }, { t: 0.6, tag: 'open', shape: 'u' }, { t: 0.8, tag: 'open', shape: 'e' }, { t: 1, tag: 'open', shape: 'o', level: 0.3 }, { t: 1.2, tag: null, pick: null }, { t: 1.5, tag: 'open' }, { t: 1.7, tag: null }] },
    { slot: 'eyeL', tags: [{ t: 0.3, tag: null, pick: '笑い目' }, { t: 1.6, tag: null }] },
    { slot: '@涙', tags: [{ t: 0.5, tag: null, pick: '大きい' }, { t: 1.4, tag: null, pick: null }], alpha: [{ t: 0, v: 1 }, { t: 2, v: 0.4, curve: [0.5, 0, 0.5, 1] }], z: [{ t: 1, z: -900 }] },
  ],
});
{
  const { c, tear } = rich();
  for (const skinIds of [[], c.skins.map((s) => s.id)]) {
    const job: RigExportJob = { ...RIG_EXPORT_DEFAULT, kind: 'web', skinIds };
    const anims = [talk];
    const look = collectLook(c, front, job, anims);
    // 漏れ: どのキーが指す絵も、どの見た目でも入っている
    const missing: string[] = [];
    let named = 0;
    for (const w of skinIds.length ? skinIds.map((id) => applySkin(c, id)) : [c]) for (const x of look.slots) for (const k of swapKeys(talk, x.def)) {
      const a = shownFor(w, x.def.id, k);
      if (a) { named++; if (!x.images.some((v) => v.id === a.id)) missing.push(`${x.def.id}/${a.name}`); }
    }
    check(`絵の漏れなし（${skinIds.length ? 'スキンごと' : '今の見た目だけ'}）: どのキーの絵も入る`, missing.length === 0 && named >= 11 && look.slots.find((x) => x.def.id === 'mouth')!.images.length >= 7, missing.join() || `${named} 枚`);
    const atlas = planAtlas(look, 1, 4096);
    const doc = JSON.parse(webJson(buildWebDoc({ job, character: c, template: front, anims, look, atlas, pageNames: atlas.layout.pages.map((_, i) => `p${i}.png`) }))) as RigDoc;
    const d = doc.motions[0];
    check('web: tag の列は [t, tag, shape, level, pick]（省ける後ろは省く）・曲線は配列・「@ 名前」はそのパーツのスロットへ',
      JSON.stringify(d.slots!.mouth.tag![0]) === '[0,"closed","n"]' && JSON.stringify(d.slots!.mouth.tag![2]) === '[0.4,"open","i",0.45]' && JSON.stringify(d.slots!.mouth.tag![6]) === '[1.2,null,null,null,false]' && JSON.stringify(d.slots!.mouth.tag![8]) === '[1.7,null]'
      && JSON.stringify(d.slots!.eyeL.tag![0]) === '[0.3,null,null,null,"笑い目"]' && Array.isArray(d.bones.head.rot![0][2]) && !!d.slots![tear]?.tag && !('@涙' in d.slots!) && doc.version === 1 && !doc.needs,
      JSON.stringify(d.slots!.mouth.tag));
    check('web: 絵に shape・half（在る物だけ）', doc.images.some((x) => x.shape === 'u' && x.half === true) && doc.images.some((x) => x.shape === 'a' && !('half' in x)) && doc.images.some((x) => !('shape' in x)));
    let frames = 0, wrong = '', worst = 0;
    const asset = new RigAsset(doc);
    for (const skin of [null, ...skinIds]) {
      const w = skin ? applySkin(c, skin) : c, auto = { breath: 1, blink: 1, sway: 1 };
      const hero = asset.create({ play: d.id, ...(skin ? { skin } : {}) }), st = createAuto(1);
      for (let i = 0; i < 400; i++) {
        const dt = [0.016, 0.033, 0.05][i % 3];
        hero.update(dt);
        const want = solve(w, front, stepAuto(st, w, front, sampleAnimation(talk, hero.time()), dt, auto)).items, got = hero.items();
        frames++;
        if (want.length !== got.length || want.some((x, k) => x.slot !== got[k].slot || x.attachment.id !== got[k].image.id || Math.abs(x.alpha - got[k].alpha) > 2e-3)) { wrong ||= `${skin} ${hero.time().toFixed(3)} ${want.map((x) => x.attachment.name).join()} / ${got.map((x) => x.image.name).join()}`; continue; }
        want.forEach((x, k) => { const q = got[k].matrix, a = x.attachment; worst = Math.max(worst, Math.hypot((q[0] - x.m[0]) * a.x + (q[2] - x.m[2]) * a.y + q[4] - x.m[4], (q[1] - x.m[1]) * a.x + (q[3] - x.m[3]) * a.y + q[5] - x.m[5])); });
      }
    }
    check('web: 口の形・名指し・自分のパーツ・曲線の動きを、編集画面と同じ絵で再生する', !wrong && worst < 0.2, wrong || `${frames} コマ・最大のずれ ${worst.toFixed(4)} px`);
    // 混ぜている途中も、形と名前の指し方を落とさない
    const two = new RigAsset({ ...doc, motions: [d, { ...d, id: 'other', name: 'other' }] });
    const h = two.create({ play: d.id, auto: { breath: 0, blink: 0, sway: 0 } });
    h.seek(0.25); h.update(0); h.play('other', { fade: 0.2 }); h.update(0.25);
    check('web: 混ぜている途中も口の形が効く', h.items().find((x) => x.slot === 'mouth')!.image.name === 'あ', h.items().find((x) => x.slot === 'mouth')!.image.name);
  }

  // ---- DragonBones: 番号 0〜2 はそのまま・形と名前の絵は後ろ・どのスキンでも編集画面と同じ絵 ----
  for (const allVariants of [false, true]) {
    const job: RigExportJob = { ...RIG_EXPORT_DEFAULT, kind: 'dragonbones', allVariants, skinIds: allVariants ? [] : c.skins.map((s) => s.id), animIds: [talk.id] };
    const files = await runGame(job, c, front, [talk], png, GAME);
    type Disp = { name: string } | null;
    const arm = (jsonOf<{ armature: { skin: { name: string; slot: { name: string; display: Disp[] }[] }[]; animation: { duration: number; slot: { name: string; displayFrame?: { duration: number; value: number }[] }[] }[] }[] }>(files, /_ske\.json$/)).armature[0];
    const poses = bakeFrames(c, front, talk, 30, job.auto).map((p) => rigidFace(c, front, p));
    let wrong = '', cases = 0, extra = 0;
    for (const [si, skin] of arm.skin.entries()) {
      const w = si === 0 ? (allVariants ? c : applySkin(c, c.skins[0].id)) : applySkin(c, c.skins[si - 1].id);
      for (const slot of skin.slot) {
        const frames = arm.animation[0].slot.find((s) => s.name === slot.name)?.displayFrame;
        const values = frames ? frames.flatMap((f) => Array<number>(f.duration || 1).fill(f.value)) : [];
        poses.forEach((p, f) => {
          const value = frames ? values[Math.min(f, values.length - 1)] : 0;
          const item = solve(w, front, p).items.find((x) => x.slot === slot.name);
          if (p.slots[slot.name]?.alpha === 0) return;
          const shown = value < 0 ? null : slot.display[value];
          cases++;
          if (value >= 3) extra++;
          const expect = item ? `${slot.name}_${item.attachment.name}`.replace(/\s+/g, '_') : null;
          if ((shown?.name ?? null) !== expect) wrong ||= `${skin.name}/${slot.name} ${f} 番号 ${value}: ${shown?.name} ≠ ${expect}`;
        });
      }
    }
    const mouth = arm.skin[0].slot.find((s) => s.name === 'mouth')!.display;
    check(`dragonbones（全部の絵 ${allVariants ? '入り' : 'なし'}）: どのコマもどのスキンも、編集画面と同じ絵の番号`, !wrong && cases > 500 && extra > 50 && mouth.length > 3, wrong || `${cases} 件（3 以降 ${extra}）・口の番号 ${mouth.length} 個`);
    check('dragonbones: README に足した番号の説明', /後ろに、選んだ絵の番号を足しています/.test(dec.decode(find(files, /README/).data)));
  }

  // ---- パーツ別: 「@ 名前」の描く順も効く ----
  const parts = jsonOf<{ slots: { id: string }[]; order: unknown[] }>(await runGame({ ...RIG_EXPORT_DEFAULT, kind: 'parts', allVariants: true, animIds: [talk.id], fps: 8, scale: 0.25 }, c, front, [talk], png, GAME), /parts\.json$/);
  check('parts: 自分のパーツの描く順の切り替えが order に入る', parts.order.length > 0 && parts.slots.some((s) => s.id === tear), JSON.stringify(parts.order).slice(0, 80));
}

// ---- 4. 合図 ----------------------------------------------------------------------------------
{
  const c = buildMannequin(front);
  const attack = preset('attack'), walk = preset('walk');
  const copy: RigAnimation = { ...attack, id: 'user-copy', name: '自分の攻撃', builtin: false, baseId: 'attack' };
  check('合図: 複製した攻撃（id は別）も baseId で当たりを持つ', motionEvents(c, front, copy).some((e) => e.name === 'hit') && !motionEvents(c, front, { ...copy, baseId: undefined }).some((e) => e.name === 'hit'));
  check('合図: events が在れば（空でも）それだけ', motionEvents(c, front, { ...walk, events: [] }).length === 0 && motionEvents(c, front, { ...walk, events: [{ t: 0.3, name: 'voice' }] }).map((e) => e.name).join() === 'voice');
  const own: RigAnimation = { ...walk, id: 'user-mark', name: '合図つき', builtin: false, events: [{ t: 0.45, name: 'effect' }, { t: 0.9, name: 'voice' }] };
  const anims = [walk, own, { ...preset('idle') }];
  const job: RigExportJob = { ...RIG_EXPORT_DEFAULT, animIds: anims.map((a) => a.id), fps: 10, scale: 0.25 };
  type Ev = { anim: string; t: number; frame: number; name: string };
  const L = own.name; // シートの中の動きの名前（frameTags と同じ）
  const sheet = jsonOf<{ meta: { events?: Ev[]; frameTags: { name: string; from: number; to: number }[] } }>(await runExport({ ...job, sheetLayout: 'all-in-one' }, c, front, anims, ENGINE, png), /\.json$/);
  const mine = sheet.meta.events!.filter((e) => e.anim === L);
  const count = (n: string): number => { const t = sheet.meta.frameTags.find((x) => x.name === n)!; return t.to - t.from + 1; };
  check('シート: meta.events [{anim, t, frame, name}]（frame は動きの中の番号）', JSON.stringify(mine) === JSON.stringify([{ anim: L, t: 0.45, frame: Math.round((0.45 / walk.duration) * count(L)), name: 'effect' }, { anim: L, t: 0.9, frame: count(L) - 1, name: 'voice' }])
    && sheet.meta.events!.some((e) => e.anim === 'walk' && e.name === 'step') && sheet.meta.events!.every((e) => e.anim !== 'idle' && e.frame >= 0 && e.frame < count(e.anim)), JSON.stringify(mine));
  const per = await runExport(job, c, front, anims, ENGINE, png);
  check('シート（動きごと）: その動きの合図だけ・合図の無い動きは meta.events なし', jsonOf<{ meta: { events?: Ev[] } }>(per, new RegExp(`${L}\\.json$`)).meta.events!.length === 2 && !('events' in jsonOf<{ meta: object }>(per, /idle\.json$/).meta));
  const tscn = dec.decode(find(await runExport({ ...job, kind: 'godot' }, c, front, anims, ENGINE, png), /\.tscn$/).data);
  const line = tscn.split('\n').find((l) => l.startsWith('metadata/events = ')) ?? '';
  const meta = line ? (JSON.parse(line.slice('metadata/events = '.length)) as Record<string, { frame: number; name: string }[]>) : {};
  check('godot: .tscn の節に metadata/events（動きの名前 → [{frame, name}]）', meta[L]?.length === 2 && meta[L][0].name === 'effect' && !!meta.walk && !meta.idle && tscn.indexOf('metadata/events') > tscn.indexOf('[node '), line.slice(0, 120));
}

// ---- 5. 音つきの動画 ---------------------------------------------------------------------------
const RATE = 48000;
const tone = (seconds: number, v = 0.5): Float32Array => new Float32Array(Math.round(seconds * RATE)).fill(v);
const firstAt = (x: Float32Array): number => x.findIndex((v) => v !== 0);
{
  const a = { id: 'm', duration: 1, loop: true };
  const s = (over: Partial<RigExportSound>): RigExportSound => ({ animId: 'm', channels: [tone(2)], offset: 0, volume: 1, ...over });
  const late = motionSound([s({ offset: 0.25, volume: 0.5 })], a, 12, 12)!;
  check('音: offset の分だけ遅れて始まる・音量を掛ける・1 本の音は左右へ', late.l.length === RATE && firstAt(late.l) === 12000 && late.l[20000] === 0.25 && late.r[20000] === 0.25);
  const early = motionSound([s({ channels: [Float32Array.from({ length: RATE }, (_, i) => i / RATE), tone(1, -0.5)], offset: -0.5 })], a, 12, 12)!;
  check('音: offset が負なら音の途中から・2 本は左右・足りない後ろは無音', early.l[0] === 0.5 && early.r[0] === -0.5 && early.l[23999] > 0.99 && early.l[24000] === 0);
  const full = motionSound([s({})], a, 12, 12)!;
  check('音: 動きの長さで切って、終わり 10 ms を下げる', full.l[RATE - 481] === 0.5 && Math.abs(full.l[RATE - 241] - 0.25) < 0.001 && full.l[RATE - 1] === 0);
  const short = motionSound([s({})], { id: 'm', duration: 0.5, loop: false }, 12, 12)!;
  check('音: 繰り返さない動きは 1 周で終わり（後ろは無音）', short.l.length === RATE && short.l[23000] === 0.5 && short.l[30000] === 0);
  const laps = motionSound([s({ offset: 0.1 })], { id: 'm', duration: 0.5, loop: true }, 24, 12)!;
  check('音: 繰り返して動画が長い時は、動きの長さごとに頭から鳴らし直す', laps.l.length === 2 * RATE && [0, 1, 2, 3].every((k) => laps.l[k * 24000 + 4799] === 0 && laps.l[k * 24000 + 4800] === 0.5));
  check('音: コマの丸めの端数は鳴らし直さない', motionSound([s({})], { id: 'm', duration: 0.95, loop: true }, 12, 12)!.l[RATE - 100] === 0);
  check('音: 足し合わせて ±1 に収める・別の動きの音や音量 0 は入れない', motionSound([s({ volume: 2 }), s({ volume: 2 })], a, 12, 12)!.l[100] === 1 && motionSound([s({ animId: 'x' }), s({ volume: 0 })], a, 12, 12) === null && motionSound(undefined, a, 12, 12) === null && motionSound([s({ offset: 5 })], a, 12, 12) === null);

  // run.ts → 動画の作り手
  const c = buildMannequin(front);
  const got: VideoOptions[] = [];
  const fake: VideoFactory = async (o) => { got.push(o); return { add: async () => {}, finish: async () => ({ data: new Uint8Array(1), notes: [] }), close: () => {} }; };
  const anims = [preset('idle'), preset('walk')];
  await runExport({ ...RIG_EXPORT_DEFAULT, kind: 'mp4', animIds: ['idle', 'walk'], fps: 8, scale: 0.25 }, c, front, anims, ENGINE, png, { video: fake, sounds: [{ animId: 'walk', channels: [tone(0.2)], offset: 0.1, volume: 1 }] });
  const frames = bakeFrames(c, front, anims[1], 8, { breath: 1, blink: 1, sway: 1 }).length;
  check('音: hooks.sounds がその動きの動画にだけ渡る（長さ = コマ数 / fps）・音の無い動きは audio の項目ごと無い', got.length === 2 && !('audio' in got[0]) && got[1].audio!.l.length === Math.round((frames / 8) * RATE) && firstAt(got[1].audio!.l) === 4800);
}

// webCodecsVideo を偽の符号化器で（本物の WebCodecs は Node に無い）
{
  const g = globalThis as unknown as Record<string, unknown>;
  const fed: number[] = [];
  let mode: 'ok' | 'broken' | 'none' = 'ok';
  let space: VideoColorSpaceInit | undefined;
  class FakeVideoFrame { close() {} }
  class FakeVideoEncoder {
    static async isConfigSupported() { return { supported: true }; }
    state = 'configured'; encodeQueueSize = 0; private out: (c: unknown, m: unknown) => void;
    constructor(init: { output(c: unknown, m: unknown): void }) { this.out = init.output; }
    configure() {}
    encode(_f: unknown, o: { keyFrame: boolean }) { this.out({ byteLength: 3, copyTo: (d: Uint8Array) => d.set([1, 2, 3]), type: o.keyFrame ? 'key' : 'delta' }, { decoderConfig: { description: new Uint8Array([1, 100, 0, 30, 0xff]), colorSpace: space } }); }
    async flush() {}
    close() { this.state = 'closed'; }
  }
  class FakeAudioData { numberOfFrames: number; data: Float32Array; constructor(o: { numberOfFrames: number; data: Float32Array }) { this.numberOfFrames = o.numberOfFrames; this.data = o.data; } close() {} }
  class FakeAudioEncoder {
    static async isConfigSupported() { return { supported: mode !== 'none' }; }
    state = 'configured'; encodeQueueSize = 0; private init: { output(c: unknown, m: unknown): void; error(e: unknown): void }; private codec = '';
    constructor(init: { output(c: unknown, m: unknown): void; error(e: unknown): void }) { this.init = init; }
    configure(c: { codec: string }) { if (mode === 'broken') throw new Error('壊れた符号化器'); this.codec = c.codec; }
    encode(a: FakeAudioData) {
      for (let i = 0; i < a.numberOfFrames; i++) fed.push(a.data[i]);
      this.init.output({ byteLength: 4, copyTo: (d: Uint8Array) => d.set([9, 9, 9, 9]), duration: this.codec === 'opus' ? 20000 : 21333 }, undefined);
    }
    async flush() {}
    close() { this.state = 'closed'; }
  }
  Object.assign(g, { VideoEncoder: FakeVideoEncoder, VideoFrame: FakeVideoFrame, AudioEncoder: FakeAudioEncoder, AudioData: FakeAudioData });
  const make = async (format: 'mp4' | 'webm', audio?: { l: Float32Array; r: Float32Array }) => {
    fed.length = 0;
    const sink = await webCodecsVideo({ format, fps: 10, width: 8, height: 8, alpha: false, background: [0, 0, 0], ...(audio ? { audio } : {}) });
    for (let i = 0; i < 10; i++) await sink.add(solid(8, 8, 5));
    return sink.finish();
  };
  const l = tone(1, 0); l.fill(0.5, 12000);
  const has = (d: Uint8Array, s: string): boolean => Buffer.from(d).includes(s, 0, 'latin1');
  const mp4 = await make('mp4', { l, r: l });
  const elst = Buffer.from(mp4.data).indexOf('elst');
  check('音つき MP4: AAC のトラックが入り、頭の余り（elst の media_time）1024 を書く・渡した音は頭がずれない', has(mp4.data, 'mp4a') && has(mp4.data, 'soun') && Buffer.from(mp4.data).readUInt32BE(elst + 16) === 1024 && fed.findIndex((v) => v !== 0) === 12000 && fed.length >= RATE && mp4.notes.length === 0, `渡したサンプル ${fed.length}`);
  const webm = await make('webm', { l, r: l });
  check('音つき WebM: Opus のトラックが入る', has(webm.data, 'A_OPUS') && webm.notes.length === 0);
  const silent = await make('mp4');
  check('音を渡さなければ映像だけ', !has(silent.data, 'soun') && fed.length === 0);
  // 色の決まり: 書かないと、画像の回路で復号する Edge と Chrome で WebM の絵が 2 コマ目から止まる
  const plain = await make('webm');
  const colour = Buffer.from([0x55, 0xb0, 0x90, 0x55, 0xb1, 0x81, 6, 0x55, 0xb9, 0x81, 1, 0x55, 0xba, 0x81, 13, 0x55, 0xbb, 0x81, 1]); // 行列 6・狭い幅・伝達 13・原色 1
  space = { primaries: 'bt709', transfer: 'iec61966-2-1', matrix: 'smpte170m', fullRange: false };
  const tinted = await make('webm'), tinted4 = await make('mp4');
  check('WebM: 符号化器の色の決まりを入れ物に書く', Buffer.from(tinted.data).includes(colour) && tinted.data.length > plain.data.length, `${plain.data.length} → ${tinted.data.length} バイト`);
  check('MP4: 色の決まりが在っても、バイトは変わらない', Buffer.from(tinted4.data).equals(silent.data));
  space = { primaries: 'bt709', transfer: 'iec61966-2-1', matrix: null };
  check('WebM: 色の決まりを拾えない時は書かない', !Buffer.from(plain.data).includes(colour.subarray(0, 2)) && Buffer.from((await make('webm')).data).equals(plain.data));
  space = undefined;
  mode = 'none';
  const none = await make('mp4', { l, r: l });
  check('音を入れられない環境: 音なしで作って注記', !has(none.data, 'soun') && none.notes.some((n) => /音なしで作りました/.test(n)) && !none.notes.some((n) => /WAV/.test(n)), none.notes.join());
  mode = 'broken';
  const broken = await make('webm', { l, r: l });
  check('音の符号化に失敗しても、音なしの動画を作って注記', !has(broken.data, 'A_OPUS') && broken.notes.some((n) => /壊れた符号化器/.test(n)), broken.notes.join());
  for (const k of ['VideoEncoder', 'VideoFrame', 'AudioEncoder', 'AudioData']) delete g[k];
}

// ---- 6. 詰めたシート ---------------------------------------------------------------------------
{
  interface Rect { x: number; y: number; w: number; h: number }
  interface Sheet { frames: { filename: string; frame: Rect; rotated: boolean; trimmed: boolean; spriteSourceSize: Rect; sourceSize: { w: number; h: number }; duration: number }[]; meta: { size: { w: number; h: number } } }
  const c = buildMannequin(front);
  const gone: RigAnimation = motion({ id: 'gone', name: '消える', duration: 0.5, loop: false, slotTracks: Object.keys(c.slots).map((slot) => ({ slot, alpha: [{ t: 0, v: 0 }] })) });
  const anims = [preset('walk'), preset('joy'), gone];
  const base: RigExportJob = { ...RIG_EXPORT_DEFAULT, animIds: anims.map((a) => a.id), fps: 8, scale: 0.25, padding: 4 };
  for (const [label, over] of [['動きごと', {}], ['全部 1 枚・スキン・左右反転', { sheetLayout: 'all-in-one', skinIds: c.skins.map((s) => s.id), flipX: true }]] as [string, Partial<RigExportJob>][]) {
    const plain = await runExport({ ...base, ...over }, c, front, anims, ENGINE, png);
    const cut = await runExport({ ...base, ...over, trim: true }, c, front, anims, ENGINE, png);
    let bad = 0, frames = 0, shapeOk = true, small = 0, big = 0;
    for (const f of cut.filter((x) => x.name.endsWith('.json'))) {
      const a = JSON.parse(dec.decode(f.data)) as Sheet, b = jsonOf<Sheet>(plain, new RegExp(`^${f.name.replace(/[.\\]/g, '\\$&')}$`));
      const pa = await png.decode(cut.find((x) => x.name === f.name.replace(/json$/, 'png'))!.data);
      const pb = await png.decode(plain.find((x) => x.name === f.name.replace(/json$/, 'png'))!.data);
      small += pa.width * pa.height; big += pb.width * pb.height;
      if (a.frames.length !== b.frames.length || a.meta.size.w !== pa.width || a.meta.size.h !== pa.height) shapeOk = false;
      a.frames.forEach((q, i) => {
        const o = b.frames[i], cell = new Uint8ClampedArray(q.sourceSize.w * q.sourceSize.h * 4);
        if (!q.trimmed || q.rotated || q.filename !== o.filename || q.duration !== o.duration || q.sourceSize.w !== o.frame.w || q.sourceSize.h !== o.frame.h || q.frame.w !== q.spriteSourceSize.w || q.frame.h !== q.spriteSourceSize.h
          || q.frame.x + q.frame.w > pa.width || q.frame.y + q.frame.h > pa.height) shapeOk = false;
        for (let y = 0; y < q.frame.h; y++) cell.set(pa.data.subarray(((q.frame.y + y) * pa.width + q.frame.x) * 4, ((q.frame.y + y) * pa.width + q.frame.x + q.frame.w) * 4), ((q.spriteSourceSize.y + y) * q.sourceSize.w + q.spriteSourceSize.x) * 4);
        for (let y = 0; y < o.frame.h; y++) for (let x = 0; x < o.frame.w; x++) {
          const u = (y * o.frame.w + x) * 4, v = ((o.frame.y + y) * pb.width + o.frame.x + x) * 4;
          if (cell[u + 3] !== pb.data[v + 3] || (cell[u + 3] > 0 && [0, 1, 2].some((k) => cell[u + k] !== pb.data[v + k]))) bad++;
        }
        frames++;
      });
    }
    check(`詰めたシート（${label}）: 広げ直すと元のコマと同じ画素`, bad === 0 && frames >= 20, `${frames} コマ・違う画素 ${bad}`);
    check(`詰めたシート（${label}）: JSON の形（frame・trimmed・spriteSourceSize・sourceSize・duration）・元より小さい`, shapeOk && small < big, `${small} / ${big} 画素`);
  }
  const still = motion({ id: 'still', name: '止め', duration: 1 });
  const same = jsonOf<Sheet>(await runExport({ ...base, animIds: ['still', 'gone'], sheetLayout: 'all-in-one', trim: true, auto: { breath: 0, blink: 0, sway: 0 } }, c, front, [still, gone], ENGINE, png), /\.json$/);
  const spots = new Set(same.frames.map((f) => `${f.frame.x},${f.frame.y},${f.frame.w},${f.frame.h}`));
  check('詰めたシート: 同じ絵のコマは 1 つの場所を指す・全部透明のコマは 1 画素', same.frames.length > 8 && spots.size === 2 && same.frames[same.frames.length - 1].frame.w === 1 && same.frames[same.frames.length - 1].frame.h === 1, `${same.frames.length} コマ → ${spots.size} か所`);
  const err = await runExport({ ...base, trim: true, maxSheet: 40, scale: 1 }, c, front, anims, ENGINE, png).then(() => null, (e: unknown) => e);
  check('詰めたシート: 詰めても入らなければ too_large', err instanceof RigError && err.code === 'too_large');
}

// ---- 7. 60 コマ -------------------------------------------------------------------------------
{
  const c = buildMannequin(front);
  const walk = preset('walk');
  const run = async (kind: RigExportJob['kind']) => {
    const notes: string[] = [];
    const files = await runExport({ ...RIG_EXPORT_DEFAULT, kind, animIds: ['walk'], fps: 60, scale: 0.25 }, c, front, [walk], ENGINE, png, { onNote: (t) => notes.push(t) });
    return { files, notes };
  };
  const gif = await run('gif');
  const delays: number[] = [];
  const d = gif.files[0].data;
  for (let i = 0; i + 7 < d.length; i++) if (d[i] === 0x21 && d[i + 1] === 0xf9 && d[i + 2] === 4) delays.push(d[i + 4] | (d[i + 5] << 8));
  check('GIF に 60 を選ぶと 50 コマで作り（1 コマ 2/100 秒）、注記する', delays.length === Math.round(walk.duration * 50) && delays.every((x) => x === 2) && gif.notes.length === 1 && /60 コマではなく 50 コマ/.test(gif.notes[0]), `${delays.length} コマ`);
  const seq = await run('frames');
  check('GIF 以外は 60 コマのまま', seq.files.length === Math.round(walk.duration * 60) && seq.notes.length === 0, `${seq.files.length} コマ`);
}

// ---- 8. 09 一括 -------------------------------------------------------------------------------
{
  const own = motion({ id: 'user-own', name: '正面で作った', views: ['front'] });
  const quarter = BUILTIN_TEMPLATES.find((t: RigTemplate) => t.view === 'quarter')!;
  const s = { ...RIG_BATCH_DEFAULT, motions: null };
  check('一括: 正面で作った自分の動きは、斜めでも入る（motionFits）', pickMotions(s, { view: 'quarter' }, quarter, [own]).anims.some((a) => a.id === 'user-own') && !pickMotions(s, { view: 'side' }, quarter, [own]).anims.some((a) => a.id === 'user-own'));
  check('一括: 60 コマの設定を覚える', parseRigSettings('{"fps":60}', BUILTIN_TEMPLATES).fps === 60 && parseRigSettings('{"fps":61}', BUILTIN_TEMPLATES).fps === RIG_BATCH_DEFAULT.fps);
  check('一括: 取り込みは guess: true・order: auto（画面の設定にも掛ける）・版は 3', RIG_BATCH_DEFAULT.build.guess === true && RIG_BATCH_DEFAULT.build.order === 'auto' && parseRigSettings(null, BUILTIN_TEMPLATES).build.order === 'auto'
    && batchBuild({ splitLimbs: false, fillHidden: false, joints: 'fit', guess: false }).guess === true && batchBuild({ splitLimbs: false, fillHidden: false, joints: 'fit' }).joints === 'fit' && RIG_BATCH_VERSION === 3);
}

// ---- コマの絵を読む時刻（契約 §13.7）: コマの頭ちょうどの絵の替わりが、割り算の端数で 1 コマ遅れない ----
{
  const calm = { breath: 0, blink: 0, sway: 0 }; const doll = buildMannequin(front); const soft: RigCharacter = { ...doll, deform: { ...DEFORM_DEFAULT } }; const FPS = [8, 12, 15, 24, 30, 60];
  const word = (p: { slots: Record<string, SlotWant & { z?: number }> }): string => JSON.stringify(Object.keys(p.slots).sort().map((k) => { const s = p.slots[k]; return [k, s.tag ?? null, s.shape, s.level, s.pick, s.z]; }));
  // ステージでその時刻のキーへ止めた時の絵の選び方（ステージはキーの時刻そのものへ止まる）
  const still = (a: RigAnimation, fps: number, i: number): number => { const t = frameTime(a, fps, i); return Math.max(t, ...(a.slotTracks ?? []).flatMap((s) => [...(s.tags ?? []), ...(s.z ?? [])]).map((k) => k.t).filter((k) => Math.abs(k - t) < 1e-9)); };
  const via = (kind: RigExportJob['kind'], c: RigCharacter, a: RigAnimation, fps: number) => { const got: ReturnType<typeof bakeFrames> = []; const e: ExportEngine = { ...ENGINE, bake: (...x) => { const p = bakeFrames(...x); got.push(...p); return p; }, itemsBounds: () => ({ x: 0, y: 0, w: 8, h: 8 }) }; measureExport({ ...RIG_EXPORT_DEFAULT, kind, animIds: [a.id], fps, auto: calm }, c, front, [a], e); return got; };
  const mine = PRESET_ANIMATIONS.filter((a) => a.views.includes('front')); const late: string[] = []; const was: string[] = [];
  for (const c of [doll, soft]) for (const a of mine) for (const fps of FPS) {
    const want = (i: number): string => word(sampleAnimation(a, still(a, fps, i)));
    via('frames', c, a, fps).forEach((p, i) => { if (word(p) !== want(i)) late.push(`${a.name}@${fps} ${i} ${word(p)} ${want(i)}`); });
    if (c === doll) bakeFrames(c, front, a, fps, calm).forEach((p, i) => { if (word(p) !== want(i)) was.push(`${a.name}@${fps} ${i}`); });
  }
  check('書き出しのコマの口・目・重なり順が、ステージでその時刻に止めた絵と同じ（組み込みの全部 × 6 つの速さ × 変形の有無）', late.length === 0 && was.includes('話す@30 45') && was.includes('話す@30 63'), `遅れ ${late.length} ${late[0] ?? ''}・足さなければ ${was.length}（${was.slice(0, 4).join('・')}…）`);
  const talk = preset('talk'); const mouthAt = (kind: RigExportJob['kind'], i: number): string => word(via(kind, doll, talk, 30)[i]);
  const right = [45, 63].map((i) => word(sampleAnimation(talk, still(talk, 30, i))));
  check('画像・シート・GIF・APNG・MP4・WebM・Godot のどれも同じ', (['frames', 'sheet', 'gif', 'apng', 'mp4', 'webm', 'godot'] as const).every((k) => mouthAt(k, 45) === right[0] && mouthAt(k, 63) === right[1])
    && word(bakeFrames(doll, front, talk, 30, calm)[45]) !== right[0]);
  // DragonBones（30 コマ／秒で焼く）: 口の絵の番号が替わるコマ
  const ske = JSON.parse(dec.decode(find(await runGame({ ...RIG_EXPORT_DEFAULT, kind: 'dragonbones', animIds: ['talk'], scale: 0.25, auto: calm }, doll, front, [talk], png, GAME), /_ske\.json$/).data)) as { armature: { animation: { slot: { name: string; displayFrame?: { duration: number; value: number }[] }[] }[] }[] };
  const row = ske.armature[0].animation[0].slot.find((s) => s.name === 'mouth')!.displayFrame!, show = row.flatMap((f) => Array<number>(f.duration).fill(f.value)); const tags = Array.from({ length: Math.round(talk.duration * 30) }, (_, i) => sampleAnimation(talk, still(talk, 30, i)).slots.mouth?.tag ?? null);
  check('DragonBones の口も、同じコマで替わる', tags.every((w, i) => (w === 'open') === ((show[i] ?? row.at(-1)!.value) === 2)) && tags.includes('open'), `${show.join('')} / ${tags.map((w) => (w === 'open' ? 2 : 0)).join('')}`);
  // 絵: 端数で遅れていたコマだけが替わり、ほかのコマは 1 バイトも変わらない（自動の動きも付けて）
  const job: RigExportJob = { ...RIG_EXPORT_DEFAULT, kind: 'frames', animIds: ['talk'], fps: 30, scale: 0.25 }; const raw: ExportEngine = { ...ENGINE, bake: (c, t, _a, fps, m) => bakeFrames(c, t, talk, fps, m) };
  const [now, old] = [await runExport(job, doll, front, [talk], ENGINE, png), await runExport(job, doll, front, [talk], raw, png)];
  const shots = (f: readonly RigExportFile[]): RigExportFile[] => f.filter((x) => x.name.endsWith('.png')); const diff = shots(now).flatMap((f, i) => (Buffer.compare(Buffer.from(f.data), Buffer.from(shots(old)[i].data)) ? [i] : []));
  check('絵が替わるのは、遅れていた 45・63 コマ目だけ（ほかは 1 バイトも同じ）', shots(now).length === Math.round(talk.duration * 30) && diff.join() === '45,63', diff.join());
  const stage = async (i: number): Promise<string> => { const j = { ...job, auto: calm }; const at = still(talk, 30, i); const one = async (e: ExportEngine) => Buffer.from(shots(await runExport(j, doll, front, [talk], e, png))[i].data).toString('base64'); return (await one(ENGINE)) === (await one({ ...ENGINE, bake: (...x) => bakeFrames(...x).map((p, k) => (k === i ? sampleAnimation(talk, at) : p)) })) ? 'o' : 'x'; };
  check('45・63 コマ目の絵が、ステージの静止画と 1 バイトも違わない', (await stage(45)) + (await stage(63)) === 'oo');
  // step のキー（骨・透け）も同じ。次のなめらかな動きは変えない。替わりが無ければ、渡した物をそのまま返す
  const t1 = talk.slotTracks!.find((s) => s.tags)!.tags!.find((k) => { const i = Math.round(k.t * 30); const f = frameTime(talk, 30, i); return f < k.t && k.t - f < 1e-9; })!.t; const at = Math.round(t1 * 30);
  const hop = motion({ duration: talk.duration, tracks: [{ bone: 'head', prop: 'rot', keys: [{ t: 0, v: 0, ease: 'step' }, { t: t1, v: 10, ease: 'linear' }, { t: talk.duration, v: 0 }] }] }); const [a, b] = [readAhead(hop, 30), hop].map((m) => bakeFrames(doll, front, m, 30, calm).map((p) => p.bones.head.rot));
  check('step のキーも遅れない・ほかのコマの骨は少しも動かない', a[at] === 10 && b[at] === 0 && a.every((v, i) => i === at || v === b[i]), `${a[at]}・${b[at]}`);
  // パーツ別のシートも同じコマで替わる（重なり順の入れ替わりで見る）
  const flip = motion({ duration: talk.duration, slotTracks: [{ slot: 'mouth', z: [{ t: 0, z: 0 }, { t: t1, z: -100 }] }] }); const pj: RigExportJob = { ...RIG_EXPORT_DEFAULT, kind: 'parts', animIds: [flip.id], fps: 30, scale: 0.25, auto: calm };
  const order = planParts({ job: pj, character: doll, template: front, anims: [flip], look: collectLook(doll, front, pj, [flip]), dir: 'x' }).doc.order; check('パーツ別のシートの重なり順も、遅れずに替わる', order.length === 1 && order[0].from === at, JSON.stringify(order.map((x) => [x.from, x.to])));
  const walk = preset('walk'); check('替わりの無い動きは、同じ物を返す', readAhead(walk, 24) === walk && readAhead(talk, 24) !== undefined && talk.slotTracks!.some((s) => s.tags?.some((k) => k.t === t1)));
}

console.log(`\n${passes} passed, ${failures} failed`);
if (failures) process.exit(1);
