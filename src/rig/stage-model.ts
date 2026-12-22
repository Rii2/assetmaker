// ステージ（中央）の純粋な部分。DOM を触らない（Node で試験する）。仕様は p9-ui-spec.md §2。
import { boneDef } from './family.ts';
import { applyMat, invert, normDeg } from './math.ts';
import { meshBounds, meshRestPoint } from './deform/mesh.ts';
import { grabKind } from './pose-edit.ts';
import { KEY_SNAP } from './pose-types.ts';
import type { JointLimits, SnapMotionTimeFn } from './pose-types.ts';
import type { DrawItem, FramePose, Mat, Rect, RigAnimation, RigCharacter, RigTemplate, Vec2 } from './types.ts';

export const ZOOM_MIN = 0.1;
export const ZOOM_MAX = 8;
export const FIT_MARGIN = 32;
/** 繰り返さない動きが終わってから、最初へ戻るまでの間（秒）。 */
export const HOLD_SECONDS = 0.6;
/** 関節の見た目と当たり（画面の画素）。 */
export const JOINT_R = 6;
export const JOINT_R_SELECTED = 8;
export const JOINT_HIT_R = 12;
/** 絵のクリックで「当たり」とみなす α（これより大きい）。 */
export const SLOT_HIT_ALPHA = 16;
/** 矢印キーで動かす量（画素）。 */
export const NUDGE = 1;
export const NUDGE_SHIFT = 10;
/** 矢印キーの操作が止まってから 1 手として積むまで（ミリ秒）。 */
export const NUDGE_COMMIT_MS = 600;

/** 画面の座標 = 絵の座標 × zoom + (ox, oy)（CSS 画素）。 */
export interface ViewXform { zoom: number; ox: number; oy: number }

const finite = (n: number): boolean => Number.isFinite(n);
export const clampZoom = (z: number): number => (finite(z) ? Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, z)) : 1);

/** 外接（cw × ch）が、上下左右に margin の余白を残して収まる倍率（10〜800% の内）。 */
export function fitZoom(cw: number, ch: number, vw: number, vh: number, margin = FIT_MARGIN): number {
  if (!(cw > 0) || !(ch > 0) || !(vw > 0) || !(vh > 0)) return 1;
  // 余白を取れないほど小さい窓では、余白を縮めて 1 画素は残す
  const m = Math.min(margin, Math.max(0, Math.min(vw, vh) / 2 - 1));
  return clampZoom(Math.min((vw - 2 * m) / cw, (vh - 2 * m) / ch));
}

/** 全体が収まる倍率で、窓の真ん中に置く。 */
export function fitView(cw: number, ch: number, vw: number, vh: number, margin = FIT_MARGIN): ViewXform {
  const zoom = fitZoom(cw, ch, vw, vh, margin);
  return { zoom, ox: (vw - cw * zoom) / 2, oy: (vh - ch * zoom) / 2 };
}

/** (px, py)（画面の座標）の下の絵の点を動かさずに、倍率を newZoom にする。 */
export function zoomAt(v: ViewXform, newZoom: number, px: number, py: number): ViewXform {
  const zoom = clampZoom(newZoom);
  const wx = (px - v.ox) / v.zoom;
  const wy = (py - v.oy) / v.zoom;
  return { zoom, ox: px - wx * zoom, oy: py - wy * zoom };
}

export const zoomBy = (v: ViewXform, factor: number, px: number, py: number): ViewXform => zoomAt(v, v.zoom * factor, px, py);

/** ホイールの 1 目盛り（deltaY）→ 倍率の掛け率。上へ回す（負）= 拡大。deltaMode 1 = 行・2 = ページ。 */
export function wheelFactor(deltaY: number, deltaMode = 0): number {
  const d = deltaMode === 1 ? deltaY * 16 : deltaMode === 2 ? deltaY * 400 : deltaY;
  return Math.exp(-Math.max(-600, Math.min(600, d)) * 0.0015);
}

