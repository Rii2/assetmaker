// Run with: node --experimental-strip-types --no-warnings tests/psd-replace.test.ts
// 絵だけの差し替え（replaceArt）・左右に分ける（splitPair）・worker の受け口（docs/assetmaker/pro-contract.md §6.3・6.6・6.7）。
// 絵は全部この場で描く（psd-import-figure.ts）。確認用の PNG は TEST_OUT（無ければ tests/out/psd-replace/）へ。
import { mkdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readPsd, type Layer, type Psd } from 'ag-psd';
import sharp from 'sharp';
import type { RGBAImage } from '../src/core/types.ts';
import { addVariants, buildCharacter } from '../src/rig/assign.ts';
import { addCustomSlot, addSkin, addVariant, moveVariant, setActive, setJoint, shiftZ } from '../src/rig/character.ts';
import type { VideoFactory, VideoOptions } from '../src/rig/export/video.ts';
import { createRigHandler, sanitizeJob } from '../src/rig/handler.ts';
import { alphaBox, scaleLayerImage } from '../src/rig/layer-image.ts';
import { buildMannequin, guideImage } from '../src/rig/mannequin.ts';
import { ellipse, type Rgb } from '../src/rig/mannequin-shapes.ts';
import { pairProblem, splitPair } from '../src/rig/pair-split.ts';
import { PAPER_FIT, PAPER_MOVED, PAPER_OFF } from '../src/rig/panel-model.ts';
import { animationsFor } from '../src/rig/presets/index.ts';
import { buildRigPsd } from '../src/rig/psd-out.ts';
import { makeColorSkins } from '../src/rig/recolor.ts';
import { replaceArt } from '../src/rig/replace-art.ts';
import { sourceFromPsd } from '../src/rig/source.ts';
import { BUILTIN_TEMPLATES } from '../src/rig/templates.ts';
import { RIG_EXPORT_DEFAULT, RIG_MAX_VARIANTS } from '../src/rig/types.ts';
import type { BuildOptions, PngCodec, RigCharacter, RigExportJob, RigReply, RigRequest, RigSource, RigSourceLayer } from '../src/rig/types.ts';
import { box, diffRate, draw, figure, group, lay, psd, raw, restOnWhite, round, sameArt, sameImage, shown, source, stackOnWhite, type Art } from './psd-import-figure.ts';

let passes = 0;
let failures = 0;
function check(name: string, ok: boolean, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
  if (ok) passes++; else failures++;
}
const OUT = resolve(process.env.TEST_OUT ?? fileURLToPath(new URL('./out/psd-replace/', import.meta.url)));
mkdirSync(OUT, { recursive: true });
const toPng = (img: RGBAImage) => sharp(Buffer.from(img.data.buffer, img.data.byteOffset, img.data.byteLength), { raw: { width: img.width, height: img.height, channels: 4 } }).png();

const QUARTER = BUILTIN_TEMPLATES.find((t) => t.id === 'quarter-sd')!, FRONT = BUILTIN_TEMPLATES.find((t) => t.id === 'front-sd')!, SIDE = BUILTIN_TEMPLATES.find((t) => t.id === 'side-standard')!;
const GUESS: BuildOptions = { splitLimbs: false, fillHidden: false, joints: 'auto', guess: true, order: 'auto' };
const RED: Rgb = [210, 40, 40], BLUE: Rgb = [40, 60, 210];
const has = (notes: readonly string[] | undefined, text: string): boolean => !!notes?.some((n) => n.includes(text));

const memo = new WeakMap<object, string>();
const pixels = (d: Uint8ClampedArray): string => { let h = memo.get(d); if (!h) { h = createHash('sha1').update(d).digest('hex').slice(0, 12); memo.set(d, h); } return h; };
/** 絵を画素の要約にした、キャラクターの全部。 */
const facts = (c: object): string => JSON.stringify(c, (_k, v) => (v?.data instanceof Uint8ClampedArray ? `${v.width}x${v.height}:${pixels(v.data)}` : v));
const attachments = (c: RigCharacter) => [...Object.entries(c.slots).flatMap(([slot, s]) => s.variants.map((a) => ({ slot, a }))), ...c.loose.map((a) => ({ slot: '-', a }))];
/** 絵のほかの全部（骨組み・スキン・順・設定）と、絵の id・名前・入っている所。 */
const frame = (c: RigCharacter): string => facts({ ...c, slots: Object.fromEntries(Object.entries(c.slots).map(([k, s]) => [k, [s.active, s.variants.map((v) => v.id + v.name)]])), loose: c.loose.map((v) => v.id + v.name) });
/** 絵の変わった所（スロット）。 */
const changed = (a: RigCharacter, b: RigCharacter): string => [...new Set(attachments(b).filter(({ a: v }) => { const o = attachments(a).find((e) => e.a.id === v.id)?.a; return !o || o.x !== v.x || o.y !== v.y || !sameImage(o.image, v.image); }).map((e) => e.slot))].sort().join();

const fig = figure();
/** 描き直した絵: 色を変えて、少し動かす。 */
const repaint = (l: Layer, dx: number, dy: number): Layer => {
  const d = new Uint8ClampedArray(l.imageData!.data);
  for (let i = 0; i < d.length; i += 4) { d[i] = 255 - d[i]; d[i + 1] = d[i + 1] >> 1; }
  return { ...l, left: l.left! + dx, top: l.top! + dy, imageData: { ...l.imageData!, data: d } };
};
const redraw = (list: Layer[], dx = 2, dy = -1): Layer[] => list.map((l) => (l.children ? { ...l, children: redraw(l.children, dx, dy) } : l.name === '背景' ? l : repaint(l, dx, dy)));
const read = (layers: Layer[], f = fig): RigSource => sourceFromPsd(psd(f.width, f.height, layers), '子');
const only = (...names: string[]): Layer[] => redraw(fig.layers.filter((l) => names.includes(l.name!)));

