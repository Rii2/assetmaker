// Run with: node --experimental-strip-types --no-warnings tests/scene-pro.test.ts
// 11 動画の強化（docs/assetmaker/pro-contract.md §7）の試験 1: 新しい項目（表情の段・衣装の切り替え・口の形・目印・拍）の無い作品が、今までと同じ事。
// 目印（sha256 の頭 12 字）は、変える前のコード（abe2f46）で取った値。素体の人形・組み込みの動き・サンプルの作品・描き方をわざと変えた時は、FAIL の行の後ろに出る新しい値へ書き換える。
// 姿勢と描く命令の目印は、動きとセリフを読む時刻に 1e-6 秒を足した時（§13.7）に取り直した値。絵の替わるコマはどれも前と同じで、絵の位置の差は最大 0.01 画素。
// 声の無いセリフの口は、形が付く前の作り方（scene-old-mouth.ts）で入れる: 今の guessMouth は形（新しい項目）を付けるため。目印の値は変えていない。
// ほかの試験: scene-pro-fix（直した不具合・動きの受け取り）・scene-pro-face（表情の段・衣装・口の形）・scene-pro-file（保存と、項目の漏れ）・scene-pro-bulk（目印・拍・収録の声）。
import { createHash } from 'node:crypto';
import { buildMannequin } from '../src/rig/mannequin.ts';
import { newMotion } from '../src/rig/motion-edit.ts';
import { BUILTIN_TEMPLATES } from '../src/rig/templates.ts';
import type { PngCodec, RigCharacter, SolvedPose } from '../src/rig/types.ts';
import * as E from '../src/scene/edit.ts';
import { packScene, unpackScene } from '../src/scene/package.ts';
import { ScenePainter } from '../src/scene/paint.ts';
import type { Ctx2D, PaintEnv } from '../src/scene/paint.ts';
import { PoseTrack, castMotions } from '../src/scene/pose-track.ts';
import type { TrackInput } from '../src/scene/pose-track.ts';
import { sampleProject } from '../src/scene/sample.ts';
import { buildRows, snapTargets } from '../src/scene/timeline-model.ts';
import type { ActorItem, MouthKey, SceneProject } from '../src/scene/types.ts';
import { oldMouths } from './scene-old-mouth.ts';
import { removePresetHands } from './without-hands.ts';

removePresetHands(); // 目印は、手の形を足す前に取った値（手の形は rig-hands.test.ts で見る）

let passes = 0;
let failures = 0;
function check(name: string, ok: boolean, detail = ''): void {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
  if (ok) passes++; else failures++;
}
const must = (r: E.Added): { p: SceneProject; id: string } => { if (r.id === null) throw new Error('足せませんでした'); return { p: r.p, id: r.id }; };
const hash = (s: string | Uint8Array): string => createHash('sha256').update(s).digest('hex').slice(0, 12);
/** 1/1,000,000 に丸めた JSON の目印（計算の順だけが違う端数は見ない）。 */
const near = (v: unknown): string => hash(JSON.stringify(v, (_k, x: unknown) => (typeof x === 'number' ? Math.round(x * 1e6) / 1e6 || 0 : x)));
/** JSON そのままの目印。 */
const raw = (v: unknown): string => hash(JSON.stringify(v));
const same = (name: string, got: string, want: string): void => check(name, got === want, got === want ? '' : `${got}（変える前は ${want}）`);

/** 画素をそのまま持つ偽の PNG（大きさ 8 バイト + 画素）。 */
const png: PngCodec = {
  async encode(img) { const out = new Uint8Array(8 + img.data.length); const v = new DataView(out.buffer); v.setUint32(0, img.width); v.setUint32(4, img.height); out.set(img.data, 8); return out; },
  async decode(b) { const v = new DataView(b.buffer, b.byteOffset, b.byteLength); return { width: v.getUint32(0), height: v.getUint32(4), data: new Uint8ClampedArray(b.subarray(8)) }; },
};
/** 描く命令と、入れた値を全部書きとめる偽の canvas。 */
function recorder(ops: unknown[]): Ctx2D {
  const state: Record<string, unknown> = { font: '10px x', globalAlpha: 1, fillStyle: '', strokeStyle: '', filter: 'none', lineWidth: 1, imageSmoothingEnabled: true };
  const plain = (v: unknown): unknown => (typeof v === 'object' || typeof v === 'function' ? (v as { mark?: string } | null)?.mark ?? '物' : v);
  return new Proxy({}, {
    get: (_t, k: string) => (k in state ? state[k] : k === 'measureText' ? (s: string) => ({ width: [...s].length * 10 }) : (...a: unknown[]) => {
      ops.push([k, ...a.map(plain)]);
      return k.startsWith('create') ? { addColorStop: (o: number, c: string) => { ops.push(['stop', o, c]); } } : undefined;
    }),
    set: (_t, k: string, v: unknown) => { state[k] = v; ops.push(['=', k, plain(v)]); return true; },
  }) as Ctx2D;
}

