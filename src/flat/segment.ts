// 線画 → 面分け。線のすき間から漏れない塗り分け。DOM なし。
//
// 考え方は LineFiller（hepesu・MIT License・THIRD_PARTY_NOTICES.md）の trapped-ball fill から借りた:
//   すき間を通れない大きさのボールで塗る → 残りを塗る → 小さい面を、いちばん長く接する隣へまとめる → 線の下まで色を広げる。
// 元はボールの半径を段で変えて形態演算と塗りつぶしをくり返す（OpenCV）。ここでは「いちばん近い線までの距離」を 1 回だけ計算し、
// 広い所から順に水を入れていく形に書き直した。2 つの広い所が「すき間より細いくびれ」で出会ったときだけ、そこで止める。
// 角や毛先のように細くなっていくだけの所は、くびれが無いので元の面に残る。
import { distanceSq } from '../core/lineart.ts';
import { MAX_REGIONS, autoGap, autoSmall, type Fence, type FlatOptions, type Labels, type LineSheet, type Region, type Segmentation } from './types.ts';

/** くびれとみなす比: 両側の広さ（半径）が、くびれの広さのこの倍より大きい。 */
const NECK_RATIO = 1.5;
/** 同じく差（画素）。1〜2 画素のでこぼこで面を割らない。 */
const NECK_STEP = 1.5;
const STEPS = 16; // 距離を 1/16 画素ごとの段に分けて、広い順に並べる

/** 「区切る」の筆を壁に足す（丸い筆）。 */
export function drawFences(wall: Uint8Array, w: number, h: number, fences: readonly Fence[]): void {
  for (const f of fences) {
    const r = Math.max(0.8, f.radius); const p = f.points;
    const seg = (ax: number, ay: number, bx: number, by: number): void => {
      const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy;
      for (let y = Math.max(0, Math.floor(Math.min(ay, by) - r)); y <= Math.min(h - 1, Math.ceil(Math.max(ay, by) + r)); y++) {
        for (let x = Math.max(0, Math.floor(Math.min(ax, bx) - r)); x <= Math.min(w - 1, Math.ceil(Math.max(ax, bx) + r)); x++) {
          const px = x + 0.5 - ax, py = y + 0.5 - ay; const t = l2 > 0 ? Math.min(1, Math.max(0, (px * dx + py * dy) / l2)) : 0;
          if ((px - dx * t) ** 2 + (py - dy * t) ** 2 <= r * r) wall[y * w + x] = 1;
        }
      }
    };
    if (p.length === 2) seg(p[0], p[1], p[0], p[1]);
    for (let i = 0; i + 3 < p.length; i += 2) seg(p[i], p[i + 1], p[i + 2], p[i + 3]);
  }
}

