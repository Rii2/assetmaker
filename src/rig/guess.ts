// 名前に意味の無いレイヤー（「レイヤー 12」「選択部分から」など）と、名前は在るが読めないレイヤー（「うで装備」など）を、素体の人形の形と場所から当てる。
// 契約: docs/assetmaker/pro-contract.md §6.4。DOM は触らない。引数は書き換えない。
import { fitGlobal } from './fit.ts';
import { buildMannequin } from './mannequin.ts';
import { splitPairImage } from './pair-split.ts';
import { attachOf, easyName, isIgnoredName, isKnownName, isPaperName, isRoleName, isWideWear, matchSlotName, nameStem, nearFar, wearOf } from './slot-names.ts';
import type { Attachment, Rect, RigSourceLayer, RigTemplate } from './types.ts';

// ---- 意味の無い名前 ------------------------------------------------------------------------------

/** お絵かきソフトが自動で付ける名前（番号と「のコピー」を外した形・空白なし）。 */
const PLAIN: ReadonlySet<string> = new Set(['', 'レイヤー', 'レイヤ', '新規レイヤー', 'ラスターレイヤー', 'ピクセルレイヤー', 'ベクトルレイヤー', '選択部分から', '選択範囲', '選択範囲から',
  '挿入されたイメージ', '挿入された画像', '貼り付けられたレイヤー', '無題', '名称未設定', 'グループ', '新規グループ', 'フォルダー', 'フォルダ', '新規フォルダー', '画像', 'イメージ', 'シェイプ', '長方形', '楕円形', 'パス', 'スマートオブジェクト', 'ベクトルスマートオブジェクト',
  'レイヤー#', 'ペイントレイヤー', 'ベクターレイヤー', 'レイヤーセット', 'レイヤーフォルダー', 'べた塗り', 'グラデーション', 'layer#', 'paintlayer', 'vectorlayer', 'layerset', 'colorfill', 'gradientfill',
  'layer', 'newlayer', 'rasterlayer', 'pixellayer', 'pastedlayer', 'group', 'newgroup', 'folder', 'image', 'insertedimage', 'fromselection', 'selection', 'untitled', 'shape', 'rectangle', 'ellipse', 'path', 'smartobject', 'vectorsmartobject']);
/** 名前に意味が無いか: 「レイヤー 12」「Layer 3 copy」「選択部分から」「挿入されたイメージ」「グループ 1」、数字だけ、空。 */
export function isPlainName(name: string): boolean { return PLAIN.has(nameStem(name).replace(/ /g, '')); }
/** 意味が有るかを見る名前。この道具が書き出した PSD の「レイヤー 2 ＞ 基本」（自分のパーツ ＞ 替え絵）と、役割だけの名前（「うで装備 ＞ 影」）は、グループの名前で見る。役割の名前しか無ければ、その名前（足もとの「影」）。 */
export function givenName(l: Pick<RigSourceLayer, 'name' | 'path'>): string {
  const names = [l.name, ...[...l.path].reverse()].filter((s) => !/^(基本|絵 \d+)$/.test(s));
  return names.find((s) => !isRoleName(s)) ?? names[0] ?? l.name;
}

// ---- 形くらべ ------------------------------------------------------------------------------------

/** 比べる格子の長辺のマス目。 */
const GRID = 192;
/** これより弱い当たりは、スロットに入れない。SURE = 名前は在るが読めない絵の時（飾りや着替えが多いので、よく似た物だけ）。 */
const ENOUGH = 0.35, SURE = 0.55;

interface Grid { x: number; y: number; cell: number; nx: number; ny: number }
/** 格子に写した形。area = マス目の数・(cx, cy) = 重心（マス目）・x0〜y1 = 外接（マス目・両端を含む）。 */
interface Mask { on: Uint8Array; area: number; cx: number; cy: number; x0: number; y0: number; x1: number; y1: number }

