// 左右 1 組で描いた 1 枚（両目・両まゆ・もみあげ・両手など）を、間の縦のすき間で左と右に分ける。
// 契約: docs/assetmaker/pro-contract.md §6.3。取り込み（assign.ts）と、パーツの「左右に分ける」（handler.ts の split-pair）が使う。
import { boneDef, childrenOf, slotDef, slotLabel } from './family.ts';
import { fitJoints } from './fit.ts';
import { blobsOf, cropImage, trimImage } from './layer-image.ts';
import type { Attachment, RigCharacter, RigSourceLayer, RigTemplate, Skin, SlotContent, Vec2 } from './types.ts';

/** 分けた 1 枚。片方の側にしか絵が無ければ、もう片方は null。 */
export interface PairHalves { left: RigSourceLayer | null; right: RigSourceLayer | null }

/**
 * 左右を分ける縦の線（キャンバスの x）。全部の替え絵（開き・閉じ）を合わせて 1 本に決める。
 * すき間は、全体の幅の 4%（2 画素）より広く、両側にそれぞれ全体の 15% 以上の絵がある所。いちばん広い物を選び、
 * 同じくらい広い物が並ぶ時は center に近い方。絵の 1% に満たない点は、すき間をふさぐ物とみなさない。
 */
function pairLine(layers: readonly RigSourceLayer[], center: number): number | null {
  const spans: { x0: number; x1: number; area: number }[] = [];
  for (const l of layers) {
    const blobs = blobsOf(l.image), max = blobs[0]?.area ?? 0;
    for (const b of blobs) if (b.area >= max * 0.01) spans.push({ x0: l.x + b.x0, x1: l.x + b.x1, area: b.area });
  }
  if (spans.length < 2) return null;
  spans.sort((a, b) => a.x0 - b.x0);
  const total = spans.reduce((n, s) => n + s.area, 0);
  const width = spans.reduce((n, s) => Math.max(n, s.x1), -Infinity) - spans[0].x0; // 塊が 20 万個ある絵もある（Math.max へ並べて渡すと例外になる）
  const gaps: { at: number; w: number }[] = [];
  let right = spans[0].x1, left = spans[0].area;
  for (const s of spans.slice(1)) {
    const w = s.x0 - right;
    if (w >= Math.max(2, width * 0.04) && left >= total * 0.15 && total - left >= total * 0.15) gaps.push({ at: Math.round((right + s.x0) / 2), w });
    right = Math.max(right, s.x1);
    left += s.area;
  }
  const widest = Math.max(0, ...gaps.map((g) => g.w));
  const near = gaps.filter((g) => g.w >= widest * 0.6).sort((a, b) => Math.abs(a.at - center) - Math.abs(b.at - center));
  return near[0]?.at ?? null;
}

/** 線 at で切る。片方の絵がもう片方の 10% に満たなければ（はみ出した点だけ）、多い方の側の 1 枚のまま。 */
function cutAt(l: RigSourceLayer, at: number): PairHalves {
  const k = Math.min(l.image.width, Math.max(0, at - l.x)), w = l.image.width, h = l.image.height;
  const n = [0, 0];
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (l.image.data[(y * w + x) * 4 + 3] > 0) n[x < k ? 0 : 1]++;
  if (n[1] < n[0] * 0.1) return { left: l, right: null };
  if (n[0] < n[1] * 0.1) return { left: null, right: l };
  const half = (x: number, width: number): RigSourceLayer => ({ ...l, ...trimImage(cropImage(l.image, { x, y: 0, w: width, h }), l.x + x, l.y)! });
  return { left: half(0, k), right: half(k, w - k) };
}

/** 替え絵ごとに左と右へ分ける。片目だけの替え絵（ウインクなど）は、その側だけに入る。2 つに分かれていなければ null。 */
export function splitPairs(layers: readonly RigSourceLayer[], center: number): PairHalves[] | null {
  const at = pairLine(layers, center);
  if (at === null) return null;
  const out = layers.map((l) => cutAt(l, at));
  return out.some((p) => p.left && p.right) ? out : null;
}

/** 全部の替え絵を同じ線で左と右に分ける。1 枚でも片方しか無ければ null。引数の絵は書き換えない。center = 体の真ん中の x。 */
export function splitPairImage(layers: readonly RigSourceLayer[], center: number): { left: RigSourceLayer; right: RigSourceLayer }[] | null {
  const out = splitPairs(layers, center);
  if (!out) return null;
  const both: { left: RigSourceLayer; right: RigSourceLayer }[] = [];
  for (const { left, right } of out) { if (!left || !right) return null; both.push({ left, right }); }
  return both;
}

