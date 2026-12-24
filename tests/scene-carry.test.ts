// Run with: node --experimental-strip-types --no-warnings tests/scene-carry.test.ts
// アニメで見ている動きと音を、そのまま動画へ（src/scene/carry.ts・docs/assetmaker/pro-contract.md §11）の試験:
// 動き・カットの長さ・文の在る音（セリフ）・無い音（効果音）・口の行の直し・途中から始まる音・いっぱい・古い作品・知らせの文。
import { sampleAnimation } from '../src/rig/anim.ts';
import { applySkin } from '../src/rig/character.ts';
import { pickAttachment, wornAlts } from '../src/rig/family.ts';
import { lipSyncMotion, mouthReadiness, mouthStretch } from '../src/rig/lipsync.ts';
import { buildMannequin } from '../src/rig/mannequin.ts';
import { newMotion } from '../src/rig/motion-edit.ts';
import { characterPalette, makeColorSkins } from '../src/rig/recolor.ts';
import { BUILTIN_TEMPLATES } from '../src/rig/templates.ts';
import { REST_BONE } from '../src/rig/types.ts';
import type { MouthKey, PngCodec, RigAnimation, SwapKey } from '../src/rig/types.ts';
import { carryInto, hasSound, placedText, swappedText, usesMotion } from '../src/scene/carry.ts';
import type { Carry } from '../src/scene/carry.ts';
import * as E from '../src/scene/edit.ts';
import { packScene, unpackScene } from '../src/scene/package.ts';
import { PoseTrack, castMotions } from '../src/scene/pose-track.ts';
import { addMannequin, sampleProject } from '../src/scene/sample.ts';
import { AUDIO_RATE, SCENE_FPS, SCENE_MAX_CLIPS, SCENE_MAX_ITEMS, SCENE_MAX_LINES, SCENE_MAX_SECONDS, SCENE_MAX_SOUNDS, SCENE_TEXT_MAX } from '../src/scene/types.ts';
import type { ActorItem, SceneProject } from '../src/scene/types.ts';
import { slicePcm, wavOf } from '../src/scene/ui-voices-kit.ts';
import { mouthFromText } from '../src/voice/index.ts';
import { oldMouths } from './scene-old-mouth.ts';

let passes = 0;
let failures = 0;
function check(name: string, ok: boolean, detail = ''): void {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
  if (ok) passes++; else failures++;
}
const J = JSON.stringify;
const must = (r: E.Added): { p: SceneProject; id: string } => { if (r.id === null) throw new Error('足せませんでした'); return { p: r.p, id: r.id }; };
const front = BUILTIN_TEMPLATES.find((t) => t.view === 'front')!;
const two = buildMannequin(front); // 口の絵は「基本」と「開き」
const one = buildMannequin(front, { variants: false }); // 口の絵は 1 枚だけ
/** 口の形（どれもコマの境目ではない時刻。境目ちょうどだと、端数の丸めで 1 コマ前後する）。 */
const SPOKEN: MouthKey[] = [{ t: 0, tag: 'closed', shape: 'n', level: 0 }, { t: 0.21, tag: 'open', shape: 'a', level: 1 }, { t: 0.51, tag: 'open', shape: 'i', level: 0.3 }, { t: 0.91, tag: 'closed', shape: 'n', level: 0 }, { t: 1.21, tag: 'open', shape: 'o', level: 0.8 }];
/** 10 の「セリフから口パクを作る」と同じ動き（2.08 秒・1 回きり）。 */
const lip = (character = two): RigAnimation => lipSyncMotion('front', { name: 'セリフ: あいう', duration: 2.08, mouth: SPOKEN, id: 'user-lip', family: character.family, character });
const mine = (id: string, o: Partial<RigAnimation> = {}): RigAnimation => ({ ...newMotion('front', { name: id, duration: 1, loop: true, id: `user-${id}` }), ...o });
/** 口の行だけの動き。 */
const row = (tags: SwapKey[], o: Partial<RigAnimation> = {}): RigAnimation => mine('row', { loop: false, duration: 2, slotTracks: [{ slot: 'mouth', tags }], ...o });
/** 出演者が 1 人いる、まっさらな作品。 */
const stageOf = (motions: readonly RigAnimation[], character = two, base = E.newProject()): { p: SceneProject; id: string } => must(E.addCast(base, { character, template: front, motions, name: '人' }));
const sound = (o: Partial<NonNullable<Carry['sound']>> = {}): NonNullable<Carry['sound']> => ({ name: 'こえ', bytes: new Uint8Array([1, 2, 3]), seconds: 2.08, offset: 0, volume: 1, text: '', ...o });
const go = (motions: readonly RigAnimation[], motionId: string, s: Carry['sound'] = null, o: { character?: typeof two; base?: SceneProject } = {}): ReturnType<typeof carryInto> => { const a = stageOf(motions, o.character, o.base); return carryInto(a.p, a.p.cuts[0].id, a.id, { motionId, sound: s }); };
const actorOf = (p: SceneProject, i = 0): ActorItem => p.cuts[i].items.at(-1) as ActorItem;
const clips = (p: SceneProject, i = 0): string => actorOf(p, i).motions.map((m) => `${m.motionId}@${m.start}x${m.speed}`).join();

