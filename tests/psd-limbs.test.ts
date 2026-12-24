// Run with: node --experimental-strip-types --no-warnings tests/psd-limbs.test.ts
// 分けて描いた手足の名前（docs/assetmaker/pro-contract.md §6.10）: 番号・コピーで分けた手足が、番号ではなく場所の順で付け根から入ること・すねを「足」と書いた PSD・
// 順に並んでいると言えない組は未割り当てへ出すこと・前から正しく入っていた描き方が変わらないこと。絵は素体の人形から作る（利用者の絵は使わない）。
import { readSource } from '../src/rig/assign-read.ts';
import { buildCharacter } from '../src/rig/assign.ts';
import { slotLabel, slotsBackToFront } from '../src/rig/family.ts';
import { buildMannequin } from '../src/rig/mannequin.ts';
import type { Rgb } from '../src/rig/mannequin-shapes.ts';
import { replaceArt } from '../src/rig/replace-art.ts';
import { chooseTemplate, rankTemplates } from '../src/rig/suggest.ts';
import { BUILTIN_TEMPLATES } from '../src/rig/templates.ts';
import type { BuildOptions, RigCharacter, RigSource, RigSourceLayer, RigTemplate } from '../src/rig/types.ts';
import { diffRate, raw, restOnWhite, round, source, stackOnWhite, trim, type Art } from './psd-import-figure.ts';

let passes = 0;
let failures = 0;
function check(name: string, ok: boolean, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
  if (ok) passes++; else failures++;
}
const template = (id: string): RigTemplate => BUILTIN_TEMPLATES.find((t) => t.id === id)!;
const GUESS: BuildOptions = { splitLimbs: false, fillHidden: false, joints: 'auto', guess: true, order: 'auto' };
const RED: Rgb = [210, 40, 40], ARM = ['armUpper', 'armLower', 'hand'], LEG = ['legUpper', 'legLower', 'foot'], SIDES = ['L', 'R'] as const, KANJI = { L: '左', R: '右' };

// ---- 人形の絵 ------------------------------------------------------------------------------------

interface Doll { t: RigTemplate; ids: string[]; art: (...ids: string[]) => Art; label: (id: string) => string }
const dolls = new Map<string, Doll>();
/** 素体の人形の、スロットごとの絵。art に 2 つ以上渡すと、重ねた 1 枚。 */
function dollOf(id: string): Doll {
  let d = dolls.get(id);
  if (d) return d;
  const t = template(id), m = buildMannequin(t, { variants: false }), defs = slotsBackToFront(m, t).filter((s) => m.slots[s.id] && s.id !== 'face').reverse();
  const one = new Map(defs.map((s): [string, Art] => { const v = m.slots[s.id].variants[0]; return [s.id, trim({ image: v.image, x: v.x, y: v.y })]; }));
  const art = (...ids: string[]): Art => {
    const list = ids.map((k) => one.get(k)!), x = Math.min(...list.map((a) => a.x)), y = Math.min(...list.map((a) => a.y)), w = Math.max(...list.map((a) => a.x + a.image.width)) - x, h = Math.max(...list.map((a) => a.y + a.image.height)) - y;
    if (list.length === 1) return list[0];
    const data = new Uint8ClampedArray(w * h * 4);
    for (const a of list.reverse()) for (let j = 0; j < a.image.height; j++) for (let i = 0; i < a.image.width; i++) {
      const s = (j * a.image.width + i) * 4, k = ((a.y - y + j) * w + a.x - x + i) * 4;
      if (a.image.data[s + 3] >= data[k + 3]) data.set(a.image.data.subarray(s, s + 4), k);
    }
    return { image: { data, width: w, height: h }, x, y };
  };
  d = { t, ids: defs.map((s) => s.id), art, label: (k) => slotLabel(t, defs.find((s) => s.id === k)!) };
  dolls.set(id, d);
  return d;
}
const tint = (a: Art, d: number): Art => ({ ...a, image: { ...a.image, data: a.image.data.map((v, i) => (i % 4 === 3 ? v : v + d)) } });
/** 縁だけを残した線画。 */
function lines(a: Art): Art {
  const { width: w, height: h, data } = a.image, out = new Uint8ClampedArray(data), on = (x: number, y: number): boolean => x >= 0 && y >= 0 && x < w && y < h && data[(y * w + x) * 4 + 3] > 127;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (on(x - 3, y) && on(x + 3, y) && on(x, y - 3) && on(x, y + 3)) out[(y * w + x) * 4 + 3] = 0;
  return { ...a, image: { ...a.image, data: out } };
}

