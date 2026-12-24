// Run with: node --experimental-strip-types --no-warnings tests/key-ops.test.ts
// KEYS: どの種類のキーもまとめて扱う操作（key-ops.ts の指し方・動かす・伸び縮み・消す・変わり方）と、絵の行（slot-keys.ts）・合図（event-keys.ts）。
// コピーと貼り付け・左右の入れ替え・始まりの回しは tests/key-paste.test.ts。
import { validateAnimation } from '../src/rig/anim.ts';
import { addEvent, cleanEventName, EVENT_CHOICES, EVENT_MAX, ownEvents, removeEvents, renameEvent } from '../src/rig/event-keys.ts';
import type { EventRef } from '../src/rig/event-keys.ts';
import { closeRows, openRows } from '../src/rig/key-rows.ts';
import { copyRefs, deleteRefs, listRefs, moveRefs, parseRef, pasteClip, refExists, refId, scaleRefs, SCALE_MIN, setEaseRefs, shiftMotion, mirrorMotion } from '../src/rig/key-ops.ts';
import { anyRefId } from '../src/rig/key-selection.ts';
import { deleteKeys, MOTION_MAX_KEYS, motionFromJson, motionToJson, moveKeys, newMotion, setEase } from '../src/rig/motion-edit.ts';
import { KEY_SNAP } from '../src/rig/pose-types.ts';
import type { AnyRef, KeyRef } from '../src/rig/pose-types.ts';
import { PRESET_ANIMATIONS } from '../src/rig/presets/index.ts';
import { setAlpha, setSwap, setZ, slotKeys, swapAt, swapLabel, Z_LIMIT } from '../src/rig/slot-keys.ts';
import { HUMANOID_BONES } from '../src/rig/types.ts';
import type { Key, RigAnimation, SwapKey } from '../src/rig/types.ts';
import { createKit, dice, median, problems, randomMotion, row, text, valid } from './key-kit.ts';

const { check, done } = createKit();
const G = KEY_SNAP;
const one = (loop: boolean, duration = 1): RigAnimation => newMotion('front', { name: 'x', duration, loop, id: 'user-00000001' });
const B = (bone: string, t: number, prop: KeyRef['prop'] = 'rot'): AnyRef => ({ kind: 'bone', bone, prop, t });
const E = (name: string, t: number, n = 0): EventRef => ({ kind: 'event', name, t, n });
const S = (kind: 'swap' | 'alpha' | 'z', slot: string, t: number): AnyRef => ({ kind, slot, t });
const keysOf = (...l: [number, number][]): Key[] => l.map(([t, v]) => ({ t, v }));

// ---- 指し方 ----
{
  const all = PRESET_ANIMATIONS.flatMap(listRefs);
  const odd: AnyRef[] = [S('swap', '@剣|左%', 0.5), S('alpha', '@%7C', 1 / 3), S('z', '@a%25|b', 2), E('足|音%', 0.1, 3), E('!@', 0), B('hip', 1 / 24, 'tx')];
  const wrong = [...all, ...odd].filter((r) => refId(r) !== anyRefId(r));
  check('refId: 画面の選びの印（anyRefId）と 1 文字も違わない（組み込みの全部のキーと、区切りの字の入った名前）', wrong.length === 0 && all.length > 5000, `${all.length + odd.length} 個`);
  check('refId: 形は 骨|種類|時刻・@スロット|種類|時刻・!名前|時刻|番号（時刻は小数 6 桁）', refId(B('hip', 0.5)) === 'hip|rot|0.500000' && refId(S('swap', 'mouth', 1 / 3)) === '@mouth|swap|0.333333' && refId(E('step', 0, 2)) === '!step|0.000000|2');
  check('refId: 名前の中の | と % は逃がす', refId(odd[0]) === '@@剣%7C左%25|swap|0.500000' && refId(odd[3]) === '!足%7C音%25|0.100000|3');
  const back = [...all, ...odd].filter((r) => { const p = parseRef(refId(r)); return !p || Math.abs(p.t - r.t) > 5e-7 || JSON.stringify({ ...p, t: 0 }) !== JSON.stringify({ ...r, t: 0 }); });
  check('parseRef: refId を読み戻すと同じ物', back.length === 0, back.slice(0, 2).map(refId).join(' '));
  const bad = ['', 'hip', 'hip|rot', 'nope|rot|0.000000', 'hip|foo|0.000000', 'hip|rot|abc', 'hip|rot|0.5', 'hip|rot|0.500000|1', '@mouth|rot|0.000000', '@nope|swap|0.000000', '@@|z|0.000000', '!|0.000000|0', '!a|0.000000|x', '!a|0.000000|-1', '!%zz|0.000000|0', 'hip|rot|NaN'];
  check('parseRef: 崩れた物・知らない骨や種類は null', bad.every((id) => parseRef(id) === null), bad.filter((id) => parseRef(id) !== null).join(' '));
}

