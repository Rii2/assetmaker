// Run with: node --experimental-strip-types --no-warnings tests/voice-length.test.ts
// 声・演技と、動きの長さ（docs/assetmaker/pro-contract.md §13.6）: 声の終わりまで伸ばす・輪を切る・知らせの文・口を作り直す時の音・音の在る動きの長さ。
import { sampleAnimation } from '../src/rig/anim.ts';
import { extendMotion, isMouthRow, resizeUnderSound, stretchMotion } from '../src/rig/compose.ts';
import { EVENT_MAX } from '../src/rig/event-keys.ts';
import { createGuideStore, GUIDE_MAX_LENGTH, packGuide, unpackGuide } from '../src/rig/guide-store.ts';
import { lipSyncMotion } from '../src/rig/lipsync.ts';
import { closeLoop, duplicateMotion, MOTION_MAX_KEYS, newMotion, setDuration } from '../src/rig/motion-edit.ts';
import { PRESET_ANIMATIONS } from '../src/rig/presets/index.ts';
import type { Key, RigAnimation } from '../src/rig/types.ts';
import { layTake } from '../src/rig/ui-live-take.ts';
import { lengthText, putMouth, samePcm, shiftMouth } from '../src/rig/ui-voice-model.ts';
import type { MouthKey } from '../src/voice/types.ts';
import { createKit, dice, far, problems, randomMotion, row, times, valid } from './key-kit.ts';

const { check, done } = createKit();
const near = (a: number, b: number, tol = 1e-6): boolean => Math.abs(a - b) <= tol;
const find = (id: string): RigAnimation => PRESET_ANIMATIONS.find((a) => a.id === id)!;
/** 組み込みの動きを、seconds 秒の自分の動きにした物。 */
const own = (id: string, seconds: number): RigAnimation => ({ ...setDuration(duplicateMotion(find(id), { name: id }), seconds, 'scale'), id: 'user-00000001' });
/** 1 秒ごとに 0.5 秒開く口（seconds 秒の声の分）。 */
const talk = (seconds: number, from = 0): MouthKey[] => Array.from({ length: Math.floor(seconds - from) }, (_, i): MouthKey[] => [{ t: from + i, tag: 'open', shape: 'a', level: 1 }, { t: from + i + 0.5, tag: 'closed', shape: 'n', level: 0 }]).flat();
const lip = (seconds: number, from = 0): RigAnimation => lipSyncMotion('front', { name: 'x', duration: seconds, mouth: talk(seconds, from), family: 'humanoid' });
const mouthOf = (a: RigAnimation) => a.slotTracks?.find((s) => s.slot === 'mouth')?.tags ?? [];
const opens = (a: RigAnimation): string => mouthOf(a).filter((k) => k.tag === 'open').map((k) => +k.t.toFixed(3)).join();
/** 元の動きの、同じ位相の姿勢。長さちょうどは、跳ぶ継ぎ目をよける。 */
const phase = (a: RigAnimation, t: number) => sampleAnimation(a, t % a.duration);