/** 手足 1 本の描き分け: 名前・絵（人形のスロットか、作った絵）・入るはずの所（0 = 付け根・1 = 中・2 = 先・'@0' = 付け根の骨に付いたパーツ・'-' = 未割り当て）。 */
type Piece = [name: string, art: number[] | Art, seat: number | string, more?: Partial<RigSourceLayer>];
/** 人形の手足を f の描き分けに替えた PSD。kinds = 替える手足。ほかの絵は、素体の PSD のとおりの名前。 */
function drawn(d: Doll, kinds: readonly (readonly string[])[], f: (side: 'L' | 'R', chain: readonly string[], art: (...n: number[]) => Art) => Piece[], skip: readonly string[] = []): { s: RigSource; want: [RigSourceLayer, string][] } {
  const layers: RigSourceLayer[] = [], want: [RigSourceLayer, string][] = [], gone = new Set([...kinds.flat().flatMap((k) => SIDES.map((s) => k + s)), ...skip]);
  for (const chain of kinds) for (const s of SIDES) {
    const art = (...n: number[]): Art => d.art(...n.map((i) => chain[i] + s));
    for (const [name, a, seat, more] of f(s, chain, art)) {
      const l = raw(name.replace('X', KANJI[s]).replace('%', s), Array.isArray(a) ? art(...a) : a, more);
      layers.push(l); want.push([l, seat === '-' ? '未割り当て' : typeof seat === 'string' ? '@' + chain[Number(seat[1])] + s : chain[seat] + s]);
    }
  }
  return { s: source(d.t.width, d.t.height, [...layers, ...d.ids.filter((id) => !gone.has(id)).map((id) => raw(d.label(id), d.art(id)))]), want };
}
/** 絵 1 枚の入った所。 */
function seatOf(c: RigCharacter, l: RigSourceLayer): string {
  const has = (v: { image: Art['image'] }): boolean => v.image === l.image;
  for (const [id, slot] of Object.entries(c.slots)) if (slot.variants.some(has)) { const own = c.customSlots.find((k) => k.id === id); return own ? '@' + own.bone : id; }
  return c.loose.some(has) ? '未割り当て' : '消えた';
}
/** 入るはずの所と違う絵の一覧。look = 見た目も比べる（未割り当ての在る物と、見えていない絵の在る物は比べない）。 */
function wrong({ s, want }: ReturnType<typeof drawn>, t: RigTemplate, look = true): string[] {
  const c = buildCharacter(s, t, GUESS).character, bad = want.flatMap(([l, to]) => { const at = seatOf(c, l); return at === to ? [] : [`${l.name}=${at}（${to} のはず）`]; });
  if (look && c.loose.length === 0) { const d = diffRate(restOnWhite(c, t), stackOnWhite(s)); if (d > 0.1) bad.push(`見た目の差 ${d.toFixed(2)}%`); }
  return bad;
}
const FRONT = dollOf('front-standard'), SD = dollOf('quarter-sd');