// ---- 並べる・在るか ----
{
  let a = setZ(setAlpha(setSwap(one(false), 'mouth', 0.5, { tag: 'open', shape: 'a' }), '@剣', 0.25, 0.5), 'mouth', 0, 10);
  a = { ...a, tracks: [{ bone: 'head', prop: 'rot', keys: keysOf([0, 1], [0.5, 2]) }], events: [{ t: 0.5, name: 'step' }, { t: 0.5, name: 'hit' }, { t: 0.7, name: 'step' }] };
  const refs = listRefs(a);
  check('listRefs: 骨 → 絵（スロットごとに 差し替え・透明度・描く順）→ 合図・行ごとに時刻の順', refs.map(refId).join(' ') === 'head|rot|0.000000 head|rot|0.500000 @mouth|swap|0.500000 @mouth|z|0.000000 @@剣|alpha|0.250000 !step|0.500000|0 !hit|0.500000|0 !step|0.700000|0', refs.map(refId).join(' '));
  check('refExists: 在る物は true・無い時刻や行は false', refs.every((r) => refExists(a, r)) && !refExists(a, B('head', 0.25)) && !refExists(a, B('hip', 0)) && !refExists(a, S('alpha', 'mouth', 0)) && !refExists(a, E('step', 0.5, 1)));
  const twin: RigAnimation = { ...a, events: [{ t: 0.2, name: 'step' }, { t: 0.2, name: 'step' }] };
  check('同じ時刻に同じ名前の合図が並ぶ時は、番号で指し分ける', listRefs(twin).filter((r) => r.kind === 'event').map(refId).join(' ') === '!step|0.200000|0 !step|0.200000|1' && refExists(twin, E('step', 0.2, 1)) && !refExists(twin, E('step', 0.2, 2)));
  check('組み込みの全部: 印は動きの中で重ならない・全部が在る', PRESET_ANIMATIONS.every((p) => { const l = listRefs(p); return new Set(l.map(refId)).size === l.length && l.every((r) => refExists(p, r)); }));
}

