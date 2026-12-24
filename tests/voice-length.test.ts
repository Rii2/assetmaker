// Run with: node --experimental-strip-types --no-warnings tests/voice-length.test.ts
// 声・演技と、動きの長さ（docs/assetmaker/pro-contract.md §13.6）: 声の終わりまで伸ばす・輪を切る・知らせの文・口を作り直す時の音・音の在る動きの長さ・撮った動画の、音の始まり。
import { sampleAnimation } from '../src/rig/anim.ts';
import { extendMotion, isMouthRow, resizeUnderSound, stretchMotion } from '../src/rig/compose.ts';
import { EVENT_MAX } from '../src/rig/event-keys.ts';
import { createGuideStore, GUIDE_MAX_LENGTH, packGuide, unpackGuide } from '../src/rig/guide-store.ts';
import { lipSyncMotion } from '../src/rig/lipsync.ts';
import { closeLoop, duplicateMotion, MOTION_MAX_KEYS, newMotion, setDuration } from '../src/rig/motion-edit.ts';
import { PRESET_ANIMATIONS } from '../src/rig/presets/index.ts';
import type { Key, RigAnimation } from '../src/rig/types.ts';
import { layTake, padSound, soundDelay } from '../src/rig/ui-live-take.ts';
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

// ---- 撮った動画の、音の始まり ------------------------------------------------------------------------
{
  const be = (n: number, w: number): number[] => Array.from({ length: w }, (_, i) => Math.floor(n / 256 ** (w - 1 - i)) % 256);
  const bytes = (...l: number[][]): Uint8Array => Uint8Array.from(l.flat());
  // mp4: 大きさ 4 バイト・名前 4 字・中身
  const box = (type: string, ...body: number[][]): number[] => { const b = body.flat(); return [...be(b.length + 8, 4), ...[...type].map((c) => c.charCodeAt(0)), ...b]; };
  const word = (s: string): number[] => [...s].map((c) => c.charCodeAt(0));
  const mvhd = (scale: number, wide = false): number[] => box('mvhd', [wide ? 1 : 0, 0, 0, 0], be(0, wide ? 16 : 8), be(scale, 4), be(0, wide ? 8 : 4));
  const elst = (list: [number, number][], wide = false): number[] => box('edts', box('elst', [wide ? 1 : 0, 0, 0, 0], be(list.length, 4), ...list.map(([d, m]) => [...be(d, wide ? 8 : 4), ...(m < 0 ? Array<number>(wide ? 8 : 4).fill(255) : be(m, wide ? 8 : 4)), ...be(65536, 4)])));
  const trak = (kind: string, edit: number[] = []): number[] => box('trak', box('tkhd', be(0, 8)), edit, box('mdia', box('mdhd', be(0, 8)), box('hdlr', be(0, 8), word(kind), be(0, 12))));
  const mp4 = (...moov: number[][]): Uint8Array => bytes(box('ftyp', word('isom')), box('mdat', be(7, 40)), box('moov', ...moov));
  const late = mp4(mvhd(600), trak('vide', elst([[60, -1], [999, 0]])), trak('soun', elst([[240, -1], [60, -1], [1200, 1024], [90, -1]])));
  check('音の始まり（mp4）: 音の道の頭に並ぶ空の編集の合計（映像の道の物・途中の物は足さない）', near(soundDelay(late), 0.5), String(soundDelay(late)));
  check('音の始まり（mp4）: 64 ビットの表・大きい箱の書き方・初めの箱より前に置いた配列でも読む', near(soundDelay(mp4(mvhd(90000, true), trak('soun', elst([[45000, -1], [90000, 0]], true)))), 0.5) && near(soundDelay(bytes(be(1, 4), word('mdat'), be(24, 8), be(0, 8), [...late])), 0.5) && near(soundDelay(bytes([1, 2, 3], [...late]).subarray(3)), 0.5));
  check('音の始まり（mp4）: 遅れの無い動画・音の無い動画・0.02 秒より短い遅れは 0', soundDelay(mp4(mvhd(600), trak('vide'), trak('soun'))) === 0 && soundDelay(mp4(mvhd(600), trak('soun', elst([[1200, 1024]])))) === 0 && soundDelay(mp4(mvhd(600), trak('vide', elst([[300, -1]])))) === 0 && soundDelay(mp4(mvhd(1000), trak('soun', elst([[19, -1], [900, 0]])))) === 0 && soundDelay(mp4(mvhd(0), trak('soun', elst([[19, -1]])))) === 0);

  // webm: id・大きさ（1 バイトか 8 バイト、-1 = 書いていない）・中身
  const el = (id: number[], body: number[], size: 'short' | 'long' | 'none' = 'short'): number[] => [...id, ...(size === 'none' ? [1, ...Array<number>(7).fill(255)] : size === 'long' ? [1, ...be(body.length, 7)] : body.length < 127 ? [0x80 | body.length] : [0x40 | (body.length >> 8), body.length & 255]), ...body];
  const HEAD = el([0x1a, 0x45, 0xdf, 0xa3], el([0x42, 0x82], word('webm')));
  const entry = (n: number, type: number, flip = false): number[] => { const l = [el([0xd7], [n]), el([0x83], [type])]; return el([0xae], [...(flip ? l.reverse() : l), el([0xe1], el([0x9f], [2]))].flat()); };
  const block = (n: number, rel: number, id = 0xa3): number[] => el([id], [0x80 | n, ...be((rel + 65536) % 65536, 2), 0x80, 1, 2, 3]);
  const cluster = (t: number, body: number[], size: 'long' | 'none' = 'long'): number[] => el([0x1f, 0x43, 0xb6, 0x75], [...el([0xe7], be(t, 2)), ...body], size);
  const webm = (tracks: number[], clusters: number[], size: 'long' | 'none' = 'long', scale: number[] = []): Uint8Array => bytes(HEAD, el([0x18, 0x53, 0x80, 0x67], [...el([0x11, 0x4d, 0x9b, 0x74], be(0, 30)), ...el([0x15, 0x49, 0xa9, 0x66], scale), ...el([0x16, 0x54, 0xae, 0x6b], tracks), ...clusters], size));
  const both = [...entry(1, 1), ...entry(2, 2)], video = [...block(1, 0), ...block(1, 42)];
  check('音の始まり（webm）: 初めの音の塊の時刻（塊の組の時刻 + ずれ）', near(soundDelay(webm(both, [...cluster(0, video), ...cluster(600, [...block(1, 0), ...block(2, -42), ...block(2, -20)])])), 0.558));
  check('音の始まり（webm）: 長さの書いていない録画・組に入った塊・目盛りの違う物・番号より先に種別を書いた物', near(soundDelay(webm(both, [...cluster(0, video, 'none'), ...cluster(500, el([0xa0], block(2, 58, 0xa1)), 'none')], 'none')), 0.558) && near(soundDelay(webm(both, cluster(100, block(2, 0)), 'long', el([0x2a, 0xd7, 0xb1], be(2e6, 3)))), 0.2) && near(soundDelay(webm([...entry(1, 1, true), ...entry(2, 2, true)], cluster(0, [...video, ...block(2, 300)]))), 0.3));
  check('音の始まり（webm）: 頭から在る音・音の無い動画・0 より前の時刻は 0', soundDelay(webm(both, cluster(0, [...block(2, 0), ...video]))) === 0 && soundDelay(webm(entry(1, 1), cluster(900, video))) === 0 && soundDelay(webm(both, cluster(0, video))) === 0 && soundDelay(webm(both, cluster(0, block(2, -500)))) === 0);
  let threw = '';
  const d = dice(5), whole = [late, webm(both, [...cluster(0, video), ...cluster(600, block(2, 0))]), webm(both, cluster(600, block(2, 0), 'none'), 'none')];
  for (const f of whole) {
    for (let n = 0; n <= f.length; n++) try { const s = soundDelay(f.slice(0, n)); if (!(s >= 0)) threw ||= `${n}: ${s}`; } catch (e) { threw ||= `${n}: ${(e as Error).message}`; }
    for (let i = 0; i < 3000; i++) { const x = f.slice(); for (let k = 0; k < 3; k++) x[d.int(0, x.length - 1)] = d.int(0, 255); try { const s = soundDelay(x); if (!(s >= 0)) threw ||= `壊した ${i}: ${s}`; } catch (e) { threw ||= `壊した ${i}: ${(e as Error).message}`; } }
  }
  check('音の始まり: 途中で切れた物・壊した物・空・ほかのファイルでも、投げない・終わる・0 以上', !threw && soundDelay(new Uint8Array(0)) === 0 && soundDelay(Uint8Array.from(word('RIFF....WAVEfmt '))) === 0 && soundDelay(whole[0].slice(0, 60)) === 0, threw);
  const pcm = { channels: [Float32Array.from([1, 2, 3]), Float32Array.from([4, 5, 6])], length: 3 }, pad = padSound(pcm, 0.5);
  check('音の始まり: 遅れの分の無音を、どのチャンネルの頭にも足す・0 秒なら同じ物・20 秒より多くは足さない', pad.length === 24003 && pad.channels.every((c, i) => c.length === 24003 && c.subarray(0, 24000).every((x) => x === 0) && c[24000] === [1, 4][i] && c[24002] === [3, 6][i]) && padSound(pcm, 0) === pcm && padSound(pcm, 1e9).length === 20 * 48000 + 3);
}

done();
