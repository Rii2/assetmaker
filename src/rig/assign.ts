// 取り込んだ絵（RigSource）をスロットへ割り当てて、キャラクターにする。レイヤーの読み分けは assign-read.ts・名前の辞書は slot-names.ts。
// 契約: docs/assetmaker/p9-contract.md §3「名前の読み方」「buildCharacter」「addVariants」・pro-contract.md §6。
import { allSlots, completeJoints, isAnimal, slotDef, slotZ } from './family.ts';
import { addCustomSlot, cleanName } from './character.ts';
import { TAIL_BONES, fitGlobal, fitJoints } from './fit.ts';
import { fillHidden } from './fill.ts';
import { boundsOf, fuse, isIgnoredLayer, readSource, unwrapped } from './assign-read.ts';
import type { OwnPart, Placed, ReadResult } from './assign-read.ts';
import { givenName, isPlainName } from './guess.ts';
import { zFromOrder } from './keep-order.ts';
import { cropOversize, scaleLayerImage } from './layer-image.ts';
import { normalizeName } from './slot-names.ts';
import { splitLimbs } from './split.ts';
import { arrangeSeeThrough } from '../see-through/arrange.ts';
import { isSeeThrough } from '../see-through/names.ts';
import { RIG_MAX_SLOTS, RIG_MAX_VARIANTS, RIG_NAME_MAX } from './types.ts';
import type { RigSourceX } from './psd-read.ts';
import type { Attachment, BuildOptions, RigCharacter, RigSource, RigTemplate, SlotContent, Vec2 } from './types.ts';

export { isIgnoredName, matchSlotName, normalizeName } from './slot-names.ts';
/** 取り込みの入口で名前を整える（キャラクターの編集と同じ決まり。character.ts の物を使う）。 */
export { cleanName };

export function uniqueName(base: string, used: Set<string>): string {
  const b = cleanName(base) || '基本';
  let n = b;
  if (used.has(n)) {
    let i = 2;
    const cand = (k: number): string => { const suf = ` ${k}`; return b.slice(0, RIG_NAME_MAX - suf.length).trimEnd() + suf; };
    while (used.has(cand(i))) i++;
    n = cand(i);
  }
  used.add(n);
  return n;
}

/** See-through の PSD なら、骨のスロットの名前へ組み替える（docs/assetmaker/autosplit-contract.md §2）。 */
export function arranged(source: RigSource, t: RigTemplate): { source: RigSource; notes: string[] } {
  return isSeeThrough(source) ? arrangeSeeThrough(source, { view: t.view }) : { source, notes: [] };
}
/** 合成モードの知らせ。 */
export function blendNote(source: RigSource): string[] {
  const n = (source as RigSourceX).nonNormalBlend ?? 0;
  return n > 0 ? [`合成モードが通常でないレイヤーが ${n} 枚ありました（通常として取り込みます）`] : [];
}

/** 自分のパーツの中身: 見えている絵を重ねた「基本」と、消してある替え絵。 */
export function ownVariants(w: Pick<OwnPart, 'layers'>, size: RigSource): Placed[] {
  const base = { ...fuse(w.layers, '基本', size), variant: '基本' };
  return w.layers.some((p) => !p.layer.hidden) ? [base, ...w.layers.filter((p) => p.layer.hidden)] : [base];
}

/** 標準のスロットのほかに足せる、自分のパーツの数。 */
export const OWN_ROOM = RIG_MAX_SLOTS - allSlots(null).length;
/** 名前は在るが読めない絵か（形から当てた物の知らせと、重ねる順に使う）。 */
const meant = (p: Placed): boolean => !isPlainName(givenName(p.layer));
/** 見えている絵 list を、見えている絵 to の所（重なりの順）へ重ねると、見た目が変わるか（間に、list に重なる見えている絵が在るか）。大きな PSD では間引いて見る。 */
export function blocked(source: RigSource, list: readonly Placed[], to: readonly Placed[]): boolean {
  const mine = new Set([...list, ...to].flatMap((p) => p.from ?? [p.index])), at = Math.min(...to.map((p) => p.index)), step = Math.max(1, Math.round(Math.hypot(source.width, source.height) / 1500));
  return list.some((p) => source.layers.some((l, k) => k > Math.min(at, p.index) && k < Math.max(at, p.index) && !l.hidden && !mine.has(k) && overlapPixels(l, p.layer, OVERLAP, step) >= OVERLAP && !isIgnoredLayer(l)));
}
/**
 * 自分のパーツが OWN_ROOM 個に入りきらない時は、同じ骨の物どうしを、並びの隣（足りなければ、離れた物も）から 1 つに重ねる。
 * 名前に意味の無い物 → 名前を読めない物も → （all = 形から当てる時）名前で骨の決まった見えている物も、の順。レイヤーが何十枚も在る PSD で、残りを未割り当てにすると、絵が欠ける。
 * 重ねた物は手前の方の所へ出るので、まず、間に重なる絵の無い組から（体の後ろの大きな絵が、体の前へ出て隠さないように）。keep = ほかの物へは重ねない（重ねる先にはなる）物。
 */
