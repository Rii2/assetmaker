// Run with: node --experimental-strip-types --no-warnings tests/rig-hands.test.ts
// プリセットの動きの手の形（presets/hands.ts）。手の差し替えの絵があるキャラクターでは絵が替わり、無いキャラクターでは何も変わらない。
import { deflateSync } from 'node:zlib';
import { readFileSync } from 'node:fs';
import { addVariant } from '../src/rig/character.ts';
import { validateAnimation, sampleAnimation } from '../src/rig/anim.ts';
import { pickAttachment, motionFits, slotDef, slotPoseOf } from '../src/rig/family.ts';
import { slotRig } from '../src/rig/deform/items.ts';
import { solve } from '../src/rig/skeleton.ts';
import { buildMannequin } from '../src/rig/mannequin.ts';
import { BUILTIN_TEMPLATES } from '../src/rig/templates.ts';
import { dropIdleHands } from '../src/rig/export/look.ts';
import { runGame } from '../src/rig/export/game.ts';
import type { GameFiles } from '../src/rig/export/game.ts';
import { encodePng, decodePng, streamInflate } from '../src/rig/png-browser.ts';
import { PRESET_ANIMATIONS, animationsFor } from '../src/rig/presets/index.ts';
import { ELBOW_SHAPE, HAND_SHAPES, PRESET_ELBOWS, PRESET_HANDS, withHands } from '../src/rig/presets/hands.ts';
import { FRONT_PRESETS, FRONT_QUARTER_FORMS } from '../src/rig/presets/front.ts';
import { ACT_PRESETS, ACT_QUARTER_FORMS } from '../src/rig/presets/act.ts';
import { BATTLE_PRESETS, BATTLE_QUARTER_FORMS, QUARTER_PRESETS } from '../src/rig/presets/battle.ts';
import { EXTRA_FRONT, EXTRA_QUARTER_FORMS, EXTRA_SIDE } from '../src/rig/presets/extra.ts';
import { SIDE_PRESETS } from '../src/rig/presets/side.ts';
import { SIDE_MORE } from '../src/rig/presets/side-more.ts';
import { RIG_EXPORT_DEFAULT } from '../src/rig/types.ts';
import type { PngCodec, RigAnimation, RigCharacter, RigExportJob, RigTemplate, RigView } from '../src/rig/types.ts';

let passes = 0; let failures = 0;
function check(name: string, ok: boolean, detail = ''): void {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
  if (ok) passes++; else failures++;
}

const template = (view: RigView): RigTemplate => BUILTIN_TEMPLATES.find((x) => x.view === view && x.family === 'humanoid')!;
/** 手の 7 つの形を足したキャラクター（今の絵 = 既定のまま）。names を絞れる。 */
function withShapes(c: RigCharacter, names: readonly string[] = HAND_SHAPES): RigCharacter {
  let out = c;
  for (const slot of ['handL', 'handR']) {
    const cur = c.slots[slot].variants[c.slots[slot].active];
    for (const n of names) out = addVariant(out, slot, n, cur.image, cur.x, cur.y);
  }
  return out;
}
/** 秒 time に、そのスロットに出る絵の名前（solve の描く物から）。 */
function shown(c: RigCharacter, t: RigTemplate, a: RigAnimation, time: number, slot: string): string {
  return solve(c, t, sampleAnimation(a, time)).items.find((i) => i.slot === slot)?.attachment.name ?? '';
}