/** 絵の写しを作る所の偽物（どの絵を描いたかは、画素の目印で分かる）。WebGL は無い。 */
class FakeCanvas {
  mark = '';
  getContext(k: string): unknown { return k === '2d' ? { putImageData: (d: { data: Uint8ClampedArray }) => { this.mark = hash(new Uint8Array(d.data)); } } : null; }
  transferToImageBitmap(): unknown { return { mark: this.mark, close: () => {} }; }
}
Object.assign(globalThis, { OffscreenCanvas: FakeCanvas, ImageData: class { data: Uint8ClampedArray; constructor(d: Uint8ClampedArray) { this.data = d; } } });

const input = (p: SceneProject, cut: number, item: number): TrackInput => { const c = p.cuts[cut]; const it = c.items[item] as ActorItem; return { member: p.cast.find((m) => m.id === it.castId)!, item: it, lines: c.lines.filter((l) => l.actorId === it.id), fps: p.fps }; };
const look = (s: SolvedPose): unknown => s.items.map((i) => [i.slot, i.attachment.id, i.m, i.alpha, i.mesh ? Array.from(i.mesh.xy) : 0]);
/** そのカットの全員の姿勢と絵の並び（every コマごと）。 */
const poses = (p: SceneProject, cut: number, every = 4): string => near(p.cuts[cut].items.map((it, i) => {
  if (it.kind !== 'actor') return 0;
  const t = new PoseTrack(input(p, cut, i)); const n = Math.round(p.cuts[cut].duration * p.fps) + 10; const out: unknown[] = [];
  for (let f = 0; f < n; f += every) out.push([t.pose(f), look(t.solve(f))]);
  return out;
}));

