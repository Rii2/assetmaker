// Run with: node --experimental-strip-types --no-warnings tests/scene-pro-file.test.ts
// 11 動画の新しい項目（表情の段・衣装の切り替え・口の形と「手で直した」・目印・拍・口の作り方）が、保存・複製・分割・id の振り直し・ほかの編集で 1 つも落ちない事と、
// 壊れたファイル・大きすぎるファイルを読んでも範囲と数の上限に収まる事（docs/assetmaker/pro-contract.md §0・§7.3・§7.6）。
import { FACE_KEYS } from '../src/rig/face/params.ts';
import type { PngCodec, RigFace } from '../src/rig/types.ts';
import * as E from '../src/scene/edit.ts';
import * as F from '../src/scene/faces.ts';
import * as K from '../src/scene/markers.ts';
import { packScene, unpackScene } from '../src/scene/package.ts';
import { PoseTrack } from '../src/scene/pose-track.ts';
import { sampleProject } from '../src/scene/sample.ts';
import { CUT_MAX, SCENE_MAX_CUTS, SCENE_MAX_FACES, SCENE_MAX_ITEMS, SCENE_MAX_MARKERS, SCENE_MAX_MOUTH, SCENE_MAX_SECONDS, SCENE_MAX_SKIN_KEYS, SCENE_NAME_MAX } from '../src/scene/types.ts';
import type { ActorItem, Cut, MouthKey, SceneProject } from '../src/scene/types.ts';
import { unzip } from '../src/util/unzip.ts';
import { zipStore } from '../src/util/zip.ts';
import { oldMouths } from './scene-old-mouth.ts';

let passes = 0;
let failures = 0;
function check(name: string, ok: boolean, detail = ''): void {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
  if (ok) passes++; else failures++;
}
const must = (r: E.Added): { p: SceneProject; id: string } => { if (r.id === null) throw new Error('足せませんでした'); return { p: r.p, id: r.id }; };
const png: PngCodec = {
  async encode(img) { const out = new Uint8Array(8 + img.data.length); const v = new DataView(out.buffer); v.setUint32(0, img.width); v.setUint32(4, img.height); out.set(img.data, 8); return out; },
  async decode(b) { const v = new DataView(b.buffer, b.byteOffset, b.byteLength); return { width: v.getUint32(0), height: v.getUint32(4), data: new Uint8ClampedArray(b.subarray(8)) }; },
};
const reopen = async (p: SceneProject): Promise<SceneProject> => (await unpackScene(await packScene(p, png), png)).project;

// ---- 全部の新しい項目に、印の値を入れた作品 ----
const S = sampleProject(); const [c1, c2, c3] = S.cuts.map((c) => c.id); const aki = S.cuts[1].items[0].id; const haru = S.cuts[1].items[1].id; const skins = S.cast[1].character.skins.map((s) => s.id);
const FACE = Object.fromEntries(FACE_KEYS.map((k, i) => [k, (i + 1) / 10])) as RigFace;
const MOUTH: MouthKey[] = [{ t: 0, tag: 'closed', shape: 'n' }, { t: 0.25, tag: 'open', shape: 'e', level: 0.375 }, { t: 0.5, tag: 'open', shape: 'u' }, { t: 0.75, tag: 'open' }, { t: 1, tag: 'closed' }];
const FULL = ((): SceneProject => {
  let p = E.setCutDuration(S, c2, 8);
  p = must(F.addFace(p, c2, haru, 1, { name: '印の顔', duration: 2, face: FACE, mouth: '印の口', fade: 0.35 })).p; p = must(F.addFace(p, c2, haru, 4, { name: '続く顔', face: { lidL: -0.5 } })).p; p = must(F.addFace(p, c2, aki, 0, { name: 'アキの顔', face: { gazeX: 0.123 } })).p; p = must(F.addFace(p, c3, S.cuts[2].items[0].id, 0.5, { name: '別れの顔' })).p;
  p = F.setSkinKey(p, c2, haru, 2, skins[1]); p = F.setSkinKey(p, c2, haru, 5, null); p = E.setLineMouth(p, c2, p.cuts[1].lines[0].id, MOUTH, true);
  p = must(K.addMarker(p, 3, '印の目印')).p; p = must(K.addMarker(p, 9.5)).p; p = K.setBeat(p, { bpm: 128.5, offset: 0.25, beats: 3 });
  return E.setProject(p, { lips: { fps: 12, hold: 3, lead: 2, lips: false, shapes: false } });
})();
const actor = (c: Cut, i: number): ActorItem => c.items[i] as ActorItem;