// ---- 1. 表 ------------------------------------------------------------------------------------
{
  const ids = new Set(PRESET_ANIMATIONS.filter((a) => a.family === 'humanoid').map((a) => a.id));
  const unknown = Object.keys(PRESET_HANDS).filter((id) => !ids.has(id));
  check('表の id は、全部、人型のプリセット', unknown.length === 0, unknown.join(' '));
  const bad: string[] = [];
  for (const [id, h] of Object.entries(PRESET_HANDS)) {
    const a = PRESET_ANIMATIONS.find((x) => x.id === id);
    for (const keys of [h.L, h.R]) {
      if (!keys) continue;
      if (keys.some(([, s]) => s !== null && !HAND_SHAPES.includes(s))) bad.push(`${id}: 名前`);
      if (keys.some(([time], i) => time < 0 || time > (a?.duration ?? 0) || (i > 0 && time <= keys[i - 1][0]))) bad.push(`${id}: 時刻`);
      if (a?.loop && keys.length !== 1) bad.push(`${id}: 繰り返す動きは、最初と最後が同じ`);
    }
  }
  check('形の名前は 7 つのどれか・時刻は長さの中', HAND_SHAPES.length === 7 && bad.length === 0, bad.join(' / '));
  const quad = PRESET_ANIMATIONS.filter((a) => a.family === 'quadruped');
  check('動物の動きはさわらない', quad.length > 0 && quad.every((a) => withHands(a) === a && !a.slotTracks?.some((s) => /^hand/.test(s.slot) && s.tags)));
  const own: RigAnimation = { ...PRESET_ANIMATIONS.find((a) => a.id === 'punch')!, slotTracks: [{ slot: 'handR', tags: [{ t: 0, tag: null, pick: 'パー' }] }] };
  const merged = withHands(own).slotTracks!;
  check('元から在る手の tags は上書きしない', merged.filter((s) => s.slot === 'handR').length === 1 && merged.find((s) => s.slot === 'handR')!.tags![0].pick === 'パー');
}

// ---- 2. 絵があるキャラクター -------------------------------------------------------------------
type Row = readonly [string, number, string, string];
/** [id, 秒, 左の絵, 右の絵]（'' = 既定の絵）。 */
const FRONT_ROWS: readonly Row[] = [
  ['punch', 0, 'グー', 'グー'], ['punch', 0.48, 'グー', 'グー'], ['punch', 0.87, '', ''],
  ['point', 0.1, '', ''], ['point', 0.5, '', '指さし'], ['point', 1.2, '', '指さし'], ['point', 1.45, '', ''],
  ['arms-crossed', 0, 'つかむ', 'つかむ'], ['arms-crossed', 2.1, 'つかむ', 'つかむ'],
  ['blast', 0.3, 'グー', 'グー'], ['blast', 0.6, 'パー', 'パー'], ['blast', 1.15, 'ゆるい', 'ゆるい'],
  ['wave', 0, '', 'パー'], ['wave', 0.6, '', 'パー'],
  ['victory', 0.35, 'グー', 'グー'], ['taunt', 0.2, 'グー', 'そろえる'], ['think', 1, '', 'グー'], ['nod', 0.3, '', ''], ['idle', 1, '', ''],
];
const SIDE_ROWS: readonly Row[] = [
  ['side-pick-up', 0.3, '', 'パー'], ['side-pick-up', 1.1, '', 'つかむ'], ['side-pick-up', 1.75, '', ''],
  ['side-point', 0.5, '', '指さし'], ['side-wave', 0.4, '', 'パー'], ['side-blast', 0.7, 'パー', 'パー'],
];
for (const [view, rows] of [['front', FRONT_ROWS], ['quarter', FRONT_ROWS], ['side', SIDE_ROWS]] as const) {
  const t = template(view);
  const c = withShapes(buildMannequin(t));
  const base = c.slots.handL.variants[c.slots.handL.active].name;
  const list = animationsFor(view);
  const bad: string[] = [];
  for (const [id, time, left, right] of rows) {
    const a = list.find((x) => x.id === id)!;
    const got = [shown(c, t, a, time, 'handL'), shown(c, t, a, time, 'handR')];
    const picked = ['handL', 'handR'].map((s) => pickAttachment(s, c.slots[s], slotPoseOf(sampleAnimation(a, time), slotDef(c, s)!))?.name);
    const want = [left || base, right || base];
    if (got.join() !== want.join() || picked.join() !== want.join()) bad.push(`${id}@${time}: ${got.join()}（期待 ${want.join()}）`);
  }
  check(`${view}: 時刻ごとの手の絵`, bad.length === 0, bad.join(' / '));
}
{
  const t = template('quarter');
  const c = withShapes(buildMannequin(t));
  // 斜めの形（描く順の行を替える動き）でも、手の形と描く順の両方が残る
  const forms = [...FRONT_QUARTER_FORMS, ...EXTRA_QUARTER_FORMS, ...ACT_QUARTER_FORMS, ...BATTLE_QUARTER_FORMS];
  const list = animationsFor('quarter');
  const bad = forms.filter((f) => PRESET_HANDS[f.id]).filter((f) => {
    const a = list.find((x) => x.id === f.id)!;
    return (['L', 'R'] as const).some((side) => {
      const keys = PRESET_HANDS[f.id][side];
      const row = a.slotTracks?.filter((s) => s.slot === 'hand' + side) ?? [];
      return !!keys && (row.length !== 1 || row[0].tags?.length !== keys.length);
    });
  });
  check('斜めの形にも手の形が入る', bad.length === 0, bad.map((a) => a.id).join(' '));
  const wave = list.find((a) => a.id === 'wave')!;
  check('斜めの手を振る: パーで、頭より手前のまま', shown(c, t, wave, 0.2, 'handR') === 'パー' && (sampleAnimation(wave, 0.2).slots.handR.z ?? 0) > 0);
}

