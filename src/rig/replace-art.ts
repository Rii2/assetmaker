// 描き直した PSD で、組み立て済みのキャラクターの絵だけを入れ替える。関節・スキン・重なり順・自分の動き・いつもの顔・変形の設定はそのまま。
// 契約: docs/assetmaker/pro-contract.md §6.6。PSD の読み方は取り込み（assign-read.ts）と同じ。DOM は触らない。引数は書き換えない。
//   ① スロットと、バリエーションの名前で合わせる ② 名前に意味の無い絵と、名前を読めない絵は、今の絵といちばん場所と形の似た物に合わせる ③ 残りは足す。
import { OWN_ROOM, arranged, blendNote, blocked, cutAtJoint, fitCanvas, knownParts, ownVariants, packOwn, seatOwn, uniqueName, unreadLabel } from './assign.ts';
import { boneGroup, boundsOf, drawn, isIgnoredLayer, readSource, unwrapped } from './assign-read.ts';
import type { OwnPart, Placed, ReadOptions } from './assign-read.ts';
import { addCustomSlot, cleanName } from './character.ts';
import { allSlots, slotDef, slotLabel } from './family.ts';
import { givenName, isGuessTarget, isPlainName } from './guess.ts';
import { splitPairs } from './pair-split.ts';
import { PAPER_FIT, PAPER_MOVED, PAPER_OFF } from './panel-model.ts';
import type { PairHalves } from './pair-split.ts';
import { isLimbName, nameStem, normalizeName } from './slot-names.ts';
import { RIG_MAX_SLOTS, RIG_MAX_VARIANTS } from './types.ts';
import type { Attachment, RigCharacter, RigSource, RigSourceLayer, RigTemplate, SlotContent } from './types.ts';

type Pic = Pick<Attachment, 'image' | 'x' | 'y'>;
/** 今のキャラクターの絵 1 枚。slot = 入っているスロット（null = 未割り当て）。 */
interface Old { a: Attachment; slot: string | null }
/** 新しい絵と、付ける名前。limb = 「腕」「足」のように、付け根とも先とも全体とも読める名前。 */
interface Named { p: Placed; name: string; limb?: boolean }
/** 入れ替えの組。腕・脚は、関節でつながった 2〜3 枚（付け根から先の順）・両目などは左と右の 2 枚のこともある。 */
interface Swap { p: Placed; to: Old[]; limb?: boolean }
/** sure = 残らず合った（ほかの読み方は試さなくてよい）・exact = 新しい絵が、どれもよく似た今の絵に合った。 */
interface Plan { swaps: Swap[]; adds: (Named & { slot: string })[]; own: OwnPart[]; loose: Placed[]; ignored: number; score: number; sure: boolean; exact: boolean }

// ---- 見比べる ------------------------------------------------------------------------------------

/** 見比べる格子の 1 辺の点の数。 */
const GRID = 48;
/** 名前に意味の無い絵を、同じ物とみなす似かた。 */
const ALIKE = 0.3;
/** 名前からは別のスロットと読める絵を、同じ物とみなす似かた（取り込んだ後に、別のスロットへ移した絵）。 */
const SAME = 0.6;

const solid = (p: Pic, x: number, y: number): boolean => {
  const i = Math.floor(x - p.x), j = Math.floor(y - p.y), { width: w, height: h, data } = p.image;
  return i >= 0 && j >= 0 && i < w && j < h && data[(j * w + i) * 4 + 3] > 40;
};
/** 今の絵（つないだ物も可）を囲む四角。 */
function boxOf(list: readonly Old[]): { l: number; u: number; r: number; d: number } {
  return {
    l: Math.min(...list.map(({ a }) => a.x)), r: Math.max(...list.map(({ a }) => a.x + a.image.width)),
    u: Math.min(...list.map(({ a }) => a.y)), d: Math.max(...list.map(({ a }) => a.y + a.image.height)),
  };
}
/** 新しい絵 p（f 倍で今のキャンバスに合う。dx・dy だけ動かして比べる）と、今の絵の似かた 0〜1 = 重なった広さ ÷ 合わせた広さ。 */
function likeness(p: Pic, f: number, list: readonly Old[], dx = 0, dy = 0): number {
  const x0 = p.x * f + dx, y0 = p.y * f + dy, x1 = x0 + p.image.width * f, y1 = y0 + p.image.height * f;
  if (!list.some(({ a }) => a.x < x1 && a.x + a.image.width > x0 && a.y < y1 && a.y + a.image.height > y0)) return 0;
  const box = boxOf(list), l = Math.min(x0, box.l), r = Math.max(x1, box.r), u = Math.min(y0, box.u), d = Math.max(y1, box.d);
  let both = 0, any = 0;
  for (let j = 0; j < GRID; j++) for (let i = 0; i < GRID; i++) {
    const x = l + ((i + 0.5) / GRID) * (r - l), y = u + ((j + 0.5) / GRID) * (d - u);
    const n = solid(p, (x - dx) / f, (y - dy) / f);
    let o = false;
    for (let k = 0; k < list.length && !o; k++) o = solid(list[k].a, x, y);
    if (n && o) both++;
    if (n || o) any++;
  }
  return any > 0 ? both / any : 0;
}
/**
 * 少し動いた物も同じ物とみなす似かた。口・まゆのような細い絵は、数画素ずれただけで重ならなくなるので、
 * 真ん中を合わせた時の似かたから、離れた分（絵の対角線の半分で 0）を引いた物も使う。
 */