// ---- 1. 動き ----
{
  const x = go([lip()], 'user-lip'); const a = stageOf([lip()]); const plain = must(E.addActor(a.p, 'c1', a.id)); const was = plain.p.cuts[0].items[0] as ActorItem;
  check('見ていた動きを、頭からカットの終わりまで（元の速さ）', clips(x.p) === 'user-lip@0x1' && x.itemId === actorOf(x.p).id && x.lineId === null && x.left === null, clips(x.p));
  check('動きのほか（置く所・大きさ・揺れ・影・背景・カメラ）は、ふつうに置いた時と同じ', J({ ...actorOf(x.p), motions: 0 }) === J({ ...was, motions: 0 }) && J({ ...x.p.cuts[0], items: 0, duration: 0 }) === J({ ...plain.p.cuts[0], items: 0, duration: 0 }));
  const gone = go([lip()], 'user-nai'); const idle = E.idleOf(gone.p.cast[0]);
  check('その出演者の一覧に無い動きなら、今までどおり「待機」・長さも 3 秒のまま', clips(gone.p) === `${idle}@0x1` && gone.p.cuts[0].duration === 3 && J(gone.p.cuts) === J(plain.p.cuts), clips(gone.p));
  const side = go([lip(), { ...mine('side'), views: ['side'] }], 'user-side'); check('このキャラの向きに使えない動きでも、「待機」', clips(side.p) === `${idle}@0x1`, clips(side.p));
  const walk = go([], 'walk'); check('組み込みの動きも、見ていた物で置く', clips(walk.p) === 'walk@0x1' && walk.p.cuts[0].duration === 3, clips(walk.p));
  check('元の作品は書き換えない・置けないカットや人なら何もしない', a.p.cuts[0].items.length === 0 && carryInto(a.p, 'c999', a.id, { motionId: 'walk', sound: null }).p === a.p && carryInto(a.p, 'c1', 'm999', { motionId: 'walk', sound: null }).itemId === null);
}

// ---- 2. カットの長さ ----
{
  const secs = (fps: number, m: RigAnimation, s: Carry['sound'] = null): number => go([m], m.id, s, { base: E.newProject({ fps }) }).p.cuts[0].duration;
  const once = (d: number): RigAnimation => mine('once', { loop: false, duration: d }); const near = (a: number, b: number): boolean => Math.abs(a - b) < 1e-9;
  check('1 回きりの動き: 動きの終わりまで（コマに切り上げ）', SCENE_FPS.every((fps) => { const d = secs(fps, once(2.08)); return near(d * fps, Math.round(d * fps)) && d >= 2.08 - 1e-9 && d < 2.08 + 1 / fps; }) && near(secs(30, once(2)), 2) && near(secs(24, once(1.25)), 1.25), SCENE_FPS.map((fps) => secs(fps, once(2.08))).join());
  check('音が動きより長ければ、音の終わりまで（ずれも足す）', near(secs(30, once(1), sound({ seconds: 2, offset: 0.5 })), 2.5) && near(secs(30, once(3), sound({ seconds: 2, offset: 0.5 })), 3));
  check('繰り返す動き: 音が無ければ今のまま・音が在れば、1 周と音の遅い方', secs(30, mine('loop')) === 3 && near(secs(30, mine('loop'), sound({ seconds: 1.7 })), 1.7) && near(secs(30, mine('loop', { duration: 4 }), sound({ seconds: 1.7 })), 4));
  check('短すぎる動きでも 0.5 秒', SCENE_FPS.every((fps) => near(secs(fps, once(0.25)), 0.5)));
  // 何か在るカット
  const a = stageOf([lip()]); const filled = (p: SceneProject, d: number): string => { const x = carryInto(E.setCutDuration(p, 'c1', d), 'c1', a.id, { motionId: 'user-lip', sound: null }); return x.p.cuts[0].duration.toFixed(3); };
  const img = must(E.addImage(a.p, { name: '絵', mime: 'image/png', bytes: new Uint8Array(4), width: 9, height: 9 })); const snd = must(E.addSound(a.p, { name: '音', mime: 'audio/wav', bytes: new Uint8Array(4), duration: 1 }));
  const others = [must(E.addActor(a.p, 'c1', a.id)).p, must(E.addImageItem(img.p, 'c1', img.id)).p, must(E.addLine(a.p, 'c1', 0, { text: 'ねえ' })).p, must(E.addClip(snd.p, 'c1', snd.id, 0)).p];
  check('人・絵・セリフ・効果音のどれかが在るカットは、縮めない・足りなければ伸ばす', others.every((p) => filled(p, 5) === '5.000' && filled(p, 1) === '2.100') && filled(a.p, 5) === '2.100', others.map((p) => `${filled(p, 5)}/${filled(p, 1)}`).join());
  check('何か在るカットに、繰り返す動きだけなら、短くても今のまま', carryInto(E.setCutDuration(others[2], 'c1', 0.5), 'c1', a.id, { motionId: 'walk', sound: null }).p.cuts[0].duration === 0.5);
}

// ---- 3. 文の在る音 = セリフ ----
{
  const m = lip(); const x = go([m], m.id, sound({ text: ' あいう ', volume: 0.6, offset: 0.5 })); const c = x.p.cuts[0]; const l = c.lines[0]; const s = x.p.sounds[0];
  check('セリフになる: 文・話す人・始まり・字幕・音量', c.lines.length === 1 && x.lineId === l.id && l.text === 'あいう' && l.actorId === x.itemId && l.speaker === '人' && l.start === 0.5 && l.subtitle && l.volume === 0.6 && c.sounds.length === 0, J({ ...l, mouth: 0 }));
  check('声はその音のまま・「手で直した口」の印は付けない', x.p.sounds.length === 1 && l.soundId === s.id && s.bytes.length === 3 && s.duration === 2.08 && s.mime === 'audio/wav' && !('mouthByHand' in l) && !('voice' in s));
  check('長い文は 400 文字まで', [...go([m], m.id, sound({ text: 'あ'.repeat(900) })).p.cuts[0].lines[0].text].length === SCENE_TEXT_MAX);
  // 今までの操作で作ったセリフと、項目が同じ（.amscene の形は変えない）
  const hand = E.setLineVoice(must(E.addLine(E.newProject(), 'c1', 0, { text: 'あいう' })).p, 'c1', 'l2', { mime: 'audio/wav', bytes: new Uint8Array(3), duration: 1, mouth: [] }); const keys = (o: object): string => Object.keys(o).sort().join();
  check('セリフと音の項目は、今までの物と同じ', keys(l) === keys(hand.cuts[0].lines[0]) && keys(s) === keys(hand.sounds[0]) && keys(x.p) === keys(E.newProject()), keys(l));
}

