// Run with: node --experimental-strip-types --no-warnings tests/live-record.test.ts
// 演じる（契約 docs/assetmaker/pro-contract.md §4）の録りと、カメラ・マイク・手をまとめる所（createRecorder・createLiveSource）。時計は試験が進める。
import { readFileSync } from 'node:fs';
import { calibrate, faceToLive } from '../src/rig/live/map.ts';
import { manualParams } from '../src/rig/live/manual.ts';
import { livePose, liveRise } from '../src/rig/live/pose.ts';
import { createRecorder } from '../src/rig/live/record.ts';
import { createLiveSource } from '../src/rig/live/source.ts';
import type { LiveRig } from '../src/rig/live/source.ts';
import { LIVE_OPTIONS, LIVE_REST } from '../src/rig/live/types.ts';
import type { FaceRaw, LiveOptions, LiveParams } from '../src/rig/live/types.ts';
import { LID_SHUT } from '../src/rig/face/params.ts';
import { sampleAnimation, validateAnimation } from '../src/rig/anim.ts';
import { isFaceControl } from '../src/rig/family.ts';
import { lipSyncMotion } from '../src/rig/lipsync.ts';
import { buildMannequin } from '../src/rig/mannequin.ts';
import { motionFromJson, motionToJson } from '../src/rig/motion-edit.ts';
import { BUILTIN_TEMPLATES } from '../src/rig/templates.ts';
import { REST_BONE } from '../src/rig/types.ts';
import type { BoneProp, FramePose, MouthShape, RigAnimation, RigCharacter, RigTemplate } from '../src/rig/types.ts';
import { createVowelStream } from '../src/voice/index.ts';
import { rng, say, SPEAKERS } from './voice-synth.ts';