export function packOwn(own: readonly OwnPart[], source: RigSource, all = false, keep: (w: OwnPart) => boolean = () => false): OwnPart[] {
  const out = [...own], seen = (w: OwnPart): Placed[] => w.layers.filter((p) => !p.layer.hidden);
  const steps: ((w: OwnPart) => boolean)[] = [(w) => w.guessed === true && !w.layers.some(meant), (w) => w.guessed === true];
  if (all) steps.push((w) => !w.given && seen(w).length > 0);
  /** i を重ねる先（手前の、同じ骨の物。next = 並びの隣だけ）。無ければ -1。 */
  const host = (i: number, ok: (w: OwnPart) => boolean, next = false): number => {
    let j = i - 1;
    while (!next && j >= 0 && !(ok(out[j]) && out[j].bone === out[i].bone)) j--;
    return j >= 0 && ok(out[i]) && ok(out[j]) && out[j].bone === out[i].bone && !keep(out[i]) ? j : -1;
  };
  const join = (i: number, j: number): void => { out[j] = { ...out[j], layers: [...out[j].layers, ...out[i].layers] }; out.splice(i, 1); };
  for (const ok of steps) for (const next of [true, false]) for (let i = out.length - 1; i > 0 && out.length > OWN_ROOM; i--) {
    const j = host(i, ok, next);
    if (j >= 0 && !blocked(source, seen(out[i]), seen(out[j]))) join(i, j);
  }
  // それでも入りきらない分は、小さい絵から（見た目の変わる所が狭い）
  const last = steps[steps.length - 1], area = (w: OwnPart): number => seen(w).reduce((n, { layer: { image } }) => n + image.width * image.height, 0);
  while (out.length > OWN_ROOM) {
    const i = out.reduce((a, w, k) => (host(k, last) >= 0 && (a < 0 || area(w) < area(out[a])) ? k : a), -1);
    if (i < 0) break;
    join(i, host(i, last));
  }
  return out;
}

// ---- 足首・手首で分ける ---------------------------------------------------------------------------

/** 足先（手先）まで 1 枚の絵の、足首（手首）の位置。付け根の関節 a から先の端までを at で分け、そこでの絵の幅の真ん中に置く。 */
function tipJoint(v: Attachment, a: Vec2, at: number): Vec2 | null {
  const { width: w, height: h, data } = v.image;
  const step = Math.max(1, Math.floor(Math.max(w, h) / 400));
  const pts: Vec2[] = [];
  for (let y = 0; y < h; y += step) for (let x = 0; x < w; x += step) if (data[(y * w + x) * 4 + 3] >= 128) pts.push({ x: v.x + x + 0.5 - a.x, y: v.y + y + 0.5 - a.y });
  if (pts.length === 0) return null;
  const mx = pts.reduce((n, p) => n + p.x, 0) / pts.length, my = pts.reduce((n, p) => n + p.y, 0) / pts.length, len = Math.hypot(mx, my);
  if (!(len > 0)) return null;
  const dx = mx / len, dy = my / len, far = pts.reduce((n, p) => Math.max(n, p.x * dx + p.y * dy), 0) * at;
  // 線に直角の幅の真ん中（つま先が横へ出ていても、足首の筒の真ん中になる）。並びが途切れたら、線に近い方だけ
  const across = pts.filter((p) => Math.abs(p.x * dx + p.y * dy - far) <= step).map((p) => p.y * dx - p.x * dy).sort((p, q) => p - q);
  let mid = 0, best = Infinity;
  for (let i = 0, from = 0; i < across.length; i++) {
    if (i + 1 < across.length && across[i + 1] - across[i] <= step * 2) continue;
    const m = (across[from] + across[i]) / 2, d = across[from] <= 0 && across[i] >= 0 ? 0 : Math.abs(m);
    if (d < best) { best = d; mid = m; }
    from = i + 1;
  }
  return { x: a.x + dx * far - dy * mid, y: a.y + dy * far + dx * mid };
}