// ---- 作品 ----
const S = oldMouths(sampleProject());
const [, c2, c3] = S.cuts.map((c) => c.id);
const withArt = (p: SceneProject, i: number, f: (c: RigCharacter) => RigCharacter): SceneProject => ({ ...p, cast: p.cast.map((m, k) => (k === i ? { ...m, character: f(m.character) } : m)) });
/** ハルの口: 「閉じ」「開き」の 2 枚。 */
const talker = withArt(S, 1, (c) => { const v = c.slots.mouth.variants[0]; return { ...c, slots: { ...c.slots, mouth: { ...c.slots.mouth, variants: [{ ...v, id: 'mouth-c', name: '閉じ' }, { ...v, id: 'mouth-o', name: '開き' }] } } }; });
/** 口の絵が 1 枚だけ。 */
const plain = withArt(S, 1, (c) => ({ ...c, slots: { ...c.slots, mouth: { ...c.slots.mouth, variants: [c.slots.mouth.variants[0]] } } }));
/** 24 秒の声（口パクの区切りをまたぐ）。 */
const long = ((): SceneProject => {
  const mouth: MouthKey[] = Array.from({ length: 96 }, (_, i) => ({ t: i / 4, tag: i % 2 ? 'closed' as const : 'open' as const }));
  const p = E.setCutDuration(talker, c2, 30);
  return { ...E.setLine(p, c2, p.cuts[1].lines[1].id, { start: 0.4, duration: 24, mouth }), fps: 12 };
})();
/** 向きと体の違う人形たち（着せ替え・動きの速さと混ぜ・話す動き・2 つのセリフ）。 */
const crowd = (['side-standard', 'quarter-standard', 'beast-front', 'quad-standard'] as const).map((id): [string, SceneProject] => {
  const t = BUILTIN_TEMPLATES.find((x) => x.id === id)!; const m = must(E.addCast(E.newProject({ fps: 24 }), { name: '人', character: buildMannequin(t), template: t })); const a = must(E.addActor(m.p, 'c1', m.id));
  const list = castMotions(m.p.cast[0]); let p = a.p;
  p = E.setItem(p, 'c1', a.id, { skinId: m.p.cast[0].character.skins[1]?.id ?? null });
  p = E.putMotion(p, 'c1', a.id, 0.6, list[1].id).p; const r = E.putMotion(p, 'c1', a.id, 1.5, list[list.length >> 1].id); p = E.setMotion(r.p, 'c1', a.id, r.id!, { speed: 1.7, blend: 0.5 });
  const x = must(E.addLine(p, 'c1', 0.3, { text: 'こんにちは。', actorId: a.id })); p = must(E.addLine(x.p, 'c1', 2, { text: 'さあ、行こう！', actorId: a.id })).p;
  return [id, oldMouths(p)];
});
/** 絵・音・声・揺れ・効果・キー・自分の動き・分けたカットまで、ひととおり入れた作品（新しい項目は無い）。 */
const FULL = ((): SceneProject => {
  let p = talker; const a = p.cuts[1].items[0].id;
  const i = must(E.addImage(p, { name: '町', mime: 'image/webp', bytes: Uint8Array.from({ length: 77 }, (_, k) => (k * 7) & 255), width: 321, height: 123 })); p = i.p;
  const s = must(E.addSound(p, { name: '鐘', mime: 'audio/mpeg', bytes: Uint8Array.from({ length: 99 }, (_, k) => (k * 13) & 255), duration: 1.234 })); p = s.p;
  p = must(E.addImageItem(p, c2, i.id)).p; p = must(E.addShake(p, c2, 1.5, { amp: 0.05 })).p; p = must(E.addEffect(p, c2, 1, 'focus')).p; p = must(E.addClip(p, c2, s.id, 0.7)).p; p = must(E.addClip(p, null, s.id, 0.4)).p;
  p = E.place(p, c2, a, 1, { x: 0.7, flip: true, alpha: 0.5 }, true); p = E.setKeyEase(p, c2, a, 1, 'step'); p = E.camera(p, c3, 0.5, { zoom: 2, rot: -12 }, true);
  p = E.setLineVoice(p, c2, p.cuts[1].lines[0].id, { mime: 'audio/wav', bytes: Uint8Array.from([1, 2, 3, 4]), duration: 2.1, voice: { text: 'やあ', speaker: 3, speed: 1.2 }, mouth: [{ t: 0, tag: 'closed' }, { t: 0.2, tag: 'open' }, { t: 1.9, tag: 'closed' }] });
  p = E.setLine(p, c2, p.cuts[1].lines[1].id, { bubble: { kind: 'round', vertical: true, size: 1, at: null } });
  p = E.setCastVoice(p, p.cast[0].id, { speaker: 8, speed: 0.9 }); p = E.setProject(p, { name: '作品', fps: 24, ducking: 0.25, subtitle: { ...p.subtitle, look: 'box', showSpeaker: true } });
  const m = newMotion('front', { name: '自分の動き', duration: 1.5, loop: true, id: 'user-00000001' });
  p = { ...p, cast: p.cast.map((c, k) => (k === 0 ? { ...c, motions: [{ ...m, tracks: [{ bone: 'head', prop: 'rot' as const, keys: [{ t: 0, v: 0 }, { t: 0.7, v: 12 }, { t: 1.5, v: 0 }] }] }] } : c)) };
  p = E.putMotion(p, c2, a, 3, 'user-00000001').p;
  return E.shiftItem(must(E.splitCut(p, c2, 4)).p, c2, a, 1);
})();

// ---- 姿勢と絵の並び ----
same('同じ: サンプルの姿勢と絵の並び（2 カット 3 人）', `${poses(S, 1)} ${poses(S, 2)}`, '355f7db36b01 a2355c27426d');
same('同じ: 口の絵が 2 枚のキャラ', poses(talker, 1), 'ec4d40d06aa3');
same('同じ: 口の絵が 1 枚のキャラ（口の骨を伸ばす）', poses(plain, 1), '9555d5846938');
same('同じ: 24 秒のセリフ（15 秒の区切りをまたぐ）', poses(long, 1), '27eafe73c97c');
// quarter-standard だけは、中で使う「ジャンプ」に斜めの形（手が頭の両わき）を足した時に取り直した値
for (const [i, [id, p]] of crowd.entries()) same(`同じ: ${id}（着せ替え・動きの混ぜ・セリフ 2 つ）`, poses(p, 0), ['710ac641d44e', 'c8361807568b', '11bbe30aaa28', '518236e4a09f'][i]);
same('同じ: 分けたカットの続き', `${poses(FULL, 1)} ${poses(FULL, 2)}`, '4bd7ae138e55 9ff9db56eea7');