/** 印 on の形を測る。(a, b)〜(c, d) = 印の在りうる所（マス目・両端を含む。格子の全部を数えると、素体えらびの半分がここで過ぎる）。 */
function measure(on: Uint8Array, g: Grid, a: number, b: number, c: number, d: number): Mask {
  const m: Mask = { on, area: 0, cx: 0, cy: 0, x0: g.nx, y0: g.ny, x1: -1, y1: -1 };
  for (let j = b; j <= d; j++) for (let i = a; i <= c; i++) {
    if (!on[j * g.nx + i]) continue;
    m.area++; m.cx += i; m.cy += j;
    m.x0 = Math.min(m.x0, i); m.x1 = Math.max(m.x1, i); m.y0 = Math.min(m.y0, j); m.y1 = Math.max(m.y1, j);
  }
  if (m.area > 0) { m.cx /= m.area; m.cy /= m.area; }
  return m;
}
/** hit(x, y) = そのキャンバスの点に絵があるか。r = 見る範囲。マス目より小さい絵は、真ん中の 1 マス。 */
function maskOf(g: Grid, r: Rect, hit: (x: number, y: number) => boolean): Mask {
  const on = new Uint8Array(g.nx * g.ny);
  const at = (v: number, o: number, n: number): number => Math.min(n - 1, Math.max(0, Math.floor((v - o) / g.cell)));
  const i0 = at(r.x, g.x, g.nx), i1 = at(r.x + r.w, g.x, g.nx), j0 = at(r.y, g.y, g.ny), j1 = at(r.y + r.h, g.y, g.ny);
  let any = false;
  for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
    if (hit(g.x + (i + 0.5) * g.cell, g.y + (j + 0.5) * g.cell)) { on[j * g.nx + i] = 1; any = true; }
  }
  if (!any) on[at(r.y + r.h / 2, g.y, g.ny) * g.nx + at(r.x + r.w / 2, g.x, g.nx)] = 1;
  return measure(on, g, i0, j0, i1, j1);
}
const rectOf = (l: { x: number; y: number; image: { width: number; height: number } }): Rect => ({ x: l.x, y: l.y, w: l.image.width, h: l.image.height });
/** 絵のその点（キャンバスの座標）の α が 128 以上か。 */
const solidAt = (a: { x: number; y: number; image: Attachment['image'] }) => (x: number, y: number): boolean => {
  const i = Math.floor(x - a.x), j = Math.floor(y - a.y), { width: w, height: h, data } = a.image;
  return i >= 0 && j >= 0 && i < w && j < h && data[(j * w + i) * 4 + 3] >= 128;
};
function common(a: Mask, b: Mask, g: Grid): number {
  let n = 0;
  for (let j = Math.max(a.y0, b.y0), j1 = Math.min(a.y1, b.y1); j <= j1; j++) for (let i = Math.max(a.x0, b.x0), i1 = Math.min(a.x1, b.x1); i <= i1; i++) {
    const k = j * g.nx + i;
    if (a.on[k] && b.on[k]) n++;
  }
  return n;
}
function union(list: readonly Mask[], g: Grid): Mask {
  const on = new Uint8Array(g.nx * g.ny);
  for (const m of list) for (let j = m.y0; j <= m.y1; j++) for (let k = j * g.nx + m.x0, end = j * g.nx + m.x1; k <= end; k++) if (m.on[k]) on[k] = 1;
  return measure(on, g, Math.min(...list.map((m) => m.x0)), Math.min(...list.map((m) => m.y0)), Math.max(...list.map((m) => m.x1)), Math.max(...list.map((m) => m.y1)));
}

