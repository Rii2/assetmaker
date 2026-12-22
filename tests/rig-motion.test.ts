// Run with: node --experimental-strip-types --no-warnings tests/rig-motion.test.ts
// プリセットのアニメーション 22 種（正面 14・横向き 8）の試験。確認用の PNG を tests/out/rig-motion/ に出す。
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { applyMat } from '../src/rig/math.ts';
import { BUILTIN_TEMPLATES } from '../src/rig/templates.ts';
import { solve } from '../src/rig/skeleton.ts';
import { frameCount, frameTime, sampleAnimation, validateAnimation } from '../src/rig/anim.ts';
import { bakeFrames } from '../src/rig/auto.ts';
import { alphaBounds, itemsBounds, renderFrame } from '../src/rig/raster.ts';
import { buildMannequin } from '../src/rig/mannequin.ts';
import { PRESET_ANIMATIONS, animationsFor } from '../src/rig/presets/index.ts';
import { AUTO_DEFAULT, HUMANOID_BONES, REST_BONE } from '../src/rig/types.ts';
import type { RGBAImage } from '../src/core/types.ts';
import type { BoneProp, FramePose, Rect, RigAnimation, RigCharacter, RigTemplate } from '../src/rig/types.ts';

let passes = 0;
let failures = 0;
function check(name: string, ok: boolean, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
  if (ok) passes++; else failures++;
}
const near = (a: number, b: number, e = 1e-6) => Math.abs(a - b) <= e;
const OUT = path.resolve('tests/out/rig-motion');
fs.mkdirSync(OUT, { recursive: true });

const mannequins = new Map<string, RigCharacter>(BUILTIN_TEMPLATES.map((t) => [t.id, buildMannequin(t)]));
const PROPS: BoneProp[] = ['rot', 'tx', 'ty', 'sx', 'sy'];
const byId = (id: string): RigAnimation => {
  const a = PRESET_ANIMATIONS.find((x) => x.id === id);
  if (!a) throw new Error('no ' + id);
  return a;
};

// 最初からある 22 種（この試験の細かい約束はこの 22 種の物。後から足した動きの約束は tests/rig-animal.test.ts）
const CORE_FRONT = ['idle', 'walk', 'run', 'jump', 'attack', 'hit', 'down', 'joy', 'wave', 'nod', 'crouch', 'guard', 'cast', 'cry'];
const CORE_SIDE = ['side-idle', 'side-walk', 'side-run', 'side-jump', 'side-attack', 'side-hit', 'side-down', 'side-crouch'];
const CORE = PRESET_ANIMATIONS.filter((a) => CORE_FRONT.includes(a.id) || CORE_SIDE.includes(a.id));
const CORE_TEMPLATES = BUILTIN_TEMPLATES.slice(0, 3);