/** 項目の道（配列は [] にまとめる）→ 出てくる数。 */
function paths(v: unknown, at = '', out = new Map<string, number>()): Map<string, number> {
  if (Array.isArray(v)) for (const x of v) paths(x, `${at}[]`, out);
  else if (typeof v === 'object' && v !== null) for (const [k, x] of Object.entries(v)) { const n = at ? `${at}.${k}` : k; if (x !== undefined) out.set(n, (out.get(n) ?? 0) + 1); paths(x, n, out); }
  return out;
}
/** a に在って b に足りない項目。 */
const lost = (a: unknown, b: unknown): string[] => { const y = paths(b); return [...paths(a)].filter(([k, n]) => (y.get(k) ?? 0) < n).map(([k]) => k); };
/** 新しい項目の中身（id と、時刻のずれる start・t を除く）。 */
const looks = (c: Cut): string => JSON.stringify([c.items.map((i) => (i.kind === 'actor' ? [i.faces?.map(({ id: _i, start: _s, ...f }) => f), i.skinKeys?.map((k) => k.skinId)] : 0)), c.lines.map((l) => [l.mouth, l.mouthByHand])]);
const whole = (p: SceneProject): string => JSON.stringify([p.markers, p.beat, p.lips]);
/** 作品の中の全部の id。 */
const idsOf = (p: SceneProject): string[] => [...p.cast, ...p.images, ...p.sounds, ...p.cuts, ...p.music, ...(p.markers ?? []), ...p.cuts.flatMap((c) => [...c.items, ...c.shakes, ...c.effects, ...c.lines, ...c.sounds, ...c.items.flatMap((i) => (i.kind === 'actor' ? [...i.motions, ...(i.faces ?? [])] : []))])].map((x) => x.id);
const idTrouble = (p: SceneProject): string => { const ids = idsOf(p); return new Set(ids).size !== ids.length ? '重なりあり' : ids.some((i) => Number(/\d+$/.exec(i)![0]) >= p.nextId) ? '次の番号より大きい id' : ''; };

{
  const has = paths([FULL.cuts, FULL.markers, FULL.beat, FULL.lips]); const want = ['faces[].face.browTilt', 'faces[].mouth', 'faces[].fade', 'faces[].duration', 'skinKeys[].skinId', 'mouth[].shape', 'mouth[].level', 'mouthByHand']; const names = [...has.keys()];
  check('準備: 新しい項目の全部に印の値が入っている', want.every((w) => names.some((n) => n.endsWith(w))) && !!FULL.markers && !!FULL.beat && !!FULL.lips && idTrouble(FULL) === '', want.filter((w) => !names.some((n) => n.endsWith(w))).join());
}

// ---- 保存と読み込み ----
{
  const back = await reopen(FULL); const { cast: _a, images: _b, sounds: _c, ...x } = FULL; const { cast: _d, images: _e, sounds: _f, ...y } = back;
  const canon = (v: unknown): string => JSON.stringify(v, (_k, z: unknown) => (typeof z === 'object' && z !== null && !Array.isArray(z) ? Object.fromEntries(Object.entries(z).sort(([p], [q]) => (p < q ? -1 : 1))) : z));
  check('往復: 項目が 1 つも落ちない・増えない', lost(x, y).length === 0 && lost(y, x).length === 0, [...lost(x, y), ...lost(y, x)].join());
  check('往復: 値も同じ', canon(x) === canon(y));
  const twice = await packScene(back, png); const again = await packScene(await reopen(back), png);
  check('往復: 開いて保存し直しても、同じバイト', twice.length === again.length && twice.every((b, i) => b === again[i]), `${twice.length} バイト`);
  const plain = await reopen(oldMouths(S)); check('往復: 新しい項目の無い作品には、開いても項目が増えない', !/"(faces|skinKeys|markers|beat|lips|mouthByHand|shape|level)"/.test(JSON.stringify([plain.cuts, Object.keys(plain)])));
  // 書き出しの係（別の糸）へは構造化した写しで渡る
  check('別の糸へ渡す写しでも落ちない', lost(x, structuredClone(x)).length === 0 && JSON.stringify(structuredClone(x)) === JSON.stringify(x));
}