const figSource = read(fig.layers);
const plain = buildCharacter(figSource, QUARTER, GUESS).character;

console.log('--- 絵だけ差し替える ---');
{
  // 利用者が直した所: 関節・スキン・重なり順・いつもの顔・変形の設定・寄せる強さ
  let c = shiftZ(addSkin(setActive(setJoint(plain, 'armUpperL', { x: 451, y: 533 }), 'mouth', 2), '口あけ'), QUARTER, 'handR', 'front');
  c = { ...c, poseMatch: 0.4, face: { turn: 0.2 } as RigCharacter['face'], deform: { version: 1, enabled: true, wind: 0.5, slots: { hairFront: { amp: 1.5 } } } };
  const before = facts(c), same = replaceArt(c, QUARTER, figSource);
  check('同じ PSD を入れ直しても、何も変わらない', facts(same.character) === before && same.replaced === 29 && same.added === 0, `差し替え ${same.replaced}・足した ${same.added}`);

  const next = read(redraw(fig.layers)), all = replaceArt(c, QUARTER, next);
  check('全部描き直した PSD: 絵の id・名前・スロット・関節・スキン・重なり順・いつもの顔・変形の設定が同じ', frame(all.character) === frame(c) && all.added === 0 && all.replaced === 29);
  const still = attachments(c).filter(({ a }) => { const n = attachments(all.character).find((e) => e.a.id === a.id)!.a; return pixels(n.image.data) === pixels(a.image.data); });
  check('絵は 1 枚残らず新しい', still.length === 0, still.map((e) => e.slot + ':' + e.a.name).join());
  const p = replaceArt(plain, QUARTER, next).character, rate = diffRate(restOnWhite(p, QUARTER), stackOnWhite(next));
  check('差し替えた後の基準の姿勢の絵が、描き直した PSD を重ねた絵と同じ（差 0.5% 以下）', rate <= 0.5, `${rate.toFixed(4)}%`);
  await toPng(restOnWhite(p, QUARTER)).toFile(resolve(OUT, 'redrawn-rest.png'));
  check('渡したキャラクターと PSD を書き換えない', facts(c) === before && facts(next) === facts(read(redraw(fig.layers))));

  // 一部だけの PSD
  const some = replaceArt(plain, QUARTER, read(only('口', '前髪')));
  check('一部だけの PSD: 在る物だけが替わり、無い物は前の絵のまま（知らせる）', changed(plain, some.character) === 'hairFront,mouth' && frame(some.character) === frame(plain) && has(some.notes, 'PSD に無かった') && some.replaced === 8, `${changed(plain, some.character)}・${some.replaced}・${some.notes}`);
  for (const [name, slot] of [['左腕', 'armLowerL'], ['左肩', 'armUpperL'], ['左手', 'handL'], ['右腕', 'armLowerR'], ['髪', plain.customSlots.find((s) => s.name === '髪')!.id], ['顔', 'head'], ['右もみあげ', 'hairSideR']]) {
    const r = replaceArt(plain, QUARTER, read(only(name)));
    check(`「${name}」だけの PSD → ${slot}`, changed(plain, r.character) === slot && r.replaced === 1 && r.added === 0, changed(plain, r.character));
  }
  check('左右で 1 枚の「眉」だけ → 左右とも', changed(plain, replaceArt(plain, QUARTER, read(only('眉'))).character) === 'browL,browR');

  // 名前が 1 つも無い PSD
  const blind: RigSource = { ...next, layers: next.layers.filter((l) => !l.hidden && l.name !== '閉じる').map((l, i) => ({ ...l, name: `レイヤー ${i + 1}`, path: [] })) };
  const b = replaceArt(plain, QUARTER, blind), wrong = attachments(b.character).filter(({ slot, a }) => { const want = attachments(p).find((e) => e.a.id === a.id)?.a; return shown(b.character, slot) === a && want && !(want.x === a.x && want.y === a.y && sameImage(want.image, a.image)); });
  check('名前の無い PSD でも、場所と形で同じ所へ', wrong.length === 0 && b.added === 0 && b.replaced === blind.layers.length, `${b.replaced}/${blind.layers.length}・外れ ${wrong.map((e) => e.slot)}`);

  // 腕・脚を 1 枚で描き直した絵は、今の関節で切って入れる
  const arm = fig.expect.filter((e) => ['左手', '左腕', '左肩'].includes(e.name)), joined = arm.map((e) => raw('左腕', e.art));
  const one = stackArt(joined.map((l) => ({ image: l.image, x: l.x, y: l.y })));
  const limb = replaceArt(plain, QUARTER, source(fig.width, fig.height, [raw('左腕', one)]));
  const back = source(fig.width, fig.height, ['handL', 'armLowerL', 'armUpperL'].map((s) => raw(s, shown(limb.character, s)!)));
  check('腕を 1 枚で描いた絵 → 上腕・前腕・手に分けて入る', limb.replaced === 1 && limb.added === 0 && changed(plain, limb.character) === 'armLowerL,armUpperL,handL' && diffRate(stackOnWhite(back), stackOnWhite(source(fig.width, fig.height, [raw('x', one)]))) === 0, changed(plain, limb.character));

  // 新しい替え絵と、新しいパーツ
  const smile = lay('笑顔', round(530, 447, 24, 9, RED), { hidden: true }), ribbon = lay('リボン', round(660, 150, 40, 26, RED));
  const plus = read([ribbon, ...fig.layers.map((l) => (l.name === '口' ? group('口', [smile, ...[...l.children!].reverse()]) : l))]), add = replaceArt(plain, QUARTER, plus);
  const fresh = attachments(add.character).filter((e) => !attachments(plain).some((o) => o.a.id === e.a.id)), seat = add.character.customSlots.find((s) => s.name === 'リボン');
  check('新しい替え絵とパーツを足す（id は新しい番号・今出している絵は変えない）', add.replaced === 29 && add.added === 2 && fresh.length === 2 && fresh.every((e) => Number(e.a.id.slice(1)) >= plain.nextId) && add.character.slots.mouth.variants.some((v) => v.name === '笑顔') && add.character.slots.mouth.active === plain.slots.mouth.active && seat?.bone === 'head', `${add.replaced}・${add.added}・${fresh.map((e) => e.slot + ':' + e.a.name)}`);
  check('足したパーツの重なりも PSD のとおり（今のパーツの順はそのまま）', diffRate(restOnWhite(add.character, QUARTER), stackOnWhite(plus)) <= 0.5 && Object.entries(plain.z).every(([k, z]) => add.character.z[k] === z));

  // 取り込んだ後に、別のスロットへ移した絵
  const at = plain.slots.headAcc.variants[0].id, moved = moveVariant(plain, 'headAcc', at, 'bodyAcc'), m = replaceArt(moved, QUARTER, next);
  check('別のスロットへ移した絵は、移した先で替わる', frame(m.character) === frame(moved) && m.added === 0 && !m.character.slots.headAcc);

  // 色違い
  const colors = makeColorSkins(plain, [{ name: '赤い服', sources: [[60, 96, 168]], targets: [[168, 60, 60]] }]);
  const re = replaceArt(colors.character, QUARTER, next), copies = attachments(colors.character).filter((e) => !attachments(plain).some((o) => o.a.id === e.a.id));
  check('色違いの写しは前の絵のまま・スキンも同じ・作り直しを知らせる', copies.length > 0 && copies.every((e) => attachments(re.character).some((o) => o.a === e.a)) && facts(re.character.skins) === facts(colors.character.skins) && has(re.notes, `色違い ${copies.length} 枚は前の絵です。もう一度作り直してください`), `写し ${copies.length}・${re.notes}`);
  check('色の変わらない差し替えなら、作り直しは言わない', !has(replaceArt(colors.character, QUARTER, figSource).notes, '色違い'));

  // 大きさ・縦横の比・別の絵・上限
  const big = figure(3), dbl = replaceArt(plain, QUARTER, read(big.layers, big));
  const far = attachments(dbl.character).filter(({ a }) => { const o = attachments(plain).find((e) => e.a.id === a.id)!.a; return Math.max(Math.abs(o.x - a.x), Math.abs(o.y - a.y), Math.abs(o.image.width - a.image.width), Math.abs(o.image.height - a.image.height)) > 3; });
  check('2 倍の大きさで描いた PSD は、今のキャンバスの大きさに縮めて入る', dbl.replaced === 29 && dbl.added === 0 && far.length === 0 && dbl.character.width === plain.width, far.map((e) => e.slot).join());
  // 紙の縦横の比が違う PSD: 前の絵に合わせて置く
  const onto = (l: RigSourceLayer, k: number, dx: number, dy: number): RigSourceLayer => { const s = scaleLayerImage(l.image, l.x, l.y, k); return { ...l, image: s.image, x: s.x + dx, y: s.y + dy }; };
  const sheet = (w: number, h: number, put: (l: RigSourceLayer, i: number) => RigSourceLayer | null, from = stay): RigSource => ({ ...from, width: w, height: h, layers: from.layers.flatMap((l, i) => put(l, i) ?? []) });
  // （描き直しは、色だけを変えて動かさない。全部が同じだけ動いた絵は、紙のずれと見分けられず、前の所に戻る）
  const W = fig.width, H = fig.height, stay = read(redraw(fig.layers, 0, 0)), want = facts(replaceArt(c, QUARTER, stay).character), stayed = replaceArt(plain, QUARTER, stay).character;
  for (const [name, w, h, dx, dy] of [['広げた', W + 400, H + 200, 200, 100], ['下にだけ足した', W, H + 200, 0, 0], ['切った', W - 90, H, -45, 0]] as const) {
    const r = replaceArt(c, QUARTER, sheet(w, h, (l) => onto(l, 1, dx, dy)));
    check(`紙を${name} PSD: 紙が同じ PSD で差し替えた時と、1 画素も違わない・知らせる`, facts(r.character) === want && r.replaced === 29 && r.added === 0 && has(r.notes, PAPER_FIT) && !has(r.notes, '縦横の比'), r.notes.join(' / '));
  }
  // 縦横の比が同じでも、全周を広げた紙は前の絵に合わせる。わずかなずれ（長辺の 2% まで）は、描き直した所として動かさない
  const spread = replaceArt(c, QUARTER, sheet(Math.round(W * 1.4), Math.round(H * 1.4), (l) => onto(l, 1, Math.round(W * 0.2), Math.round(H * 0.2))));
  check('比は同じで全周を広げた PSD: 紙が同じ PSD で差し替えた時と、1 画素も違わない・知らせる', facts(spread.character) === want && spread.replaced === 29 && spread.added === 0 && has(spread.notes, PAPER_MOVED) && !has(spread.notes, PAPER_FIT), spread.notes.join(' / '));
  const body = (k: RigCharacter): string => facts(['body', 'head', 'armUpperL', 'handR', 'footL'].map((s) => shown(k, s)));
  const curly = replaceArt(c, QUARTER, sheet(Math.round(W * 1.4), Math.round(H * 1.4), (l) => (/髪|もみあげ/.test(l.name) ? onto(l, 1.3, Math.round(W * 0.2) - 160, Math.round(H * 0.2) - 80) : onto(l, 1, Math.round(W * 0.2), Math.round(H * 0.2)))));
  check('全周を広げた上に、髪だけ大きく描き直した PSD: ほかの絵は、前の所から動かない', body(curly.character) === body(replaceArt(c, QUARTER, stay).character) && has(curly.notes, PAPER_MOVED));
  // 一部を動かして描き直した絵・一部だけの PSD は、描いた所に置く（紙の幅で合わせるだけ）
  const headish = (n: string): boolean => /顔|髪|もみあげ|耳|目|眉|まゆ|口|鼻|頭|首/.test(n), low = Math.round(H * 0.06);
  const asDrawn = (s: RigSource, base = c): boolean => { const r = replaceArt(base, QUARTER, s); const main = s.layers.filter((l) => ['顔', '髪', '左腕', '左手', '右腕'].includes(l.name)); return main.length >= 2 && !has(r.notes, PAPER_MOVED) && main.every((l) => attachments(r.character).some(({ a }) => a.x === l.x && a.y === l.y && a.image.width === l.image.width)); };
  const talker: RigCharacter = { ...c, slots: { ...c.slots, mouth: { ...c.slots.mouth, variants: [...c.slots.mouth.variants, ...['あ', 'い', 'う', 'え', 'お'].map((n) => ({ ...c.slots.mouth.variants[0], id: `v-${n}`, name: n }))] } } };
  for (const [what, s] of [['頭だけ下げた全身', sheet(W, H, (l) => onto(l, 1, 0, headish(l.name) ? low : 0))], ['頭のほかを下げた（首を伸ばした）全身', sheet(W, H, (l) => onto(l, 1, 0, headish(l.name) ? 0 : low))],
    ['頭だけの PSD で、頭を下げた物', sheet(W, H, (l) => (headish(l.name) ? onto(l, 1, 0, low) : null))], ['腕だけの PSD で、腕を動かした物', sheet(W, H, (l) => (/腕|手|肩/.test(l.name) ? onto(l, 1, low, -low) : null))]] as const)
    check(`${what}: 描いた所に置く（口の絵が多くても）`, asDrawn(s) && asDrawn(s, talker));
  const near = Math.round(Math.max(W, H) * 0.015), slid = replaceArt(c, QUARTER, sheet(W, H, (l) => onto(l, 1, near, 0)));
  check('同じ紙で、少しだけ動かして描き直した PSD: 動かした所に入り、何も言わない', !has(slid.notes, PAPER_MOVED) && shown(slid.character, 'head')!.x - shown(stayed, 'head')!.x === near, `${shown(slid.character, 'head')!.x - shown(stayed, 'head')!.x} / ${near}`);
  const wide = replaceArt(plain, QUARTER, sheet(W * 2 + 900, H * 2 + 60, (l) => onto(l, 2, 700, 30))), off = attachments(wide.character).filter(({ a }) => { const o = attachments(stayed).find((e) => e.a.id === a.id)!.a; return Math.max(Math.abs(o.x - a.x), Math.abs(o.y - a.y), Math.abs(o.image.width - a.image.width), Math.abs(o.image.height - a.image.height)) > 3; });
  check('2 倍で描いて紙も広げた PSD: 前の絵の大きさと場所に入る', wide.replaced === 29 && wide.added === 0 && off.length === 0 && has(wide.notes, PAPER_FIT), off.map((e) => e.slot).join());
  // 髪だけ大きく描き直した絵でも、体は前の所
  const hairy = replaceArt(plain, QUARTER, sheet(W + 400, H, (l) => (/髪|もみあげ/.test(l.name) ? onto(l, 1.15, 150, -30) : onto(l, 1, 200, 0))));
  check('何枚か大きさを変えて描き直した PSD: ほかの絵は、前の所から動かない', body(hairy.character) === body(stayed) && has(hairy.notes, PAPER_FIT));
  // 合わせられない物は、今までどおり紙の幅で合わせて、注意を出す
  const apart = sheet(W + 400, H, (l, i) => onto(l, 1, 200 + (i % 2 ? 120 : -120), i % 3 ? 90 : -90)), k = W / (W + 400), head = sheet(W + 400, H, (l) => (l.name === '顔' ? onto(l, 1, 200, 0) : null)), one1 = replaceArt(plain, QUARTER, head).character, lone = attachments(one1).find(({ a }) => !attachments(plain).some((e) => e.a.image === a.image))!.a, face = head.layers[0];
  check('ばらばらに置いた別の絵・1 枚だけの PSD: 紙の幅で合わせて、縦横の比の注意を出す', [apart, head].every((s) => { const n = replaceArt(plain, QUARTER, s).notes; return has(n, PAPER_OFF) && !has(n, PAPER_FIT); }) && lone.x === Math.round(face.x * k) && lone.y === Math.round(face.y * k));
  check('縦横の比が同じなら、大きさが違っても何も言わない', !has(dbl.notes, '縦横の比') && !has(dbl.notes, PAPER_FIT) && !has(dbl.notes, PAPER_MOVED));
  // 脚を 1 枚ずつで描いた簡単な PSD（取り込みで、ひざで分かれている）
  const doll = [raw('頭', round(300, 160, 100, 95)), raw('胴体', box(250, 250, 100, 130, RED)), raw('左腕', box(352, 255, 34, 150, BLUE)), raw('右腕', box(214, 255, 34, 150, BLUE)), raw('左脚', box(304, 380, 40, 170, BLUE)), raw('右脚', box(256, 380, 40, 170, BLUE))];
  const six = buildCharacter(source(600, 600, doll), FRONT, { ...GUESS, splitLimbs: true }).character, moved6 = replaceArt(six, FRONT, source(1000, 640, doll.map((l) => onto(l, 1, 300, 20))));
  check('脚を 1 枚で描いた 6 枚の PSD でも合う（ひざの先も、前の所）', !!six.slots.legLowerL && has(moved6.notes, PAPER_FIT) && moved6.replaced === 6 && diffRate(restOnWhite(moved6.character, FRONT), restOnWhite(six, FRONT)) === 0, moved6.notes.join(' / '));
  for (const [what, s] of [['関係の無い絵', source(fig.width, fig.height, [raw('レイヤー 1', box(4, 4, 12, 9, RED))])], ['絵の無い PSD', source(fig.width, fig.height, [])], ['全部メモ', source(fig.width, fig.height, [raw('#メモ', box(400, 300, 99, 99, RED))])]] as const) {
    const r = replaceArt(plain, QUARTER, s);
    check(`${what}では、キャラクターに触らない`, r.character === plain && r.replaced === 0 && r.added === 0, r.notes.join());
  }
  let full = plain;
  while (full.slots.mouth.variants.length < RIG_MAX_VARIANTS) full = addVariant(full, 'mouth', `予備 ${full.nextId}`, box(0, 0, 3, 3, RED).image, 5, 5);
  const over = replaceArt(full, QUARTER, plus);
  check('替え絵が上限のスロットには足さずに知らせる', over.character.slots.mouth.variants.length === RIG_MAX_VARIANTS && over.added === 1 && has(over.notes, '1 枚は上限のため足せませんでした'), over.notes.join());
}
/** 上（手前）から順の絵を、1 枚に重ねる（不透明な絵だけ）。 */
function stackArt(list: Art[]): Art {
  const x0 = Math.min(...list.map((a) => a.x)), y0 = Math.min(...list.map((a) => a.y)), w = Math.max(...list.map((a) => a.x + a.image.width)) - x0, h = Math.max(...list.map((a) => a.y + a.image.height)) - y0;
  const data = new Uint8ClampedArray(w * h * 4);
  for (const a of [...list].reverse()) for (let j = 0; j < a.image.height; j++) for (let i = 0; i < a.image.width; i++) {
    const s = (j * a.image.width + i) * 4, d = ((a.y - y0 + j) * w + a.x - x0 + i) * 4;
    if (a.image.data[s + 3] >= data[d + 3]) data.set(a.image.data.subarray(s, s + 4), d);
  }
  return { image: { data, width: w, height: h }, x: x0, y: y0 };
}