/** スロット from の絵（全部のバリエーション）を関節 at で切り、先を空のスロット to へ入れる。切れなければ null。 */
export function cutAtJoint(c: RigCharacter, t: RigTemplate, from: string, to: string, at: Vec2): RigCharacter | null {
  // splitLimbs が切るのは上腕 → 前腕・太もも → すね だけなので、切る絵を上腕に見立てて渡す
  const r = splitLimbs({ ...c, slots: { armUpperL: c.slots[from] }, joints: { armUpperL: c.joints[from], armLowerL: at }, skins: [] }, t);
  return r.count === 0 ? null : { ...c, nextId: r.character.nextId, slots: { ...c.slots, [from]: r.character.slots.armUpperL, [to]: r.character.slots.armLowerL } };
}

// ---- 重なりの順 -----------------------------------------------------------------------------------

/** 出している絵（α 128 以上）どうしが重なる画素の数。enough に届いたらそこでやめる。step = 何画素おきに見るか。 */
function overlapPixels(a: Pick<Attachment, 'image' | 'x' | 'y'>, b: Pick<Attachment, 'image' | 'x' | 'y'>, enough: number, step = 1): number {
  const x0 = Math.max(a.x, b.x), x1 = Math.min(a.x + a.image.width, b.x + b.image.width);
  const y0 = Math.max(a.y, b.y), y1 = Math.min(a.y + a.image.height, b.y + b.image.height);
  let n = 0;
  for (let y = y0; y < y1; y += step) for (let x = x0; x < x1; x += step) {
    if (a.image.data[((y - a.y) * a.image.width + x - a.x) * 4 + 3] >= 128 && b.image.data[((y - b.y) * b.image.width + x - b.x) * 4 + 3] >= 128 && (n += step * step) >= enough) return n;
  }
  return n;
}
/** これより少ない重なりは、縁が触れているだけとみなす（画素）。 */
const OVERLAP = 24;
const faceOf = (c: RigCharacter, id: string): Attachment | undefined => { const s = c.slots[id]; return s ? s.variants[Math.max(0, s.active)] : undefined; };

/**
 * 素体の順で描く時の、自分のパーツ（own）の重なり順。重なっている絵のうち、PSD で下に在る物のすぐ手前（無ければ、上に在る物のすぐ奥）に置く。
 * orderOf = スロット → 元の並び（小さいほど手前）。
 */
export function seatOwn(c: RigCharacter, t: RigTemplate, orderOf: ReadonlyMap<string, number>, own: ReadonlySet<string>): RigCharacter {
  const z: Record<string, number> = { ...c.z };
  const at = (id: string): number => z[id] ?? slotZ(c, t, id);
  const rest = new Set(own); // まだ置いていない物
  const list = [...orderOf].filter(([id]) => c.slots[id]?.variants.length).sort((a, b) => b[1] - a[1]); // 奥 → 手前
  for (const [id, order] of list) {
    if (!rest.has(id)) continue;
    const me = faceOf(c, id)!, others = list.filter(([k]) => k !== id && !rest.has(k));
    const touch = others.filter(([k]) => overlapPixels(me, faceOf(c, k)!, OVERLAP) >= OVERLAP);
    const use = touch.length > 0 ? touch : others;
    const below = use.filter(([, n]) => n > order).map(([k]) => at(k)), above = use.filter(([, n]) => n < order).map(([k]) => at(k));
    // 重なる相手が居なければ、並びで隣の物だけを見る
    const lo = below.length === 0 ? null : touch.length > 0 ? Math.max(...below) : below[below.length - 1];
    const hi = above.length === 0 ? null : touch.length > 0 ? Math.min(...above) : above[0];
    if (lo !== null || hi !== null) z[id] = Math.round((lo === null ? hi! - 0.5 : hi !== null && hi > lo ? lo + Math.min(0.5, (hi - lo) / 2) : lo + 0.5) * 1000) / 1000;
    rest.delete(id);
  }
  return { ...c, z };
}

