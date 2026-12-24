// Run with: node --experimental-strip-types --no-warnings tests/rig-face-variant.test.ts
// 目と口の差分（絵の AI の返事 → パーツ）と、ComfyUI の状態の読み方。docs/assetmaker/face-contract.md §9。
import { faceAiStatus, isPairWorkflow } from '../src/ai/comfy-client.ts';
import { addVariant, setActive } from '../src/rig/character.ts';
import { variantTag } from '../src/rig/family.ts';
import { setFace } from '../src/rig/face/params.ts';
import { addedNames } from '../src/rig/face/ui-variant-model.ts';
import { MASK_SIZE, VARIANT_KINDS, addParts, aiSize, cutVariant, defaultMask, maskEmpty, maskImage, paintMask, planImage, planVariant } from '../src/rig/face/variant.ts';
import type { VariantKind, VariantPlan } from '../src/rig/face/variant.ts';
import { buildMannequin } from '../src/rig/mannequin.ts';
import { renderFrame } from '../src/rig/raster.ts';
import { solve } from '../src/rig/skeleton.ts';
import { BUILTIN_TEMPLATES } from '../src/rig/templates.ts';
import type { RGBAImage } from '../src/core/types.ts';
import type { RigCharacter } from '../src/rig/types.ts';

let passes = 0; let failures = 0;
function check(name: string, ok: boolean, detail = ''): void {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
  if (ok) passes++; else failures++;
}
const t = BUILTIN_TEMPLATES.find((x) => x.id === 'front-sd')!;
const c = buildMannequin(t);
const plan = (id: VariantKind, ch: RigCharacter = c): VariantPlan => { const p = planVariant(ch, t, id); if (typeof p === 'string') throw new Error(p); return p; };
const copy = (im: RGBAImage): RGBAImage => ({ ...im, data: new Uint8ClampedArray(im.data) });
const draw = (ch: RigCharacter): RGBAImage => renderFrame(solve(ch, t, null).items, { x: 0, y: 0, w: t.width, h: t.height }, { background: [255, 255, 255] });
/** 足した絵を出したキャラクター。 */
const wear = (ch: RigCharacter, name: string, slots: string[]): RigCharacter => slots.reduce((a, s) => setActive(a, s, a.slots[s].variants.findIndex((v) => v.name === name)), ch);

/** 絵の AI のまね: 塗った所を肌の色で消し、真ん中に線を引く。noise = 絵を通したときの色のずれとざらつき（全体に乗る）。 */
function fakeAi(p: VariantPlan, mask: Uint8Array, noise = true): RGBAImage {
  const out = copy(planImage(p, p.region.w)); const n = p.region.w; const skin = renderFrame(p.skin, p.region, { background: [238, 238, 240] });
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    const i = (y * n + x) * 4; const m = mask[Math.floor(((y + 0.5) / n) * MASK_SIZE) * MASK_SIZE + Math.floor(((x + 0.5) / n) * MASK_SIZE)] > 0;
    if (m) for (let k = 0; k < 3; k++) out.data[i + k] = skin.data[i + k];
    if (m) for (const { box: b } of p.old) {
      const cx = x + p.region.x; const cy = y + p.region.y;
      if (cx >= b.x && cx < b.x + b.w && Math.abs(cy - (b.y + b.h * 0.6)) < 2.5) out.data.set([40, 20, 30], i);
    }
    if (noise) for (let k = 0; k < 3; k++) out.data[i + k] += 5 + ((x * 7 + y * 13 + k * 5) % 5) - 2;
  }
  return out;
}