// ---- 声の終わりまで伸ばす --------------------------------------------------------------------------
{
  let bad = '', worst = 0;
  for (const a of PRESET_ANIMATIONS) for (const [len, want] of [[12, 15], [7, 19.8], [19, 20], [12, 99]]) {
    const b = setDuration(a, len, 'scale'), r = stretchMotion(b, want), to = Math.min(20, want);
    if (!valid(r)) bad ||= `${a.id} ${len}→${want} ${problems(r)}`;
    if (!near(r.duration, to) || r.loop) bad ||= `${a.id} ${len}→${want}: ${r.duration} 秒 ${r.loop}`;
    for (const t of times(r, 40)) worst = Math.max(worst, far(sampleAnimation(r, t), a.loop ? phase(b, t) : sampleAnimation(b, Math.min(t, len))));
  }
  check('伸ばす（組み込み全部・輪が 20 秒に収まらない時）: 声の終わりちょうどの長さ・繰り返しは切る・切るまでの姿勢は元の同じ位相の物', !bad && worst < 1e-6, bad || `最大の差 ${worst}`);
  const same = PRESET_ANIMATIONS.every((a) => [0.2, a.duration, a.duration * 2.4, 9.7].every((s) => a.duration * Math.ceil(s / a.duration - 1e-9) > 20 || JSON.stringify(stretchMotion(a, s)) === JSON.stringify(extendMotion(a, s))));
  check('伸ばす: 輪のまま足りる時・1 回きりの動きは、extendMotion と 1 バイトも同じ（繰り返しのまま）', same && stretchMotion(find('walk'), 0.5) === find('walk') && stretchMotion(find('walk'), 3).loop);
  const d = dice(11); let odd = '';
  for (let i = 0; i < 200; i++) {
    const a = setDuration(randomMotion(d, { loop: true, step: true }), 6 + d() * 13, 'scale'), want = a.duration + d() * (20 - a.duration), src = JSON.stringify(a), r = stretchMotion(a, want);
    if (JSON.stringify(a) !== src || !valid(r) || r.duration < want - 1e-6) odd ||= `${i} ${want} → ${r.duration} ${problems(r)}`;
  }
  check('伸ばす: でたらめな 200 個でも、声の終わりに届く・検査に通る・渡した動きは書き換えない', !odd, odd);
  const dense: RigAnimation = { ...newMotion('front', { name: 'x', duration: 6, loop: true, id: 'user-00000001' }), tracks: [{ bone: 'head', prop: 'rot', keys: Array.from({ length: 1501 }, (_, i): Key => ({ t: i / 250, v: Math.sin((i * Math.PI) / 750), ease: 'linear' })) }], events: Array.from({ length: 150 }, (_, i) => ({ t: i / 25, name: 'step' })) };
  dense.tracks[0].keys[1500].v = 0;
  const long = stretchMotion(dense, 14);
  check('伸ばす: キーと合図の上限に当たる動きも、声の終わりまで届く（上限は超えない）', near(long.duration, 14) && !long.loop && row(long, 'head')!.length <= MOTION_MAX_KEYS && long.events!.length <= EVENT_MAX && valid(long) && times(long, 50).every((t) => far(sampleAnimation(long, t), phase(dense, t)) < 0.05), `${long.duration} 秒・${row(long, 'head')!.length} 個`);
}
{
  const base = own('idle', 12), r = putMouth(base, lip(14.4));
  check('声を付ける: 12 秒の輪に 14.4 秒の声 → 14.4 秒・声の終わりまで口が在る・繰り返しは切れる', near(r.duration, 14.4) && !r.loop && opens(r) === opens(lip(14.4)) && valid(r), `${r.duration} ${opens(r)}`);
  const fit = putMouth(own('idle', 7), lip(13)), short = putMouth(own('idle', 2.4), lip(19.9));
  check('声を付ける: 輪のまま足りれば繰り返しのまま（7 秒の輪に 13 秒）・2.4 秒の輪に 19.9 秒の声は、19.2 秒で切らずに声の終わりまで', near(fit.duration, 14) && fit.loop && near(short.duration, 19.9) && !short.loop && opens(short) === opens(lip(19.9)), `${fit.duration} ${short.duration}`);
  const take: RigAnimation = { ...newMotion('front', { name: '演技', duration: 15, loop: false, id: 'user-00000002' }), tracks: [{ bone: 'head', prop: 'rot', keys: [{ t: 0, v: 0 }, { t: 13, v: 0 }, { t: 14, v: 20 }, { t: 15, v: 20 }] }], slotTracks: [{ slot: 'mouth', tags: mouthOf(lip(15)) }] };
  const laid = layTake(base, take, 'x')!, turn = (a: RigAnimation, t: number): number => sampleAnimation(a, t).bones.head?.rot ?? 0;
  check('演技を重ねる: 12 秒の輪に 15 秒の演技 → 15 秒・終わりの 3 秒も残る・繰り返しは切れる', near(laid.duration, 15) && !laid.loop && opens(laid) === opens(lip(15)) && near(turn(laid, 14.4) - turn(base, 2.4), 20, 0.5) && valid(laid), `${laid.duration} ${turn(laid, 14.4)}`);
}
{
  const on = { loop: true }, made = { loop: false, duration: 14.4 };
  check('知らせ: できた動きの長さ・切った時だけ「繰り返しを切りました」・20 秒を超えた時だけ「20 秒より後は入りません」',
    lengthText(on, made, 14.4) === '（14.4 秒）。繰り返しを切りました' && lengthText(on, { loop: true, duration: 4.8 }, 2.6) === '（4.8 秒）' && lengthText({ loop: false }, made, 14.4) === '（14.4 秒）' && lengthText(null, made, 14.4) === '（14.4 秒）'
    && lengthText(on, { loop: false, duration: 20 }, 31) === '（20.0 秒）。繰り返しを切りました。20 秒より後は入りません', lengthText(on, { loop: false, duration: 20 }, 31));
}