/** 見えている絵どうしが重なる組のうち、描いた順と、いまの重なり順が逆の組が在るか。 */
function orderDiffers(c: RigCharacter, t: RigTemplate, orderOf: ReadonlyMap<string, number>): boolean {
  const list = [...orderOf].filter(([id]) => (c.slots[id]?.active ?? -1) >= 0).map(([id, order]) => ({ order, z: slotZ(c, t, id), a: faceOf(c, id)! }));
  return list.some((p) => list.some((q) => p.order < q.order && p.z < q.z && overlapPixels(p.a, q.a, OVERLAP) >= OVERLAP));
}

// ---- 首の無い絵 -----------------------------------------------------------------------------------

/**
 * 関節を絵に合わせる間だけ使う、仮の首（あご → 体の上の端）。首が描かれていなくて、頭と体の間が空いている絵に足す。
 * これが無いと、横に長い頭（SD）では、頭の関節が頭の左右の端へ行き、首・胸・髪も連れて動く。
 */
function withNeck(c: RigCharacter): RigCharacter {
  const head = faceOf(c, 'head'), body = faceOf(c, 'body');
  if (!head || !body || c.slots.neck || c.family === 'quadruped' || overlapPixels(head, body, 1) > 0) return c;
  const solid = (a: Attachment, x: number, y: number): boolean => x >= a.x && x < a.x + a.image.width && a.image.data[((y - a.y) * a.image.width + x - a.x) * 4 + 3] >= 128;
  // 肩（体の上から 15%）の真ん中の列を、上下にたどる
  let sum = 0, n = 0;
  for (let y = 0; y < Math.max(1, body.image.height * 0.15); y++) for (let x = 0; x < body.image.width; x++) if (solid(body, body.x + x, body.y + y)) { sum += body.x + x; n++; }
  const x = Math.round(Math.min(head.x + head.image.width * 0.8, Math.max(head.x + head.image.width * 0.2, n > 0 ? sum / n : body.x + body.image.width / 2)));
  let chin = head.y + head.image.height - 1, top = body.y;
  while (chin >= head.y && !solid(head, x, chin)) chin--;
  while (top < body.y + body.image.height && !solid(body, x, top)) top++;
  if (chin < head.y || top >= body.y + body.image.height || top <= chin) return c;
  const width = Math.max(3, Math.round(head.image.width * 0.06)), over = Math.max(2, Math.round(head.image.height * 0.02)), height = top - chin + over * 2;
  const image = { data: new Uint8ClampedArray(width * height * 4).fill(255), width, height };
  return { ...c, slots: { ...c.slots, neck: { variants: [{ id: 'neck', name: '仮の首', image, x: x - (width >> 1), y: chin - over }], active: 0 } } };
}

// ---- buildCharacter ---------------------------------------------------------------------------

/** 「名前を読めないレイヤー 5 枚（服・胸・うで装備・ほか 2 枚）」。names = 1 枚ずつの名前。 */
export function unreadLabel(names: readonly string[]): string {
  const show = [...new Set(names)].slice(0, 3), rest = names.filter((n) => !show.includes(n)).length;
  return `名前を読めないレイヤー ${names.length} 枚（${show.join('・')}${rest > 0 ? `・ほか ${rest} 枚` : ''}）`;
}
/** 当てた物の知らせ。weak = 自分のパーツにした絵。名前に意味の無い物と、名前を読めない物は、別々に数える。 */
function guessNotes(r: ReadResult, weak: readonly Placed[]): string[] {
  const names = weak.filter(meant).sort((a, b) => a.index - b.index).map((p) => cleanName(givenName(p.layer)) || '無題'), unread = r.unread.map((n) => cleanName(n) || '無題');
  const sure = r.guessed - unread.length, rest = weak.length - names.length;
  return [
    ...(sure > 0 ? [`名前の無いレイヤー ${sure} 枚を、形と場所から当てました`] : []),
    ...(rest > 0 ? [sure > 0 ? `${rest} 枚は、近い骨に付けた自分のパーツにしました` : `名前の無いレイヤー ${rest} 枚を、近い骨に付けた自分のパーツにしました`] : []),
    ...(unread.length > 0 ? [`${unreadLabel(unread)}を、形と場所から当てました`] : []),
    ...(names.length > 0 ? [`${unreadLabel(names)}は、近い骨に付けた自分のパーツにしました`] : []),
  ];
}