export const toWorld = (v: ViewXform, sx: number, sy: number): Vec2 => ({ x: (sx - v.ox) / v.zoom, y: (sy - v.oy) / v.zoom });
export const toScreen = (v: ViewXform, wx: number, wy: number): Vec2 => ({ x: wx * v.zoom + v.ox, y: wy * v.zoom + v.oy });
export const zoomPercent = (z: number): string => `${Math.round(clampZoom(z) * 100)}%`;
/** 2 倍以上は画素をにじませない。 */
export const smoothAt = (zoom: number): boolean => zoom < 2;

/** キャンバスの外へ出さない（setJoint と同じ範囲）。 */
export function clampToCanvas(p: Vec2, w: number, h: number): Vec2 {
  return { x: Math.min(Math.max(finite(p.x) ? p.x : 0, 0), w), y: Math.min(Math.max(finite(p.y) ? p.y : 0, 0), h) };
}

// ---- 時刻 ----------------------------------------------------------------------------------

export interface Clock { t: number; /** 終わって止まっている残り（秒）。0 = 動いている。 */ hold: number }

/** 最後に作った姿勢と、その元（時刻・動きの id・動きの中身）。 */
export interface LastPose { pose: FramePose | null; t: number; animId: string | null; anim: RigAnimation | null }
/** 止まっている間、同じ姿勢を使い回せるか。動きの中身が変わった（元に戻す・やり直す）ときは、時刻と id が同じでも作り直す。 */
export function canReusePose(last: LastPose | null, dt: number, t: number, animId: string | null, anim: RigAnimation | null): last is LastPose {
  return dt <= 0 && last !== null && last.t === t && last.animId === animId && last.anim === anim;
}

/**
 * 時刻を dt 秒（速さを掛けた後）進める。
 * dur <= 0（動きなし）= 経つだけ・繰り返す = duration で折り返す・繰り返さない = 終わりで HOLD_SECONDS 止まって 0 から。
 */
export function advanceClock(c: Clock, dt: number, dur: number, loop: boolean): Clock {
  let step = finite(dt) && dt > 0 ? dt : 0;
  if (!(dur > 0)) return { t: c.t + step, hold: 0 };
  if (loop) { if (step === 0) return { t: c.t, hold: 0 }; const t = c.t + step; return { t: t >= dur ? t % dur : t, hold: 0 }; }
  let t = c.t;
  let hold = c.hold;
  // 1 回の dt が長くても、止まりと戻りを順に消化する
  for (let guard = 0; guard < 8 && step > 0; guard++) {
    if (hold > 0) {
      if (step < hold) { hold -= step; step = 0; } else { step -= hold; hold = 0; t = 0; }
    } else if (t + step >= dur) {
      step -= dur - t;
      t = dur;
      hold = HOLD_SECONDS;
    } else { t += step; step = 0; }
  }
  return { t, hold };
}

/** 「0.42 / 1.00 秒」。長さが無い（動きなし）ときは「動きなし」。 */
export function timeText(t: number, dur: number): string {
  if (!(dur > 0)) return '動きなし';
  const c = Math.min(Math.max(finite(t) ? t : 0, 0), dur);
  return `${c.toFixed(2)} / ${dur.toFixed(2)} 秒`;
}

// ---- 左上の 1 行 ---------------------------------------------------------------------------

/** 絵のあるスロットの数。 */
export function partCount(c: RigCharacter): number {
  let n = 0;
  for (const content of Object.values(c.slots)) if (content && content.variants.length > 0) n++;
  return n;
}
/** 「正面の標準・パーツ 18・スキン 2」（スキンが 0 なら省く）。 */
export function infoText(t: Pick<RigTemplate, 'name'>, c: RigCharacter): string {
  const parts = [t.name, `パーツ ${partCount(c)}`];
  if (c.skins.length > 0) parts.push(`スキン ${c.skins.length}`);
  return parts.join('・');
}

// ---- 当たり --------------------------------------------------------------------------------