// ---- 動かす ----
{
  const a: RigAnimation = { ...one(false), tracks: [{ bone: 'head', prop: 'rot', keys: keysOf([0, 1], [0.25, 2], [0.5, 3]) }, { bone: 'hip', prop: 'rot', keys: keysOf([0.5, 7]) }] };
  const r = moveRefs(a, [B('head', 0.25), B('hip', 0.5)], 0.125);
  check('moveRefs: 選んだキーだけが同じだけ動く・返す指し方は動いた後の物', text(row(r.anim, 'head')) === '0:1,0.375:2,0.5:3' && text(row(r.anim, 'hip')) === '0.625:7' && r.dt === 0.125 && r.refs.map(refId).join() === 'head|rot|0.375000,hip|rot|0.625000', text(row(r.anim, 'head')));
  check('moveRefs: 元の動きは変わらない・触っていない行は同じ物', text(a.tracks[0].keys) === '0:1,0.25:2,0.5:3' && moveRefs(a, [B('head', 0.25)], 0.1).anim.tracks[1] === a.tracks[1]);
  const wall = moveRefs(a, [B('head', 0.25), B('hip', 0.5)], 5);
  check('moveRefs: 1 つでも端に当たれば全体が止まる（間隔が崩れない）', wall.dt === 0.5 && text(row(wall.anim, 'head')) === '0:1,0.5:3,0.75:2' && text(row(wall.anim, 'hip')) === '1:7', `${wall.dt} ${text(row(wall.anim, 'head'))}`);
  check('moveRefs: 前へも同じ', moveRefs(a, [B('head', 0.25), B('hip', 0.5)], -5).dt === -0.25);
  const hit = moveRefs(a, [B('head', 0.25)], 0.25);
  check('moveRefs: 動いた先に同じ時刻のキーがあれば、動かした方が勝つ', text(row(hit.anim, 'head')) === '0:1,0.5:2' && hit.refs.length === 1, text(row(hit.anim, 'head')));
  check('moveRefs: 格子に合わせない（合わせた量を渡すのは呼ぶ側）', Math.abs(row(moveRefs(a, [B('head', 0.25)], 0.0123).anim, 'head')![1].t - 0.2623) < 1e-12);
  check('moveRefs: 動く量が 0・数でない・在るキーが無い時は、同じ動きのまま', [moveRefs(a, [B('head', 0.25)], 0), moveRefs(a, [B('head', 0.25)], Number.NaN), moveRefs(a, [B('head', 0.3)], 0.1), moveRefs(a, [], 0.1)].every((x) => x.anim === a && x.dt === 0));

  const L: RigAnimation = { ...one(true), tracks: [{ bone: 'head', prop: 'rot', keys: keysOf([0, 1], [0.5, 2], [1, 1]) }], slotTracks: [{ slot: 'mouth', tags: [{ t: 0, tag: 'open' }], z: [{ t: 0, z: 5 }], alpha: keysOf([0, 1], [0.5, 0], [1, 1]) }], events: [{ t: 0, name: 'step' }] };
  const l = moveRefs(L, listRefs(L), 0.25);
  check('moveRefs: 繰り返す動きの 0 と長さの骨・透明度は動かない。差し替え・描く順・合図は 0 のキーも動く', text(row(l.anim, 'head')) === '0:1,0.75:2,1:1' && text(l.anim.slotTracks![0].alpha) === '0:1,0.75:0,1:1' && l.anim.slotTracks![0].tags![0].t === 0.25 && l.anim.slotTracks![0].z![0].t === 0.25 && l.anim.events![0].t === 0.25 && l.dt === 0.25 && valid(l.anim), problems(l.anim));
  const edge = moveRefs(L, [E('step', 0), B('head', 0.5)], 9);
  check('moveRefs: 繰り返す動きは、長さのひとつ手前の格子まで（長さは 0 と同じ所）', Math.abs(row(edge.anim, 'head')![1].t - 23 * G) < 1e-9 && edge.anim.events![0].t < 1 && valid(edge.anim), text(row(edge.anim, 'head')));
  check('moveRefs: 継ぎ目のキーだけを選んでいたら動かない', moveRefs(L, [B('head', 0), B('head', 1)], 0.3).anim === L);

  const d = dice(11);
  let bad = '', moved = 0;
  for (let i = 0; i < 500; i++) {
    const m = randomMotion(d, { grid: true, step: true }), refs = listRefs(m).filter((x) => x.kind === 'bone' && d() < 0.4);
    const got = moveRefs(m, refs, d.int(-20, 20) * G), want = moveKeys(m, refs as unknown as KeyRef[], got.dt);
    if (got.dt) moved++;
    const show = (x: RigAnimation): string => x.tracks.map((tr) => `${tr.bone}.${tr.prop} ${text(tr.keys)} ${tr.keys.map((k) => k.ease ?? '-').join('')}`).sort().join('\n');
    if (show(got.anim) !== show(want)) bad ||= `${i}\n${show(got.anim)}\n--\n${show(want)}`;
  }
  check('moveRefs: 格子の上のキーを格子の分だけ動かすと、moveKeys と同じ結果（でたらめな動き 500 本）', !bad && moved > 200, bad || `動いた ${moved}`);
}

