// Run with: node --experimental-strip-types --no-warnings tests/rig-export-pin.test.ts
// 書き出しのバイトの固定（pro-contract.md §0・§9）。新しい物（曲線・口の形・名指し・合図の足し・詰め・音・60 コマ）を使わない書き出しは、
// §9 の直しの前と 1 バイトも変わらない。PINS の値は、直しの前のコード（abe2f46）で取った。
// - PNG は圧縮なし（zlib の level 0）で書く（zlib の版で値が変わらないように）。
// - Web ゲームの再生プログラムは §9 で中身が変わるので、決まった偽の文を渡して比べる（ほかのファイルは 1 バイトまで同じ）。
// - 足音などの自動の合図がある動き（歩き）のシートと Godot は、§9 で meta.events／metadata/events が増える。その分を外すと前と同じ事を固定する。
import { createHash } from 'node:crypto';
import { deflateSync } from 'node:zlib';
import { readFileSync } from 'node:fs';
import { measureExport, runExport } from '../src/rig/export/run.ts';
import type { ExportEngine } from '../src/rig/export/run.ts';
import { runGame } from '../src/rig/export/game.ts';
import type { GameFiles } from '../src/rig/export/game.ts';
import { encodePng, decodePng, streamInflate } from '../src/rig/png-browser.ts';
import { bakeFrames } from '../src/rig/auto.ts';
import { solve } from '../src/rig/skeleton.ts';
import { itemsBounds, renderFrame } from '../src/rig/raster.ts';
import { applySkin } from '../src/rig/character.ts';
import { buildMannequin } from '../src/rig/mannequin.ts';
import { BUILTIN_TEMPLATES } from '../src/rig/templates.ts';
import { PRESET_ANIMATIONS } from '../src/rig/presets/index.ts';
import { motionFits } from '../src/rig/family.ts';
import { RIG_EXPORT_DEFAULT } from '../src/rig/types.ts';
import type { PngCodec, RigAnimation, RigExportFile, RigExportJob, RigTemplate } from '../src/rig/types.ts';

let passes = 0;
let failures = 0;
function check(name: string, ok: boolean, detail = ''): void {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
  if (ok) passes++; else failures++;
}

const png: PngCodec = {
  encode: (i) => encodePng(i, async (b: Uint8Array) => new Uint8Array(deflateSync(b, { level: 0 }))),
  decode: (b) => decodePng(b, streamInflate),
};
// PINS は改行が CRLF の作業フォルダ（Windows の git）で取った。LF で取り出す Linux でも同じ値になるように、改行をそろえて渡す。
const read = (f: string): string => readFileSync(new URL(`../src/rig/web/${f}`, import.meta.url), 'utf8').replace(/\r?\n/g, '\r\n');
const stub = '/*!\n * stub\n */\nfunction load() {}\nexport { load };\n';
const GAME: GameFiles = { player: stub, partsPlayer: read('amparts-player.js'), demo: read('demo.html') };
const ENGINE: ExportEngine = { bake: bakeFrames, solve, itemsBounds, render: renderFrame, applySkin };
const dec = new TextDecoder();
const enc = new TextEncoder();

/** 足した合図の分を外す（合図の無いシートと Godot は、もともと何も足されない）。 */
function withoutEvents(f: RigExportFile): Uint8Array {
  if (f.name.endsWith('.json')) {
    const o = JSON.parse(dec.decode(f.data)) as { meta?: { events?: unknown } };
    if (o.meta?.events === undefined) return f.data;
    delete o.meta.events;
    return enc.encode(JSON.stringify(o, null, 2));
  }
  if (f.name.endsWith('.tscn')) return enc.encode(dec.decode(f.data).replace(/^metadata\/events = .*\n/m, ''));
  return f.data;
}
function hashOf(files: readonly RigExportFile[]): string {
  const h = createHash('sha256');
  for (const f of files) { const d = withoutEvents(f); h.update(`${f.name}\0${d.length}\0`); h.update(d); }
  return h.digest('hex').slice(0, 24);
}