function looseLikeness(p: Pic, f: number, list: readonly Old[]): number {
  const v = likeness(p, f, list), box = boxOf(list), w = p.image.width * f, h = p.image.height * f;
  const dx = (box.l + box.r - w) / 2 - p.x * f, dy = (box.u + box.d - h) / 2 - p.y * f;
  const far = Math.hypot(dx, dy) / Math.hypot(Math.max(w, box.r - box.l), Math.max(h, box.d - box.u));
  return v >= 0.5 || far >= 0.5 ? v : Math.max(v, likeness(p, f, list, dx, dy) * (1 - far * 2) * 0.9);
}
/** 場所と形（α）が同じか。colors = 色も同じか。 */
function samePic(a: Pic, b: Pic, colors: boolean): boolean {
  if (a.x !== b.x || a.y !== b.y || a.image.width !== b.image.width || a.image.height !== b.image.height) return false;
  const p = a.image.data, q = b.image.data;
  for (let i = colors ? 0 : 3; i < p.length; i += colors ? 1 : 4) if (p[i] !== q[i]) return false;
  return true;
}
/** 名前の見比べ（NFKC・小文字・空白抜き）。 */
const keyOf = (s: string): string => s.normalize('NFKC').toLowerCase().replace(/\s+/g, '');
/** buildCharacter と同じ付け方の、バリエーションの名前。 */
function labeled(list: readonly Placed[]): Named[] {
  const used = new Set<string>();
  return list.map((p, i) => ({ p, name: uniqueName(p.variant ?? (i === 0 ? '基本' : p.layer.name), used) }));
}

// ---- 合わせる ------------------------------------------------------------------------------------

/** 関節でつながったスロット（付け根から先へ）。 */
const LIMBS: readonly (readonly string[])[] = (['L', 'R'] as const).flatMap((s) => [['armUpper' + s, 'armLower' + s, 'hand' + s], ['legUpper' + s, 'legLower' + s, 'foot' + s]]);
/** 1 枚で描いた左右 1 組の絵（両目・両まゆ）を、左と右に切った物。2 つに分かれていなければ null。 */
const halvesOf = (p: Pic): PairHalves | null => splitPairs([{ ...p, name: '', path: [], hidden: false }], p.x + p.image.width / 2)?.[0] ?? null;
/** 左と右の対（左が先）か。 */
const isPair = (c: RigCharacter, to: readonly Old[]): boolean => to.length === 2 && slotDef(c, to[0].slot ?? '')?.pair === to[1].slot;
/** 近い骨を探す時に見る骨（揺れる骨・目や口の骨は見ない）。 */
const FIRM = /^(head|neck|chest|hip|(arm|leg)(Upper|Lower)[LR]|(hand|foot)[LR])$/;

type Compare = (p: Pic, to: readonly Old[]) => number;
/** 自分のパーツが多すぎる PSD で、取り込みが何枚かを 1 つに重ねる物。list = 重ねた絵と替え絵・seat = 名前の同じ、今のパーツのスロット。 */
interface Pack { w: OwnPart; list: Named[]; seat?: string }
/** 読み方を替えても変わらない物（1 度だけ作る）。packed = 重ねる物・near = 絵 → いちばん近い今の絵の骨・like と loose = 似かた。 */
interface Shared { packed(): Pack[]; near(p: RigSourceLayer): ReturnType<typeof nearBone>; like: Compare; loose: Compare }
/** 同じ組の似かたを、読み方を替えるたびに測り直さない。 */
function once(calc: Compare): Compare {
  const seen = new Map<Pic, Map<string, number>>();
  return (p, to) => {
    const row = seen.get(p) ?? new Map<string, number>(), key = to.map((e) => e.a.id).join(), v = row.get(key) ?? calc(p, to);
    seen.set(p, row.set(key, v));
    return v;
  };
}

