// Run with: node --experimental-strip-types --no-warnings tests/scene-pro-face.test.ts
// 11 動画の表情の段・衣装の切り替え・口の形（docs/assetmaker/pro-contract.md §7.2・§7.3）の試験: なじみ・重なり・口の強さの順・衣装ごとの色の写し・分割のつなぎ目・描き直しを省く比べ方。
import { DEFORM_DEFAULT } from '../src/rig/deform/plan.ts';
import { FACE_KEYS, FACE_REST, browRise, withFace } from '../src/rig/face/params.ts';
import type { FaceState } from '../src/rig/face/params.ts';
import { headShape } from '../src/rig/face/warp.ts';
import { mouthStretch } from '../src/rig/lipsync.ts';
import { newMotion } from '../src/rig/motion-edit.ts';
import { makeColorSkins } from '../src/rig/recolor.ts';
import type { Attachment, FramePose, RigAnimation, RigCharacter, SwapKey } from '../src/rig/types.ts';
import * as E from '../src/scene/edit.ts';
import * as F from '../src/scene/faces.ts';
import { PoseTrack, blendPose, castMotions } from '../src/scene/pose-track.ts';
import type { TrackInput } from '../src/scene/pose-track.ts';
import { sampleProject } from '../src/scene/sample.ts';
import { SCENE_MAX_FACES, SCENE_MAX_SKIN_KEYS } from '../src/scene/types.ts';
import type { ActorItem, FaceClip, MouthKey, SceneProject, SkinKey } from '../src/scene/types.ts';

let passes = 0;
let failures = 0;
function check(name: string, ok: boolean, detail = ''): void {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
  if (ok) passes++; else failures++;
}
const must = (r: E.Added): { p: SceneProject; id: string } => { if (r.id === null) throw new Error('足せませんでした'); return { p: r.p, id: r.id }; };
const near = (a: number | undefined, b: number, tol = 1e-6): boolean => a !== undefined && Math.abs(a - b) <= tol;
const seeded = (seed: number) => (): number => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const clip = (id: string, start: number, duration: number | null, lid: number, o: Partial<FaceClip> = {}): FaceClip => ({ id, name: id, start, duration, face: { lidL: lid }, fade: 0.4, ...o });
/** 時刻ごとの左のまぶた（段が無ければ -）。 */
const lids = (faces: readonly FaceClip[], times: readonly number[]): string => times.map((t) => { const f = F.faceAtTime(faces, t); return f ? String(Math.round(f.face.lidL * 1000) / 1000) : '-'; }).join(' ');

// ---- 1. なじみと重なり ----
{
  const one = [clip('a', 1, 2, 0.8)];
  check('段: 入りと終わりは fade でなじむ・外では何もしない', lids(one, [0.99, 1.2, 1.4, 2.6, 2.8, 3]) === '- 0.4 0.8 0.8 0.4 -', lids(one, [0.99, 1.2, 1.4, 2.6, 2.8, 3]));
  check('段: 無い・空なら null', F.faceAtTime(undefined, 1) === null && F.faceAtTime([], 1) === null);
  check('段: カットの頭からの物は、なじませずに出す・終わりはなじむ', lids([clip('a', 0, 2, 0.8)], [0, 0.1, 1.8]) === '0.8 0.8 0.4', lids([clip('a', 0, 2, 0.8)], [0, 0.1, 1.8]));
  check('段: 短い段は、長さの半分ずつでなじむ', lids([clip('a', 1, 0.2, 0.8)], [1.05, 1.1, 1.15]) === '0.4 0.8 0.4', lids([clip('a', 1, 0.2, 0.8)], [1.05, 1.1, 1.15]));
  const next = [clip('a', 0, null, 0.8), clip('b', 2, null, 0.4)];
  check('段: 長さを決めない物は次の表情まで・間に素の顔が挟まらない', lids(next, [1.99, 2, 2.2, 2.4, 60]) === '0.8 0.8 0.6 0.4 0.4', lids(next, [1.99, 2, 2.2, 2.4, 60]));
  const touch = [clip('a', 1, 1, 0.8), clip('b', 2, 1, 0.8)];
  check('段: すき間なく並べた同じ顔は、つなぎ目で動かない', lids(touch, [1.5, 1.8, 1.99, 2, 2.1, 2.3]) === '0.8 0.8 0.8 0.8 0.8 0.8', lids(touch, [1.5, 1.8, 1.99, 2, 2.1, 2.3]));
  const over = [clip('a', 0, 3, 0.8), clip('b', 2, 3, -0.4)];
  check('段: 重なった所は、後ろの物へ fade で移る（前の物の終わりでも動かない）', lids(over, [1.9, 2.2, 2.4, 2.9, 3.1, 4.8]) === '0.8 0.2 -0.4 -0.4 -0.4 -0.2', lids(over, [1.9, 2.2, 2.4, 2.9, 3.1, 4.8]));
  const inner = [clip('a', 0, 6, 0.8), clip('b', 2, 1, 0)];
  check('段: 前の段の中に入った短い段は、終わると前の顔に戻る', lids(inner, [1, 2.2, 2.5, 2.8, 3.1]) === '0.8 0.4 0 0.4 0.8', lids(inner, [1, 2.2, 2.5, 2.8, 3.1]));
  const m = [clip('a', 0, null, 0, { mouth: '笑い' }), clip('b', 1, 1, 0, { mouth: 'むすっ' }), clip('c', 1.5, 0.4, 0)];
  const mouths = [0, 1.19, 1.21, 1.45, 1.7, 2.5].map((t) => F.faceAtTime(m, t)?.mouth ?? '-').join();
  check('段: 口の絵の名前は、いちばん上の段の物（なじみの半分を境に替わる）', mouths === '笑い,笑い,むすっ,むすっ,-,-', mouths);

  // でたらめな段でも、どの継ぎ目でも顔が飛ばない（fade のある段・カットの頭を除く）
  const rnd = seeded(7); let worst = 0; let range = 0; const N = 400;
  for (let k = 0; k < N; k++) {
    const faces = Array.from({ length: 1 + Math.floor(rnd() * 6) }, (_, i) => clip(`f${i}`, Math.round(rnd() * 80) / 10 + (rnd() < 0.3 ? 0.03 * i : 0), rnd() < 0.3 ? null : 0.3 + Math.round(rnd() * 30) / 10, rnd() * 2 - 1, { fade: 0.1 + rnd(), face: { lidL: rnd() * 2 - 1, turnX: rnd() * 2 - 1, browTilt: rnd() * 2 - 1 } })).sort((a, b) => a.start - b.start);
    const at = new Set<number>(); for (const f of faces) for (const t of [f.start, f.start + f.fade, ...(f.duration === null ? [] : [f.start + f.duration, f.start + f.duration / 2, f.start + f.duration - f.fade])]) if (t > 1e-3) at.add(t);
    const v = (t: number): FaceState => F.faceAtTime(faces, t)?.face ?? { ...FACE_REST };
    for (const t of at) { const a = v(t - 1e-7); const b = v(t + 1e-7); for (const key of FACE_KEYS) { worst = Math.max(worst, Math.abs(a[key] - b[key])); range = Math.max(range, Math.abs(b[key])); } }
  }
  check(`段: でたらめな ${N} 組の、すべての変わり目で顔が飛ばない・-1〜1 に収まる`, worst < 1e-5 && range <= 1, `いちばん大きい飛び ${worst.toExponential(1)}`);
}