// ---- 4. 口の行 → セリフの口 ----
{
  const mouth = (m: RigAnimation, s: Partial<NonNullable<Carry['sound']>> = {}): string => go([m], m.id, sound({ text: 'あいう', ...s })).p.cuts[0].lines[0].mouth.map((k) => `${+k.t.toFixed(3)}${k.tag === 'open' ? '開' : '閉'}${k.shape ?? ''}${k.level ?? ''}`).join(' ');
  const tags = lip().slotTracks![0].tags!;
  check('声と同じ頭なら、動きの口の行のまま（形・開き具合・声の終わりの閉じも）', mouth(lip()) === '0閉n0 0.21開a1 0.51開i0.3 0.91閉n0 1.21開o0.8 2.08閉n' && tags.length === 6, mouth(lip()));
  check('声が後から始まれば、セリフの頭からの秒に直す（頭には、その時の口）', mouth(lip(), { offset: 0.3, seconds: 1.5 }) === '0開a1 0.21開i0.3 0.61閉n0 0.91開o0.8', mouth(lip(), { offset: 0.3, seconds: 1.5 }));
  check('名前で指す絵: 読める形はその形・読めなければ開き・「出さない」は閉じ・「そのまま」も閉じ', mouth(row([{ t: 0, tag: null, pick: '口_い' }, { t: 0.2, tag: null, pick: '叫び' }, { t: 0.4, tag: null, pick: null }, { t: 0.6, tag: null }, { t: 0.8, tag: null, pick: '閉じ' }, { t: 1, tag: 'closed', shape: 'n', pick: 'あ' }])) === '0開i 0.2開 0.4閉n 0.6閉 0.8閉n 1開a', mouth(row([{ t: 0, tag: null, pick: '口_い' }, { t: 0.2, tag: null, pick: '叫び' }, { t: 0.4, tag: null, pick: null }, { t: 0.6, tag: null }, { t: 0.8, tag: null, pick: '閉じ' }, { t: 1, tag: 'closed', shape: 'n', pick: 'あ' }])));
  // 名前で指す絵が、いつも出している絵（色違いを着ていれば、その元の名前でも）なら、閉じた口。動画で出る絵は、アニメで見ていた絵と同じ
  const named = (character: typeof two, names: readonly string[]): string => {
    const m = row(names.map((pick, i) => ({ t: i * 0.3, tag: null, pick }))); const x = go([m], m.id, sound({ text: 'あいう' }), { character }); const c = x.p.cuts[0]; const own = wornAlts(character.skins, 'mouth', character.slots.mouth);
    const track = new PoseTrack({ member: x.p.cast[0], item: c.items[0] as ActorItem, lines: c.lines, fps: 30 });
    return names.map((n, i) => { const f = i * 9 + 4; const was = pickAttachment('mouth', character.slots.mouth, sampleAnimation(m, f / 30).slots.mouth, own)?.name; const now = track.solve(f).items.find((k) => k.slot === 'mouth')?.attachment.name; const k = c.lines[0].mouth[i]; return `${n}:${k.tag === 'open' ? '開' : '閉'}${k.shape ?? ''}${was === now ? '' : `（アニメは ${was}・動画は ${now}）`}`; }).join(' ');
  };
  const mouths = (list: readonly string[], active = 0): typeof two => ({ ...two, slots: { ...two.slots, mouth: { variants: list.map((name, i) => ({ ...two.slots.mouth.variants[0], id: `q${i}`, name })), active } } });
  const src = characterPalette(two).map((x) => x.rgb); const dyed = makeColorSkins(two, [{ name: '緑', sources: src, targets: src.map(([r, g, b]) => [Math.round(r / 3), Math.min(255, 90 + (g >> 1)), Math.round(b / 3)] as [number, number, number]) }]).character; const green = applySkin(dyed, dyed.skins.at(-1)!.id);
  check('名前で指す絵: いつも出している絵なら閉じ（「基本」など、名前から形が読めない絵）', named(two, ['基本', '開き', '基本']) === '基本:閉n 開き:開 基本:閉n' && named(one, ['基本']) === '基本:閉n' && named(mouths(['笑い', '口', 'あ'], 1), ['口', 'あ']) === '口:閉n あ:開a', `${named(two, ['基本', '開き', '基本'])} ／ ${named(one, ['基本'])} ／ ${named(mouths(['笑い', '口', 'あ'], 1), ['口', 'あ'])}`);
  check('名前で指す絵: 色違いを着ていれば、元の名前でも写しの名前でも閉じ', green.slots.mouth.variants[green.slots.mouth.active].name === '基本 緑' && named(green, ['基本', '基本 緑', '開き']) === '基本:閉n 基本 緑:閉n 開き:開', named(green, ['基本', '基本 緑', '開き']));
  check('名前で指す絵: 名前から読める絵は、いつも出していても、読めたとおり（開いた口のまま描いたキャラ）', named(mouths(['開き', '閉じ']), ['開き', '閉じ']) === '開き:開 閉じ:閉n' && named(mouths(['あ', 'ん']), ['あ', 'ん']) === 'あ:開a ん:閉n', `${named(mouths(['開き', '閉じ']), ['開き', '閉じ'])} ／ ${named(mouths(['あ', 'ん']), ['あ', 'ん'])}`);
  check('形の付く前の口の行（開きと閉じだけ）も、そのまま', mouth(row([{ t: 0, tag: 'closed' }, { t: 0.3, tag: 'open' }, { t: 0.6, tag: 'closed' }])) === '0閉 0.3開 0.6閉');
  check('途中から始まる口の行: それまでは閉じ', mouth(row([{ t: 0.4, tag: 'open', shape: 'e' }])) === '0閉 0.4開e', mouth(row([{ t: 0.4, tag: 'open', shape: 'e' }])));
  const loop = row([{ t: 0, tag: 'closed' }, { t: 0.5, tag: 'open' }], { loop: true, duration: 1 }); check('繰り返す動き: セリフの終わりまで、周ごとに並ぶ', mouth(loop, { offset: 0.25, seconds: 2 }) === '0閉 0.25開 0.75閉 1.25開 1.75閉 2.25開', mouth(loop, { offset: 0.25, seconds: 2 }));
  // 口の行が無い動き・持っていない動き: 文から（作品の口の動かし方で）
  const lips = { fps: 12, hold: 3, lead: 1, lips: true, shapes: true }; const base = E.setProject(E.newProject(), { lips }); const line = (m: RigAnimation, id: string) => go([m], id, sound({ text: 'こんにちは' }), { base }).p.cuts[0].lines[0].mouth;
  check('口の行の無い動き・一覧に無い動きなら、文から作る（作品の「口の動かし方」で）', J(line(mine('nod'), 'user-nod')) === J(mouthFromText('こんにちは', 2.08, lips)) && J(line(lip(), 'user-nai')) === J(mouthFromText('こんにちは', 2.08, lips)) && line(mine('nod'), 'user-nod').some((k) => k.tag === 'open'));
}