/** 1 通りの読み方で、新しい絵の行き先を全部決める。 */
function planFor(c: RigCharacter, t: RigTemplate, source: RigSource, f: number, o: Omit<ReadOptions, 'shapes'>, shared: Shared): Plan {
  const r = readSource(source, t, { ...o, shapes: false });
  const plan: Plan = { swaps: [], adds: [], own: [], loose: [], ignored: r.ignored, score: 0, sure: false, exact: false };
  /** まだ新しい絵の決まっていない、今の絵。 */
  const free = new Set<Old>([...Object.entries(c.slots).flatMap(([slot, s]) => s.variants.map((a): Old => ({ a, slot }))), ...c.loose.map((a): Old => ({ a, slot: null }))]);
  const inSlot = (slot: string): Old[] => [...free].filter((e) => e.slot === slot);
  const like = (p: Placed, to: readonly Old[]): number => shared.like(p.layer, to);
  const take = (p: Placed, to: Old[], limb = false): void => { plan.swaps.push({ p, to, limb }); for (const e of to) free.delete(e); };
  /** list のうち、いちばん似た 1 枚（似かたが least に満たなければ null）。 */
  const closest = (p: Placed, list: readonly Old[], least: number): Old | null => {
    let best: Old | null = null, most = least;
    for (const e of list) { const v = like(p, [e]); if (v > most || (v === most && !best)) { most = v; best = e; } }
    return best;
  };

  /** 名前の同じ、未割り当ての絵（取り込んだ時に読めなかった名前の絵など）。 */
  const aloneAs = (p: Placed): Old | null => (isPlainName(p.layer.name) ? null : closest(p, [...free].filter((e) => e.slot === null && nameStem(e.a.name) === nameStem(p.layer.name)), 0));

  /** 同じスロットの今の絵と、名前で合わせる。合わなかった物を返す。 */
  const byName = (slot: string, list: readonly Named[]): Named[] => {
    // 自動で付いた番号（「絵 2」）は、1 枚増えるだけでずれる。前と画素まで同じ絵を先に見つける
    const kept = f !== 1 ? list : list.filter((w) => {
      const e = isPlainName(w.p.layer.name) ? inSlot(slot).find((q) => samePic(q.a, w.p.layer, true)) : undefined;
      if (e) take(w.p, [e]);
      return !e;
    });
    const other = kept.filter((w) => {
      const e = inSlot(slot).find((q) => keyOf(q.a.name) === keyOf(w.name));
      if (e) take(w.p, [e], w.limb);
      return !e;
    });
    // バリエーションの名前が書いていない絵（「しっぽ」だけ・「レイヤー 3」など）で、今の絵に同じ名前が無い時は、よく似た物へ
    return other.filter((w) => {
      const e = w.p.variant === null || isPlainName(w.p.layer.name) ? closest(w.p, inSlot(slot), SAME) : null;
      if (e) take(w.p, [e]);
      return !e;
    });
  };
  /** 別のスロットに在る、e の相方（同じ名前か、出している絵）。 */
  const mate = (e: Old, slot: string): Old | undefined => { const list = inSlot(slot); return list.find((q) => keyOf(q.a.name) === keyOf(e.a.name)) ?? list.find((q) => q.a === c.slots[slot].variants[c.slots[slot].active]); };
  /** e だけ・e とその先・e から先端まで（関節でつながった絵）。 */
  const chains = (e: Old): Old[][] => {
    const out = [[e]], row = LIMBS.find((l) => l.includes(e.slot ?? ''));
    for (const slot of row?.slice(row.indexOf(e.slot!) + 1) ?? []) {
      const next = mate(e, slot);
      if (!next) break;
      out.push([...out[out.length - 1], next]);
    }
    return out;
  };
  /** 左の絵 e と、その右の相方（正面と斜め）。 */
  const twins = (e: Old): Old[][] => {
    const def = e.slot === null || t.view === 'side' ? null : slotDef(c, e.slot), right = def?.side === 'L' && def.pair ? mate(e, def.pair) : undefined;
    return right ? [[e, right]] : [];
  };

  // 取り込みが何枚かを重ねて 1 つにしたパーツは、名前で合わせるより先に、同じ重ね方をした絵と入れ替える
  // （パーツの名前は、重ねた中の 1 枚の名前。名前で合わせると、その 1 枚だけになって、残りの絵が見えなくなる）
  const gone = new Set<number>(), left = (p: Placed): boolean => !(p.from ?? [p.index]).every((i) => gone.has(i));
  const isOwn = (slot: string | null): boolean => slot !== null && slotDef(c, slot)?.custom === true;
  const many = r.loose.filter((p) => !p.layer.hidden).length + r.own.length + [...r.placed].reduce((n, [slot, units]) => n + (isOwn(slot) ? units.length : 0), 0);
  if (many > OWN_ROOM) for (const { w, list, seat } of shared.packed()) {
    const p = list[0].p, e = (seat ? closest(p, inSlot(seat), isPlainName(w.name) ? ALIKE : 0) : null) ?? closest(p, [...free].filter((q) => isOwn(q.slot)), SAME);
    if (!e?.slot) continue;
    const slot = e.slot;
    take(p, [e]);
    plan.adds.push(...byName(slot, list.slice(1)).map((x) => ({ ...x, slot })));
    for (const q of w.layers) for (const i of q.from ?? [q.index]) gone.add(i);
  }

  const moved: (Named & { slot: string })[] = [];
  for (const [slot, units] of r.placed) {
    const layers = units.flatMap((u) => u.layers).filter(left);
    if (layers.length === 0) continue;
    let list = labeled(layers);
    if (slotDef(c, slot)?.custom && units.some((u) => u.group)) {
      // 自分のパーツのグループは、取り込みで見えている絵を重ねた「基本」にした物のこともある。今の絵の名前に合う方で読む
      const own = labeled(ownVariants({ layers }, source)), names = new Set(c.slots[slot]?.variants.map((v) => keyOf(v.name)));
      const hits = (l: readonly Named[]): number => l.filter((w) => names.has(keyOf(w.name))).length;
      if (hits(own) > hits(list) || (hits(own) === hits(list) && own.length < list.length)) list = own;
    }
    if (units.some((u) => u.limb || isLimbName(u.label))) list = list.map((w) => ({ ...w, limb: true }));
    (c.slots[slot] ? plan.adds : moved).push(...byName(slot, list).map((w) => ({ ...w, slot })));
  }
  // 骨に付けた自分のパーツ: 同じ名前のパーツのうち、いちばん似た物へ（とても多い時は、取り込みと同じ重ね方をしてから）
  const named = packOwn(r.own.map((w) => ({ ...w, layers: w.layers.filter(left) })).filter((w) => w.layers.length > 0), source, true), seats = new Map<OwnPart, string>();
  const pairs = named.flatMap((w) => c.customSlots.filter((s) => nameStem(s.name) === nameStem(w.name)).map((s) => ({ w, id: s.id, v: Math.max(0, ...inSlot(s.id).map((e) => like(w.layers[0], [e]))) })));
  for (const { w, id } of pairs.sort((a, b) => b.v - a.v)) if (!seats.has(w) && inSlot(id).length > 0 && ![...seats.values()].includes(id)) seats.set(w, id);
  for (const w of named) {
    const list = labeled(ownVariants(w, source)), id = seats.get(w);
    if (id) { plan.adds.push(...byName(id, list).map((x) => ({ ...x, slot: id }))); continue; }
    const e = aloneAs(list[0].p) ?? closest(list[0].p, [...free], SAME);
    if (!e) { plan.own.push(w); continue; }
    take(list[0].p, [e]);
    for (const x of list.slice(1)) if (e.slot) plan.adds.push({ ...x, slot: e.slot }); else plan.loose.push(x.p);
  }
  // 名前のスロットに今の絵が無い物: 取り込んだ後に、別のスロットへ移した絵かもしれない
  for (const w of moved) { const e = aloneAs(w.p) ?? closest(w.p, [...free], SAME); if (e) take(w.p, [e]); else plan.adds.push(w); }
  // 腕・脚を 1 枚で描いた絵は、今の絵がひじ・ひざ・手首・足首で分かれていれば、その全部と入れ替える
  for (const s of plan.swaps) {
    // つなぐのは、はっきり良くなる時だけ（小さな足先が残らないように、もう 1 に近い時は、残りの差の半分で足りる）
    const look = (from: readonly Old[]): { to: Old[]; v: number } => from.flatMap(chains).map((to) => ({ to, v: like(s.p, to) })).reduce((a, b) => (b.v >= a.v + Math.min(0.05, (1 - a.v) / 2) ? b : a), { to: s.to, v: like(s.p, s.to) });
    let best = look(s.to);
    // 描き直した所だけの PSD の「左腕」は、付け根とも先とも読める。似ていなければ、同じ腕・脚のほかの絵に合わせる
    if (s.limb && best.v < SAME) { const other = look((LIMBS.find((l) => l.includes(s.to[0].slot ?? '')) ?? []).flatMap(inSlot)); if (other.v >= SAME) best = other; }
    for (const e of s.to) free.add(e);
    s.to = best.to;
    for (const e of best.to) free.delete(e);
  }

  // 名前に意味の無い絵と、名前を読めない絵: 場所と形のいちばん似た、残っている絵へ（似た組から 1 つずつ）
  const rest = new Set(r.loose.filter(left)), canvas = { x: 0, y: 0, w: source.width, h: source.height };
  /** 名前の同じ、未割り当ての絵と、自分のパーツ。 */
  const sameName = (p: Placed): Old[] => [...free].filter((e) => (e.slot === null ? nameStem(e.a.name) === nameStem(p.layer.name)
    : !p.layer.hidden && slotDef(c, e.slot)?.custom === true && nameStem(slotDef(c, e.slot)!.name) === nameStem(p.layer.name)));
  /** そのうちの 1 つ。意味の無い名前は、どちらも 1 つしか残っていない時だけ。 */
  const namesake = (p: Placed): Old | null => {
    const stem = nameStem(p.layer.name), same = sameName(p);
    const alone = same.length === 1 && [...rest].filter((q) => nameStem(q.layer.name) === stem && q.layer.hidden === p.layer.hidden).length === 1;
    return alone ? same[0] : closest(p, same, isPlainName(p.layer.name) ? ALIKE : 0);
  };
  /** 色ごとに分けた PSD は、取り込みと同じに、合わない絵を未割り当てに残す（今のキャラクターも、どこにも入っていない時だけ。描き直した所だけの PSD も、広い絵ばかりになるので）。 */
  const flat = r.flat && Object.keys(c.slots).length === 0;
  // 名前の在る絵は、まず同じ名前の物へ（よく似た組から 1 つずつ）
  const twinsBy = [...rest].filter((p) => !isPlainName(p.layer.name)).flatMap((p) => sameName(p).map((e) => ({ p, e, v: like(p, [e]) })));
  for (const { p, e } of twinsBy.sort((a, b) => b.v - a.v)) if (rest.has(p) && free.has(e)) { take(p, [e]); rest.delete(p); }
  const born = (e: Old): number => Number(e.a.id.slice(1)) || 0; // 色違いの写しは後から足した物なので、同じ形なら先の物
  // 見えている絵なので、いま出している絵の方を少し先にする（よく似た着替えの方へ行かないように）
  const shown = (e: Old): number => (e.slot !== null && c.slots[e.slot].variants[c.slots[e.slot].active] === e.a ? 0.1 : 0);
  const table = [...rest].filter((p) => isGuessTarget(p.layer, canvas)).flatMap((p) => [...free].flatMap((e) => [...chains(e), ...twins(e)]).map((to) => ({ p, to, v: shared.loose(p.layer, to) })))
    .filter((e) => e.v >= ALIKE && (!isPair(c, e.to) || halvesOf(e.p.layer))).map((e) => ({ ...e, v: e.v + shown(e.to[0]) }));
  for (const { p, to } of table.sort((a, b) => b.v - a.v || b.to.length - a.to.length || born(a.to[0]) - born(b.to[0]))) {
    if (rest.has(p) && to.every((e) => free.has(e))) { take(p, to); rest.delete(p); }
  }
  for (const p of rest) {
    const e = namesake(p);
    if (e) { take(p, [e]); rest.delete(p); } else if (o.guess && !flat && isGuessTarget(p.layer, canvas)) plan.own.push({ name: givenName(p.layer), ...shared.near(p.layer), layers: [p], guessed: true }); else plan.loose.push(p);
  }

  const scores = plan.swaps.filter((s) => s.to[0].slot !== null).map((s) => like(s.p, s.to));
  const miss = plan.adds.length + plan.own.length + plan.loose.filter((p) => !p.layer.hidden).length;
  plan.score = scores.reduce((n, v) => n + 1 + v, 0) - miss * 0.5;
  plan.sure = miss === 0 && free.size === 0 && scores.every((v) => v >= 0.5); // 相手の決まっていない今の絵が残ったら、別の読み方の方が合うかもしれない
  plan.exact = miss === 0 && scores.every((v) => v >= SAME);
  return plan;
}