/** hidden = 未割り当てが、PSD で隠してあった絵だけの時の、その枚数（見えていた絵が残った時と、1 枚も見えていないキャラクターは 0）。 */
export function buildCharacter(given: RigSource, t: RigTemplate, o: BuildOptions): { character: RigCharacter; notes: string[]; hidden: number } {
  const guess = o.guess === true, { source: whole, notes: before } = arranged(given, t), source = guess ? unwrapped(whole, t) : whole;
  const r = readSource(source, t, { custom: new Map(), occupied: new Set(), guess });
  const active = source.layers.filter((l) => !isIgnoredLayer(l));

  // id は上から順に、読み飛ばさなかった絵へ振る。1 枚を左右に分けた時の 2 枚目は、その後の番号
  const ids = new Map<number, string>();
  const seen = new Set<string>(); // PSD で見えていた絵の id
  let next = 1;
  source.layers.forEach((l, i) => { if (!isIgnoredLayer(l)) ids.set(i, 'a' + next++); });
  const att = (p: Placed, name: string): Attachment => {
    const id = ids.get(p.index) ?? 'a' + next++;
    ids.delete(p.index);
    if (!p.layer.hidden) seen.add(id);
    return { id, name, image: p.layer.image, x: p.layer.x, y: p.layer.y };
  };
  const nameOf = (p: Placed): string => cleanName(p.layer.name) || '無題';

  const slots: Record<string, SlotContent> = {};
  const loose: Attachment[] = r.loose.map((p) => att(p, nameOf(p)));
  const orderOf = new Map<string, number>(); // スロット → 元の並び
  const assigned = new Set<number>();
  const count = (p: Placed): void => { for (const i of p.from ?? [p.index]) assigned.add(i); };
  for (const [slotId, list] of r.placed) {
    if (!slotDef(null, slotId) || Object.keys(slots).length >= RIG_MAX_SLOTS) {
      for (const u of list) for (const p of u.layers) loose.push(att(p, nameOf(p)));
      continue;
    }
    const variants: Attachment[] = [];
    const placed: Placed[] = [];
    const used = new Set<string>();
    for (const p of list.flatMap((u) => u.layers)) {
      if (variants.length >= RIG_MAX_VARIANTS) { loose.push(att(p, nameOf(p))); continue; }
      variants.push(att(p, uniqueName(p.variant ?? (variants.length === 0 ? '基本' : p.layer.name), used)));
      placed.push(p);
      count(p);
    }
    if (variants.length === 0) continue;
    const firstVisible = placed.findIndex((p) => !p.layer.hidden);
    slots[slotId] = { variants, active: firstVisible >= 0 ? firstVisible : guess ? -1 : 0 }; // 形から当てる時は、PSD で隠してある物は隠したまま（元の絵と同じ見た目）
    orderOf.set(slotId, Math.min(...(firstVisible >= 0 ? list.flatMap((u) => u.layers).filter((p) => !p.layer.hidden) : placed).map((p) => p.index)));
  }
  loose.sort((a, b) => Number(a.id.slice(1)) - Number(b.id.slice(1)));

  const ratio = t.width > 0 ? source.width / t.width : 1;
  const tJoints: Record<string, Vec2> = {};
  for (const [b, p] of Object.entries(completeJoints(t.joints))) tJoints[b] = { x: p.x * ratio, y: p.y * ratio };
  let c: RigCharacter = {
    version: 1,
    name: cleanName(source.name) || '無題',
    family: t.family,
    templateId: t.id,
    view: t.view,
    width: source.width,
    height: source.height,
    joints: tJoints,
    slots,
    customSlots: [],
    z: {},
    skins: [],
    loose,
    poseMatch: 1,
    nextId: next,
  };
  const own = new Set<string>(); // 名前と形から足した自分のパーツ（関節を絵に合わせる時に数えない）
  const names = new Set<string>();
  const weak: Placed[] = [];
  for (const w of packOwn(r.own, source, guess)) {
    const list = ownVariants(w, source);
    const n = cleanName(w.name) || '無題', name = w.given ? n : uniqueName(n, names);
    const added = Object.keys(c.slots).length < RIG_MAX_SLOTS ? addCustomSlot(c, name, w.bone) : { character: c, slotId: '' };
    if (!added.slotId) { c = { ...c, loose: [...c.loose, ...list.map((p) => att(p, p.variant === '基本' ? name : nameOf(p)))] }; continue; }
    const customSlots = added.character.customSlots.map((s) => (s.id === added.slotId ? { ...s, group: w.group } : s));
    const used = new Set<string>(), take = list.slice(0, RIG_MAX_VARIANTS);
    const variants = take.map((p) => att(p, uniqueName(p.variant ?? nameOf(p), used))), rest = list.slice(RIG_MAX_VARIANTS).map((p) => att(p, nameOf(p))); // 入りきらない替え絵は未割り当てへ
    c = { ...added.character, customSlots, loose: [...added.character.loose, ...rest], slots: { ...added.character.slots, [added.slotId]: { variants, active: list[0].layer.hidden ? -1 : 0 } } };
    orderOf.set(added.slotId, list[0].index);
    if (!w.given) own.add(added.slotId);
    if (w.guessed) weak.push(...w.layers);
    take.forEach(count);
  }
  c = { ...c, nextId: next };

  let useFit = o.joints === 'fit';
  if (o.joints === 'auto') {
    const a = source.width / Math.max(1, source.height);
    const b = t.width / Math.max(1, t.height);
    useFit = Math.abs(a / b - 1) > 0.01;
  }
  // 大きさ合わせに数えない絵: 骨に付ける小物・（形から当てる時は）どこにも入らなかった絵・動物の素体ではしっぽ（templateBox と同じ）
  const ownLayers = r.own.filter((w) => !w.given).flatMap((w) => w.layers);
  const tails = isAnimal(t) ? [...r.placed].filter(([k]) => TAIL_BONES.has(k)).flatMap(([, l]) => l.flatMap((u) => u.layers)) : [];
  const outside = new Set([...ownLayers, ...(guess ? r.loose : []), ...tails].flatMap((p) => (p.from ?? [p.index]).map((i) => source.layers[i])));
  const bounds = boundsOf(active.filter((l) => !outside.has(l))) ?? boundsOf(active);
  /** 自分のパーツを外して、関節を絵に合わせる。 */
  const fit = (g: RigCharacter): Record<string, Vec2> => { const art = { ...g, customSlots: g.customSlots.filter((s) => !own.has(s.id)) }; return fitJoints(guess ? withNeck(art) : art, t); };
  const global = useFit && bounds ? fitGlobal(t, bounds) : null;
  if (global) c = { ...c, joints: fit({ ...c, joints: global }) };
  let cuts = 0;
  for (const [low, tip] of r.tips) {
    if (!c.slots[low] || c.slots[tip.slot]) continue;
    const at = global ? tipJoint(faceOf(c, low)!, c.joints[low], tip.at) : c.joints[tip.slot];
    const cut = at && cutAtJoint(c, t, low, tip.slot, at);
    if (cut) { c = cut; cuts++; }
  }
  if (global && cuts > 0) c = { ...c, joints: fit({ ...c, joints: global }) };

  const notes: string[] = [...(given.notes ?? []), ...before];
  if (assigned.size > 0) notes.push(`${assigned.size} 枚を割り当て`);
  if (c.loose.length > 0) notes.push(`未割り当て ${c.loose.length}`);
  notes.push(...guessNotes(r, weak));
  if (cuts > 0) notes.push(`足先・手先まで 1 枚の絵を、足首・手首の ${cuts} か所で分けました`);
  if (o.splitLimbs) {
    const s = splitLimbs(c, t);
    c = s.character;
    if (s.count > 0) notes.push(`${s.count} か所で分けました`);
  }
  // 分けた先は、付け根と同じ番号
  for (const [up, low] of [['armUpper', 'armLower'], ['armLower', 'hand'], ['legUpper', 'legLower'], ['legLower', 'foot']]) for (const s of ['L', 'R']) {
    const n = orderOf.get(up + s);
    if (n !== undefined && !orderOf.has(low + s) && c.slots[low + s]) orderOf.set(low + s, n);
  }
  let drawn = source.keepOrder === true || o.order === 'psd';
  if (!drawn) {
    if (own.size > 0) c = seatOwn(c, t, orderOf, own);
    if (o.order === 'auto' && orderDiffers(c, t, orderOf)) { drawn = true; notes.push('重なりの順は、PSD のままにしました'); }
  }
  if (drawn) c = { ...c, z: zFromOrder({ ...c, z: {} }, t, orderOf) };
  if (o.fillHidden && !source.keepOrder) { // 分けた絵は、隠れた所も描いてある
    const f = fillHidden(c, t);
    c = f.character;
    if (f.filled > 0) notes.push(`${f.filled} か所を埋めました`);
  }
  const skipped = source.skipped + r.ignored;
  if (skipped > 0) notes.push(`${skipped} 枚を読み飛ばしました`);
  const aside = c.loose.every((a) => !seen.has(a.id)) && Object.values(c.slots).some((s) => s.active >= 0);
  return { character: c, notes: [...notes, ...blendNote(source)], hidden: aside ? c.loose.length : 0 };
}