// ---- 1. 下ごしらえ -----------------------------------------------------------------------------
{
  const p = plan('eyesClosed');
  check('切り出しは、両目を覆う正方形', p.region.w === p.region.h && p.old.length === 2 && p.old.every(({ box: b }) => b.x >= p.region.x && b.x + b.w <= p.region.x + p.region.w && b.y >= p.region.y && b.y + b.h <= p.region.y + p.region.h), JSON.stringify(p.region));
  check('髪と飾りは渡さない・目を抜いた肌がある', !p.face.some((i) => /hair|headAcc/.test(i.slot)) && p.face.some((i) => i.slot === 'eyeL') && !p.skin.some((i) => /^eye/.test(i.slot)) && p.skin.some((i) => i.slot === 'head'));
  const im = planImage(p, 768);
  check('渡す絵は 768 四方で不透明', im.width === 768 && im.height === 768 && im.data.every((v, i) => i % 4 !== 3 || v === 255));
  check('大きい型のモデルは 1024', aiSize('animagineXL.safetensors') === 1024 && aiSize('anything-v5.safetensors') === 768);
  const m = defaultMask(p); let miss = 0;
  const k = MASK_SIZE / p.region.w;
  for (const { a } of p.old) for (let y = 0; y < a.image.height; y++) for (let x = 0; x < a.image.width; x++) {
    if (a.image.data[(y * a.image.width + x) * 4 + 3] > 128 && !m[Math.floor((y + a.y - p.region.y + 0.5) * k) * MASK_SIZE + Math.floor((x + a.x - p.region.x + 0.5) * k)]) miss++;
  }
  check('はじめの塗りは、今の目を全部覆う', miss === 0, `${miss}`);
  let brow = 0;
  for (const it of p.face.filter((i) => /^brow/.test(i.slot))) { const a = it.attachment; for (let y = 0; y < a.image.height; y++) for (let x = 0; x < a.image.width; x++) {
    const cx = x + a.x; const cy = y + a.y; if (a.image.data[(y * a.image.width + x) * 4 + 3] < 128) continue;
    if (p.old.some((o) => cx >= o.a.x && cy >= o.a.y && cx < o.a.x + o.a.image.width && cy < o.a.y + o.a.image.height && o.a.image.data[((cy - o.a.y) * o.a.image.width + cx - o.a.x) * 4 + 3] > 0)) continue;
    if (m[Math.floor((cy - p.region.y + 0.5) * k) * MASK_SIZE + Math.floor((cx - p.region.x + 0.5) * k)]) brow++;
  } }
  check('まゆは塗らない（二重にしない）', brow === 0, String(brow));
  const cols = p.old.map(({ box: b }) => { const x = Math.floor((b.x + b.w / 2 - p.region.x) * k); let runs = 0; for (let y = 1; y < MASK_SIZE; y++) if (m[y * MASK_SIZE + x] && !m[(y - 1) * MASK_SIZE + x]) runs++; return runs; });
  check('まゆの上に、塗りの切れ端を残さない', cols.every((r) => r === 1), cols.join(','));
  check('塗りは顔の半分より小さい', m.reduce((s, v) => s + (v ? 1 : 0), 0) < m.length * 0.5);
  const mi = maskImage(m, 768); check('AI に渡す印は 768 四方の白黒', mi.width === 768 && mi.data[0] === 0 && mi.data[3] === 255);
  const e = new Uint8Array(MASK_SIZE ** 2); check('塗っていない', maskEmpty(e));
  paintMask(e, 100, 100, 10, true); const cnt = e.reduce((s, v) => s + (v ? 1 : 0), 0);
  check('筆は丸い', cnt > 290 && cnt < 340, String(cnt)); paintMask(e, 100, 100, 12, false); check('消せる', maskEmpty(e));
  const none = { ...c, slots: { ...c.slots, eyeL: { ...c.slots.eyeL, active: -1 }, eyeR: { ...c.slots.eyeR, active: -1 } } };
  check('目が無ければ理由の文', typeof planVariant(none, t, 'eyesClosed') === 'string');
  const turned = plan('eyesClosed', setFace(c, { turnX: 1, lidL: 1 }));
  check('いつもの顔を向けていても、描いたままの絵を渡す', Buffer.compare(Buffer.from(planImage(turned, 256).data), Buffer.from(planImage(p, 256).data)) === 0);
}

