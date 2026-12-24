// Run with: node --experimental-strip-types --no-warnings tests/key-paste.test.ts
// KEYS: キーのコピーと貼り付け（key-paste.ts）・左右の入れ替えと始まりの回し（motion-turn.ts）。組み込みの動きは全部で確かめる。
import { sampleAnimation } from '../src/rig/anim.ts';
import { EVENT_MAX } from '../src/rig/event-keys.ts';
import { familyOf } from '../src/rig/family.ts';
import { copyRefs, listRefs, mirrorMotion, pasteClip, refExists, refId, shiftMotion } from '../src/rig/key-ops.ts';
import { duplicateMotion, MOTION_MAX_KEYS, motionFromJson, motionToJson, newMotion } from '../src/rig/motion-edit.ts';
import { mirrorPose } from '../src/rig/pose-edit.ts';
import { MOTION_MAX_SECONDS } from '../src/rig/pose-types.ts';
import type { AnyRef, KeyClip } from '../src/rig/pose-types.ts';
import { PRESET_ANIMATIONS } from '../src/rig/presets/index.ts';
import type { FramePose, Key, RigAnimation } from '../src/rig/types.ts';
import { createKit, dice, far, problems, randomMotion, row, text, times, valid } from './key-kit.ts';

const { check, done } = createKit();
/** 組み込みの動き全部で f の返す「違い」のいちばん大きい物。 */
function worst(f: (a: RigAnimation) => number): { v: number; id: string } {
  let out = { v: 0, id: '-' };
  for (const a of PRESET_ANIMATIONS) { const v = f(a); if (!(v <= out.v)) out = { v, id: a.id }; }
  return out;
}
const paste = (a: RigAnimation, clip: KeyClip | null, at: number, o?: { mirror?: boolean }): { anim: RigAnimation; refs: AnyRef[]; dropped: number } => {
  const r = clip ? pasteClip(a, clip, at, o) : '控えが無い';
  if (typeof r === 'string') throw new Error(r);
  return r;
};
const one = (loop: boolean, duration = 1): RigAnimation => newMotion('front', { name: 'x', duration, loop, id: 'user-00000001' });
/** a と同じ長さ・型・繰り返しの、空の動き。 */
const blank = (a: RigAnimation): RigAnimation => ({ ...newMotion(a.views[0], { name: 'x', duration: 1, loop: a.loop, family: a.family }), duration: a.duration, ...(a.ground ? { ground: a.ground } : {}) });
const keysOf = (...l: [number, number][]): Key[] => l.map(([t, v]) => ({ t, v }));
const at = (a: RigAnimation, t: number): FramePose => sampleAnimation(a, t);