// ---- 5. 動画で見える口が、アニメで見ていた口と同じ ----
{
  const calm = { breath: 0, blink: 0, sway: 0 };
  /** 10 の口パクは、口の骨を 0.05 秒かけて伸ばす（lipsync.ts）。セリフの口は、印の所ですぐ替わる。その移る間か。 */
  const RAMP = 0.05; const moving = (m: RigAnimation, t: number): boolean => m.slotTracks![0].tags!.some((g) => { const at = Math.min(g.t, m.duration - RAMP); return t > at - 1e-9 && t < at + RAMP - 1e-9; });
  /** 時刻 t の口の印の、いっぱいに伸びた大きさ。 */
  const full = (m: RigAnimation, t: number): { sx: number; sy: number } => { const g = m.slotTracks![0].tags!.filter((x) => x.t <= t + 1e-9).at(-1)!; return g.tag === 'open' ? mouthStretch(g.shape, g.level ?? 1) : { sx: 1, sy: 1 }; };
  /** 全部のコマで、動画の口（絵と伸び）と、アニメの同じ時刻の口を比べる。違ったコマ・セリフの口が先に着いているコマの数と、いちばん大きい縦の伸び。 */
  const compare = (character: typeof two, offset: number): { bad: number[]; ahead: number; sy: number; keys: number } => {
    const m = lip(character); const x = go([m], m.id, sound({ text: 'あいう', offset, seconds: 2.08 - offset }), { character }); const p = E.setItem(x.p, 'c1', x.itemId!, { auto: calm }); const c = p.cuts[0]; const bad: number[] = []; let sy = 0; let ahead = 0;
    const track = new PoseTrack({ member: p.cast[0], item: c.items[0] as ActorItem, lines: c.lines, fps: p.fps });
    for (let f = 0; f < Math.round(c.duration * p.fps); f++) {
      const t = f / p.fps; const early = character === one && t > offset - 1e-9 && moving(m, t);
      const a = track.pose(f); const b = sampleAnimation(m, t); const s = character.slots.mouth; const u = a.bones.mouth ?? REST_BONE; const v = early ? full(m, t) : b.bones.mouth ?? REST_BONE; sy = Math.max(sy, u.sy); if (early) ahead++;
      if (pickAttachment('mouth', s, a.slots.mouth) !== pickAttachment('mouth', s, b.slots.mouth) || Math.abs(u.sx - v.sx) > 1e-6 || Math.abs(u.sy - v.sy) > 1e-6) bad.push(f);
    }
    return { bad, ahead, sy, keys: c.lines[0].mouth.length };
  };
  const a = [compare(two, 0), compare(two, 0.5)]; check('「開き」の絵が在るキャラ: どのコマも同じ口', mouthReadiness(two) === 'ok' && a.every((r) => !r.bad.length && r.keys > 0), J(a));
  const b = [compare(one, 0), compare(one, 0.5)]; check('口の絵が 1 枚だけのキャラ: セリフにも口が入り、どのコマも同じ口（動きの伸びと掛け合わせて 2 倍近くにしない。違うのは、口が移る 0.05 秒の間、セリフの口が先に着いている事だけ）', mouthReadiness(one) === 'no-open' && b.every((r) => !r.bad.length && r.keys > 3 && r.ahead > 0 && r.ahead < 12 && r.sy > 1.5 && r.sy < 1.9 + 1e-6), J(b));
  const plain = go([mine('nod')], 'user-nod', sound({ text: 'あいう' }), { character: one }).p.cuts[0].lines[0]; check('口の絵が 1 枚でも、動きが口を伸ばさないなら、セリフの口で話す', plain.mouth.some((k) => k.tag === 'open'));

  // 動きとセリフの両方に口が在る所の姿勢（手で置いた物も同じ）。line = セリフの口（0.2〜1.2 秒。印の時刻は、コマの境目から外す）
  const said: MouthKey[] = [{ t: 0, tag: 'closed' }, { t: 0.19, tag: 'open', shape: 'a' }, { t: 0.59, tag: 'open' }, { t: 0.79, tag: 'closed' }];
  const poses = (character: typeof two, motions: readonly RigAnimation[], id: string, line: MouthKey[] | null): ReturnType<PoseTrack['pose']>[] => {
    const a = stageOf(motions, character); const k = must(E.addActor(a.p, 'c1', a.id)); let p = E.setItem(E.putMotion(k.p, 'c1', k.id, 0, id).p, 'c1', k.id, { auto: calm });
    if (line) { const l = must(E.addLine(p, 'c1', 0.2, { text: 'あ', actorId: k.id })); p = E.setLineMouth(E.setLine(l.p, 'c1', l.id, { duration: 1 }), 'c1', l.id, line, false); }
    const track = new PoseTrack({ member: p.cast[0], item: p.cuts[0].items[0] as ActorItem, lines: p.cuts[0].lines, fps: 30 }); return Array.from({ length: 45 }, (_, f) => track.pose(f));
  };
  const talking = (f: number): boolean => f >= 6 && f < 36; const want = (f: number): { sx: number; sy: number } => (f < 12 || f >= 30 ? { sx: 1, sy: 1 } : mouthStretch(f < 24 ? 'a' : undefined, 1));
  const grin = mine('grin', { duration: 2, tracks: [{ bone: 'mouth', prop: 'sx', keys: [{ t: 0, v: 1.4 }] }, { bone: 'mouth', prop: 'sy', keys: [{ t: 0, v: 1.8 }] }, { bone: 'mouth', prop: 'rot', keys: [{ t: 0, v: 7 }] }, { bone: 'mouth', prop: 'ty', keys: [{ t: 0, v: 0.02 }] }] });
  const free = poses(one, [grin], grin.id, null); const spoken = poses(one, [grin], grin.id, said);
  check('口の絵が 1 枚: セリフが口を動かす間は、動きの伸びをセリフの伸びに置き換える（閉じている間は伸ばさない）・回転と位置は動きのまま・セリフの前と後は動きのまま',
    spoken.every((x, f) => { const m = x.bones.mouth; const k = talking(f) ? want(f) : { sx: 1.4, sy: 1.8 }; return Math.abs(m.sx - k.sx) < 1e-9 && Math.abs(m.sy - k.sy) < 1e-9 && m.rot === free[f].bones.mouth.rot && m.ty === free[f].bones.mouth.ty && m.rot === 7; }), J(spoken.map((x, f) => [f, x.bones.mouth.sx, x.bones.mouth.sy]).filter((_, f) => f % 6 === 0)));
  const pair = poses(two, [grin], grin.id, said); check('口の絵が 2 枚以上: 動きの伸びは今までどおり動きのまま（口は絵の差し替えで話す）', J(pair.map((x) => x.bones.mouth)) === J(poses(two, [grin], grin.id, null).map((x) => x.bones.mouth)) && pair[15].slots.mouth?.tag === 'open');
  /** 口の印・口の骨の縦横・セリフが動かす下あごを除いた姿勢。 */
  const others = (x: ReturnType<PoseTrack['pose']>): string => { const { mouth: _s, ...slots } = x.slots; const { mouth: b = REST_BONE, jaw: _j, ...bones } = x.bones; return J([bones, slots, { ...b, sx: 0, sy: 0 }, x.ground]); };
  const list = castMotions(stageOf([]).p.cast[0]); const off = list.filter((m) => { const a = poses(one, [], m.id, null); const s = poses(one, [], m.id, said); return !s.every((x, f) => others(x) === others(a[f]) && (talking(f) ? Math.abs((x.bones.mouth ?? REST_BONE).sy - want(f).sy) < 1e-9 && Math.abs((x.bones.mouth ?? REST_BONE).sx - want(f).sx) < 1e-9 : J(x) === J(a[f]))); });
  check(`口の絵が 1 枚: 組み込みの動き ${list.length} 本とも、セリフが替えるのは口の印と口の骨の縦横だけ`, list.length > 50 && !off.length, off.map((m) => m.name).join());
}