// ---- 2. 姿勢に足す ----
{
  const rest: FramePose = { bones: {}, slots: {} }; const rise = 0.07;
  const a: Partial<FaceState> = { turnX: 0.3, turnY: -0.2, gazeX: 0.5, gazeY: -0.6, lidL: 0.4, lidR: 0.7, browL: 0.5, browR: -0.4, browTilt: 0.6 };
  const all = (x: Partial<FaceState>): FaceState => ({ ...FACE_REST, ...x });
  const flat = (p: FramePose): string => JSON.stringify(Object.entries(p.bones).sort(([x], [y]) => (x < y ? -1 : 1)).map(([k, b]) => [k, ...Object.values(b).map((n) => Math.round(n * 1e9) / 1e9 || 0)]));
  check('顔: 動きの顔が無ければ、アニメの顔のつまみと同じ姿勢', flat(F.poseWithFace(rest, all(a), rise)) === flat(withFace(rest, a, rise)));
  const b = Object.fromEntries(FACE_KEYS.map((k) => [k, 0.55])); const sum = Object.fromEntries(FACE_KEYS.map((k) => [k, Math.min(1, Math.max(-1, (a[k] ?? 0) + 0.55))]));
  const both = F.poseWithFace(withFace(rest, a, rise), all(b), rise); const want = withFace(rest, sum, rise); const off = Object.entries(want.bones).map(([id, w]) => Math.max(Math.abs(both.bones[id].tx - w.tx), Math.abs(both.bones[id].ty - w.ty), Math.abs(both.bones[id].rot - w.rot)));
  check('顔: 動きの顔に足して -1〜1 に収める', Math.max(...off) < 2e-3, `差 ${Math.max(...off).toExponential(1)}`);
  check('顔: 素の顔なら同じ姿勢の物を返す・元の姿勢は書き換えない', F.poseWithFace(both, all({}), rise) === both && Object.keys(rest.bones).length === 0);
  const past = { bones: { lidL: { rot: 0, tx: 0, ty: 1.4, sx: 1, sy: 1 } }, slots: {} }; check('顔: 動きがもう行き過ぎている所は、段の入りで値が飛ばない', near(F.poseWithFace(past, all({ lidL: 0.01 }), rise).bones.lidL.ty, 1.4));
}

// ---- 作品 ----
const calm = { breath: 0, blink: 0, sway: 0 };
const S = sampleProject(); const c2 = S.cuts[1].id;
const NAMES = ['基本', '開き', '閉じ', 'あ', 'い', 'う', 'え', 'お', 'あ（小）', '笑い'];
/** ハルの口を 10 枚に（絵は「開き」の写し。何番目かが分かるように、いちばん左上に番号を打つ）。 */
const talker = ((): SceneProject => {
  const paint = (v: Attachment, i: number, name: string): Attachment => { const data = v.image.data.slice(); data.set([i + 1, 0, 0, 255], 0); return { ...v, id: `mo${i}`, name, image: { ...v.image, data } }; };
  const art = (c: RigCharacter): RigCharacter => ({ ...c, slots: { ...c.slots, mouth: { ...c.slots.mouth, variants: NAMES.map((n, i) => paint(c.slots.mouth.variants[1], i, n)) } } });
  return { ...S, cast: S.cast.map((m, i) => (i === 1 ? { ...m, character: art(m.character) } : m)) };
})();
const haru = talker.cuts[1].items[1].id;
/** ハル 1 人・自動の動きなし・6 秒・セリフなし。 */
const base = ((): SceneProject => { let p = E.setCutDuration(E.setItem(talker, c2, haru, { auto: calm }), c2, 6); for (const l of p.cuts[1].lines) p = E.removeLine(p, c2, l.id); return p; })();
const inputOf = (p: SceneProject, cutId = c2, itemId = haru): TrackInput => { const c = E.cutOf(p, cutId)!; const it = c.items.find((i) => i.id === itemId) as ActorItem; return { member: p.cast.find((m) => m.id === it.castId)!, item: it, lines: c.lines.filter((l) => l.actorId === it.id), fps: p.fps }; };
const say = (p: SceneProject, start: number, duration: number, mouth: MouthKey[]): SceneProject => { const r = must(E.addLine(p, c2, start, { text: 'あ', actorId: haru })); return E.setLine(r.p, c2, r.id, { start, duration, mouth }); };
/** 時刻ごとに、そのスロットに出ている絵の名前。 */
const shown = (p: SceneProject, slot: string, times: readonly number[]): string => { const t = new PoseTrack(inputOf(p)); return times.map((s) => t.solve(Math.round(s * p.fps)).items.find((i) => i.slot === slot)?.attachment.name ?? 'なし').join(); };
/** 自分の動きを 1 つ足して、カットの頭から掛ける。 */
const withMotion = (p: SceneProject, a: Partial<RigAnimation>): SceneProject => { const m = { ...newMotion('front', { name: '話す', duration: 2, loop: true, id: 'user-x' }), ...a }; return E.putMotion({ ...p, cast: p.cast.map((c, i) => (i === 1 ? { ...c, motions: [m] } : c)) }, c2, haru, 0, 'user-x').p; };