// ---- 2. 塗った所の外は 1 画素も変わらない --------------------------------------------------------
for (const k of VARIANT_KINDS) {
  const p = plan(k.id); const m = defaultMask(p); const parts = cutVariant(p, fakeAi(p, m), m);
  const slots = p.old.map((o) => o.slot);
  check(`${k.label}: ${slots.join('・')} に 1 枚ずつ`, parts.length === slots.length && parts.every((x, i) => x.slot === slots[i]), parts.map((x) => `${x.slot} ${x.image.width}×${x.image.height}`).join(' '));
  const added = addParts(c, p, parts);
  check(`${k.label}: 足しただけでは見た目が変わらない・名前`, Buffer.compare(Buffer.from(draw(added).data), Buffer.from(draw(c).data)) === 0 && slots.every((s) => added.slots[s].variants.some((v) => v.name === k.variant)));
}
/** 塗った所の外で違う画素の数と、中で違う画素の数。 */
function outside(p: VariantPlan, m: Uint8Array, a: RGBAImage, b: RGBAImage): [number, number] {
  let out = 0; let inn = 0;
  for (let y = 0; y < a.height; y++) for (let x = 0; x < a.width; x++) {
    const i = (y * a.width + x) * 4;
    if (a.data[i] === b.data[i] && a.data[i + 1] === b.data[i + 1] && a.data[i + 2] === b.data[i + 2]) continue;
    const u = x - p.region.x; const v = y - p.region.y;
    const mi = u >= 0 && v >= 0 && u < p.region.w && v < p.region.h && m[Math.floor(((v + 0.5) / p.region.h) * MASK_SIZE) * MASK_SIZE + Math.floor(((u + 0.5) / p.region.w) * MASK_SIZE)] > 0;
    if (mi) inn++; else out++;
  }
  return [out, inn];
}
for (const id of ['eyesClosed', 'mouthOpen'] as const) {
  const p = plan(id); const full = defaultMask(p);
  // 半分だけ塗る（パーツが塗った所の外へはみ出す場合）も確かめる
  const half = full.slice(); paintMask(half, (p.old[0].box.x + p.old[0].box.w * 0.2 - p.region.x) / p.region.w * MASK_SIZE, (p.old[0].box.y - p.region.y) / p.region.h * MASK_SIZE, 26, false);
  for (const [name, m] of [['はじめの塗り', full], ['一部だけ塗る', half]] as const) {
    const parts = cutVariant(p, fakeAi(p, m), m); const slots = p.old.map((o) => o.slot);
    const next = wear(addParts(c, p, parts), p.kind.variant, slots);
    const [out, inn] = outside(p, m, draw(c), draw(next));
    check(`${p.kind.label}・${name}: 塗った所の外は 1 画素も変わらない`, out === 0 && inn > 50, `外 ${out}・中 ${inn}`);
  }
}

// ---- 3. 切り出しの質 -----------------------------------------------------------------------------
{
  const p = plan('eyesClosed'); const m = defaultMask(p); const parts = cutVariant(p, fakeAi(p, m), m);
  for (const x of parts) {
    const b = p.old.find((o) => o.slot === x.slot)!.box;
    check(`${x.slot}: 線だけが残る（ざらつきと肌は透明）`, Math.abs(x.image.height - 5) <= 2 && Math.abs(x.image.width - b.w) <= 3 && Math.abs(x.y - (b.y + b.h * 0.6)) <= 5, `${x.image.width}×${x.image.height} @${x.x},${x.y}・元 ${b.w}×${b.h}`);
    const mid = ((x.image.height >> 1) * x.image.width + (x.image.width >> 1)) * 4;
    check(`${x.slot}: 色のずれを戻す`, Math.abs(x.image.data[mid] - 40) <= 4 && Math.abs(x.image.data[mid + 1] - 20) <= 4 && x.image.data[mid + 3] === 255, [...x.image.data.slice(mid, mid + 4)].join(','));
  }
  // 何も描かれていない返事（肌だけ）
  const blank = renderFrame(p.skin, p.region, { background: [238, 238, 240] });
  check('肌だけの返事からは作らない', cutVariant(p, blank, m).length === 0);
  // 大きさの違う返事（768）でも位置が合う
  const big = cutVariant(p, planImage({ ...p, face: p.face }, 768), m);
  const next = wear(addParts(c, p, big), p.kind.variant, ['eyeL', 'eyeR']); const a = draw(c); const b = draw(next);
  let far = 0; let sum = 0; for (let i = 0; i < a.data.length; i += 4) { const d = Math.abs(a.data[i] - b.data[i]); sum += d; if (d > 100) far++; }
  check('同じ絵が返れば、替えてもほぼ同じ', far < 200, `大きく違う画素 ${far}・合計 ${sum}`);
}