// ---- 5b. 口をセリフへ写した印（MotionClip.spoken・契約 §12.1） ----
{
  const calm = { breath: 0, blink: 0, sway: 0 }; const spokenOf = (p: SceneProject): string => J(actorOf(p).motions[0].spoken ?? null);
  const say = sound({ text: 'あいう', offset: 0.5, seconds: 1.5, volume: 0.6 }); const x = go([lip()], 'user-lip', say); const l = x.p.cuts[0].lines[0];
  check('印: 区間 = ずれ〜ずれ + セリフの長さ（動きの時刻）・その時の音量', spokenOf(x.p) === J({ from: 0.5, to: 0.5 + l.duration, volume: 0.6 }), spokenOf(x.p));
  check('印: 口の行の無い動き・文の無い音・音の無い動き・一覧に無い動きには付けない', [go([mine('nod')], 'user-nod', say), go([lip()], 'user-lip', sound()), go([lip()], 'user-lip'), go([lip()], 'user-nai', say)].every((r) => spokenOf(r.p) === 'null'));
  /** 1 人目の、コマごとの [口の印, 形か名前, 口の骨の横・縦, 下あご]。 */
  const poses = (p: SceneProject, i = 0): string[] => { const c = p.cuts[i]; const it = { ...actorOf(p, i), auto: calm }; const t = new PoseTrack({ member: p.cast[0], item: it, lines: c.lines.filter((k) => k.actorId === it.id), fps: p.fps }); return Array.from({ length: Math.round(c.duration * p.fps) }, (_, f) => { const s = t.pose(f); const b = s.bones.mouth ?? REST_BONE; const m = s.slots.mouth; return J([m?.tag ?? null, m?.pick ?? m?.shape ?? null, +b.sx.toFixed(6), +b.sy.toFixed(6), +(s.bones.jaw?.ty ?? 0).toFixed(6)]); }); };
  const still = J([null, null, 1, 1, 0]); const wide = (p: SceneProject, sec: number): SceneProject => E.setCutDuration(p, 'c1', sec); const bare = (p: SceneProject): SceneProject => ({ ...p, cuts: p.cuts.map((c) => ({ ...c, items: c.items.map((it) => (it.kind === 'actor' ? { ...it, motions: it.motions.map(({ spoken: _s, ...m }) => m) } : it)) })) });
  for (const [name, character] of [['「開き」の絵が在るキャラ', two], ['口の絵が 1 枚だけのキャラ（口の骨の伸びも）', one], ['下あごが別の絵のキャラ（下あごの開きも）', { ...two, slots: { ...two.slots, jaw: { variants: [{ ...two.slots.mouth.variants[0], id: 'jaw', name: '下あご' }], active: 0 } } }]] as const) {
    const p = wide(go([lip(character)], 'user-lip', sound({ text: 'あいう' }), { character }).p, 6); const id = p.cuts[0].lines[0].id; const at0 = poses(p); const late = poses(E.setLine(p, 'c1', id, { start: 3 })); const none = poses(E.removeLine(p, 'c1', id)); const end = Math.round(p.cuts[0].lines[0].duration * p.fps);
    check(`${name}: セリフをずらすと、元の場所の口は動かず、ずらした先で同じ口が動く・消すと動かない`, late.slice(0, end).every((k) => k === still) && J(late.slice(90, 90 + end)) === J(at0.slice(0, end)) && none.slice(0, end).every((k) => k === still) && at0.slice(0, end).some((k) => k.includes('open')), J(late.slice(0, end).find((k) => k !== still) ?? null));
    const old = bare(E.setLine(p, 'c1', id, { start: 3 })); check(`${name}: 印の無い動き（前に保存した作品）は、今までどおり動く`, poses(old).slice(0, end).some((k) => k.includes('open')) && J(poses(bare(p))) === J(at0));
  }
  // 区間の外の口・速さ・繰り返し
  const outer = row([{ t: 0, tag: null, pick: '開き' }, { t: 0.55, tag: 'open' }, { t: 1.4, tag: null, pick: '開き' }], { duration: 3 }); const y = go([outer], 'user-row', sound({ text: 'あ', offset: 0.5, seconds: 0.55 })).p; const sp = actorOf(y).motions[0].spoken!; const gone = poses(E.removeLine(y, 'c1', y.cuts[0].lines[0].id));
  check('区間の外に手で付けた口は、今までどおり', gone[14].includes('開き') && gone[15] === still && gone[Math.ceil(sp.to * 30) - 1] === still && gone[45].includes('開き'), `${sp.from}〜${sp.to} ${gone[14]} ${gone[15]} ${gone[45]}`);
  const clip = (p: SceneProject, patch: Parameters<typeof E.setMotion>[4]): SceneProject => E.setMotion(p, 'c1', actorOf(p).id, actorOf(p).motions[0].id, patch); const fast = poses(clip(E.removeLine(y, 'c1', y.cuts[0].lines[0].id), { speed: 2 }));
  check('速さを変えた動き: 区間は動きの時刻で見る', fast[7].includes('開き') && fast[8] === still && fast[Math.ceil(sp.to * 15) - 1] === still && fast[23].includes('開き'), J([fast[7], fast[8], fast[23]]));
  const loop = (duration: number, seconds: number): string[] => { const p = wide(go([row([{ t: 0, tag: 'open' }], { loop: true, duration })], 'user-row', sound({ text: 'あ', offset: 0.75 * duration, seconds })).p, 6); return poses(E.removeLine(p, 'c1', p.cuts[0].lines[0].id)); };
  const part = loop(2, 0.75); check('繰り返す動き: どの周でも、折り返した後の時刻で見る（周の終わりをまたぐ区間も）', part[0] === still && part[14] === still && part[15].includes('open') && part[44].includes('open') && part[45] === still && part.slice(60).every((k, i) => k === part[i % 60]), part.map((k) => (k === still ? '-' : 'o')).join(''));
  check('繰り返す動き: 区間が 1 周より長ければ、いつも', loop(1, 2).every((k) => k === still));
  // 分けたカット・移る途中・続きからの計算
  const p = go([lip(), mine('grin', { slotTracks: [{ slot: 'mouth', tags: [{ t: 0, tag: 'open' }] }] })], 'user-lip', sound({ text: 'あいう' })).p; const cut = must(E.splitCut(E.removeLine(p, 'c1', p.cuts[0].lines[0].id), 'c1', 1)).p; check('分けたカット（始まりが負の動き）でも同じ', J(actorOf(cut, 1).motions[0].spoken) === J(actorOf(p).motions[0].spoken) && [...poses(cut, 0), ...poses(cut, 1)].every((k) => k === still));
  const quiet = wide(E.removeLine(p, 'c1', p.cuts[0].lines[0].id), 4); const mixed = E.setMotion(E.putMotion(quiet, 'c1', actorOf(p).id, 1, 'user-grin').p, 'c1', actorOf(p).id, `v${quiet.nextId}`, { blend: 0.5 }); const mix = poses(mixed); check('前の動きから移る途中でも、印の在る側の口は使わない', mix.slice(0, 37).every((k) => k === still) && mix[45].includes('open'), mix.slice(28, 48).map((k) => (k === still ? '-' : 'o')).join(''));
  check('動きを別の物に替えたら、印は外れる', spokenOf(clip(p, { motionId: 'user-grin' })) === 'null');
  const track = (q: SceneProject, old?: PoseTrack): PoseTrack => new PoseTrack({ member: q.cast[0], item: actorOf(q), lines: [], fps: 30 }, old); const long = wide(quiet, 6); const first = track(bare(long)); first.pose(170); const again = track(long, first); const input = { member: long.cast[0], item: actorOf(long), lines: [], fps: 30 };
  check('印が付いた・外れた時は、覚えた姿勢を使い回さない', !first.matches(input) && again.matches(input) && J(Array.from({ length: 170 }, (_, f) => again.pose(f))) === J(Array.from({ length: 170 }, (_, f) => track(long).pose(f))) && J(first.pose(9)) !== J(again.pose(9)));
}