// ---- 複製・分割・id の振り直し・ほかの編集 ----
{
  const cut = FULL.cuts[1]; const dup = must(E.duplicateCut(FULL, c2)); const d = E.cutOf(dup.p, dup.id)!;
  check('複製: 全部の項目が写る・id は全部新しい', looks(d) === looks(cut) && lost(cut, d).length === 0 && idTrouble(dup.p) === '' && !idsOf(dup.p).filter((i) => i.startsWith('x')).some((i, n, a) => a.indexOf(i) !== n), `${lost(cut, d).join()}${idTrouble(dup.p)}`);
  const s = must(E.splitCut(FULL, c2, 6)); const [f, b] = [E.cutOf(s.p, c2)!, E.cutOf(s.p, s.id)!];
  const carried = JSON.stringify(b.items.map((i) => (i as ActorItem).faces?.map((q) => [q.name, q.start])));
  check('分割: 前の側には全部・後ろの側には続いている段と、その時の衣装が残る', looks(f) === looks(cut) && carried === '[[["アキの顔",-6]],[["続く顔",-2]]]' && actor(b, 1).skinId === null && !('skinKeys' in b.items[1]) && idTrouble(s.p) === '', carried);
  const e = must(E.splitCut(FULL, c2, 3)); const g = E.cutOf(e.p, e.id)!;
  check('分割: 衣装の途中で分けると、後ろの側はその衣装から始まる', actor(g, 1).skinId === skins[1] && JSON.stringify(actor(g, 1).skinKeys) === '[{"t":2,"skinId":null}]' && actor(E.cutOf(e.p, c2)!, 1).skinId === null);
  const twice = must(E.splitCut(e.p, e.id, 2.5)); const back = await reopen(twice.p);
  check('分割した物の保存: 負の始まりも残る・もう一度分けても id が重ならない', JSON.stringify(back.cuts.map((c) => c.items.map((i) => (i as ActorItem).faces))) === JSON.stringify(twice.p.cuts.map((c) => c.items.map((i) => (i as ActorItem).faces))) && idTrouble(twice.p) === '' && idTrouble(back) === '' && twice.p.cuts.some((c) => c.items.some((i) => (i as ActorItem).faces?.some((q) => q.start < 0))));
  const long = must(E.splitCut(F.addFace(FULL, c2, haru, 0, { duration: SCENE_MAX_SECONDS, fade: 2 }).p, c2, 1)); const rest = (p: SceneProject): string => JSON.stringify(actor(E.cutOf(p, long.id)!, 1).faces);
  check('分割: いちばん長い段を、出てくる途中で分けても、長さは上限の中（開き直しても同じ）', rest(await reopen(long.p)) === rest(long.p) && actor(E.cutOf(long.p, long.id)!, 1).faces![0].duration === SCENE_MAX_SECONDS, rest(long.p).slice(0, 160));
  const line = cut.lines[0].id; const motion = actor(cut, 1).motions[0].id; const stale = must(E.addSound(FULL, { name: '古い声', mime: 'audio/wav', bytes: new Uint8Array(4), duration: 1, voice: { text: 'あ', speaker: 1, speed: 1 } })).p;
  // 新しい項目に関わらない編集: どれをしても、カットと全体の新しい項目がそのまま
  const edits: [string, SceneProject][] = [
    ['場所', E.place(FULL, c2, haru, 1, { x: 0.3 }, true)], ['名前・影', E.setItem(FULL, c2, haru, { name: '別名', shadow: 0.5, auto: { breath: 0, blink: 1, sway: 1 } })], ['重なりの順を戻す', E.shiftItem(E.shiftItem(FULL, c2, haru, -1), c2, haru, 1)], ['動きを足す', E.putMotion(FULL, c2, haru, 3, null).p], ['動きを直す', E.setMotion(FULL, c2, haru, motion, { speed: 2 })],
    ['キーを足して消す', E.removeKey(E.place(FULL, c2, haru, 2, { x: 0.4 }, true), c2, haru, 2)], ['カメラ', E.camera(FULL, c2, 1, { zoom: 2 }, true)], ['効果', E.addEffect(FULL, c2, 1, 'focus').p], ['揺れ', E.addShake(FULL, c2, 1).p], ['背景', E.setCut(FULL, c2, { name: '別', bg: { color: '#123456' } })],
    ['セリフの文でない所', E.setLine(FULL, c2, line, { position: 'top', volume: 0.5, start: 0.5, subtitle: false, speaker: '誰か' })], ['カットの長さ', E.setCutDuration(FULL, c2, 7)], ['作品の設定', E.setProject(FULL, { name: '別名', fps: 24, ducking: 0.1 })],
    ['カットを足す', E.addCut(FULL, c1).p], ['カットを並べ替える', E.moveCut(FULL, c2, 0)], ['別のカットを消す', E.removeCut(FULL, c1)], ['出演者の名前と声', E.setCastVoice(E.renameCast(FULL, FULL.cast[1].id, '春'), FULL.cast[1].id, { speaker: 1, speed: 1 })], ['同じ姿への入れ替え', E.replaceCast(FULL, FULL.cast[1].id, FULL.cast[1])], ['使わない声を捨てる', E.dropUnusedVoices(stale)],
  ];
  const wrong = edits.filter(([, p]) => p === FULL || looks(E.cutOf(p, c2)!) !== looks(cut) || whole(p) !== whole(FULL)).map(([n, p]) => (p === FULL ? `${n}（何も変わっていない）` : n));
  check(`ほかの編集 ${edits.length} 通りで、新しい項目が変わらない`, wrong.length === 0 && E.dropUnusedVoices(stale).sounds.length === FULL.sounds.length, wrong.join());
  const moved = E.moveLineToCut(FULL, c2, line, c3, 0.5); const l = E.cutOf(moved, c3)!.lines.find((q) => q.id === line)!; check('セリフを別のカットへ移しても、口の形と「手で直した」が付いて行く', l.mouth === cut.lines[0].mouth && l.mouthByHand === true);
  // カットの中の時刻が同じまま移す（頭から頭へ引くと、吸着で必ずこうなる）。前は列の最後に付いたままで、開き直すと並びが替わり、収録の声の番号も別のセリフに付いた
  const third = must(E.addLine(must(E.addLine(FULL, c3, 1, { text: 'まんなか' })).p, c3, 1.5, { text: 'おわり' })).p; const same = E.moveLineToCut(E.setLine(third, c2, line, { start: 0 }), c2, line, c3, 0); const order = (p: SceneProject): string => E.cutOf(p, c3)!.lines.map((q) => `${q.id}@${q.start}`).join();
  check('セリフを別のカットの同じ時刻へ移しても、時刻の順に並ぶ・開き直しても同じ並び', E.cutOf(same, c3)!.lines[0].id === line && E.cutOf(same, c3)!.lines.every((q, i, a) => i === 0 || a[i - 1].start <= q.start) && order(await reopen(same)) === order(same), order(same));
  const bare ={ ...FULL.cast[1].character, skins: FULL.cast[1].character.skins.filter((k) => k.id !== skins[1]) }; const r = E.replaceCast(FULL, FULL.cast[1].id, { character: bare, template: FULL.cast[1].template });
  check('入れ替え: 無くなった衣装への切り替えは「今の見た目」に・表情の段はそのまま', JSON.stringify(actor(r.cuts[1], 1).skinKeys) === '[{"t":2,"skinId":null},{"t":5,"skinId":null}]' && actor(r.cuts[1], 1).faces === actor(cut, 1).faces);
}