console.log('--- 番号で分けた手足（素体ごと）---');
{
  /** 名前 3 つ → 付け根・中・先。 */
  const NAMES: [string, string[]][] = [['1〜3', ['X#1', 'X#2', 'X#3']], ['先から 1〜3', ['X#3', 'X#2', 'X#1']], ['コピー', ['X#', 'X# のコピー', 'X# のコピー 2']], ['同じ名前', ['X#', 'X#', 'X#']], ['A〜C', ['X#A', 'X#B', 'X#C']]];
  for (const t of BUILTIN_TEMPLATES) {
    const d = dollOf(t.id), quad = t.family === 'quadruped', bad: string[] = [];
    for (const [arm, leg] of quad ? [['前脚', '後ろ脚'], ['前足', '後ろ足']] : [['腕', '脚'], ['手', '足']]) for (const [kind, names] of NAMES) {
      const got = wrong(drawn(d, [ARM, LEG], (_s, chain) => names.map((n, i): Piece => [n.replace('#', chain === ARM ? arm : leg), [i], i])), t, false);
      if (got.length > 0) bad.push(`${leg} ${kind}: ${got.slice(0, 3).join(' ')}`);
    }
    if (!quad) bad.push(...wrong(drawn(d, [ARM, LEG], (_s, chain) => [1, 2, 3].map((n): Piece => [`${chain === ARM ? 'arm' : 'leg'}_%_${n}`, [n - 1], n - 1])), t, false));
    check(`${t.id}: 3 枚に分けた手足が、番号の向き・付け方によらず、付け根から順に入る`, bad.length === 0, bad.join(' ｜ '));
  }
}

console.log('--- 腕の姿と、紙の大きさ ---');
{
  // 腕の絵を、付け根を中心に回した形で描き直す（0 = 下ろした腕・90 = 横に広げた腕・160 = 上げた腕）。紙は 3 通り
  const bone = (x: number, y: number, deg: number, len: number, r: number): [Art, number, number] => {
    const a = (deg * Math.PI) / 180, X = x - Math.sin(a) * len, Y = y + Math.cos(a) * len, n = 12, dots = Array.from({ length: n + 1 }, (_, i) => round(x + ((X - x) * i) / n, y + ((Y - y) * i) / n, r, r, RED));
    const x0 = Math.min(...dots.map((p) => p.x)), y0 = Math.min(...dots.map((p) => p.y)), w = Math.max(...dots.map((p) => p.x + p.image.width)) - x0, h = Math.max(...dots.map((p) => p.y + p.image.height)) - y0, data = new Uint8ClampedArray(w * h * 4);
    for (const p of dots) for (let j = 0; j < p.image.height; j++) for (let i = 0; i < p.image.width; i++) if (p.image.data[(j * p.image.width + i) * 4 + 3] > 127) data.set([...RED, 255], ((p.y - y0 + j) * w + p.x - x0 + i) * 4);
    return [{ image: { data, width: w, height: h }, x: x0, y: y0 }, X, Y];
  };
  const bad: string[] = [];
  for (const k of [0.25, 1, 2.5]) for (const [up, low] of [[0, 0], [15, 30], [45, 90], [90, 90], [90, 160], [160, 160], [30, -40]]) for (const pad of [0, 300]) {
    const at = (a: Art): Art => ({ ...a, x: Math.round(a.x + pad), y: Math.round(a.y + pad) }), sx = 160 * k, sy = 200 * k, [u, ex, ey] = bone(sx, sy, up, 70 * k, 14 * k), [l, wx, wy] = bone(ex, ey, low, 60 * k, 11 * k), hand = round(wx - Math.sin((low * Math.PI) / 180) * 14 * k, wy + Math.cos((low * Math.PI) / 180) * 14 * k, 15 * k, 15 * k, RED);
    const list = [raw('左腕3', at(u)), raw('左腕1', at(l)), raw('左腕2', at(hand)), raw('頭', at(round(200 * k, 110 * k, 60 * k, 65 * k))), raw('胴体', at(round(200 * k, 270 * k, 42 * k, 85 * k)))];
    for (const t of ['front-standard', 'quarter-sd', 'side-standard'].map(template)) for (const more of [list, list.slice(0, 4)]) { // 胴の絵が無くても
      const r = readSource(source(Math.round(400 * k) + pad * 2, Math.round(600 * k) + pad, more), t, { custom: new Map(), occupied: new Set(), guess: true }), got = ['armUpperL', 'armLowerL', 'handL'].map((id) => r.placed.get(id)?.[0].label).join();
      if (got !== '左腕3,左腕1,左腕2') bad.push(`${t.id} ×${k} 余白${pad} ${up}/${low}度 ${more.length} 枚: ${got}`);
    }
  }
  check('下ろした腕・広げた腕・上げた腕・曲げた腕（7 通り × 紙と人の大きさ 6 通り × 向き 3 通り）が、肩から順に入る', bad.length === 0, `${bad.length} 件 ${bad.slice(0, 4).join(' ｜ ')}`);
}