// ---- 3. 段が姿勢に出る ----
{
  const face = { lidL: 0.6, gazeX: -0.5, browL: 0.8, browTilt: 0.5, turnX: 0.4 };
  const p = must(F.addFace(base, c2, haru, 1, { name: '横目', face, fade: 0.2 })).p; const inp = inputOf(p); const t = new PoseTrack(inp); const plain = new PoseTrack(inputOf(base));
  const on = t.pose(45).bones; const off = plain.pose(45).bones; const rise = browRise(inp.member.character, headShape(inp.member.character, inp.member.template).ry);
  check('段: まぶた・視線・向き・まゆが姿勢に出る', near(on.lidL.ty, 0.6) && near(on.gaze.tx, -0.5) && near(on.faceTurn.tx, 0.4) && near(on.browL.ty - (off.browL?.ty ?? 0), -0.8 * rise) && near(on.browL.rot - (off.browL?.rot ?? 0), 8) && near(on.browR.rot - (off.browR?.rot ?? 0), -8), JSON.stringify([on.lidL.ty, on.gaze.tx, on.faceTurn.tx]));
  check('段: 始まる前は、段の無い時と同じ姿勢', JSON.stringify(t.pose(29)) === JSON.stringify(plain.pose(29)));
}

// ---- 4. 口 ----
{
  const tags: SwapKey[] = [{ t: 0, tag: 'open', shape: 'a', level: 0.3, pick: '笑い' }]; const a: FramePose = { bones: {}, slots: { mouth: { tag: 'closed', shape: 'n', z: 2 } } }; const b: FramePose = { bones: {}, slots: { mouth: { tag: 'open', shape: 'a', level: 0.3, pick: '笑い' } } };
  check('混ぜる: 形・開き具合・名前も、半分を境に切り替わる', JSON.stringify(blendPose(a, b, 0.4).slots.mouth) === '{"tag":"closed","shape":"n","z":2}' && JSON.stringify(blendPose(a, b, 0.6).slots.mouth) === '{"tag":"open","shape":"a","level":0.3,"pick":"笑い"}');
  const vowels: MouthKey[] = [{ t: 0, tag: 'open', shape: 'i' }, { t: 0.5, tag: 'open', shape: 'o' }, { t: 1, tag: 'closed', shape: 'n' }, { t: 1.5, tag: 'open', shape: 'a', level: 0.3 }, { t: 2, tag: 'open', shape: 'a', level: 0.9 }];
  check('口の形: 時刻ごとに、母音の絵が出る（開き具合が小さければ「小」の絵）', shown(say(base, 1, 3, vowels), 'mouth', [0.9, 1.2, 1.7, 2.2, 2.7, 3.5, 4.1]) === '基本,い,お,閉じ,あ（小）,あ,基本', shown(say(base, 1, 3, vowels), 'mouth', [0.9, 1.2, 1.7, 2.2, 2.7, 3.5, 4.1]));
  const long = say(E.setCutDuration(base, c2, 30), 0, 24, [{ t: 0, tag: 'closed', shape: 'n' }, { t: 14.5, tag: 'open', shape: 'u', level: 0.8 }, { t: 16, tag: 'open', shape: 'e' }]);
  check('口の形: 15 秒の区切りをまたいでも形が続く', shown(long, 'mouth', [14, 14.8, 15, 15.5, 16.2]) === '閉じ,う,う,う,え', shown(long, 'mouth', [14, 14.8, 15, 15.5, 16.2]));

  // 口の絵が 1 枚のキャラ
  const bare = { ...base, cast: base.cast.map((m, i) => (i === 1 ? { ...m, character: { ...m.character, slots: { ...m.character.slots, mouth: { ...m.character.slots.mouth, variants: [m.character.slots.mouth.variants[0]] } } } } : m)) };
  const pull = (mouth: MouthKey[]): string => { const t = new PoseTrack(inputOf(say(bare, 1, 2, mouth))); const m = t.pose(45).bones.mouth ?? { sx: 1, sy: 1 }; const r = new PoseTrack(inputOf(bare)).pose(45).bones.mouth ?? { sx: 1, sy: 1 }; return [m.sx / r.sx, m.sy / r.sy].map((x) => x.toFixed(4)).join(); };
  const s = mouthStretch('u', 0.5);
  check('口の絵が 1 枚: 形と開き具合で伸び方が変わる・形が無ければ今までの伸び方・閉じれば伸びない', pull([{ t: 0, tag: 'open', shape: 'u', level: 0.5 }]) === `${s.sx.toFixed(4)},${s.sy.toFixed(4)}` && pull([{ t: 0, tag: 'open' }]) === '0.9200,1.7000' && pull([{ t: 0, tag: 'closed' }]) === '1.0000,1.0000', pull([{ t: 0, tag: 'open', shape: 'u', level: 0.5 }]));

  // 強さの順: セリフの口 → 段の口 → 動きの口
  const moving = withMotion(base, { slotTracks: [{ slot: 'mouth', tags }] }); const spoken = say(moving, 2, 1, [{ t: 0, tag: 'closed' }, { t: 0.5, tag: 'open' }]);
  check('強さ: 段が無ければ、話していない間は動きの口・話している間はセリフの口', shown(spoken, 'mouth', [1, 2.2, 2.7, 3.2]) === '笑い,閉じ,開き,笑い', shown(spoken, 'mouth', [1, 2.2, 2.7, 3.2]));
  const smile = must(F.addFace(spoken, c2, haru, 1, { mouth: 'お', fade: 0 })).p;
  check('強さ: 段の口は、話していない間だけ・動きの口より強い', shown(smile, 'mouth', [0.5, 1.5, 2.2, 2.7, 3.2]) === '笑い,お,閉じ,開き,お', shown(smile, 'mouth', [0.5, 1.5, 2.2, 2.7, 3.2]));
  check('強さ: 名前の口の絵が無ければ、動きの口のまま・null は「今の口のまま」', shown(must(F.addFace(spoken, c2, haru, 1, { mouth: 'もう無い絵', fade: 0 })).p, 'mouth', [1.5]) === '笑い' && shown(must(F.addFace(spoken, c2, haru, 1, { mouth: null, fade: 0 })).p, 'mouth', [1.5]) === '笑い');
  const shaped = withMotion(base, { slotTracks: [{ slot: 'mouth', tags: [{ t: 0, tag: 'open', shape: 'o', level: 0.2 }] }] });
  check('強さ: 形の無いセリフの口に、動きの口の形が残らない', shown(say(shaped, 1, 1, [{ t: 0, tag: 'open' }]), 'mouth', [0.5, 1.5]) === 'お,開き', shown(say(shaped, 1, 1, [{ t: 0, tag: 'open' }]), 'mouth', [0.5, 1.5]));
}