// ---- 全体 ----
{
  const ids = PRESET_ANIMATIONS.map((a) => a.id);
  check('最初からある 22 種が全部ある', CORE.length === 22, `${CORE.length}`);
  check('id が重ならない', new Set(ids).size === ids.length);
  check('animationsFor(front): 最初からある 14 種が先に並ぶ', CORE_FRONT.every((id, i) => animationsFor('front')[i].id === id), animationsFor('front').slice(0, 14).map((a) => a.id).join());
  check('animationsFor(side): 最初からある 8 種が先に並ぶ', CORE_SIDE.every((id) => animationsFor('side').slice(0, 8).some((a) => a.id === id)) && animationsFor('side')[0].id === 'side-idle');
  const bad = PRESET_ANIMATIONS.map((a) => [a.id, validateAnimation(a)] as const).filter(([, v]) => v.length);
  check('validateAnimation が全部の動きで空', bad.length === 0, bad.map(([i, v]) => `${i}: ${v.join(' / ')}`).join(' | '));
  const dur: Record<string, [number, boolean]> = {
    walk: [0.9, true], run: [0.5, true], jump: [0.9, false], attack: [0.6, false], hit: [0.5, false], down: [1.0, false], joy: [1.0, true],
    wave: [1.2, true], nod: [0.8, false], 'side-walk': [0.9, true], 'side-run': [0.5, true], 'side-jump': [0.9, false], 'side-attack': [0.6, false], 'side-hit': [0.5, false],
    crouch: [1.2, true], guard: [1.0, true], cast: [1.2, false], cry: [1.4, true], 'side-down': [1.0, false], 'side-crouch': [1.2, true],
  };
  check('長さと繰り返しが表どおり', Object.entries(dur).every(([id, [d, l]]) => near(byId(id).duration, d) && byId(id).loop === l));
  check('名前（歩き・走り・ジャンプ…）が正面と横向きで同じ', byId('side-walk').name === byId('walk').name && byId('side-attack').name === '攻撃' && byId('side-hit').name === '被ダメージ');
  const hairBones = new Set(['hairBack', 'hairSideL', 'hairSideR', 'hairFront', 'skirt', 'cape']);
  check('髪・スカート・マントの骨にキーを打っていない（揺れにまかせる）', PRESET_ANIMATIONS.every((a) => a.tracks.every((t) => !hairBones.has(t.bone))));
  check('最初からある 22 種は、目の骨にもキーを打っていない', CORE.every((a) => a.tracks.every((t) => !t.bone.startsWith('eye'))));
  check('前腕・すね・手・足には tx・ty を打たない（関節が離れない）', PRESET_ANIMATIONS.every((a) => a.tracks.every((t) =>
    !(/^(armLower|legLower|hand|foot)[LR]$/.test(t.bone) && (t.prop === 'tx' || t.prop === 'ty')))));
}

// ---- 繰り返す物: 最初 = 最後 ----
{
  const loops = PRESET_ANIMATIONS.filter((a) => a.loop);
  check('最初からある 22 種のうち、繰り返す物は 12 種（待機 2 + 歩き・走り・喜ぶ・手を振る・横向きの歩き・走り + しゃがみ 2・ガード・泣く）', CORE.filter((a) => a.loop).length === 12, CORE.filter((a) => a.loop).map((a) => a.id).join(','));
  check('繰り返す物: 全トラックの最初と最後の値が同じ', loops.every((a) => a.tracks.every((t) => near(t.keys[0].v, t.keys[t.keys.length - 1].v, 1e-9))
    && (a.slotTracks ?? []).every((s) => !s.alpha || near(s.alpha[0].v, s.alpha[s.alpha.length - 1].v))));
  check('繰り返す物: 最後のキーが長さの端', loops.every((a) => a.tracks.every((t) => t.keys.length === 1 || near(t.keys[t.keys.length - 1].t, a.duration, 1e-9))));
}

// ---- 歩き・走りの半周ずらし ----
{
  const PAIRS = ['armUpper', 'armLower', 'hand', 'legUpper', 'legLower', 'foot'];
  for (const [id, mirror] of [['walk', true], ['run', true], ['side-walk', false], ['side-run', false]] as const) {
    const a = byId(id);
    let worst = 0;
    let where = '';
    const N = 40;
    for (let i = 0; i < N; i++) {
      const t = (a.duration * i) / N;
      const p0 = sampleAnimation(a, t);
      const p1 = sampleAnimation(a, t + a.duration / 2);
      for (const b of PAIRS) {
        const L1 = p1.bones[b + 'L'] ?? REST_BONE;
        const R0 = p0.bones[b + 'R'] ?? REST_BONE;
        const L0 = p0.bones[b + 'L'] ?? REST_BONE;
        const R1 = p1.bones[b + 'R'] ?? REST_BONE;
        for (const pr of PROPS) {
          const sgn = mirror && (pr === 'rot' || pr === 'tx') ? -1 : 1;
          // 左(t+半周) = 符号 × 右(t)・右(t+半周) = 符号 × 左(t)
          for (const [x, y] of [[L1[pr], sgn * R0[pr]], [R1[pr], sgn * L0[pr]]]) {
            const e = Math.abs(x - y);
            if (e > worst) { worst = e; where = `${b}.${pr}@${t.toFixed(3)}`; }
          }
        }
      }
    }
    // 線形補間の 24 分割 = 半周が分割の整数倍なので厳密に合う
    check(`${id}: 半周ずらすと左右が入れ替わる（${mirror ? 'rot・tx は符号が逆' : '符号はそのまま'}）`, worst < 1e-6, `最大差 ${worst.toExponential(2)} ${where}`);
  }
}