{
  // ひじの端まで線で閉じた奥の前腕: 腕が体の前へ来て上腕が体の後ろに隠れる動きだけ。無ければ何も変わらない（3・4 で、手と一緒に見る）
  const t = template('quarter');
  const plain = buildMannequin(t);
  const cur = plain.slots.armLowerR.variants[plain.slots.armLowerR.active];
  const c = addVariant(plain, 'armLowerR', ELBOW_SHAPE, cur.image, cur.x, cur.y);
  const list = animationsFor('quarter');
  const at = (id: string, time: number): boolean => shown(c, t, list.find((a) => a.id === id)!, time, 'armLowerR') === ELBOW_SHAPE;
  const bad = Object.entries(PRESET_ELBOWS).filter(([id, keys]) => { const a = list.find((x) => x.id === id); return !a || validateAnimation(a).length > 0 || keys.some(([time], i) => time < 0 || time > a.duration || (i > 0 && time <= keys[i - 1][0])) || (a.loop && keys.length !== 1); });
  check('ひじの表: 使える動きの id・時刻は長さの中', bad.length === 0, bad.map(([id]) => id).join(' '));
  check('ひじを閉じるのは、考える・泣く・照れる・挑発と、遠ぼえの手を上げた間だけ', ['think', 'cry', 'shy', 'taunt'].every((id) => at(id, 0.3)) && !at('howl', 0.3) && at('howl', 1) && !at('howl', 1.7) && !['laugh', 'arms-crossed', 'clap', 'point', 'idle'].some((id) => at(id, 0.3)));
  const soft = { ...c, deform: { version: 1 as const, enabled: true, wind: 0.5, slots: {} } };
  const vs = c.slots.armLowerR.variants; const closed = vs.find((v) => v.name === ELBOW_SHAPE)!;
  const bones = (v: typeof closed): string => { const g = slotRig(soft, t, 'armLowerR', { ...v, image: { ...v.image } }); return g?.kind === 'bend' ? g.plan.joints.map((j) => j.bone).join() : '-'; };
  check('なめらかな変形: 閉じた前腕は、ひじ側だけ曲げない（手首は曲がる）', bones(cur) === 'armLowerR,handR' && bones(closed) === 'handR', `${bones(cur)} / ${bones(closed)}`);
}