// ---- 5. 衣装の切り替え ----
{
  // 本物の「色違いを作る」で、口と目の写しを持つ衣装を作る
  const c0 = base.cast[1].character; const count = new Map<string, number>();
  for (const v of [...c0.slots.mouth.variants, ...c0.slots.eyeL.variants]) for (let i = 0; i < v.image.data.length; i += 4) if (v.image.data[i + 3] > 200) { const k = [...v.image.data.slice(i, i + 3)].join(); count.set(k, (count.get(k) ?? 0) + 1); }
  const sources = [...count].sort((a, b) => b[1] - a[1]).slice(0, 6).map(([k]) => k.split(',').map(Number) as [number, number, number]);
  const made = makeColorSkins(c0, [{ name: '緑', sources, targets: sources.map(([r, g, b]) => [Math.round(r / 3), Math.min(255, 90 + (g >> 1)), Math.round(b / 3)] as [number, number, number]) }]); const green = made.character.skins.at(-1)!;
  check('準備: 色違いの衣装に、口と目の写しがある', made.skins === 1 && (green.alts?.mouth?.length ?? 0) >= 8 && (green.alts?.eyeL?.length ?? 0) >= 1, JSON.stringify(Object.fromEntries(Object.entries(green.alts ?? {}).map(([k, v]) => [k, v.length]))));
  const dressed = { ...base, cast: base.cast.map((m, i) => (i === 1 ? { ...m, character: made.character } : m)) };
  let p = F.setSkinKey(dressed, c2, haru, 1, green.id); p = F.setSkinKey(p, c2, haru, 3, null);
  check('衣装: キーの時刻から替わる（1 コマ前は前の衣装）', shown(p, 'mouth', [0, 29 / 30, 1, 2.9, 3, 5]).replace(/基本 緑/g, '緑') === '基本,基本,緑,緑,基本,基本', shown(p, 'mouth', [0, 29 / 30, 1, 2.9, 3, 5]));
  const talk = say(p, 0.5, 4, [{ t: 0, tag: 'open' }, { t: 1, tag: 'open', shape: 'e' }, { t: 1.5, tag: 'open', shape: 'a', level: 0.2 }, { t: 2, tag: 'closed' }, { t: 3, tag: 'open', shape: 'e' }]); const got = shown(talk, 'mouth', [0.7, 1.2, 1.7, 2.2, 2.7, 3.2, 3.7]);
  check('衣装: 口の印・形は、その時の衣装の色の写しを選ぶ', got === '開き,開き 緑,え 緑,あ（小） 緑,閉じ 緑,閉じ,え', got);
  const winked = F.addFace(p, c2, haru, 1.5, { mouth: 'お', fade: 0 }).p; check('衣装: 段の口の絵も、その衣装の写し', shown(winked, 'mouth', [2, 4]) === 'お 緑,お', shown(winked, 'mouth', [2, 4]));
  const only = { ...winked, cast: winked.cast.map((m, i) => (i === 1 ? { ...m, character: { ...m.character, slots: { ...m.character.slots, mouth: { ...m.character.slots.mouth, variants: m.character.slots.mouth.variants.filter((v) => v.name !== 'お') } } } } : m)) };
  check('衣装: 元の口の絵を消して、着ている色の写しだけが残っている時も、段の口が出る（着ていない間は、今の口のまま）', shown(only, 'mouth', [2, 4]) === 'お 緑,基本', shown(only, 'mouth', [2, 4]));
  // まばたき: 閉じた目の絵も、着ている衣装の写し
  const blink = new PoseTrack(inputOf(E.setItem(p, c2, haru, { auto: { ...calm, blink: 1 } }))); const eyes = new Set<string>();
  for (let f = 0; f < 180; f++) eyes.add(`${f >= 30 && f < 90 ? '緑' : '元'}:${blink.solve(f).items.find((i) => i.slot === 'eyeL')!.attachment.name}`);
  const plainEyes = new PoseTrack(inputOf(E.setItem(F.setSkinKey(dressed, c2, haru, 0, green.id), c2, haru, { auto: { ...calm, blink: 1 } }))); for (let f = 0; f < 180; f++) eyes.add(`緑:${plainEyes.solve(f).items.find((i) => i.slot === 'eyeL')!.attachment.name}`);
  const greenShut = [...eyes].filter((x) => /^緑:.*閉じ/.test(x)); check('衣装: まばたきの閉じた目も、着ている衣装の写し', greenShut.length > 0 && greenShut.every((x) => x.endsWith('緑')) && ![...eyes].some((x) => /^元:.*緑/.test(x)), [...eyes].join(' '));
  const t = new PoseTrack(inputOf(p));
  check('衣装: characterAt は、同じ衣装なら同じキャラの物（作り直さない）', t.characterAt(30) === t.characterAt(80) && t.characterAt(0) === t.character && t.characterAt(30) !== t.character && t.characterAt(100) === t.characterAt(5));
  const it = { skinId: 'x', skinKeys: [{ t: 1, skinId: 'a' }, { t: 2, skinId: null }] as SkinKey[] };
  check('衣装: 最初のキーより前は初めの見た目', [0, 0.999, 1, 1.5, 2, 9].map((x) => F.skinAtTime(it, x) ?? '-').join() === 'x,x,a,a,-,-' && F.skinAtTime({ skinId: null }, 3) === null);
}
{
  // なめらかな変形のキャラ（絵を取り込んだキャラは、初めからこれ）: 髪も体も、全部の絵に色の写しを作る。色違いの写しは形が同じなので、替えても揺れは続く
  const c0: RigCharacter = { ...S.cast[1].character, deform: { ...DEFORM_DEFAULT, enabled: true } }; const count = new Map<string, number>();
  for (const s of Object.values(c0.slots)) for (const v of s.variants) for (let i = 0; i < v.image.data.length; i += 4) if (v.image.data[i + 3] > 200) { const k = [...v.image.data.slice(i, i + 3)].join(); count.set(k, (count.get(k) ?? 0) + 1); }
  const sources = [...count].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([k]) => k.split(',').map(Number) as [number, number, number]);
  const made = makeColorSkins(c0, [{ name: '緑', sources, targets: sources.map(([r, g, b]) => [Math.round(r / 3), Math.min(255, 90 + (g >> 1)), Math.round(b / 3)] as [number, number, number]) }]); const green = made.character.skins.at(-1)!.id;
  const p0 = E.setItem({ ...base, cast: base.cast.map((m, i) => (i === 1 ? { ...m, character: made.character } : m)) }, c2, haru, { auto: { breath: 1, blink: 0, sway: 1 } });
  const still = E.putMotion(p0, c2, haru, 0, castMotions(p0.cast[1]).find((m) => m.name === '走り')!.id).p; const p = F.setSkinKey(still, c2, haru, 3, green);
  const plain = new PoseTrack(inputOf(still)); const t = new PoseTrack(inputOf(p)); let worst = 0; const hair = Object.keys(t.pose(90).soft ?? {}).filter((k) => k.startsWith('hair'));
  for (let f = 80; f < 175; f++) { const a = plain.pose(f).soft!; const b = t.pose(f).soft!; for (const k of hair) a[k].forEach((v, i) => { worst = Math.max(worst, Math.abs(v - b[k][i])); }); }
  const drawn = (f: number): string => t.solve(f).items.find((i) => i.slot === 'hairBack')!.attachment.name;
  check('衣装: 色違いに替えた時、なめらかな髪の揺れはそのまま続く（替えない時とぴったり同じ）', hair.length >= 4 && worst === 0 && drawn(89) !== drawn(90) && drawn(90).endsWith('緑'), `${hair.join()}・いちばん大きい差 ${worst.toFixed(2)} 度`);
  const q = inputOf(F.setSkinKey(p, c2, haru, 5, null)); const flat = (x: PoseTrack): string => JSON.stringify(Array.from({ length: 180 }, (_, f) => Object.entries(x.pose(f).soft ?? {}).map(([k, v]) => [k, ...v]))); const next = new PoseTrack(q, t); const kept = (next as unknown as { poses: unknown[] }).poses.length;
  check('衣装: 緑を着ている所の控えから続けても、揺れは初めから計算した物と同じ', kept > 90 && flat(next) === flat(new PoseTrack(q)), `残せたコマ ${kept}`);
}