export function segment(sheet: LineSheet, o: FlatOptions, fences: readonly Fence[] = [], onStage?: (done: number) => void): Segmentation {
  const { width: w, height: h } = sheet.line; const n = w * h;
  const gap = o.gap === 'auto' ? autoGap(w, h) : Math.max(0, o.gap);
  const small = o.small === 'auto' ? autoSmall(w, h) : Math.max(0, o.small);
  if (n === 0) return { width: w, height: h, labels: new Uint16Array(0), regions: [], resolved: { gap, small } };

  // 1. 壁（線・区切り・絵の外）と、いちばん近い壁までの距離。絵の端も壁とみなす
  const wall = new Uint8Array(n); const th = Math.max(1, Math.min(255, Math.round(o.ink * 255)));
  for (let i = 0; i < n; i++) if (sheet.ink[i] >= th || sheet.outside?.[i]) wall[i] = 1;
  drawFences(wall, w, h, fences);
  const dist = distanceSq(wall, w, h); // 平方のまま受け取り、すぐ平方根にする（ここから先は画素の距離）
  for (let y = 0; y < h; y++) { const ey = Math.min(y, h - 1 - y) + 1; for (let x = 0; x < w; x++) { const i = y * w + x; dist[i] = Math.min(Math.sqrt(dist[i]), ey, x + 1, w - x); } }
  onStage?.(0.35);

  // 2. すき間より広い所は、つながっている分を 1 つの面にする
  const g = gap / 2 + 0.5; // 幅 gap のすき間のまん中から、壁の画素の中心までの距離
  const lab = new Int32Array(n); const stack = new Int32Array(n);
  let parent = new Int32Array(1024); let peak = new Float32Array(1024); let size = new Float64Array(1024); let count = 0;
  const born = (pk: number): number => {
    if (++count >= parent.length) {
      const grow = <T extends Int32Array | Float32Array | Float64Array>(a: T, b: T): T => { b.set(a as never); return b; };
      parent = grow(parent, new Int32Array(count * 2)); peak = grow(peak, new Float32Array(count * 2)); size = grow(size, new Float64Array(count * 2));
    }
    parent[count] = count; peak[count] = pk; return count;
  };
  const find = (a: number): number => { while (parent[a] !== a) { parent[a] = parent[parent[a]]; a = parent[a]; } return a; };
  const bins = Math.ceil(g * STEPS) + 1; const start = new Int32Array(bins + 1);
  const bin = (v: number): number => bins - 1 - Math.min(bins - 1, Math.floor(v * STEPS)); // 広い所が先
  for (let i = 0; i < n; i++) {
    if (wall[i] || lab[i]) continue;
    if (dist[i] <= g) { start[bin(dist[i]) + 1]++; continue; }
    const id = born(0); let sp = 0; let pk = 0; stack[sp++] = i; lab[i] = id;
    while (sp > 0) {
      const p = stack[--sp]; const x = p % w; if (dist[p] > pk) pk = dist[p];
      if (x > 0 && !lab[p - 1] && dist[p - 1] > g && !wall[p - 1]) { lab[p - 1] = id; stack[sp++] = p - 1; }
      if (x < w - 1 && !lab[p + 1] && dist[p + 1] > g && !wall[p + 1]) { lab[p + 1] = id; stack[sp++] = p + 1; }
      if (p >= w && !lab[p - w] && dist[p - w] > g && !wall[p - w]) { lab[p - w] = id; stack[sp++] = p - w; }
      if (p < n - w && !lab[p + w] && dist[p + w] > g && !wall[p + w]) { lab[p + w] = id; stack[sp++] = p + w; }
    }
    peak[id] = pk;
  }
  // 3. 残りを広い順に。出会った 2 つが、くびれでなければ 1 つにする
  for (let b = 0; b < bins; b++) start[b + 1] += start[b];
  const order = new Int32Array(start[bins]); const at = start.slice();
  for (let i = 0; i < n; i++) if (!wall[i] && !lab[i]) order[at[bin(dist[i])]++] = i;
  const near = [0, 0, 0, 0]; const seam = new Uint8Array(n); const gaps: number[] = []; // gaps = [画素, 面, 面] の並び
  for (const p of order) {
    const x = p % w; const s = dist[p]; let m = 0;
    const see = (q: number): void => { if (lab[q]) { const r = find(lab[q]); for (let k = 0; k < m; k++) if (near[k] === r) return; near[m++] = r; } };
    if (x > 0) see(p - 1); if (x < w - 1) see(p + 1); if (p >= w) see(p - w); if (p < n - w) see(p + w);
    if (m === 0) { lab[p] = born(s); continue; }
    let best = near[0]; for (let k = 1; k < m; k++) if (peak[near[k]] > peak[best]) best = near[k];
    const neck = Math.max(s * NECK_RATIO, s + NECK_STEP);
    let other = 0;
    for (let k = 0; k < m; k++) { const r = near[k]; if (r === best) continue; if (peak[r] < neck) parent[r] = best; else other = r; }
    lab[p] = best;
    if (!other) continue;
    // 広い順に来るので、1 本の分かれ目で最初に来るのが、くびれのいちばん広い所 = すき間のまん中
    let known = false; for (let dy = -1; dy <= 1 && !known; dy++) for (let dx = -1; dx <= 1; dx++) { const q = p + dy * w + dx; if (q >= 0 && q < n && seam[q]) { known = true; break; } }
    seam[p] = 1; if (!known) gaps.push(p, best, other);
  }
  onStage?.(0.6);

  // 4. 面をまとめる。小さい面は、じかに接している隣のうち、いちばん長く接する所へ。線に囲まれた点ほどの面は消す（線の下と同じ扱い）
  for (let i = 0; i < n; i++) if (lab[i]) { lab[i] = find(lab[i]); size[lab[i]]++; }
  let alive = 0; for (let k = 1; k <= count; k++) if (parent[k] === k) alive++;
  const minSide = mergeSmall(lab, w, h, { parent, size, find, count, alive }, small);
  for (let i = 0; i < n; i++) if (lab[i]) { const r = find(lab[i]); lab[i] = size[r] < 0 ? 0 : r; }
  const ends: number[] = []; for (let k = 0; k < gaps.length; k += 3) if (find(gaps[k + 1]) !== find(gaps[k + 2])) ends.push(gaps[k]);
  straighten(lab, wall, dist, w, h, ends, count, stack);
  onStage?.(0.75);

  // 5. 線の下まで色を広げる（近い面から 1 画素ずつ）。絵の外へは広げない
  const seedAt = new Int32Array(count + 1).fill(-1);
  for (let i = 0; i < n; i++) { const l = lab[i]; if (l && (seedAt[l] < 0 || dist[i] > dist[seedAt[l]])) seedAt[l] = i; }
  let head = 0; let tail = 0; const queue = stack;
  for (let i = 0; i < n; i++) {
    if (!lab[i]) continue; const x = i % w;
    if ((x > 0 && !lab[i - 1]) || (x < w - 1 && !lab[i + 1]) || (i >= w && !lab[i - w]) || (i < n - w && !lab[i + w])) queue[tail++] = i;
  }
  const out = sheet.outside;
  while (head < tail) {
    const p = queue[head++]; const x = p % w; const l = lab[p];
    if (x > 0 && !lab[p - 1] && !out?.[p - 1]) { lab[p - 1] = l; queue[tail++] = p - 1; }
    if (x < w - 1 && !lab[p + 1] && !out?.[p + 1]) { lab[p + 1] = l; queue[tail++] = p + 1; }
    if (p >= w && !lab[p - w] && !out?.[p - w]) { lab[p - w] = l; queue[tail++] = p - w; }
    if (p < n - w && !lab[p + w] && !out?.[p + w]) { lab[p + w] = l; queue[tail++] = p + w; }
  }
  onStage?.(0.9);

  // 6. 広い順に番号を振り直す
  const area = new Float64Array(count + 1); const box = new Int32Array((count + 1) * 4);
  for (let l = 0; l <= count; l++) { box[l * 4] = w; box[l * 4 + 1] = h; }
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const l = lab[y * w + x]; if (!l) continue; const b = l * 4; area[l]++;
    if (x < box[b]) box[b] = x; if (y < box[b + 1]) box[b + 1] = y; if (x >= box[b + 2]) box[b + 2] = x + 1; if (y >= box[b + 3]) box[b + 3] = y + 1;
  }
  const ids: number[] = []; for (let l = 1; l <= count; l++) if (area[l] > 0) ids.push(l);
  ids.sort((a, b) => area[b] - area[a] || a - b);
  const to = new Uint16Array(count + 1); ids.forEach((l, k) => { to[l] = k + 1; });
  const labels: Labels = new Uint16Array(n); for (let i = 0; i < n; i++) labels[i] = to[lab[i]];
  const corners = new Set([labels[0], labels[w - 1], labels[n - w], labels[n - 1]]);
  const regions = ids.map((l, k): Region => ({ area: area[l], x0: box[l * 4], y0: box[l * 4 + 1], x1: box[l * 4 + 2], y1: box[l * 4 + 3], cx: seedAt[l] % w, cy: Math.floor(seedAt[l] / w), corner: corners.has(k + 1) }));
  return { width: w, height: h, labels, regions, resolved: { gap, small: minSide } };
}