// ---- 伸び縮み ----
{
  const a: RigAnimation = { ...one(false, 2), tracks: [{ bone: 'head', prop: 'rot', keys: keysOf([0.5, 1], [1, 2], [1.25, 3]) }], events: [{ t: 1, name: 'hit' }] };
  const r = scaleRefs(a, listRefs(a), 0.5, 2);
  check('scaleRefs: 中心からの間隔が倍になる（合図も）', text(row(r.anim, 'head')) === '0.5:1,1.5:2,2:3' && r.anim.events![0].t === 1.5 && r.refs.length === 4, text(row(r.anim, 'head')));
  check('scaleRefs: 端に当たる倍率で止まる（間隔の比は保つ）', text(row(scaleRefs(a, listRefs(a), 0.5, 9).anim, 'head')) === '0.5:1,1.5:2,2:3');
  const s = scaleRefs(a, listRefs(a), 1.25, 0.5);
  check('scaleRefs: 後ろを中心に縮める', text(row(s.anim, 'head')) === '0.875:1,1.125:2,1.25:3', text(row(s.anim, 'head')));
  const tiny = scaleRefs(a, listRefs(a), 0.5, -3);
  check(`scaleRefs: ${SCALE_MIN} 倍より縮めない・裏返さない（キーは減らない）`, text(row(tiny.anim, 'head')) === '0.5:1,0.525:2,0.5375:3' && valid(tiny.anim), text(row(tiny.anim, 'head')));
  check('scaleRefs: 1 倍・在るキーが無い時は、同じ動きのまま', scaleRefs(a, listRefs(a), 0.5, 1).anim === a && scaleRefs(a, [B('hip', 0)], 0, 2).anim === a && scaleRefs(a, listRefs(a), 0.5, Number.NaN).anim === a);
  const L: RigAnimation = { ...one(true, 2), tracks: [{ bone: 'head', prop: 'rot', keys: keysOf([0, 1], [0.5, 2], [1, 3], [2, 1]) }] };
  const l = scaleRefs(L, listRefs(L), 0, 3);
  check('scaleRefs: 繰り返す動きの 0 と長さは動かない・ほかは長さの手前で止まる', text(row(l.anim, 'head')) === `0:1,${+(47 * G / 2).toFixed(4)}:2,${+(47 * G).toFixed(4)}:3,2:1` && valid(l.anim), text(row(l.anim, 'head')));
}

// ---- 消す・変わり方 ----
{
  const d = dice(21);
  let bad = '';
  for (let i = 0; i < 400; i++) {
    const m = randomMotion(d, { step: true }), refs = listRefs(m).filter((x) => x.kind === 'bone' && d() < 0.4), ease = d.pick(['in', 'step', 'linear'] as const), curve = d() < 0.3 ? [0.2, 0.4, 0.6, 1.2] as const : null;
    if (JSON.stringify(deleteRefs(m, refs).tracks) !== JSON.stringify(deleteKeys(m, refs as unknown as KeyRef[]).tracks)) bad ||= `消す ${i}`;
    if (JSON.stringify(setEaseRefs(m, refs, ease, curve).tracks) !== JSON.stringify(setEase(m, refs as unknown as KeyRef[], ease, curve).tracks)) bad ||= `変わり方 ${i}`;
  }
  check('deleteRefs・setEaseRefs: 骨は deleteKeys・setEase と同じ結果（でたらめな動き 400 本）', !bad, bad);
  const L: RigAnimation = { ...one(true), tracks: [{ bone: 'head', prop: 'rot', keys: keysOf([0, 1], [0.5, 2], [1, 1]) }], slotTracks: [{ slot: 'mouth', tags: [{ t: 0, tag: 'open' }, { t: 0.5, tag: 'closed' }], z: [{ t: 0.2, z: 5 }], alpha: keysOf([0, 1], [0.25, 0], [0.75, 0.5], [1, 1]) }], events: [{ t: 0.1, name: 'step' }] };
  const x = deleteRefs(L, [S('alpha', 'mouth', 0)]);
  check('deleteRefs: 透明度も、繰り返しの端を消すと継ぎ目の値で打ち直す（骨と同じ決まり）', text(x.slotTracks![0].alpha) === '0:0.25,0.25:0,0.75:0.5,1:0.25' && valid(x), text(x.slotTracks![0].alpha));
  const y = deleteRefs(L, [S('swap', 'mouth', 0.5), S('z', 'mouth', 0.2), E('step', 0.1)]);
  check('deleteRefs: 差し替え・描く順・合図も一度に消す。空になった行は消える・合図は空の列が残る', y.slotTracks![0].tags!.length === 1 && y.slotTracks![0].z === undefined && y.events?.length === 0 && y.tracks === L.tracks && valid(y));
  const all = deleteRefs(L, listRefs(L));
  check('deleteRefs: 全部消す', all.tracks.length === 0 && all.slotTracks === undefined && all.events?.length === 0 && valid(all));
  check('deleteRefs・setEaseRefs: 在るキーが無ければ、同じ動きのまま', deleteRefs(L, [B('hip', 0), S('z', 'mouth', 0.3)]) === L && deleteRefs(L, []) === L && setEaseRefs(L, [E('step', 0.1), S('swap', 'mouth', 0)], 'in') === L);
  const e = setEaseRefs(L, listRefs(L), 'out', [0.1, 0.2, 0.3, 0.4]);
  check('setEaseRefs: 骨と透明度に曲線が付く・補間しない行は変わらない', e.slotTracks![0].alpha!.every((k) => k.curve?.join() === '0.1,0.2,0.3,0.4') && e.tracks[0].keys.every((k) => k.ease === 'out') && e.slotTracks![0].tags === L.slotTracks![0].tags && valid(e));
  check('setEaseRefs: 曲線を渡さなければ、付いていた曲線を消す', setEaseRefs(e, listRefs(e), 'step').slotTracks![0].alpha!.every((k) => k.ease === 'step' && k.curve === undefined));
}