/** 比べる形。parts = 合わせる人形のスロット（どれも空いている時だけ比べる）・tip = 手首・足首の先まで入っている時の、先のスロット。 */
interface Shape { slot: string; parts: readonly string[]; tip?: string; pair?: boolean }
const both = (...ids: string[]): string[] => ids.flatMap((id) => [id + 'L', id + 'R']);
/** スロット 1 つずつの形のほかに比べる、つながった形。 */
const JOINED: readonly Shape[] = [
  ...(['L', 'R'] as const).flatMap((s): Shape[] => [
    { slot: 'armLower' + s, parts: ['armLower' + s, 'hand' + s], tip: 'hand' + s },
    { slot: 'legLower' + s, parts: ['legLower' + s, 'foot' + s], tip: 'foot' + s },
    { slot: 'armUpper' + s, parts: ['armUpper' + s, 'armLower' + s, 'hand' + s] },
    { slot: 'legUpper' + s, parts: ['legUpper' + s, 'legLower' + s, 'foot' + s] },
  ]),
  { slot: 'body', parts: ['body', 'neck'] }, { slot: 'body', parts: ['body', 'hips'] }, { slot: 'body', parts: ['body', 'hips', 'neck'] },
  { slot: 'head', parts: ['head', 'hairFront', 'hairBack', 'hairSideL', 'hairSideR'] },
  // 左右 1 組の 1 枚
  { slot: 'eye?', parts: both('eye'), pair: true }, { slot: 'brow?', parts: both('brow'), pair: true }, { slot: 'hairSide?', parts: both('hairSide'), pair: true },
  { slot: 'hand?', parts: both('hand'), pair: true }, { slot: 'foot?', parts: both('foot'), pair: true },
  { slot: 'armUpper?', parts: both('armUpper', 'armLower', 'hand'), pair: true }, { slot: 'legUpper?', parts: both('legUpper', 'legLower', 'foot'), pair: true },
];
/** 弱い当たりの絵を付ける骨（揺れる骨・目や口の骨には付けない）。 */
const BONE_OF: Readonly<Record<string, string>> = {
  head: 'head', neck: 'neck', body: 'chest', hips: 'hip',
  ...Object.fromEntries(both('armUpper', 'armLower', 'hand', 'legUpper', 'legLower', 'foot').map((id) => [id, id])),
};

/** 手首・足首の先まで 1 枚の絵の、先のスロット（handL・footR など）と、付け根の関節から先の端までを 1 とした手首・足首の位置。 */
export interface Tip { slot: string; at: number }
/** 当てた 1 枚。slot = null は、決め手が弱いので骨 bone に付ける自分のパーツにする物。slot は対の形（`eye?`）のこともある。whole = 付け根から先までの腕・脚 1 枚。 */
export interface GuessHit { index: number; slot: string | null; bone: string; score: number; tip?: Tip; whole?: boolean }
/** 当てる相手の 1 枚。need = スロットに入れてよい点。 */
interface Target { layer: RigSourceLayer; index: number; need: number }

/** 番号などを外せば読める名前は、外した物（assign-read.ts の読み方と同じ）。 */
export const readable = (name: string): string => { const n = nearFar(name); return easyName(n, 'front')?.name ?? n; };
/** グループの名前で、中の絵がみんな決まるか。「服」「からだ」のグループには体の別の所も入るので、中の 1 枚ずつを見る。 */
function holds(group: string): boolean {
  const n = readable(group), w = wearOf(n, 'front');
  return matchSlotName(n, 'front') !== null || attachOf(n) !== null || (w !== null && !isWideWear(w.slot));
}
/** 当てる相手か: 見えていて、名前に意味が無いか、名前は在っても何の名前か分からず（何の影か書いていない「影」も）、入っているグループの名前からも読めない絵。box をほとんど覆う絵（背景など）は当てない。 */
export function isGuessTarget(l: RigSourceLayer, box: Rect): boolean {
  const name = givenName(l);
  if (l.hidden || l.attach || l.kind) return false;
  if (!isPlainName(name) && (isIgnoredName(name) || isKnownName(readable(name), 'front') || [name, ...l.path].some(isPaperName))) return false;
  if (l.path.some((p) => isIgnoredName(p) || holds(p))) return false;
  return !covers(l, box);
}
/** box をほとんど覆う絵（名前の無い白地など）か。 */
export const covers = (l: RigSourceLayer, box: Rect): boolean => l.image.width >= box.w * 0.9 && l.image.height >= box.h * 0.9 && fullness(l) > 0.9;
/** 絵の外接の中で、不透明な所の割合（粗く見る）。 */
export function fullness(l: Pick<RigSourceLayer, 'image' | 'x' | 'y'>): number {
  const at = solidAt(l), N = 24;
  let n = 0;
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) if (at(l.x + ((i + 0.5) / N) * l.image.width, l.y + ((j + 0.5) / N) * l.image.height)) n++;
  return n / (N * N);
}
/** 人形の、すね（前腕）の関節から足先（手先）の端までの長さに対する、足首（手首）の位置の割合。 */
function tipAt(t: RigTemplate, slots: Slots, lower: string, tip: string): number {
  const a = t.joints[lower], b = t.joints[tip], len = Math.hypot(b.x - a.x, b.y - a.y);
  let far = len;
  for (const id of [lower, tip]) {
    const v = slots[id]?.variants[0];
    if (!v) continue;
    const { width: w, height: h, data } = v.image;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (data[(y * w + x) * 4 + 3] >= 128) far = Math.max(far, ((v.x + x + 0.5 - a.x) * (b.x - a.x) + (v.y + y + 0.5 - a.y) * (b.y - a.y)) / Math.max(1e-6, len));
  }
  return far > 0 ? len / far : 0.75;
}