// ---- 6. 編集 ----
{
  const it = (p: SceneProject): ActorItem => inputOf(p).item; const a = must(F.addFace(base, c2, haru, 1.004, { name: ' 怒り\n', face: { lidL: 3, browL: Number.NaN } as FaceClip['face'], fade: 99 })); const f0 = it(a.p).faces![0];
  check('足す: 時刻はコマの頭・名前と値を正す・長さを決めなければ次まで', f0.start === 1 && f0.name === '怒り' && f0.duration === null && JSON.stringify(f0.face) === '{"lidL":1}' && f0.fade === F.FACE_FADE_MAX && !('mouth' in f0), JSON.stringify(f0));
  const again = F.addFace(a.p, c2, haru, 1, { name: '笑顔', face: { gazeX: 0.5 } });
  check('足す: 同じ時刻なら中身を入れ替える（id はそのまま）・同じ中身なら作品もそのまま', again.id === a.id && it(again.p).faces!.length === 1 && it(again.p).faces![0].name === '笑顔' && F.addFace(again.p, c2, haru, 1, { name: '笑顔', face: { gazeX: 0.5 } }).p === again.p);
  const b = must(F.addFace(a.p, c2, haru, 0.5, {})); check('足す: 始まりの順に並ぶ・名前の無い段は「表情」', it(b.p).faces!.map((f) => f.start).join() === '0.5,1' && it(b.p).faces![0].name === '表情' && it(b.p).faces![0].fade === F.FACE_FADE);
  check('足す: カットの外の時刻は中に収める', it(F.addFace(base, c2, haru, 99, {}).p).faces![0].start === 6 - 1 / 30 && it(F.addFace(base, c2, haru, -5, {}).p).faces![0].start === 0);
  const img = must(E.addImage(base, { name: '絵', mime: 'image/png', bytes: new Uint8Array(4), width: 9, height: 9 })); const pic = must(E.addImageItem(img.p, c2, img.id));
  check('足す: 絵・居ない人・無いカットには足せない', [F.addFace(pic.p, c2, pic.id, 1, {}), F.addFace(pic.p, c2, 'n999', 1, {}), F.addFace(pic.p, 'c999', haru, 1, {})].every((r) => r.id === null && r.p === pic.p) && F.setSkinKey(pic.p, c2, pic.id, 1, null) === pic.p);
  let full = E.setCutDuration(base, c2, 10); for (let i = 0; i < SCENE_MAX_FACES; i++) full = F.addFace(full, c2, haru, i / 30, {}).p;
  check(`足す: 1 人 ${SCENE_MAX_FACES} 個まで（いっぱいでも入れ替えはできる）`, it(full).faces!.length === SCENE_MAX_FACES && F.addFace(full, c2, haru, 8, {}).id === null && F.addFace(full, c2, haru, 0, { name: '別' }).id !== null);
  const set = (patch: Partial<Omit<FaceClip, 'id'>>): FaceClip => it(F.setFaceClip(b.p, c2, haru, a.id, patch)).faces!.find((f) => f.id === a.id)!;
  check('直す: 長さ・なじませ・口・顔', set({ duration: 0.51 }).duration === 0.5 && set({ duration: 0 }).duration === 1 / 30 && set({ fade: -1 }).fade === 0 && set({ mouth: '笑い' }).mouth === '笑い' && !('mouth' in set({ mouth: '' })) && JSON.stringify(set({ face: { turnX: 0.5 } }).face) === '{"turnX":0.5}');
  check('直す: 始まりを動かす・ほかの段と同じ時刻には動かさない', set({ start: 2.51 }).start === 2.5 && set({ start: 0.5 }).start === 1 && set({ start: 99 }).start === 6 - 1 / 30);
  const run = F.setFaceClip(b.p, c2, haru, a.id, { start: 0.5, duration: 0.2 });
  check('直す: 始まりを断った時は、一緒に渡した長さも使わない（続きの段が縮んで消えない）', run === b.p);
  check('直す: 変わらなければ作品もそのまま・無い id も', F.setFaceClip(b.p, c2, haru, a.id, { name: '', fade: 99 }) === b.p && F.setFaceClip(b.p, c2, haru, 'x999', { fade: 1 }) === b.p && F.removeFace(b.p, c2, haru, 'x999') === b.p);
  check('消す: 最後の 1 つを消すと、項目ごと無くなる', !('faces' in it(F.removeFace(a.p, c2, haru, a.id))) && it(F.removeFace(b.p, c2, haru, b.id)).faces!.length === 1);
  check('範囲: 長さを決めない段は次の段かカットの終わりまで・外だけの段は無い', JSON.stringify([F.faceRange(it(b.p).faces!, b.id, 6), F.faceRange(it(b.p).faces!, a.id, 6), F.faceRange(it(b.p).faces!, a.id, 0.9), F.faceRange([clip('z', -2, 3, 0)], 'z', 6)]) === '[{"start":0.5,"end":1},{"start":1,"end":6},null,{"start":0,"end":1}]');
  const [s1, s2] = base.cast[1].character.skins.map((s) => s.id); let k = F.setSkinKey(base, c2, haru, 2.01, s2); k = F.setSkinKey(k, c2, haru, 1, s1); const keys = (p: SceneProject): string => JSON.stringify((it(p).skinKeys ?? []).map((x) => [x.t, x.skinId]));
  check('衣装: 時刻の順に並ぶ・同じ時刻は入れ替え・同じなら作品もそのまま・無い衣装は入れない', keys(k) === `[[1,"${s1}"],[2,"${s2}"]]` && keys(F.setSkinKey(k, c2, haru, 1, null)) === `[[1,null],[2,"${s2}"]]` && F.setSkinKey(k, c2, haru, 1, s1) === k && F.setSkinKey(k, c2, haru, 3, '無い衣装') === k);
  check('衣装: 動かす（重なれば置き換え・動かなければそのまま）', keys(F.moveSkinKey(k, c2, haru, 1, 3)) === `[[2,"${s2}"],[3,"${s1}"]]` && keys(F.moveSkinKey(k, c2, haru, 1, 2)) === `[[2,"${s1}"]]` && F.moveSkinKey(k, c2, haru, 1, 1.001) === k && F.moveSkinKey(k, c2, haru, 1.5, 3) === k);
  check('衣装: 消す・最後の 1 つで項目ごと無くなる', keys(F.removeSkinKey(k, c2, haru, 1)) === `[[2,"${s2}"]]` && !('skinKeys' in it(F.removeSkinKey(F.removeSkinKey(k, c2, haru, 1), c2, haru, 2))) && F.removeSkinKey(k, c2, haru, 1.5) === k);
  let many = E.setCutDuration(base, c2, 10); for (let i = 0; i < SCENE_MAX_SKIN_KEYS; i++) many = F.setSkinKey(many, c2, haru, i / 30, i % 2 ? s1 : null);
  check(`衣装: 1 人 ${SCENE_MAX_SKIN_KEYS} 個まで`, it(many).skinKeys!.length === SCENE_MAX_SKIN_KEYS && F.setSkinKey(many, c2, haru, 9, s1) === many);
}