// ---- 端数の付いた長さ・1 行の上限 ----
{
  // 小数 6 桁に丸めた長さ（読み込んだ動き）は、1/24 秒の格子より 1e-6 秒以内だけ長い事がある。その格子は長さ（継ぎ目）と同じ時刻と見なされるので、
  // そこまで動かしたキーが継ぎ目に飲まれて消えていた（12/24 で止まるのが正しい）
  const D = 0.541667, L: RigAnimation = { ...one(true), duration: D, tracks: [{ bone: 'head', prop: 'rot', keys: keysOf([0, 0], [0.25, 40], [D, 0]) }], slotTracks: [{ slot: 'mouth', alpha: keysOf([0, 1], [0.25, 0.5], [D, 1]), tags: [{ t: 0.25, tag: 'open' }] }], events: [{ t: 0.25, name: 'hit' }] };
  const mid = listRefs(L).filter((r) => r.t === 0.25), show = (a: RigAnimation): string => `${text(row(a, 'head'))} ${text(a.slotTracks![0].alpha)} ${a.slotTracks![0].tags![0].t} ${a.events![0].t}`;
  const m = moveRefs(L, mid, 9), s = scaleRefs(L, mid, 0, 9), want = '0:0,0.5:40,0.5417:0 0:1,0.5:0.5,0.5417:1 0.5 0.5';
  check('moveRefs・scaleRefs: 長さが格子より 1e-6 秒以内だけ長い繰り返しの動きでも、右端へ動かしたキーが消えない', show(m.anim) === want && m.dt === 0.25 && m.refs.length === 4 && show(s.anim) === want && s.refs.length === 4 && valid(m.anim) && valid(s.anim), `${show(m.anim)}・${show(s.anim)}`);

  // 継ぎ目（0 と長さ）にキーの無い、上限いっぱいの行。最初か最後のキーを動かす・消すと、両端に打ち直す 2 個で上限を超えて、保存した動きが開けなくなっていた
  const keys = Array.from({ length: MOTION_MAX_KEYS }, (_, i): Key => ({ t: 0.5 + (i * 19) / (MOTION_MAX_KEYS - 1), v: i % (MOTION_MAX_KEYS - 1) ? 0.2 + (i % 7) / 10 : 0.5 }));
  const full: RigAnimation = { ...one(true, 20), tracks: [{ bone: 'head', prop: 'rot', keys }], slotTracks: [{ slot: 'mouth', alpha: keys }] };
  let bad = '';
  for (const [i, dt] of [[0, 5.003], [MOTION_MAX_KEYS - 1, -5.003]] as const) {
    const refs = listRefs(full).filter((r) => r.t === keys[i].t), rest = keys.filter((_, j) => j !== i);
    for (const [name, a] of [['動かす', moveRefs(full, refs, dt).anim], ['伸ばす', scaleRefs(full, refs, i ? 20 : 0, i ? 9 : 7).anim], ['消す', deleteRefs(full, refs)]] as const) {
      const most = Math.max(row(a, 'head')!.length, a.slotTracks![0].alpha!.length);
      let open = '';
      try { motionFromJson(motionToJson(a)); } catch (e) { open = (e as Error).message; }
      if (refs.length !== 2 || a === full || most > MOTION_MAX_KEYS || !valid(a) || open) bad ||= `${i} 番目を${name}: ${most} 個 ${problems(a)} ${open}`;
      // 足さずに閉じるので、残ったキーの時刻はそのまま・値も両端のほかはそのまま
      if (name === '消す' && !row(a, 'head')!.every((k, j, l) => k.t === rest[j].t && (j === 0 || j === l.length - 1 ? k.v === 0.5 : k === rest[j]))) bad ||= `${i} 番目を消した後のキーが違う`;
    }
  }
  check(`1 行 ${MOTION_MAX_KEYS} 個の行で、最初と最後のキーを動かす・伸ばす・消すの後も、上限の中（保存して開ける）`, !bad, bad);
}

