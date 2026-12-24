// Run with: node --experimental-strip-types --no-warnings tests/live-ui.test.ts
// 「演じる」欄の、画面の無い部分（仕様 docs/assetmaker/pro-ui-spec.md §5）: 覚えておく設定・数え方・キー・文、自分の声を覚える進め方、録った後のまとめ（口を音から作り直す・重ねる・音を敷く・撮った動画）。
// 声は tests/voice-synth.ts の作り物、顔は tests/fixtures/live/ の数の見本。
import { readFileSync } from 'node:fs';
import { sampleAnimation, validateAnimation } from '../src/rig/anim.ts';
import { createGuideStore } from '../src/rig/guide-store.ts';
import { finishTake, cutSound, followSound, frontOf, keepSound, layTake, recordFaces } from '../src/rig/ui-live-take.ts';
import type { TakeParts } from '../src/rig/ui-live-take.ts';
import { LEARN, learnVoice, profilesFor, voicedSeconds, vowelMarks } from '../src/rig/ui-live-learn.ts';
import type { LearnStep } from '../src/rig/ui-live-learn.ts';
import {
  calibsFromUnknown, cleanPrefs, countAt, COUNT_SECONDS, createHolds, destText, faceSetupText, faceText, frontMore, frontText, isEscape, isHoldKey, lastCalib, letterOf, madeText, meterOf, mouthText, overName, takeName, thinOf, timeText, withCalib,
} from '../src/rig/ui-live-model.ts';
import { cancelled } from '../src/rig/live/device.ts';
import { toAudioRate } from '../src/rig/live/pcm.ts';
import { createRecorder } from '../src/rig/live/record.ts';
import { LIVE_OPTIONS } from '../src/rig/live/types.ts';
import type { FaceCalib, FaceRaw } from '../src/rig/live/types.ts';
import { buildMannequin } from '../src/rig/mannequin.ts';
import { duplicateMotion } from '../src/rig/motion-edit.ts';
import { animationsFor } from '../src/rig/presets/index.ts';
import { createRigStore } from '../src/rig/store.ts';
import { BUILTIN_TEMPLATES } from '../src/rig/templates.ts';
import { REST_BONE } from '../src/rig/types.ts';
import type { FramePose, RigAnimation } from '../src/rig/types.ts';
import { MOUTH_OPTIONS } from '../src/voice/index.ts';
import { say, SPEAKERS, V5 } from './voice-synth.ts';