console.log('--- 描き直した絵の相手 ---');
{
  // どの絵も 1 色の四角。描き直し = 同じ場所の別の色
  const W = 400, H = 400, base = [raw('頭', box(100, 60, 200, 180, [250, 220, 200])), raw('胴体', box(150, 250, 100, 70, RED))];
  const next = (l: RigSourceLayer): RigSourceLayer => ({ ...l, image: { ...l.image, data: l.image.data.map((v, i, d) => (d[i | 3] === 0 || i % 4 > 1 ? v : i % 4 === 0 ? 255 - v : v >> 1)) } });
  /** 同じ並びで描き直した PSD で差し替えた時、番号・名前・設定がそのままで、どの絵も自分の描き直しに入れ替わったか。だめなら、その絵の名前。 */
  const odd = (layers: RigSourceLayer[], options: BuildOptions): string => {
    const all = [...layers, ...base], c = buildCharacter(source(W, H, all), FRONT, options).character, r = replaceArt(c, FRONT, source(W, H, all.map(next)));
    const old = attachments(c).filter(({ a }) => { const n = attachments(r.character).find((e) => e.a.id === a.id)?.a; return !n || n.x !== a.x || n.y !== a.y || !sameImage(n.image, next({ image: a.image } as RigSourceLayer).image); });
    return [...(frame(r.character) === frame(c) ? [] : ['番号か設定']), ...(r.added > 0 ? [`足した ${r.added}`] : []), ...old.map((e) => `${e.slot}/${e.a.name}`)].join('・');
  };
  const PLAIN: BuildOptions = { splitLimbs: false, fillHidden: false, joints: 'auto' };
  const two = (g: string, a: string, b: string, more: Partial<RigSourceLayer> = {}): RigSourceLayer[] => [raw(a, box(120, 100, 60, 30, BLUE), { path: [g] }), raw(b, box(130, 115, 70, 25, [30, 90, 30]), { path: [g], ...more })];
  // 今までの取り込み方（guess 無し）で作ったキャラクターは、見えている 2 枚を別々の替え絵として持つ。重ねて読んだ 1 枚で片方だけを替えてはいけない
  const plainly = ['目', '眉', '顔', '耳'].map((g) => [g, odd(two(g, 'レイヤー 2', '選択部分から'), PLAIN)]).filter(([, v]) => v);
  check('今までの取り込み方で作った、意味の無い名前の 2 枚のグループ: 1 枚ずつ、自分の描き直しと入れ替わる', plainly.length === 0, plainly.map((v) => v.join(': ')).join(' ｜ '));
  const glasses = [PLAIN, GUESS].map((o) => odd(two('眼鏡', '基本', '閉じ'), o)).filter(Boolean);
  check('重ねて 1 枚にした自分のパーツ（「眼鏡」の 基本 と 閉じ）: 描き直しも重ねて入れ替わり、増えない', glasses.length === 0, glasses.join(' ｜ '));
  const hair = odd([...two('髪', '挿入されたイメージ', 'レイヤー 2', { hidden: true }), raw('前髪', box(110, 60, 180, 40, [90, 40, 140]))], GUESS);
  check('番号の名前になった替え絵（「髪」の 絵 2）も、増えずに入れ替わる', hair === '', hair);
  // 小さな足先を、すねと 1 枚に描き直した PSD。足先は面積の 5% に満たないので、すねだけに合わせても点はほとんど変わらない
  const shin = box(170, 330, 24, 50, BLUE), toe = box(170, 380, 12, 5, [30, 90, 30]), c = buildCharacter(source(W, H, [raw('足先（左）', toe), raw('すね（左）', shin), ...base]), FRONT, PLAIN).character;
  const joined = source(W, H, [next(raw('すね（左）', stackArt([toe, shin]))), ...base]), step = replaceArt(c, FRONT, joined).character;
  check('すねと 1 枚に描き直した小さな足先も、前の絵のまま残らない', changed(c, step) === 'footL,legLowerL' && diffRate(restOnWhite(step, FRONT), stackOnWhite(joined)) === 0, changed(c, step));

  // この道具の「PSD に書き出す」では、自分のパーツは「挿入されたイメージ ＞ 基本」のようなグループになる（パーツの名前 ＞ 替え絵の名前）
  const saved = sourceFromPsd(buildRigPsd(plain, QUARTER, {}), '子'), parts = (k: RigCharacter): string => k.customSlots.map((v) => v.name).sort().join();
  const swap = replaceArt(plain, QUARTER, { ...saved, layers: saved.layers.map(next) }), left = attachments(plain).filter(({ a }) => !sameImage(attachments(swap.character).find((e) => e.a.id === a.id)!.a.image, next({ image: a.image } as RigSourceLayer).image));
  check('書き出した PSD を描き直して差し替え: 意味の無い名前のパーツも、残らず・増えずに入れ替わる', parts(plain).includes('挿入されたイメージ') && frame(swap.character) === frame(plain) && swap.added === 0 && left.length === 0, `足した ${swap.added}・前のまま ${left.map((e) => `${e.slot}/${e.a.name}`).join()}`);
  const alike = buildCharacter(source(W, H, [raw('Layer 1', box(10, 380, 60, 10, BLUE)), raw('layer 1', box(360, 10, 12, 50, [30, 90, 30])), ...base]), FRONT, GUESS).character, sent = sourceFromPsd(buildRigPsd(alike, FRONT, {}), 'x');
  const both = replaceArt(alike, FRONT, { ...sent, layers: sent.layers.map(next) }), own = alike.customSlots.map((v) => sameImage(shown(both.character, v.id)!.image, next({ image: shown(alike, v.id)!.image } as RigSourceLayer).image));
  check('「Layer 1」と「layer 1」の 2 つのパーツも、取り違えない', own.join() === 'true,true' && both.added === 0, `${parts(alike)}・${own}`);
  // 替え絵の名前が、自分のパーツの名前と同じ（手の替え絵「剣」と、パーツ「剣」）
  for (const part of ['剣', '剣の飾り']) {
    const hold = addVariant(c, 'handR', '剣', box(0, 0, 60, 60, RED).image, 40, 200), seat = addCustomSlot({ ...hold, slots: { ...hold.slots, handR: { ...hold.slots.handR, active: hold.slots.handR.variants.length - 1 } } }, part, 'handR'), two = addVariant(seat.character, seat.slotId, '基本', box(0, 0, 20, 110, BLUE).image, 90, 120);
    const file = sourceFromPsd(buildRigPsd(two, FRONT, {}), 'x'), r = replaceArt(two, FRONT, { ...file, layers: file.layers.map(next) }), stale = attachments(two).filter(({ a }) => !sameImage(attachments(r.character).find((e) => e.a.id === a.id)!.a.image, next({ image: a.image } as RigSourceLayer).image));
    check(`手の替え絵「剣」とパーツ「${part}」: 描き直した絵が、それぞれの所へ入る`, r.added === 0 && stale.length === 0 && frame(r.character) === frame(two), stale.map((e) => `${e.slot}/${e.a.name}`).join());
  }
  const again = buildCharacter(saved, QUARTER, GUESS).character, gap = diffRate(restOnWhite(again, QUARTER), restOnWhite(plain, QUARTER));
  check('書き出した PSD を開き直しても、パーツと見た目が同じ', parts(again) === parts(plain) && gap <= 0.1, `${parts(again)}・差 ${gap.toFixed(4)}%`);
  const made = addCustomSlot(c, '画像', 'head'), mine = addVariant(made.character, made.slotId, '基本', box(0, 0, 40, 40, BLUE).image, 120, 100), count = (k: RigCharacter, id: string): number => k.slots[id]?.variants.length ?? 0;
  const more = addVariants(mine, FRONT, sourceFromPsd(buildRigPsd(mine, FRONT, {}), 'x'), '夏服'), inHead = addVariants(mine, FRONT, source(W, H, [raw('画像', box(120, 100, 40, 40, RED), { path: ['頭'] })]), '夏服');
  check('「画像」という名前の自分のパーツにも、書き出した PSD から、今までどおり足せる', count(more.character, made.slotId) === 2 && more.added === 5 && !has(more.notes, '名前が合いません'), more.notes.join(' / '));
  check('「頭」のグループの中の「画像」は、同じ名前のパーツが在っても、頭の替え絵', count(inHead.character, 'head') === 2 && count(inHead.character, made.slotId) === 1, inHead.notes.join(' / '));
}