// ---- 絵の行 ----
{
  const a = setSwap(one(false), 'mouth', 0.51, { shape: 'i', level: 0.3 });
  const k = a.slotTracks![0].tags![0];
  check('setSwap: 時刻は吸着・口の形を入れると開きの印が付く', k.t === 0.5 && k.shape === 'i' && k.tag === 'open' && k.level === 0.3, JSON.stringify(k));
  check('setSwap: 閉じた口（n）は closed', setSwap(a, 'mouth', 0.75, { shape: 'n' }).slotTracks![0].tags![1].tag === 'closed');
  check('setSwap: 同じ時刻は上書き', slotKeys<SwapKey>(setSwap(a, 'mouth', 0.5, { tag: 'closed' }), 'swap', 'mouth').map((x) => `${x.t}${x.tag}${x.shape ?? ''}`).join() === '0.5closed');
  check('setSwap: 直前と同じ中身のキーは作らない（同じ動きのまま）', setSwap(a, 'mouth', 0.75, { shape: 'i', tag: 'open', level: 0.3 }) === a);
  const b = setSwap(a, 'mouth', 0.75, { pick: '笑い' });
  check('setSwap: 直前と同じ中身に戻すと、その時刻のキーが消える', JSON.stringify(setSwap(b, 'mouth', 0.75, { shape: 'i', level: 0.3 }).slotTracks) === JSON.stringify(a.slotTracks));
  check('setSwap: 次のキーは変わらない・元も変わらない', setSwap(b, 'mouth', 0.5, { pick: '笑い' }).slotTracks![0].tags!.length === 2 && b.slotTracks![0].tags!.length === 2 && a.slotTracks![0].tags!.length === 1);
  check('setSwap: 空の行の最初の 1 個は「そのまま」でも作る', slotKeys(setSwap(one(false), 'eyeL', 0, {}), 'swap', 'eyeL').length === 1);
  check('setSwap: 口の形は口だけ・開き具合は 0〜1・名前は 40 字・出さない（null）', JSON.stringify(setSwap(one(false), 'eyeL', 0, { shape: 'a', tag: 'closed', level: 9 }).slotTracks![0].tags) === '[{"t":0,"tag":"closed","level":1}]'
    && setSwap(one(false), '@剣', 0, { pick: 'あ'.repeat(60) }).slotTracks![0].tags![0].pick!.length === 40 && setSwap(one(false), 'mouth', 0, { pick: null }).slotTracks![0].tags![0].pick === null);
  check('setSwap・setZ: 繰り返す動きの長さの時刻は 0 に打つ', setSwap(one(true), 'mouth', 1, { tag: 'open' }).slotTracks![0].tags![0].t === 0 && setZ(one(true), 'mouth', 1, 3).slotTracks![0].z![0].t === 0);
  check('知らないスロット・数でない値は、同じ動きのまま', (() => { const m = one(false); return setSwap(m, 'nope', 0, { tag: 'open' }) === m && setAlpha(m, 'nope', 0, 1) === m && setAlpha(m, 'mouth', 0, Number.NaN) === m && setZ(m, 'mouth', 0, Number.POSITIVE_INFINITY) === m; })());

  const al = setAlpha(setAlpha(one(true), 'mouth', 0.5, 0.25), 'mouth', 0, 2);
  check('setAlpha: 0〜1 に収める・繰り返す動きは最初と最後をそろえる', text(al.slotTracks![0].alpha) === '0:1,0.5:0.25,1:1' && valid(al), text(al.slotTracks![0].alpha));
  check('setAlpha: 長さに打っても両端がそろう', text(setAlpha(al, 'mouth', 1, 0.5).slotTracks![0].alpha) === '0:0.5,0.5:0.25,1:0.5');
  check('setAlpha: 同じ値なら同じ動きのまま', setAlpha(al, 'mouth', 0.5, 0.25) === al);
  const z = setZ(setZ(one(false), 'handR', 0.5, 999), 'handR', 0, -999);
  check(`setZ: -${Z_LIMIT}〜${Z_LIMIT} に収める・同じ値なら同じ動きのまま`, z.slotTracks![0].z!.map((x) => `${x.t}:${x.z}`).join() === `0:${-Z_LIMIT},0.5:${Z_LIMIT}` && setZ(z, 'handR', 0, -Z_LIMIT) === z && Z_LIMIT >= 400 /* 組み込みの動きが 400 まで使う */);

  const s = setSwap(setSwap(one(true), 'mouth', 0.25, { shape: 'a' }), 'mouth', 0.75, { shape: 'n' });
  check('swapAt: 効いているキー（まだ無ければ null・繰り返す動きは輪の中の時刻）', swapAt(s, 'mouth', 0.1) === null && swapAt(s, 'mouth', 0.25)?.shape === 'a' && swapAt(s, 'mouth', 0.7)?.shape === 'a' && swapAt(s, 'mouth', 0.99)?.shape === 'n' && swapAt(s, 'mouth', 1.3)?.shape === 'a' && swapAt(s, 'mouth', 1) === null && swapAt(s, 'eyeL', 0.5) === null);
  check('swapLabel', [{ shape: 'a' }, { shape: 'i', level: 0.3 }, { shape: 'n', level: 0.1 }, { tag: 'closed' }, { tag: 'open' }, { pick: '笑い目', shape: 'a' }, { pick: null }, {}, { tag: null }].map((w) => swapLabel(w as SwapKey)).join() === 'あ,い（小）,閉じ,閉じ,開き,笑い目,出さない,そのまま,そのまま');
  const twice: RigAnimation = { ...one(false), slotTracks: [{ slot: 'mouth', tags: [{ t: 0, tag: 'open' }, { t: 0.6, tag: null }] }, { slot: 'mouth', tags: [{ t: 0.5, tag: 'closed' }] }] };
  check('同じスロットの行が 2 本ある動き: 直すと 1 本にまとまり、出る絵は同じ。何もしなければ同じ物のまま', closeRows(twice, openRows(twice)) === twice && setZ(twice, 'mouth', 0, 1).slotTracks!.length === 1 && slotKeys<SwapKey>(twice, 'swap', 'mouth').map((x) => `${x.t}${x.tag}`).join() === '0open,0.5closed');
}