console.log('--- 分け方の違う PSD ---');
{
  const cases = (d: Doll, label: string, kinds: readonly (readonly string[])[], f: Parameters<typeof drawn>[2], skip?: readonly string[]): void => { const bad = wrong(drawn(d, kinds, f, skip), d.t); check(`${label}（${d.t.name}）`, bad.length === 0, bad.slice(0, 4).join(' ')); };
  for (const d of [FRONT, SD, dollOf('side-standard')]) {
    cases(d, '「左脚1・2」と「左足」・「左腕1・2」と「左手」: 番号の 2 枚は、付け根と中', [ARM, LEG], (_s, c) => (c === ARM ? [['X腕1', [0], 0], ['X腕2', [1], 1], ['X手', [2], 2]] : [['X脚1', [0], 0], ['X脚2', [1], 1], ['X足', [2], 2]]));
    cases(d, '「左足1・2」と「左足先」「左ブーツ」', [LEG], (s) => [['X足1', [0], 0], ['X足2', [1], 1], [s === 'L' ? 'X足先' : 'Xブーツ', [2], 2]]);
    cases(d, '2 枚だけで、足先・手が小さい 1 枚: 大きい方が脚・腕、先が足先・手', [ARM, LEG], (_s, c) => [[c === ARM ? 'X腕1' : 'X足1', [2], 2], [c === ARM ? 'X腕2' : 'X足2', [0, 1], 0]]);
    cases(d, '2 枚だけで、ひざ・ひじで分けた物: 付け根と中（すねが、足先の骨に付かない）', [ARM, LEG], (_s, c) => [[c === ARM ? 'X腕1' : 'X足1', [0], 0], [c === ARM ? 'X腕2' : 'X足2', [1, 2], 1]]);
    cases(d, '3 枚のうち先の 1 枚が隠してある: 見えている 2 枚は付け根と中・隠した絵は未割り当て', [ARM, LEG], (_s, c) => [0, 1, 2].map((i): Piece => [`X${c === ARM ? '腕' : '足'}${i + 1}`, [i], i < 2 ? i : '-', { hidden: i === 2 }]));
    cases(d, '左と右で枚数が違う（左は 3 枚・右は 1 枚）', [LEG], (s) => (s === 'L' ? [0, 1, 2].map((i): Piece => [`X足${i + 1}`, [i], i]) : [['X足', [0, 1, 2], 0]]));
  }
  // 線と塗りは 1 枚に重ねた新しい絵になるので、入った所の数と見た目で見る
  for (const d of [FRONT, SD]) {
    const { s } = drawn(d, [LEG], (_s, _c, art) => [0, 1, 2].flatMap((i): Piece[] => [[`X足${i + 1}_線`, lines(art(i)), 0], [`X足${i + 1}_塗り`, tint(art(i), 20), 0]])), c = buildCharacter(s, d.t, GUESS).character, off = diffRate(restOnWhite(c, d.t), stackOnWhite(s));
    check(`「左足1_線」「左足1_塗り」…の 6 枚は、線と塗りを重ねた 3 枚になる（${d.t.name}）`, LEG.every((b) => SIDES.every((k) => c.slots[b + k]?.variants.length === 1)) && c.customSlots.length === 0 && c.loose.length === 0 && off <= 0.1, `差 ${off.toFixed(3)}%・未割り当て ${c.loose.length}・パーツ ${c.customSlots.length}`);
  }
  cases(SD, '左右の書いていない「腕1〜3」「足1〜3」が左右で 6 枚ずつ', [ARM, LEG], (_s, c) => [0, 1, 2].map((i): Piece => [`${c === ARM ? '腕' : '足'}${i + 1}`, [i], i]));
  cases(FRONT, '「左太もも」と「左足1・2」・「左上腕」と「左腕1・2」', [ARM, LEG], (_s, c) => (c === ARM ? [['X上腕', [0], 0], ['X腕1', [1], 1], ['X腕2', [2], 2]] : [['X太もも', [0], 0], ['X足1', [1], 1], ['X足2', [2], 2]]));
  cases(FRONT, '「左足1」「左すね」「左足2」: 間にほかの名前の絵', [LEG], () => [['X足1', [0], 0], ['Xすね', [1], 1], ['X足2', [2], 2]]);
  cases(FRONT, '「左足1」「左靴下」「左足2」: 間に靴下', [LEG], () => [['X足1', [0], 0], ['X靴下', [1], 1], ['X足2', [2], 2]]);
  cases(FRONT, '番号の手足に、袖と靴下を重ねた物: 着る物は、その骨のパーツ', [ARM, LEG], (_s, c, art) => [...(c === ARM ? [['X袖', tint(art(0), -30), '@0']] : [['X靴下', tint(art(1), -30), '@1']]) as Piece[], ...[0, 1, 2].map((i): Piece => [`X${c === ARM ? '腕' : '足'}${i + 1}`, [i], i])]);

  const num = (d: Doll): RigSource => drawn(d, [ARM, LEG], (_s, c) => [0, 1, 2].map((i): Piece => [`${c === ARM ? 'arm' : 'leg'}_%_${i + 1}`, [i], i])).s, picks = ['front-sd', 'quarter-sd', 'side-standard', 'quarter-standard'].map((id) => [id, chooseTemplate(rankTemplates(num(dollOf(id)), BUILTIN_TEMPLATES, GUESS), 'front-standard')]);
  check('番号で分けた手足の PSD でも、絵に合う素体が選ばれる', picks.every(([a, b]) => a === b), picks.map((p) => p.join('→')).join(' '));
  const s = num(SD), c = buildCharacter(s, SD.t, GUESS).character, next = { ...s, layers: s.layers.map((l) => ({ ...l, image: tint({ ...l }, -20).image })) }, again = replaceArt(c, SD.t, next);
  check('その PSD を描き直して差し替えると、どの絵も自分の描き直しに替わる', again.replaced === s.layers.length && again.added === 0 && s.layers.every((l, i) => seatOf(c, l) === seatOf(again.character, next.layers[i])), `${again.replaced}/${s.layers.length}・足した ${again.added}`);
  // 描き直した手足だけの PSD（胴も頭も無い）でも、番号の手足は自分の描き直しに替わる
  for (const d of [FRONT, SD]) for (const pick of [['左足2'], ['左足1', '左足2'], ['左足2', '左足3'], ['左足1', '左足2', '左足3'], ['左足1', '左足3'], ['左腕1', '左腕3'], ['左腕1', '左腕2', '左腕3']]) {
    const all = drawn(d, [ARM, LEG], (_s, k) => [0, 1, 2].map((i): Piece => [`X${k === ARM ? '腕' : '足'}${i + 1}`, [i], i])).s, mine = buildCharacter(all, d.t, GUESS).character, part = { ...all, layers: all.layers.filter((l) => pick.includes(l.name)).map((l) => ({ ...l, image: tint({ ...l }, -20).image })) }, r = replaceArt(mine, d.t, part);
    check(`描き直した「${pick.join('・')}」だけの差し替え（${d.t.name}）`, r.replaced === pick.length && r.added === 0 && part.layers.every((l) => seatOf(r.character, l) === seatOf(mine, all.layers.find((o) => o.name === l.name)!)), `${r.replaced} 枚・足した ${r.added}・${r.notes.join(' / ')}`);
  }
  // 横向きで、左右の書いていない「腕1〜3」「足1〜3」。両側が在れば先の 3 枚が手前、手前の側だけなら手前へまとまる
  for (const both of [true, false]) {
    const d = dollOf('side-standard'), layers = d.ids.flatMap((id): RigSourceLayer[] => { const k = [...ARM, ...LEG].indexOf(id.slice(0, -1)); return k < 0 ? [raw(d.label(id), d.art(id))] : both || id.endsWith('R') ? [raw((k < 3 ? '腕' : '足') + ((k % 3) + 1), d.art(id))] : []; }), r = buildCharacter(source(d.t.width, d.t.height, layers), d.t, GUESS).character;
    const bad = (both ? SIDES : ['R']).flatMap((k) => [...ARM, ...LEG].filter((id) => !r.slots[id + k]).map((id) => id + k));
    check(`横向きで左右の書いていない「腕1〜3・足1〜3」（${both ? '両側' : '手前だけ'}）`, bad.length === 0 && r.loose.length === 0 && r.customSlots.length === 0, `無い所: ${bad.join()}・パーツ ${r.customSlots.length}・未割り当て ${r.loose.length}`);
  }
}