/** 画面の点 (sx, sy) に最も近い関節（当たりは画面で半径 hit 画素）。ids の中だけ。 */
export function hitJoint(positions: Readonly<Record<string, Vec2>>, ids: Iterable<string>, v: ViewXform, sx: number, sy: number, hit = JOINT_HIT_R): string | null {
  let best: string | null = null;
  let bestD = hit * hit;
  for (const id of ids) {
    const p = positions[id];
    if (!p) continue;
    const q = toScreen(v, p.x, p.y);
    const d = (q.x - sx) ** 2 + (q.y - sy) ** 2;
    if (d <= bestD) { bestD = d; best = id; }
  }
  return best;
}

/** 絵の点 w（絵の座標）が item の絵の α > SLOT_HIT_ALPHA の画素に当たるか。 */
export function itemHitsPoint(item: DrawItem, w: Vec2): boolean {
  const a = item.attachment;
  const p = item.mesh ? meshRestPoint(item.mesh, w.x, w.y) : applyMat(invert(item.m as Mat), w);
  if (!p) return false;
  const x = Math.floor(p.x - a.x);
  const y = Math.floor(p.y - a.y);
  const { width, height, data } = a.image;
  if (x < 0 || y < 0 || x >= width || y >= height) return false;
  return data[(y * width + x) * 4 + 3] > SLOT_HIT_ALPHA;
}

/** 手前（items の後ろ）から探して、最初に当たったスロットの id。無ければ null。 */
export function hitSlot(items: readonly DrawItem[], w: Vec2): string | null {
  for (let i = items.length - 1; i >= 0; i--) if (itemHitsPoint(items[i], w)) return items[i].slot;
  return null;
}

/** 動かした後の絵の外接（四隅を動かして囲む。整数に広げない）。 */
export function itemBox(item: DrawItem): Rect {
  const a = item.attachment;
  const mb = item.mesh ? meshBounds(item.mesh) : null;
  if (mb) return { x: mb[0], y: mb[1], w: mb[2] - mb[0], h: mb[3] - mb[1] };
  const w = a.image.width;
  const h = a.image.height;
  const pts = [applyMat(item.m as Mat, { x: a.x, y: a.y }), applyMat(item.m as Mat, { x: a.x + w, y: a.y }),
    applyMat(item.m as Mat, { x: a.x, y: a.y + h }), applyMat(item.m as Mat, { x: a.x + w, y: a.y + h })];
  const xs = pts.map((p) => p.x);
  const ys = pts.map((p) => p.y);
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
}

/** ] = 次・[ = 前の関節（order は骨の親子順で絵のある骨だけ）。最後の次は最初・最初の前は最後。選んでいなければ ] は最初・[ は最後。 */
export function stepBone(order: readonly string[], cur: string | null, dir: 1 | -1): string | null {
  if (order.length === 0) return null;
  const i = cur === null ? -1 : order.indexOf(cur);
  if (i < 0) return dir === 1 ? order[0] : order[order.length - 1];
  return order[(i + dir + order.length) % order.length];
}

/** 矢印キー → 動かす量（画素）。矢印でなければ null。 */
export function nudgeDelta(key: string, shift: boolean): Vec2 | null {
  const n = shift ? NUDGE_SHIFT : NUDGE;
  switch (key) {
    case 'ArrowLeft': return { x: -n, y: 0 };
    case 'ArrowRight': return { x: n, y: 0 };
    case 'ArrowUp': return { x: 0, y: -n };
    case 'ArrowDown': return { x: 0, y: n };
    default: return null;
  }
}


// ---- スタジオ（ポーズ操作・docs/assetmaker/studio-contract.md §3）--------------------------------

/** 回す取っ手: 関節から骨の向きへ画面で何画素先か・見た目の半径・当たりの半径。 */
export const HANDLE_LEN = 36;
export const HANDLE_R = 6;
export const HANDLE_HIT_R = 11;
/** 可動域の端に「当たっている」とみなす幅（度）。 */
export const LIMIT_EDGE_DEG = 0.5;
/** オニオン（前後のキーの姿勢）の不透明度。 */
export const ONION_ALPHA = 0.25;
/** 矢印キーで回す量（度）。 */
export const ROT_STEP = 1;
export const ROT_STEP_SHIFT = 5;
/** ピンを留められる関節（手先・足先）。 */
export const PINNABLE: readonly string[] = ['handL', 'handR', 'footL', 'footR'];

