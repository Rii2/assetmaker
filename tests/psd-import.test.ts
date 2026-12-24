// Run with: node --experimental-strip-types --no-warnings tests/psd-import.test.ts
// 名前の整っていない PSD の取り込み（docs/assetmaker/pro-contract.md §6.1〜6.5・6.8）: 1 枚ずつ読む・マスクとクリッピング・名前の読み方・左右の分け・形から当てる・重なりの順。
// 絵は全部この場で描く（psd-import-figure.ts）。差し替えと受け口は psd-replace.test.ts。確認用の PNG は TEST_OUT（無ければ tests/out/psd-import/）へ。
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { getLayerImageData, getLayerMaskImageData, type Layer } from 'ag-psd';
import sharp from 'sharp';
import type { RGBAImage } from '../src/core/types.ts';
import { addVariants, buildCharacter, matchSlotName } from '../src/rig/assign.ts';
import { readSource } from '../src/rig/assign-read.ts';
import { breathAndBlink, createAuto } from '../src/rig/auto.ts';
import { boneDef, slotsBackToFront } from '../src/rig/family.ts';
import { guessSlots, isPlainName } from '../src/rig/guess.ts';
import { mouthShapes } from '../src/rig/lipsync.ts';
import { splitPairImage } from '../src/rig/pair-split.ts';
import { PSD_MAX_LAYERS, psdSteps } from '../src/rig/psd-read.ts';
import { limitSource, sourceFromPsd } from '../src/rig/source.ts';
import { solve } from '../src/rig/skeleton.ts';
import { attachOf, eyePartSide, isRoleName } from '../src/rig/slot-names.ts';
import { BUILTIN_TEMPLATES } from '../src/rig/templates.ts';
import type { BuildOptions, FramePose, RigCharacter, RigSource, RigSourceLayer } from '../src/rig/types.ts';
import { at, box, diffRate, draw, figure, group, lay, psd, raw, restOnWhite, round, sameArt, sameImage, shown, source, stackOnWhite, trim, type Art } from './psd-import-figure.ts';
import { LEGACY, legacyDigest } from './psd-import-legacy.ts';
import { capsule, ellipse, type Rgb } from '../src/rig/mannequin-shapes.ts';

let passes = 0;
let failures = 0;
function check(name: string, ok: boolean, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
  if (ok) passes++; else failures++;
}
const OUT = resolve(process.env.TEST_OUT ?? fileURLToPath(new URL('./out/psd-import/', import.meta.url)));
mkdirSync(OUT, { recursive: true });
async function writePng(name: string, img: RGBAImage) {
  await sharp(Buffer.from(img.data.buffer, img.data.byteOffset, img.data.byteLength), { raw: { width: img.width, height: img.height, channels: 4 } }).png().toFile(resolve(OUT, name));
}
function codeOf(f: () => unknown): string { try { f(); return '(投げない)'; } catch (e) { return String((e as { code?: unknown }).code ?? e); } }

const QUARTER = BUILTIN_TEMPLATES.find((t) => t.id === 'quarter-sd')!, FRONT = BUILTIN_TEMPLATES.find((t) => t.id === 'front-sd')!;
const GUESS: BuildOptions = { splitLimbs: false, fillHidden: false, joints: 'auto', guess: true, order: 'auto' };
const PLAIN: BuildOptions = { splitLimbs: false, fillHidden: false, joints: 'auto' };
const LIMBS = ['armUpper', 'armLower', 'hand', 'legUpper', 'legLower', 'foot'].flatMap((s) => [s + 'L', s + 'R']);
const has = (notes: readonly string[] | undefined, text: string): boolean => !!notes?.some((n) => n.includes(text));
const named = (c: RigCharacter, name: string) => c.customSlots.find((s) => s.name === name);
const RED: Rgb = [210, 40, 40], BLUE: Rgb = [40, 60, 210], GRAY: Rgb = [128, 128, 128];