/** 全身の PSD か（見えている絵が、今の絵の出ている広さの 7 割より広い）。描き直した所だけの PSD（「前髪」のグループだけ）と見分ける。 */
function isWhole(c: RigCharacter, source: RigSource, f: number): boolean {
  const now = Object.values(c.slots).flatMap((s): Old[] => (s.variants[s.active] ? [{ a: s.variants[s.active], slot: null }] : [])), art = boundsOf(drawn(source));
  if (now.length === 0 || !art) return true;
  const { l, u, r, d } = boxOf(now);
  return art.w * art.h * f * f > (r - l) * (d - u) * 0.7;
}

/** 新しい絵がいちばん重なっている今の絵の骨（重なりが無ければ、いちばん近い絵の骨）。 */
function nearBone(c: RigCharacter, p: Pic, f: number): { bone: string; group: OwnPart['group'] } {
  let bone = 'chest', most = -Infinity, sx = 0, sy = 0;
  const at: { x: number; y: number }[] = []; // 絵の在る点（今のキャンバスの座標）
  for (let j = 0; j < GRID; j++) for (let i = 0; i < GRID; i++) {
    const x = p.x + ((i + 0.5) / GRID) * p.image.width, y = p.y + ((j + 0.5) / GRID) * p.image.height;
    if (solid(p, x, y)) { at.push({ x: x * f, y: y * f }); sx += x * f; sy += y * f; }
  }
  for (const [slot, s] of Object.entries(c.slots)) {
    const b = slotDef(c, slot)?.bone ?? '', a = s.variants[Math.max(0, s.active)];
    if (!FIRM.test(b) || !a) continue;
    const n = at.filter((q) => solid(a, q.x, q.y)).length, v = n > 0 || at.length === 0 ? n : -Math.hypot(sx / at.length - a.x - a.image.width / 2, sy / at.length - a.y - a.image.height / 2);
    if (v > most) { most = v; bone = b; }
  }
  return { bone, group: boneGroup(bone) };
}