// ---- 合図 ----
{
  const seed = [{ t: 0.7, name: 'step' }, { t: 0.2, name: 'step' }];
  const a = addEvent(one(false), 0.51, ' hit\n', seed);
  check('addEvent: 自分の合図が無い動きは、自動の合図を写してから足す（時刻は吸着・名前は整える）', a.events!.map((e) => `${e.t}${e.name}`).join() === '0.2step,0.5hit,0.7step', JSON.stringify(a.events));
  check('addEvent: 自分の合図があれば（空でも）、写さない', addEvent({ ...one(false), events: [] }, 0, 'hit', seed).events!.length === 1);
  check('addEvent: 同じ時刻の同じ名前は足さない・別の名前は足す・空の名前は何もしない', addEvent(a, 0.5, 'hit') === a && addEvent(a, 0.5, 'land').events!.length === 4 && addEvent(a, 0.1, ' \n') === a);
  check('addEvent: 繰り返す動きの長さの時刻は 0', addEvent(one(true), 1, 'step').events![0].t === 0);
  let full = one(false, 20);
  for (let i = 0; i < EVENT_MAX + 5; i++) full = addEvent(full, i / 12, 'step');
  check(`addEvent: ${EVENT_MAX} 個まで`, full.events!.length === EVENT_MAX && valid(full));
  check('ownEvents: 写すだけ（もうあれば同じ物・長さの外は落とす・繰り返す動きの終わりは 0）', ownEvents(a, seed) === a && ownEvents(one(true), [{ t: 1, name: 'step' }, { t: 3, name: 'x' }]).events!.map((e) => `${e.t}${e.name}`).join() === '0step');
  check('renameEvent: 名前だけ変わる・同じ時刻に同じ名前ができたら 1 つに・無い物と空の名前は同じ動きのまま', renameEvent(a, E('hit', 0.5), 'land').events![1].name === 'land' && renameEvent(addEvent(a, 0.5, 'land'), E('hit', 0.5), 'land').events!.length === 3 && renameEvent(a, E('hit', 0.6), 'x') === a && renameEvent(a, E('hit', 0.5), ' ') === a);
  check('removeEvents: 消しても空の列が残る（自動の合図に戻らない）', removeEvents(a, listRefs(a) as EventRef[]).events!.length === 0 && removeEvents(a, [E('no', 0)]) === a);
  check('cleanEventName: 制御文字と前後の空白を落とし 40 字まで', cleanEventName('\u0007 あ\nい ') === 'あい' && cleanEventName('x'.repeat(99)).length === 40);
  check('EVENT_CHOICES: 足音・着地・当たり・声・効果', EVENT_CHOICES.map((c) => `${c.name}${c.label}`).join() === 'step足音,land着地,hit当たり,voice声,effect効果');
}