console.log('--- 名前の整っていない斜めの SD ---');
const fig = figure();
const figSource = sourceFromPsd(psd(fig.width, fig.height, fig.layers), '斜めの子');
{
  const { character: c, notes } = buildCharacter(figSource, QUARTER, GUESS);
  check('背景の紙だけが外れ、ほかは 1 枚も落ちない', figSource.layers.length === 30 && figSource.skipped === 0 && !figSource.layers.some((l) => l.name === '背景') && has(notes, '背景を外しました'), `${figSource.layers.length} 枚`);
  check('手足 12 が全部入る', LIMBS.every((s) => shown(c, s)), LIMBS.filter((s) => !shown(c, s)).join());
  const wrong = fig.expect.filter((e) => e.slots.length === 1 && !sameArt(shown(c, e.slots[0]), e.art)).map((e) => `${e.name}→${e.slots}`);
  check('1 枚で 1 つのパーツの絵が、正しいスロットに画素まで同じまま入る', wrong.length === 0, wrong.join(' ') || `${fig.expect.filter((e) => e.slots.length === 1).length} 枚`);
  for (const e of fig.expect.filter((x) => x.slots.length === 2)) {
    const back = source(c.width, c.height, [...e.slots].reverse().flatMap((s) => { const a = shown(c, s); return a ? [raw(s, a)] : []; }));
    check(`「${e.name}」→ ${e.slots.join('＋')}: 分けた 2 枚を重ねると元の 1 枚`, back.layers.length === 2 && diffRate(stackOnWhite(back), stackOnWhite(source(c.width, c.height, [raw('元', e.art)]))) === 0);
  }
  const hair = named(c, '髪'), stick = named(c, '挿入されたイメージ');
  check('前髪が別に在る「髪」は、頭に付けた自分のパーツ', hair?.bone === 'head' && sameArt(shown(c, hair.id), fig.expect.find((e) => e.name === '髪')!.art), JSON.stringify(hair));
  check('奥の棒は、近い骨に付けた自分のパーツ', !!stick && fig.expect.find((e) => e.own?.includes('hip'))!.own!.includes(stick.bone) && c.customSlots.length === 2, JSON.stringify(c.customSlots.map((s) => [s.name, s.bone])));
  check('名前に意味の無い、消してある絵は未割り当てに残る', c.loose.length === 1 && c.loose[0].name === '選択部分から');
  const rest = restOnWhite(c, QUARTER), stack = stackOnWhite(figSource), rate = diffRate(rest, stack);
  check('基準の姿勢の絵が、PSD を重ねた絵と同じ（差 0.5% 以下）', rate <= 0.5, `${rate.toFixed(4)}%`);
  await writePng('figure-psd.png', stack); await writePng('figure-rest.png', rest);
  check('口の形が 6 つ', mouthShapes(c).length === 6, mouthShapes(c).join());
  check('口の絵の名前: 見えている物が「基本」・a I U E O はそのまま・意味の無い名前は番号', c.slots.mouth.variants.map((v) => v.name).join() === '基本,a,I,U,E,O,絵 2' && c.slots.mouth.active === 0, c.slots.mouth.variants.map((v) => v.name).join());
  check('両目 1 枚の「目」グループは、左右とも 基本・閉じる', ['eyeL', 'eyeR'].every((s) => c.slots[s].variants.map((v) => v.name).join() === '基本,閉じる' && c.slots[s].active === 0));
  const auto = createAuto(1), pose: FramePose = { bones: {}, slots: {} };
  auto.time = auto.nextBlink + 0.1;
  breathAndBlink(auto, c, QUARTER, pose, { breath: 0, blink: 1, sway: 0 });
  const eyes = solve(c, QUARTER, pose).items.filter((i) => /^eye[LR]$/.test(i.slot)).map((i) => i.attachment.name);
  check('まばたきで、左右とも閉じた目が出る', eyes.join() === '閉じる,閉じる', eyes.join());
  check('重なりは PSD のまま（素体の順と逆の組が在るので）', has(notes, '重なりの順は、PSD のままにしました'));
  check('知らせ: 当てた数・自分のパーツにした数・足首で分けた数', has(notes, '名前の無いレイヤー 6 枚を、形と場所から当てました') && has(notes, '1 枚は、近い骨に付けた自分のパーツにしました') && has(notes, '足首・手首の 2 か所で分けました'), notes.join(' / '));
  const ids = [...Object.values(c.slots).flatMap((s) => s.variants), ...c.loose].map((v) => v.id);
  check('絵の番号に重なりが無く、次の番号はその先', new Set(ids).size === ids.length && ids.every((id) => Number(id.slice(1)) < c.nextId), `${ids.length} 枚・次 ${c.nextId}`);

  // 同じ体を、大きく余白を取った別の縦横比のキャンバスで
  const wide: RigSource = { ...figSource, width: fig.width + 500, height: fig.height + 120, layers: figSource.layers.map((l) => ({ ...l, x: l.x + 310, y: l.y + 70 })) };
  const w = buildCharacter(wide, QUARTER, GUESS).character;
  const miss = fig.expect.filter((e) => e.slots.length === 1 && !sameArt(shown(w, e.slots[0]), { image: e.art.image, x: e.art.x + 310, y: e.art.y + 70 })).map((e) => e.name);
  // 目・まゆ・口の関節は絵の真ん中に置くので、体の骨だけを見る。首が無く、頭と体の間が空いている絵でも、頭の関節はあご・首は体の上
  const off = [...LIMBS, 'hip', 'chest', 'neck', 'head', 'hairBack'].map((b) => ({ b, d: (Math.hypot(w.joints[b].x - 310 - QUARTER.joints[b].x * 1.5, w.joints[b].y - 70 - QUARTER.joints[b].y * 1.5) / fig.height) * 100 }));
  const worst = off.reduce((a, b) => (b.d > a.d ? b : a));
  check('余白の多い別の縦横比でも、同じスロットに入り、差が無い', miss.length === 0 && LIMBS.every((s) => shown(w, s)) && diffRate(restOnWhite(w, QUARTER), stackOnWhite(wide)) <= 0.5, miss.join());
  check('その時の関節は、絵に合わせて素体の近く（高さの 4% 以内）', worst.d <= 4, `${worst.b} ${worst.d.toFixed(2)}%`);

  const no = buildCharacter(figSource, QUARTER, PLAIN);
  check('guess を渡さなければ、名前の無い絵は当てない', no.character.loose.length === 8 && !shown(no.character, 'body') && !shown(no.character, 'legUpperL') && !has(no.notes, '形と場所'), `未割り当て ${no.character.loose.length}`);
  // 上で 3 回組んだ後の figSource と、読み直した物を比べる
  const again = sourceFromPsd(psd(fig.width, fig.height, fig.layers), '斜めの子'), facts = (s: RigSource): string => JSON.stringify({ ...s, layers: s.layers.map((l) => ({ ...l, image: [l.image.width, l.image.height] })) });
  check('渡した絵を書き換えない', facts(again) === facts(figSource) && figSource.layers.every((l, i) => sameImage(l.image, again.layers[i].image)));
}

console.log('--- 重なりの順（order）---');
{
  const drawn = (order: BuildOptions['order']) => { const c = buildCharacter(figSource, QUARTER, { ...GUESS, order }).character; return { c, z: slotsBackToFront(c, QUARTER).filter((d) => c.slots[d.id]).map((d) => (d.custom ? d.name : d.id)) }; };
  const byPsd = drawn('psd').z, tpl = drawn('template'), place = (n: string): number => tpl.z.indexOf(n);
  check('psd は描いた順・auto は、順が違う絵なら psd と同じ', byPsd.indexOf('legUpperL') > byPsd.indexOf('body') && byPsd[0] === '挿入されたイメージ' && drawn('auto').z.join() === byPsd.join(), byPsd.join());
  check('template は素体の順（重なり順を書くのは自分のパーツだけ）', place('legUpperL') < place('body') && Object.keys(tpl.c.z).every((k) => tpl.c.customSlots.some((s) => s.id === k)) && drawn(undefined).z.join() === tpl.z.join(), tpl.z.join());
  check('その自分のパーツは、重なる相手との上下が PSD のとおり', place('hairBack') < place('髪') && place('髪') < place('hairFront') && ['legUpperL', 'legUpperR', 'body', 'handL'].every((s) => place('挿入されたイメージ') < place(s)));
  // 素体の順のまま描いた PSD（正面の素体は、右の脚が手前）
  const tidy = source(200, 300, [raw('頭', round(100, 60, 40, 40)), raw('胴体', round(100, 140, 40, 50, RED)), raw('太もも（右）', round(115, 200, 20, 40, RED)), raw('太もも（左）', round(85, 200, 20, 40))]);
  const same = buildCharacter(tidy, FRONT, GUESS);
  check('描いた順が素体の順と同じなら、重なり順を書かない', Object.keys(same.character.z).length === 0 && !has(same.notes, '重なりの順'));
  const flip = buildCharacter({ ...tidy, layers: [...tidy.layers.slice(2), ...tidy.layers.slice(0, 2)] }, FRONT, GUESS);
  check('脚を胴の手前に描いた PSD は、描いた順になる', Object.keys(flip.character.z).length === 4 && has(flip.notes, '重なりの順は、PSD のままにしました'));
  const apart = buildCharacter(source(200, 400, [raw('太もも（左）', round(85, 330, 20, 40)), raw('胴体', round(100, 140, 40, 50, RED))]), FRONT, GUESS);
  check('重なっていない絵の順の違いは数えない', Object.keys(apart.character.z).length === 0);
}