/**
 * すき間の分かれ目を、線の端から端へのまっすぐな線に直す。
 * すき間のまん中から両側のいちばん近い線を探して仮の線で結び、仮の線で仕切った区画ごとに、よその面のはみ出しを区画の主の面へ入れる。
 */
function straighten(lab: Int32Array, wall: Uint8Array, dist: Float32Array, w: number, h: number, ends: readonly number[], count: number, stack: Int32Array): void {
  if (ends.length === 0) return;
  const n = w * h; const shut = new Uint8Array(n);
  for (const p of ends) {
    const x = p % w; const y = (p - x) / w; const reach = Math.ceil(dist[p] * 2 + 3); const solid = (u: number, v: number): boolean => u < 0 || v < 0 || u >= w || v >= h || wall[v * w + u] === 1;
    let ax = 0; let ay = 0; let a = Infinity; const hits: number[] = [];
    for (let dy = -reach; dy <= reach; dy++) for (let dx = -reach; dx <= reach; dx++) { const d = dx * dx + dy * dy; if (d === 0 || d > reach * reach || !solid(x + dx, y + dy)) continue; hits.push(dx, dy); if (d < a) { a = d; ax = dx; ay = dy; } }
    let bx = 0; let by = 0; let b = Infinity;
    for (let k = 0; k < hits.length; k += 2) { const dx = hits[k]; const dy = hits[k + 1]; const d = dx * dx + dy * dy; if (d < b && dx * ax + dy * ay < -0.3 * Math.sqrt(d * a)) { b = d; bx = dx; by = dy; } }
    if (b === Infinity) continue;
    // 上下左右でつながる線（斜めにすり抜けない）
    let u = x + ax; let v = y + ay; const ex = x + bx; const ey = y + by; const sx = Math.sign(ex - u); const sy = Math.sign(ey - v); const lx = Math.abs(ex - u); const ly = Math.abs(ey - v); let ix = 0; let iy = 0;
    for (;;) { if (u >= 0 && v >= 0 && u < w && v < h) shut[v * w + u] = 1; if (ix >= lx && iy >= ly) break; if (iy >= ly || (ix < lx && (ix + 0.5) * ly < (iy + 0.5) * lx)) { u += sx; ix++; } else { v += sy; iy++; } }
  }
  const total = new Float64Array(count + 1); for (let i = 0; i < n; i++) if (lab[i]) { if (shut[i]) lab[i] = 0; else total[lab[i]]++; }
  // 区画ごとに、面積の半分より多くがここにある面を「主」とする。主でない面の画素は、近い主の面に入れる
  const seen = new Uint8Array(n); const share = new Map<number, number>();
  for (let st = 0; st < n; st++) {
    if (seen[st] || !lab[st]) continue;
    share.clear(); let end = 0; let head = 0; stack[end++] = st; seen[st] = 1;
    while (head < end) {
      const p = stack[head++]; const x = p % w; share.set(lab[p], (share.get(lab[p]) ?? 0) + 1);
      if (x > 0 && lab[p - 1] && !seen[p - 1]) { seen[p - 1] = 1; stack[end++] = p - 1; } if (x < w - 1 && lab[p + 1] && !seen[p + 1]) { seen[p + 1] = 1; stack[end++] = p + 1; }
      if (p >= w && lab[p - w] && !seen[p - w]) { seen[p - w] = 1; stack[end++] = p - w; } if (p < n - w && lab[p + w] && !seen[p + w]) { seen[p + w] = 1; stack[end++] = p + w; }
    }
    if (share.size < 2) continue;
    const home = new Set<number>(); for (const [l, k] of share) if (k * 2 > total[l]) home.add(l);
    if (home.size === 0 || home.size === share.size) continue;
    const body = stack.slice(0, end); const q = new Int32Array(end); let tail = 0;
    for (const p of body) if (!home.has(lab[p])) lab[p] = -1;
    for (const p of body) { if (lab[p] < 0) continue; const x = p % w; if ((x > 0 && lab[p - 1] < 0) || (x < w - 1 && lab[p + 1] < 0) || (p >= w && lab[p - w] < 0) || (p < n - w && lab[p + w] < 0)) q[tail++] = p; }
    for (let k = 0; k < tail; k++) {
      const p = q[k]; const x = p % w; const l = lab[p];
      if (x > 0 && lab[p - 1] < 0) { lab[p - 1] = l; q[tail++] = p - 1; } if (x < w - 1 && lab[p + 1] < 0) { lab[p + 1] = l; q[tail++] = p + 1; }
      if (p >= w && lab[p - w] < 0) { lab[p - w] = l; q[tail++] = p - w; } if (p < n - w && lab[p + w] < 0) { lab[p + w] = l; q[tail++] = p + w; }
    }
  }
}