/**
 * 読み方を何通りか試し、今の絵にいちばん合う物を使う。
 * 組み立てた時の設定（名前の無い絵を当てたか）はキャラクターに残っていない。「手」「足」の読みも、全身の PSD なら PSD の中の名前、
 * 描き直した所だけの PSD なら今の絵の在り処を見ないと決まらない。
 */
function bestPlan(c: RigCharacter, t: RigTemplate, source: RigSource, f: number): Plan {
  const { custom, groups, split } = knownParts(c, t, f === c.width / source.width ? source : { ...source, width: c.width / f }); // 前の絵に合わせて置いた時は、紙の幅の比ではない
  // 意味の無い名前・同じ名前が何枚もある物は、名前では決めず、場所と形で合わせる
  const names = source.layers.map((l) => normalizeName(l.name)), known = new Map([...custom].filter(([n]) => names.indexOf(n) === names.lastIndexOf(n)));
  for (const n of [...custom.keys()]) if (isPlainName(n) || names.filter((m) => m === n).length > 1) custom.delete(n);
  // 「手（右） ＞ 剣」のように、スロットの名前のグループに、今そこに在る替え絵の名前で入っている絵は、同じ名前の自分のパーツ「剣」の物ではない
  const label = new Map(allSlots(c).filter((d) => !d.custom).map((d) => [normalizeName(slotLabel(t, d)), d.id]));
  for (const l of source.layers) {
    const n = normalizeName(l.name);
    if (custom.has(n) && l.path.length === 1 && c.slots[label.get(normalizeName(l.path[0])) ?? '']?.variants.some((v) => keyOf(v.name) === keyOf(l.name))) { custom.delete(n); known.delete(n); }
  }
  // 「パーツの名前 ＞ バリエーションの名前」のグループは、書き出した PSD の物。絵の名前が 1 つも合わなければ、たまたま同じ名前のグループ。そろえると同じになる名前のパーツ（「Layer 1」と「layer 1」）も、場所と形で合わせる
  const twin = (n: string): boolean => c.customSlots.filter((s) => normalizeName(s.name) === n).length > 1;
  for (const [n, id] of [...groups]) if (twin(n) || !source.layers.some((l) => l.path.length === 1 && normalizeName(l.path[0]) === n && c.slots[id]?.variants.some((v) => keyOf(v.name) === keyOf(l.name)))) groups.delete(n);
  const filled = new Set(Object.entries(c.slots).filter(([, s]) => s.variants.length > 0).map(([id]) => id));
  // 取り込みと同じ読み方。描き直した所だけの PSD（「前髪」のグループだけ）では、グループの名前が部品の名前なので、どの絵もよく合った時だけ使い、そのままの読み方も試す
  const bare = unwrapped(source, t), whole = bare === source || isWhole(c, source, f);
  let best: Plan | null = null, packed: Pack[] | undefined;
  const near = new Map<RigSourceLayer, ReturnType<typeof nearBone>>();
  const shared: Shared = {
    packed: () => {
      if (packed) return packed;
      // 1 枚ずつ未割り当てに在る絵（形から当てずに取り込んだ物）は、重ねない。今のキャラクターに在る名前のパーツは、重ねる先にする（1 枚足した・消した PSD でも、組が変わらないように）
      const aside = c.loose.map((a) => ({ key: keyOf(a.name), old: { a, slot: null } }));
      const alone = ({ layers: [p, ...more] }: OwnPart): boolean => more.length === 0 && aside.some((e) => e.key === keyOf(cleanName(p.layer.name) || '無題') && shared.like(p.layer, [e.old]) >= SAME);
      const own = readSource(bare, t, { custom: new Map(), occupied: new Set(), guess: true }).own.filter((w) => !alone(w));
      const seat = (w: OwnPart): string | undefined => known.get(normalizeName(w.name));
      return (packed = packOwn(own, source, true, (w) => seat(w) !== undefined).filter((w) => !own.includes(w)).map((w) => ({ w, list: labeled(ownVariants(w, source)), seat: seat(w) })).sort((a, b) => Number(!a.seat) - Number(!b.seat)));
    },
    near: (p) => { const b = near.get(p) ?? nearBone(c, p, f); near.set(p, b); return b; },
    like: once((p, to) => likeness(p, f, to)),
    loose: once((p, to) => looseLikeness(p, f, to)),
  };
  const reads = [...(bare === source ? [] : [{ from: bare, guess: true }]), { from: source, guess: true }, { from: source, guess: false }];
  for (const { from, guess } of reads) for (const occupied of [new Set<string>(), filled]) {
    const p = planFor(c, t, from, f, { custom, groups, split, occupied, guess }, shared);
    if (from === bare && !whole && !p.exact) continue;
    if (!best || p.score > best.score + 1e-6) best = p;
    if (best.sure) return best;
  }
  return best!;
}