console.log('--- 1 枚ずつ読む ---');
{
  // 画面いっぱいのレイヤー 25 枚（宣言の合計 4.19 億画素・中身は 40×40 ずつ）。同じ画素の配列を使い回して書く
  const S = 4096, N = 25, sheet: Art = { image: { data: new Uint8ClampedArray(S * S * 4), width: S, height: S }, x: 0, y: 0 };
  for (let y = 2000; y < 2040; y++) for (let x = 1000; x < 1040; x++) sheet.image.data.set([200, 60, 40, 255], (y * S + x) * 4);
  const bytes = psd(S, S, Array.from({ length: N }, (_, i) => lay(`絵 ${i}`, sheet)));
  let open = 0, most = 0, opened = 0;
  const decoder = {
    image: (l: Layer) => { open++; opened++; most = Math.max(most, open); return getLayerImageData(l); },
    mask: (l: Layer) => { open++; most = Math.max(most, open); return getLayerMaskImageData(l); },
    done: () => { open--; },
  };
  const from = performance.now(), steps: number[] = [];
  const it = psdSteps(bytes, '大', { decoder });
  let r = it.next();
  for (; !r.done; r = it.next()) steps.push(r.value.done);
  const s = r.value, held = s.layers.reduce((n, l) => n + l.image.width * l.image.height, 0);
  check('宣言の合計が 4 億画素を超える PSD が開ける（持つのは中身だけ）', S * S * N > 400e6 && s.layers.length === N && s.layers.every((l) => l.x === 1000 && l.y === 2000 && l.image.width === 40 && l.image.height === 40), `宣言 ${(S * S * N) / 1e6} 百万画素・持つ ${held}・${Math.round(performance.now() - from)} ms`);
  check('同時に展開しているのは 1 枚だけ・使い終わりを必ず知らせる', most === 1 && open === 0 && opened === N, `最大 ${most}・残り ${open}・${opened} 枚`);
  check('進みは 1 枚ごと', steps.join() === Array.from({ length: N }, (_, i) => i + 1).join(), steps.join());

  // 長辺が 4,096 を超える PSD は縮めて持つ
  const long = sourceFromPsd(psd(6000, 3000, [lay('左の絵', box(0, 0, 1200, 600, RED)), lay('右の絵', box(4800, 2400, 1200, 600, BLUE))]), '長');
  check('長辺 6,000 は 4,096 に縮め、位置も絵も同じ倍率', long.width === 4096 && long.height === 2048 && Math.abs(long.scale - 4096 / 6000) < 1e-9 && long.layers[0].x === 0 && Math.abs(long.layers[1].x - 3277) <= 1 && Math.abs(long.layers[1].image.width - 819) <= 1, `${long.width}×${long.height}・${long.layers.map((l) => `${l.x},${l.y} ${l.image.width}`)}`);
  check('縮めた知らせ（元の大きさ → 今）', has(long.notes, '絵が大きいので、6000×3000 から 4096×2048 に縮めました'), String(long.notes));
  check('4,096 までの PSD には知らせが付かない', sourceFromPsd(psd(300, 200, [lay('絵', box(10, 10, 20, 20, RED))]), '小').notes === undefined);
  check('レイヤーが多すぎる PSD は断る', codeOf(() => sourceFromPsd(psd(8, 8, Array.from({ length: PSD_MAX_LAYERS + 1 }, () => lay('点', box(1, 1, 1, 1, RED)))), '多')) === 'too_large');
  // 1 枚の枠だけを 30,000×9,100 に書き換える（画素はそのまま）。枠を見ただけで断るので、展開はしない
  const wideOne = psd(64, 64, [lay('絵', box(0, 0, 10, 10, RED))]), dv = new DataView(wideOne.buffer, wideOne.byteOffset, wideOne.byteLength);
  let rec = 26;
  for (let i = 0; i < 2; i++) rec += 4 + dv.getUint32(rec); // 色の表・付属の情報を飛ばす
  rec += 4 + 4 + 2; // 節の長さ・レイヤー情報の長さ・枚数
  dv.setInt32(rec + 8, 30000); dv.setInt32(rec + 12, 9100);
  let looked = 0;
  check('1 枚の枠が 2.7 億画素を超える PSD は、展開せずに断る', codeOf(() => sourceFromPsd(wideOne, '枠', { decoder: { image: () => { looked++; return undefined; }, mask: () => undefined } })) === 'too_large' && looked === 0);
  // 画面いっぱいに中身の在る絵が 24 枚（持つ画素が 4 億を超える）。画素は 1 つを使い回す
  const solid = { data: new Uint8ClampedArray(S * S * 4).fill(255), width: S, height: S };
  let given = 0;
  check('持つ画素の合計が 4 億を超えたら断る', codeOf(() => sourceFromPsd(psd(S, S, Array.from({ length: 30 }, (_, i) => lay(`絵 ${i}`, box(0, 0, 4, 4, RED)))), '満杯', { decoder: { image: () => { given++; return solid; }, mask: () => undefined } })) === 'too_large' && given === Math.floor(400e6 / (S * S)) + 1, `${given} 枚目`);
  const huge: Layer = { name: '巨大', left: 0, top: 0, imageData: { data: new Uint8ClampedArray(4), width: 1, height: 1 } };
  const broken = psdSteps(psd(64, 64, [huge, lay('絵', box(1, 1, 5, 5, RED))]), '壊', { decoder: { image: (l) => { if (l.name === '巨大') throw new Error('壊れた画素'); return getLayerImageData(l); }, mask: () => undefined } });
  let b = broken.next(); while (!b.done) b = broken.next();
  check('壊れた 1 枚は、絵の無いレイヤーとして読み飛ばす', b.value.layers.length === 1 && b.value.skipped === 1);
  const wide = { image: () => { throw new RangeError('Array buffer allocation failed'); }, mask: () => undefined };
  check('画素を確保できない時は「大きすぎ」', codeOf(() => { const i = psdSteps(psd(8, 8, [lay('絵', box(1, 1, 5, 5, RED))]), '満', { decoder: wide }); while (!i.next().done); }) === 'too_large');
  check('PSD でないファイルは bad_file', codeOf(() => sourceFromPsd(new Uint8Array(40), 'x')) === 'bad_file');
}