// ---- 組み込みの動き全部 ----
{
  const same = worst((a) => { const r = paste(a, copyRefs(a, listRefs(a)), 0); return Math.max(r.dropped, valid(r.anim) ? 0 : 9999, ...times(a).map((t) => far(at(r.anim, t), at(a, t)))); });
  check(`組み込み ${PRESET_ANIMATIONS.length} 本: 全部のキーをコピーして同じ所へ貼ると、24 時刻で元と同じ（落ちるキーは無い）`, same.v === 0, `${same.v} ${same.id}`);
  const fresh = worst((a) => { const r = paste(blank(a), copyRefs(a, listRefs(a)), 0); return Math.max(r.dropped, valid(r.anim) ? 0 : 9999, ...times(a).map((t) => far(at(r.anim, t), at(a, t)))); });
  check('組み込み全部: 空の動きへ貼っても、24 時刻で元と同じ', fresh.v === 0, `${fresh.v} ${fresh.id}`);
  const twice = worst((a) => (JSON.stringify(mirrorMotion(mirrorMotion(a))) === JSON.stringify(a) ? 0 : 1));
  check('組み込み全部: 左右を 2 回入れ替えると、中身まで元と同じ', twice.v === 0, twice.id);
  const sign = worst((a) => {
    const m = mirrorMotion(a);
    if (!valid(m)) return 9999;
    if (a.views.includes('side') && a.views.length === 1) return 0;
    // 骨は mirrorPose（ポーズの左右の写し）と同じ。絵の行（mirrorPose が写さない物）は、ここでは比べない
    return Math.max(...times(a).map((t) => far({ bones: at(m, t).bones, slots: {} }, { bones: mirrorPose(at(a, t), a.views.includes('front') ? 'front' : 'quarter').bones, slots: {} })));
  });
  check('組み込み全部: 正面と斜めの動きは、左右を入れ替えた姿勢が mirrorPose と同じ（24 時刻）', sign.v < 1e-9, `${sign.v} ${sign.id}`);
  const other = (id: string): string => id.replace(/([LR])$/, (s) => (s === 'L' ? 'R' : 'L'));
  const side = worst((a) => {
    if (a.views.join() !== 'side') return 0;
    const m = mirrorMotion(a);
    return a.tracks.every((tr, i) => m.tracks[i].keys === tr.keys && (m.tracks[i].bone === other(tr.bone) || m.tracks[i].bone === tr.bone)) ? 0 : 1;
  });
  check('組み込み全部: 横向きの動きは、奥と手前（L と R）が入れ替わるだけで、角度は変わらない', side.v === 0, side.id);
  const turn = worst((a) => Math.max(...[1 / 24, 0.1, 0.333, a.duration / 2].map((dt) => {
    const s = shiftMotion(a, dt), back = shiftMotion(s, -dt);
    return Math.max(valid(s) && valid(back) ? 0 : 9999, s.duration === a.duration ? 0 : 9999, ...times(a).map((t) => Math.max(far(at(back, t), at(a, t)), a.loop ? far(at(s, t + dt), at(a, t)) : 0)));
  })));
  check('組み込み全部: 始まりを回して戻すと、24 時刻で元と同じ。繰り返す動きは、回した分だけ遅れた同じ動き', turn.v < 1e-9, `${turn.v} ${turn.id}`);
  const file = worst((a) => { const m = duplicateMotion(shiftMotion(a, a.duration / 3)), r = motionFromJson(motionToJson(m)); return Math.max(...times(a).map((t) => far(at(r, t), at(m, t)))); });
  check('組み込み全部: 回した動きを保存して読み直しても、違いは 0.05 より小さい（切った曲線の制御点は 1/1000 に丸まる）', file.v < 0.05, `${file.v.toFixed(4)} ${file.id}`);
}

// ---- コピー ----
{
  const a: RigAnimation = { ...one(false, 2), tracks: [{ bone: 'armUpperL', prop: 'rot', keys: keysOf([0.5, 10], [1, 20]) }, { bone: 'hip', prop: 'tx', keys: keysOf([0, 1]) }], slotTracks: [{ slot: 'handL', tags: [{ t: 0.75, tag: 'closed' }], z: [{ t: 1.5, z: 9 }], alpha: keysOf([0.5, 0.5]) }], events: [{ t: 1, name: 'hit' }] };
  const clip = copyRefs(a, listRefs(a).filter((r) => r.t > 0))!;
  check('copyRefs: 時刻は、いちばん早いキーを 0 とした秒・型と向きを持つ', clip.version === 1 && clip.family === 'humanoid' && clip.view === 'front' && clip.span === 1 && text(clip.bones[0].keys) === '0:10,0.5:20' && clip.bones.length === 1 && clip.swap[0].keys[0].t === 0.25 && clip.z[0].keys[0].t === 1 && clip.alpha[0].keys[0].t === 0 && clip.events[0].t === 0.5);
  check('copyRefs: 在るキーが無ければ null', copyRefs(a, []) === null && copyRefs(a, [{ kind: 'bone', bone: 'head', prop: 'rot', t: 0 }]) === null);
  const b: RigAnimation = { ...one(false, 1.5), tracks: [{ bone: 'armUpperL', prop: 'rot', keys: keysOf([0, 1], [1, 2]) }] };
  const r = paste(b, clip, 1);
  check('pasteClip: 1 回きりの動きは、はみ出す分だけ長さが伸びる・同じ時刻のキーは上書き', r.anim.duration === 2 && text(row(r.anim, 'armUpperL')) === '0:1,1:10,1.5:20' && r.dropped === 0 && r.anim.slotTracks![0].z![0].t === 2 && valid(r.anim), `${r.anim.duration} ${text(row(r.anim, 'armUpperL'))} ${problems(r.anim)}`);
  check('pasteClip: 返す指し方は、貼ったキー全部', r.refs.length === 6 && r.refs.every((x) => refExists(r.anim, x)) && r.refs.map(refId).includes('armUpperL|rot|1.500000'));
  check('pasteClip: 元の動きも控えも変わらない', text(row(b, 'armUpperL')) === '0:1,1:2' && b.duration === 1.5 && text(clip.bones[0].keys) === '0:10,0.5:20');
  const m = paste(b, clip, 0, { mirror: true });
  check('pasteClip（左右を入れ替えて）: 右の骨へ、角度の向きを変えて貼る・スロットも入れ替わる', text(row(m.anim, 'armUpperR')) === '0:-10,0.5:-20' && m.anim.slotTracks![0].slot === 'handR' && text(row(m.anim, 'armUpperL')) === '0:1,1:2', text(row(m.anim, 'armUpperR')));
  const mirror = worst((p) => { const x = paste(blank(p), copyRefs(p, listRefs(p)), 0, { mirror: true }), want = mirrorMotion(p); return Math.max(x.dropped, valid(x.anim) ? 0 : 9999, ...times(p).map((t) => far(at(x.anim, t), at(want, t)))); });
  check('pasteClip（左右を入れ替えて）: 組み込み全部で、空の動きへ貼ると mirrorMotion と同じ（24 時刻）', mirror.v === 0, `${mirror.v} ${mirror.id}`);
  check('pasteClip: 時刻は吸着する', text(row(paste(one(false, 2), copyRefs(b, listRefs(b)), 0.51).anim, 'armUpperL')) === '0.5:1,1.5:2');
  check('pasteClip: 20 秒より長くは伸ばさず、入らないキーの数を返す', (() => { const x = paste(one(false, 19.5), clip, 19.5); return x.anim.duration === MOTION_MAX_SECONDS && x.dropped === 1 && valid(x.anim); })());
}