// ---- 7. 分割: つなぎ目で顔も衣装も飛ばない ----
{
  const [s1, s2] = base.cast[1].character.skins.map((s) => s.id); const rnd = seeded(11); let worst = 0; let where = ''; let bad = 0; let cuts = 0; const fps = base.fps;
  /** 頭から n コマの、顔の骨・口の絵・出ている絵の全部。 */
  const sample = (p: SceneProject, cutId: string, itemId: string, n: number): { v: number[]; mouth: string; skin: string }[] => {
    const t = new PoseTrack(inputOf(p, cutId, itemId));
    return Array.from({ length: n }, (_, f) => {
      const b = t.pose(f).bones; const items = t.solve(f).items;
      return { v: ['lidL', 'gaze', 'faceTurn', 'browL'].flatMap((k) => [b[k]?.tx ?? 0, b[k]?.ty ?? 0, b[k]?.rot ?? 0]), mouth: items.find((i) => i.slot === 'mouth')!.attachment.name, skin: items.map((i) => i.attachment.id).join() };
    });
  };
  for (let k = 0; k < 60; k++) {
    let p = base; const n = 1 + Math.floor(rnd() * 5);
    for (let i = 0; i < n; i++) {
      const face = { lidL: rnd() * 2 - 1, gazeX: rnd() * 2 - 1, turnY: rnd() - 0.5, browL: rnd() * 2 - 1, browTilt: rnd() * 2 - 1 };
      p = F.addFace(p, c2, haru, rnd() < 0.25 ? 0 : rnd() * 5.5, { duration: rnd() < 0.4 ? null : 0.1 + rnd() * 3, fade: rnd() < 0.2 ? 0 : rnd() * 1.2, face, mouth: rnd() < 0.5 ? NAMES[3 + Math.floor(rnd() * 5)] : null }).p;
    }
    for (let i = 0; i < 2; i++) p = F.setSkinKey(p, c2, haru, rnd() * 5, [s1, s2, null][Math.floor(rnd() * 3)]);
    const faces = inputOf(p).item.faces ?? []; const pickAt = rnd(); const c = faces[Math.floor(rnd() * faces.length)];
    // でたらめな所・段の始まりちょうど・入りの途中・終わりの途中で切る
    const at = E.snapSec(Math.min(5.7, Math.max(0.3, pickAt < 0.3 ? rnd() * 6 : pickAt < 0.5 ? c.start : pickAt < 0.75 ? c.start + c.fade * rnd() : c.start + (c.duration ?? 1) - c.fade * rnd())), fps);
    const r = must(E.splitCut(p, c2, at)); const back = E.cutOf(r.p, r.id)!; const N = Math.round(at * fps); const M = Math.round((6 - at) * fps); cuts++;
    const whole = sample(p, c2, haru, N + M); const a = sample(r.p, c2, haru, N); const b = sample(r.p, r.id, back.items[1].id, M);
    [...a, ...b].forEach((x, f) => { const w = whole[f]; const d = Math.max(...x.v.map((y, i) => Math.abs(y - w.v[i]))); if (d > worst) { worst = d; where = `${k} 番の ${f} コマ目（${at} 秒で分けた）`; } if (x.mouth !== w.mouth || x.skin !== w.skin) bad++; });
  }
  check(`分割: でたらめな ${cuts} 通りで、前も後ろも、分ける前と同じ顔（コマごと）`, worst < 2e-3, `いちばん大きい差 ${worst.toExponential(1)} ${worst < 2e-3 ? '' : where}`);
  check('分割: 口の絵と衣装も、分ける前と同じ', bad === 0, `違うコマ ${bad}`);
  // 乱数 22 万通りで 3 つだけ見つかった 1 コマの違い: 口の絵が消える時刻がコマの時刻のすぐそば・なじませが 1 万分の 1 秒より短い段（始まりちょうどで分ける・離れた所で分ける）。[コマ数, 分けるコマ, 段（始まりのコマ・長さ・なじませ・口）]
  const edges: [number, number, [number, number | null, number, string | null][]][] = [
    [24, 46, [[46, 33 / 24, 0.16668584290891886, 'あ']]], [12, 63, [[45, 19 / 12, 1.0299403119832278, 'あ'], [63, null, 0.00008121728897094726, null]]], [30, 39, [[37, null, 1.9, 'い'], [55, 0.8, 1.6, 'あ'], [118, null, 0.000010080356150865554, '笑い']]],
  ];
  const slips = edges.flatMap(([n, at, list]) => {
    let p = E.setProject(base, { fps: n }); for (const [k, duration, fade, mouth] of list) p = F.addFace(p, c2, haru, k / n, { duration, fade, mouth, face: { lidL: 0.7, browL: -0.6 } }).p;
    const two = must(E.splitCut(p, c2, at / n)); const w = sample(p, c2, haru, 6 * n).slice(at);
    return sample(two.p, two.id, E.cutOf(two.p, two.id)!.items[1].id, 6 * n - at).flatMap((x, i) => (x.mouth === w[i].mouth && x.v.every((y, j) => Math.abs(y - w[i].v[j]) < 1e-5) ? [] : [`fps ${n} の ${i} コマ目 ${w[i].mouth}→${x.mouth}`]));
  });
  check('分割: 口の絵が替わる 1 コマも、ごく短いなじませも、分ける前と同じ', slips.length === 0, slips.join(' ／ '));
  let q = F.addFace(base, c2, haru, 1, { duration: 3 }).p; q = F.addFace(q, c2, haru, 5, {}).p; const r = must(E.splitCut(q, c2, 2)); const f = inputOf(r.p).item.faces!; const g = inputOf(r.p, r.id, E.cutOf(r.p, r.id)!.items[1].id).item.faces!;
  check('分割: またがる段は両側に残る（後ろは負の始まり・長さはそのまま）・id は重ならない', f[0].start === 1 && f[0].duration === 3 && near(g[0].start, -1) && g[0].duration === 3 && g.length === 2 && near(g[1].start, 3) && !g.some((x) => f.some((y) => y.id === x.id)), JSON.stringify(g.map((x) => [x.start, x.duration])));
  const over = F.addFace(r.p, r.id, E.cutOf(r.p, r.id)!.items[1].id, 0, { name: '新しい顔' });
  check('分割の後: 後ろのカットの頭に置くと、続きの段と入れ替わる', inputOf(over.p, r.id, E.cutOf(r.p, r.id)!.items[1].id).item.faces!.map((x) => x.name).join() === '新しい顔,表情');
}