/** 足す所の無い自分のパーツの見えている絵を、取り込みと同じに、入れ替える同じ骨のパーツの絵へ重ねる（見た目の変わらない所へだけ。近い順）。隠してある替え絵は、足せなかった物として残す。 */
function squeeze(c: RigCharacter, source: RigSource, plan: Plan): void {
  let room = RIG_MAX_SLOTS - allSlots(c).length;
  const hosts = plan.swaps.filter(({ p, to: [e, ...more] }) => { const s = e.slot === null ? undefined : c.slots[e.slot]; return s && more.length === 0 && slotDef(c, e.slot!)?.custom && s.variants[s.active] === e.a && !p.layer.hidden; });
  plan.own = plan.own.flatMap((w) => {
    const seen = w.layers.filter((p) => !p.layer.hidden), far = (s: Swap): number => Math.abs(s.p.index - w.layers[0].index);
    if (room-- > 0 || seen.length === 0) return [w];
    const host = hosts.filter((s) => slotDef(c, s.to[0].slot!)!.bone === w.bone).sort((a, b) => far(a) - far(b)).find((s) => !blocked(source, seen, [s.p]));
    if (!host) return [w];
    host.p = ownVariants({ layers: [host.p, ...seen] }, source)[0];
    const rest = w.layers.filter((p) => p.layer.hidden);
    return rest.length > 0 ? [{ ...w, layers: rest }] : [];
  });
}

// ---- 紙の大きさが違う PSD -------------------------------------------------------------------------

/** 前の絵に合わせるのに要る、名前で合った絵の数と、合わせた後に残ってよいずれ（今のキャンバスの長辺に対して）。 */
const FIT_LEAST = 3, FIT_OFF = 0.02;
/** 比が同じ紙を合わせ直すのに要る割合（今出している絵のスロットに対して）: 見えている新しい絵の枚数／名前で合ったスロット。。
 * STILL_MOST = 合わせなくても元の所に在る（ずれが長辺の 0.5% 以下）絵がこれだけ在れば、紙は動いていない。AGREE_LEAST = 合わせた後に前の所へ重なる（1% 以下）絵の割合（何枚か描き直した物は外れてよい）。
 */
const WHOLE_LEAST = 0.8, NAMED_LEAST = 0.5, STILL_MOST = 0.2, AGREE_LEAST = 0.7;
const middle = (list: readonly number[]): number => [...list].sort((a, b) => a - b)[list.length >> 1];
type Pair = [now: number, was: number];
/** covers = その絵が受け持つスロット（1 枚で描いた腕・脚は先まで）。main = そのスロットで今出している絵。 */
interface Match { box: Pair[]; covers: string[]; main: boolean }

/** スロットとバリエーションの名前で合った絵の、[新しい絵, 今の絵] の外接（左・上・右・下）。 */
function namedBoxes(c: RigCharacter, t: RigTemplate, source: RigSource): Match[] {
  const { custom } = knownParts(c, t, source);
  for (const n of [...custom.keys()]) if (isPlainName(n) || source.layers.filter((l) => normalizeName(l.name) === n).length > 1) custom.delete(n);
  const { placed } = readSource(unwrapped(source, t), t, { custom, occupied: new Set(), guess: true, shapes: false });
  return [...placed].flatMap(([slot, units]) => {
    // 腕・脚を 1 枚で描いた絵は、今の絵がひじ・手首で分かれていれば、先まで合わせた外接と比べる
    const row = LIMBS.find((l) => l.includes(slot)), tail: Old[] = [];
    for (const s of row?.slice(row.indexOf(slot) + 1) ?? []) { const v = c.slots[s]?.variants[Math.max(0, c.slots[s].active)]; if (!v || placed.has(s)) break; tail.push({ a: v, slot: s }); }
    return labeled(units.flatMap((u) => u.layers)).flatMap(({ p: { layer: { x, y, image } }, name }): Match[] => {
      const s = c.slots[slot], a = s?.variants.find((v) => keyOf(v.name) === keyOf(name));
      if (!a) return [];
      const was = boxOf([{ a, slot }, ...tail]);
      return [{ box: [[x, was.l], [y, was.u], [x + image.width, was.r], [y + image.height, was.d]], covers: [slot, ...tail.map((e) => e.slot!)], main: a === s.variants[s.active] }];
    });
  });
}
/**
 * 紙を広げた・切った PSD を、今の絵に重なる所へ置く倍率 f と、ずれ (dx, dy)（f 倍した後に足す）。名前で合った絵が足りないか、合わせてもずれる絵（別の構図など）なら null。
 * 描き直した絵は何枚か大きさが変わっているので、平均ではなく真ん中の値を取る。
 * plain = 縦横の比が同じ紙の、紙の幅だけで合わせる倍率。渡した時は、全身の絵が 1 つの塊のままずれている時だけ合わせる
 * （大きくずれていない・一部だけの PSD・首を伸ばすなど一部を動かした絵は null = 描いた所に置く）。
 */