// ---- 描く命令 ----
{
  const ops: unknown[] = [];
  const env: PaintEnv = { createCanvas: () => ({ ctx: recorder(ops), source: {} as CanvasImageSource }), image: () => ({}) as CanvasImageSource };
  const painter = new ScenePainter(env); const ctx = recorder(ops); let n = 0;
  for (let f = 0; f < 24 * 14; f += 7) { painter.paintFrame(ctx, 270, 480, FULL, f); n++; }
  same(`同じ: 描く命令（${n} コマ）`, near(ops), '338300786110');
  check('描く命令が取れている', ops.length > 3000, `${ops.length} 個`);
}

// ---- 保存するバイト ----
{
  const file = await packScene(FULL, png); const back = (await unpackScene(file, png)).project; const again = await packScene(back, png);
  same('同じ: 保存するバイト', `${file.length} ${hash(file)}`, '2455584 34bd4a7ab996');
  same('同じ: 開いて保存し直したバイト', `${again.length} ${hash(again)}`, '2455556 477fb14c7c56');
  const { cast: _c, images: _i, sounds: _s, ...rest } = back;
  same('同じ: 開いた作品の中身（項目の並びも）', raw([rest, back.cast.map((m) => [m.id, m.name, m.voice, m.motions])]), '0bfbd190cfa8');
}

// ---- 編集の結果 ----
{
  const cuts = (p: SceneProject): unknown => [oldMouths(p).cuts, p.music, p.nextId];
  const d = must(E.duplicateCut(FULL, c2)); const x = must(E.splitCut(FULL, c2, 1.75)); const y = must(E.splitCut(d.p, d.id, 0.65)); const l = FULL.cuts[1].lines[0].id;
  same('同じ: 複製・分割（id の振り方も）', raw([cuts(d.p), cuts(x.p), cuts(y.p)]), 'b0e9f0ead322');
  const voice = { mime: 'audio/wav', bytes: new Uint8Array(4), duration: 1.4, mouth: [{ t: 0, tag: 'closed' as const }, { t: 0.3, tag: 'open' as const }, { t: 1, tag: 'closed' as const }] };
  // 話す人の居ないカットへ移すと、その人を控える項目（away）だけが増える（§12.5・中身は scene-lines.test.ts）。ほかは前と同じ
  const moved = E.moveLineToCut(FULL, c2, l, c3, 0.5); const bare = { ...moved, cuts: moved.cuts.map((c) => ({ ...c, lines: c.lines.map(({ away: _a, ...x }) => x) })) };
  same('同じ: セリフの直し（文・長さ・口・声・移す）', raw([
    cuts(E.setLine(FULL, c2, l, { text: 'ちがう文にする' })), cuts(E.setLine(FULL, c2, l, { soundId: null })), cuts(E.setLine(FULL, c2, l, { mouth: voice.mouth, volume: 0.5 })), cuts(E.setLineVoice(FULL, c2, l, voice)), cuts(E.setLineVoice(S, c2, S.cuts[1].lines[1].id, voice)),
    cuts(E.setLine(S, c2, S.cuts[1].lines[1].id, { duration: 2.5 })), cuts(bare),
  ]), '078cee3c6e1f');
  const r = E.replaceCast(FULL, FULL.cast[0].id, { character: FULL.cast[1].character, template: FULL.cast[1].template });
  same('同じ: 出演者の入れ替え', raw([cuts(r), r.cast.map((m) => [m.id, m.name, m.voice, m.motions])]), '608ac11e7ac2');
  same('同じ: 作品の設定', raw(cuts(E.setProject(FULL, { ending: { kind: 'white', duration: 2 }, width: 1001 }))), '5e3d84a775e3');
}

// ---- タイムライン ----
{
  const rows = [FULL.cuts[1].id, c3].map((id) => buildRows(FULL, id));
  same('同じ: タイムラインの行と吸い付く時刻', raw([rows, snapTargets(rows[0], 1.25, 'なし'), snapTargets(rows[1], 0, FULL.cuts[1].lines[0].id, 0.5)]), '9a1403657156');
}
check('新しい項目は、どこにも増えていない', !/"(faces|skinKeys|markers|beat|lips|mouthByHand)"/.test(JSON.stringify([FULL.cuts, Object.keys(FULL)])));

console.log(`\n${passes} passed, ${failures} failed`);
if (failures) process.exit(1);