interface Sets { parent: Int32Array; size: Float64Array; find(a: number): number; count: number; alive: number }
/** 面積が side² より小さい面を隣へまとめる。面が多すぎるときは side を上げて続ける。戻りは使った side。消した面は size を -1 にする。 */
function mergeSmall(lab: Int32Array, w: number, h: number, s: Sets, side: number): number {
  const { parent, size, find, count } = s;
  // 接している長さの表（線をはさまず、じかに接している所だけ）
  const touch: (Map<number, number> | undefined)[] = new Array(count + 1);
  const add = (a: number, b: number): void => { const m = (touch[a] ??= new Map()); m.set(b, (m.get(b) ?? 0) + 1); };
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x; const a = lab[i]; if (!a) continue;
    if (x < w - 1) { const b = lab[i + 1]; if (b && b !== a) { add(a, b); add(b, a); } }
    if (y < h - 1) { const b = lab[i + w]; if (b && b !== a) { add(a, b); add(b, a); } }
  }
  const roots: number[] = []; for (let k = 1; k <= count; k++) if (parent[k] === k) roots.push(k);
  let left = s.alive; let cur = side;
  for (;;) {
    const min = cur * cur;
    const list = roots.filter((k) => parent[k] === k && size[k] >= 0 && size[k] < min).sort((a, b) => size[a] - size[b]);
    for (const k of list) {
      if (parent[k] !== k || size[k] >= min) continue; // 先にまとまって大きくなった
      if (cur > side && left <= MAX_REGIONS) break; // 多すぎる分だけ減らす
      const sum = new Map<number, number>();
      for (const [b, len] of touch[k] ?? []) { const r = find(b); if (r !== k && size[r] >= 0) sum.set(r, (sum.get(r) ?? 0) + len); }
      let best = 0; let len = 0; for (const [r, l] of sum) if (l > len || (l === len && size[r] > size[best])) { best = r; len = l; }
      left--;
      if (!best) { size[k] = -1; continue; }
      parent[k] = best; size[best] += size[k]; touch[k] = undefined; // 隣の表に残った k は、find で best と読める
      const m = (touch[best] ??= new Map()); for (const [r, l] of sum) if (r !== best) m.set(r, (m.get(r) ?? 0) + l);
    }
    if (left <= MAX_REGIONS) return cur;
    cur = Math.max(cur + 1, Math.ceil(cur * 1.3));
  }
}