// ---- 8. 描き直しを省く比べ方 ----
{
  const [s1, s2] = base.cast[1].character.skins.map((s) => s.id);
  let p = E.setCutDuration(E.setItem(base, c2, haru, { auto: { breath: 1, blink: 1, sway: 1 } }), c2, 9); p = F.addFace(p, c2, haru, 3, { duration: 2, face: { lidL: 0.5 }, mouth: 'お' }).p; p = F.addFace(p, c2, haru, 6, { face: { turnX: 0.8 } }).p; p = F.setSkinKey(p, c2, haru, 4, s2);
  p = say(p, 5, 2, [{ t: 0, tag: 'open', shape: 'a' }, { t: 1, tag: 'closed', shape: 'n' }]); const [x1, x2] = inputOf(p).item.faces!.map((f) => f.id); const line = E.cutOf(p, c2)!.lines[0]; const n = 9 * 30;
  const all = (t: PoseTrack): string => JSON.stringify(Array.from({ length: n }, (_, f) => [t.pose(f), t.solve(f).items.map((i) => i.attachment.id)]));
  const old = new PoseTrack(inputOf(p)); old.pose(n - 1); const before = all(old);
  const changed: [string, SceneProject, number][] = [
    ['段の顔', F.setFaceClip(p, c2, haru, x2, { face: { turnX: -0.8 } }), 4], ['段の口', F.setFaceClip(p, c2, haru, x1, { mouth: 'い' }), 2], ['段の長さ', F.setFaceClip(p, c2, haru, x1, { duration: 2.5 }), 2], ['段のなじませ', F.setFaceClip(p, c2, haru, x1, { fade: 1 }), 2], ['段の始まり', F.setFaceClip(p, c2, haru, x2, { start: 7 }), 2],
    ['段を消す', F.removeFace(p, c2, haru, x1), 2], ['段を足す', F.addFace(p, c2, haru, 8, { face: { lidR: 1 } }).p, 6], ['衣装を足す', F.setSkinKey(p, c2, haru, 7, s1), 6], ['衣装を動かす', F.moveSkinKey(p, c2, haru, 4, 2.5), 2], ['衣装を消す', F.removeSkinKey(p, c2, haru, 4), 2], ['初めの衣装', E.setItem(p, c2, haru, { skinId: s2 }), 0],
    ['口を手で直す', E.setLineMouth(p, c2, line.id, [{ t: 0, tag: 'open', shape: 'o' }], true), 4], ['口の開き具合だけ', E.setLineMouth(p, c2, line.id, line.mouth.map((k) => ({ ...k, level: 0.2 })), true), 4], ['重なるセリフ', say(p, 6, 2, [{ t: 0, tag: 'open', shape: 'i' }]), 4],
  ];
  const wrong: string[] = []; let kept = 0;
  for (const [name, q, from] of changed) {
    const inp = inputOf(q); if (old.matches(inp)) wrong.push(`${name}: 変わったのに同じ扱い`);
    const t = new PoseTrack(inp, old); const reused = (t as unknown as { poses: unknown[] }).poses.length; if (reused < from * 30) wrong.push(`${name}: ${from} 秒より前を計算し直した（${reused} コマだけ残した）`); kept += reused;
    const fresh = all(new PoseTrack(inp)); if (all(t) !== fresh) wrong.push(`${name}: 前の物から続けた姿勢が、初めから計算した物と違う`); if (fresh === before) wrong.push(`${name}: 姿勢が変わっていない`);
  }
  check(`省く: ${changed.length} 通りの直しで、前の物から続けても初めから計算した物と同じ・変わる前の所は計算し直さない`, wrong.length === 0, wrong.join(' ／ ') || `残せたコマ ${kept}`);
  const twice = say(say(p, 1, 1, [{ t: 0, tag: 'open', shape: 'e' }]), 1, 1, [{ t: 0, tag: 'closed' }]); const cut = E.cutOf(twice, c2)!;
  const flip = { ...twice, cuts: twice.cuts.map((c) => (c === cut ? { ...c, lines: [cut.lines[1], cut.lines[0], ...cut.lines.slice(2)] } : c)) };
  const t = new PoseTrack(inputOf(twice)); t.pose(n - 1);
  check('省く: 同じ時刻に始まるセリフの順が替わっただけでも、口が替わる', !t.matches(inputOf(flip)) && all(new PoseTrack(inputOf(flip), t)) === all(new PoseTrack(inputOf(flip))) && shown(twice, 'mouth', [1.5]) !== shown(flip, 'mouth', [1.5]), `${shown(twice, 'mouth', [1.5])} → ${shown(flip, 'mouth', [1.5])}`);
  check('省く: 場所・名前・目印だけの直しは、同じ物を使い続ける', old.matches(inputOf(E.place(p, c2, haru, 1, { x: 0.2 }, true))) && old.matches(inputOf(E.setItem(p, c2, haru, { name: '別名', depth: 0.3 }))) && old.matches(inputOf(p)));
}

console.log(`\n${passes} passed, ${failures} failed`);
if (failures) process.exit(1);