console.log('--- 「太もも・足・靴」（足 = すね）---');
for (const d of [FRONT, SD, dollOf('side-standard'), dollOf('beast-sd')]) {
  const legs = (label: string, f: Parameters<typeof drawn>[2]): void => { const bad = wrong(drawn(d, [LEG], f), d.t); check(`${label}（${d.t.name}）`, bad.length === 0, bad.join(' ')); };
  legs('「太もも・足・靴」「もも・足・足首」: 足は、すね', (s) => [[s === 'L' ? 'X太もも' : 'Xもも', [0], 0], ['X足', [1], 1], [s === 'L' ? 'X靴' : 'X足首', [2], 2]]);
  legs('「太もも・足・ブーツ」（着る物の名前の足先）: 足は、すね', () => [['X太もも', [0], 0], ['X足', [1], 1], ['Xブーツ', [2], 2]]);
  legs('「太もも・足」に、すねまで隠す長いブーツを重ねた物: 足は足先のまま', (_s, _c, art) => [['Xブーツ', tint(art(1, 2), 30), '@2'], ['X太もも', [0], 0], ['X足', [2], 2]]);
  if (d.t.view !== 'side') legs('左右の書いていない「太もも・足・靴」', () => [['太もも', [0], 0], ['足', [1], 1], ['靴', [2], 2]]);
  legs('「太もも・すね・足・靴」の 4 枚: 足は足先のまま', (_s, _c, art) => [['X靴', tint(art(2), 30), 2], ['X太もも', [0], 0], ['Xすね', [1], 1], ['X足', [2], '@2']]);
  legs('「太もも・足」に靴を重ねた物（足は、すねから足先まで）: 足は足先のまま', (_s, _c, art) => [['X靴', tint(art(2), 30), 2], ['X太もも', [0], 0], ['X足', [1, 2], '@2']]);
}
{
  const bad = wrong(drawn(FRONT, [ARM], (_s, _c, art) => [['X二の腕', [0], 0], ['X手', [1], 2], ['X手袋', tint(art(2), 0), '@2']]), FRONT.t);
  check('腕の「二の腕・手・手袋」は、今までどおり', bad.length === 0, bad.join(' '));
  const side = dollOf('side-standard'), near = wrong(drawn(side, [LEG], (s) => { const k = s === 'R' ? '（手前）' : '（奥）'; return [['太もも' + k, [0], 0], ['足' + k, [1], 1], ['靴' + k, [2], 2]]; }), side.t);
  check('横向きの「太もも・足・靴」（手前と奥）: 足は、すね', near.length === 0, near.join(' '));
}