// ---- addVariants ------------------------------------------------------------------------------

/** 今のキャラクターに足す・差し替える時の読み方: 自分のパーツの名前と、四足の前後の境。 */
export function knownParts(c: RigCharacter, t: RigTemplate, source: RigSource): { custom: Map<string, string>; groups: Map<string, string>; split?: number } {
  const custom = new Map<string, string>(), groups = new Map<string, string>();
  for (const s of c.customSlots) {
    // 形から足したパーツ（「選択部分から」など）は、その名前のグループ（書き出した PSD）か、同じ名前のレイヤーが 1 枚だけの時に、同じ物とみなす
    const n = normalizeName(s.name);
    groups.set(n, s.id);
    if (!isPlainName(s.name) || source.layers.filter((l) => normalizeName(l.name) === n).length === 1) custom.set(n, s.id);
  }
  // 四足の前後の境は、今のキャラクターの前脚と後ろ脚の付け根の真ん中（取り込む PSD の大きさに直す）
  const J = c.joints, legs = [J.armUpperL, J.armUpperR, J.legUpperL, J.legUpperR];
  const split = t.family === 'quadruped' && legs.every(Boolean) && c.width > 0 ? (legs.reduce((n, p) => n + p.x, 0) / 4) * (source.width / c.width) : undefined;
  return { custom, groups, split };
}
/** 絵を今のキャラクターのキャンバスの大きさに合わせる。拡大で長辺 4096 を超えることがあるので切る。残らなければ null。 */
export function fitCanvas(p: Placed, f: number, c: Pick<RigCharacter, 'width' | 'height'>): Pick<Attachment, 'image' | 'x' | 'y'> | null {
  const big = scaleLayerImage(p.layer.image, p.layer.x, p.layer.y, f);
  return cropOversize(big.image, big.x, big.y, c.width, c.height);
}