// ---- 6. 文の無い音 = 効果音・途中から始まる音 ----
{
  const m = lip(); const x = go([m], m.id, sound({ offset: 0.4, volume: 0.25, text: '  ' })); const c = x.p.cuts[0]; const e = c.sounds[0];
  check('効果音になる: 始まり・音量・名前・繰り返さない', c.lines.length === 0 && x.lineId === null && c.sounds.length === 1 && e.start === 0.4 && e.offset === 0 && e.duration === null && e.volume === 0.25 && !e.loop && x.p.sounds[0].name === 'こえ' && e.soundId === x.p.sounds[0].id && Math.abs(c.duration - 2.5) < 1e-9, J(e));
  const track = new PoseTrack({ member: x.p.cast[0], item: actorOf(x.p), lines: c.lines, fps: 30 }); check('口は、動きの口の行がそのまま動く', track.pose(9).slots.mouth?.tag === 'open' && track.pose(30).slots.mouth?.tag === 'closed');
  // 0.5 秒の所から始まる音（画面の側と同じ切り方）: 頭を切って 0 秒から
  const pcm = { channels: [Float32Array.from({ length: 2 * AUDIO_RATE }, (_, i) => (i < AUDIO_RATE / 2 ? 0.5 : -0.25))], length: 2 * AUDIO_RATE }; const cut = slicePcm(pcm, 0.5, 2); const bytes = wavOf(cut); const first = new DataView(bytes.buffer, bytes.byteOffset).getInt16(44, true);
  const y = go([m], m.id, sound({ text: 'あいう', bytes, seconds: cut.length / AUDIO_RATE })); check('途中から始まる音: 頭を切った音を 0 秒から。口の時刻は、動きのまま', cut.length === 1.5 * AUDIO_RATE && first < 0 && y.p.cuts[0].lines[0].start === 0 && y.p.sounds[0].duration === 1.5 && y.p.cuts[0].lines[0].mouth[1].t === 0.21, `${first} ${J(y.p.cuts[0].lines[0].mouth[1])}`);
}