/** 人形の写し方（縦横同じ倍率）: キャンバスの点 = o + 人形の点 × s。 */
interface Place { s: number; ox: number; oy: number }
/** 重心の組（人形 → 絵）に、いちばんよく合う写し方。組が 3 つに満たない・一か所に固まっている時は今のまま。倍率は初めの 0.7〜1.4 倍まで。 */
function settle(pairs: readonly { from: { x: number; y: number }; to: { x: number; y: number }; w: number }[], cur: Place, first: number, spread: number): Place {
  const n = pairs.reduce((v, p) => v + p.w, 0);
  if (pairs.length < 3 || !(n > 0)) return cur;
  const mean = (of: (p: (typeof pairs)[number]) => number): number => pairs.reduce((v, p) => v + of(p) * p.w, 0) / n;
  const fx = mean((p) => p.from.x), fy = mean((p) => p.from.y), tx = mean((p) => p.to.x), ty = mean((p) => p.to.y);
  let up = 0, down = 0;
  for (const p of pairs) { const dx = p.from.x - fx, dy = p.from.y - fy; up += p.w * (dx * (p.to.x - tx) + dy * (p.to.y - ty)); down += p.w * (dx * dx + dy * dy); }
  if (Math.sqrt(down / n) < spread) return cur;
  const s = Math.min(first * 1.4, Math.max(first * 0.7, up / down));
  return { s, ox: tx - fx * s, oy: ty - fy * s };
}

/**
 * 名前に意味の無い絵と、名前を読めない絵（見えている物だけ）を、素体の人形の形（スロットごとの絵）と比べて当てる。
 * 人形は fitGlobal と同じ写し方で box（絵の外接）に合わせてから、当たった絵の重心で位置と大きさを寄せ直す（刀や広がった髪で外接がずれるため）。
 * fitGlobal は関節の外接で合わせるので、腕を下ろした細い立ち絵や、しっぽのある体では 1 割以上ずれて、寄せ直しでは戻らない。人形の絵の外接からも始めて、よく合った方を使う。
 * 重なりの割合・重心の近さ・大きさの比で点を付け、点の高い順に 1 つずつ決める。
 * taken = もう絵の入っているスロット（動かさない）。layers は上（手前）から順。known = 名前で決まった絵（スロット → 絵。寄せ直しの目印に使う。無くてもよい）。
 * unread = 名前を読めない絵のうち、比べる物の番号（呼ぶ側が、読めた物を除いて選んだ物。省略 = isGuessTarget の全部）。
 */
export function guessSlots(layers: readonly RigSourceLayer[], t: RigTemplate, taken: ReadonlySet<string>, box: Rect, known?: ReadonlyMap<string, RigSourceLayer>, unread?: ReadonlySet<number>): GuessHit[] {
  const targets = layers.map((layer, index): Target => ({ layer, index, need: isPlainName(givenName(layer)) ? ENOUGH : SURE }))
    .filter((e) => (unread && e.need === SURE ? unread.has(e.index) : isGuessTarget(e.layer, box)));
  if (targets.length === 0) return [];
  const doll = buildMannequin(t, { variants: false }), plain = targets.filter((e) => e.need === ENOUGH);
  const isHead = (n: string): boolean => { const m = readable(n); return ['head', 'face'].includes((matchSlotName(m, t.view) ?? wearOf(m, t.view))?.slot ?? ''); };
  const head = layers.findIndex((l) => !l.hidden && [l.name, ...l.path].some(isHead)); // 名前で分かった、頭の絵
  const fit = (use: readonly Target[], frame: Rect): { hits: GuessHit[]; fit: number } => fitDoll(targets, use, layers, t, doll.slots, taken, frame, known, head);
  const use = plain.length > 0 || (known?.size ?? 0) > 0 ? plain : targets, near = fit(use, box), all = around([box, ...targets.map((e) => rectOf(e.layer))]);
  // 名前を読めない絵は、体よりずっと大きな飾りかもしれないので、まず外接に入れずに合わせた。入れた方がよく合えば（体の絵が読めない名前ばかりの時）、そちらを使う
  if (use.length === targets.length || (all.w === box.w && all.h === box.h)) return near.hits;
  const wide = fit(targets, all);
  return wide.fit > near.fit + 1e-6 ? wide.hits : near.hits;
}
/** 四角を全部囲む四角。 */
function around(list: readonly Rect[]): Rect {
  const x = Math.min(...list.map((r) => r.x)), y = Math.min(...list.map((r) => r.y));
  return { x, y, w: Math.max(...list.map((r) => r.x + r.w)) - x, h: Math.max(...list.map((r) => r.y + r.h)) - y };
}