// ---- 信じない: 壊れた・大きすぎるファイル ----
{
  const files = await unzip(await packScene(FULL, png)); const dec = new TextDecoder(); const enc = new TextEncoder(); type J = Record<string, any>;
  const doc = (): J => JSON.parse(dec.decode(files.find((f) => f.name === 'project.json')!.data)) as J;
  const open = async (f: (d: J, it: J, line: J) => void): Promise<SceneProject> => { const d = doc(); f(d, d.cuts[1].items[1], d.cuts[1].lines[0]); return (await unpackScene(zipStore([{ name: 'project.json', data: enc.encode(JSON.stringify(d)) }, ...files.filter((x) => x.name !== 'project.json')]), png)).project; };
  const it = (p: SceneProject): ActorItem => actor(p.cuts[1], 1);
  const many = await open((d, i, l) => {
    i.faces = Array.from({ length: 400 }, (_, k) => ({ id: `x${1000 + k}`, name: 'あ'.repeat(90), start: 90 - k / 5, duration: 1e9, face: { lidL: 77, turnX: -5, 知らない: 1 }, mouth: 'い'.repeat(90), fade: 1e6 })); i.skinKeys = Array.from({ length: 300 }, (_, k) => ({ t: k / 10, skinId: k % 2 ? skins[1] : '無い' }));
    d.markers = Array.from({ length: 900 }, (_, k) => ({ id: `p${5000 + k}`, t: 1e5 - k, name: 'う'.repeat(90) })); l.mouth = Array.from({ length: 9000 }, (_, k) => ({ t: k / 100, tag: k % 2 ? 'open' : 'closed', shape: 'a', level: 9 })); d.beat = { bpm: 1e9, offset: -5, beats: 99.7 }; d.lips = { fps: 1e9, hold: -4, lead: 77, lips: 'はい', shapes: 0 };
  });
  const f = it(many).faces!; const sk = it(many).skinKeys!; const mo = many.cuts[1].lines[0].mouth;
  check('読む: 数の上限（表情・衣装・目印・口の印）', f.length === SCENE_MAX_FACES && sk.length === SCENE_MAX_SKIN_KEYS && many.markers!.length === SCENE_MAX_MARKERS && mo.length === SCENE_MAX_MOUTH, [f.length, sk.length, many.markers!.length, mo.length].join());
  const short = (s: string): boolean => s.length > 0 && [...s].length <= SCENE_NAME_MAX;
  check('読む: 表情の段の値の範囲・文字の長さ・始まりの順', f.every((x, i) => short(x.name) && short(x.mouth!) && JSON.stringify(x.face) === '{"turnX":-1,"lidL":1}' && x.duration! <= SCENE_MAX_SECONDS && x.fade <= F.FACE_FADE_MAX && (i === 0 || f[i - 1].start <= x.start)), JSON.stringify(f[0]).slice(0, 200));
  check('読む: 無い衣装は「今の見た目」・目印は作品のいちばん長い時刻まで', sk.every((k) => k.skinId === null || k.skinId === skins[1]) && many.markers!.every((m) => m.t === SCENE_MAX_SECONDS && short(m.name)));
  check('読む: 口の形は印と合う時だけ・開き具合は 0〜1・拍と口の作り方も範囲の中', mo.every((k) => (k.tag === 'open' ? k.shape === 'a' && k.level === 1 : k.shape === undefined && k.level === undefined)) && JSON.stringify(many.beat) === '{"bpm":300,"offset":0,"beats":16}' && JSON.stringify(many.lips) === '{"fps":60,"hold":1,"lead":3,"lips":true,"shapes":true}', JSON.stringify([many.beat, many.lips]));
  check('読む: 次の id は、読んだどの id よりも大きい', idTrouble(many) === '' && many.nextId >= 5200, String(many.nextId));

  // 数の上限の中でも、id は十万を超える（前は、次の id を数える所で落ちて、保存した作品が開けなかった）
  const lots = await open((d) => { let n = 1000; const id = (c: string): string => `${c}${n++}`; const c = d.cuts[1]; d.cuts = Array.from({ length: SCENE_MAX_CUTS }, () => ({ ...c, id: id('c'), duration: 3, lines: [], items: Array.from({ length: SCENE_MAX_ITEMS }, () => ({ ...c.items[1], id: id('n'), motions: [], faces: Array.from({ length: 50 }, () => ({ id: id('x') })) })) })); }).catch((e: unknown) => e as Error);
  check('読む: 段のとても多い作品も開ける・次の id も正しい', !(lots instanceof Error) && lots.cuts.length === SCENE_MAX_CUTS && idsOf(lots).length > 240000 && idTrouble(lots) === '', lots instanceof Error ? `${lots.name}: ${lots.message}` : `id ${idsOf(lots).length} 個`);

  // どの項目に何が入っていても、落ちずに開けて、姿勢まで計算できる
  const junk: unknown[] = [
    null, 0, -1, 1e308, '', 'あ', true, [], {}, [null], [1, 'a', {}], { t: 1 }, [{ id: 'x1' }, { id: 'x1' }], [{ id: '../x', start: 1 }], [{ t: 'a', skinId: 5 }],
    [{ id: 'x7', start: 'b', duration: 'c', face: [1], mouth: 9, fade: null }], [{ t: 1, skinId: {} }, { t: 1, skinId: null }, { t: -5 }], { bpm: 'x' }, { bpm: 120, offset: null, beats: null }, { fps: null },
  ];
  const errors: string[] = []; let opened = 0;
  for (const key of ['faces', 'skinKeys', 'mouth', 'mouthByHand', 'markers', 'beat', 'lips'] as const) for (const [n, v] of junk.entries()) {
    try {
      const p = await open((d, i, l) => { (key === 'faces' || key === 'skinKeys' ? i : key === 'mouth' || key === 'mouthByHand' ? l : d)[key] = v; }); opened++;
      const c = p.cuts[1]; const x = it(p); const t = new PoseTrack({ member: p.cast[1], item: x, lines: c.lines.filter((l) => l.actorId === x.id), fps: 4 });
      for (let k = 0; k < 32; k += 3) if (/null/.test(JSON.stringify(t.pose(k).bones)) || !t.solve(k).items.length) throw new Error('数でない姿勢');
      if (idTrouble(p) || x.faces?.length === 0 || x.skinKeys?.length === 0 || p.markers?.length === 0) throw new Error(idTrouble(p) || '空の項目が残った');
      const h = c.lines[0].mouthByHand; if (h !== undefined && h !== true) throw new Error('印が true ではない');
      for (const k of x.skinKeys ?? []) if (!(k.t >= 0 && k.t <= CUT_MAX)) throw new Error('時刻が範囲の外');
      if (JSON.stringify(await reopen(p).then((q) => q.cuts)) !== JSON.stringify(p.cuts)) throw new Error('もう一度開くと変わる');
    } catch (e) { errors.push(`${key} に ${n} 番: ${(e as Error).message}`); }
  }
  check(`読む: 7 つの項目 × でたらめな値 ${junk.length} 通りで、落ちない・姿勢を計算できる`, errors.length === 0 && opened === 7 * junk.length, errors.slice(0, 4).join(' ／ '));
}

// ---- 口の作り方 ----
{
  const lips = { fps: 30, hold: 1, lead: 0, lips: true, shapes: false }; const p = E.setProject(S, { lips }); const std = { fps: 24, hold: 2, lead: 1, lips: true, shapes: true };
  check('口の作り方: 入れる・範囲に収める・同じなら作品もそのまま', JSON.stringify(p.lips) === JSON.stringify(lips) && E.setProject(p, { lips: { ...lips } }) === p && E.setProject(S, { lips: { ...lips, fps: 999 } }).lips!.fps === 60);
  check('口の作り方: 標準に戻すと、項目ごと無くなる（標準のままなら何も起きない）', !('lips' in E.setProject(p, { lips: std })) && E.setProject(S, { lips: std }) === S);
  check('口の作り方: ほかの設定と一緒でも 1 手で入る', E.setProject(S, { lips, name: '別' }).name === '別' && E.setProject(S, { lips, name: '別' }).lips!.fps === 30);
}

console.log(`\n${passes} passed, ${failures} failed`);
if (failures) process.exit(1);