// ---- 繰り返す動きへ貼る ----
{
  const src: RigAnimation = { ...one(false, 1), tracks: [{ bone: 'head', prop: 'rot', keys: keysOf([0, 5], [0.5, 6], [1, 7]) }], events: [{ t: 0, name: 'step' }, { t: 1, name: 'step' }] };
  const clip = copyRefs(src, listRefs(src))!;
  const L: RigAnimation = { ...one(true), tracks: [{ bone: 'head', prop: 'rot', keys: keysOf([0, 1], [0.75, 2], [1, 1]) }] };
  const mid = paste(L, clip, 0.25);
  check('pasteClip: 繰り返す動きは長さを変えず、はみ出すキーを落として数を返す', mid.anim.duration === 1 && text(row(mid.anim, 'head')) === '0:1,0.25:5,0.75:6,1:1' && mid.dropped === 2 && valid(mid.anim), `${text(row(mid.anim, 'head'))} 落ちた ${mid.dropped}`);
  const seam = paste(L, clip, 0);
  check('pasteClip: 継ぎ目（0 と長さ）に貼ると両端が同じ値になる（頭が勝つ）', text(row(seam.anim, 'head')) === '0:5,0.5:6,0.75:2,1:5' && valid(seam.anim) && seam.anim.events!.length === 1 && seam.anim.events![0].t === 0, `${text(row(seam.anim, 'head'))} 落ちた ${seam.dropped}`);
  const tail = paste(L, copyRefs(src, [{ kind: 'bone', bone: 'head', prop: 'rot', t: 0.5 }]), 1);
  check('pasteClip: 長さの時刻だけに貼っても両端がそろう', text(row(tail.anim, 'head')) === '0:6,0.75:2,1:6' && valid(tail.anim), text(row(tail.anim, 'head')));
}

// ---- 断る・上限 ----
{
  const cat = PRESET_ANIMATIONS.find((a) => a.family === 'quadruped')!, man = one(false);
  const no = pasteClip(man, copyRefs(cat, listRefs(cat))!, 0);
  check('pasteClip: 骨格の型が違えば、理由の文を返す', typeof no === 'string' && no.includes('四足') && no.includes('人型'), String(no));
  const side = PRESET_ANIMATIONS.find((a) => a.family === 'humanoid' && a.views.join() === 'side')!;
  check('pasteClip: 向きが違うのはよい', typeof pasteClip(man, copyRefs(side, listRefs(side))!, 0) !== 'string');
  const base = { version: 1 as const, family: 'humanoid' as const, view: 'front' as const, span: 0, bones: [], swap: [], alpha: [], z: [], events: [] };
  check('pasteClip: 空の控えは断る・知らない骨とスロットは落とす', typeof pasteClip(man, base, 0) === 'string' && typeof pasteClip(man, { ...base, bones: [{ bone: 'nope', prop: 'rot', keys: keysOf([0, 1]) }], z: [{ slot: 'nope', keys: [{ t: 0, z: 1 }] }] }, 0) === 'string');
  const many = Array.from({ length: MOTION_MAX_KEYS - 1 }, (_, i): [number, number] => [(i * 19) / MOTION_MAX_KEYS, i % 7]);
  const full: RigAnimation = { ...one(false, 20), tracks: [{ bone: 'head', prop: 'rot', keys: keysOf(...many) }], events: Array.from({ length: EVENT_MAX - 1 }, (_, i) => ({ t: i / 11, name: 'step' })) };
  const over = paste(full, { ...base, span: 0.5, bones: [{ bone: 'head', prop: 'rot', keys: keysOf([0, 1], [0.25, 2], [0.5, 3]) }], events: [{ t: 0, name: 'a' }, { t: 0.1, name: 'b' }, { t: 0.2, name: 'c' }] }, 19.25);
  check(`pasteClip: 1 行 ${MOTION_MAX_KEYS} 個・合図 ${EVENT_MAX} 個を超える分は入れず、数を返す`, row(over.anim, 'head')!.length === MOTION_MAX_KEYS && over.anim.events!.length === EVENT_MAX && over.dropped === 4 && valid(over.anim), `${row(over.anim, 'head')!.length} ${over.anim.events!.length} 落ちた ${over.dropped}`);
}

