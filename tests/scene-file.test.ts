// Run with: node --experimental-strip-types --no-warnings tests/scene-file.test.ts
// 11 動画の作品のファイル（.amscene）の試験: 保存して開くと同じ・壊れたファイルや変な値でも、断るか範囲の中に直す。PNG は偽物（画素をそのまま）。
import { newMotion } from '../src/rig/motion-edit.ts';
import type { PngCodec, RigCharacter } from '../src/rig/types.ts';
import * as E from '../src/scene/edit.ts';
import { packScene, unpackScene } from '../src/scene/package.ts';
import { sampleProject } from '../src/scene/sample.ts';
import { layoutOf, planFrame } from '../src/scene/timeline.ts';
import {
  CUT_MAX, CUT_MIN, FRAME_MAX, FRAME_MIN, SCENE_FPS, SCENE_MAX_CAST, SCENE_MAX_CLIPS, SCENE_MAX_CUTS, SCENE_MAX_IMAGES, SCENE_MAX_ITEMS, SCENE_MAX_KEYS, SCENE_MAX_LINES,
  SCENE_MAX_SECONDS, SCENE_MAX_SOUNDS, SCENE_NAME_MAX, SCENE_TEXT_MAX, SceneError, TRANSITIONS,
} from '../src/scene/types.ts';
import type { ActorItem, SceneProject, SoundClip } from '../src/scene/types.ts';
import { unzip } from '../src/util/unzip.ts';
import { zipStore } from '../src/util/zip.ts';