function paperFit(c: RigCharacter, t: RigTemplate, source: RigSource, plain?: number): { f: number; dx: number; dy: number } | null {
  const named = namedBoxes(c, t, source), whole = plain !== undefined, votes = whole ? named.filter((n) => n.main) : named; // 替え絵の多い口や目が、票を何枚分も持たないように
  if (whole) {
    const now = Object.values(c.slots).filter((s) => s.active >= 0 && s.variants.length > 0).length, covered = new Set(votes.flatMap((n) => n.covers)).size;
    const sheets = source.layers.filter((l) => !l.hidden && !isIgnoredLayer(l)).length + covered - new Set(votes.map((n) => n.covers[0])).size; // 1 枚で描いた腕・脚は、先の分も数える
    if (sheets < WHOLE_LEAST * now || covered < NAMED_LEAST * now) return null;
  }
  const boxes = votes.map((n) => n.box).slice(0, 200);
  if (boxes.length < FIT_LEAST) return null;
  const long = Math.max(c.width, c.height) * FIT_OFF;
  if (whole) {
    const slip = boxes.map((b) => Math.max(...b.map(([now, was]) => Math.abs(was - now * plain))));
    if (middle(slip) <= long || slip.filter((v) => v <= long / 4).length >= STILL_MOST * slip.length) return null;
  }
  // 倍率: 角と角の間の長さの比。遠い組ほど確かなので、長さで重みを付けた真ん中
  const corners = boxes.flatMap(([l, u, r, d]) => [[l, u], [r, d]]), rates: { v: number; w: number }[] = [];
  corners.forEach(([x, y], i) => { for (const [p, q] of corners.slice(i + 1)) { const w = Math.hypot(x[0] - p[0], y[0] - q[0]); if (w > 0) rates.push({ v: Math.hypot(x[1] - p[1], y[1] - q[1]) / w, w }); } });
  let half = rates.reduce((n, r) => n + r.w, 0) / 2;
  const raw = rates.sort((a, b) => a.v - b.v).find((r) => (half -= r.w) <= 0)?.v ?? 0;
  if (!(raw > 0)) return null;
  const f = Math.abs(raw - 1) <= 0.005 ? 1 : raw; // 紙だけを替えた絵は、拡大・縮小でぼかさない
  const off = ([now, was]: Pair): number => was - now * f;
  const dx = middle(boxes.flatMap(([l, , r]) => [off(l), off(r)])), dy = middle(boxes.flatMap(([, u, , d]) => [off(u), off(d)]));
  const left = boxes.map(([l, u, r, d]) => Math.max(Math.abs(off(l) - dx), Math.abs(off(r) - dx), Math.abs(off(u) - dy), Math.abs(off(d) - dy)));
  return (whole ? left.filter((v) => v <= long / 2).length >= AGREE_LEAST * left.length : middle(left) <= long) ? { f, dx, dy } : null;
}

// ---- 入れ替える ----------------------------------------------------------------------------------

/** 新しい絵を、入れ替える今の絵の枚数に分ける（腕・脚を 1 枚で描いた絵は、今の関節で切る。左右 1 組の絵は、間のすき間で切る）。絵の id → 新しい絵。 */
function piecesOf(c: RigCharacter, t: RigTemplate, pic: Pic, to: readonly Old[]): [string, Pic][] {
  if (to.length === 1) return [[to[0].a.id, pic]];
  const ids = to.map((e) => e.slot!);
  if (isPair(c, to)) {
    const cut = halvesOf(pic);
    return cut?.left && cut.right ? [cut.left, cut.right].map((h, i): [string, Pic] => [to[i].a.id, { image: h.image, x: h.x, y: h.y }]) : [[to[0].a.id, pic]];
  }
  let k: RigCharacter = { ...c, slots: { [ids[0]]: { variants: [{ ...to[0].a, ...pic }], active: 0 } } };
  for (let i = 1; i < ids.length; i++) {
    const cut = c.joints[ids[i]] ? cutAtJoint(k, t, ids[i - 1], ids[i], c.joints[ids[i]]) : null;
    if (!cut) break;
    k = cut;
  }
  return to.flatMap((e, i): [string, Pic][] => { const v = k.slots[ids[i]]?.variants[0]; return v ? [[e.a.id, { image: v.image, x: v.x, y: v.y }]] : []; });
}

/**
 * 描き直した PSD（given）で、今のキャラクターの絵を入れ替える。合った絵は id を保つので、スキン・動きの「絵の指定」がそのまま効く。
 * replaced・added = 差し替えに使った・足した PSD のレイヤーの数。1 枚も合わない PSD（別の絵）なら、何も変えない。
 */
