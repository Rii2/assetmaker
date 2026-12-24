// Run with: node --experimental-strip-types --no-warnings tests/psd-import-edge.test.ts
// 名前の整っていない PSD の取り込みの、端の条件（docs/assetmaker/pro-contract.md §6.1〜6.5）: 計算できない合成モード・グループへのクリッピング・小さなドット絵・ざらついた絵・
// 素体 11 種での当て方・上限を超える枚数・同じ名前で同時に見えている絵。ふつうの場合は psd-import.test.ts。絵は全部この場で作る。
import type { Layer } from 'ag-psd';
import { buildCharacter } from '../src/rig/assign.ts';
import { slotsBackToFront } from '../src/rig/family.ts';
import { mouthShapes } from '../src/rig/lipsync.ts';
import { removeStray } from '../src/rig/layer-image.ts';
import { buildMannequin } from '../src/rig/mannequin.ts';
import type { Rgb } from '../src/rig/mannequin-shapes.ts';
import { splitPairImage } from '../src/rig/pair-split.ts';
import { replaceArt } from '../src/rig/replace-art.ts';
import { sourceFromPsd } from '../src/rig/source.ts';
import { BUILTIN_TEMPLATES } from '../src/rig/templates.ts';
import { RIG_MAX_SLOTS, RIG_MAX_VARIANTS } from '../src/rig/types.ts';
import type { BuildOptions, RigCharacter, RigSource, RigSourceLayer, RigTemplate } from '../src/rig/types.ts';
import { at, box, diffRate, group, lay, psd, raw, restOnWhite, round, sameImage, shown, source, stackOnWhite, type Art } from './psd-import-figure.ts';