// ---- 7. いっぱい ----
{
  const m = lip(); const many = (n: number): SceneProject => ({ ...E.newProject(), sounds: Array.from({ length: n }, (_, i) => ({ id: `s${100000 + i}`, name: `音 ${i}`, mime: 'audio/wav', bytes: new Uint8Array(1), duration: 1 })) });
  const tight = go([m], m.id, sound({ text: 'あいう', seconds: 9 }), { base: many(SCENE_MAX_SOUNDS) }); check('音がいっぱい: 動きだけ置く（長さも動きの分）・入らなかったと返す', tight.left === 'sound' && clips(tight.p) === 'user-lip@0x1' && tight.lineId === null && !tight.p.cuts[0].lines.length && tight.p.sounds.length === SCENE_MAX_SOUNDS && Math.abs(tight.p.cuts[0].duration - 2.1) < 1e-9, `${tight.left} ${tight.p.cuts[0].duration}`);
  check('音がいっぱいでも、音の無い動きなら、入らなかった物は無い・あと 1 つなら入る', go([m], m.id, null, { base: many(SCENE_MAX_SOUNDS) }).left === null && go([m], m.id, sound({ text: 'あいう' }), { base: many(SCENE_MAX_SOUNDS - 1) }).left === null && go([m], m.id, sound(), { base: many(SCENE_MAX_SOUNDS) }).left === 'sound');
  // カットのセリフ・効果音がいっぱい（音の数には、まだ空きが在る）
  const a = stageOf([m]); const snd = must(E.addSound(a.p, { name: '音', mime: 'audio/wav', bytes: new Uint8Array(1), duration: 0.1 })); let talk = snd.p; let noisy = snd.p;
  for (let i = 0; i < SCENE_MAX_LINES; i++) talk = must(E.addLine(talk, 'c1', 0, { text: 'ねえ' })).p;
  for (let i = 0; i < SCENE_MAX_CLIPS; i++) noisy = must(E.addClip(noisy, 'c1', snd.id, 0)).p;
  const put = (p: SceneProject, text: string): string => { const x = carryInto(p, 'c1', a.id, { motionId: m.id, sound: sound({ text }) }); const c = x.p.cuts[0]; return `${x.left} ${clips(x.p)} ${c.lines.length - p.cuts[0].lines.length} ${c.sounds.length - p.cuts[0].sounds.length} ${x.p.sounds.length - p.sounds.length}`; };
  check('カットのセリフがいっぱい（効果音がいっぱい）: 動きだけ置く・入らなかったと返す・使わない音を作品に残さない', put(talk, 'あいう') === 'sound user-lip@0x1 0 0 0' && put(noisy, '') === 'sound user-lip@0x1 0 0 0', `${put(talk, 'あいう')} / ${put(noisy, '')}`);
  check('いっぱいなのが別の方なら、ふつうに入る', put(talk, '') === 'null user-lip@0x1 0 1 1' && put(noisy, 'あいう') === 'null user-lip@0x1 1 0 1', `${put(talk, '')} / ${put(noisy, 'あいう')}`);
  // 全部で 10 分まで: 最後のカットには、あと 5 秒しか無い
  let p = E.setCutDuration(a.p, 'c1', 120); for (const d of [120, 120, 120, 115, 3]) { const c = must(E.addCut(p, null)); p = E.setCutDuration(c.p, c.id, d); }
  const last = p.cuts[5].id; const room = (s: Carry['sound']): ReturnType<typeof carryInto> => carryInto(p, last, a.id, { motionId: m.id, sound: s }); const total = (q: SceneProject): number => q.cuts.reduce((n, c) => n + c.duration, 0);
  const over = room(sound({ seconds: 8, offset: 1 })); check('全部の長さがいっぱい: 伸ばせる所まで伸ばして、音は置く・収まらない所があると返す', over.left === 'time' && over.p.cuts[5].duration === 5 && total(over.p) === SCENE_MAX_SECONDS && over.p.cuts[5].sounds[0].start === 1, `${over.left} ${over.p.cuts[5].duration}`);
  const late = room(sound({ seconds: 8, offset: 6, text: 'あいう' })); check('カットの終わりより後に始まる音は、違う時刻に置かない', late.left === 'time' && !late.p.cuts[5].lines.length && !late.p.sounds.length && late.itemId !== null);
  check('収まる時は、入らなかった物は無い', room(sound({ seconds: 4, offset: 1 })).left === null);
  let full = a.p; for (let i = 0; i < SCENE_MAX_ITEMS; i++) full = must(E.addActor(full, 'c1', a.id)).p; const no = carryInto(full, 'c1', a.id, { motionId: m.id, sound: sound() }); check(`人と絵が ${SCENE_MAX_ITEMS} 個のカットには置けない（作品はそのまま）`, no.itemId === null && no.p === full && no.left === null);
}