/** 人形を box に合わせて、相手の絵の全部を当てる。use = 比べる広さと、体の真ん中を決めるのに使う絵。head = 名前で分かった頭の絵の番号（無ければ -1）。fit = 合い方（大きいほどよい）。 */
function fitDoll(targets: readonly Target[], use: readonly Target[], layers: readonly RigSourceLayer[], t: RigTemplate, slots: Slots, taken: ReadonlySet<string>, box: Rect, known: ReadonlyMap<string, RigSourceLayer> | undefined, head: number): { hits: GuessHit[]; fit: number } {
  const { x: x0, y: y0, w, h } = around([box, ...use.map((e) => rectOf(e.layer))]);
  const cell = Math.max(1, w, h) / GRID;
  const g: Grid = { x: x0, y: y0, cell, nx: Math.max(1, Math.ceil(w / cell)), ny: Math.max(1, Math.ceil(h / cell)) };
  const masks = targets.map((e) => maskOf(g, rectOf(e.layer), solidAt(e.layer)));
  const anchors = [...known ?? []].filter(([id]) => slots[id] && id !== 'face').map(([id, l]) => ({ id, mask: maskOf(g, rectOf(l), solidAt(l)) }));

  // 左右 1 組の絵か。大きな絵では時間がかかるので、1 枚に 1 回だけ見る
  const halves = new Map<number, boolean>();
  const twofold = (k: number, middle: number): boolean => { const v = halves.get(k) ?? splitPairImage([targets[k].layer], middle) !== null; halves.set(k, v); return v; };
  const a = t.joints.root, b = t.joints.head;
  const at = (m: Mask): { x: number; y: number } => ({ x: g.x + (m.cx + 0.5) * cell, y: g.y + (m.cy + 0.5) * cell });
  /** 写し方 start から始めて、決め手のある当たりと、名前で決まった絵の重心で寄せ直す。 */
  const from = (start: Place): Round => {
    let place = start, round = compare(targets, masks, layers, slots, t, taken, g, place, anchors, twofold, head);
    for (let n = 0; n < 3; n++) {
      const pairs = [...round.hits].filter(([, e]) => e.score >= 0.45).map(([k, e]) => ({ m: masks[k], q: e.shape.mask }))
        .concat(anchors.flatMap(({ id, mask }) => { const q = round.parts.get(id); return q ? [{ m: mask, q }] : []; }));
      const next = settle(pairs.map(({ m, q }) => { const p = at(q); return { from: { x: (p.x - place.ox) / place.s, y: (p.y - place.oy) / place.s }, to: at(m), w: Math.sqrt(Math.min(m.area, q.area)) }; }),
        place, start.s, (a.y - b.y) * 0.15);
      const moved = Math.max(Math.abs(next.s / place.s - 1) * (a.y - b.y) * place.s, Math.hypot(next.ox + a.x * next.s - place.ox - a.x * place.s, next.oy + a.y * next.s - place.oy - a.y * place.s));
      if (moved < cell * 0.5) break;
      place = next;
      round = compare(targets, masks, layers, slots, t, taken, g, place, anchors, twofold, head);
    }
    return round;
  };
  // ① fitGlobal の写し方（p' = o + p·s）。足もとの骨と頭の骨から倍率を取り出す
  const J = fitGlobal(t, box), first = (J.root.y - J.head.y) / Math.max(1e-6, a.y - b.y) || 1;
  // ② 人形の絵の外接 → box。足もとと、左右の重心をそろえる（長い刀などがあると、外接の真ん中は体の真ん中からずれる）
  const art = Object.entries(slots).filter(([id]) => id !== 'face').map(([, c]) => ({ ...rectOf(c.variants[0]), full: fullness(c.variants[0]) }));
  const left = Math.min(...art.map((r) => r.x)), right = Math.max(...art.map((r) => r.x + r.w)), top = Math.min(...art.map((r) => r.y)), foot = Math.max(...art.map((r) => r.y + r.h));
  const second = Math.min(box.w / (right - left), box.h / (foot - top));
  const mean = (list: readonly { x: number; n: number }[]): number => list.reduce((v, e) => v + e.x * e.n, 0) / list.reduce((v, e) => v + e.n, 0);
  const mine = mean([...masks.filter((_, k) => use.includes(targets[k])), ...anchors.map((e) => e.mask)].map((m) => ({ x: at(m).x, n: m.area }))), its = mean(art.map((r) => ({ x: r.x + r.w / 2, n: r.w * r.h * r.full })));
  const tries = [from({ s: first, ox: J.root.x - a.x * first, oy: J.root.y - a.y * first }), from({ s: second, ox: mine - its * second, oy: box.y + box.h - foot * second })];
  const round = tries[1].fit > tries[0].fit + 1e-6 ? tries[1] : tries[0];

  const hits = targets.map((e, k): GuessHit => {
    const sure = round.hits.get(k);
    if (sure) return { index: e.index, slot: sure.shape.slot, bone: sure.shape.slot, score: sure.score, ...(sure.shape.tip ? { tip: { slot: sure.shape.tip, at: tipAt(t, slots, sure.shape.slot, sure.shape.tip) } } : {}), ...(/Upper/.test(sure.shape.slot) && sure.shape.parts.length > 1 ? { whole: true } : {}) };
    // 重なりがいちばん大きい骨。どこにも重ならなければ、重心がいちばん近い骨
    let bone = 'chest', most = -Infinity;
    for (const [id, to] of Object.entries(BONE_OF)) {
      const p = round.parts.get(id);
      if (!p) continue;
      const n = common(masks[k], p, g), v = n > 0 ? n : -Math.hypot(masks[k].cx - p.cx, masks[k].cy - p.cy);
      if (v > most) { most = v; bone = to; }
    }
    return { index: e.index, slot: null, bone, score: round.best[k] };
  });
  return { hits, fit: round.fit };
}