let passes = 0;
let failures = 0;
function check(name: string, ok: boolean, detail = ''): void {
  if (ok) passes++; else failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok || !detail ? '' : `\n      ${detail}`}`);
}
const near = (a: number, b: number, tol: number): boolean => Math.abs(a - b) <= tol;
const plain = (s: string): string => s.replaceAll('|', '');

// ---- 覚えておく設定 -----------------------------------------------------------------------------
{
  const d = cleanPrefs(null);
  check('設定: 何も無ければ既定（鏡・なめらかさ 0.5・全部入・100%・数えてから・標準・緑）', JSON.stringify(d.options) === JSON.stringify(LIVE_OPTIONS) && d.count && d.grain === 'normal' && d.back === 'green' && d.camera === '' && d.mic === '', JSON.stringify(d));
  const mine = { ...d, options: { mirror: false, smooth: 0.2, parts: { ...LIVE_OPTIONS.parts, body: false }, gain: { ...LIVE_OPTIONS.gain, turn: 1.6 } }, count: false, grain: 'fine' as const, back: 'clear' as const, camera: 'cam-1', mic: 'mic-1' };
  check('設定: 書いた物は、そのまま読める', JSON.stringify(cleanPrefs(JSON.parse(JSON.stringify(mine)))) === JSON.stringify(mine));
  const odd = cleanPrefs({ options: { mirror: 1, smooth: 9, parts: { turn: 'no', body: false }, gain: { turn: 5, gaze: -1, lids: NaN } }, count: 'x', grain: 'ultra', back: 3, camera: 7, mic: 'm'.repeat(500) });
  check('設定: 壊れた値は、既定か範囲の端に直す', odd.options.mirror && odd.options.smooth === 1 && odd.options.parts.turn && !odd.options.parts.body && odd.options.gain.turn === 2 && odd.options.gain.gaze === 0 && odd.options.gain.lids === 1 && odd.count && odd.grain === 'normal' && odd.back === 'green' && odd.camera === '' && odd.mic === '', JSON.stringify(odd));
  check('設定: 配列や文字でも落ちない', [[], 'x', 3, { options: [] }].every((v) => cleanPrefs(v).options.smooth === 0.5));
  check('細かさ: 細かい 0.5・標準 1・粗い 2', thinOf('fine') === 0.5 && thinOf('normal') === 1 && thinOf('coarse') === 2);
}
const calibOf = (yaw: number): FaceCalib => ({ version: 1, yaw, pitch: 0, roll: 0, cx: 0.5, cy: 0.5, size: 0.3, shapes: {} });
{
  let all = withCalib({}, 'a', calibOf(1)); all = withCalib(all, 'b', calibOf(2)); all = withCalib(all, 'a', calibOf(3));
  check('正面: 機械ごとに 1 つ。覚え直した物が、いちばん新しい', Object.keys(all).join() === 'b,a' && all.a.yaw === 3 && lastCalib(all)?.yaw === 3 && lastCalib({}) === null);
  for (let i = 0; i < 12; i++) all = withCalib(all, `c${i}`, calibOf(i));
  check('正面: 8 台まで。古い物から捨てる', Object.keys(all).length === 8 && !('a' in all) && 'c11' in all, Object.keys(all).join());
  const back = calibsFromUnknown(JSON.parse(JSON.stringify({ ...all, bad: { version: 2 }, worse: null })));
  check('正面: 保存した物を読む。読めない物だけ捨てる', JSON.stringify(back) === JSON.stringify(all) && Object.keys(calibsFromUnknown([1])).length === 0);
}

// ---- 数え方・時間・名前・キー ------------------------------------------------------------------------
{
  check('数え方: 3・2・1 が 1 秒ずつで、3 秒で終わる', COUNT_SECONDS === 3 && [0, 0.5, 1, 1.9, 2, 2.99, 3, 9].map(countAt).join() === '3,3,2,2,1,1,0,0', [0, 0.5, 1, 1.9, 2, 2.99, 3, 9].map(countAt).join());
  check('時間: 小数 1 桁・20 秒を超えない', timeText(0) === '0.0 / 20 秒' && timeText(2.49) === '2.4 / 20 秒' && timeText(20.02) === '20.0 / 20 秒' && timeText(0.3) === '0.3 / 20 秒', `${timeText(2.49)} ${timeText(0.3)}`);
  check('名前: 空いている番号', takeName([]) === '演じた動き 1' && takeName(['演じた動き 1', '演じた動き 2', '歩き']) === '演じた動き 3' && takeName(['演じた動き 2']) === '演じた動き 1');
  check('名前: 重ねた物は「歩き（演技）」。重なれば番号', overName('歩き', []) === '歩き（演技）' && overName('歩き', ['歩き（演技）']) === '歩き（演技 2）');
  const long = overName('あ'.repeat(40), ['あ'.repeat(36) + '（演技）']);
  check('名前: 長い名前は前を切って、40 字に収める', long.length === 40 && long.endsWith('（演技 2）'), long);

  const key = (k: string, code: string, isComposing = false): { key: string; code: string; isComposing: boolean } => ({ key: k, code, isComposing });
  check('キー: 半角も大文字も、同じ字', letterOf(key('a', 'KeyA')) === 'a' && letterOf(key('A', 'KeyA')) === 'a' && letterOf(key('w', 'KeyW')) === 'w');
  check('キー: 日本語入力が入っていても、場所で分かる（Process・変換中・全角・仮名）', letterOf(key('Process', 'KeyI')) === 'i' && letterOf(key('o', 'KeyO', true)) === 'o' && letterOf(key('ａ', 'KeyA')) === 'a' && letterOf(key('ち', 'KeyA')) === 'a');
  check('キー: 字でない物は空・並びの違うキーボードでは、刻んである字の方', letterOf(key('Enter', 'Enter')) === '' && letterOf(key('Process', 'Space')) === '' && letterOf(key('1', 'Digit1')) === '' && letterOf(key('q', 'KeyA')) === 'q' && letterOf(key(',', 'KeyW')) === '');
  check('キー: Esc は、変換中でも分かる', isEscape(key('Escape', 'Escape')) && isEscape(key('Process', 'Escape')) && !isEscape(key('a', 'KeyA')));

  const h = createHolds(); h.press('KeyA', 'a'); h.press('KeyO', 'o');
  const both = h.mouth; h.release('KeyO'); const back = h.mouth; h.release('KeyA');
  check('押している間: 口は後から押した物・離すと前の物・全部離すと無し', both === 'o' && back === 'a' && h.mouth === null);
  h.press('KeyQ', 'q'); const left = h.tilt; h.press('button-w', 'w'); const zero = h.tilt; h.release('KeyQ'); const right = h.tilt;
  h.press('Space', 'blink'); h.press('button', 'blink'); h.release('Space'); const shut = h.has('blink') && h.mouth === null; h.clear();
  check('押している間: かしげは左右で打ち消す・2 か所で押せば、両方離すまで・全部放せる', left === -1 && zero === 0 && right === 1 && shut && !h.has('blink') && h.tilt === 0);
  check('押している間: 効く字は 7 つだけ', ['a', 'i', 'u', 'e', 'o', 'q', 'w'].every(isHoldKey) && !['', 'r', 'k', 'blink'].some(isHoldKey));
}

// ---- 文 ----------------------------------------------------------------------------------------
{
  check('計器: -60 dB で 0・-10 dB で 1・その間は、大きいほど長い', meterOf(0) === 0 && meterOf(0.0009) === 0 && near(meterOf(0.01), 0.4, 1e-9) && meterOf(0.33) === 1 && meterOf(1) === 1 && meterOf(NaN) === 0);
  const cam = (o: Partial<Parameters<typeof faceText>[0]>): string => plain(faceText({ heard: 0.03, gone: null, met: true, rate: 28, ...o }));
  check('カメラの様子: 返事を待つ・見ている・1 秒見えない', cam({ heard: null, met: false, rate: 0 }).includes('起こしています') && cam({}) === '28 枚/秒・顔を見ています' && cam({ rate: 0 }) === '顔を見ています' && cam({ gone: 1, rate: 3 }) === '顔が見えません' && cam({ gone: 1, met: false, rate: 0 }) === '顔が見えません');
  check('カメラの様子: 顔の無い返事が 1 秒続くまでは「見えません」と言わない（初めの返事が「無い」でも）', cam({ gone: 0.9 }) === '28 枚/秒・顔を見ています' && [0, 0.9].every((gone) => cam({ gone, met: false, rate: 0 }).includes('起こしています')));
  check('カメラの様子: 返事が遅いだけなら「見ています」・3 秒途切れたら、「見えません」ではなく、待っている事', cam({ heard: 2.9, rate: 0 }) === '顔を見ています' && [cam({ heard: 3, rate: 0 }), cam({ heard: 5, gone: 4, rate: 0 }), cam({ heard: 9, met: false, gone: 0, rate: 0 })].every((s) => s === '顔を読む係の返事を待っています…'), cam({ heard: 3 }));
  const more = (seconds: number, faces: number, gone: number | null = null): boolean => frontMore({ seconds, faces, gone });
  check('正面を覚える: 1 秒は集める・15 枚に届くまでは、何秒でも続ける（読むのが遅い PC でも、必ず覚えられる）', more(0, 0) && more(0.9, 30) && !more(1, 15) && more(1, 14) && more(60, 14) && !more(60, 15));
  check('正面を覚える: 返事がまだ無いうちは待つ・顔の見えない返事が 5 秒続いたら、あきらめる（始める前から見えなくても、1 秒は見る）', more(20, 0) && more(8, 3, 4.9) && !more(8, 3, 5) && more(0.5, 0, 9) && !more(1, 0, 9));
  check('正面を覚える: 1 秒で足りなければ、あと何枚かを出す', frontText(0.5, 3) === 'そのまま…' && plain(frontText(3, 4)) === 'そのまま…あと 11 枚');
  const shut = { shape: 'n', level: 0 } as const;
  check('口の出どころ: 何が、どの字で動かしているか', plain(mouthText('mic', { shape: 'o', level: 0.5 }, true, true)) === '口は、マイクで動いています「お」' && plain(mouthText('manual', { shape: 'a', level: 1 }, true, true)).includes('キー') && plain(mouthText('camera', shut, true, false)) === '口は、カメラで動いています');
  check('口の出どころ: 動かす物が無い時は、動かし方か、無い事', plain(mouthText(null, shut, true, true)).includes('A I U E O') && plain(mouthText(null, shut, true, false)).includes('ありません') && mouthText('mic', { shape: 'a', level: 1 }, false, true).includes('切って'));
  const off = plain(faceSetupText('ai_offline', 'AI サーバに接続できません（ai-server を起こしてください）')); const none = plain(faceSetupText('unavailable', '設定がありません。'));
  check('使えない理由: 理由と、設定のしかたの在りか（README のどこか）', off.includes('ai-server/README.md の「準備と起動」') && none === '設定がありません。設定のしかたは、ai-server/README.md の「顔を読む」にあります' && faceSetupText('failed', 'だめでした') === 'だめでした', `${off} / ${none}`);
  const readme = readFileSync(new URL('../ai-server/README.md', import.meta.url), 'utf8');
  check('使えない理由: 書いた見出しが、本当に README に在る', /^## 準備と起動/m.test(readme) && /^## 顔を読む/m.test(readme));
  const made = plain(madeText({ name: '演じた動き 1', seconds: 3.21, sound: true }));
  check('作った後: 名前・長さ・音の有無', made === '「演じた動き 1」を作りました（3.2 秒・音つき）' && plain(madeText({ name: '私', seconds: 1, sound: false, over: '私' })) === '「私」に重ねました（1.0 秒）' && plain(madeText({ name: '歩き（演技）', seconds: 1, sound: false, over: '歩き' })) === '「歩き」に重ねて、「歩き（演技）」を作りました（1.0 秒）', made);
  check('行き先: プリセットは複製する事・自分の動きはそのまま・新しい動きは 1 つ足す', plain(destText(true, { name: '歩き', builtin: true })) === '「歩き」を複製して、重ねます' && plain(destText(true, { name: '私', builtin: false })) === '「私」に重ねます' && plain(destText(false, { name: '私', builtin: false })) === '自分の動きに、1 つ足します' && destText(true, null) === destText(false, null));
}

// ---- 自分の声を覚える -----------------------------------------------------------------------------
const RATE = 48000;
/** 1.5 秒の「あー」（少し遅れて言い始める）。 */
const long = (v: string, who = SPEAKERS[1], gain = 0.3): Float32Array => { const s = say([[v, 1]], who, { rate: 24000, lead: 0.25, gain }); return toAudioRate(s.pcm, s.rate); };
const hush = (seconds = 1.5): Float32Array => Float32Array.from({ length: Math.round(seconds * RATE) }, (_, i) => Math.sin(i * 12.9898) * 0.0003);
{
  check('声の長さ: 伸ばした声は 0.45 秒より長く・静かな音は 0', voicedSeconds(long('a'), RATE) > 0.8 && voicedSeconds(hush(), RATE) === 0, `${voicedSeconds(long('a'), RATE)} ${voicedSeconds(hush(), RATE)}`);
  const run = async (sound: (say: string, turn: number) => Float32Array): Promise<{ out: Awaited<ReturnType<typeof learnVoice>>; steps: LearnStep[]; waited: number }> => {
    const steps: LearnStep[] = []; const turns = new Map<string, number>(); let waited = 0;
    const out = await learnVoice({
      rate: RATE, show: (s) => steps.push({ ...s }), wait: async (s) => { waited += s; },
      take: async () => { const { say: word } = steps[steps.length - 1]; const n = (turns.get(word) ?? 0) + 1; turns.set(word, n); return sound(word, n); },
    });
    return { out, steps, waited };
  };
  const vowel = (word: string): string => LEARN.find((x) => x.say === word)!.key;
  for (const who of SPEAKERS) {
    const { out, steps, waited } = await run((w) => (w === '静かに' ? hush() : long(vowel(w), who)));
    const ok = typeof out !== 'string';
    check(`覚える（${who.name}）: 6 つを順に・前に 1 秒ずつ・5 つとも聞き分けられる`, ok && out.marks.every(Boolean) && steps.map((s) => `${s.say}${s.phase === 'take' ? '!' : ''}`).join('') === 'ああ!いい!うう!ええ!おお!静かに静かに!' && waited === 6 && !out.profile.builtin && out.profile.noise < 0.001, ok ? JSON.stringify([out.marks, out.profile.noise]) : out);
    if (ok) check(`覚える（${who.name}）: 聞く時は、自分の見本を先に、標準の見本も使う`, profilesFor(out.profile)!.length === 4 && profilesFor(out.profile)![0] === out.profile && profilesFor(null) === null);
  }
  // 息をつがずに「あーーいーーうーー」と続けた声: 録りの頭に静けさが無く、前の字の終わりが混じる（人の声と同じに、大きさを少し揺らす）
  for (const who of SPEAKERS) {
    const row = say(LEARN.slice(0, 5).map((x) => [x.key, 1.6] as const), who, { rate: RATE, lead: 0 }).pcm.map((v, i) => v * (1 + 0.08 * Math.sin((i / RATE) * 31.4)));
    const { out, steps } = await run((w) => { const i = LEARN.findIndex((x) => x.say === w); const from = Math.max(0, Math.round((i * 1.6 - 0.05) * RATE)); return w === '静かに' ? hush() : row.slice(from, from + 1.5 * RATE); });
    check(`覚える（${who.name}・息をつがずに続けた声）: 録り直しにならず、5 つとも聞き分けられる`, typeof out !== 'string' && out.marks.every(Boolean) && steps.length === 12, typeof out === 'string' ? out : `${JSON.stringify(out.marks)}・${steps.length}`);
  }
  const weak = await run((w, n) => (w === '静かに' ? hush() : w === 'う' && n === 1 ? hush() : long(vowel(w))));
  const redo = weak.steps.filter((s) => s.say === 'う');
  check('覚える: 声が小さければ、同じ字をもう一度（訳を出す）', typeof weak.out !== 'string' && redo.length === 4 && redo[0].again === null && plain(redo[2].again ?? '').includes('もう少し大きく') && weak.steps.filter((s) => s.say === 'え').length === 2, JSON.stringify(redo));
  const none = await run(() => hush());
  check('覚える: 3 回だめなら、理由と次の手を出してやめる', typeof none.out === 'string' && plain(none.out).includes('「あ」の声が小さくて') && plain(none.out).includes('もう一度押してください') && none.steps.length === 6, typeof none.out === 'string' ? none.out : '');
  const loud = await run((w) => (w === '静かに' ? long('a') : long(vowel(w))));
  check('覚える: 静かにならない部屋でも、見本は作れる', typeof loud.out !== 'string' && loud.out.profile.noise === 0 && loud.steps.filter((s) => s.say === '静かに').length === 6);
  const same = await run((w) => (w === '静かに' ? hush() : long('a')));
  check('覚える: 5 つとも同じ声なら、作らずに理由を出す', typeof same.out === 'string' && same.out.includes('ほとんど同じ'), JSON.stringify(same.out).slice(0, 200));
  let threw = ''; try { await learnVoice({ rate: RATE, show: () => {}, wait: async () => { throw cancelled(); }, take: async () => hush() }); } catch (e) { threw = (e as { code: string }).code; }
  check('覚える: 中止は、そのまま投げる', threw === 'cancelled');
  if (typeof loud.out !== 'string') { const t = { a: long('a'), i: long('a'), u: long('u'), e: long('e'), o: long('o') }; const m = vowelMarks(t, RATE, loud.out.profile); check('聞き分けの印: 違う声が入っていれば、その字だけ外れる', m[0] && !m[1] && m[2], JSON.stringify(m)); }
}

// ---- 録った後のまとめ ------------------------------------------------------------------------------
const template = BUILTIN_TEMPLATES.find((t) => t.view === 'front' && t.family === 'humanoid')!;
const character = buildMannequin(template);
/** 首を振って、うなずく（と、キーで口を「う」にした所がある）姿勢を、60 枚/秒で録る。 */
function acted(seconds: number, o: { mouth?: boolean; body?: boolean } = {}): RigAnimation {
  const r = createRecorder({ name: '演じた動き 1', fps: 24, thin: 1 });
  for (let k = 0; k <= seconds * 60; k++) {
    const t = k / 60; const rot = 12 * Math.sin(t * 2.5);
    const pose: FramePose = { bones: { head: { ...REST_BONE, rot }, neck: { ...REST_BONE, rot: rot * 0.3 }, ...(o.body ? { chest: { ...REST_BONE, tx: 0.02 * Math.sin(t * 2) } } : {}) }, slots: o.mouth ? { mouth: t > 0.5 && t < 0.9 ? { tag: 'open', shape: 'u', level: 1 } : { tag: 'closed', shape: 'n', level: 0 } } : {} };
    r.push(t, pose);
  }
  return r.finish({ view: 'front', family: 'humanoid', character })!;
}
const spoken = say([['a', 0.3], ['i', 0.3], ['pau', 0.25], ['u', 0.3], ['e', 0.3], ['o', 0.35]], SPEAKERS[1], { rate: 24000, lead: 0.2 });
const voice = toAudioRate(spoken.pcm, spoken.rate);
const pcm = (...channels: Float32Array[]): { channels: Float32Array[]; length: number } => ({ channels, length: channels[0].length });
const parts = (o: Partial<TakeParts> = {}): TakeParts => ({
  name: '演じた動き 1', motion: acted(3), seconds: 3, sound: null, soundName: '録った声', character, family: 'humanoid', talk: true, gain: 1, ownMouth: false, options: { ...MOUTH_OPTIONS }, profile: null, ...o,
});
const shapesOf = (a: RigAnimation | undefined): string[] => [...new Set((a?.slotTracks?.find((s) => s.slot === 'mouth')?.tags ?? []).flatMap((g) => (g.tag === 'open' ? [g.shape ?? '?'] : [])))];
const row = (a: RigAnimation, bone: string, prop = 'rot'): string => JSON.stringify(a.tracks.find((t) => t.bone === bone && t.prop === prop) ?? null);
{
  const cut = cutSound(pcm(voice, voice.map((v) => v / 2)), 1);
  check('音: 動きの長さに切る（2 本とも）・短ければそのまま', cut?.length === RATE && cut.channels.length === 2 && cut.channels.every((c) => c.length === RATE) && cutSound(pcm(voice), 9)?.channels[0] === voice);
  check('音: 何も入っていなければ null（マイクの消音）', cutSound(pcm(new Float32Array(RATE)), 1) === null && cutSound(pcm(new Float32Array(RATE).fill(0.001)), 1) === null && cutSound({ channels: [], length: 0 }, 1) === null);

  const motion = acted(3); const before = JSON.stringify(motion);
  const t = (await finishTake(parts({ motion, sound: pcm(voice) })))!;
  check('まとめ: 口は録った音から作り直す（あ・い・う・え・お が入る）', shapesOf(t.motion).length >= 4, shapesOf(t.motion).join());
  check('まとめ: 頭の動きは、1 つも変えない・渡した動きは書き換えない', row(t.motion, 'head') === row(motion, 'head') && row(t.motion, 'neck') === row(motion, 'neck') && JSON.stringify(motion) === before);
  check('まとめ: 音は、頭から、動きの長さまで敷く', t.guide?.offset === 0 && t.guide.volume === 1 && t.guide.name === '録った声' && t.guide.pcm.length === Math.min(voice.length, Math.round(t.motion.duration * RATE)));
  check('まとめ: 名前と長さは、録った物のまま・検査に通る', t.motion.name === '演じた動き 1' && t.motion.duration === motion.duration && !t.motion.loop && validateAnimation(t.motion).length === 0, validateAnimation(t.motion).join());
  check('まとめ: 下あごの絵が無いキャラクターに、下あごのキーを足さない', !character.slots.jaw && !t.motion.tracks.some((x) => x.bone === 'jaw'));
  const tags = t.motion.slotTracks!.find((s) => s.slot === 'mouth')!.tags!; const at = (s: number): string => { let x = 'n'; for (const g of tags) if (g.t <= s + 1e-6) x = g.tag === 'open' ? g.shape ?? '?' : 'n'; return x; };
  const mids = spoken.phones.filter((p) => p.p !== 'pau').map((p) => [p.p, at(p.t + p.d / 2)] as const);
  check('まとめ: 声の時刻に、その母音の口になる', mids.every(([p, x]) => p === x), JSON.stringify(mids));

  const typed = acted(3, { mouth: true });
  const replaced = (await finishTake(parts({ motion: typed, sound: pcm(voice), ownMouth: true })))!;
  check('まとめ: 声があれば、キーの口より声の口', shapesOf(replaced.motion).length >= 4);
  const kept = (await finishTake(parts({ motion: typed, sound: pcm(hush(3).map((v) => v * 12)), ownMouth: true })))!;
  check('まとめ: 声が聞こえなければ、キーで動かした口を残す（音は敷く）', shapesOf(kept.motion).join() === 'u' && kept.guide !== null && kept.motion === typed);
  const noisy = (await finishTake(parts({ motion: typed, sound: pcm(hush(3).map((v) => v * 12)), ownMouth: false })))!;
  check('まとめ: 声もキーも無いのに開いた口（雑音）は、消す', shapesOf(noisy.motion).length === 0 && !noisy.motion.slotTracks?.length && row(noisy.motion, 'head') === row(typed, 'head'));
  const off = (await finishTake(parts({ motion, sound: pcm(voice), talk: false })))!;
  check('まとめ: 口を切っていれば、音を敷くだけ', off.motion === motion && off.guide !== null);
  const [soft, loud, none] = await Promise.all([0.4, 2, 0].map(async (gain) => (await finishTake(parts({ motion, sound: pcm(voice), gain })))!));
  const mouthOf = (a: RigAnimation) => a.slotTracks?.find((s) => s.slot === 'mouth')?.tags ?? []; const same = (a: RigAnimation): boolean => JSON.stringify(mouthOf(a).map((g) => [g.t, g.tag, g.shape])) === JSON.stringify(tags.map((g) => [g.t, g.tag, g.shape]));
  const times = (a: RigAnimation, k: number): boolean => mouthOf(a).every((g, n) => near(g.level ?? 0, Math.min(1, (tags[n].level ?? 0) * k), 0.006));
  check('まとめ: 声から作る口にも「口」の強さが効く（40% は 4 割の開き・200% は 1 まで・0% は口を動かさず、音は敷く）。形と時刻はそのまま', same(soft.motion) && times(soft.motion, 0.4) && same(loud.motion) && times(loud.motion, 2) && !none.motion.slotTracks?.length && none.guide !== null, [soft, loud, none].map((x) => mouthOf(x.motion).map((g) => g.level).join()).join(' / '));
  const mute = (await finishTake(parts({ motion, sound: pcm(new Float32Array(3 * RATE)) })))!;
  check('まとめ: 音が何も入っていなければ、敷かない', mute.motion === motion && mute.guide === null);
  check('まとめ: 音を敷かない時の動き（still）は、声で作った口だけが無い。声の口でなければ、同じ物', !t.still.slotTracks?.length && row(t.still, 'head') === row(motion, 'head') && kept.still === kept.motion && noisy.still === noisy.motion && off.still === off.motion);
  const other = say([['o', 1.2], ['pau', 0.3], ['o', 1.2]], SPEAKERS[0], { rate: 24000, lead: 0.1 }); const second = (await finishTake(parts({ sound: pcm(toAudioRate(other.pcm, other.rate)) })))!; const mouthRow = (a: RigAnimation): string => JSON.stringify(a.slotTracks);
  const both = layTake(t.motion, second.motion, 'x')!; const mine = layTake(t.motion, keepSound(t.motion, second), 'x')!;
  check('まとめ: 今の音のまま重ねる時は、口も前の声のまま・頭だけ重なる', mouthRow(both) !== mouthRow(t.motion) && mouthRow(mine) === mouthRow(t.motion) && row(mine, 'head') === row(both, 'head') && row(mine, 'head') !== row(t.motion, 'head'), `${shapesOf(both).join()} / ${shapesOf(mine).join()}`);
  const only = await finishTake(parts({ motion: null, seconds: 2.01, sound: pcm(voice) }));
  check('まとめ: 曲だけを敷いた（口の無い）動きに、今の音のまま重ねる時は、演じた口も入る（声だけで演じても）', keepSound(motion, second) === second.motion && shapesOf(layTake(motion, keepSound(motion, only!), 'x')!).length >= 4);
  check('まとめ: 動きが無くても、声があれば口だけの動きになる（長さは録った長さ）', !!only && shapesOf(only.motion).length >= 4 && only.motion.tracks.length === 0 && near(only.motion.duration, 2.0417, 1e-3), `${only?.motion.duration}`);
  check('まとめ: 動きも声も無ければ null', await finishTake(parts({ motion: null, sound: pcm(hush(2)) })) === null && await finishTake(parts({ motion: null })) === null);
  const ac = new AbortController(); ac.abort(); let threw = false; try { await finishTake(parts({ sound: pcm(voice), signal: ac.signal })); } catch { threw = true; }
  check('まとめ: 中止したら投げる（途中の物を返さない）', threw);
}

// ---- 今の動きに重ねる ------------------------------------------------------------------------------
{
  const walk = animationsFor('front', 'humanoid').find((a) => a.id === 'walk')!; const before = JSON.stringify(walk); const take = acted(3, { mouth: true });
  const out = layTake(walk, take, '歩き（演技）')!;
  check('重ねる: プリセットは複製する（元は変えない・新しい id と名前・繰り返しのまま）', out.id !== walk.id && !out.builtin && out.baseId === 'walk' && out.name === '歩き（演技）' && out.loop && JSON.stringify(walk) === before);
  check('重ねる: 録った長さまで、何周分かに伸ばす', out.duration >= take.duration && out.duration < take.duration + walk.duration + 1e-6 && near(out.duration / walk.duration, Math.round(out.duration / walk.duration), 1e-6), `${out.duration} / ${walk.duration}`);
  const mid = [0.4, 0.9, 1.3, 1.8, 2.4]; const pick = (a: RigAnimation, t: number, b: string): number => sampleAnimation(a, t).bones[b]?.rot ?? 0;
  const slip = mid.map((t) => pick(out, t, 'head') - (pick(walk, t % walk.duration, 'head') + pick(take, t, 'head')));
  check('重ねる: 頭は「歩き + 演じた分」', slip.every((d) => Math.abs(d) < 0.8), slip.map((d) => d.toFixed(3)).join());
  const legs = mid.map((t) => pick(out, t, 'legUpperL') - pick(walk, t % walk.duration, 'legUpperL'));
  check('重ねる: 足は歩きのまま', legs.every((d) => Math.abs(d) < 1e-6), legs.join());
  check('重ねる: 口も入る・検査に通る・継ぎ目がつながる', shapesOf(out).join() === 'u' && validateAnimation(out).length === 0, `${shapesOf(out).join()} ${validateAnimation(out).join()}`);
  const mine = { ...duplicateMotion(walk, { name: '私の歩き' }), id: 'user-00000001' };
  const again = layTake(mine, take, 'x')!;
  check('重ねる: 自分の動きは、同じ id と名前のまま', again.id === 'user-00000001' && again.name === '私の歩き');
  const body = layTake(walk, acted(3, { body: true }), 'x')!;
  const chest = (a: RigAnimation, t: number): number => sampleAnimation(a, t).bones.chest?.tx ?? 0;
  check('重ねる: 体も動かしていれば、体も重ねる', mid.some((t) => Math.abs(chest(body, t) - chest(walk, t % walk.duration)) > 0.01));
  const slow = { ...duplicateMotion(walk, { name: '長い' }), duration: 6, tracks: [{ bone: 'armUpperL', prop: 'rot' as const, keys: [{ t: 0, v: 0 }, { t: 3, v: 20 }, { t: 6, v: 0 }] }], slotTracks: undefined };
  const lay = layTake(slow, take, 'x')!;
  check('重ねる: 今の動きの方が長ければ、録った分の後は元のまま（繰り返さない）', lay.duration === 6 && [3.5, 4.5, 5.5].every((t) => Math.abs(pick(lay, t, 'head')) < 1e-6) && Math.abs(pick(lay, 0.6, 'head')) > 3);
  check('重ねる: 足す物が無ければ null', layTake(mine, { ...take, tracks: [], slotTracks: undefined }, 'x') === null);
}

// ---- 敷いた音と、元に戻す ---------------------------------------------------------------------------
{
  const sound = (name: string, v: number): { name: string; pcm: ReturnType<typeof pcm>; offset: number; volume: number } => ({ name, pcm: pcm(new Float32Array(480).fill(v)), offset: 0, volume: 1 });
  /** 自分の動きに、音つきで重ねた所まで進める。was = 前から敷いてあった音。 */
  const laid = (was: ReturnType<typeof sound> | null) => {
    const store = createRigStore({ templates: BUILTIN_TEMPLATES }); const guide = createGuideStore({ backend: null }); const id = 'user-00000002';
    store.addMotion({ ...duplicateMotion(animationsFor('front', 'humanoid').find((a) => a.id === 'walk')!, { name: '私の歩き' }), id }, '足す'); if (was) guide.set(id, was);
    const before = store.motions[0]; const after = layTake(before, acted(1), 'x')!; const now = sound('録った声', 0.2); const old = guide.get(id);
    store.commitMotion(after, '演じて重ねる'); guide.set(id, now);
    const off = followSound(store, guide, { before, after, was: old, now });
    return { store, guide, id, off, name: () => guide.get(id)?.name ?? 'なし' };
  };
  const walkBack = (x: ReturnType<typeof laid>): string => { const seen = [x.name()]; for (const step of ['undo', 'redo', 'undo', 'redo'] as const) { x.store[step](); seen.push(x.name()); } return seen.join(' '); };
  check('音を合わせる: 元に戻すと外れ、やり直すと戻る（何度でも）', walkBack(laid(null)) === '録った声 なし 録った声 なし 録った声');
  check('音を合わせる: 前に敷いてあった音があれば、その音に戻る', walkBack(laid(sound('前の音', 0.1))) === '録った声 前の音 録った声 前の音 録った声');
  const changed = laid(sound('前の音', 0.1)); changed.guide.set(changed.id, sound('後で選んだ音', 0.3));
  check('音を合わせる: 後で音を替えたなら、元に戻しても、やり直しても触らない', walkBack(changed) === Array(5).fill('後で選んだ音').join(' '));
  const gone = laid(null); gone.guide.set(gone.id, null);
  check('音を合わせる: 後で音を外したなら、やり直しても敷き直さない', walkBack(gone) === 'なし なし なし なし なし');
  const softer = laid(null); softer.guide.set(softer.id, { ...softer.guide.get(softer.id)!, volume: 0.4 }); softer.store.undo(); const none = softer.name(); softer.store.redo();
  check('音を合わせる: 後で変えた音量は、やり直した時も残る', none === 'なし' && softer.guide.get(softer.id)?.volume === 0.4);
  const twice = laid(null); const mid = twice.store.motions[0]; const top = layTake(mid, acted(2), 'x')!; const second = { before: mid, after: top, was: twice.guide.get(twice.id), now: sound('2 回目の声', 0.25) };
  twice.store.commitMotion(top, '演じて重ねる'); twice.guide.set(twice.id, second.now); followSound(twice.store, twice.guide, second);
  const trail = (['undo', 'undo', 'redo', 'redo', 'undo', 'undo'] as const).map((k) => { twice.store[k](); return twice.name(); });
  check('音を合わせる: 2 回続けて重ねたら、2 回戻すと音の無い初めの形に・2 回やり直すと後の音に', trail.join('・') === '録った声・なし・録った声・2 回目の声・録った声・なし', trail.join('・'));
  const cut = laid(null); cut.off(); cut.store.undo();
  check('音を合わせる: 外した後は、何もしない', cut.name() === '録った声');
}

// ---- 撮った動画 ----------------------------------------------------------------------------------
{
  const photos = (JSON.parse(readFileSync(new URL('./fixtures/live/photos.json', import.meta.url), 'utf8')) as { faces: Record<string, Record<string, FaceRaw>> }).faces;
  const face = Object.values(photos)[0].plain;
  const turned = (deg: number): FaceRaw => { const c = Math.cos((deg * Math.PI) / 180); const s = Math.sin((deg * Math.PI) / 180); return { ...face, matrix: [c, 0, -s, 0, 0, 1, 0, 0, s, 0, c, 0, 0, 0, 0, 1] }; };
  /** 1.5 秒は正面、そこから右を向いて、最後の 0.5 秒は顔が写っていない。 */
  const frames = Array.from({ length: 96 }, (_, k) => ({ t: k / 24, raw: k >= 84 ? null : turned(k < 36 ? 5 : 5 + Math.min(20, (k - 36) * 1.5)) }));
  const calib = frontOf(frames);
  check('動画: 初めの 1 秒を正面とみなす', calib !== null && near(calib.yaw, 5, 0.01), JSON.stringify(calib && calib.yaw));
  check('動画: 初めの間に顔が動いている・見えないなら、正面は決めない', frontOf(frames.map((f, k) => ({ t: f.t, raw: turned(k * 3) }))) === null && frontOf(frames.map((f) => ({ t: f.t, raw: null }))) === null);
  const late = frontOf([{ t: 0, raw: null }, { t: 0.5, raw: null }, ...frames.map((f) => ({ t: f.t + 1, raw: f.raw }))]);
  check('動画: 遅れて写り始めた時は、写ってからの 1 秒', late !== null && near(late.yaw, 5, 0.01));
  const d = { character, template, options: LIVE_OPTIONS, calib, record: { name: '動画', fps: 24, thin: 1 }, mouth: { ...MOUTH_OPTIONS } };
  const a = recordFaces(frames, d)!; const turn = (t: number): number => sampleAnimation(a, t).bones.faceTurn?.tx ?? 0;
  check('動画: 正面の間は 0・右を向くと画面の右へ（鏡）・見えなくなると正面へ戻る', Math.abs(turn(1)) < 0.03 && turn(3) > 0.5 && turn(3.95) < turn(3) * 0.8, `${turn(1)} ${turn(3)} ${turn(3.95)}`);
  check('動画: 長さは動画の長さ・検査に通る', near(a.duration, 95 / 24, 1e-6) && validateAnimation(a).length === 0, `${a.duration} ${validateAnimation(a).join()}`);
  check('動画: 顔が 1 枚も写っていなければ null', recordFaces(frames.map((f) => ({ t: f.t, raw: null })), d) === null);
}
{
  check('声の素材: 5 つの母音が全部ある', V5.every((v) => spoken.phones.some((p) => p.p === v)));
}

console.log(`\n${passes} passed, ${failures} failed`);
process.exit(failures ? 1 : 0);