console.log('--- マスク・クリッピング・合成モード ---');
{
  const W = 200, H = 160;
  /** 左上 (x, y)・w×h の値 v のマスク。 */
  const mask = (x: number, y: number, w: number, h: number, v: number, def: number, disabled = false): NonNullable<Layer['mask']> => {
    const data = new Uint8ClampedArray(w * h * 4);
    for (let i = 0; i < data.length; i += 4) data.set([v, v, v, 255], i);
    return { left: x, top: y, right: x + w, bottom: y + h, defaultColor: def, ...(disabled ? { disabled } : {}), imageData: { data, width: w, height: h } };
  };
  const paint1 = box(20, 20, 100, 60, RED);
  const one = (m: Layer['mask']) => sourceFromPsd(psd(W, H, [lay('絵', paint1, { mask: m })]), 'x');
  const cut = one(mask(40, 30, 30, 20, 255, 0));
  check('マスク: 外が 0 の時は、マスクの白い所だけ残る', cut.layers.length === 1 && cut.layers[0].x === 40 && cut.layers[0].y === 30 && cut.layers[0].image.width === 30 && cut.layers[0].image.height === 20 && has(cut.notes, 'マスクを 1 枚に反映しました'), JSON.stringify(cut.layers.map((l) => [l.x, l.y, l.image.width, l.image.height])));
  const hole = one(mask(40, 30, 30, 20, 0, 255)).layers[0];
  check('マスク: 外が 255 の時は、黒い所だけ抜ける', at(hole, 50, 40)[3] === 0 && at(hole, 30, 40)[3] === 255 && at(hole, 100, 70)[3] === 255 && hole.x === 20);
  const half = one(mask(0, 0, W, H, 128, 0)).layers[0];
  check('マスク: 灰色は半分の濃さ', at(half, 50, 50)[3] === 128 && at(half, 50, 50)[0] === RED[0], String(at(half, 50, 50)));
  const off = one(mask(40, 30, 30, 20, 255, 0, true));
  check('マスク: 切ってあるマスクは掛けない', off.layers[0].image.width === 100 && off.notes === undefined);
  const gone = one(mask(150, 100, 10, 10, 255, 0));
  check('マスク: 全部隠れた絵は、絵の無いレイヤー', gone.layers.length === 0 && gone.skipped === 1);
  const nest = sourceFromPsd(psd(W, H, [group('組', [lay('ア', paint1), lay('イ', box(60, 60, 60, 60, BLUE))], { mask: mask(0, 0, 80, H, 255, 0), opacity: 0.5 })]), 'x');
  check('グループのマスクと不透明度は、中の 1 枚ずつに掛かる', nest.layers.map((l) => l.name).join() === 'ア,イ' && nest.layers[0].image.width === 60 && nest.layers[1].image.width === 20 && at(nest.layers[1], 70, 70)[3] === 128, JSON.stringify(nest.layers.map((l) => [l.x, l.image.width])));

  // クリッピング: 土台の丸の中だけに、影を乗算・光を通常で重ねる
  const base = round(100, 80, 40, 40, [200, 180, 160]), shade = box(90, 20, 90, 120, GRAY), light = box(60, 60, 20, 20, [255, 255, 255]);
  const clipped = sourceFromPsd(psd(W, H, [lay('光', light, { clipping: true, opacity: 0.5 }), lay('影', shade, { clipping: true, blendMode: 'multiply' }), lay('顔', base)]), 'x');
  const l = clipped.layers[0];
  check('クリッピング: 下の絵に合成して 1 枚・名前は下の絵', clipped.layers.length === 1 && l.name === '顔' && has(clipped.notes, 'クリッピングの絵を 2 枚、下の絵に重ねました'), String(clipped.notes));
  check('クリッピング: 形（α）は下の絵のまま', l.x === trim(base).x && l.image.width === trim(base).image.width && l.image.data.every((v, i) => i % 4 !== 3 || v === trim(base).image.data[i]));
  const near = (a: readonly number[], b: readonly number[], d = 1): boolean => a.every((v, i) => Math.abs(v - b[i]) <= d);
  check('クリッピング: 乗算の影・半分の光・何も無い所', near(at(l, 120, 80), [100, 90, 80, 255]) && near(at(l, 70, 70), [228, 218, 208, 255]) && near(at(l, 82, 100), [200, 180, 160, 255]), `${at(l, 120, 80)} / ${at(l, 70, 70)}`);
  const hidden = sourceFromPsd(psd(W, H, [lay('影', shade, { clipping: true, hidden: true }), lay('顔', base)]), 'x');
  check('クリッピング: 消してある影は混ぜず、別の 1 枚で残す', hidden.layers.map((v) => `${v.name}${v.hidden ? '-' : ''}`).join() === '影-,顔' && near(at(hidden.layers[1], 120, 80), [200, 180, 160, 255]));
  const other = sourceFromPsd(psd(W, H, [lay('前髪', box(70, 30, 60, 30, BLUE), { clipping: true }), lay('顔', base)]), 'x');
  check('クリッピング: 別のスロットの名前の絵は合成しない（形は下の絵の中だけ）', other.layers.map((v) => v.name).join() === '前髪,顔' && at(other.layers[0], 100, 50)[3] === 255 && at(other.layers[0], 72, 42)[3] === 0 && near(at(other.layers[1], 100, 50), [200, 180, 160, 255]));
  const deep = sourceFromPsd(psd(W, H, [group('影の組', [lay('影 1', box(100, 40, 60, 80, GRAY)), lay('影 2', box(60, 90, 40, 40, GRAY))], { clipping: true, blendMode: 'multiply' }), lay('顔', base)]), 'x');
  check('クリッピングしたグループも、1 枚にしてから合成する', deep.layers.length === 1 && near(at(deep.layers[0], 120, 80), [100, 90, 80, 255]) && near(at(deep.layers[0], 80, 100), [100, 90, 80, 255]) && near(at(deep.layers[0], 80, 60), [200, 180, 160, 255]));

  const odd = sourceFromPsd(psd(W, H, [lay('頭', base, { blendMode: 'screen' }), lay('胴体', paint1)]), 'x');
  const built = buildCharacter(odd, FRONT, PLAIN);
  check('合成モードが通常でないレイヤーは、通常で取り込んで知らせる', has(built.notes, '合成モードが通常でないレイヤーが 1 枚ありました') && near(at(shown(built.character, 'head')!, 100, 80), [200, 180, 160, 255]));
}