console.log('--- 順に並んでいると言えない組は、未割り当てへ ---');
{
  const move = (a: Art, x: number, y: number): Art => ({ ...a, x: a.x + x, y: a.y + y }), out = (label: string, f: Parameters<typeof drawn>[2]): void => { const bad = wrong(drawn(FRONT, [LEG], f), FRONT.t); check(label, bad.length === 0, bad.join(' ')); };
  out('横に並んだ「左脚1・2」（どちらも脚の長さ）', (s, _c, art) => { const a = art(0, 1, 2), x = s === 'L' ? -a.image.width - 4 : a.image.width + 4; return [['X脚1', a, '-'], ['X脚2', move(tint(a, 20), x, 0), '-']]; });
  out('離れすぎた「左脚1・2」', (_s, _c, art) => [['X脚1', [0], '-'], ['X脚2', move(art(2), 0, 160), '-']]);
  out('4 枚に分けた「左足1〜4」', (_s, _c, art) => { const u = art(0), cut = u.image.height >> 1, half = (y: number, h: number): Art => ({ image: { width: u.image.width, height: h, data: u.image.data.slice(y * u.image.width * 4, (y + h) * u.image.width * 4) }, x: u.x, y: u.y + y }); return [['X足1', half(0, cut), '-'], ['X足2', half(cut, u.image.height - cut), '-'], ['X足3', [1], '-'], ['X足4', [2], '-']]; });
  const { s } = drawn(FRONT, [LEG], (_s, _c, art) => [['X脚1', [0], '-'], ['X脚2', move(art(2), 0, 160), '-']]), r = buildCharacter(s, FRONT.t, GUESS);
  check('未割り当ての数を知らせる', r.notes.includes('未割り当て 4') && r.character.loose.map((v) => v.name).sort().join() === '右脚1,右脚2,左脚1,左脚2', r.notes.join(' / '));
}