/** スタジオの時刻: KEY_SNAP（1/24 秒）の格子に吸着して 0〜dur に収める。 */
export function snapTime(t: number, dur: number): number {
  const n = Math.round(1 / KEY_SNAP);
  const s = Math.round((finite(t) ? t : 0) * n) / n;
  return Math.min(Math.max(0, finite(dur) ? dur : 0), Math.max(0, s));
}

/** スタジオの時刻: 約束どおり snap（格子・キーの時刻・0・長さ）で吸着し、0〜長さに収める。 */
export function snapStudioTime(anim: RigAnimation | null, t: number, snap: SnapMotionTimeFn): number {
  const dur = anim && finite(anim.duration) ? Math.max(0, anim.duration) : 0;
  const s = snap(anim, finite(t) ? t : 0);
  return Math.min(dur, Math.max(0, finite(s) ? s : 0));
}

/** キー判定に要る最小の形（Element でなくてもよい）。 */
export interface KeyNode { contains(other: unknown): boolean; closest?(selector: string): unknown }
/**
 * スタジオのキー（←→・K・P・[ ]）を取ってよい target か。
 * body・ステージの中（canvas と wrap。timelineHost の中は除く）だけ true。タイムライン・メニュー・右の欄は false。
 */
export function studioKeyTarget(target: KeyNode | null, env: { body: KeyNode; wrap: KeyNode; timelineHost: KeyNode }): boolean {
  if (target === null || target === env.body) return true;
  if (env.timelineHost.contains(target)) return false;
  if (typeof target.closest === 'function' && target.closest('.ra-menu, [role="menu"], .tl')) return false;
  return env.wrap.contains(target);
}

/** スタジオの時刻スライダーのキー: ←→ = 1/24 秒（Shift で 1 秒）・Home = 0・End = 長さ。ほかのキーは null。結果は 0〜dur に収める（吸着は呼ぶ側）。 */
export function sliderKeyTime(key: string, shift: boolean, t: number, dur: number): number | null {
  const d = Math.max(0, finite(dur) ? dur : 0);
  const cur = finite(t) ? t : 0;
  const step = shift ? 1 : KEY_SNAP;
  let next: number;
  if (key === 'ArrowRight' || key === 'ArrowUp') next = cur + step;
  else if (key === 'ArrowLeft' || key === 'ArrowDown') next = cur - step;
  else if (key === 'Home') next = 0;
  else if (key === 'End') next = d;
  else return null;
  return Math.min(d, Math.max(0, next));
}

/**
 * 溜めた矢印の回転（保留の 1 手）を、このキーの前に積むべきか。
 * 修飾キーだけ・Esc（保留を取り消す）・ステージが自分で受ける ←→ は積まない。それ以外のキー（Tab・Delete・Enter・文字…）は先に積む。
 */
export function keyFlushesRot(key: string, stageTakesArrow: boolean): boolean {
  if (key === 'Shift' || key === 'Control' || key === 'Alt' || key === 'Meta' || key === 'Escape') return false;
  if (stageTakesArrow && (key === 'ArrowLeft' || key === 'ArrowRight')) return false;
  return true;
}

/** 関節を引く間の PoseEditOptions.prev の受け渡し: 1 回目の move は渡さず（undefined）、2 回目からは前の move の戻り値。ドラッグごとに捨てる。 */
export interface PrevTracker { get(): FramePose | undefined; set(p: FramePose): void; reset(): void }
export function createPrevTracker(): PrevTracker {
  let last: FramePose | undefined;
  return { get: () => last, set: (p) => { last = p; }, reset: () => { last = undefined; } };
}

/** 取っ手を回している間の角度の積み上げ: 前の点 from → 今の点 to の小さな差（±180）を acc に足す。巻き戻さない。 */
export function accumulateRotation(acc: number, pivot: Vec2, from: Vec2, to: Vec2): number {
  return acc + rotationDelta(pivot, from, to);
}