// ---- 1 回きりの物: 最後は基準 ----
{
  const once = CORE.filter((a) => !a.loop && a.id !== 'down' && a.id !== 'side-down');
  check('1 回きり 8 種（倒れる 2 種を除く）', once.length === 8, `${once.length}`);
  check('1 回きり: 最後のキーは長さの 85% まで', once.every((a) => a.tracks.every((t) => t.keys[t.keys.length - 1].t <= a.duration * 0.85 + 1e-9)));
  for (const fps of [12, 24, 30]) {
    const bad: string[] = [];
    for (const a of once) {
      const n = frameCount(a, fps);
      const p = sampleAnimation(a, frameTime(a, fps, n - 1));
      for (const [b, bp] of Object.entries(p.bones)) for (const pr of PROPS) if (!near(bp[pr], REST_BONE[pr], 1e-6)) bad.push(`${a.id}:${b}.${pr}=${bp[pr]}`);
    }
    check(`1 回きり: ${fps} コマ/秒で最後のコマが基準の姿勢`, bad.length === 0, bad.slice(0, 4).join(', '));
  }
  const tagsOf2 = (a: RigAnimation, slot: string) => (a.slotTracks ?? []).find((q) => q.slot === slot)?.tags ?? [];
  const dn = byId('down');
  const pEnd = sampleAnimation(dn, dn.duration);
  check('倒れる: 戻らない（最後は横たわる・hip の rot が 80〜90 度）', pEnd.bones.hip.rot >= 80 && pEnd.bones.hip.rot <= 90, `${pEnd.bones.hip.rot}`);
  const sd = byId('side-down');
  const sdEnd = sampleAnimation(sd, sd.duration);
  check('横向きの倒れる: 後ろ（負）へ倒れて戻らない（hip の rot が −80〜−90 度）', sdEnd.bones.hip.rot <= -80 && sdEnd.bones.hip.rot >= -90, `${sdEnd.bones.hip.rot}`);
  const cr = byId('cry');
  check('泣く: 目が closed', ['eyeL', 'eyeR'].every((x) => tagsOf2(cr, x).some((g) => g.tag === 'closed')));
  const tagsOf = (a: RigAnimation, slot: string) => (a.slotTracks ?? []).find((s) => s.slot === slot)?.tags ?? [];
  check('被ダメージ・倒れるの目が closed・喜ぶの口が open', ['hit', 'side-hit', 'down'].every((id) => ['eyeL', 'eyeR'].every((s) => tagsOf(byId(id), s).some((g) => g.tag === 'closed')))
    && tagsOf(byId('joy'), 'mouth').some((g) => g.tag === 'open'));
  check('被ダメージの目の印は最後に戻る', ['hit', 'side-hit'].every((id) => tagsOf(byId(id), 'eyeR').slice(-1)[0].tag === null));
}