console.log('--- 線と塗りのグループ・はぐれ点・背景 ---');
{
  const W = 1000, H = 1000;
  const line: Art = draw(ellipse(500, 500, 60, 60, [20, 20, 20], null)), fill = round(500, 500, 54, 54, [240, 200, 170]), shade = box(500, 440, 60, 120, GRAY);
  const s = sourceFromPsd(psd(W, H, [group('前腕（左）', [lay('影', shade, { clipping: true, blendMode: 'multiply' }), lay('塗り', fill), lay('線画', line)])]), 'x');
  const l = s.layers[0];
  check('線・塗り・影のグループは、グループの名前の 1 枚にする', s.layers.length === 1 && l.name === '前腕（左）' && l.path.length === 0 && has(s.notes, '線と塗りに分かれたグループを 1 個、1 枚に重ねました'), `${s.layers.map((v) => v.name)} ${s.notes}`);
  check('その色: 線・塗り・影の掛かった塗り', at(l, 442, 500).join() === '20,20,20,255' && at(l, 470, 500).join() === '240,200,170,255' && at(l, 530, 500).join() === '120,100,85,255', `${at(l, 442, 500)} / ${at(l, 470, 500)} / ${at(l, 530, 500)}`);
  const c = buildCharacter(s, FRONT, PLAIN).character;
  check('1 枚になったグループが、そのままスロットに入る', sameArt(shown(c, 'armLowerL'), { image: l.image, x: l.x, y: l.y }));
  const few = sourceFromPsd(psd(W, H, [group('目（左）', [lay('基本', line), lay('線', fill, { hidden: true }), lay('閉じ目', shade, { hidden: true })])]), 'x');
  check('役割の名前が過半に満たないグループは、替え絵のグループのまま', few.layers.map((v) => v.path.join() + '>' + v.name).join(' ') === '目（左）>基本 目（左）>線 目（左）>閉じ目' && few.notes === undefined);
  check('役割だけの名前の見分け', ['線', '線画 2', '主線のコピー', '下塗り', 'Shadow', 'line art', '塗り 影'].every(isRoleName) && !['線路', '基本', '影山', 'レイヤー 1', ''].some(isRoleName));

  /** 大きな丸に、離れた点を足した絵。 */
  const dotted = (...dots: [number, number, number, number][]): Art => {
    const image = { data: new Uint8ClampedArray(W * H * 4), width: W, height: H }, p = round(300, 300, 150, 150);
    for (let y = 0; y < p.image.height; y++) image.data.set(p.image.data.subarray(y * p.image.width * 4, (y + 1) * p.image.width * 4), ((p.y + y) * W + p.x) * 4);
    for (const [x, y, w, h] of dots) for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) image.data.set([0, 0, 0, 255], ((y + j) * W + x + i) * 4);
    return { image, x: 0, y: 0 };
  };
  const read = (a: Art): RigSource => sourceFromPsd(psd(W, H, [lay('頭', a)]), 'x');
  const far = read(dotted([800, 800, 3, 3], [20, 940, 4, 2]));
  check('遠くの小さな点は消え、絵の大きさは丸だけになる', far.layers[0].image.width <= 301 && has(far.notes, '絵から離れた小さな点や線を 2 個消しました'), `${far.layers[0].image.width} ${far.notes}`);
  const mole = read(dotted([470, 300, 4, 4]));
  check('近くの点（ほくろ・飛沫）は残す', at(mole.layers[0], 471, 301)[3] === 255 && mole.notes === undefined);
  const chain = read(dotted([470, 300, 4, 4], [525, 300, 4, 4]));
  check('消えないのは、小さくない塊から数えて近い点だけ（点の隣の点は、遠ければ消える）', at(chain.layers[0], 471, 301)[3] === 255 && at(chain.layers[0], 526, 301)[3] === 0);
  const star = read(dotted([700, 300, 20, 20]));
  check('遠くても、小さくない絵は残す', at(star.layers[0], 710, 310)[3] === 255);
  const edge = read(dotted([0, 0, 600, 2], [998, 100, 2, 300]));
  check('画面の縁に張り付いた細い線は消える', edge.layers[0].image.width <= 301 && has(edge.notes, '2 個消しました'), `${edge.layers[0].image.width} ${edge.notes}`);

  const paper = (name: string, a: Art): RigSource => sourceFromPsd(psd(200, 100, [lay('頭', round(50, 50, 20, 20)), lay(name, a)]), 'x');
  const white = box(0, 0, 200, 100, [250, 250, 245]);
  check('背景・background・bg・用紙・紙・paper の、1 色の紙は読み飛ばす', ['背景', 'Background', 'BG', '用紙', '紙', 'paper', '背景 のコピー'].every((n) => { const s2 = paper(n, white); return s2.layers.length === 1 && has(s2.notes, '背景を外しました') && s2.skipped === 0; }));
  const scene: Art = { image: { data: white.image.data.slice(), width: 200, height: 100 }, x: 0, y: 0 };
  for (let y = 0; y < 100; y++) for (let x = 0; x < 60; x++) scene.image.data.set([40, 120, 200, 255], (y * 200 + x) * 4);
  check('絵の描いてある背景・小さい紙・別の名前の紙は外さない', paper('背景', scene).layers.length === 2 && paper('背景', box(0, 0, 150, 100, [250, 250, 245])).layers.length === 2 && paper('頭 2', white).layers.length === 2);
}