/** 回せる骨 = root と目・眉・口を除く全部。 */
export function isRotatable(id: string): boolean {
  return id !== 'root' && !/^(eye|brow)[LR]$/.test(id) && id !== 'mouth' && boneDef(id) !== null;
}

/** スタジオで [ ] が回る骨: 親子順で、絵のある骨のうち、掴めるか回せる物。 */
export function studioBoneOrder(order: readonly string[], used: ReadonlySet<string>): string[] {
  return order.filter((b) => used.has(b) && (grabKind(b) !== 'none' || isRotatable(b)));
}

/** ピンの切り替え（手先・足先だけ。そうでなければ今の並びのまま）。新しい配列を返す。 */
export function togglePin(pins: readonly string[], bone: string): string[] {
  if (!PINNABLE.includes(bone)) return [...pins];
  return pins.includes(bone) ? pins.filter((p) => p !== bone) : [...pins, bone];
}

/**
 * 回す取っ手の位置（画面の座標）。from = 関節・toward = 向きの目印（子の関節。子が無ければ親の関節から関節への向きの先）。
 * 向きが決まらない（同じ点・null）ときは真上。
 */
export function handlePoint(from: Vec2, toward: Vec2 | null, len = HANDLE_LEN): Vec2 {
  let dx = 0;
  let dy = -1;
  if (toward) {
    const d = Math.hypot(toward.x - from.x, toward.y - from.y);
    if (d > 1e-9) { dx = (toward.x - from.x) / d; dy = (toward.y - from.y) / d; }
  }
  return { x: from.x + dx * len, y: from.y + dy * len };
}

/** pivot のまわりを from → to へ回したときの角度（度・画面で時計回りが正・-180〜180）。どちらかが pivot と同じ点なら 0。 */
export function rotationDelta(pivot: Vec2, from: Vec2, to: Vec2): number {
  const ax = from.x - pivot.x; const ay = from.y - pivot.y;
  const bx = to.x - pivot.x; const by = to.y - pivot.y;
  if (Math.hypot(ax, ay) < 1e-9 || Math.hypot(bx, by) < 1e-9) return 0;
  return normDeg((Math.atan2(by, bx) - Math.atan2(ay, ax)) * 180 / Math.PI);
}

/** 矢印キー → 回す量（度）。← = -1・→ = +1（Shift で 5 倍）。それ以外は null。 */
export function rotStep(key: string, shift: boolean): number | null {
  const n = shift ? ROT_STEP_SHIFT : ROT_STEP;
  if (key === 'ArrowLeft') return -n;
  if (key === 'ArrowRight') return n;
  return null;
}

export interface LimitHit { bone: string; edge: 'lo' | 'hi' }
/** bones のうち、rot が可動域の端（eps 度以内）にある物。limits が null（可動域を外している）なら空。 */
export function limitHits(pose: FramePose, limits: JointLimits | null, bones: readonly string[], eps = LIMIT_EDGE_DEG): LimitHit[] {
  if (!limits) return [];
  const out: LimitHit[] = [];
  for (const bone of bones) {
    const l = limits[bone];
    if (!l) continue;
    const rot = pose.bones[bone]?.rot ?? 0;
    if (Math.abs(rot - l[0]) <= eps) out.push({ bone, edge: 'lo' });
    else if (Math.abs(rot - l[1]) <= eps) out.push({ bone, edge: 'hi' });
  }
  return out;
}

/** t の直前・直後のキーの時刻（times は昇順でなくてもよい。t と同じ時刻は含めない）。 */
export function onionTimes(times: readonly number[], t: number): { prev: number | null; next: number | null } {
  let prev: number | null = null;
  let next: number | null = null;
  for (const k of times) {
    if (k < t - 1e-6) { if (prev === null || k > prev) prev = k; }
    else if (k > t + 1e-6) { if (next === null || k < next) next = k; }
  }
  return { prev, next };
}