export function replaceArt(c: RigCharacter, t: RigTemplate, given: RigSource): { character: RigCharacter; replaced: number; added: number; notes: string[] } {
  const { source: sheet, notes: before } = arranged(given, t);
  // 縦横の比が違う紙と、比が同じでも全周を広げた紙: 紙の幅で合わせると絵が関節から外れるので、前の絵に合わせて置く
  const odd = Math.abs((sheet.width / sheet.height) / (c.width / c.height) - 1) > 0.01, plain = sheet.width > 0 ? c.width / sheet.width : 1;
  const fit = paperFit(c, t, sheet, odd ? undefined : plain);
  const f = fit?.f ?? plain;
  const source = fit ? { ...sheet, layers: sheet.layers.map((l) => ({ ...l, x: l.x + Math.round(fit.dx / f), y: l.y + Math.round(fit.dy / f) })) } : sheet;
  const plan = bestPlan(c, t, source, f);
  squeeze(c, source, plan);
  const notes: string[] = [...(given.notes ?? []), ...before];
  const tail = (): string[] => [...(plan.ignored + source.skipped > 0 ? [`${plan.ignored + source.skipped} 枚を読み飛ばしました`] : []), ...blendNote(source)];
  if (plan.swaps.length + plan.adds.length === 0) return { character: c, replaced: 0, added: 0, notes: [...notes, ...tail()] };
  if (odd) notes.push(fit ? PAPER_FIT : PAPER_OFF); else if (fit) notes.push(PAPER_MOVED);

  const fresh = new Map<string, Pic>(); // 今の絵の id → 新しい絵
  const used = new Set<number>(), more = new Set<number>(); // 差し替えた・足した PSD のレイヤーの番号
  const mark = (set: Set<number>, p: Placed): void => { for (const i of p.from ?? [p.index]) set.add(i); };
  const orderOf = new Map<string, number>(); // スロット → PSD の並び（小さいほど手前）。足したパーツの重なり順を決める
  const seen = (slot: string, p: Placed): void => { if (!p.layer.hidden || !orderOf.has(slot)) orderOf.set(slot, p.layer.hidden ? p.index : Math.min(p.index, orderOf.get(slot) ?? Infinity)); };
  for (const { p, to } of plan.swaps) {
    const pic = fitCanvas(p, f, c);
    if (!pic) continue;
    for (const [id, q] of piecesOf(c, t, pic, to)) fresh.set(id, q);
    for (const { slot } of to) if (slot !== null) { seen(slot, p); mark(used, p); }
  }
  const put = (a: Attachment): Attachment => { const q = fresh.get(a.id); return q ? { ...a, ...q } : a; };
  const slots: Record<string, SlotContent> = {};
  for (const [id, s] of Object.entries(c.slots)) slots[id] = s.variants.some((v) => fresh.has(v.id)) ? { ...s, variants: s.variants.map(put) } : s;

  // ---- 足す ----
  let nextId = c.nextId, over = 0;
  const make = (p: Placed, name: string): Attachment | null => { const q = fitCanvas(p, f, c); return q && { id: 'a' + nextId++, name, ...q }; };
  const empty = new Set<string>(), blank = new Set<string>(); // 新しく絵の入ったスロット・そのうち、まだ見えている絵の無い物
  for (const { p, slot, name } of plan.adds) {
    const cur = slots[slot];
    if (cur ? cur.variants.length >= RIG_MAX_VARIANTS : Object.keys(slots).length >= RIG_MAX_SLOTS) { over++; continue; }
    const a = make(p, uniqueName(name, new Set(cur?.variants.map((v) => v.name))));
    if (!a) continue;
    if (!cur) { empty.add(slot); blank.add(slot); }
    const variants = [...cur?.variants ?? [], a], show = blank.has(slot) && !p.layer.hidden;
    slots[slot] = { variants, active: show ? variants.length - 1 : cur?.active ?? 0 };
    if (show) blank.delete(slot);
    seen(slot, p); mark(more, p);
  }
  let next: RigCharacter = { ...c, slots };
  const loose: Attachment[] = c.loose.map(put), names = new Set(c.customSlots.map((s) => s.name));
  const nameOf = (p: Placed): string => cleanName(p.layer.name) || '無題';
  const aside = (list: readonly Placed[]): void => { for (const p of list) { const a = make(p, nameOf(p)); if (a) loose.push(a); } };
  let weak = 0;
  const unread: string[] = [];
  for (const w of plan.own) {
    const all = ownVariants(w, source), list = all.slice(0, RIG_MAX_VARIANTS);
    const r = Object.keys(next.slots).length < RIG_MAX_SLOTS ? addCustomSlot(next, uniqueName(cleanName(w.name) || '無題', names), w.bone) : { character: next, slotId: '' };
    const variants = r.slotId ? labeled(list).flatMap(({ p, name }) => make(p, name) ?? []) : [];
    if (variants.length === 0) { if (!r.slotId) { aside(all); over += all.length; } continue; }
    if (all.length > list.length) { aside(all.slice(list.length)); over += all.length - list.length; }
    next = { ...r.character, customSlots: r.character.customSlots.map((s) => (s.id === r.slotId ? { ...s, group: w.group } : s)), slots: { ...r.character.slots, [r.slotId]: { variants, active: list[0].layer.hidden ? -1 : 0 } } };
    empty.add(r.slotId); seen(r.slotId, list[0]);
    for (const p of list) mark(more, p);
    if (w.guessed) { if (isPlainName(w.name)) weak++; else unread.push(cleanName(w.name) || '無題'); }
  }
  aside(plan.loose);
  next = { ...next, loose, nextId };
  // 足したパーツだけ、PSD の並びから重なり順を決める（今のパーツの順は変えない）。標準のスロットは、描いた順で組んだキャラクターの時だけ
  const drawn = Object.keys(c.z).some((id) => slotDef(c, id)?.custom !== true);
  const place = new Set([...empty].filter((id) => drawn || slotDef(next, id)?.custom === true));
  if (place.size > 0) next = seatOwn(next, t, orderOf, place);

  // ---- 知らせ ----
  let left = 0, stale = 0;
  for (const s of Object.values(c.slots)) for (const v of s.variants) {
    if (fresh.has(v.id)) continue;
    // 色違いの写しは、元と同じ場所・同じ形（recolor.ts）
    const from = s.variants.filter((o) => fresh.has(o.id) && samePic(o, v, false));
    if (from.length === 0) left++; else if (from.some((o) => !samePic(o, fresh.get(o.id)!, true))) stale++;
  }
  if (stale > 0) notes.push(`色違い ${stale} 枚は前の絵です。もう一度作り直してください`);
  if (left > 0) notes.push(`PSD に無かった ${left} 枚は、前の絵のままです`);
  if (weak > 0) notes.push(`名前の無いレイヤー ${weak} 枚は、合う絵が無かったので、近い骨に付けた自分のパーツにしました`);
  if (unread.length > 0) notes.push(`${unreadLabel(unread)}は、合う絵が無かったので、近い骨に付けた自分のパーツにしました`);
  if (plan.loose.length > 0) notes.push(`${plan.loose.length} 枚は名前が合わないので、未割り当てに入れました`);
  if (over > 0) notes.push(`${over} 枚は上限のため足せませんでした`);
  return { character: next, replaced: used.size, added: more.size, notes: [...notes, ...tail()] };
}