// ---- 口を作り直す時の音 ----------------------------------------------------------------------------
{
  const wave = (n: number, f: (i: number) => number): Float32Array => Float32Array.from({ length: n }, (_, i) => f(i));
  const a = wave(4800, (i) => 1.2 * Math.sin(i / 7)), pcm = { channels: [a, a.map((v) => v / 3)], length: a.length }; // ±1 を超える所も在る
  const stored = unpackGuide(structuredClone(packGuide('user-00000001', { name: 'x', pcm, offset: 0, volume: 1 }, 1)))!.guide.pcm;
  check('同じ音か: 同じ物・置き場を通って別の配列になった物（Int16 の丸め・±1 の端）は、同じ音', samePcm(pcm, pcm) && stored !== pcm && stored.channels[0] !== a && samePcm(pcm, stored));
  const off = { channels: [a.map((v, i) => (i === 4000 ? v * 0.99 + 0.001 : v)), pcm.channels[1]], length: a.length };
  check('同じ音か: 1 か所でも違う・長さが違う・本数が違う物は、違う音', !samePcm(pcm, off) && !samePcm(pcm, { channels: pcm.channels.map((c) => c.slice(0, 4799)), length: 4799 }) && !samePcm(pcm, { channels: [a], length: a.length }));
  const long = { channels: [wave(GUIDE_MAX_LENGTH + 480, (i) => Math.sin(i / 50) / 2)], length: GUIDE_MAX_LENGTH + 480 }, guide = createGuideStore({ backend: null });
  guide.set('user-00000001', { name: 'x', pcm: long, offset: 0, volume: 1 });
  check('同じ音か: 60 秒より長い声は、置き場が切った所までで比べる', guide.get('user-00000001')!.pcm.length === GUIDE_MAX_LENGTH && samePcm(long, guide.get('user-00000001')!.pcm));
  const m = talk(3), show = (l: readonly MouthKey[]): string => l.map((k) => `${+k.t.toFixed(3)}${k.shape}`).join(' ');
  check('ずらす: 0 秒なら同じ・後ろへは全部・前へは、頭で効いている 1 つが 0 秒に残る', JSON.stringify(shiftMouth(m, 0)) === JSON.stringify(m) && show(shiftMouth(m, 0.51)) === '0.51a 1.01n 1.51a 2.01n 2.51a 3.01n' && show(shiftMouth(m, -1.2)) === '0a 0.3n 0.8a 1.3n' && show(shiftMouth(m, -9)) === '0n' && shiftMouth([], 1).length === 0, show(shiftMouth(m, -1.2)));
}

// ---- 音の在る動きの長さを変える ----------------------------------------------------------------------
{
  const base = putMouth(own('idle', 2.4), lip(4.2)), src = JSON.stringify(base), D = base.duration;
  const jaw = (a: RigAnimation): Key[] => a.tracks.find((t) => t.bone === 'jaw')!.keys;
  let bad = '';
  for (const s of [7.3, 3, 1.25]) {
    const r = resizeUnderSound(base, s), plain = setDuration(base, s, 'scale');
    const kept = (l: readonly { t: number }[]): string => JSON.stringify(l.filter((k) => k.t < s - 1e-6));
    if (!near(r.duration, s) || !valid(r) || !valid(closeLoop(r))) bad ||= `${s} ${problems(r)}`;
    if (kept(mouthOf(r)) !== kept(mouthOf(base)) || kept(jaw(r)) !== kept(jaw(base)) || JSON.stringify(mouthOf(closeLoop(r))) !== JSON.stringify(mouthOf(r))) bad ||= `${s} 口の時刻が変わった`;
    for (const t of times(base, 30)) { const x = (t * s) / D, a = sampleAnimation(r, x).bones, b = sampleAnimation(plain, x).bones; if (Object.keys(b).some((k) => k !== 'jaw' && JSON.stringify(a[k]) !== JSON.stringify(b[k]))) bad ||= `${s} 体が、今までの伸び縮みと違う`; }
  }
  check('長さ（音の在る動き）: 口と下あごは元の時刻のまま・短くする時だけ端で切る・体は今までと同じ伸び縮み', !bad && opens(base) === '0,1,2,3' && JSON.stringify(base) === src, bad);
  const two: RigAnimation = { ...newMotion('front', { name: 'x', duration: 2, loop: false, id: 'user-00000001' }), tracks: [{ bone: 'mouth', prop: 'sx', keys: [{ t: 1, v: 1.2 }, { t: 2, v: 1 }] }, { bone: 'head', prop: 'rot', keys: [{ t: 1, v: 5 }] }], slotTracks: [{ slot: 'mouth', alpha: [{ t: 1, v: 0.5 }], z: [{ t: 1, z: 3 }] }, { slot: 'eyeL', tags: [{ t: 1, tag: 'closed' }] }, { slot: 'mouth', tags: [{ t: 1.5, tag: 'open' }] }], events: [{ t: 1, name: 'hit' }] };
  const long = resizeUnderSound(two, 4);
  check('長さ（音の在る動き）: 口の骨・透明度・描く順も元の時刻・ほかの絵と合図は伸びる（同じスロットの行が 2 本でも）', JSON.stringify([long.tracks[0].keys, long.slotTracks![0], long.slotTracks![2]]) === JSON.stringify([two.tracks[0].keys, two.slotTracks![0], two.slotTracks![2]]) && long.tracks[1].keys[0].t === 2 && long.slotTracks![1].tags![0].t === 2 && long.events![0].t === 2, JSON.stringify(long));
  check('口の行: 口と下あごだけ（骨も絵も）', isMouthRow({ bone: 'jaw' }, 'quadruped') && isMouthRow({ bone: 'mouth' }, 'humanoid') && isMouthRow({ slot: 'mouth' }, 'humanoid') && !isMouthRow({ bone: 'head' }, 'humanoid') && !isMouthRow({ slot: 'eyeL' }, 'humanoid') && !isMouthRow({ kind: 'event' }, 'humanoid'));
}

done();