// ---- 角度の範囲 ----
{
  const bad: string[] = [];
  const kneeElbow: string[] = [];
  for (const a of CORE) {
    for (const tr of a.tracks) {
      for (const k of tr.keys) {
        if (tr.prop === 'rot' && Math.abs(k.v) > 200) bad.push(`${a.id}:${tr.bone} rot ${k.v}`);
        if ((tr.prop === 'sx' || tr.prop === 'sy') && (k.v < 0.3 || k.v > 1.6)) bad.push(`${a.id}:${tr.bone} ${tr.prop} ${k.v}`);
      }
    }
    if (a.views.includes('side')) {
      for (let i = 0; i <= 120; i++) {
        const p = sampleAnimation(a, (a.duration * i) / 120);
        for (const lr of ['L', 'R']) {
          if ((p.bones['legLower' + lr]?.rot ?? 0) < -5) kneeElbow.push(`${a.id} すね${lr} ${p.bones['legLower' + lr].rot.toFixed(1)}`);
          if ((p.bones['armLower' + lr]?.rot ?? 0) > 5) kneeElbow.push(`${a.id} 前腕${lr} ${p.bones['armLower' + lr].rot.toFixed(1)}`);
        }
      }
    }
  }
  check('どの骨の rot も ±200 度以内・sx・sy は 0.3〜1.6', bad.length === 0, bad.slice(0, 4).join(', '));
  check('横向き: すねの rot ≥ −5・前腕の rot ≤ 5（逆に曲がらない）', kneeElbow.length === 0, kneeElbow.slice(0, 4).join(', '));
  // 正面: 回りすぎない（待機以外の太もも・すね）
  const over: string[] = [];
  for (const a of CORE.filter((x) => x.views.includes('front'))) for (const tr of a.tracks) if (/^legLower/.test(tr.bone) && tr.prop === 'rot') for (const k of tr.keys) if (Math.abs(k.v) > (a.id === 'crouch' ? 40 : 30)) over.push(`${a.id}:${tr.bone} ${k.v}`);
  check('正面: すねの rot は ±30 度以内（深いしゃがみ crouch だけ ±40）', over.length === 0, over.slice(0, 3).join(', '));
}

// ---- 3 テンプレート × その向きの全プリセットを描く ----
function floorOf(t: RigTemplate): number { return t.joints.root.y; }
function drawSheet(a: RigAnimation, t: RigTemplate, c: RigCharacter, frames: FramePose[], cols: number): { img: RGBAImage; region: Rect; picked: number[] } {
  const n = frames.length;
  const picked: number[] = [];
  for (let i = 0; i < cols; i++) picked.push(a.loop ? Math.floor((i * n) / cols) : Math.round((i * (n - 1)) / (cols - 1)));
  const items = frames.map((f) => solve(c, t, f).items);
  let x0 = Infinity; let y0 = Infinity; let x1 = -Infinity; let y1 = -Infinity;
  for (const it of items) {
    const b = itemsBounds(it);
    if (!b) continue;
    x0 = Math.min(x0, b.x); y0 = Math.min(y0, b.y); x1 = Math.max(x1, b.x + b.w); y1 = Math.max(y1, b.y + b.h);
  }
  x0 = Math.min(x0, 0); x1 = Math.max(x1, t.width); y0 = Math.min(y0, 0); y1 = Math.max(y1, t.height);
  const region: Rect = { x: Math.floor(x0 - 10), y: Math.floor(y0 - 10), w: Math.ceil(x1 - x0 + 20), h: Math.ceil(y1 - y0 + 20) };
  const sc = Math.min(1, 300 / region.h, 240 / region.w);
  const cells = picked.map((i) => renderFrame(items[i], region, { scale: sc, background: [236, 238, 242] }));
  const cw = cells[0].width;
  const ch = cells[0].height;
  const W = cw * cols;
  const data = new Uint8ClampedArray(W * ch * 4);
  const fy = Math.round((floorOf(t) - region.y) * (ch / region.h));
  const cx0 = Math.round((t.joints.root.x - region.x) * (cw / region.w));
  cells.forEach((cell, k) => {
    for (let y = 0; y < ch; y++) {
      for (let x = 0; x < cw; x++) {
        const s = (y * cw + x) * 4;
        const d = (y * W + k * cw + x) * 4;
        data[d] = cell.data[s]; data[d + 1] = cell.data[s + 1]; data[d + 2] = cell.data[s + 2]; data[d + 3] = 255;
        if (y === fy) { data[d] = 220; data[d + 1] = 40; data[d + 2] = 60; }
        if (x === 0 || x === cw - 1) { data[d] = 150; data[d + 1] = 150; data[d + 2] = 160; }
        if (x === cx0 && y % 4 < 2) { data[d] = 60; data[d + 1] = 120; data[d + 2] = 220; }
      }
    }
  });
  return { img: { data, width: W, height: ch }, region, picked };
}
async function writePng(name: string, img: RGBAImage) {
  await sharp(Buffer.from(img.data.buffer, img.data.byteOffset, img.data.byteLength), { raw: { width: img.width, height: img.height, channels: 4 } })
    .png().toFile(path.join(OUT, name));
}
function stack(imgs: RGBAImage[]): RGBAImage {
  const W = Math.max(...imgs.map((i) => i.width));
  const H = imgs.reduce((s, i) => s + i.height + 4, 0);
  const data = new Uint8ClampedArray(W * H * 4).fill(255);
  let y = 0;
  for (const im of imgs) {
    for (let r = 0; r < im.height; r++) data.set(im.data.subarray(r * im.width * 4, (r + 1) * im.width * 4), ((y + r) * W) * 4);
    y += im.height + 4;
  }
  return { data, width: W, height: H };
}