console.log('--- 名前の読み方 ---');
{
  const want: [string, string | null][] = [
    ['肩', 'armUpper?'], ['左肩', 'armUpperL'], ['髪', 'hairFront'], ['頭の髪', 'hairFront'], ['ひたいあて', 'headAcc'], ['額当て', 'headAcc'], ['鉢巻', 'headAcc'], ['はちまき', 'headAcc'], ['バンダナ', 'headAcc'], ['カチューシャ', 'headAcc'],
    ['ズボン', 'hips'], ['パンツ', 'hips'], ['ボトムス', 'hips'], ['両目', 'eye?'], ['左目', 'eyeL'], ['右目', 'eyeR'], ['左右の目', 'eye?'], ['両眉', 'brow?'], ['左眉', 'browL'], ['右まゆ', 'browR'], ['右うで装備', null], ['口', 'mouth'], ['レイヤー 3', null], ['選択部分から', null],
  ];
  const bad = want.filter(([n, s]) => (matchSlotName(n, 'front')?.slot ?? null) !== s).map(([n]) => `${n}=${matchSlotName(n, 'front')?.slot}`);
  check('足した名前と、両目・左目・右目・両眉', bad.length === 0, bad.join(' '));
  const bones: [string, string][] = [['眼鏡', 'head'], ['メガネ', 'head'], ['ゴーグル', 'head'], ['頬', 'head'], ['ほほ（左）', 'head'], ['チーク', 'head'], ['ほくろ', 'head'], ['そばかす', 'head'], ['傷', 'head'], ['ひげ', 'head'], ['涙', 'head'], ['汗 2', 'head'], ['角', 'head'], ['右の角', 'head'], ['リボン', 'head'], ['アホ毛', 'head'],
    ['マフラー', 'neck'], ['スカーフ', 'neck'], ['首輪', 'neck'], ['ネクタイ', 'chest'], ['羽', 'chest'], ['翼', 'chest'], ['リュック', 'chest'], ['ベルト', 'hip'], ['刀', 'hip'], ['剣', 'hip'], ['鞘', 'hip'], ['ポーチ', 'hip']];
  const off = bones.filter(([n, b]) => attachOf(n)?.bone !== b).map(([n]) => `${n}=${attachOf(n)?.bone}`);
  check('付ける骨が名前で分かる物', off.length === 0 && attachOf('刀鍛冶') === null && attachOf('口') === null, off.join(' '));
  check('意味の無い名前', ['レイヤー 12', 'Layer 3 copy', 'レイヤー 3 のコピー 2', '選択部分から', '選択範囲', '挿入されたイメージ', '無題', '名称未設定', 'グループ 1', '画像 2', '12', ''].every(isPlainName) && !['頭', '前髪', 'レイヤード', '剣', '基本', '閉じる'].some(isPlainName));

  const body = raw('胴体', round(200, 300, 50, 70)), head = raw('頭', round(200, 160, 60, 60));
  const build = (layers: RigSourceLayer[], o = PLAIN, t = FRONT) => buildCharacter(source(400, 600, [...layers, head, body]), t, o).character;
  const own = (c: RigCharacter): string => c.customSlots.map((s) => `${s.name}→${s.bone}`).join(' ');
  const A = (x: number, y: number): Art => round(x, y, 14, 20, RED);
  const arms = build([raw('左肩', A(130, 260)), raw('左腕', A(120, 300)), raw('左手', A(110, 340))]);
  check('肩＋腕＋手 → 上腕・前腕・手', !!arms.slots.armUpperL && !!arms.slots.armLowerL && !!arms.slots.handL && arms.slots.armLowerL.variants[0].y > arms.slots.armUpperL.variants[0].y);
  const arm = build([raw('左腕', A(120, 300))]), sh = build([raw('左肩', A(130, 260))]);
  check('「腕」だけ・「肩」だけなら、どちらも上腕の扱い', !!arm.slots.armUpperL && !arm.slots.armLowerL && !!sh.slots.armUpperL);
  const both = build([raw('左肩', A(130, 255)), raw('上腕（左）', A(125, 270)), raw('前腕（左）', A(120, 300))]);
  check('上腕も前腕も在る時の「肩」は、上腕の骨に付けた自分のパーツ', own(both) === '左肩→armUpperL' && !!both.slots.armUpperL && !!both.slots.armLowerL, own(both));
  const hair = build([raw('髪', A(200, 110)), raw('前髪', A(200, 130))]), only = build([raw('髪', A(200, 110))]);
  check('「髪」: 前髪が在れば頭に付く物・無ければ前髪', own(hair) === '髪→head' && !!hair.slots.hairFront && own(only) === '' && !!only.slots.hairFront, own(hair));
  const pants = build([raw('ズボン', A(200, 380))]), more = build([raw('ズボン', A(200, 390)), raw('腰', A(200, 370))]);
  check('「ズボン」: 腰。腰の絵が別に在れば、腰に付く物', !!pants.slots.hips && own(more) === 'ズボン→hip');
  const small = build([raw('眼鏡', A(200, 160)), raw('マフラー', A(200, 230)), raw('リュック', A(200, 300)), raw('刀', A(260, 380))]);
  check('眼鏡・マフラー・リュック・刀は、その骨に付く（未割り当てにならない）', own(small) === '眼鏡→head マフラー→neck リュック→chest 刀→hip' && small.loose.length === 0, own(small));

  const face = build([raw('右目', A(230, 160), { path: ['顔'] }), raw('左目', A(170, 160), { path: ['顔'] }), raw('口', A(200, 190), { path: ['顔'] }), raw('輪郭', round(200, 165, 50, 50), { path: ['顔'] })]);
  check('「顔」の中の「目」「口」は、子の名前のスロットへ', !!face.slots.eyeL && !!face.slots.eyeR && !!face.slots.mouth && face.slots.face?.variants.length === 1, Object.keys(face.slots).join());
  const mouth = build([raw('a', A(200, 190), { path: ['口'], hidden: true }), raw('I', A(200, 190), { path: ['口'], hidden: true }), raw('レイヤー 5', A(200, 190), { path: ['口'] }), raw('レイヤー 6', A(200, 191), { path: ['口'], hidden: true })], GUESS);
  check('口のグループの子: 名前はそのまま・意味の無い名前は 基本・絵 2', mouth.slots.mouth.variants.map((v) => v.name).join() === 'a,I,基本,絵 2' && mouth.slots.mouth.active === 2, mouth.slots.mouth.variants.map((v) => v.name).join());
  const say = build([raw('a', A(200, 190), { path: ['口'], hidden: true }), raw('レイヤー 5', A(200, 190), { path: ['口'] })]);
  check('guess が無ければ、意味の無い名前もそのまま', say.slots.mouth.variants.map((v) => v.name).join() === 'a,レイヤー 5');
}