// ---- 4. 足し方 -----------------------------------------------------------------------------------
{
  const p = plan('eyesClosed'); const m = defaultMask(p); const parts = cutVariant(p, fakeAi(p, m), m);
  const one = addParts(c, p, parts); const two = addParts(one, p, parts);
  const tags = two.slots.eyeL.variants.map((v) => variantTag(v.name));
  check('「閉じ」の印が付く（まばたきが使う）', variantTag(p.kind.variant) === 'closed' && variantTag(VARIANT_KINDS.find((k) => k.id === 'mouthOpen')!.variant) === 'open');
  check('後から足した「閉じ」が先に選ばれる・出している絵は変わらない', two.slots.eyeL.variants.findIndex((v) => variantTag(v.name) === 'closed') < tags.lastIndexOf('closed')
    && two.slots.eyeL.variants.find((v) => variantTag(v.name) === 'closed')!.id !== one.slots.eyeL.variants.find((v) => variantTag(v.name) === 'closed')!.id
    && two.slots.eyeL.variants[two.slots.eyeL.active].id === c.slots.eyeL.variants[c.slots.eyeL.active].id, JSON.stringify(two.slots.eyeL.variants.map((v) => v.name)));
  // 足した知らせは、付いた後の名前（番号が付く事がある）
  const again = cutVariant(p, fakeAi(p, m), m); const twice = addParts(one, p, again);
  check('足した名前: 初めは「閉じ（AI）」・もう 1 度足すと「閉じ（AI） 2」（両目で同じなら 1 つ）', addedNames(one, parts) === '「閉じ（AI）」' && addedNames(twice, again) === '「閉じ（AI） 2」', `${addedNames(one, parts)} ${addedNames(twice, again)}`);
  const lone = addVariant(c, 'eyeL', p.kind.variant, c.slots.eyeL.variants[0].image, 0, 0);
  check('足した名前: 片目だけに同じ名前が在れば、2 つとも書く', addedNames(addParts(lone, p, again), again) === '「閉じ（AI） 2」「閉じ（AI）」', addedNames(addParts(lone, p, again), again));
  let full = c; for (let i = 0; i < 60; i++) full = addParts(full, p, parts);
  check('数の上限で止まる（片目だけ増えない）', addParts(full, p, parts) === full && full.slots.eyeL.variants.length === full.slots.eyeR.variants.length, String(full.slots.eyeL.variants.length));
}

// ---- 5. ComfyUI の状態 ---------------------------------------------------------------------------
{
  const f = (status: number, body: unknown): typeof fetch => (async () => new Response(JSON.stringify(body), { status })) as typeof fetch;
  const base = 'http://127.0.0.1:5181';
  const r = await faceAiStatus({ baseUrl: base, fetch: f(200, { state: 'ready', checkpoints: ['a.safetensors', 3], workflows: [{ id: 'mine', name: 'x', inputs: ['image', 'image2'], mask: true }] }) });
  check('使える', r.state === 'ready' && r.checkpoints.length === 1 && r.workflows[0].mask === true && !isPairWorkflow(r.workflows[0]));
  check('ComfyUI が動いていない', (await faceAiStatus({ baseUrl: base, fetch: f(200, { state: 'not_running', reason: 'x' }) })).state === 'not_running');
  check('古い AI サーバ', (await faceAiStatus({ baseUrl: base, fetch: f(404, {}) })).state === 'old_server');
  check('届かない', (await faceAiStatus({ baseUrl: base, fetch: (async () => { throw new TypeError('x'); }) as typeof fetch })).state === 'no_server');
  check('外の場所へは聞かない', (await faceAiStatus({ baseUrl: 'https://example.com', fetch: (async () => { throw new Error('呼ばれた'); }) as typeof fetch })).state === 'no_server');
}

console.log(`\n${passes} passed, ${failures} failed`);
if (failures) process.exit(1);