console.log('--- 前から正しく入っていた描き方 ---');
{
  const same = (label: string, kinds: readonly (readonly string[])[], f: Parameters<typeof drawn>[2]): void => { for (const d of [FRONT, SD]) { const bad = wrong(drawn(d, kinds, f), d.t); check(`${label}（${d.t.name}）`, bad.length === 0, bad.join(' ')); } };
  const bit = (a: Art, x: number, y: number, r: number): Art => round(a.x + a.image.width * x, a.y + a.image.height * y, a.image.width * r, a.image.width * r, RED);
  same('腕 1 枚と「左腕 2」（肩に少しはみ出した飾り・ひじの当て布）: 腕の骨のパーツ', [ARM], (s, _c, art) => { const a = art(0), x = s === 'L' ? 0.25 : 0.75; return [['X腕 2', bit(a, x, 0.12, 0.42), '@0'], ['X腕 3', bit(art(1), 0.5, 0.2, 0.25), '@0'], ['X腕', [0, 1, 2], 0]]; });
  same('脚 1 枚と、同じ所に重なる「左足 2」', [LEG], (_s, _c, art) => [['X足', [0, 1, 2], 0], ['X足 2', tint(art(0, 1, 2), 30), '@0']]);
  same('「上腕・前腕」と、手のひら・指に分けた「左手1・2」: どちらも手', [ARM], (_s, _c, art) => { const a = art(2); return [['X手1', a, 2], ['X手2', bit(a, 0.5, 1, 0.3), '@2'], ['X上腕', [0], 0], ['X前腕', [1], 1]]; });
  same('長い袖と「左手1・2」: どちらも手', [ARM], (_s, _c, art) => { const a = art(2); return [['X手1', a, 2], ['X手2', bit(a, 0.5, 1, 0.3), '@2'], ['X袖', [0, 1], 0]]; });
  same('「太もも・すね」と「左足1・2」（足と、つま先）: どちらも足先', [LEG], (_s, _c, art) => { const a = art(2); return [['X足1', a, 2], ['X足2', bit(a, 0.5, 0.9, 0.25), '@2'], ['X太もも', [0], 0], ['Xすね', [1], 1]]; });
  // 手足の名前のグループの中の 1・2・3 は、今までどおり 1 枚の腕
  const layers = SIDES.flatMap((k) => [1, 2, 3].map((n) => raw(String(n), FRONT.art(ARM[n - 1] + k), { path: [KANJI[k] + '腕'] }))), c = buildCharacter(source(FRONT.t.width, FRONT.t.height, [...layers, ...FRONT.ids.filter((id) => !/^(arm|hand)/.test(id)).map((id) => raw(FRONT.label(id), FRONT.art(id)))]), FRONT.t, GUESS).character;
  check('「左腕」のグループの中の 1・2・3 は、今までどおり 1 枚の腕', !!c.slots.armUpperL && !c.slots.armLowerL && !c.slots.handL && c.loose.length === 0 && c.customSlots.length === 0, Object.keys(c.slots).join());
}

console.log(`\n${passes} passed, ${failures} failed`);
if (failures > 0) process.exit(1);