const emptyFrames: string[] = [];
const farFrames: string[] = [];
const jointGaps: string[] = [];
const groundBad: string[] = [];
const JOINTS = ['armLowerL', 'armLowerR', 'legLowerL', 'legLowerR', 'handL', 'handR', 'footL', 'footR'];
let framesChecked = 0;
for (const t of CORE_TEMPLATES) {
  const c = mannequins.get(t.id)!;
  const anims = CORE.filter((a) => a.views.includes(t.view));
  const rows: RGBAImage[] = [];
  for (const a of anims) {
    const frames = bakeFrames(c, t, a, 12, AUTO_DEFAULT);
    const rest = itemsBounds(solve(c, t, null).items)!;
    const u = t.joints.hip.y - t.joints.neck.y;
    frames.forEach((f, i) => {
      framesChecked++;
      const sol = solve(c, t, f);
      const b = itemsBounds(sol.items);
      if (!b || b.w <= 0 || b.h <= 0) { emptyFrames.push(`${t.id}/${a.id}#${i}`); return; }
      if (b.x < -0.5 * t.width || b.x + b.w > 1.5 * t.width || b.y < -0.5 * t.height || b.y + b.h > 1.5 * t.height || b.w > 1.6 * t.width || b.h > 1.6 * t.height) {
        farFrames.push(`${t.id}/${a.id}#${i} (${b.x},${b.y} ${b.w}x${b.h})`);
      }
      if (a.id !== 'down' && a.id !== 'side-down' && !/jump/.test(a.id) && b.y + b.h > rest.y + rest.h + 0.06 * u) groundBad.push(`${t.id}/${a.id}#${i} 沈み ${(b.y + b.h - rest.y - rest.h).toFixed(1)}px`);
      for (const j of JOINTS) {
        const def = HUMANOID_BONES.find((x) => x.id === j)!;
        const jp = c.joints[j];
        const pp = applyMat(sol.bones[def.parent!], jp);
        const cp = applyMat(sol.bones[j], jp);
        const gap = Math.hypot(pp.x - cp.x, pp.y - cp.y);
        if (gap > 0.5) jointGaps.push(`${t.id}/${a.id}#${i} ${j} ${gap.toFixed(2)}`);
      }
    });
    const sheet = drawSheet(a, t, c, frames, 8);
    rows.push(sheet.img);
    await writePng(`${a.id}-${t.id}.png`, sheet.img);
  }
  await writePng(`ALL-${t.id}.png`, stack(rows));
}
check(`最初の 3 テンプレート × 22 種（${framesChecked} コマ）: どのコマも空でない`, emptyFrames.length === 0, emptyFrames.slice(0, 3).join(', '));
check('絵がキャンバスの上下左右へ大きくはみ出さない（大きさ 1.6 倍以内・中心から ±0.5 倍以内）', farFrames.length === 0, farFrames.slice(0, 4).join(' | '));
check('関節の離れ: ひじ・ひざ・手首・足首が全コマで 0.5px 以内', jointGaps.length === 0, jointGaps.slice(0, 4).join(', '));
check('足が地面に沈みすぎない（足もと ≤ 基準 + 腰首の長さの 6%・ジャンプと倒れる 2 種を除く）', groundBad.length === 0, groundBad.slice(0, 4).join(', '));
{
  // 倒れる: 終わりの姿勢でどの絵も足もとの線より下へ（腰 → 首の長さの 6% を超えて）出ない（絵の画素で測る）
  const dn = byId('down');
  const bad: string[] = [];
  for (const t of BUILTIN_TEMPLATES.slice(0, 2)) {
    const c = mannequins.get(t.id)!;
    const u = t.joints.hip.y - t.joints.neck.y;
    const last = bakeFrames(c, t, dn, 12, { breath: 0, blink: 0, sway: 0 }).at(-1)!;
    for (const it of solve(c, t, last).items) {
      const ab = alphaBounds(renderFrame([it], { x: -400, y: -400, w: t.width + 800, h: t.height + 800 }));
      if (ab && ab.y + ab.h - 400 > t.joints.root.y + 0.06 * u) bad.push(`${t.id}/${it.slot} ${(ab.y + ab.h - 400 - t.joints.root.y).toFixed(1)}px`);
    }
  }
  check('倒れる: 終わりの姿勢でどの絵も足もとの線より下（腰首の 6%）を超えない（標準・SD）', bad.length === 0, bad.slice(0, 4).join(', '));
}
{
  // 倒れる（接地 lock）: 全コマで、絵の一番低い点（画素）が基準の一番低い点 ±2px
  const dn = byId('down');
  check('倒れる: ground = lock・validate が通る', dn.ground === 'lock' && validateAnimation(dn).length === 0 && CORE.filter((a) => a.ground).map((a) => a.id).sort().join() === 'crouch,down,guard,side-crouch,side-down');
  const lowOf = (t: RigTemplate, items: ReturnType<typeof solve>['items']): number => {
    const ab = alphaBounds(renderFrame(items, { x: -400, y: -400, w: t.width + 800, h: t.height + 800 }));
    return ab ? ab.y + ab.h - 400 : NaN;
  };
  fs.mkdirSync('tests/out/rig', { recursive: true });
  for (const t of BUILTIN_TEMPLATES.slice(0, 2)) {
    const c = mannequins.get(t.id)!;
    const restLow = lowOf(t, solve(c, t, null).items);
    const bad: string[] = [];
    const frames = [...bakeFrames(c, t, dn, 12, AUTO_DEFAULT), ...bakeFrames(c, t, dn, 24, { breath: 0, blink: 0, sway: 0 })];
    frames.forEach((f, i) => {
      const low = lowOf(t, solve(c, t, f).items);
      if (!(Math.abs(low - restLow) <= 2)) bad.push(`#${i} ${(low - restLow).toFixed(1)}px`);
    });
    check(`倒れる（${t.id}）: ${frames.length} コマすべてで一番低い点が基準（${restLow}）±2px`, bad.length === 0, bad.slice(0, 4).join(', '));
    // コマ並び（主が目で見る）
    const fr = bakeFrames(c, t, dn, 8, AUTO_DEFAULT);
    const reg = { x: -100, y: 0, w: t.width + 200, h: t.height };
    const sc = 0.4;
    const imgs = fr.map((p) => {
      const r = renderFrame(solve(c, t, p).items, reg, { scale: sc, background: [236, 236, 242] });
      const gy = Math.round(restLow * sc);
      for (let x = 0; x < r.width; x++) r.data.set([255, 0, 0, 255], (gy * r.width + x) * 4);
      return r;
    });
    const cw = imgs[0].width; const ch = imgs[0].height; const cols = 5; const rows = Math.ceil(imgs.length / cols);
    const out = new Uint8ClampedArray(cw * cols * ch * rows * 4).fill(255);
    imgs.forEach((im, k) => { for (let y = 0; y < ch; y++) out.set(im.data.subarray(y * cw * 4, (y + 1) * cw * 4), ((Math.floor(k / cols) * ch + y) * cw * cols + (k % cols) * cw) * 4); });
    await sharp(Buffer.from(out.buffer), { raw: { width: cw * cols, height: ch * rows, channels: 4 } }).png().toFile(`tests/out/rig/down-${t.id}.png`);
  }
  const ja = byId('jump');
  check('ジャンプには ground を付けない・接地なしの動きは今までどおり（pose.ground なし）', !ja.ground && sampleAnimation(ja, 0.3).ground === undefined && sampleAnimation(dn, 0.3).ground === true);
}
check('どの動きも 24・30 コマ/秒で作れて空でない', PRESET_ANIMATIONS.every((a) => [24, 30].every((fps) => {
  const t = BUILTIN_TEMPLATES.find((x) => x.family === a.family && a.views.includes(x.view))!;
  const fr = bakeFrames(mannequins.get(t.id)!, t, a, fps, AUTO_DEFAULT);
  return fr.length === frameCount(a, fps) && itemsBounds(solve(mannequins.get(t.id)!, t, fr[fr.length - 1]).items) !== null;
})));