// ---- 3. 絵が無いキャラクター -------------------------------------------------------------------
const RAW: readonly RigAnimation[] = [...FRONT_PRESETS, ...QUARTER_PRESETS, ...EXTRA_FRONT, ...ACT_PRESETS, ...BATTLE_PRESETS, ...SIDE_PRESETS, ...EXTRA_SIDE, ...SIDE_MORE];
const rawFor = (view: RigView): RigAnimation[] => {
  const forms = new Map([...FRONT_QUARTER_FORMS, ...EXTRA_QUARTER_FORMS, ...ACT_QUARTER_FORMS, ...BATTLE_QUARTER_FORMS].map((a) => [a.id, a]));
  return animationsFor(view).map((a) => (view === 'quarter' ? forms.get(a.id) : undefined) ?? RAW.find((r) => r.id === a.id) ?? a);
};
for (const view of ['front', 'quarter', 'side'] as const) {
  const t = template(view);
  const c = buildMannequin(t);
  const after = animationsFor(view); const before = rawFor(view);
  const bad: string[] = []; const z: string[] = [];
  for (let i = 0; i < after.length; i++) {
    const a = after[i]; const b = before[i];
    for (let k = 0; k <= 8; k++) {
      const time = (a.duration * k) / 8;
      const look = (x: RigAnimation): string => JSON.stringify(solve(c, t, sampleAnimation(x, time)).items.map((it) => ({ ...it, attachment: it.attachment.id })));
      if (look(a) !== look(b)) { bad.push(a.id); break; }
    }
    const rows = (x: RigAnimation): string => JSON.stringify((x.slotTracks ?? []).filter((s) => s.z).map((s) => [s.slot, s.z]));
    if (rows(a) !== rows(b)) z.push(a.id);
    if (JSON.stringify(dropIdleHands(c, [a])[0]) !== JSON.stringify(b)) bad.push(`${a.id}: 落とした後が元と違う`);
  }
  check(`${view}: 絵が無ければ、描く物は合成前と同じ・効かないキーを落とすと元の動き`, after.length === before.length && bad.length === 0, bad.join(' '));
  check(`${view}: 描く順の指定は消えていない`, z.length === 0, z.join(' '));
}
{
  const t = template('front');
  const c = withShapes(buildMannequin(t), ['グー']);
  const blast = dropIdleHands(c, animationsFor('front').filter((a) => a.id === 'blast'))[0];
  const tags = blast.slotTracks!.find((s) => s.slot === 'handR')!.tags!;
  check('絵が在る形だけ名指しが残る（無い形は、指定なしのキーになる）', tags.length === 3 && tags[0].pick === 'グー' && tags[1].pick === undefined && tags[2].pick === undefined);
  const own = withShapes(buildMannequin(t));
  const punch = animationsFor('front').find((a) => a.id === 'punch')!;
  check('全部の形があれば、何も落とさない', dropIdleHands(own, [punch])[0] === punch);
}

// ---- 4. 書き出し ------------------------------------------------------------------------------
const png: PngCodec = { encode: (i) => encodePng(i, async (b: Uint8Array) => new Uint8Array(deflateSync(b, { level: 0 }))), decode: (b) => decodePng(b, streamInflate) };
const stub = '/*!\n * stub\n */\nfunction load() {}\nexport { load };\n';
const GAME: GameFiles = { player: stub, partsPlayer: readFileSync(new URL('../src/rig/web/amparts-player.js', import.meta.url), 'utf8'), demo: readFileSync(new URL('../src/rig/web/demo.html', import.meta.url), 'utf8') };
for (const view of ['front', 'side'] as const) {
  const t = template(view);
  const c = buildMannequin(t);
  const after = animationsFor(view).filter((a) => PRESET_HANDS[a.id] && motionFits(a, t.view, t.family));
  const before = rawFor(view).filter((a) => PRESET_HANDS[a.id]);
  for (const kind of ['web', 'dragonbones', 'parts'] as const) {
    // パーツの書き出しはシートの大きさに上限があるので、数を絞る
    const ids = after.map((a) => a.id).filter((_, i) => kind !== 'parts' || i % 6 === 0);
    const job = { ...RIG_EXPORT_DEFAULT, kind, animIds: ids, fps: 8, scale: 0.25, allVariants: true } as RigExportJob;
    const bytes = async (anims: RigAnimation[]): Promise<string> => (await runGame(job, c, t, anims, png, GAME)).map((f) => `${f.name}:${Buffer.from(f.data).toString('base64')}`).join('\n');
    check(`${view}/${kind}: 絵が無ければ、書き出しは合成前とバイトまで同じ（${ids.length} 動き）`, await bytes(after) === await bytes(before));
  }
}
{
  const t = template('front');
  const c = withShapes(buildMannequin(t));
  const job = { ...RIG_EXPORT_DEFAULT, kind: 'web', animIds: ['punch'], fps: 8, scale: 0.25 } as RigExportJob;
  const file = (await runGame(job, c, t, animationsFor('front'), png, GAME)).find((f) => f.name.endsWith('.json'))!;
  const doc = new TextDecoder().decode(file.data);
  check('絵があれば、Web の書き出しに手の形と絵が入る', doc.includes('"グー"') && doc.includes('"handL":{'));
}

// ---- 5. 検査 ----------------------------------------------------------------------------------
{
  const all = [...PRESET_ANIMATIONS, ...animationsFor('quarter')];
  const bad = all.flatMap((a) => validateAnimation(a).map((m) => `${a.id}: ${m}`));
  check('validateAnimation は全部空', bad.length === 0, bad.slice(0, 5).join(' / '));
}

console.log(`\n${passes} passed, ${failures} failed`);
if (failures) process.exit(1);