const anim = (t: RigTemplate, id: string): RigAnimation => PRESET_ANIMATIONS.find((a) => (a.id === id || a.id === `side-${id}`) && motionFits(a, t.view, t.family))!;
const PINS: Record<string, string> = {
  'front-standard/sheet': '16ace536dfbcbd50b9e8ebfc',
  'front-standard/measure': '6f3f1277e2f63dc3bd81c579',
  'front-standard/sheet-all': '3d4670d9064fd8b4f1adc314',
  'front-standard/godot': '223e5957f752e590448d220c',
  'front-standard/frames': 'd28c6af4b6a5753fe291c7f7',
  'front-standard/gif': 'fd02714f65160c1f9e749ea5',
  'front-standard/apng': '54a5f93bac7e26024c11ffa8',
  'front-standard/web': 'af43e0db8ff2b288bd5a2edf',
  'front-standard/web-look': '2bcedfdcb46a96f96d0d0753',
  'front-standard/dragonbones': 'bb0d65b60c385916aa257dc2',
  'front-standard/parts': '5b5d6441cf2159fc80a730c3',
  'front-sd/sheet': '8b6f076e1dac96d7f1e59609',
  'front-sd/measure': '687f6387737ac556f7bcf100',
  'front-sd/sheet-all': 'f0a22e7b378c3ff97a739e19',
  'front-sd/godot': 'd054e512bee51e76684180b2',
  'front-sd/frames': 'cb695f1c9e9b4902994a4d3d',
  'front-sd/gif': '5216a92107884232c203f90c',
  'front-sd/apng': '8159706afc54f3c54aa08082',
  'front-sd/web': '1d6607888b0beb6aa1be9f8d',
  'front-sd/web-look': 'd495f6e485a11819f4b2f009',
  'front-sd/dragonbones': 'b874ef522c2c06595637413e',
  'front-sd/parts': '29fb9344a44cf69a6d0219d5',
  'side-standard/sheet': '54fa28702771368a1c5069b2',
  'side-standard/measure': '9dc5ddebcb52791e43f52b77',
  'side-standard/sheet-all': '815d96a113cd729cac541d24',
  'side-standard/godot': '8c7dfe807b9c36e1832d33ad',
  'side-standard/frames': 'fd06b573951ee4a864a25664',
  'side-standard/gif': '005600902aa5aa0e280e370c',
  'side-standard/apng': '851edc43962ee0aaa2e698b2',
  'side-standard/web': 'b731ed926e1d1b40c6debdfd',
  'side-standard/web-look': '0d45079c7a4ec669ab32ce80',
  'side-standard/dragonbones': '97242843c551e5098c08dbff',
  'side-standard/parts': '3763c03c2117d565ac5c9c25',
};

const got: Record<string, string> = {};
for (const t of BUILTIN_TEMPLATES.slice(0, 3)) {
  const c = buildMannequin(t);
  const anims = ['idle', 'walk', 'attack'].map((id) => anim(t, id)).filter(Boolean);
  const ids = anims.map((a) => a.id);
  const base: RigExportJob = { ...RIG_EXPORT_DEFAULT, animIds: ids, fps: 8, scale: 0.25 };
  const cases: [string, Partial<RigExportJob>][] = [
    ['sheet', { kind: 'sheet' }], ['sheet-all', { kind: 'sheet', sheetLayout: 'all-in-one', skinIds: c.skins.map((s) => s.id), background: [9, 8, 7], flipX: true }],
    ['godot', { kind: 'godot' }], ['frames', { kind: 'frames' }], ['gif', { kind: 'gif' }], ['apng', { kind: 'apng' }],
    ['web', { kind: 'web', allVariants: true }], ['web-look', { kind: 'web', skinIds: [c.skins[1].id] }],
    ['dragonbones', { kind: 'dragonbones', allVariants: true }], ['parts', { kind: 'parts', allVariants: true }],
  ];
  for (const [label, p] of cases) {
    const job = { ...base, ...p } as RigExportJob;
    const game = job.kind === 'web' || job.kind === 'dragonbones' || job.kind === 'parts';
    const files = game ? await runGame(job, c, t, anims, png, GAME) : await runExport(job, c, t, anims, ENGINE, png);
    got[`${t.id}/${label}`] = hashOf(files);
    if (!game && label === 'sheet') got[`${t.id}/measure`] = createHash('sha256').update(JSON.stringify(measureExport(job, c, t, anims, ENGINE))).digest('hex').slice(0, 24);
  }
}
if (process.argv.includes('--print')) console.log(JSON.stringify(got, null, 2));
for (const [k, v] of Object.entries(got)) check(`バイトが前と同じ: ${k}`, PINS[k] === v, PINS[k] === v ? '' : `今 ${v}・前 ${PINS[k] ?? '(無し)'}`);
check('固定した組の数', Object.keys(PINS).length === Object.keys(got).length && Object.keys(got).length === 33, `${Object.keys(got).length}`);

console.log(`\n${passes} passed, ${failures} failed`);
if (failures) process.exit(1);