// ---- 左右の表（全部の骨の 5 項目・全部のスロット × 3 つの向き）----
{
  const defs = [familyOf('humanoid'), familyOf('quadruped')], ids = (l: readonly { id: string }[]): string[] => [...new Set(l.map((x) => x.id))];
  const bones = [...ids(defs.flatMap((f) => f.bones)), 'faceTurn', 'gaze', 'lidL', 'lidR'], slots = ids(defs.flatMap((f) => f.slots)), swap = (id: string): string => id.replace(/([LR])$/, (s) => (s === 'L' ? 'R' : 'L'));
  let bad = '';
  for (const view of ['front', 'quarter', 'side'] as const) {
    const a: RigAnimation = { ...one(false), views: [view], tracks: bones.flatMap((bone) => (['rot', 'tx', 'ty', 'sx', 'sy'] as const).map((prop) => ({ bone, prop, keys: keysOf([0, 1.5]) }))), slotTracks: slots.map((slot, i) => ({ slot, z: [{ t: 0, z: i + 1 }] })) }, m = mirrorMotion(a);
    if (!valid(a) || !valid(m) || JSON.stringify(mirrorMotion(m)) !== JSON.stringify(a)) bad ||= `${view} ${problems(m)} 2 回で元に戻らない`;
    // 角度と横の位置だけ向きが変わる。斜めの脚と、横向きの全部は、手前と奥が入れ替わるだけ（mirrorPose と同じ決まり）
    a.tracks.forEach(({ bone, prop }, i) => {
      const turns = (prop === 'rot' || prop === 'tx') && view !== 'side' && !(view === 'quarter' && /^(leg|foot)/.test(bone));
      if (m.tracks[i].bone !== swap(bone) || m.tracks[i].keys[0].v !== (turns ? -1.5 : 1.5)) bad ||= `${view} ${bone}.${prop} → ${m.tracks[i].bone} ${m.tracks[i].keys[0].v}`;
    });
    slots.forEach((slot, i) => { if (m.slotTracks![i].slot !== swap(slot)) bad ||= `${view} ${slot} → ${m.slotTracks![i].slot}`; });
  }
  check(`mirrorMotion: 骨 ${bones.length} 本 × 5 項目とスロット ${slots.length} 個（獣の耳・四足の物も）で、L と R が全部入れ替わる・向きの変わる物は決まりどおり・2 回で元に戻る`, !bad && bones.includes('earL') && slots.length > 20, bad);
}

// ---- 上限いっぱいの行の継ぎ目へ貼る ----
{
  // 0 のキーはあって長さのキーが無い 2,000 個の行。0 に貼ると、長さに打つ相方で上限を超えて、保存した動きが開けなくなっていた
  const brim: RigAnimation = { ...one(true, 20), tracks: [{ bone: 'head', prop: 'rot', keys: Array.from({ length: MOTION_MAX_KEYS }, (_, i): Key => ({ t: (i * 19) / (MOTION_MAX_KEYS - 1), v: i % (MOTION_MAX_KEYS - 1) ? i % 7 : 3 })) }] };
  const r = paste(brim, copyRefs({ ...one(false), tracks: [{ bone: 'head', prop: 'rot', keys: keysOf([0, 5]) }] }, [{ kind: 'bone', bone: 'head', prop: 'rot', t: 0 }]), 0), line = row(r.anim, 'head')!;
  check('pasteClip: 上限いっぱいの行の継ぎ目に貼っても、上限を超えない（両端の値がそろうだけ・保存して開ける）', line.length === MOTION_MAX_KEYS && line[0].v === 5 && line[line.length - 1].v === 5 && r.refs.length === 1 && r.dropped === 0 && valid(r.anim) && motionFromJson(motionToJson(r.anim)).tracks[0].keys.length === MOTION_MAX_KEYS, `${line.length} 個 ${problems(r.anim)}`);
}