console.log('--- 目の部品 ---');
{
  const W = 400, H = 400, white = (x: number): Art => round(x, 160, 24, 18, [255, 255, 255]), black = (x: number): Art => round(x + 4, 160, 10, 12, [20, 20, 30]), lash = (x: number): Art => box(x - 24, 138, 48, 5, [60, 30, 30]);
  const head = raw('頭', round(200, 160, 100, 100, [250, 220, 200])), body = raw('胴体', round(200, 320, 50, 60));
  const pair = (f: (x: number) => Art): Art => { const s = stackPair(f(150), f(250)); return s; };
  const apart = buildCharacter(source(W, H, [raw('まつ毛', pair(lash)), raw('黒目', pair(black)), raw('白目', pair(white)), head, body]), FRONT, PLAIN).character;
  check('白目・黒目・まつ毛（両目ずつの 3 枚）→ 左右 1 枚ずつの目', apart.slots.eyeL?.variants.length === 1 && apart.slots.eyeR?.variants.length === 1 && apart.loose.length === 0, Object.keys(apart.slots).join());
  const eye = shown(apart, 'eyeL')!;
  check('重ねた色: まつ毛・黒目・白目', at(eye, 150, 140).join() === '60,30,30,255' && at(eye, 154, 160).join() === '20,20,30,255' && at(eye, 135, 160).join() === '255,255,255,255' && eye.x + eye.image.width <= 200, `${at(eye, 150, 140)} / ${at(eye, 154, 160)} / ${at(eye, 135, 160)}`);
  const sides = buildCharacter(source(W, H, [raw('左まつげ', lash(150)), raw('左の瞳', black(150)), raw('左白目', white(150)), raw('右まつげ', lash(250)), raw('右の瞳', black(250)), raw('右白目', white(250)), head, body]), FRONT, PLAIN).character;
  check('左右の書いてある部品も、側ごとに 1 枚', at(shown(sides, 'eyeL')!, 154, 160).join() === '20,20,30,255' && at(shown(sides, 'eyeR')!, 254, 160).join() === '20,20,30,255' && Object.keys(sides.slots).length === 4, Object.keys(sides.slots).join());
  const grouped = buildCharacter(source(W, H, [raw('黒目', black(150), { path: ['目（左）'] }), raw('白目', white(150), { path: ['目（左）'] }), raw('閉じ目', lash(150), { path: ['目（左）'], hidden: true }), head, body]), FRONT, PLAIN).character;
  check('目のグループの中の部品は「基本」1 枚に重ね、替え絵（閉じ目）は残す', grouped.slots.eyeL.variants.map((v) => v.name).join() === '基本,閉じ目' && at(shown(grouped, 'eyeL')!, 154, 160).join() === '20,20,30,255', grouped.slots.eyeL.variants.map((v) => v.name).join());
  const rival = buildCharacter(source(W, H, [raw('まつ毛（左）', lash(150)), raw('基本', white(150), { path: ['目（左）'] }), raw('閉じ目', black(150), { path: ['目（左）'], hidden: true }), head, body]), FRONT, PLAIN).character;
  check('替え絵の在る「目」には混ぜず、目の骨に付ける', rival.slots.eyeL.variants.length === 2 && rival.customSlots.map((s) => `${s.name}→${s.bone}`).join() === 'まつ毛（左）→eyeL', JSON.stringify(rival.customSlots.map((s) => [s.name, s.bone])));
  check('目の部品の名前と側', eyePartSide('白目', 'front') === '?' && eyePartSide('左の黒目', 'front') === 'L' && eyePartSide('上まつ毛 右', 'front') === 'R' && eyePartSide('iris_L', 'front') === 'L' && eyePartSide('目', 'front') === null);
}
/** 2 枚を 1 枚の絵にする（離れた物どうし）。 */
function stackPair(a: Art, b: Art): Art {
  const x = Math.min(a.x, b.x), y = Math.min(a.y, b.y), w = Math.max(a.x + a.image.width, b.x + b.image.width) - x, h = Math.max(a.y + a.image.height, b.y + b.image.height) - y;
  const data = new Uint8ClampedArray(w * h * 4);
  for (const p of [a, b]) for (let j = 0; j < p.image.height; j++) for (let i = 0; i < p.image.width; i++) if (p.image.data[(j * p.image.width + i) * 4 + 3] > 0) data.set(p.image.data.subarray((j * p.image.width + i) * 4, (j * p.image.width + i) * 4 + 4), ((p.y - y + j) * w + p.x - x + i) * 4);
  return { image: { data, width: w, height: h }, x, y };
}