/** 左右に分けられない理由（押せない札の title に使う）。分けられそうなら null（絵のすき間は見ない）。 */
export function pairProblem(c: RigCharacter, t: RigTemplate, slotId: string): string | null {
  const def = slotDef(c, slotId), pair = def?.pair ? slotDef(c, def.pair) : null;
  if (!def || !pair) return 'このパーツには、左右の対がありません';
  if (t.view === 'side') return '横向きの素体では、左と右が重なって見えるので分けられません';
  if (!c.slots[slotId]?.variants.length) return '絵が入っていません';
  if (c.slots[pair.id]?.variants.length) return `「${slotLabel(t, pair)}」に、もう絵が入っています。先にそちらを空にしてください`;
  return null;
}

/** スキンの選び（pick・色違いの写し）を、分けた相手のスロットにも写す。to = 元の絵の id → 相手の絵の id。 */
function pairSkin(s: Skin, from: string, pair: string, to: ReadonlyMap<string, string>): Skin {
  const p = s.pick[from];
  if (p === undefined) return s;
  const alts = (s.alts?.[from] ?? []).flatMap((id) => to.get(id) ?? []);
  return { ...s, pick: { ...s.pick, [pair]: p === null ? null : to.get(p) ?? null }, ...(alts.length > 0 ? { alts: { ...s.alts, [pair]: alts } } : {}) };
}

/**
 * スロットの絵（全部のバリエーション）を左と右に分け、空いている対のスロットへ片方を入れる。count = 分けた絵の数。分けられなければ理由の文。
 * 元のスロットの絵は id を保つ（スキン・動きがそのまま効く）。重なり順・変形の設定も写し、2 つの骨の関節だけを合わせ直す。
 */
export function splitPair(c: RigCharacter, t: RigTemplate, slotId: string): { character: RigCharacter; count: number } | string {
  const bad = pairProblem(c, t, slotId);
  if (bad) return bad;
  const def = slotDef(c, slotId)!, pair = slotDef(c, def.pair!)!, from = c.slots[slotId];
  const parent = c.joints[boneDef(def.bone)?.parent ?? 'root'];
  const cut = splitPairs(from.variants.map((v) => ({ name: v.name, path: [], image: v.image, x: v.x, y: v.y, hidden: false })), parent?.x ?? c.width / 2);
  if (!cut) return '絵が左と右の 2 つに分かれていません（間にすき間のある絵だけ分けられます）';
  const mine: Attachment[] = [], theirs: Attachment[] = [];
  const to = new Map<string, string>();
  let nextId = c.nextId, count = 0;
  from.variants.forEach((v, i) => {
    const own = def.side === 'L' ? cut[i].left : cut[i].right, other = def.side === 'L' ? cut[i].right : cut[i].left;
    if (own && other) count++;
    if (own) mine.push({ id: v.id, name: v.name, image: own.image, x: own.x, y: own.y });
    if (other) { const id = own ? 'a' + nextId++ : v.id; theirs.push({ id, name: v.name, image: other.image, x: other.x, y: other.y }); to.set(v.id, id); }
  });
  const shown = from.variants[from.active]?.id;
  /** 出している絵の片割れを出す（出していなければ -1。片目だけの替え絵を出していた時は、もう片方は何も出さない = 見た目が変わらない）。 */
  const pickActive = (list: readonly Attachment[], id: string | undefined): SlotContent => ({ variants: list, active: id === undefined ? -1 : list.findIndex((v) => v.id === id) });
  const ids = new Set(mine.map((v) => v.id));
  const skins = c.skins.map((s) => pairSkin(s, slotId, pair.id, to)).map((s) => {
    const p = s.pick[slotId]; // 片目だけの替え絵が相手へ移った物
    return typeof p === 'string' && to.get(p) === p && !ids.has(p) ? { ...s, pick: { ...s.pick, [slotId]: null } } : s;
  });
  const z = c.z[slotId] !== undefined ? { ...c.z, [pair.id]: c.z[slotId] + (def.side === 'L' ? 0.001 : -0.001) } : c.z;
  const deform = c.deform?.slots[slotId] ? { ...c.deform, slots: { ...c.deform.slots, [pair.id]: c.deform.slots[slotId] } } : c.deform;
  let next: RigCharacter = {
    ...c, skins, z, nextId, ...(deform ? { deform } : {}),
    slots: { ...c.slots, [slotId]: pickActive(mine, shown), [pair.id]: pickActive(theirs, shown === undefined ? undefined : to.get(shown)) },
  };
  if (def.bone !== pair.bone) {
    // 分けた 2 つの骨と、その先の絵の無い骨だけを合わせ直す（ほかの関節は、利用者が直した位置のまま）
    const art = new Set(Object.entries(next.slots).filter(([, s]) => s.variants.length > 0).map(([id]) => slotDef(next, id)?.bone));
    const fit = fitJoints(next, t), joints: Record<string, Vec2> = { ...next.joints };
    const take = (bone: string): void => { if (fit[bone]) joints[bone] = fit[bone]; for (const k of childrenOf(bone)) if (!art.has(k)) take(k); };
    take(def.bone); take(pair.bone);
    next = { ...next, joints };
  }
  return { character: next, count };
}