type Slots = Readonly<Record<string, { variants: readonly Attachment[] }>>;
interface ShapeMask extends Shape { mask: Mask }
/** fit = 当たりと、名前で決まった絵（anchors）の点の合計（写し方どうしを比べる）。 */
interface Round { parts: Map<string, Mask>; hits: Map<number, { shape: ShapeMask; score: number }>; best: number[]; fit: number }

/** 人形を place の位置に置いて、相手の絵（targets・masks）と比べる。twofold(k) = k 枚目が、左と右の 2 つに分かれた絵か。named = 名前で分かった頭の絵の番号。 */
function compare(targets: readonly Target[], masks: readonly Mask[], layers: readonly RigSourceLayer[],
  slots: Slots, t: RigTemplate, taken: ReadonlySet<string>, g: Grid, { s, ox, oy }: Place, anchors: readonly { id: string; mask: Mask }[], twofold: (k: number, middle: number) => boolean, named: number): Round {
  const parts = new Map<string, Mask>();
  for (const [id, content] of Object.entries(slots)) {
    if (id === 'face') continue; // 人形の「顔」は、ほおの赤みだけ
    const v = content.variants[0], at = solidAt(v);
    parts.set(id, maskOf(g, { x: ox + v.x * s, y: oy + v.y * s, w: v.image.width * s, h: v.image.height * s }, (x, y) => at((x - ox) / s, (y - oy) / s)));
  }
  const free = (id: string): boolean => parts.has(id) && !taken.has(id);
  const shapes: ShapeMask[] = [...parts.keys()].filter(free).map((id) => ({ slot: id, parts: [id], mask: parts.get(id)! }));
  for (const shape of JOINED) if (shape.parts.every(free)) shapes.push({ ...shape, mask: union(shape.parts.map((id) => parts.get(id)!), g) });

  const tall = ((t.joints.root.y - t.joints.head.y) * s) / g.cell; // 足もとから頭の骨まで（マス目）
  const score = (m: Mask, q: Mask): number => {
    const n = common(m, q, g);
    if (n === 0) return 0;
    const near = Math.max(0, 1 - Math.hypot(m.cx - q.cx, m.cy - q.cy) / (tall * 0.2));
    return Math.sqrt(n / (m.area + q.area - n)) * (0.5 + 0.25 * near + 0.25 * (Math.min(m.area, q.area) / Math.max(m.area, q.area)));
  };
  const table = masks.map((m) => shapes.map((q) => score(m, q.mask)));
  // 左右 1 組の形は、絵が本当に左と右の 2 つに分かれている時だけ
  const middle = ox + t.joints.head.x * s;
  targets.forEach((_, k) => {
    if (shapes.some((q, i) => q.pair && table[k][i] >= ENOUGH) && !twofold(k, middle)) shapes.forEach((q, i) => { if (q.pair) table[k][i] = 0; });
  });

  // 後ろ髪: 頭の絵より奥にあり、頭より幅か高さが大きい物だけ。頭の絵は、名前で分かった物か、いちばん頭らしい物
  let head = named;
  const like = shapes.findIndex((q) => q.slot === 'head');
  if (head < 0 && like >= 0) {
    let best = ENOUGH;
    targets.forEach((e, k) => { if (table[k][like] >= Math.max(best, e.need)) { best = table[k][like]; head = e.index; } });
  }
  const back = shapes.findIndex((q) => q.slot === 'hairBack'), hd = layers[head];
  if (back >= 0) targets.forEach((e, k) => {
    if (!hd || e.index <= head || (e.layer.image.width <= hd.image.width && e.layer.image.height <= hd.image.height)) table[k][back] = 0;
  });

  const best = table.map((row) => Math.max(0, ...row));
  const order = table.flatMap((row, k) => row.map((v, q) => ({ k, q, v }))).filter((e) => e.v >= targets[e.k].need).sort((p, r) => r.v - p.v || p.k - r.k || p.q - r.q);
  const used = new Set<string>();
  const hits: Round['hits'] = new Map();
  const put = (k: number, q: number): void => { for (const id of shapes[q].parts) used.add(id); hits.set(k, { shape: shapes[q], score: table[k][q] }); };
  // いちばん似た所をほかの絵に取られたら、同じくらい似た所にだけ入れる（似ていない所へ無理に入れない）
  for (const { k, q, v } of order) if (!hits.has(k) && v >= best[k] * 0.85 && !shapes[q].parts.some((id) => used.has(id))) put(k, q);
  // つながった形（前腕＋手 など）が、ほかの絵の入る所をふさいでいたら、小さい形にしてゆずる（前腕と手が別の絵の時）
  for (const [k, { shape, score: v }] of [...hits]) {
    if (shape.parts.length < 2 || shape.pair) continue;
    let gain = 0, to: [number, number, number] | null = null;
    shapes.forEach((small, q) => {
      if (small.slot !== shape.slot || small.parts.length >= shape.parts.length || table[k][q] < targets[k].need || small.parts.some((id) => !shape.parts.includes(id))) return;
      for (const e of order) {
        if (hits.has(e.k) || e.v < best[e.k] * 0.85 || shapes[e.q].parts.some((id) => small.parts.includes(id) || (used.has(id) && !shape.parts.includes(id)))) continue;
        const more = table[k][q] + e.v - v;
        if (more > gain) { gain = more; to = [q, e.k, e.q]; }
      }
    });
    if (to) { const [q, k2, q2] = to as [number, number, number]; for (const id of shape.parts) used.delete(id); put(k, q); put(k2, q2); }
  }
  const fit = [...hits.values()].reduce((n, e) => n + e.score, 0) + anchors.reduce((n, { id, mask }) => n + (parts.has(id) ? score(mask, parts.get(id)!) : 0), 0);
  return { parts, hits, best, fit };
}