// ---- でたらめな操作の列 ----
{
  const d = dice(31);
  let bad = '', ops = 0;
  const some = (a: RigAnimation, p: number): AnyRef[] => listRefs(a).filter(() => d() < p);
  for (let i = 0; i < 700 && !bad; i++) {
    let a = randomMotion(d, { step: true, grid: d() < 0.5 });
    if (!valid(a)) { bad = `作った動きがだめ ${problems(a)}`; break; }
    for (let j = 0; j < 8 && !bad; j++) {
      const before = JSON.stringify(a), n = d.int(0, 10), refs = some(a, d.pick([0.1, 0.5, 1]));
      let next = a, out: readonly AnyRef[] = [];
      if (n === 0) ({ anim: next, refs: out } = moveRefs(a, refs, d() * 2 - 1));
      else if (n === 1) ({ anim: next, refs: out } = scaleRefs(a, refs, d() * a.duration, d() * 3));
      else if (n === 2) next = deleteRefs(a, refs);
      else if (n === 3) next = setEaseRefs(a, refs, d.pick(['in', 'step'] as const), d() < 0.5 ? [d(), d() * 3 - 1, d(), d() * 3 - 1] : null);
      else if (n === 4) next = shiftMotion(a, d() * 4 - 2);
      else if (n === 5) next = mirrorMotion(a);
      else if (n === 6) { const clip = copyRefs(a, refs), r = clip && pasteClip(a, clip, d() * a.duration * 1.2, { mirror: d() < 0.5 }); if (r && typeof r !== 'string') ({ anim: next, refs: out } = r); }
      else if (n === 7) next = setSwap(a, d.pick(['mouth', '@剣']), d() * a.duration, d.pick([{ tag: 'open' }, { pick: null }, {}, { shape: 'u' }] as const));
      else if (n === 8) next = setAlpha(a, 'mouth', d() * a.duration, d());
      else if (n === 9) next = setZ(a, 'handR', d() * a.duration, d.int(-300, 300));
      else next = addEvent(a, d() * a.duration, 'step');
      ops++;
      if (JSON.stringify(a) !== before) bad = `${i}/${j}: 操作 ${n} が元の動きを書き換えた`;
      else if (!valid(next)) bad = `${i}/${j}: 操作 ${n} の後 ${problems(next)}`;
      else if (!out.every((r) => refExists(next, r)) || new Set(out.map(refId)).size !== out.length) bad = `${i}/${j}: 操作 ${n} の返した指し方が在るキーと合わない`;
      a = next;
    }
  }
  check('どの操作を続けても validateAnimation が空・元の動きを書き換えない・返した指し方は在るキーを指す', !bad, bad || `${ops} 回`);
}

// ---- 速さ ----
{
  const wide: RigAnimation = { ...one(true, 20), tracks: HUMANOID_BONES.slice(0, 20).map((b, j) => ({ bone: b.id, prop: 'rot' as const, keys: Array.from({ length: 100 }, (_, i): Key => ({ t: (i * 20) / 99, v: i % 99 ? Math.sin(i / 5 + j) * 20 : 0 })) })) };
  const long: RigAnimation = { ...one(true, 20), tracks: [{ bone: 'head', prop: 'rot', keys: Array.from({ length: MOTION_MAX_KEYS }, (_, i): Key => ({ t: (i * 20) / (MOTION_MAX_KEYS - 1), v: i % (MOTION_MAX_KEYS - 1) ? Math.sin(i / 9) * 10 : 0 })) }] };
  for (const [name, a] of [['20 行 × 100 個', wide], ['1 行 2,000 個', long]] as const) {
    const refs = listRefs(a), list = median(() => listRefs(a), 40, 10), move = median(() => moveRefs(a, refs, 0.05), 40, 10);
    check(`速さ: 2,000 キー（${name}）で listRefs・moveRefs が 5 ms 以内`, refs.length === 2000 && list <= 5 && move <= 5, `listRefs ${list.toFixed(2)} ms・moveRefs ${move.toFixed(2)} ms（真ん中の値）`);
  }
  check('速さを測った動きの結果も正しい', validateAnimation(moveRefs(wide, listRefs(wide), 0.05).anim).length === 0 && moveRefs(long, listRefs(long), 0.005).refs.length === MOTION_MAX_KEYS);
}

done();