let passes = 0;
let failures = 0;
function check(name: string, ok: boolean, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
  if (ok) passes++; else failures++;
}
const template = (id: string): RigTemplate => BUILTIN_TEMPLATES.find((t) => t.id === id)!;
const FRONT = template('front-sd'), SIDE = template('side-standard');
const GUESS: BuildOptions = { splitLimbs: false, fillHidden: false, joints: 'auto', guess: true, order: 'auto' };
const PLAIN: BuildOptions = { splitLimbs: false, fillHidden: false, joints: 'auto' };
const RED: Rgb = [210, 40, 40], BLUE: Rgb = [40, 60, 210], GRAY: Rgb = [128, 128, 128];
const has = (notes: readonly string[] | undefined, text: string): boolean => !!notes?.some((n) => n.includes(text));
const near = (a: readonly number[], b: readonly number[], d = 1): boolean => b.every((v, i) => Math.abs(v - a[i]) <= d);
const names = (s: RigSource): string => s.layers.map((l) => l.name).join();
const variants = (c: RigCharacter, slot: string): string => c.slots[slot]?.variants.map((v) => v.name).join() ?? '';
/** 基準の姿勢の絵と、PSD を重ねた絵の差（%）。 */
const off = (c: RigCharacter, t: RigTemplate, s: RigSource): number => diffRate(restOnWhite(c, t), stackOnWhite(s));
/** 決まった並びの乱数（mulberry32）。 */
function random(seed: number): () => number {
  let s = seed;
  return () => { s = (s + 0x6d2b79f5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

console.log('--- 合成モードとクリッピングの端 ---');
{
  const W = 200, H = 160, face = round(100, 80, 40, 40, [200, 180, 160]), shade = box(90, 20, 90, 120, GRAY);
  const tone = (blendMode: Layer['blendMode']) => buildCharacter(sourceFromPsd(psd(W, H, [lay('影', shade, { clipping: true, blendMode }), lay('頭', face)]), 'x'), FRONT, PLAIN);
  const soft = tone('soft light'), mul = tone('multiply');
  check('計算できない合成モードのクリッピングは、通常で重ねて知らせる（乗算は計算できるので言わない）', has(soft.notes, '合成モードが通常でないレイヤーが 1 枚ありました') && near(at(shown(soft.character, 'head')!, 120, 80), GRAY)
    && !has(mul.notes, '合成モード') && near(at(shown(mul.character, 'head')!, 120, 80), [100, 90, 80]), soft.notes.join(' / '));

  const brow = lay('左眉', box(40, 60, 60, 10, BLUE), { clipping: true });
  const on = sourceFromPsd(psd(W, H, [brow, group('頭', [lay('肌', face)])]), 'x');
  check('グループにクリッピングした別のスロットの絵も、下の絵の中だけに出る', names(on) === '左眉,肌' && at(on.layers[0], 50, 65)[3] === 0 && at(on.layers[0], 90, 65)[3] === 255, names(on));
  const none = sourceFromPsd(psd(W, H, [brow, group('頭', [lay('肌', box(10, 10, 4, 4, RED, 0))])]), 'x');
  check('下のグループに絵が無ければ、乗っている絵も出ない（読み飛ばした数に入る）', none.layers.length === 0 && none.skipped === 2, `${names(none)}・${none.skipped}`);
  const under = sourceFromPsd(psd(W, H, [lay('影', shade, { clipping: true, blendMode: 'multiply' }), lay('左眉', box(70, 60, 50, 10, [200, 100, 60]), { clipping: true }), lay('顔', face)]), 'x');
  check('下の絵に乗せた影は、間に在る別のスロットの絵にも掛かる', names(under) === '左眉,顔' && near(at(under.layers[0], 100, 65), [100, 50, 30]) && near(at(under.layers[0], 80, 65), [200, 100, 60]), `${at(under.layers[0], 100, 65)}`);

  const line = lay('線画', box(60, 40, 80, 4, [20, 20, 20])), fill = lay('塗り', face), hair = round(100, 70, 70, 60, BLUE);
  const deep = sourceFromPsd(psd(W, H, [group('頭', [line, fill, lay('後ろ髪', hair)])]), 'x'), front = sourceFromPsd(psd(W, H, [group('頭', [lay('前髪', box(60, 40, 80, 20, BLUE)), line, fill])]), 'x');
  check('線と塗りのグループの中の別のスロットの絵: 奥に在った物は奥・手前の物は手前のまま', names(deep) === '頭,後ろ髪' && names(front) === '前髪,頭' && near(at(stackLook(deep), 100, 80), [200, 180, 160]), `${names(deep)} ｜ ${names(front)}`);
}
/** PSD を重ねた絵（キャンバスの左上から）。 */
function stackLook(s: RigSource): Art { return { image: stackOnWhite(s), x: 0, y: 0 }; }

console.log('--- はぐれ点の掃除の端 ---');
{
  /** 四角 [x, y, 幅, 高さ] を並べた、画面いっぱいの 1 枚。 */
  const dots = (W: number, H: number, ...rects: [number, number, number, number][]): Art => {
    const a = box(0, 0, W, H, RED, 0);
    for (const [x, y, w, h] of rects) for (let j = y; j < y + h; j++) for (let i = x; i < x + w; i++) a.image.data[(j * W + i) * 4 + 3] = 255;
    return a;
  };
  const keep = (name: string, W: number, H: number, ...rects: [number, number, number, number][]): boolean => { const s = sourceFromPsd(psd(W, H, [lay(name, dots(W, H, ...rects))]), 'x'); return s.notes === undefined && rects.every(([x, y]) => at(s.layers[0], x, y)[3] === 255); };
  check('小さなドット絵の、画面の端に触れる靴・耳の先・手は消さない（端の線は、細長い物だけ）', keep('足', 64, 64, [20, 62, 6, 2], [36, 62, 5, 2]) && keep('足', 32, 32, [8, 31, 4, 1], [18, 31, 3, 1]) && keep('獣耳', 128, 128, [40, 0, 4, 2], [80, 0, 3, 2]) && keep('手', 64, 64, [0, 30, 2, 7], [62, 30, 2, 6]));

  // 塊が 10 万個を超えるざらついた絵（写真の粒・砂目のブラシ）。総当たりで近くを探すと、この 1 枚に 1 分かかった
  const rnd = random(5), S = 2000, noise = box(0, 0, S, S, RED, 0);
  for (let i = 3; i < noise.image.data.length; i += 4) if (rnd() < 0.36) noise.image.data[i] = 255;
  const t0 = performance.now(), gone = removeStray(noise.image, 0, 0, S, S), ms = performance.now() - t0;
  check('ざらついた 2,000 角の絵でも、掃除は 10 秒以内', ms < 10000, `${ms.toFixed(0)} ms・${gone} 個`);

  // 1 画素の点が 49 万個。点ごとの幅を 1 度に引数へ並べると、呼び出しの深さの上限を超えて例外になった
  const grid = box(0, 0, 1400, 1400, RED, 0);
  for (let y = 0; y < 1400; y += 2) for (let x = 0; x < 1400; x += 2) grid.image.data[(y * 1400 + x) * 4 + 3] = 255;
  let thrown = '';
  try { splitPairImage([raw('目', grid)], 700); } catch (e) { thrown = String(e); }
  check('点が 49 万個ある絵でも、左右の分けが例外にならない', thrown === '', thrown);
}

console.log('--- 素体ごとの当て方 ---');
for (const t of BUILTIN_TEMPLATES) {
  // 人形の絵をそのまま、名前を全部消して並べる。ほおの赤みだけの「顔」は数えない
  const doll = buildMannequin(t, { variants: false }), ids = slotsBackToFront(doll, t).map((d) => d.id).filter((id) => doll.slots[id] && id !== 'face').reverse();
  const s = source(t.width + 200, t.height + 100, ids.map((id, i) => { const v = doll.slots[id].variants[0]; return raw(`レイヤー ${i + 1}`, { image: v.image, x: v.x + 60, y: v.y + 40 }); }));
  const c = buildCharacter(s, t, GUESS).character, miss = ids.filter((id) => shown(c, id)?.image !== doll.slots[id].variants[0].image);
  check(`${t.id}: 名前の無い人形の絵が、全部もとのスロットに入る`, miss.length === 0 && off(c, t, s) <= 0.5, `${ids.length - miss.length}/${ids.length} 枚・差 ${off(c, t, s).toFixed(4)}%${miss.length ? '・外れ ' + miss.join() : ''}`);
}

console.log('--- 上限を超える枚数 ---');
{
  const total = (c: RigCharacter): number => Object.values(c.slots).reduce((n, s) => n + s.variants.length, 0);
  const many = source(400, 600, Array.from({ length: 30 }, (_, i) => raw(`種類 ${i}`, box(100 + i, 100, 50, 20, RED), { path: ['眼鏡'], hidden: i > 0 })));
  const r = buildCharacter(many, FRONT, PLAIN);
  check('自分のパーツのグループに 30 枚: 入りきらない 6 枚は未割り当てに残る（1 枚も失くさない）', total(r.character) === RIG_MAX_VARIANTS && r.character.loose.length === 6 && has(r.notes, '24 枚を割り当て') && has(r.notes, '未割り当て 6'), r.notes.join(' / '));

  const rnd = random(3), s = source(1000, 1000, Array.from({ length: 60 }, (_, i) => raw(`レイヤー ${i + 1}`, box(Math.floor(rnd() * 800), Math.floor(rnd() * 800), 60 + Math.floor(rnd() * 140), 60 + Math.floor(rnd() * 140), [(i * 37) % 255, (i * 91) % 255, 90]))));
  const b = buildCharacter(s, FRONT, GUESS), c = b.character;
  const told = /(\d+) 枚を、?(?:形と場所から当てました|近い骨に付けた)/.exec(b.notes.join(' '))?.[1], weak = /(\d+) 枚は、近い骨に付けた/.exec(b.notes.join(' '))?.[1];
  check('名前の無い絵が 60 枚: 自分のパーツの数に入るように重ねて、どれも失くさない', c.loose.length === 0 && Object.keys(c.slots).length <= RIG_MAX_SLOTS && c.customSlots.length === 22 && Number(told ?? 0) + Number(weak ?? 0) === 60, `自分のパーツ ${c.customSlots.length}・${b.notes.join(' / ')}`);
  // 絵が何重にも重なる乱数の並びなので、同じ骨の絵を 1 つにまとめた分だけ、重なりの順が変わる（消えるのではない）。塗られている所は同じ
  const ink = (im: { data: Uint8ClampedArray }): string => { let n = ''; for (let i = 0; i < im.data.length; i += 4 * 97) n += im.data[i] === 255 && im.data[i + 1] === 255 && im.data[i + 2] === 255 ? '.' : '#'; return n; };
  check('塗られている所は PSD と同じ', ink(restOnWhite(c, FRONT)) === ink(stackOnWhite(s)));
  const redrawn: RigSource = { ...s, layers: s.layers.map((l): RigSourceLayer => ({ ...l, image: box(0, 0, l.image.width, l.image.height, GRAY).image })) }, again = replaceArt(c, FRONT, redrawn);
  check('その PSD を描き直して差し替えても、どれも残らず入れ替わる', again.replaced === 60 && again.added === 0 && again.character.customSlots.length === c.customSlots.length && [...restOnWhite(again.character, FRONT).data].every((v) => v === 255 || v === 128), `${again.replaced}・${again.added}・${again.notes.join(' / ')}`);
  const plain = buildCharacter(s, FRONT, PLAIN).character, swapped = replaceArt(plain, FRONT, redrawn).character;
  const wrong = plain.loose.filter((v, i) => { const n = swapped.loose[i]; return n.x !== v.x || n.y !== v.y || n.image.width !== v.image.width || n.image.height !== v.image.height || n.image.data[0] !== GRAY[0]; });
  check('当てずに取り込んだ 60 枚の未割り当ては、1 枚ずつ自分の描き直しと入れ替わる', plain.loose.length === 60 && swapped.loose.length === 60 && wrong.length === 0, `相手の違う絵 ${wrong.length} 枚`);
}

console.log('--- 同じ名前で、同時に見えている絵 ---');
{
  const W = 400, H = 400, head = raw('頭', round(200, 160, 100, 100, [250, 220, 200])), body = raw('胴体', round(200, 320, 50, 60, RED));
  const make = (layers: RigSourceLayer[], o = GUESS, t = FRONT, rest = [head, body]) => { const s = source(W, H, [...layers, ...rest]), c = buildCharacter(s, t, o).character; return { c, d: off(c, t, s) }; };
  const pack = [raw('剣', box(300, 250, 12, 100, GRAY), { path: ['武器'] }), raw('鞘', box(330, 250, 14, 90, BLUE), { path: ['武器'] })];
  const armed = make(pack), before = make(pack, PLAIN);
  check('武器・帽子などのグループで 2 枚が見えていれば、重ねた物を出す（1 枚ずつも替え絵に残す）', variants(armed.c, 'itemR') === '基本,剣,鞘' && armed.d === 0, `${variants(armed.c, 'itemR')}・差 ${armed.d.toFixed(4)}%`);
  check('形から当てない時は、今までどおり 1 枚ずつの替え絵', variants(before.c, 'itemR') === '剣,鞘');

  const tall = [raw('レイヤー 1', box(90, 30, 220, 60, BLUE), { path: ['頭'] }), raw('レイヤー 2', box(120, 90, 60, 20, GRAY), { path: ['頭'], hidden: true })], twice = make([head, ...tall], GUESS, FRONT, [body]), back = twice.c.customSlots[0];
  check('「頭」のレイヤーと「頭」のグループが両方見えていれば、どちらも出す（手前が頭・もう 1 つは替え絵ごと頭に付く物）', twice.d === 0 && variants(twice.c, 'head') === '基本' && back?.name === '頭' && back.bone === 'head' && variants(twice.c, back.id) === '基本,絵 2', `${variants(twice.c, 'head')} ｜ ${back && variants(twice.c, back.id)}・差 ${twice.d.toFixed(4)}%`);

  const pair = (h: number, c: Rgb): Art => { const a = box(130, 150, 140, 20, c, 0); for (const x0 of [0, 100]) for (let y = 0; y < h; y++) for (let x = 0; x < 40; x++) a.image.data[(y * 140 + x0 + x) * 4 + 3] = 255; return a; };
  const eyes = make([raw('目', pair(5, [20, 20, 20])), raw('目', pair(20, BLUE)), raw('閉じ目', pair(3, RED), { hidden: true })]);
  check('「目」が 2 枚（線と塗り）: 1 枚に重ねてから左右に分ける', eyes.d === 0 && ['eyeL', 'eyeR'].every((e) => eyes.c.slots[e]?.variants.length === 1 && at(shown(eyes.c, e)!, e === 'eyeL' ? 140 : 240, 152)[0] === 20 && at(shown(eyes.c, e)!, e === 'eyeL' ? 140 : 240, 165)[2] === 210) && eyes.c.customSlots.length === 0, `${Object.keys(eyes.c.slots)}・差 ${eyes.d.toFixed(4)}%`);
  const lips = make([raw('口', box(180, 210, 40, 4, [20, 20, 20])), raw('口', box(182, 212, 36, 12, RED))]);
  check('「口」が 2 枚: 別のパーツにせず、1 枚に重ねる（口の形が替わる時に片方だけ残らない）', lips.d === 0 && variants(lips.c, 'mouth') === '基本' && lips.c.customSlots.length === 0);

  const arms = make([raw('腕', box(190, 280, 24, 90, BLUE)), raw('腕', box(200, 276, 24, 90, GRAY))], GUESS, SIDE);
  check('横向きで、重なった「腕」が 2 枚見えていれば、手前と奥の腕', !!shown(arms.c, 'armUpperR') && !!shown(arms.c, 'armUpperL') && sameImage(shown(arms.c, 'armUpperR')!.image, box(0, 0, 24, 90, BLUE).image) && arms.d === 0, `${Object.keys(arms.c.slots)}・差 ${arms.d.toFixed(4)}%`);

  // 「口/あ」（スロット/替え絵）の書き方をグループに付けた PSD。中の絵は、線と塗りの 2 枚とも名前が無い
  const set = (name: string, w: number, h: number, hidden = false) => [raw('レイヤー 1', box(200 - w / 2, 210, w, 3, [20, 20, 20]), { path: [name], hidden }), raw('レイヤー 2', box(200 - w / 2, 212, w, h, RED), { path: [name], hidden })];
  const talk = make([...set('口/あ', 30, 20), ...set('口/い', 40, 6, true), ...set('口/う', 14, 10, true)]);
  check('「口/あ」「口/い」という名前のグループ: 中を 1 枚に重ね、口の形の名前が残る', variants(talk.c, 'mouth') === 'あ,い,う' && mouthShapes(talk.c).join() === 'a,i,u' && talk.d === 0, `${variants(talk.c, 'mouth')}・${mouthShapes(talk.c)}`);

  const hat = raw('帽子', box(150, 40, 100, 40, BLUE), { hidden: true });
  check('PSD で隠してある帽子: 当てる時は出さない・当てない時は今までどおり出す', make([hat]).c.slots.headAcc.active === -1 && make([hat]).d === 0 && make([hat], PLAIN).c.slots.headAcc.active === 0);
}

console.log(`\n${passes} passed, ${failures} failed`);
if (failures > 0) process.exit(1);