let passes = 0;
let failures = 0;
function check(name: string, ok: boolean, detail = ''): void {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
  if (ok) passes++; else failures++;
}
function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => { s = (s + 0x6d2b79f5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
// 偽の PNG: 大きさ 8 バイト + 画素をそのまま
const png: PngCodec = {
  async encode(img) {
    const out = new Uint8Array(8 + img.data.length); const v = new DataView(out.buffer);
    v.setUint32(0, img.width); v.setUint32(4, img.height); out.set(img.data, 8);
    return out;
  },
  async decode(b) {
    const v = new DataView(b.buffer, b.byteOffset, b.byteLength); const width = v.getUint32(0); const height = v.getUint32(4);
    if (b.length !== 8 + width * height * 4) throw new Error('PNG ではありません');
    return { width, height, data: new Uint8ClampedArray(b.subarray(8)) };
  },
};
const must = (r: E.Added): { p: SceneProject; id: string } => { if (r.id === null) throw new Error('足せませんでした'); return { p: r.p, id: r.id }; };
/** 値の比べ（鍵の順は見ない・undefined の鍵は無いのと同じ・画素やバイトは中身で）。違う所の道を返す。 */
function diff(a: unknown, b: unknown, path = ''): string | null {
  if (Object.is(a, b)) return null;
  if (ArrayBuffer.isView(a) && ArrayBuffer.isView(b)) return a.constructor === b.constructor && Buffer.compare(new Uint8Array(a.buffer, a.byteOffset, a.byteLength), new Uint8Array(b.buffer, b.byteOffset, b.byteLength)) === 0 ? null : `${path}（中身）`;
  if (typeof a !== 'object' || typeof b !== 'object' || !a || !b || Array.isArray(a) !== Array.isArray(b)) return `${path}: ${String(a)} → ${String(b)}`;
  const x = a as Record<string, unknown>; const y = b as Record<string, unknown>;
  for (const k of new Set([...Object.keys(x), ...Object.keys(y)])) { const d = diff(x[k], y[k], `${path}.${k}`); if (d) return d; }
  return null;
}

/** 絵・音・声・揺れ・キー・自分の動きまで、ひととおり入れた作品。 */
const FULL = ((): SceneProject => {
  let p = sampleProject(); const [c1, c2, c3] = p.cuts.map((c) => c.id); const a = p.cuts[1].items[0].id;
  const i = must(E.addImage(p, { name: '町の絵', mime: 'image/webp', bytes: Uint8Array.from({ length: 777 }, (_, k) => (k * 7) & 255), width: 321, height: 123 })); p = i.p;
  const s = must(E.addSound(p, { name: '鐘', mime: 'audio/mpeg', bytes: Uint8Array.from({ length: 999 }, (_, k) => (k * 13) & 255), duration: 1.234 })); p = s.p;
  p = E.setCut(p, c1, { bg: { kind: 'image', imageId: i.id, blur: 0.01, fit: 'contain', scale: 1.7, x: 0.2 } });
  p = must(E.addImageItem(p, c2, i.id)).p; p = must(E.addShake(p, c2, 1.5, { amp: 0.05 })).p;
  p = must(E.addClip(p, c2, s.id, 0.7)).p; p = must(E.addClip(p, null, s.id, 0.4)).p;
  p = E.place(p, c2, a, 1, { x: 0.7, flip: true, alpha: 0.5 }, true); p = E.setKeyEase(p, c2, a, 1, 'step'); p = E.camera(p, c3, 0.5, { zoom: 2, rot: -12 }, true);
  p = E.setLineVoice(p, c2, p.cuts[1].lines[0].id, { mime: 'audio/wav', bytes: Uint8Array.from([1, 2, 3, 4]), duration: 2.1, voice: { text: 'やあ', speaker: 3, speed: 1.2 }, mouth: [{ t: 0, tag: 'closed' }, { t: 0.2, tag: 'open' }, { t: 1.9, tag: 'closed' }] });
  p = E.setCastVoice(p, p.cast[0].id, { speaker: 8, speed: 0.9 });
  p = E.setProject(p, { name: '作品 "1" \\ 😀', fps: 24, ducking: 0.25, subtitle: { ...p.subtitle, look: 'box', font: 'maru', typing: true, showSpeaker: true, color: '#12abef' } });
  const m = newMotion('front', { name: '自分の動き', duration: 1.5, loop: true, id: 'user-00000001' });
  p = { ...p, cast: p.cast.map((c, k) => (k === 0 ? { ...c, motions: [{ ...m, tracks: [{ bone: 'head', prop: 'rot' as const, keys: [{ t: 0, v: 0 }, { t: 0.7, v: 12 }, { t: 1.5, v: 0 }] }] }] } : c)) };
  p = E.putMotion(p, c2, a, 3, 'user-00000001').p;
  return E.shiftItem(must(E.splitCut(p, c2, 4)).p, c2, a, 1);
})();
const FILE = await packScene(FULL, png);

// ---- 往復 ----
{
  const seen: number[] = [];
  const { project: q, notes } = await unpackScene(FILE, png, (d, t) => { if (d > t) throw new Error('進みすぎ'); seen.push(d); });
  check('往復: 知らせなしで開ける・進み具合が最後まで行く', notes.length === 0 && seen.at(-1) === FULL.cast.length, notes.join());
  for (const k of ['name', 'width', 'height', 'fps', 'ducking', 'subtitle', 'ending', 'music', 'images', 'sounds', 'nextId', 'version'] as const) { const d = diff(FULL[k], q[k], k); if (d) check(`往復: ${k}`, false, d); }
  check('往復: 作品の設定・絵・音・BGM が同じ（ファイルの中身も）', q.images[0].bytes.length === 777 && q.sounds.length === 2);
  const c = diff(FULL.cuts, q.cuts, 'cuts'); check('往復: カットの中身が全部同じ（背景・人・キー・カメラ・揺れ・セリフ・口・音）', c === null, c ?? '');
  const pick = (r: RigCharacter): unknown => ({ slots: r.slots, joints: r.joints, skins: r.skins, w: r.width, h: r.height, view: r.view, z: r.z });
  const m = FULL.cast.map((x, i) => diff(pick(x.character), pick(q.cast[i].character), `cast${i}`) ?? diff(x.motions, q.cast[i].motions, `motions${i}`) ?? diff({ id: x.id, name: x.name, voice: x.voice }, { id: q.cast[i].id, name: q.cast[i].name, voice: q.cast[i].voice }) ?? diff(x.template.joints, q.cast[i].template.joints)).find(Boolean);
  check('往復: 出演者（画素・関節・着せ替え・自分の動き・声）が同じ', !m && q.cast.length === 2, m ?? '');
  // 入れ子の ZIP（.amchar）と JSON は開いてから比べる（鍵の並びの違いは見ない）
  const look = async (b: Uint8Array): Promise<Record<string, unknown>> => { const out: Record<string, unknown> = {}; for (const f of await unzip(b)) out[f.name] = f.name.endsWith('.amchar') ? await look(f.data) : f.name.endsWith('.json') ? JSON.parse(new TextDecoder().decode(f.data)) : f.data; return out; };
  const e = diff(await look(FILE), await look(await packScene(q, png)), 'file'); check('往復: 開いてもう一度保存しても、中身は同じ', e === null, e ?? '');
  const names = (await unzip(FILE)).map((f) => f.name);
  check('中身: project.json・出演者・絵・音が決まった名前で入る', names[0] === 'project.json' && FULL.cast.every((x) => names.includes(`cast/${x.id}.amchar`)) && names.includes(`images/${FULL.images[0].id}`) && FULL.sounds.every((x) => names.includes(`sounds/${x.id}`)));
  const loose = must(E.addSound(FULL, { name: '古い声', mime: 'audio/wav', bytes: new Uint8Array(9), duration: 1, voice: { text: '', speaker: 0, speed: 1 } })).p;
  const kept = must(E.addSound(loose, { name: '使っていない音', mime: 'audio/wav', bytes: new Uint8Array(9), duration: 1 })).p;
  const got = (await unpackScene(await packScene(kept, png), png)).project.sounds.map((s) => s.name);
  check('使っていない声は保存しない・自分で入れた音は残す', got.length === 3 && got.includes('使っていない音') && !got.includes('古い声'));
}

// ---- 道具: project.json を書き換えて開く ----
type Doc = Record<string, unknown>;
const PARTS = await unzip(FILE);
const BASE = JSON.parse(new TextDecoder().decode(PARTS.find((f) => f.name === 'project.json')!.data)) as Doc;
const zipOf = (json: string, drop: (name: string) => boolean = () => false): Uint8Array => zipStore([{ name: 'project.json', data: new TextEncoder().encode(json) }, ...PARTS.filter((f) => f.name !== 'project.json' && !drop(f.name))]);
// JSON に書けない 1e999（読むと無限大）は、目印の文字を後で置き換える
const HUGE = '@@1e999@@';
const text = (d: unknown): string => JSON.stringify(d).replaceAll(`"${HUGE}"`, '1e999');
const edited = (f: (d: Doc) => void): Doc => { const d = structuredClone(BASE); f(d); return d; };
type Result = { ok: true; p: SceneProject; notes: string[] } | { ok: false; code: string };
async function open(bytes: Uint8Array): Promise<Result> {
  try { const r = await unpackScene(bytes, png); return { ok: true, p: r.project, notes: r.notes }; } catch (e) { return { ok: false, code: e instanceof SceneError ? e.code : `SceneError ではない ${e instanceof Error ? `${e.name}: ${e.message}` : String(e)}` }; }
}
const openDoc = (d: unknown, drop?: (n: string) => boolean): Promise<Result> => open(zipOf(text(d), drop));
/** types.ts の約束に合わない所（無ければ空）。 */
function broken(p: SceneProject): string[] {
  const bad: string[] = [];
  const num = (what: string, v: number, lo: number, hi: number): void => { if (!(typeof v === 'number' && Number.isFinite(v) && v >= lo - 1e-9 && v <= hi + 1e-9)) bad.push(`${what} = ${v}`); };
  const len = (what: string, xs: readonly unknown[], max: number, min = 0): void => { if (xs.length > max || xs.length < min) bad.push(`${what} が ${xs.length} 個`); };
  const str = (what: string, s: string, max: number): void => { if (typeof s !== 'string' || [...s].length > max || /[\u0000-\u0009\u000b-\u001f]/.test(s)) bad.push(`${what} の文`); };
  const color = (what: string, s: string): void => { if (!/^#[0-9a-f]{6}$/.test(s)) bad.push(`${what} の色 ${s}`); };
  const up = (what: string, ts: readonly number[], strict = false): void => { if (ts.some((t, i) => i > 0 && (strict ? t <= ts[i - 1] : t < ts[i - 1]))) bad.push(`${what} の順`); };
  const ids: string[] = []; const id = (v: string): void => { ids.push(v); if (typeof v !== 'string' || !/^[a-z][a-z0-9]*$/.test(v)) bad.push(`id ${v}`); };
  num('幅', p.width, FRAME_MIN, FRAME_MAX); num('高さ', p.height, FRAME_MIN, FRAME_MAX); if (p.width % 2 || p.height % 2) bad.push('大きさが奇数');
  if (!SCENE_FPS.includes(p.fps)) bad.push(`速さ ${p.fps}`);
  str('作品の名前', p.name, SCENE_NAME_MAX); num('BGM を下げる量', p.ducking, 0, 1); num('終わり', p.ending.duration, 0, SCENE_MAX_SECONDS); num('字幕の大きさ', p.subtitle.size, 0.001, 1); color('字幕', p.subtitle.color); color('字幕の縁', p.subtitle.edge);
  len('出演者', p.cast, SCENE_MAX_CAST); len('絵', p.images, SCENE_MAX_IMAGES); len('音', p.sounds, SCENE_MAX_SOUNDS); len('カット', p.cuts, SCENE_MAX_CUTS, 1); len('BGM', p.music, SCENE_MAX_CLIPS);
  for (const c of p.cast) { id(c.id); str('出演者', c.name, SCENE_NAME_MAX); if (c.voice) { num('話者', c.voice.speaker, 0, Infinity); num('声の速さ', c.voice.speed, 0.1, 5); } }
  for (const a of p.images) { id(a.id); str('絵', a.name, SCENE_NAME_MAX); num('絵の幅', a.width, 1, 1e5); num('絵の高さ', a.height, 1, 1e5); if (!/^image\//.test(a.mime)) bad.push('絵の種類'); }
  for (const a of p.sounds) { id(a.id); str('音', a.name, SCENE_NAME_MAX); num('音の長さ', a.duration, 1e-9, 1e5); if (!/^(audio|video)\//.test(a.mime)) bad.push('音の種類'); }
  const clip = (c: SoundClip): void => {
    id(c.id); if (!p.sounds.some((s) => s.id === c.soundId)) bad.push('無い音'); num('音の始まり', c.start, -CUT_MAX, SCENE_MAX_SECONDS); num('音の頭', c.offset, 0, 1e5); if (c.duration !== null) num('音の区間', c.duration, 0.001, SCENE_MAX_SECONDS);
    num('音量', c.volume, 0, 2); num('大きくなる', c.fadeIn, 0, 60); num('小さくなる', c.fadeOut, 0, 60); if (typeof c.loop !== 'boolean') bad.push('繰り返し');
  };
  p.music.forEach(clip); up('BGM', p.music.map((m) => m.start));
  for (const c of p.cuts) {
    id(c.id); str('カット', c.name, SCENE_NAME_MAX); num('カットの長さ', c.duration, 1 / 60, CUT_MAX);
    const b = c.bg; color('背景', b.color); color('背景 2', b.color2); num('背景の倍率', b.scale, 0.1, 3); num('背景 x', b.x, 0, 1); num('背景 y', b.y, 0, 1); num('背景の奥行き', b.depth, -0.5, 1); num('ぼかし', b.blur, 0, 1);
    if (b.imageId !== null && !p.images.some((a) => a.id === b.imageId)) bad.push('無い背景'); if (b.kind === 'image' && !b.imageId) bad.push('絵の無い背景');
    if (!TRANSITIONS.some((t) => t.id === c.transition.kind)) bad.push('切り替え'); num('切り替え', c.transition.duration, 0, 5);
    len('カメラ', c.camera, SCENE_MAX_KEYS, 1); up('カメラ', c.camera.map((k) => k.t), true);
    for (const k of c.camera) { num('カメラ t', k.t, 0, CUT_MAX); num('カメラ x', k.x, -1, 2); num('カメラ y', k.y, -1, 2); num('寄り', k.zoom, 0.3, 6); num('傾き', k.rot, -360, 360); }
    len('置いた物', c.items, SCENE_MAX_ITEMS); len('セリフ', c.lines, SCENE_MAX_LINES); len('揺れ', c.shakes, SCENE_MAX_CLIPS); len('効果音', c.sounds, SCENE_MAX_CLIPS);
    for (const i of c.items) {
      id(i.id); str('置いた物', i.name, SCENE_NAME_MAX); num('奥行き', i.depth, -0.5, 1); len('キー', i.keys, SCENE_MAX_KEYS, 1); up('キー', i.keys.map((k) => k.t), true);
      for (const k of i.keys) { num('キー t', k.t, 0, CUT_MAX); num('x', k.x, -2, 3); num('y', k.y, -2, 3); num('大きさ', k.size, 0.02, 6); num('回転', k.rot, -3600, 3600); num('濃さ', k.alpha, 0, 1); if (typeof k.flip !== 'boolean') bad.push('反転'); }
      if (i.kind === 'image') { if (!p.images.some((a) => a.id === i.imageId)) bad.push('無い絵'); continue; }
      const m = p.cast.find((x) => x.id === i.castId); if (!m) { bad.push('居ない人'); continue; }
      if (i.skinId !== null && !m.character.skins.some((s) => s.id === i.skinId)) bad.push('無い着せ替え');
      len('動き', i.motions, SCENE_MAX_CLIPS); up('動き', i.motions.map((x) => x.start)); num('影', i.shadow, 0, 1); num('呼吸', i.auto.breath, 0, 5); num('まばたき', i.auto.blink, 0, 5); num('髪', i.auto.sway, 0, 5);
      for (const x of i.motions) { id(x.id); num('動きの始まり', x.start, -SCENE_MAX_SECONDS, CUT_MAX); num('動きの速さ', x.speed, 0.1, 5); num('つなぎ', x.blend, 0, 2); if (x.motionId !== null && typeof x.motionId !== 'string') bad.push('動きの id'); }
    }
    up('セリフ', c.lines.map((l) => l.start));
    for (const l of c.lines) {
      id(l.id); str('セリフ', l.text, SCENE_TEXT_MAX); str('話し手', l.speaker, SCENE_NAME_MAX); num('セリフの始まり', l.start, 0, CUT_MAX); num('セリフの長さ', l.duration, 0.001, CUT_MAX); num('声の音量', l.volume, 0, 2);
      if (l.actorId !== null && !c.items.some((i) => i.id === l.actorId && i.kind === 'actor')) bad.push('居ない話し手'); if (l.soundId !== null && !p.sounds.some((s) => s.id === l.soundId)) bad.push('無い声');
      up('口', l.mouth.map((k) => k.t)); if (l.mouth.some((k) => !Number.isFinite(k.t) || (k.tag !== 'open' && k.tag !== 'closed'))) bad.push('口');
    }
    for (const s of c.shakes) { id(s.id); num('揺れ', s.start, -30, CUT_MAX); num('揺れの長さ', s.duration, 0.01, CUT_MAX); num('振れ幅', s.amp, 0, 0.2); num('細かさ', s.freq, 1, 30); }
    c.sounds.forEach(clip);
  }
  if (new Set(ids).size !== ids.length) bad.push('id が重なる');
  if (ids.some((v) => Number(/\d+$/.exec(v)?.[0] ?? 0) >= p.nextId)) bad.push('次の番号が小さい');
  if (!bad.length) { const l = layoutOf(p); planFrame(p, l.frames - 1); if (!Number.isFinite(l.frames)) bad.push('コマ数'); }
  return bad;
}
check('（試験の道具）元の作品は約束どおり', broken(FULL).length === 0, broken(FULL).join());

// ---- 断るファイル ----
{
  const cases: [string, Uint8Array, string][] = [
    ['空のファイル', new Uint8Array(0), 'bad_file'], ['ZIP ではない', new TextEncoder().encode('これは ZIP ではありません。'.repeat(20)), 'bad_file'], ['途中で切れた', FILE.subarray(0, FILE.length >> 1), 'bad_file'], ['頭が欠けた', FILE.subarray(100), 'bad_file'],
    ['project.json が無い', zipStore([{ name: 'a.txt', data: new Uint8Array(3) }]), 'bad_file'], ['JSON ではない', zipOf('{"format":'), 'bad_file'], ['空の project.json', zipOf(''), 'bad_file'],
    ...['null', '[]', '3', '"amscene"', 'true'].map((j): [string, Uint8Array, string] => [`中身が ${j}`, zipOf(j), 'bad_file']),
    ['深すぎる JSON', zipOf('['.repeat(200000)), 'bad_file'],
    ['種類が違う', zipOf(text(edited((d) => { d.format = 'amchar'; }))), 'bad_file'], ['種類が無い', zipOf(text(edited((d) => { delete d.format; }))), 'bad_file'],
    ['新しい版', zipOf(text(edited((d) => { d.version = 2; }))), 'unsupported'],
    ...[0, -1, 1.5, '1', null, HUGE].map((v): [string, Uint8Array, string] => [`版が ${String(v)}`, zipOf(text(edited((d) => { d.version = v; }))), 'bad_file']),
    ...[[], null, {}, 'x', [null, 3]].map((v): [string, Uint8Array, string] => [`カットが ${JSON.stringify(v)}`, zipOf(text(edited((d) => { d.cuts = v; }))), 'bad_file']),
  ];
  const bad: string[] = [];
  for (const [n, b, want] of cases) { const r = await open(b); if (r.ok || r.code !== want) bad.push(`${n}: ${r.ok ? '開けた' : r.code}`); }
  check(`開けないファイル ${cases.length} 種: 理由の付いた SceneError で断る`, bad.length === 0, bad.join(' / '));
  const r = rng(11); let wrong = ''; let bent = 0;
  for (let i = 0; i < 120; i++) { const b = FILE.slice(); const n = 1 + Math.floor(r() * 4); for (let k = 0; k < n; k++) { const at = i % 2 ? Math.floor(r() * b.length) : b.length - 1 - Math.floor(r() * 800); b[at] = Math.floor(r() * 256); } const x = await open(b); if (!x.ok) { bent++; if (!['bad_file', 'too_large', 'unsupported'].includes(x.code)) wrong ||= x.code; } else if (broken(x.p).length) wrong ||= broken(x.p).join(); }
  check('でたらめに数バイト壊したファイル 120 個: SceneError 以外は出ない', !wrong && bent > 60, wrong || `断った ${bent}`);
}

// ---- 足りない・重なる・変な id ----
{
  const [m1, m2] = FULL.cast.map((c) => c.id); const img = FULL.images[0].id; const [s1] = FULL.sounds.map((s) => s.id);
  let r = await openDoc(BASE, (n) => n === `cast/${m1}.amchar`);
  check('出演者の絵が無い: 知らせて、その人だけ抜ける・ほかは開ける', r.ok && r.p.cast.map((c) => c.id).join() === m2 && r.notes.length === 1 && broken(r.p).length === 0 && r.p.cuts.length === FULL.cuts.length);
  r = await openDoc(BASE, (n) => n === `images/${img}`);
  check('絵が無い: 知らせて、背景は単色・置いた絵は抜ける', r.ok && r.p.images.length === 0 && r.notes.length === 1 && r.p.cuts[0].bg.kind === 'color' && broken(r.p).length === 0);
  r = await openDoc(BASE, (n) => n === `sounds/${s1}`);
  check('音が無い: 知らせて、効果音と BGM から抜ける', r.ok && r.p.sounds.length === 1 && r.p.music.length === 0 && r.notes.length === 1 && broken(r.p).length === 0);
  r = await openDoc(BASE, () => true);
  check('素材が 1 つも無くても開ける', r.ok && r.p.cast.length === 0 && r.p.cuts.length === FULL.cuts.length && broken(r.p).length === 0);
  const junk = PARTS.map((f) => (f.name.startsWith('cast/') ? { ...f, data: Uint8Array.from([1, 2, 3]) } : f));
  r = await open(zipStore(junk)); check('出演者のファイルが壊れている: 知らせて抜ける', r.ok && r.p.cast.length === 0 && r.notes.length === 2);
  const dup = edited((d) => { const cuts = d.cuts as Doc[]; cuts.push(structuredClone(cuts[1])); const items = cuts[1].items as Doc[]; items.push(structuredClone(items[0])); (cuts[2].lines as Doc[]).push({ ...(cuts[1].lines as Doc[])[0] }); (d.images as Doc[]).push({ ...(d.images as Doc[])[0] }); });
  r = await openDoc(dup); check('重なる id: 後の物を捨てて開く', r.ok && broken(r.p).length === 0 && r.p.cuts.length === FULL.cuts.length && r.p.images.length === 1, r.ok ? broken(r.p).join() : r.code);
  const odd = ['', ' ', 'C1', '1c', 'c-1', '../x', '__proto__', 'constructor!', 'c1\n', 'ｃ１', 'c'.repeat(99), 5, null, {}, ['c1']];
  const bad: string[] = [];
  for (const v of odd) {
    const x = await openDoc(edited((d) => { const cuts = d.cuts as Doc[]; cuts[0].id = v; (cuts[1].items as Doc[])[0].id = v; (cuts[1].lines as Doc[])[0].id = v; (d.images as Doc[])[0].id = v; (d.cast as Doc[])[1].id = v; (d.sounds as Doc[])[0].id = v; }));
    if (!x.ok || broken(x.p).length || x.p.cuts.length !== FULL.cuts.length - 1) bad.push(`${JSON.stringify(v)}: ${x.ok ? broken(x.p).join() : x.code}`);
  }
  check(`変な字の id ${odd.length} 種: その物だけ捨てて開く`, bad.length === 0, bad.join(' / '));
  r = await openDoc(edited((d) => { d.nextId = 1; }));
  const next = r.ok ? must(E.addCut(r.p, null)) : null;
  check('次の番号が小さすぎるファイル: 足した物の id が、ある物と重ならない', !!next && broken(next.p).length === 0);
}

// ---- 変な値 ----
{
  const many = (n: number, f: (i: number) => Doc): Doc[] => Array.from({ length: n }, (_, i) => f(i));
  const r = await openDoc(edited((d) => {
    const cuts = d.cuts as Doc[]; const item = (cuts[1].items as Doc[]).find((i) => i.kind === 'actor')!;
    item.keys = many(500, (i) => ({ t: (500 - i) / 10, x: i, y: -i, size: i, rot: i * 1e6, alpha: i }));
    item.motions = many(300, (i) => ({ id: `v9${i}`, motionId: 'x'.repeat(999), start: -i * 1e5, speed: 1e9, blend: -1 }));
    cuts[1].items = [item, ...many(50, (i) => ({ ...item, id: `n9${i}`, motions: [], keys: [] }))];
    cuts[1].lines = many(300, (i) => ({ id: `l9${i}`, text: 'あ'.repeat(5000), start: -5, duration: 1e9, volume: 99, mouth: [{ t: 2, tag: 'open' }, { t: 1, tag: 'closed' }, { t: 'x', tag: 'open' }, { t: 1, tag: 'zzz' }] }));
    cuts[2].camera = many(400, (i) => ({ t: i / 10, x: 1e9, y: -1e9, zoom: 0, rot: 1e9 })); cuts[2].shakes = many(300, (i) => ({ id: `k9${i}`, start: 1e9, duration: 0, amp: 9, freq: 0 }));
    d.cuts = [...cuts, ...many(500, (i) => ({ id: `c9${i}`, duration: 0.5 }))];
    d.music = many(300, (i) => ({ id: `e9${i}`, soundId: (d.sounds as Doc[])[0].id, start: 1e9, duration: -3, volume: -1 }));
  }));
  check('数の多すぎる・大きすぎる作品: 上限の中に収めて開く', r.ok && broken(r.p).length === 0 && r.p.cuts.length === SCENE_MAX_CUTS && r.p.cuts[1].items.length === SCENE_MAX_ITEMS && (r.p.cuts[1].items[0] as ActorItem).keys.length <= SCENE_MAX_KEYS, r.ok ? broken(r.p).slice(0, 6).join(' / ') : r.code);

  // 値を 1 つずつ・いくつも、変な物に取り替える
  const paths: (string | number)[][] = [];
  const walk = (v: unknown, at: (string | number)[]): void => {
    if (at.length) paths.push(at);
    if (Array.isArray(v)) v.forEach((x, i) => { if (i < 3) walk(x, [...at, i]); }); else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) walk(x, [...at, k]);
  };
  walk(BASE, []);
  const NASTY: unknown[] = [null, -1, 0, 1e308, -1e308, HUGE, 0.1 + 1e-17, 'x', '', '😀\u0000\n'.repeat(300), [], {}, true, false, [[[]]], { length: 5 }, { t: 1 }, '__proto__'];
  const set = (d: unknown, at: (string | number)[], v: unknown): void => { let o = d as Record<string | number, unknown>; for (const k of at.slice(0, -1)) { const n = o?.[k]; if (typeof n !== 'object' || n === null) return; o = n as Record<string | number, unknown>; } o[at.at(-1)!] = v; };
  const rnd = rng(42); const wrong = new Map<string, string>(); let opened = 0; let n = 0;
  const light = (name: string): boolean => name.startsWith('cast/') && n % 10 !== 0; // 出演者を読むのは 10 回に 1 回（時間のため）
  for (const [i, at] of paths.entries()) {
    const d = structuredClone(BASE); const v = NASTY[(i * 7 + Math.floor(rnd() * NASTY.length)) % NASTY.length]; set(d, at, structuredClone(v));
    n++; const x = await openDoc(d, light); const why = x.ok ? broken(x.p).join() : ['bad_file', 'unsupported', 'too_large'].includes(x.code) ? '' : x.code; if (x.ok) opened++;
    if (why) wrong.set(at.join('.'), `${JSON.stringify(v)?.slice(0, 20)} で ${why}`);
  }
  check(`値を 1 つだけ変な物に（${paths.length} か所）: 断るか、範囲の中に直して開く`, wrong.size === 0 && opened > paths.length * 0.9, [...wrong].slice(0, 5).map(([a, b]) => `${a}: ${b}`).join(' / '));
  wrong.clear();
  for (let i = 0; i < 400; i++) {
    const d = structuredClone(BASE); for (let k = 0; k < 1 + i / 8; k++) { const at = paths[Math.floor(rnd() * paths.length)]; if (at.length > 1) set(d, at, structuredClone(NASTY[Math.floor(rnd() * NASTY.length)])); }
    n++; const x = await openDoc(d, light); const why = x.ok ? broken(x.p).join() : ['bad_file', 'unsupported', 'too_large'].includes(x.code) ? '' : x.code; if (why) wrong.set(String(i), why);
  }
  check('値をいくつもまとめて変な物に（400 通り）: 断るか、範囲の中に直して開く', wrong.size === 0, [...wrong].slice(0, 5).map(([, b]) => b).join(' / '));
}

// ---- 約束と違う所 ----
{
  const evil = { toString: 1, valueOf: 1 };
  const a = await openDoc(edited((d) => { (d.images as Doc[])[0].mime = evil; })); const b = await openDoc(edited((d) => { (d.sounds as Doc[])[0].mime = evil; }));
  check('種類（mime）が文字でない素材でも、SceneError 以外は出ない', [a, b].every((r) => r.ok || !r.code.startsWith('SceneError ではない')), [a, b].map((r) => (r.ok ? '開けた' : r.code)).join(' / '));
  const c = await openDoc(edited((d) => { (d.cuts as Doc[])[0].duration = 0; }));
  check('長さ 0 のカットは、いちばん短い長さに直る', c.ok && c.p.cuts[0].duration >= CUT_MIN - 1e-9, c.ok ? `${c.p.cuts[0].duration.toFixed(4)} 秒（下限 ${CUT_MIN}）` : c.code);
  const e = await openDoc(edited((d) => { d.cuts = [120, 120, 120, 120, 120, 0.9].map((duration, i) => ({ id: `c${i + 1}`, duration })); }));
  check('開いた作品の長さは、全体の上限を越えない', e.ok && layoutOf(e.p).seconds <= SCENE_MAX_SECONDS, e.ok ? `${layoutOf(e.p).seconds} 秒・知らせ ${e.notes.length}` : e.code);
}

// ---- 自分の動きが多すぎて入りきらない時（pro-contract.md §13.3）----
{
  const one = FULL.cuts.flatMap((c) => c.items).find((i): i is ActorItem => i.kind === 'actor')!;
  const own = (i: number, name: string) => ({ ...newMotion('front', { name: '動き', duration: 1, loop: false, id: `user-many${String(i).padStart(4, '0')}` }), name });
  /** 出演者の自分の動きを 6 つにして、最後の動きをカットで使う。 */
  const withOwn = (name: string): SceneProject => {
    const motions = Array.from({ length: 6 }, (_, i) => own(i, name));
    return { ...FULL, cast: FULL.cast.map((m) => (m.id === one.castId ? { ...m, motions } : m)), cuts: FULL.cuts.map((c) => ({ ...c, items: c.items.map((i) => (i.id === one.id && i.kind === 'actor' ? { ...i, motions: i.motions.map((m) => ({ ...m, motionId: 'user-many0005' })) } : i)) })) };
  };
  const idsOf = async (p: SceneProject): Promise<{ ids: string; notes: string }> => {
    let notes = '';
    const r = await unpackScene(await packScene(p, png, undefined, (n) => { notes = n.join('。'); }), png);
    return { ids: r.project.cast.find((m) => m.id === one.castId)!.motions.map((m) => m.id.slice(-1)).join(''), notes };
  };
  const fits = await idsOf(withOwn('動き'));
  check('どれも入る時は、使っている動きが後ろに在っても並びを変えない・知らせない', fits.ids === '012345' && fits.notes === '', JSON.stringify(fits));
  const over = await idsOf(withOwn('x'.repeat(5 * 1024 * 1024)));
  check('入りきらない時は、カットで使っている動きを先に入れて、入らなかった数を .amchar と同じ文で返す', over.ids === '5012' && over.notes === '自分の動きのうち 2 個は大きすぎて入りませんでした', JSON.stringify(over));
}

// ---- 保存の worker は、入らなかった物の知らせを返す（pro-contract.md §13.3）----
{
  let hear: (e: { data: unknown }) => void = () => {}; const waiting = new Map<number, (m: { type: string; notes?: string[]; data?: Uint8Array }) => void>();
  (globalThis as { self?: unknown }).self = { addEventListener: (_: string, cb: typeof hear) => { hear = cb; }, postMessage: (m: { id: number; type: string; notes?: string[]; data?: Uint8Array }) => { if (m.type !== 'progress') waiting.get(m.id)?.(m); } };
  await import('../src/scene/scene-worker.ts');
  const packed = (id: number, project: SceneProject) => new Promise<{ type: string; notes?: string[]; data?: Uint8Array }>((res) => { waiting.set(id, res); hear({ data: { id, type: 'pack', project } }); });
  const cast = FULL.cast.map((m, k) => (k ? m : { ...m, motions: Array.from({ length: 6 }, (_, i) => ({ ...newMotion('front', { name: '動き', duration: 1, loop: false, id: `user-many000${i}` }), name: 'x'.repeat(5 * 1024 * 1024) })) }));
  const all = await packed(1, FULL), over = await packed(2, { ...FULL, cast });
  check('保存の worker: 入らなかった動きの数を知らせに入れて返す・全部入れば何も言わない', all.type === 'file' && all.notes?.length === 0 && over.type === 'file' && over.notes?.join() === '自分の動きのうち 2 個は大きすぎて入りませんでした', JSON.stringify([all.notes, over.type, over.notes]));
}

console.log(`\n${passes} passed, ${failures} failed`);
if (failures) process.exit(1);