// ---- 8. 古い作品・保存 ----
{
  const png: PngCodec = {
    async encode(img) { const out = new Uint8Array(8 + img.data.length); const v = new DataView(out.buffer); v.setUint32(0, img.width); v.setUint32(4, img.height); out.set(img.data, 8); return out; },
    async decode(b) { const v = new DataView(b.buffer, b.byteOffset, b.byteLength); return { width: v.getUint32(0), height: v.getUint32(4), data: new Uint8ClampedArray(b.subarray(8)) }; },
  };
  const old = oldMouths(sampleProject()); const c2 = old.cuts[1].id; const who = must(E.addCast(old, { character: two, template: front, motions: [lip()], name: '人' })); const x = carryInto(who.p, c2, who.id, { motionId: 'user-lip', sound: sound({ text: 'あいう' }) }); const c = x.p.cuts[1];
  check('古い作品（形の無い口）に足しても、前からある物は同じ物のまま', x.p.cuts[0] === old.cuts[0] && x.p.cuts[2] === old.cuts[2] && old.cuts[1].items.every((i) => c.items.includes(i)) && old.cuts[1].lines.every((l) => c.lines.includes(l)) && c.duration === old.cuts[1].duration && c.lines.length === old.cuts[1].lines.length + 1);
  const back = (await unpackScene(await packScene(x.p, png), png)).project;
  /** 項目の並びをそろえた中身（保存すると、項目の順だけは変わる）。 */
  const flat = (p: SceneProject): string => J([p.cuts, p.sounds, p.cast.map((m) => m.motions)], (_k, v: unknown) => (v instanceof Uint8Array ? [...v] : typeof v === 'object' && v !== null && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1))) : v));
  check('保存して開いても同じ（カット・音・出演者の動き）', flat(back) === flat(x.p) && back.cuts[1].lines.some((l) => l.text === 'あいう' && l.mouth.length === 6));
  check('使っている動きを見分ける', usesMotion(x.p, who.id, 'user-lip') && !usesMotion(who.p, who.id, 'user-lip') && !usesMotion(x.p, old.cast[0].id, 'user-lip') && !usesMotion(x.p, who.id, 'walk'));
  check('敷いた音が作品に在るかを、中身（長さとバイト列）で見分ける（名前・ずれ・音量・文は見ない。保存して開いた後も同じ。音の無い動きは、在るのと同じ）', hasSound(x.p, sound({ name: '別の名前', offset: 1, volume: 0.2, text: '別の文' })) && hasSound(back, sound()) && !hasSound(who.p, sound()) && !hasSound(x.p, sound({ bytes: new Uint8Array([1, 2, 4]) })) && !hasSound(x.p, sound({ bytes: new Uint8Array([1, 2]) })) && !hasSound(x.p, sound({ bytes: new Uint8Array([1, 2, 3, 4]) })) && hasSound(who.p, null));
}

// ---- 9. 知らせの文 ----
{
  const none = { lost: [], faces: [], skins: [] };
  check('入れ替えの知らせ: 無くなった物が無い時と、動きだけの時は、今までの文のまま', swappedText('アキ', none) === '動画の「アキ」を、今の姿に入れ替えました' && swappedText('アキ', { ...none, lost: ['投げる', 'ばんざい', '走る', '跳ぶ', '寝る'] }) === '動画の「アキ」を、今の姿に入れ替えました。無くなった動き（投げる・ばんざい・走る ほか 2 つ）の所は「待機」にしました');
  check('入れ替えの知らせ: 無くなった口の絵の名前も言う（3 つまで）・両方なら 1 つにまとめる', swappedText('アキ', { ...none, faces: ['笑い口'] }) === '動画の「アキ」を、今の姿に入れ替えました。無くなった口の絵（笑い口）の所は、ふつうの口にしました'
    && swappedText('アキ', { ...none, lost: ['投げる'], faces: ['い', 'ろ', 'は', 'に'] }) === '動画の「アキ」を、今の姿に入れ替えました。無くなった動き（投げる）の所は「待機」にしました。無くなった口の絵（い・ろ・は ほか 1 つ）の所は、ふつうの口にしました');
  check('入れ替えの知らせ: 無くなった衣装の名前も言う（3 つまで）・3 つとも在る時も 1 つにまとめる', swappedText('アキ', { ...none, skins: ['色違い'] }) === '動画の「アキ」を、今の姿に入れ替えました。無くなった衣装（色違い）の所は、今の見た目にしました'
    && swappedText('アキ', { lost: ['投げる'], faces: ['笑い口'], skins: ['夏', '秋', '冬', '春', '梅雨'] }) === '動画の「アキ」を、今の姿に入れ替えました。無くなった動き（投げる）の所は「待機」にしました。無くなった口の絵（笑い口）の所は、ふつうの口にしました。無くなった衣装（夏・秋・冬 ほか 2 つ）の所は、今の見た目にしました');
  const a = stageOf([lip()]); const said = (s: Carry['sound'], fresh = false): string => placedText(a.p, carryInto(a.p, 'c1', a.id, { motionId: 'user-lip', sound: s }), 'c1', fresh);
  check('置いた知らせ: 動きの名前・音をどこに入れたか', said(null) === '「セリフ: あいう」で置きました' && said(sound({ text: 'あいう' })) === '「セリフ: あいう」で置きました。声は「セリフ」に入れました' && said(sound()) === '「セリフ: あいう」で置きました。音は「効果音」に入れました' && said(sound({ text: 'あいう' }), true) === '「セリフ: あいう」を、新しいカットに置きました。声は「セリフ」に入れました', said(sound({ text: 'あいう' }), true));
  check('置いた知らせ: 入らなかった音は「入れました」と言わない・使えない動きは「待機」', placedText(a.p, carryInto(a.p, 'c1', a.id, { motionId: 'user-nai', sound: null }), 'c1', false) === '「待機」で置きました');
}

// 横向き・斜めの人形でも置ける
for (const view of ['side', 'quarter']) { const a = must(addMannequin(E.newProject(), '人', view)); const walk = castMotions(a.p.cast[0]).find((m) => m.name === '歩き')!.id; const x = carryInto(a.p, 'c1', a.id, { motionId: walk, sound: sound({ text: 'やあ' }) }); check(`${view} のキャラでも、動きとセリフで置く`, clips(x.p) === `${walk}@0x1` && x.p.cuts[0].lines[0].actorId === x.itemId, clips(x.p)); }

console.log(`\n${passes} PASS・${failures} FAIL`);
if (failures) process.exit(1);