{
  // 追加 6 種: NaN なし・接地の物は全コマ（12・24 コマ／秒）で一番低い点が基準 ±2px・コマ並び extra-<id>-<素体>.png
  const lowOf = (t: RigTemplate, items: ReturnType<typeof solve>['items']): number => {
    const ab = alphaBounds(renderFrame(items, { x: -400, y: -400, w: t.width + 800, h: t.height + 800 }));
    return ab ? ab.y + ab.h - 400 : NaN;
  };
  // しっぽは体の下へ回っても体を持ち上げない（接地に数えない）
  const noTail = (it: { slot: string }): boolean => !it.slot.startsWith('tail');
  const extra = ['crouch', 'guard', 'cast', 'cry', 'side-down', 'side-crouch'].map(byId);
  const nanBad: string[] = [];
  const lowBad: string[] = [];
  let n = 0;
  for (const a of extra) {
    for (const t of BUILTIN_TEMPLATES.filter((x) => x.family === a.family && a.views.includes(x.view))) {
      const c = mannequins.get(t.id)!;
      const restLow = lowOf(t, solve(c, t, null).items.filter(noTail));
      for (const fps of [12, 24]) {
        const frames = bakeFrames(c, t, a, fps, AUTO_DEFAULT);
        frames.forEach((f, i) => {
          n++;
          for (const bp of Object.values(f.bones)) for (const pr of PROPS) if (!Number.isFinite(bp[pr])) nanBad.push(`${a.id}/${t.id}#${i}`);
          if (a.ground === 'lock') {
            const low = lowOf(t, solve(c, t, f).items.filter(noTail));
            if (!(Math.abs(low - restLow) <= 2)) lowBad.push(`${a.id}/${t.id}@${fps}#${i} ${(low - restLow).toFixed(1)}px`);
          }
        });
      }
      const sheet = drawSheet(a, t, c, bakeFrames(c, t, a, 12, AUTO_DEFAULT), 8);
      await writePng(`extra-${a.id}-${t.id}.png`, sheet.img);
    }
  }
  check(`追加 6 種（${n} コマ）: 値に NaN がない`, nanBad.length === 0, nanBad.slice(0, 3).join(', '));
  check('追加の接地の物（しゃがみ・ガード・横向きの倒れる・しゃがみ）: 全コマで一番低い点が基準 ±2px', lowBad.length === 0, lowBad.slice(0, 4).join(', '));
}

console.log(`\n${passes} 件 PASS・${failures} 件 FAIL`);
if (failures) process.exit(1);