console.log('--- 左右に分ける（編集）---');
{
  const eyes = (y: number, h: number, c: Rgb): Art => draw(ellipse(216, y, 22, h, c, null), ellipse(296, y, 22, h, c, null));
  const head = raw('頭', round(256, 150, 90, 90, [250, 220, 200])), body = raw('胴体', round(256, 300, 50, 50, RED));
  // 左の目に、両目で描いた 1 枚が入ってしまったキャラクター
  let c = buildCharacter(source(512, 512, [raw('左目', eyes(168, 20, BLUE)), head, body]), FRONT, { splitLimbs: false, fillHidden: false, joints: 'template' }).character;
  const shut = eyes(170, 5, BLUE), wink = round(296, 170, 22, 4, RED);
  c = addVariant(addVariant(c, 'eyeL', '閉じ', shut.image, shut.x, shut.y), 'eyeL', 'ウインク', wink.image, wink.x, wink.y);
  c = addSkin(setActive(c, 'eyeL', 1), '閉じた目');
  c = setActive(c, 'eyeL', 0);
  const before = facts(c), r = splitPair(c, FRONT, 'eyeL');
  if (typeof r === 'string') check('左右に分けられる', false, r); else {
    const n = r.character;
    check('両目の 1 枚を左右へ: 替え絵ごと・片目だけの替え絵はその側だけ', r.count === 2 && n.slots.eyeL.variants.map((v) => v.name).join() === '基本,閉じ' && n.slots.eyeR.variants.map((v) => v.name).join() === '基本,閉じ,ウインク', `${n.slots.eyeL.variants.map((v) => v.name)} / ${n.slots.eyeR.variants.map((v) => v.name)}`);
    check('元のスロットの絵は id を保つ・画素は切っただけ', n.slots.eyeL.variants.every((v, i) => v.id === c.slots.eyeL.variants[i].id) && sameArt(shown(n, 'eyeL'), round(216, 168, 22, 20)) && sameArt(shown(n, 'eyeR'), round(296, 168, 22, 20)));
    const look = n.skins[0];
    check('スキンも両方の目に効く', n.slots.eyeR.variants.find((v) => v.id === look.pick.eyeR)?.name === '閉じ' && look.pick.eyeL === c.skins[0].pick.eyeL, JSON.stringify(look.pick));
    check('関節は分けた 2 つの目だけを合わせ直す', Math.abs(n.joints.eyeL.x - 216) <= 1 && Math.abs(n.joints.eyeR.x - 296) <= 1 && Object.keys(c.joints).every((b) => /^eye/.test(b) || facts(n.joints[b]) === facts(c.joints[b])), `${n.joints.eyeL.x} ${n.joints.eyeR.x}`);
    check('見た目は変わらない・引数を書き換えない', diffRate(restOnWhite(n, FRONT), restOnWhite(c, FRONT)) === 0 && facts(c) === before);
    check('もう一度は分けられない（理由が出る）', pairProblem(n, FRONT, 'eyeL')?.includes('もう絵が入っています') === true && typeof splitPair(n, FRONT, 'eyeL') === 'string');
  }
  check('押せない理由: 対が無い・横向き・絵が無い', pairProblem(c, FRONT, 'mouth')?.includes('左右の対がありません') === true && pairProblem(c, SIDE, 'eyeL')?.includes('横向き') === true && pairProblem(c, FRONT, 'browL') === '絵が入っていません' && pairProblem(c, FRONT, 'eyeL') === null);
  const solid = buildCharacter(source(512, 512, [raw('左眉', box(180, 130, 150, 9, BLUE)), head, body]), FRONT, { splitLimbs: false, fillHidden: false, joints: 'template' }).character;
  check('つながった 1 枚は、分けずに理由を返す', splitPair(solid, FRONT, 'browL') === '絵が左と右の 2 つに分かれていません（間にすき間のある絵だけ分けられます）');
}