// ---- 左右・回し（でたらめな動き）----
{
  const a: RigAnimation = { ...one(true), tracks: [{ bone: 'armUpperL', prop: 'rot', keys: keysOf([0, 10], [0.5, 20], [1, 10]) }, { bone: 'root', prop: 'ty', keys: keysOf([0, 0.1]) }, { bone: 'gaze', prop: 'tx', keys: keysOf([0, 0.3]) }], slotTracks: [{ slot: 'eyeL', tags: [{ t: 0.25, tag: 'closed', pick: '笑い' }] }, { slot: '@剣', z: [{ t: 0.5, z: 3 }] }], events: [{ t: 0.9, name: 'step' }] };
  const m = mirrorMotion(a);
  check('mirrorMotion: 骨とスロットの L/R・角度と横の向きが変わる。縦の位置・出す絵・自分のパーツ・合図は変わらない', text(row(m, 'armUpperR')) === '0:-10,0.5:-20,1:-10' && text(row(m, 'root', 'ty')) === '0:0.1' && text(row(m, 'gaze', 'tx')) === '0:-0.3' && m.slotTracks![0].slot === 'eyeR' && m.slotTracks![0].tags === a.slotTracks![0].tags && m.slotTracks![1] === a.slotTracks![1] && m.events === a.events && valid(m), text(row(m, 'gaze', 'tx')));
  const s = shiftMotion(a, 0.25);
  check('shiftMotion: 合図と絵の行も回る（長さを越えたら頭へ）', Math.abs(s.events![0].t - 0.15) < 1e-9 && at(s, 0.3).slots.eyeL?.tag !== 'closed' && at(s, 0.55).slots.eyeL?.tag === 'closed' && valid(s), JSON.stringify(s.slotTracks));
  check('shiftMotion: 0・1 周ちょうど・数でない量は、同じ動きのまま', shiftMotion(a, 0) === a && shiftMotion(a, 1) === a && shiftMotion(a, -3) === a && shiftMotion(a, Number.NaN) === a);
  const once: RigAnimation = { ...one(false, 2), tracks: [{ bone: 'head', prop: 'rot', keys: keysOf([0.5, 1], [1, 2]) }], slotTracks: [{ slot: 'mouth', tags: [{ t: 0, tag: 'open' }, { t: 1.5, tag: 'closed' }] }], events: [{ t: 1, name: 'hit' }] };
  const f = shiftMotion(once, 9), b = shiftMotion(once, -9);
  check('shiftMotion: 1 回きりの動きは、ひとかたまりのまま端で止まる（始めの見た目を決める 0 秒の絵は残る）', text(row(f, 'head')) === '1:1,1.5:2' && f.slotTracks![0].tags!.map((x) => x.t).join() === '0,2' && f.events![0].t === 1.5 && text(row(b, 'head')) === '0:1,0.5:2' && f.duration === 2 && valid(f) && valid(b), text(row(f, 'head')));
  const d = dice(41);
  let bad = 0, max = 0;
  for (let i = 0; i < 300; i++) {
    const r = randomMotion(d, { step: true, loop: true }), dt = d() * 5 - 2.5, x = shiftMotion(r, dt), y = mirrorMotion(r);
    if (!valid(x) || !valid(y) || JSON.stringify(mirrorMotion(y)) !== JSON.stringify(r)) bad++;
    for (const t of times(r)) {
      // 跳ぶ所の直前 1/1000 秒だけは、切り口をつなぐための短い区間が入る事がある
      if (r.tracks.some((tr) => tr.keys.some((k) => k.t > t && k.t - t < 0.0011)) || r.slotTracks?.some((st) => st.alpha?.some((k) => k.t > t && k.t - t < 0.0011))) continue;
      if (r.duration - t < 0.0011) continue;
      max = Math.max(max, far(at(x, t + dt), at(r, t)));
    }
  }
  check('でたらめな動き 300 本（跳び・行き過ぎる曲線つき）でも、回した動きはどの時刻も元の姿勢と同じ', bad === 0 && max < 1e-6, `だめ ${bad}・最大の差 ${max}`);
}

done();