/** 別の PSD の絵を、名前の合うスロットへバリエーションとして足す。 */
export function addVariants(c: RigCharacter, t: RigTemplate, given: RigSource, label: string): { character: RigCharacter; added: number; notes: string[] } {
  const { source, notes: before } = arranged(given, t);
  const occupied = new Set(Object.entries(c.slots).filter(([, v]) => v.variants.length > 0).map(([k]) => k));
  const r = readSource(source, t, { ...knownParts(c, t, source), occupied, guess: false });
  const f = source.width > 0 ? c.width / source.width : 1;
  const ok = new Set(allSlots(c).map((s) => s.id));

  const slots: Record<string, SlotContent> = { ...c.slots };
  let nextId = c.nextId;
  let added = 0;
  let overLimit = 0;
  let unmatched = r.loose.length + r.own.reduce((n, w) => n + w.layers.length, 0);
  for (const [slotId, list] of r.placed) {
    const layers = list.flatMap((u) => u.layers);
    if (!ok.has(slotId)) { unmatched += layers.length; continue; }
    const cur = slots[slotId] ?? { variants: [], active: -1 };
    const variants = [...cur.variants];
    const used = new Set(variants.map((v) => v.name));
    for (const p of layers) {
      if (variants.length >= RIG_MAX_VARIANTS) { overLimit++; continue; }
      const sc = fitCanvas(p, f, c);
      if (!sc) continue;
      variants.push({ id: 'a' + nextId++, name: uniqueName(p.variant ?? label, used), ...sc });
      added++;
    }
    if (variants.length !== cur.variants.length) slots[slotId] = { variants, active: cur.active === -1 && cur.variants.length === 0 ? 0 : cur.active };
  }
  const notes: string[] = [...(given.notes ?? []), ...before];
  if (added > 0) notes.push(`${added} 枚をバリエーションに足しました`);
  if (unmatched > 0) notes.push(`${unmatched} 枚は名前が合いませんでした`);
  if (overLimit > 0) notes.push(`${overLimit} 枚は上限のため足せませんでした`);
  if (r.ignored > 0) notes.push(`${r.ignored} 枚を読み飛ばしました`);
  notes.push(...blendNote(source));
  if (added === 0) return { character: c, added: 0, notes };
  return { character: { ...c, slots, nextId }, added, notes };
}