let passes = 0;
let failures = 0;
function check(name: string, ok: boolean, detail = ''): void {
  if (ok) passes++; else failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok || !detail ? '' : `\n      ${detail}`}`);
}
const near = (a: number, b: number, tol: number): boolean => Math.abs(a - b) <= tol;
const P = (o: Partial<LiveParams> = {}): LiveParams => ({ ...LIVE_REST, mouth: { ...LIVE_REST.mouth }, ...o });
interface Doll { t: RigTemplate; c: RigCharacter; rise: number }
const dolls: Doll[] = BUILTIN_TEMPLATES.map((t) => { const c = buildMannequin(t); return { t, c, rise: liveRise(c, t) }; });
const doll = (id: string): Doll => dolls.find((d) => d.t.id === id)!;
const HUMAN = doll('front-standard');
const to = (d: Doll): { view: RigCharacter['view']; family: RigTemplate['family']; character: RigCharacter } => ({ view: d.c.view, family: d.t.family, character: d.c });
const keysOf = (a: RigAnimation): number => a.tracks.reduce((s, x) => s + x.keys.length, 0) + (a.slotTracks ?? []).reduce((s, x) => s + (x.tags?.length ?? 0), 0);
const marks = (a: RigAnimation): { t: number; tag: string | null; shape?: MouthShape; level?: number }[] => a.slotTracks?.find((s) => s.slot === 'mouth')?.tags ?? [];
const at = (p: FramePose, bone: string, prop: BoneProp): number => p.bones[bone]?.[prop] ?? REST_BONE[prop];
const tolOf = (bone: string, prop: BoneProp): number => (prop === 'rot' ? 0.35 : prop === 'sx' || prop === 'sy' ? 0.02 : isFaceControl(bone) ? 0.02 : 0.0015);

type Shot = [t: number, pose: FramePose];
/** 演技（時刻 → 値）を、20〜60 回/秒の不規則な間隔で姿勢にする。 */
function act(d: Doll, seconds: number, of: (t: number) => LiveParams, seed = 5, o: LiveOptions = LIVE_OPTIONS): Shot[] {
  const r = rng(seed); const out: Shot[] = [];
  for (let t = 0.004; ; t += 1 / (20 + 40 * r())) { const s = Math.min(t, seconds); out.push([s, livePose(d.c, d.t, of(s), o, d.rise)]); if (s >= seconds) return out; }
}
function record(shots: readonly Shot[], thin = 1, fps = 24): ReturnType<typeof createRecorder> {
  const rec = createRecorder({ name: '演じた', fps, thin }); for (const [t, p] of shots) rec.push(t, p); return rec;
}
/** 録る前の値（前後の姿勢の間を直線で結ぶ。角度は近い回り方で）。 */
function truth(shots: readonly Shot[], t: number, bone: string, prop: BoneProp): number {
  let i = 0; while (i < shots.length - 2 && shots[i + 1][0] <= t) i++;
  const [t0, p0] = shots[i]; const [t1, p1] = shots[i + 1]; const u = Math.min(1, Math.max(0, (t - t0) / (t1 - t0))); const a = at(p0, bone, prop); let b = at(p1, bone, prop);
  if (prop === 'rot') b = a + ((((b - a + 180) % 360) + 360) % 360) - 180;
  return a + (b - a) * u;
}
const turnBack = (d: number): number => Math.abs(((((d + 180) % 360) + 360) % 360) - 180);

// 首を振る・うなずく・かしげる・見回す・まゆ・体のゆれ（0.2〜0.9 Hz）と、3 回のまばたき・しゃべる口
const wave = (t: number, hz: number, phase: number): number => Math.sin(2 * Math.PI * hz * t + phase);
const talk = (t: number): LiveParams['mouth'] => { const k = Math.floor(t * 4) % 5; const v = Math.max(0, wave(t, 2, 0)); return v < 0.12 ? { shape: 'n', level: 0 } : { shape: (['a', 'i', 'u', 'e', 'o'] as const)[k], level: v }; };
const natural = (t: number): LiveParams => P({
  turnX: 0.5 * wave(t, 0.3, 0), turnY: 0.3 * wave(t, 0.45, 1), roll: 8 * wave(t, 0.25, 2), gazeX: 0.4 * wave(t, 0.6, 0.5), gazeY: 0.2 * wave(t, 0.35, 1.5), browL: 0.4 * wave(t, 0.4, 0), browR: 0.3 * wave(t, 0.4, 0.4), browTilt: 0.3 * wave(t, 0.2, 0),
  shiftX: 0.4 * wave(t, 0.2, 1), shiftY: 0.2 * wave(t, 0.9, 0), lidL: t % 1.7 > 1.5 && t % 1.7 < 1.62 ? 1 : 0, lidR: t % 1.7 > 1.5 && t % 1.7 < 1.62 ? 1 : 0, mouth: talk(t),
});

// ---- 録った動きの正しさ --------------------------------------------------------------------------
{
  // 読み取りのゆらぎ（向き ±0.01・かしげ ±0.3 度）も足す
  const r = rng(21); const wobble = (k: number): number => 2 * k * (r() - 0.5);
  const shots = act(HUMAN, 5, (t) => { const p = natural(t); return { ...p, turnX: p.turnX + wobble(0.01), turnY: p.turnY + wobble(0.01), roll: p.roll + wobble(0.3), gazeX: p.gazeX + wobble(0.02), browL: p.browL + wobble(0.02) }; }); const rows = [0.5, 1, 2].map((thin) => {
    const a = record(shots, thin).finish(to(HUMAN))!; let worst = 0; let which = '';
    for (const { bone, prop } of a.tracks) {
      if (bone === 'lidL' || bone === 'lidR' || bone === 'jaw' || bone === 'mouth') continue; // まぶたは次の検査・口は別の決まり
      for (let k = 0; k <= 120; k++) { const t = k / 24; const d = Math.abs(at(sampleAnimation(a, t), bone, prop) - truth(shots, t, bone, prop)) / (tolOf(bone, prop) * thin); if (d > worst) { worst = d; which = `${bone}.${prop} ${t.toFixed(2)} 秒`; } }
    }
    return { thin, a, worst, which, keys: keysOf(a) };
  });
  check('録り: 読み直した値と録る前の差が、どのコマでも許す差以内（細かい・標準・粗い）', rows.every((r) => r.worst <= 1 + 1e-9), rows.map((r) => `${r.thin}: ${r.worst.toFixed(3)} ${r.which}`).join(' / '));
  check('録り: 粗くするほど、キーが減る', rows[0].keys > rows[1].keys && rows[1].keys > rows[2].keys && rows[1].keys < 400, rows.map((r) => r.keys).join(' '));
  console.log(`      自然な演技 5 秒のキー: 細かい ${rows[0].keys}・標準 ${rows[1].keys}・粗い ${rows[2].keys}`);
  const a = rows[1].a;
  check('録り: できた動きは、検査に通り、1 回きり・この絵の向き用・長さは 5 秒', validateAnimation(a).length === 0 && !a.loop && a.duration === 5 && JSON.stringify(a.views) === '["front"]' && a.name === '演じた', JSON.stringify([validateAnimation(a), a.duration, a.views]));
  check('録り: キーの時刻は 1/24 秒の格子の上', a.tracks.every((x) => x.bone === 'jaw' || x.bone === 'mouth' || x.keys.every((k) => near(k.t * 24, Math.round(k.t * 24), 1e-6))));
  const back = motionFromJson(motionToJson(a));
  check('録り: 自分の動きのファイルに保存して、読み直せる', [0, 1.3, 2.7, 4.9].every((t) => a.tracks.every(({ bone, prop }) => near(at(sampleAnimation(back, t), bone, prop), at(sampleAnimation(a, t), bone, prop), 0.01))));
  const blinks = [0, 1, 2].map((k) => { const from = 1.7 * k + 1.5; let top = 0; for (let t = from - 0.05; t < from + 0.17; t += 1 / 24) top = Math.max(top, at(sampleAnimation(a, Math.round(t * 24) / 24), 'lidL', 'ty')); return top; });
  check('録り: まばたきは、閉じ切る', blinks.slice(0, 2).every((v) => v >= LID_SHUT), JSON.stringify(blinks));

  const every = record(shots, 0).finish(to(HUMAN))!; const head = every.tracks.find((x) => x.bone === 'head' && x.prop === 'rot')!;
  check('録り: 間引き 0 は、全部のコマに直線のキー', head.keys.length === 121 && head.keys.every((k) => k.ease === 'linear') && validateAnimation(every).length === 0, `${head.keys.length}`);
}
{
  // 60 回/秒の 1 回だけ閉じたまぶた（1 コマより短い）
  const shots: Shot[] = Array.from({ length: 61 }, (_, i) => [i / 60, livePose(HUMAN.c, HUMAN.t, P({ lidL: i === 31 ? 1 : 0, lidR: i === 31 ? 1 : 0 }), LIVE_OPTIONS, HUMAN.rise)]);
  const a = record(shots).finish(to(HUMAN))!; const top = Math.max(...Array.from({ length: 25 }, (_, k) => at(sampleAnimation(a, k / 24), 'lidL', 'ty')));
  check('録り: 1 コマより短いまばたきも落とさない', top >= LID_SHUT, `${top}`);
}
{
  // 170 → 190（= -170）→ 170 度。渡す角度は -180〜180 に折り返してある
  const shots: Shot[] = Array.from({ length: 121 }, (_, i) => { const deg = 170 + 20 * Math.sin((Math.PI * i) / 120); return [i / 60, { bones: { head: { ...REST_BONE, rot: deg > 180 ? deg - 360 : deg } }, slots: {} }]; });
  const a = record(shots).finish({ view: 'front', family: 'humanoid' })!; let jump = 0; let miss = 0; let last = at(sampleAnimation(a, 0), 'head', 'rot');
  for (let t = 1 / 96; t <= 2; t += 1 / 96) { const v = at(sampleAnimation(a, t), 'head', 'rot'); jump = Math.max(jump, Math.abs(v - last)); last = v; miss = Math.max(miss, turnBack(v - truth(shots, t, 'head', 'rot'))); }
  check('録り: 角度が -180〜180 をまたいでも、逆回りに回り込まない', jump < 1 && miss < 0.5, `1/96 秒の動き ${jump.toFixed(2)} 度・ずれ ${miss.toFixed(2)} 度`);
}

// ---- 長さ・数の上限・動かなかった所 -----------------------------------------------------------------
{
  const r = rng(9); const jitter = (k: number): number => (r() - 0.5) * k;
  const shake = (size: number, mouth: boolean) => (): LiveParams => P({ turnX: jitter(size), turnY: jitter(size), roll: 15 * jitter(size), gazeX: jitter(size), gazeY: jitter(size), lidL: jitter(size), lidR: jitter(size), browL: jitter(size), browR: jitter(size), browTilt: jitter(size), shiftX: jitter(size), shiftY: jitter(size), mouth: mouth ? { shape: (['a', 'i', 'u', 'e', 'o', 'n'] as const)[Math.floor(r() * 6)], level: r() } : LIVE_REST.mouth });
  // 口が動くと、口の印と下あごのキーも数に入る。録れなかった（null）のは、通ったことにしない
  const rows = dolls.flatMap((d) => [0.05, 0.3, 2].flatMap((size) => [false, true].map((mouth) => { const a = record(act(d, 20, shake(size, mouth), 7)).finish(to(d)); return { id: d.t.id, size, mouth, keys: a ? keysOf(a) : 0, bones: new Set(a?.tracks.map((x) => x.bone)).size, ok: !!a && validateAnimation(a).length === 0 }; })));
  check('録り: 20 秒ずっと震えていても、録れて、キーは 600 個以下（11 の素体 × 3 つの大きさ × 口を閉じたまま・動かす）', rows.length === 66 && rows.every((x) => x.keys <= 600 && x.bones >= 3 && x.ok), JSON.stringify(rows.filter((x) => x.keys > 600 || x.bones < 3 || !x.ok)));
  console.log(`      20 秒の震えのキー: 最大 ${Math.max(...rows.map((x) => x.keys))}・骨は少なくて ${Math.min(...rows.map((x) => x.bones))} 本`);
  const fine = ['front-standard', 'beast-front'].flatMap((id) => [12, 60].map((fps) => { const d = doll(id); const a = record(act(d, 20, shake(1, true), 7), 1, fps).finish(to(d)); return a ? keysOf(a) : Infinity; }));
  check('録り: 細かさ（fps）が 12・60 でも、20 秒の震えは 600 個以下', fine.every((n) => n <= 600), fine.join(' '));
  const real = record(act(HUMAN, 20, natural)).finish(to(HUMAN))!; let miss = 0; const shots = act(HUMAN, 20, natural);
  for (let k = 0; k <= 480; k++) miss = Math.max(miss, Math.abs(at(sampleAnimation(real, k / 24), 'faceTurn', 'tx') - truth(shots, k / 24, 'faceTurn', 'tx')));
  check('録り: 20 秒の自然な演技も 600 個以下で、顔の向きのずれは 0.06 以内', keysOf(real) <= 600 && miss < 0.06, `${keysOf(real)} 個・ずれ ${miss.toFixed(3)}`);
  console.log(`      自然な演技 20 秒のキー: ${keysOf(real)}（口の印 ${marks(real).length}）・顔の向きのずれ ${miss.toFixed(3)}`);

  // 元気な演技（1〜3 Hz のうなずき・首振り・まゆ）の 20 秒は、600 個には収まらない。数を合わせるために、動きの方を消さない
  const lively = (t: number): LiveParams => P({ turnX: 0.6 * wave(t, 1.2, 0), turnY: 0.5 * wave(t, 2.8, 1), roll: 9 * wave(t, 2.4, 2), gazeX: 0.5 * wave(t, 1.5, 0.5), gazeY: 0.3 * wave(t, 1.1, 1.5), browL: 0.5 * wave(t, 2.2, 0), browR: 0.5 * wave(t, 2.2, 0.4), shiftX: 0.4 * wave(t, 1, 1), shiftY: 0.3 * wave(t, 2.8, 0), mouth: talk(t) });
  const names = (a: RigAnimation): string[] => a.tracks.map((x) => `${x.bone}.${x.prop}`);
  const brisk = ['front-standard', 'beast-front', 'quad-standard'].map((id) => {
    const d = doll(id); const moves = act(d, 20, lively); const a = record(moves).finish(to(d))!; const short = record(act(d, 4, lively)).finish(to(d))!; let worst = 0; let which = '';
    for (let k = 0; k <= 480; k++) { const p = sampleAnimation(a, k / 24); for (const { bone, prop } of a.tracks) { if (bone === 'jaw' || bone === 'mouth') continue; const x = Math.abs(at(p, bone, prop) - truth(moves, k / 24, bone, prop)) / tolOf(bone, prop); if (x > worst) { worst = x; which = `${bone}.${prop}`; } } }
    return { id, lost: names(short).filter((n) => !names(a).includes(n)), worst, which, keys: keysOf(a), ok: validateAnimation(a).length === 0 };
  });
  check('録り: 20 秒の元気な演技でも、短く録った時に動く骨は 1 つも消えず、ずれは許す差の 6 倍まで（かしげなら 2 度）', brisk.every((x) => !x.lost.length && x.worst <= 6 + 1e-9 && x.ok), JSON.stringify(brisk));
  const rough = record(act(HUMAN, 20, (t) => { const p = lively(t); return { ...p, gazeX: p.gazeX + jitter(0.3), gazeY: p.gazeY + jitter(0.3) }; })).finish(to(HUMAN))!; const eye = rough.tracks.filter((x) => x.bone === 'gaze').map((x) => x.keys.length);
  check('録り: 元気な演技に、読みの荒い（毎コマ震える）視線が混ざっても、視線を平らにはしない', eye.length === 2 && eye.every((n) => n >= 10), eye.join(' '));
  console.log(`      元気な演技 20 秒のキー: ${brisk.map((x) => `${x.id} ${x.keys}（ずれ ${x.worst.toFixed(1)} 倍）`).join('・')}`);

  const crowd = dolls.map((d) => { const a = record(act(d, 6, shake(0.1, true), 3)).finish(to(d))!; const m = marks(a); return { id: d.t.id, most: Math.max(...m.map((k) => m.filter((x) => x.t >= k.t && x.t < k.t + 1 - 1e-6).length)), ok: validateAnimation(a).length === 0, end: m[m.length - 1].tag }; });
  check('口: 1 コマごとに変わる口でも、どの 1 秒にも 10 個以下・終わりは閉じる', crowd.every((x) => x.most <= 10 && x.ok && x.end === 'closed'), JSON.stringify(crowd));
}
{
  const long = createRecorder({ name: 'a', fps: 24, thin: 1 }); const seen: number[] = [];
  for (let i = 0; i <= 25 * 30; i++) { long.push(i / 30, livePose(HUMAN.c, HUMAN.t, natural(i / 30), LIVE_OPTIONS, HUMAN.rise)); if (i % 150 === 0) seen.push(long.seconds); }
  check('録り: 20 秒で止まる（seconds は 20 のまま）', JSON.stringify(seen) === '[0,5,10,15,20,20]' && long.finish(to(HUMAN))!.duration === 20, JSON.stringify(seen));
  const move = (s: number): Shot[] => act(HUMAN, s, (t) => P({ turnX: Math.min(1, 5 * t) }));
  const len = [0.05, 0.3, 1.01, 2].map((s) => record(move(s)).finish(to(HUMAN))!.duration);
  check('録り: 長さは 1/24 秒に切り上げ・短くても 0.25 秒', len[0] === 0.25 && near(len[1], 8 / 24, 1e-9) && near(len[2], 25 / 24, 1e-9) && len[3] === 2, JSON.stringify(len));
  check('録り: 何も来ない・1 コマだけ・動かなかった時は null', createRecorder({ name: 'a', fps: 24, thin: 1 }).finish(to(HUMAN)) === null && record(move(1).slice(0, 1)).finish(to(HUMAN)) === null && record(act(HUMAN, 1, () => P())).finish(to(HUMAN)) === null);

  const only = record(act(HUMAN, 2, (t) => P({ turnX: 0.6 * wave(t, 1, 0), roll: 0.2, browL: 0.01 }))).finish(to(HUMAN))!;
  check('録り: 動かなかった骨（と、許す差より小さい動き）は入れない', JSON.stringify(only.tracks.map((x) => `${x.bone}.${x.prop}`).sort()) === '["faceTurn.tx","head.tx"]' && !only.slotTracks, JSON.stringify(only.tracks.map((x) => `${x.bone}.${x.prop}`)));
  const held = record(act(HUMAN, 2, () => P({ roll: 12 }))).finish(to(HUMAN))!.tracks.find((x) => x.bone === 'head')!;
  check('録り: ずっと同じ角度なら、キーは 1 個', held.keys.length === 1 && held.keys[0].v === 12, JSON.stringify(held));

  const odd = createRecorder({ name: '  ', fps: NaN, thin: NaN }); const pose = livePose(HUMAN.c, HUMAN.t, P({ turnX: 1 }), LIVE_OPTIONS, HUMAN.rise);
  for (const t of [NaN, 0, 0.5, 0.2, 0.5, Infinity, 1]) odd.push(t, pose);
  odd.push(1.2, { bones: { head: { rot: NaN, tx: Infinity, ty: 0, sx: 0, sy: 1 }, なぞ: { ...REST_BONE, rot: 5 } }, slots: {} }); const got = odd.finish(to(HUMAN))!;
  check('録り: 時刻の逆戻り・数でない値・知らない骨が来ても、正しい動きになる。名前が空なら付ける', got.name === '演じた動き' && near(got.duration, 29 / 24, 1e-9) && validateAnimation(got).length === 0 && got.tracks.every((x) => x.bone !== 'なぞ'), JSON.stringify([got.name, got.duration, validateAnimation(got)]));
  const shots = act(HUMAN, 1, natural); const before = JSON.stringify(shots); const rec = record(shots); const twice = [rec.finish(to(HUMAN)), rec.finish(to(HUMAN))].map((a) => JSON.stringify([a!.tracks, a!.slotTracks]));
  check('録り: 渡した姿勢を書き換えない。何度まとめても同じ', JSON.stringify(shots) === before && twice[0] === twice[1]);
}

// ---- 口 ----------------------------------------------------------------------------------------
{
  const says = (t: number): LiveParams => P({ mouth: t < 0.3 || t > 1.5 ? { shape: 'n', level: 0 } : t < 0.7 ? { shape: 'a', level: 0.9 } : t < 1.1 ? { shape: 'i', level: 0.5 } : { shape: 'o', level: 0.7 } });
  const beast = doll('beast-front'); const a = record(act(beast, 2, says)).finish(to(beast))!;
  check('口: 録った口の形と順が、そのまま印になる', marks(a).map((m) => m.shape).join('') === 'naion' && near(marks(a)[1].t, 0.3, 0.1), JSON.stringify(marks(a)));
  const same = lipSyncMotion('front', { name: 'x', duration: 2, mouth: marks(a) as never, character: beast.c });
  check('口: 下あごの動きは、同じ印のセリフの口パクと同じ', JSON.stringify(a.tracks) === JSON.stringify(same.tracks) && a.tracks.length === 1 && a.tracks[0].bone === 'jaw', JSON.stringify(a.tracks.map((x) => x.bone)));
  const plain = record(act(HUMAN, 2, says)).finish(to(HUMAN))!;
  check('口: 下あごの絵が無いキャラクターには、下あごのキーを入れない', plain.tracks.length === 0 && marks(plain).length === 5, JSON.stringify(plain.tracks.map((x) => x.bone)));
  const slot = HUMAN.c.slots.mouth!; const one: RigCharacter = { ...HUMAN.c, slots: { ...HUMAN.c.slots, mouth: { variants: [{ ...slot.variants[0], name: '基本' }], active: 0 } } };
  const flap = record(act({ ...HUMAN, c: one }, 2, says)).finish({ ...to(HUMAN), character: one })!; const loose = record(act({ ...HUMAN, c: one }, 2, says)).finish({ view: 'front', family: 'humanoid' })!;
  check('口: 口の絵が 1 枚なら、伸び縮みも印に合わせて入る（キャラクターを渡さなくても動く）', [flap, loose].every((x) => x.tracks.some((k) => k.bone === 'mouth' && k.prop === 'sy') && validateAnimation(x).length === 0), JSON.stringify([flap, loose].map((x) => x.tracks.map((k) => `${k.bone}.${k.prop}`))));
  const flat = record(act(HUMAN, 2, says)).finish({ ...to(HUMAN), mouth: { shapes: false } })!;
  const flatOne = record(act({ ...HUMAN, c: one }, 2, says)).finish({ ...to(HUMAN), character: one, mouth: { shapes: false } })!, tall = (t: number): number => sampleAnimation({ ...flatOne, loop: false }, t).bones.mouth?.sy ?? 1;
  check('口: 口の絵が 1 枚なら、形を使わない設定でも、口の骨の伸び縮みで動く', marks(flatOne).every((m, i, l) => m.shape === undefined && (i + 1 < l.length && l[i + 1].t - m.t < 0.1 || near(tall(Math.min(m.t, flatOne.duration - 0.05) + 0.05), m.tag === 'open' ? 1.7 : 1, 1e-6))) && validateAnimation(flatOne).length === 0, JSON.stringify(flatOne.tracks.map((k) => `${k.bone}.${k.prop}`)));
  // 1 コマだけ開いた口（なめらかさ 0 の時に、マイクが物音を拾うと起きる）は、間引きで消える
  const blip = (d: Doll, turn: number): RigAnimation | null => record(Array.from({ length: 121 }, (_, i): Shot => [i / 60, livePose(d.c, d.t, P({ turnX: turn * wave(i / 60, 1, 0), mouth: i === 60 ? { shape: 'a', level: 0.9 } : { shape: 'n', level: 0 } }), LIVE_OPTIONS, d.rise)])).finish(to(d)); const nod = blip(beast, 0.5)!;
  check('口: 間引きで消えた口は、どこにも残らない（下あごだけが動く・閉じの印だけの動きになる、が無い）', blip(HUMAN, 0) === null && blip(beast, 0) === null && !nod.slotTracks && nod.tracks.length > 0 && nod.tracks.every((x) => x.bone !== 'jaw'), JSON.stringify([blip(HUMAN, 0), blip(beast, 0), nod.tracks.map((x) => x.bone)]));
  check('口: 設定（形を使わない）を渡せる', marks(flat).length >= 3 && marks(flat).every((m, i) => m.shape === undefined && m.tag === (i % 2 ? 'open' : 'closed')), JSON.stringify(marks(flat)));
}

// ---- コマの来なかった穴（タブを隠した間など）------------------------------------------------------------
{
  // 1 秒の所で途切れ、gap 秒の後に戻る。before・after = 途切れる前と後の、まぶたと口
  const cut = (gap: number, before: Partial<LiveParams>, after: Partial<LiveParams>): RigAnimation => {
    const pose = (o: Partial<LiveParams>, turnX: number): FramePose => livePose(HUMAN.c, HUMAN.t, P({ ...o, turnX }), LIVE_OPTIONS, HUMAN.rise);
    return record([...Array.from({ length: 61 }, (_, i): Shot => [i / 60, pose(before, 0.5)]), ...Array.from({ length: 61 }, (_, i): Shot => [1 + gap + i / 60, pose(after, -0.5)])]).finish(to(HUMAN))!;
  };
  const says: LiveParams['mouth'] = { shape: 'a', level: 0.9 }; const inside = (from: number, until: number, of: (t: number) => number): number[] => { const v: number[] = []; for (let t = from; t <= until; t += 1 / 24) v.push(of(t)); return [Math.min(...v), Math.max(...v)]; };
  const open = (a: RigAnimation) => (t: number): number => ([...marks(a)].reverse().find((m) => m.t <= t + 1e-6)?.tag === 'open' ? 1 : 0); const lid = (a: RigAnimation) => (t: number): number => at(sampleAnimation(a, t), 'lidL', 'ty');
  const a = cut(5, { lidL: 0.9, lidR: 0.9, mouth: says }, { mouth: says }); const wink = cut(5, { lidL: 1 }, { lidL: 1 }); const brief = cut(0.2, { mouth: says }, { mouth: says });
  const hush = inside(1.2, 5.8, open(a)); const wide = inside(1.2, 5.8, lid(a)); const kept = inside(0, 7, lid(wink));
  check('録り: 5 秒の穴の間は、口を閉じ、半目で止まらない（戻れば、また開く）', hush[1] === 0 && open(a)(0.5) === 1 && open(a)(6.5) === 1 && wide[1] === 0 && a.duration === 7 && validateAnimation(a).length === 0, JSON.stringify([hush, wide, a.duration, marks(a)]));
  check('録り: 穴の両側で閉じている目は、閉じたまま。0.2 秒の途切れでは、口を閉じない', kept[0] === 1 && marks(brief).filter((m) => m.tag === 'open').length === 1, JSON.stringify([kept, marks(brief)]));
}

// ---- 1 つにまとめる ------------------------------------------------------------------------------
interface Stage { rig: LiveRig; o: { v: LiveOptions }; run(seconds: number, each?: (t: number) => void): FramePose; clock(): number }
function stage(d: Doll = HUMAN, start = 100): Stage {
  let now = start; const o = { v: { ...LIVE_OPTIONS } }; const rig = createLiveSource({ character: () => d.c, template: () => d.t, options: () => o.v, now: () => now });
  return { rig, o, clock: () => now, run(seconds, each) { let p = rig.pose(0); const end = now + seconds - 1e-9; while (now < end) { now += 1 / 60; each?.(now); p = rig.pose(1 / 60); } return p; } };
}
{
  const s = stage(); const idle = s.run(0.1);
  check('まとめ: 何もつながなければ、まばたきは自動・口は触らない', s.rig.blink() && !idle.slots.mouth && s.rig.mouthFrom === null && !s.rig.seen && s.rig.over === undefined);
  const face = P({ turnX: 0.8, lidL: 1, mouth: { shape: 'a', level: 0.8 } }); const p = s.run(0.5, (t) => s.rig.setFace(face, t));
  check('まとめ: カメラの顔で動く。まばたきは自分の目になる', near(p.bones.faceTurn!.tx, 0.8, 0.02) && p.bones.lidL!.ty === 1 && p.slots.mouth!.shape === 'a' && !s.rig.blink() && s.rig.seen && s.rig.mouthFrom === 'camera', JSON.stringify(p.bones.faceTurn));
  s.o.v = { ...LIVE_OPTIONS, parts: { ...LIVE_OPTIONS.parts, lids: false } }; s.run(1 / 60, (t) => s.rig.setFace(face, t));
  check('まとめ: まぶたを切ると、自動のまばたきに戻る', s.rig.blink()); s.o.v = { ...LIVE_OPTIONS };
  const keep = s.run(0.25); check('まとめ: 顔が 0.25 秒とぎれても、そのまま', near(keep.bones.faceTurn!.tx, 0.8, 0.02) && s.rig.seen);
  const lost = s.run(2, (t) => s.rig.setFace(null, t));
  const slow = stage(); const face1 = P({ turnX: 0.8 }); let next = slow.clock(); let blind = 0; let low = 1; let n = 0; const seen: boolean[] = [];
  slow.run(4, (t) => { if (t >= next) { next += 0.25; slow.rig.setFace(face1, t - 0.3); } if (n++ > 60) { if (!slow.rig.seen) blind++; low = Math.min(low, slow.rig.pose(0).bones.faceTurn!.tx); } }); seen.push(slow.rig.seen); slow.run(0.6); seen.push(slow.rig.seen);
  check('まとめ: 読むのが遅い PC（1 秒に 4 枚・0.3 秒遅れて届く）でも、顔が在る間は「見えない」にならない。来なくなれば見失う', blind === 0 && low > 0.75 && seen.join() === 'true,false', `${blind} コマ・向きの最小 ${low.toFixed(2)}・${seen.join()}`);
  check('まとめ: 見失うと、正面へ戻り、自動のまばたきになる', near(lost.bones.faceTurn!.tx, 0, 0.01) && s.rig.blink() && !s.rig.seen && !lost.slots.mouth);
}
{
  const s = stage(); const face = (m: LiveParams['mouth']) => (t: number): void => s.rig.setFace(P({ mouth: m }), t); const camera = face({ shape: 'e', level: 0.7 });
  const from = (): string => `${s.rig.mouthFrom}:${s.rig.mouth.shape}`; const rows: string[] = [];
  s.run(0.3, camera); rows.push(from());
  s.rig.setManual(manualParams({ x: 0, y: 0, blink: false, mouth: 'u', tilt: 0 })); s.run(0.3, camera); rows.push(from());
  s.run(0.3, (t) => { camera(t); s.rig.setMouth({ shape: 'o', level: 0.9 }); }); rows.push(from());
  s.run(0.3, (t) => { camera(t); s.rig.setMouth({ shape: 'n', level: 0 }); }); rows.push(from());
  s.rig.setManual(null); s.run(0.3, (t) => { camera(t); s.rig.setMouth({ shape: 'n', level: 0 }); }); rows.push(from());
  s.rig.setMouth(null); s.run(0.3, camera); rows.push(from());
  check('口の強さの順: カメラ → 手（キー）→ マイクの声 → 声が無ければキー → 声もキーも無ければ閉じ → マイクを切ればカメラ', rows.join(' ') === 'camera:e manual:u mic:o manual:u mic:n camera:e', rows.join(' '));
  s.rig.setMouth({ shape: 'a', level: 1 }); s.run(0.2); const now = from(); s.run(0.3);
  check('マイクの値が 0.3 秒来なくなったら、口を閉じる', now === 'mic:a' && from() === 'mic:n', `${now} ${from()}`);
}
{
  const s = stage(); s.rig.setManual(manualParams({ x: 1, y: 0, blink: true, mouth: null, tilt: 1 })); const p = s.run(0.6);
  check('まとめ: カメラが無くても、手だけで動く（まばたきは自動も残る）', p.bones.faceTurn!.tx > 0.95 && p.bones.lidL!.ty === 1 && p.bones.head!.rot > 5 && s.rig.blink());
  s.o.v = { ...LIVE_OPTIONS, gain: { ...LIVE_OPTIONS.gain, lids: 0 } };
  check('まとめ: まぶたの強さが 0 でも、手で閉じた目は閉じる', s.run(0.2).bones.lidL!.ty === 1);
  const both = stage(); both.rig.setManual(manualParams({ x: -0.5, y: 0, blink: false, mouth: null, tilt: 0 })); const q = both.run(1, (t) => both.rig.setFace(P({ turnX: 0.5, lidR: -0.6 }), t));
  check('まとめ: 手とカメラの向きは足し算。見開きは、手を使っていても残る', near(q.bones.faceTurn!.tx, 0, 0.01) && near(q.bones.lidR!.ty, -0.6, 0.01), JSON.stringify([q.bones.faceTurn, q.bones.lidR]));
  const strong = stage(); strong.o.v = { ...LIVE_OPTIONS, gain: { ...LIVE_OPTIONS.gain, lids: 1.3 } }; let flips = 0; let was = false; let i = 0;
  strong.run(2, (t) => { strong.rig.setFace(P({ lidL: i < 3 ? 0 : i++ % 4 < 2 ? 0.6 : 0.7 }), t); i++; const shut = strong.rig.pose(0).bones.lidL!.ty >= LID_SHUT; if (shut !== was) flips++; was = shut; });
  check('まとめ: まぶたの強さを変えても、閉じる・開くの境目でちらつかない', flips === 1 && was, `${flips} 回`);
}
{
  const s = stage(HUMAN, 5000); const c = s.rig; s.run(0.5, (t) => c.setFace(P(), t));
  check('録り: 始める前は、録っていない・0 秒', !c.recording && c.seconds === 0 && c.stopRecord() === null);
  c.startRecord({ name: '首振り', fps: 24, thin: 1 }); const began = s.clock(); const shots: Shot[] = [];
  const turn = (t: number): number => (t < 0.5 ? 0 : Math.min(0.9, (t - 0.5) * 6));
  s.run(1.5, (t) => c.setFace(P({ turnX: turn(t - began) }), t)); const mid = [c.recording, c.seconds]; const a = c.stopRecord()!;
  check('録り: 録っている間だけ recording。止めると動きが返り、元に戻る', mid[0] === true && near(mid[1] as number, 1.5, 0.02) && a.name === '首振り' && near(a.duration, 1.5, 0.05) && !c.recording && c.seconds === 0 && c.stopRecord() === null && validateAnimation(a).length === 0, JSON.stringify([mid, a.duration]));
  const head = (t: number): number => at(sampleAnimation(a, t), 'faceTurn', 'tx');
  check('録り: 動きの頭は、録り始めた瞬間（0.5 秒で振り始めた首が、0.5 秒の所に入る）', head(0.45) < 0.05 && head(0.75) > 0.7, `${head(0.45).toFixed(3)} ${head(0.75).toFixed(3)}`);
  c.startRecord({ name: 'x', fps: 24, thin: 1 }); const again = s.clock(); s.run(1, (t) => { c.setFace(P({ turnX: 0.5 * wave(t - again, 1, 0), mouth: talk(t - again) }), t); shots.push([t - again, c.pose(0)]); });
  const b = c.stopRecord()!; let miss = 0; for (let k = 2; k < 23; k++) miss = Math.max(miss, Math.abs(at(sampleAnimation(b, k / 24), 'faceTurn', 'tx') - truth(shots, k / 24, 'faceTurn', 'tx')));
  check('録り: 画面に出た姿勢と、録った動きが同じ', miss < 0.05, `${miss.toFixed(3)}`);
  c.startRecord({ name: 'x', fps: 24, thin: 1 }); s.run(21, (t) => c.setFace(P({ turnX: Math.sin(t) }), t));
  check('録り: 20 秒で自分から終わり、その後でも受け取れる', !c.recording && c.seconds === 20 && c.stopRecord()?.duration === 20);
}
{
  // マイクの代わりに、作った声「あいうえお」を、聞き分ける所 → 口 → 録り と通す
  const voice = say([['a', 0.3], ['i', 0.3], ['u', 0.3], ['e', 0.3], ['o', 0.3]], SPEAKERS[1], { rate: 48000, lead: 0.2 }); const ear = createVowelStream({}); const s = stage(); s.rig.startRecord({ name: '声', fps: 24, thin: 1 }); let fed = 0; const from = s.clock();
  s.run(voice.duration, (t) => { const upTo = Math.min(voice.pcm.length, Math.round((t - from) * voice.rate)); while (fed < upTo) { const n = Math.min(960, upTo - fed); ear.push(voice.pcm.subarray(fed, fed + n), voice.rate); fed += n; } s.rig.setMouth(ear.now); });
  const m = marks(s.rig.stopRecord()!); const shapes = new Set(m.map((x) => x.shape)); shapes.delete('n');
  check('声 → 口 → 録り: 録った動きの口に、4 種類以上の母音が入る', shapes.size >= 4 && m.length <= 20 && s.rig.mouthFrom === 'mic', m.map((x) => x.shape).join(''));
}
{
  // 撮った動画: 顔の列（時刻と FaceRaw）を、時計を自分で進めて流し込む
  const photos = (JSON.parse(readFileSync(new URL('./fixtures/live/photos.json', import.meta.url), 'utf8')) as { faces: Record<string, Record<string, FaceRaw>> }).faces; const { plain, cw15, ccw15 } = photos.D;
  const frames = Array.from({ length: 48 }, (_, k) => ({ t: k / 24, raw: k < 24 ? plain : k < 36 ? cw15 : ccw15 })); const calib = calibrate(frames.slice(0, 24).map((f) => f.raw)); if (typeof calib === 'string') throw new Error(calib);
  let now = 0; const rig = createLiveSource({ character: () => HUMAN.c, template: () => HUMAN.t, options: () => LIVE_OPTIONS, now: () => now });
  rig.startRecord({ name: '動画', fps: 24, thin: 1 });
  for (const f of frames) { now = f.t; rig.setFace(faceToLive(f.raw, calib, LIVE_OPTIONS), now); rig.pose(1 / 24); }
  const a = rig.stopRecord()!; const roll = (t: number): number => at(sampleAnimation(a, t), 'head', 'rot');
  check('撮った動画の顔の列からも、同じ部品で動きになる（正面 → 左へ → 右へかしげる）', near(roll(0.9), 0, 0.5) && roll(1.45) < -12 && roll(1.95) > 12 && near(a.duration, 2, 0.05), `${roll(0.9).toFixed(1)} ${roll(1.45).toFixed(1)} ${roll(1.95).toFixed(1)} ${a.duration}`);
}

console.log(`\n${failures === 0 ? 'ALL PASS' : 'FAILED'}  ${passes} 件 PASS・${failures} 件 FAIL`);
if (failures) process.exit(1);