console.log('--- 左右 1 組の 1 枚 ---');
{
  const open = raw('開き', stackPair(round(150, 160, 24, 18), round(250, 160, 24, 18))), shut = raw('閉じ', stackPair(box(130, 160, 40, 4, RED), box(232, 160, 40, 4, RED)), { hidden: true });
  const cut = splitPairImage([open, shut], 200);
  check('替え絵を、全部で決めた 1 本の線で左右に切る', !!cut && cut.length === 2 && cut.every((p) => p.left.x + p.left.image.width <= 200 && p.right.x >= 200) && sameArt(cut[0].left, round(150, 160, 24, 18)) && sameArt(cut[1].right, box(232, 160, 40, 4, RED)), JSON.stringify(cut?.map((p) => [p.left.x, p.right.x])));
  check('片方しか無い替え絵が混じる・1 つの塊・ほとんどすき間の無い物は分けない', splitPairImage([open, raw('ウインク', round(150, 160, 20, 10))], 200) === null && splitPairImage([raw('口', round(200, 200, 40, 20))], 200) === null && splitPairImage([raw('近い', stackPair(box(100, 100, 50, 20, RED), box(151, 100, 50, 20, RED)))], 150) === null);
  const crumbs = stackPair(stackPair(round(150, 160, 24, 18), round(250, 160, 24, 18)), box(199, 160, 2, 2, RED));
  check('間に小さな点が在っても分けられる', !!splitPairImage([raw('目', crumbs)], 200));
  const head = raw('頭', round(200, 160, 100, 100)), body = raw('胴体', round(200, 320, 50, 60));
  const build = (l: RigSourceLayer[], t = FRONT) => buildCharacter(source(400, 400, [...l, head, body]), t, PLAIN).character;
  const eyes = build([{ ...open, path: ['目'] }, { ...shut, path: ['目'] }, raw('ウインク', round(250, 160, 20, 10), { path: ['目'], hidden: true })]);
  check('「目」グループ（両目で 1 枚）→ 左右に替え絵ごと入る・片目だけの替え絵はその側だけ', eyes.slots.eyeL.variants.map((v) => v.name).join() === '開き,閉じ' && eyes.slots.eyeR.variants.map((v) => v.name).join() === '開き,閉じ,ウインク', `${eyes.slots.eyeL?.variants.map((v) => v.name)} / ${eyes.slots.eyeR?.variants.map((v) => v.name)}`);
  const list: [string, string][] = [['眉', 'brow'], ['両眉', 'brow'], ['耳', 'ear'], ['もみあげ', 'hairSide'], ['手', 'hand'], ['足', 'foot'], ['靴', 'foot']];
  const miss = list.filter(([n, s]) => { const extra = s === 'hand' ? [raw('上腕（左）', round(120, 260, 12, 20))] : s === 'foot' ? [raw('太もも（左）', round(150, 340, 12, 20))] : []; const c = build([raw(n, stackPair(round(110, 200, 14, 14), round(290, 200, 14, 14))), ...extra]); return !(c.slots[s + 'L'] && c.slots[s + 'R'] && c.slots[s + 'L'].variants[0].x < 200 && c.slots[s + 'R'].variants[0].x > 200); });
  check('眉・耳・もみあげ・手・足・靴も同じ', miss.length === 0, miss.map(([n]) => n).join());
  const side = build([{ ...open, name: '目' }], BUILTIN_TEMPLATES.find((t) => t.id === 'side-standard')!);
  check('横向きの素体では分けない', Object.keys(side.slots).filter((s) => /^eye/.test(s)).length === 1);
  const word = build([raw('左目', stackPair(round(150, 160, 24, 18), round(250, 160, 24, 18)))]);
  check('左右の書いてある名前の絵は分けない', !!word.slots.eyeL && !word.slots.eyeR && word.slots.eyeL.variants[0].image.width > 100);
}

console.log('--- 形から当てる ---');
{
  const src = figSource;
  // 全部の名前を消しても、手足と胴・頭は当たる
  const blind: RigSource = { ...src, layers: src.layers.filter((l) => !l.hidden && l.name !== '閉じる').map((l, i) => ({ ...l, name: `レイヤー ${i + 1}`, path: [] })) };
  const r = buildCharacter(blind, QUARTER, GUESS), c = r.character;
  const hit = fig.expect.filter((e) => e.slots.length > 0 && e.slots.every((s) => { const a = shown(c, s); return !!a && a.x >= trim(e.art).x - 1 && a.x + a.image.width <= trim(e.art).x + trim(e.art).image.width + 1; }));
  const all = fig.expect.filter((e) => e.slots.length > 0);
  check('名前が 1 つも無くても、手足・胴・頭・後ろ髪が当たる', [...LIMBS, 'body', 'head', 'hairBack'].every((s) => shown(c, s)), `${hit.length}/${all.length} 枚・外れ ${all.filter((e) => !hit.includes(e)).map((e) => e.name + '=' + e.slots).join(' ')}`);
  check('当たらなかった絵も、骨に付けた自分のパーツになって見た目が欠けない', c.loose.length === 0 && diffRate(restOnWhite(c, QUARTER), stackOnWhite(blind)) <= 0.5, `自分のパーツ ${c.customSlots.length}・差 ${diffRate(restOnWhite(c, QUARTER), stackOnWhite(blind)).toFixed(4)}%`);
  await writePng('blind-rest.png', restOnWhite(c, QUARTER));

  const read = readSource(src, QUARTER, { custom: new Map(), occupied: new Set(), guess: true });
  const twice = [...read.placed].filter(([, u]) => u.length > 1);
  check('1 つのスロットに 2 枚を当てない', twice.length === 0 && read.guessed === 6, twice.map(([s]) => s).join());
  const target = src.layers.findIndex((l) => l.name === '選択部分から' && sameImage(l.image, trim(fig.expect.find((e) => e.slots[0] === 'body')!.art).image));
  const taken = guessSlots(src.layers, QUARTER, new Set(['body', 'neck', 'hips']), { x: 0, y: 0, w: src.width, h: src.height }).find((h) => h.index === target);
  check('もう埋まっているスロットには入れない（近い骨の自分のパーツになる）', taken?.slot !== 'body' && !!boneDef(taken!.bone), JSON.stringify(taken));
  check('見えていない絵・名前のある絵は相手にしない', guessSlots(src.layers.map((l) => ({ ...l, hidden: true })), QUARTER, new Set(), { x: 0, y: 0, w: src.width, h: src.height }).length === 0 && guessSlots([raw('頭', round(300, 200, 100, 100))], QUARTER, new Set(), { x: 0, y: 0, w: 640, h: 648 }).length === 0);
  const weak = buildCharacter(source(640, 648, [raw('レイヤー 9', draw(capsule(20, 20, 60, 40, 4, 4, RED, null))), raw('頭', round(336, 210, 120, 110)), raw('胴体', round(336, 400, 50, 60))]), QUARTER, GUESS);
  check('決め手の弱い絵は、近い骨に付けた自分のパーツ', weak.character.loose.length === 0 && weak.character.customSlots.length === 1 && weak.character.customSlots[0].name === 'レイヤー 9' && has(weak.notes, '名前の無いレイヤー 1 枚を、近い骨に付けた自分のパーツにしました'), JSON.stringify([weak.character.customSlots, weak.notes]));
}

console.log('--- 名前の整った PSD は、前と同じ ---');
{
  const now = legacyDigest({ sourceFromPsd, limitSource, buildCharacter, addVariants });
  for (const [k, v] of Object.entries(LEGACY)) check(`${k}: 取り込みを作り直す前と 1 つも変わらない`, now[k] === v, `${now[k]}（前 ${v}）`);
  check('比べた種類が前と同じ', Object.keys(now).sort().join() === Object.keys(LEGACY).sort().join());
}

console.log(`\n${passes} passed, ${failures} failed`);
if (failures > 0) process.exit(1);