console.log('--- worker の受け口 ---');
const png: PngCodec = { encode: async (img) => new Uint8Array(await toPng(img).toBuffer()), decode: async () => { throw new Error('使わない'); } };
const videos: VideoOptions[] = [];
const video: VideoFactory = async (o) => { videos.push(o); return { add: async () => {}, finish: async () => ({ data: new Uint8Array(1), notes: [] }), close: () => {} }; };
let seq = 1;
async function call(make: (id: number) => RigRequest): Promise<{ reply: RigReply; labels: string[]; moved: number }> {
  const got: RigReply[] = [], id = seq++;
  let moved = 0;
  await createRigHandler({ png, video, progressMs: 0, post: (r, t) => { got.push(r); moved = t?.length ?? 0; } }).handle(make(id));
  return { reply: got.at(-1)!, labels: got.flatMap((r) => (r.type === 'progress' ? [r.label] : [])), moved };
}
const text = (r: RigReply): string => (r.type === 'character' || r.type === 'files' ? (r.notes ?? []).join(' / ') : r.type === 'error' ? `${r.code} ${r.message}` : r.type);
{
  const bytes = psd(fig.width, fig.height, fig.layers), got = await call((id) => ({ id, type: 'psd', bytes, name: '子' })), n = 31;
  check('psd: 1 枚ごとの進み「絵を読んでいます 12 / 31」', got.labels[0] === 'PSD を読んでいます' && got.labels.slice(1).join() === Array.from({ length: n }, (_, i) => `絵を読んでいます ${i + 1} / ${n}`).join(), `${got.labels.length} 回・${got.labels.at(-1)}`);
  check('psd: 返事の元と知らせ・絵は写さずに渡す', got.reply.type === 'source' && facts(got.reply.source) === facts(figSource) && has(got.reply.source.notes, '背景を外しました') && got.moved === figSource.layers.length, `${got.moved}`);
  // 読んでいる途中の中止（1 枚に 40 ms かかる遅い機械のつもり。中止は別の知らせとして後から届く）
  const log: RigReply[] = [];
  let clock = 0;
  const h = createRigHandler({ png, progressMs: 0, now: () => (clock += 40), post: (r) => { log.push(r); if (r.type === 'progress' && r.label.includes(' 5 / ')) setTimeout(() => void h.handle({ id: 902, type: 'cancel', target: 901 }), 0); } });
  await h.handle({ id: 901, type: 'psd', bytes, name: '子' });
  check('psd: 読んでいる途中で中止できる', text(log.at(-1)!).startsWith('cancelled') && log.length < 12, `${log.length} 件・${text(log.at(-1)!)}`);
  const bad = await call((id) => ({ id, type: 'psd', bytes: new Uint8Array(50), name: 'x' }));
  check('psd: PSD でない物は bad_file', bad.reply.type === 'error' && bad.reply.code === 'bad_file');

  const built = await call((id) => ({ id, type: 'build', source: figSource, template: QUARTER, options: GUESS }));
  check('build: guess・order をそのまま渡す', built.reply.type === 'character' && facts(built.reply.character) === facts(plain) && has(built.reply.notes, '形と場所から当てました') && has(built.reply.notes, 'PSD のままにしました'), text(built.reply));

  const swap = async (s: RigSource) => (await call((id) => ({ id, type: 'replace-art', character: plain, template: QUARTER, source: s }))).reply;
  const full = await swap(read(redraw(fig.layers))), extra = await swap(read([lay('リボン', round(660, 150, 40, 26, RED)), ...redraw(fig.layers)])), none = await swap(source(fig.width, fig.height, [raw('レイヤー 1', box(4, 4, 12, 9, RED))]));
  check('replace-art: 返事は character・知らせの先頭は枚数', full.type === 'character' && full.notes[0] === '29 枚を差し替えました' && extra.type === 'character' && extra.notes[0] === '29 枚を差し替え、1 枚を足しました', `${text(full)} ｜ ${text(extra)}`);
  check('replace-art: 合う絵が無ければ、同じ中身と理由', none.type === 'character' && none.notes[0] === '差し替えられる絵がありませんでした' && facts(none.character) === facts(plain), text(none));

  const pair = buildCharacter(source(512, 512, [raw('左目', draw(ellipse(216, 168, 22, 20, BLUE, null), ellipse(296, 168, 22, 20, BLUE, null))), raw('頭', round(256, 150, 90, 90, RED))]), FRONT, { splitLimbs: false, fillHidden: false, joints: 'template' }).character;
  const cut = (await call((id) => ({ id, type: 'split-pair', character: pair, template: FRONT, slotId: 'eyeL' }))).reply, refuse = (await call((id) => ({ id, type: 'split-pair', character: pair, template: FRONT, slotId: 'mouth' }))).reply;
  check('split-pair: 分けた数・分けられない時は同じ中身と理由', cut.type === 'character' && cut.notes[0] === '1 枚を左右に分けました' && !!cut.character.slots.eyeR && refuse.type === 'character' && refuse.notes[0].includes('左右の対がありません') && facts(refuse.character) === facts(pair), `${text(cut)} ｜ ${text(refuse)}`);
}
{
  const c = buildMannequin(QUARTER), job = (more: Partial<RigExportJob>): RigExportJob => ({ ...RIG_EXPORT_DEFAULT, kind: 'template-psd', ...more });
  const file = async (more: Partial<RigExportJob>): Promise<Uint8Array> => { const { reply } = await call((id) => ({ id, type: 'export', job: job(more), character: c, template: QUARTER, animations: [] })); if (reply.type !== 'files') throw new Error(text(reply)); return reply.files[0].data; };
  const open = (b: Uint8Array): Psd => readPsd(b, { useImageData: true });
  const tree = (list: Layer[] | undefined): unknown => list?.map((l) => [l.name, l.opacity ?? 1, !!l.hidden, tree(l.children)]);
  const base = await file({});
  check('template-psd: psdSide が無ければ、今までと同じバイト', Buffer.compare(base, buildRigPsd(c, QUARTER, { guide: guideImage(QUARTER), empty: true })) === 0 && open(base).width === 640);
  const small = open(base), ink = (p: Psd) => { const g = p.children!.find((l) => l.name === 'ガイド')!, b = alphaBox(g.imageData as unknown as RGBAImage)!; return [g.left! + b.x, g.top! + b.y, b.w, b.h]; };
  for (const [side, w, h] of [[2048, 2023, 2048], [1000, 988, 1000]] as const) {
    const p = open(await file({ psdSide: side })), k = side / 648, a = ink(small), b = ink(p);
    check(`template-psd: psdSide ${side} → ${w}×${h}（縦横の比は素体と同じ）・レイヤーの並びは同じ・人形も同じ倍率`, p.width === w && p.height === h && JSON.stringify(tree(p.children)) === JSON.stringify(tree(small.children)) && a.every((v, i) => Math.abs(v * k - b[i]) <= k + 1), `${p.width}×${p.height}・人形 ${a} → ${b}`);
    check(`その上に描いて取り込むと、関節は素体どおり（${side}）`, (() => { const j = buildCharacter(source(p.width, p.height, [raw('頭', round(p.width / 2, p.height / 3, 200, 180))]), QUARTER, GUESS).character.joints; return Object.entries(QUARTER.joints).every(([n, q]) => Math.hypot(j[n].x - q.x * k, j[n].y - q.y * k) <= 1); })());
  }
  const clean = (more: object): RigExportJob => sanitizeJob({ ...job({}), ...more } as RigExportJob, c, []);
  const side = (v: unknown): number | undefined => clean({ psdSide: v }).psdSide;
  check('sanitizeJob: psdSide は 512〜4,096 の整数・数でない物は消す', side(2048) === 2048 && side(2047.6) === 2048 && side(9) === 512 && side(1e9) === 4096 && [NaN, Infinity, '2048', null, undefined, {}].every((v) => !('psdSide' in clean({ psdSide: v }))));
  check('sanitizeJob: trim は true だけ・どちらも無い設定には項目を足さない', clean({ trim: true }).trim === true && [1, 'yes', false, null].every((v) => !('trim' in clean({ trim: v }))) && !('trim' in clean({})) && !('psdSide' in clean({})));

  const move = animationsFor(QUARTER.view)[0], tone = new Float32Array(48000).fill(0.5);
  const film = (sounds?: { animId: string; channels: Float32Array[]; offset: number; volume: number }[]) => call((id) => ({ id, type: 'export', job: { ...RIG_EXPORT_DEFAULT, kind: 'mp4', animIds: [move.id], fps: 8, scale: 0.25 }, character: c, template: QUARTER, animations: [move], ...(sounds ? { sounds } : {}) }));
  await film([{ animId: move.id, channels: [tone], offset: 0, volume: 1 }]); await film();
  check('export: sounds が動画の作り手まで届く・無ければ音の項目も無い', videos.length === 2 && videos[0].audio?.l[100] === 0.5 && !('audio' in videos[1]), JSON.stringify(videos.map((v) => v.audio?.l.length ?? null)));
}

console.log(`\n${passes} passed, ${failures} failed`);
if (failures > 0) process.exit(1);
