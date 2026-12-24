// Run with: node --experimental-strip-types --no-warnings tests/rig-keys.test.ts
// KEYS: キー編集の純粋な関数（motion-edit.ts）とポーズ集（presets/poses.ts）の試験。
import { sampleAnimation, sampleKeys, validateAnimation } from '../src/rig/anim.ts';
import { moveRefs } from '../src/rig/key-ops.ts';
import {
  applyPoseAt, clampMoveDt, closeLoop, deleteKeys, duplicateMotion, keepStart, keyTimes, lastGridOf, motionFromJson, motionFromUnknown, motionToJson, moveKeys, newMotion, setDuration, setEase, setKeysAt, snapMotionTime,
  MOTION_MAX_KEYS, SIMPLIFY_TOL, simplifyMotion,
} from '../src/rig/motion-edit.ts';
import { mirrorPose } from '../src/rig/pose-edit.ts';
import { setAlpha, setSwap, setZ } from '../src/rig/slot-keys.ts';
import { KEY_SNAP, MOTION_MAX_SECONDS, MOTION_MIN_SECONDS } from '../src/rig/pose-types.ts';
import { POSE_LIBRARY } from '../src/rig/presets/poses.ts';
import { PRESET_ANIMATIONS } from '../src/rig/presets/index.ts';
import { HUMANOID_BONES, HUMANOID_SLOTS, REST_BONE, RIG_NAME_MAX, RigError } from '../src/rig/types.ts';
import type { BoneProp, FramePose, Key, RigAnimation } from '../src/rig/types.ts';

let passes = 0;
let failures = 0;
function check(name: string, ok: boolean, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
  if (ok) passes++; else failures++;
}
const valid = (a: RigAnimation): boolean => validateAnimation(a).length === 0;
const detail = (a: RigAnimation): string => validateAnimation(a).join(' / ');
const P = (rots: Record<string, number>, root?: { tx?: number; ty?: number }): FramePose => {
  const bones: FramePose['bones'] = {};
  for (const [k, v] of Object.entries(rots)) bones[k] = { ...REST_BONE, rot: v };
  if (root) bones.root = { ...REST_BONE, ...root };
  return { bones, slots: {} };
};
const track = (a: RigAnimation, bone: string, prop: string) => a.tracks.find((t) => t.bone === bone && t.prop === prop);
const vals = (a: RigAnimation, bone: string, prop = 'rot'): string => (track(a, bone, prop)?.keys ?? []).map((k) => `${+k.t.toFixed(4)}:${k.v}`).join(',');
const throws = (f: () => unknown): string => { try { f(); return 'ok'; } catch (e) { return e instanceof RigError ? e.code : 'other'; } };
const canon = (v: unknown): unknown => (Array.isArray(v) ? v.map(canon) : v !== null && typeof v === 'object'
  ? Object.fromEntries(Object.entries(v as Record<string, unknown>).filter(([, x]) => x !== undefined).sort(([x], [y]) => (x < y ? -1 : 1)).map(([k, x]) => [k, canon(x)])) : v);
/** キーの順序に依らず中身が同じか。 */
const deepSame = (a: unknown, b: unknown): boolean => JSON.stringify(canon(a)) === JSON.stringify(canon(b));

// ---- newMotion ----
const m0 = newMotion('front', { name: '手を振る', duration: 1, loop: false });
check('newMotion: id は user- + 16 進 8 桁・builtin false・views・tracks 空', /^user-[0-9a-f]{8}$/.test(m0.id) && !m0.builtin && m0.views.join() === 'front' && m0.tracks.length === 0 && m0.family === 'humanoid' && valid(m0), detail(m0));
check('newMotion: id を渡せばそれ・長さは範囲に収める', newMotion('side', { name: 'a', duration: 99, loop: true, id: 'user-xx' }).id === 'user-xx'
  && newMotion('side', { name: 'a', duration: 99, loop: true }).duration === MOTION_MAX_SECONDS && newMotion('side', { name: 'a', duration: 0, loop: true }).duration === MOTION_MIN_SECONDS);
check('newMotion: 名前は RIG_NAME_MAX で切る・空なら既定', newMotion('front', { name: 'あ'.repeat(100), duration: 1, loop: false }).name.length === RIG_NAME_MAX && newMotion('front', { name: '  ', duration: 1, loop: false }).name.length > 0);
check('newMotion: id が毎回違う', newMotion('front', { name: 'a', duration: 1, loop: false }).id !== m0.id);

// ---- setKeysAt ----
const a1 = setKeysAt(m0, 0.3, P({ armUpperL: 30, head: 5 }), ['armUpperL', 'head', 'armUpperR']);
check('setKeysAt: 0.3 秒は 7/24 に吸着', track(a1, 'armUpperL', 'rot')!.keys[0].t === 7 / 24, String(track(a1, 'armUpperL', 'rot')!.keys[0].t));
check('setKeysAt: 値は pose から・pose に無い骨は 0・トラックが作られる', vals(a1, 'armUpperL') === `${+(7 / 24).toFixed(4)}:30` && track(a1, 'armUpperR', 'rot')!.keys[0].v === 0 && a1.tracks.length === 3 && valid(a1), detail(a1));
check('setKeysAt: 元を書き換えない', m0.tracks.length === 0);
check('setKeysAt: root 以外は rot だけ・root は tx・ty も', a1.tracks.every((t) => t.prop === 'rot') && setKeysAt(m0, 0, P({}, { tx: 0.1, ty: -0.2 }), ['root']).tracks.map((t) => t.prop).sort().join() === 'rot,tx,ty');
const a2 = setKeysAt(a1, 0.3, P({ armUpperL: 50 }), ['armUpperL']);
check('setKeysAt: 同じ時刻は上書き（キーの数は同じ）', track(a2, 'armUpperL', 'rot')!.keys.length === 1 && track(a2, 'armUpperL', 'rot')!.keys[0].v === 50 && valid(a2));
const a3 = setKeysAt(setKeysAt(setEase(a2, [{ bone: 'armUpperL', prop: 'rot', t: 7 / 24 }], 'out'), 0.7, P({ armUpperL: 10 }), ['armUpperL']), 0, P({ armUpperL: 1 }), ['armUpperL']);
check('setKeysAt: 新しいキーの ease は直前のキーの物・先頭は省略', track(a3, 'armUpperL', 'rot')!.keys.map((k) => k.ease ?? '-').join() === '-,out,out', track(a3, 'armUpperL', 'rot')!.keys.map((k) => k.ease ?? '-').join());
check('setKeysAt: 上書きは元の ease を保つ', track(setKeysAt(a3, 0.3, P({ armUpperL: 9 }), ['armUpperL']), 'armUpperL', 'rot')!.keys[1].ease === 'out');
check('setKeysAt: 長さの外は 0〜長さに収める・昇順', valid(setKeysAt(a3, 99, P({ head: 1 }), ['head'])) && track(setKeysAt(a3, 99, P({ head: 1 }), ['head']), 'head', 'rot')!.keys.at(-1)!.t === 1 && track(setKeysAt(a3, -5, P({ head: 1 }), ['head']), 'head', 'rot')!.keys[0].t === 0);
check('setKeysAt: 知らない骨は無視', setKeysAt(m0, 0.5, P({}), ['nope']).tracks.length === 0);
check('setKeysAt: 長さが 24 分の 1 の倍数でなくても長さの中', (() => { const d = newMotion('front', { name: 'x', duration: 0.9, loop: false }); const r = setKeysAt(d, 0.87, P({ head: 3 }), ['head']); const r2 = setKeysAt(d, 0.9, P({ head: 3 }), ['head']); return valid(r) && valid(r2) && track(r, 'head', 'rot')!.keys[0].t === 0.875 && track(r2, 'head', 'rot')!.keys[0].t === 0.9; })());

// ---- loop ----
const L0 = newMotion('front', { name: '待ち', duration: 1, loop: true });
const l1 = setKeysAt(L0, 0, P({ head: 4 }), ['head']);
check('loop: 0 に打つと長さにも同じ値', vals(l1, 'head') === '0:4,1:4' && valid(l1), vals(l1, 'head'));
const l2 = setKeysAt(l1, 1, P({ head: 9 }), ['head']);
check('loop: 長さに打つと 0 にも同じ値', vals(l2, 'head') === '0:9,1:9' && valid(l2), vals(l2, 'head'));
const l3 = setKeysAt(l2, 0.5, P({ head: -3 }), ['head']);
check('loop: 間に打っても両端はそのまま・有効', vals(l3, 'head') === `0:9,0.5:-3,1:9` && valid(l3), vals(l3, 'head'));
const l4 = setKeysAt(L0, 0.5, P({ chest: 2 }), ['chest']);
check('loop: 新しいトラックの 1 キーは有効', track(l4, 'chest', 'rot')!.keys.length === 1 && valid(l4));
const l5 = setKeysAt(l4, 0.25, P({ chest: 6 }), ['chest']);
check('loop: 1 キーのトラックに打つと両端に足して閉じる', vals(l5, 'chest') === '0:2,0.25:6,0.5:2,1:2' && valid(l5), vals(l5, 'chest'));
const l6 = setKeysAt(l4, 0.75, P({ chest: 6 }), ['chest']);
check('loop: 後ろに打っても閉じる', vals(l6, 'chest') === '0:2,0.5:2,0.75:6,1:2' && valid(l6), vals(l6, 'chest'));
const l7 = setKeysAt(setKeysAt(L0, 0, P({}, { tx: 0.1 }), ['root']), 1, P({}, { tx: 0.3, ty: 0.2 }), ['root']);
check('loop: root の tx・ty も両端をそろえる', vals(l7, 'root', 'tx') === '0:0.3,1:0.3' && vals(l7, 'root', 'ty') === '0:0.2,1:0.2' && valid(l7), detail(l7));
// deleteKeys
const l3b = setKeysAt(l3, 0.25, P({ head: 5 }), ['head']);
const d1 = deleteKeys(l3b, [{ bone: 'head', prop: 'rot', t: 0 }]);
check('loop の両端: 間にキーが 2 つ以上あれば両端を消し、継ぎ目の値（最後 → 最初の線形）で打ち直す', valid(d1) && vals(d1, 'head') === '0:2.333333333333333,0.25:5,0.5:-3,1:2.333333333333333', vals(d1, 'head'));
const d1b = deleteKeys(l3, [{ bone: 'head', prop: 'rot', t: 0 }]);
check('loop の両端: 間のキーが 1 つなら、その値で両端を打ち直す', valid(d1b) && vals(d1b, 'head') === '0:-3,0.5:-3,1:-3', vals(d1b, 'head'));
const d2 = deleteKeys(deleteKeys(l3, [{ bone: 'head', prop: 'rot', t: 0.5 }]), [{ bone: 'head', prop: 'rot', t: 1 }]);
check('loop の両端: 片方を消すともう片方も消え、空のトラックは消える', track(d2, 'head', 'rot') === undefined && valid(d2), JSON.stringify(d2.tracks));
const d3 = deleteKeys(l1, [{ bone: 'head', prop: 'rot', t: 1 }]);
check('loop の両端: 長さの方を消しても 0 も消える', d3.tracks.length === 0);
// moveKeys
const mk = setKeysAt(setKeysAt(setKeysAt(m0, 0, P({ head: 1 }), ['head']), 0.5, P({ head: 2 }), ['head']), 1, P({ head: 3 }), ['head']);
const mv = moveKeys(mk, [{ bone: 'head', prop: 'rot', t: 0.5 }], 0.2);
check('moveKeys: dt ずらして吸着（0.5 + 0.2 → 17/24 ≒ 0.7083）', valid(mv) && vals(mv, 'head') === `0:1,${+(17 / 24).toFixed(4)}:2,1:3`, vals(mv, 'head'));
const mv2 = moveKeys(mk, [{ bone: 'head', prop: 'rot', t: 0.5 }], 9);
check('moveKeys: 長さを超えると端に収め、行き先の同じ時刻のキーは動かした方が勝つ', vals(mv2, 'head') === '0:1,1:2' && valid(mv2), vals(mv2, 'head'));
check('moveKeys: 負へも 0 に収まる', vals(moveKeys(mk, [{ bone: 'head', prop: 'rot', t: 0.5 }], -9), 'head') === '0:2,1:3');
check('moveKeys: 元を書き換えない', vals(mk, 'head') === '0:1,0.5:2,1:3');
const lm = moveKeys(l3, [{ bone: 'head', prop: 'rot', t: 0 }, { bone: 'head', prop: 'rot', t: 1 }], 0.3);
check('moveKeys: loop の 0 と長さのキーは動かさない', vals(lm, 'head') === vals(l3, 'head') && valid(lm));
const lm2 = moveKeys(l3, [{ bone: 'head', prop: 'rot', t: 0.5 }], 5);
check('moveKeys: loop の間のキーは端（0・長さ）には行かない', valid(lm2) && track(lm2, 'head', 'rot')!.keys.length === 3 && track(lm2, 'head', 'rot')!.keys[1].t < 1 && track(lm2, 'head', 'rot')!.keys[1].t > 0, vals(lm2, 'head'));
check('moveKeys: 無い参照・NaN は何もしない', deepSame(moveKeys(mk, [{ bone: 'head', prop: 'rot', t: 0.3 }], 0.1), mk) && deepSame(moveKeys(mk, [{ bone: 'head', prop: 'rot', t: 0.5 }], NaN), mk));
// deleteKeys / setEase
const dk = deleteKeys(mk, [{ bone: 'head', prop: 'rot', t: 0.5 }, { bone: 'nope', prop: 'rot', t: 0 }]);
check('deleteKeys: 消す・知らない参照は無視', vals(dk, 'head') === '0:1,1:3' && valid(dk));
check('deleteKeys: 空のトラックは消える', deleteKeys(setKeysAt(m0, 0.5, P({ head: 1 }), ['head']), [{ bone: 'head', prop: 'rot', t: 0.5 }]).tracks.length === 0);
const se = setEase(mk, [{ bone: 'head', prop: 'rot', t: 0.5 }, { bone: 'head', prop: 'rot', t: 1 }], 'step');
check('setEase: 指したキーだけ変わる', track(se, 'head', 'rot')!.keys.map((k) => k.ease ?? '-').join() === '-,step,step' && valid(se) && track(mk, 'head', 'rot')!.keys.every((k) => k.ease === undefined));
check('keyTimes: 昇順・同じ時刻は 1 つ・bones で絞れる', (() => {
  const a = setKeysAt(setKeysAt(mk, 0.5, P({ chest: 1 }), ['chest']), 0.25, P({ armUpperL: 1 }), ['armUpperL']);
  return keyTimes(a).join() === '0,0.25,0.5,1' && keyTimes(a, ['chest']).join() === '0.5' && keyTimes(a, ['armUpperL']).join() === '0.25' && keyTimes(m0).length === 0;
})());

// ---- setDuration ----
const sd = setKeysAt(setKeysAt(m0, 0, P({ head: 0 }), ['head']), 1, P({ head: 10 }), ['head']);
const sc = setDuration(sd, 2, 'scale');
check('setDuration scale: 時刻が比で伸びる', sc.duration === 2 && vals(sc, 'head') === '0:0,2:10' && valid(sc), vals(sc, 'head'));
const sc2 = setDuration(sd, 0.5, 'scale');
check('setDuration scale: 縮む', sc2.duration === 0.5 && vals(sc2, 'head') === '0:0,0.5:10' && valid(sc2));
const tr = setDuration(sd, 0.5, 'trim');
check('setDuration trim: 外のキーを消して端に今の値（sampleKeys）', tr.duration === 0.5 && valid(tr) && Math.abs(track(tr, 'head', 'rot')!.keys.at(-1)!.v - sampleKeys(sd.tracks[0].keys, 0.5)) < 1e-9 && track(tr, 'head', 'rot')!.keys.at(-1)!.t === 0.5, vals(tr, 'head'));
check('setDuration trim: 伸ばしてもキーはそのまま', (() => { const e = setDuration(sd, 3, 'trim'); return e.duration === 3 && vals(e, 'head') === '0:0,1:10' && valid(e); })());
check('setDuration: 範囲に収める', setDuration(sd, 999, 'scale').duration === MOTION_MAX_SECONDS && setDuration(sd, 0.01, 'trim').duration === MOTION_MIN_SECONDS && valid(setDuration(sd, 0.01, 'trim')));
check('setDuration trim: 全部外に出たトラックも端のキーが残る', (() => { const x = setDuration(setKeysAt(newMotion('front', { name: 'x', duration: 2, loop: false }), 1.5, P({ head: 7 }), ['head']), 1, 'trim'); return valid(x) && vals(x, 'head') === '1:7'; })());
const ltr = setDuration(l3, 0.5, 'trim');
check('setDuration: loop は trim でも scale でも閉じたまま', valid(ltr) && valid(setDuration(l3, 3, 'scale')) && valid(setDuration(l3, 3, 'trim')) && valid(setDuration(l3, 0.4, 'trim')), detail(ltr));
check('setDuration: slotTracks も一緒に伸び縮み・trim', (() => {
  const s: RigAnimation = { ...sd, slotTracks: [{ slot: 'head', alpha: [{ t: 0, v: 1 }, { t: 1, v: 0 }], tags: [{ t: 0.5, tag: 'closed' }], z: [{ t: 0.25, z: 5 }] }] };
  const a = setDuration(s, 2, 'scale'), b = setDuration(s, 0.5, 'trim');
  return valid(a) && valid(b) && a.slotTracks![0].tags![0].t === 1 && a.slotTracks![0].z![0].t === 0.5 && b.slotTracks![0].tags![0].t === 0.5 && b.slotTracks![0].alpha!.at(-1)!.t === 0.5;
})());

// ---- duplicateMotion（組み込みの全部で）----
{
  let ok = 0, total = 0, badIds = 0, bad = '';
  const ids = new Set<string>();
  for (const src of PRESET_ANIMATIONS) {
    total++;
    const cp = duplicateMotion(src);
    let same = cp.id !== src.id && !cp.builtin && cp.baseId === src.id && /^user-/.test(cp.id) && cp.name === `${src.name}（コピー）` && cp.duration === src.duration && cp.loop === src.loop && valid(cp) && cp.ground === src.ground;
    for (let i = 0; same && i < 20; i++) same = deepSame(sampleAnimation(cp, (src.duration * i) / 19), sampleAnimation(src, (src.duration * i) / 19));
    if (same) ok++; else bad += ' ' + src.id;
    if (ids.has(cp.id)) badIds++;
    ids.add(cp.id);
    // 深い複製: 元の中身と共有しない
    if (cp.tracks.some((t, i) => t === src.tracks[i] || t.keys === src.tracks[i].keys)) badIds++;
  }
  check(`duplicateMotion: 組み込み ${total} 種すべてで 20 時刻の sampleAnimation が一致・id が違う・builtin false・baseId`, ok === total && badIds === 0, bad);
  const own = duplicateMotion(PRESET_ANIMATIONS[1], { name: 'mine', id: 'user-aaaaaaaa' });
  check('duplicateMotion: 名前と id を渡せる・自分の動きの複製は元の baseId を引き継ぐ', own.name === 'mine' && own.id === 'user-aaaaaaaa' && duplicateMotion(own).baseId === PRESET_ANIMATIONS[1].id);
  check('duplicateMotion: 長い名前でも（コピー）が残り RIG_NAME_MAX 以内', (() => { const c = duplicateMotion({ ...PRESET_ANIMATIONS[0], name: 'あ'.repeat(40) }); return c.name.length <= RIG_NAME_MAX && c.name.endsWith('（コピー）'); })());
}

// ---- JSON の往復・壊れた入力 ----
{
  const src = setEase(setKeysAt(setKeysAt(m0, 0.2, P({ armUpperL: 40, head: 3 }), ['armUpperL', 'head']), 0.8, P({ armUpperL: -20 }), ['armUpperL']), [{ bone: 'armUpperL', prop: 'rot', t: 0.8 }], 'in');
  const json = motionToJson(src);
  const parsed = JSON.parse(json);
  check('motionToJson: format・version・animation', parsed.format === 'assetmaker-motion' && parsed.version === 1 && parsed.animation.id === src.id);
  const back = motionFromUnknown(parsed);
  check('往復: motionToJson → motionFromUnknown が一致', deepSame(back, src), JSON.stringify(back).slice(0, 120));
  check('往復: animation そのものも読める', deepSame(motionFromUnknown(parsed.animation), src));
  const lp = motionFromUnknown(JSON.parse(motionToJson(l3)));
  check('往復: loop の動きも一致', deepSame(lp, l3) && valid(lp));
  const dup = duplicateMotion(PRESET_ANIMATIONS.find((a) => a.id === 'walk')!);
  check('往復: 組み込みの複製（slotTracks・ground あり）も一致', deepSame(motionFromUnknown(JSON.parse(motionToJson(dup))), dup));

  const mk2 = (patch: (a: any) => void): unknown => { const a = JSON.parse(JSON.stringify(src)); patch(a); return a; };
  check('壊れた入力: builtin true は false に直す', motionFromUnknown(mk2((a) => { a.builtin = true; })).builtin === false);
  check('壊れた入力: id が user- でなければ振り直す', (() => { const r = motionFromUnknown(mk2((a) => { a.id = 'walk'; })); return /^user-[0-9a-f]{8}$/.test(r.id); })());
  check('壊れた入力: 知らない骨のトラックは落とす', (() => { const r = motionFromUnknown(mk2((a) => { a.tracks.push({ bone: 'tentacle', prop: 'rot', keys: [{ t: 0, v: 1 }] }); })); return r.tracks.length === src.tracks.length && valid(r); })());
  check('壊れた入力: 知らない項目・同じトラックの重複は落とす', (() => { const r = motionFromUnknown(mk2((a) => { a.tracks.push({ bone: 'head', prop: 'zz', keys: [{ t: 0, v: 1 }] }, { ...a.tracks[0] }); })); return r.tracks.length === src.tracks.length; })());
  check('壊れた入力: NaN・文字・null のキーは落とす（JSON の null も）', (() => {
    const r = motionFromUnknown(mk2((a) => { a.tracks[0].keys.push({ t: 0.9, v: null }, { t: 'x', v: 1 }, { t: 0.95, v: Number.NaN }, 5, null); }));
    return deepSame(r, src);
  })());
  check('壊れた入力: 時刻が長さの外・負のキーは落とす', (() => { const r = motionFromUnknown(mk2((a) => { a.tracks[0].keys.push({ t: 5, v: 1 }, { t: -1, v: 1 }); })); return deepSame(r, src); })());
  check('壊れた入力: 順不同・重複した時刻は整える', (() => {
    const r = motionFromUnknown({ ...JSON.parse(JSON.stringify(src)), tracks: [{ bone: 'head', prop: 'rot', keys: [{ t: 0.8, v: 1 }, { t: 0.2, v: 2 }, { t: 0.2, v: 3 }] }] });
    return valid(r) && vals(r, 'head') === '0.2:3,0.8:1';
  })());
  check('壊れた入力: 知らない ease は外す', (() => { const r = motionFromUnknown(mk2((a) => { a.tracks[0].keys[0].ease = 'bounce'; })); return r.tracks[0].keys[0].ease === undefined && valid(r); })());
  check('壊れた入力: 倍率が 0 以下のキーは落とす', (() => {
    const r = motionFromUnknown(mk2((a) => { a.tracks.push({ bone: 'head', prop: 'sx', keys: [{ t: 0, v: 0 }, { t: 0.5, v: 1.2 }] }); }));
    return vals(r, 'head', 'sx') === '0.5:1.2' && valid(r);
  })());
  check('壊れた入力: 長さが範囲外なら収める（外のキーは落ちる）', (() => { const r = motionFromUnknown(mk2((a) => { a.duration = 0.001; })); return r.duration === MOTION_MIN_SECONDS && valid(r); })());
  check('壊れた入力: 名前は RIG_NAME_MAX に切る・無ければ既定', motionFromUnknown(mk2((a) => { a.name = 'あ'.repeat(200); })).name.length === RIG_NAME_MAX && motionFromUnknown(mk2((a) => { delete a.name; })).name.length > 0);
  check('壊れた入力: 巨大なキー数は bad_file', throws(() => motionFromUnknown(mk2((a) => { a.tracks[0].keys = Array.from({ length: MOTION_MAX_KEYS + 1 }, (_, i) => ({ t: i / 5000, v: 0 })); }))) === 'bad_file');
  check('壊れた入力: ちょうど上限のキー数は読める', (() => { const r = motionFromUnknown(mk2((a) => { a.duration = 20; a.tracks[0].keys = Array.from({ length: MOTION_MAX_KEYS }, (_, i) => ({ t: i / 100, v: i % 7 })); })); return r.tracks[0].keys.length === MOTION_MAX_KEYS; })());
  check('読み込み: loop なのに最初と最後が違う（継ぎ目が開いた）物は閉じて読む（断らない）', (() => { const r = motionFromUnknown(mk2((a) => { a.loop = true; a.tracks[0].keys = [{ t: 0, v: 0 }, { t: 1, v: 5 }]; })); return valid(r) && r.tracks[0].keys.at(-1)!.v === 0; })());
  check('壊れた入力: 型が違う入力はすべて bad_file', [null, 1, 'x', [], {}, { animation: 3 }, { format: 'other', animation: {} }, { format: 'assetmaker-motion', version: 2, animation: {} },
    mk2((a) => { a.views = []; }), mk2((a) => { a.views = ['top']; }), mk2((a) => { a.duration = 'x'; }), mk2((a) => { a.tracks = 'x'; }), mk2((a) => { a.family = 'dragon'; })].every((x) => throws(() => motionFromUnknown(x)) === 'bad_file'));
  {
    // 断りの文は、画面にそのまま出る（動画の「動きを足す…」・.ammotion を落とした時）
    const why = (f: () => unknown): string => { try { f(); return '読めた'; } catch (e) { return e instanceof RigError && e.code === 'bad_file' ? e.message : `違う物 ${String(e)}`; } };
    const many = Array.from({ length: MOTION_MAX_KEYS + 1 }, (_, i) => ({ t: i / 5000, v: 0, z: 0, tag: 'open' })), rows = (o: object) => Array.from({ length: 201 }, () => o);
    const broken = [...['', '{"format":"assetmaker-motion","anim', 'これは動きではありません'].map((s) => why(() => motionFromJson(s))), ...[3, [1], { a: 1 }, { format: 'assetmaker-motion', version: 1 },
      mk2((a) => { a.duration = 'x'; }), mk2((a) => { a.tracks = 'x'; }), mk2((a) => { a.tracks[0].keys = 'x'; }), mk2((a) => { a.slotTracks = 'x'; }), mk2((a) => { a.slotTracks = [{ slot: 'mouth', alpha: 'x' }]; })].map((x) => why(() => motionFromUnknown(x)))];
    const over = [mk2((a) => { a.tracks[0].keys = many; }), ...['alpha', 'tags', 'z'].map((k) => mk2((a) => { a.slotTracks = [{ slot: 'mouth', [k]: many }]; })), mk2((a) => { a.tracks = rows(a.tracks[0]); }), mk2((a) => { a.slotTracks = rows({ slot: 'mouth' }); }), mk2((a) => { a.family = 'dragon'; })].map((x) => why(() => motionFromUnknown(x)));
    const plain = [mk2((a) => { a.version = 2; }), mk2((a) => { a.views = []; }), { format: 'other' }].map((x) => why(() => motionFromUnknown(x))).concat(why(() => motionFromJson('', 2 ** 21)));
    const makers = [...broken, ...over, ...plain].filter((s) => /[A-Za-z]|配列|トラック|数では|違う物|読めた/.test(s.replaceAll('.ammotion', '')));
    check('断りの文: 作る側の言葉（JSON・項目や骨の内部の名前・配列）が出ない', makers.length === 0 && broken.length + over.length + plain.length === 23, makers.join(' | '));
    check('断りの文: 壊れた物は、何が起きたかと、選び直す物を言う', broken.every((s) => s === '動きのファイルではないか、壊れています。アセットメーカーで書き出した .ammotion を選んでください'), [...new Set(broken)].join(' | '));
    check('断りの文: キーや行が多すぎる・骨格が違う時も、訳と次にする事を言う', over.every((s) => /。.+ください$/.test(s)) && over.slice(0, 4).every((s) => s.includes(`${MOTION_MAX_KEYS} 個を超えています`)) && over[4] === over[5] && /骨格/.test(over[6]), [...new Set(over)].join(' | '));
  }
  check('壊れた入力: 入力を書き換えない', (() => { const x = mk2((a) => { a.builtin = true; a.id = 'walk'; }); const before = JSON.stringify(x); motionFromUnknown(x); return JSON.stringify(x) === before; })());
  check('壊れた入力: __proto__ などの余計な項目は結果に入らない', (() => { const r = motionFromUnknown(JSON.parse('{"__proto__":{"x":1},"views":["front"],"duration":1,"tracks":[],"name":"a","extra":1}')) as unknown as Record<string, unknown>; return r.extra === undefined && ({} as Record<string, unknown>).x === undefined; })());
  check('slotTracks: 知らないスロット・範囲外の alpha は直す', (() => {
    const r = motionFromUnknown(mk2((a) => { a.slotTracks = [{ slot: 'ghost', alpha: [{ t: 0, v: 1 }] }, { slot: 'head', alpha: [{ t: 0, v: 5 }, { t: 0.5, v: -1 }], tags: [{ t: 0.3, tag: 'weird' }, { t: 0.4, tag: null }] }]; }));
    return valid(r) && r.slotTracks!.length === 1 && r.slotTracks![0].alpha!.map((k: Key) => k.v).join() === '1,0' && r.slotTracks![0].tags!.length === 1;
  })());
}

// ---- ポーズ集 ----
{
  check('ポーズ集: id が重ならない・四足と斜めにもある', new Set(POSE_LIBRARY.map((p) => p.id)).size === POSE_LIBRARY.length && POSE_LIBRARY.some((p) => p.family === 'quadruped') && POSE_LIBRARY.some((p) => p.views.includes('quarter')));
  check('ポーズ集: 最初の 6 つの名前は 立つ・構える・両手を上げる・指さす・考える・座る', POSE_LIBRARY.slice(0, 6).map((p) => p.name).join() === '立つ,構える,両手を上げる,指さす,考える,座る');
  check('ポーズ集: 立つは空の姿勢で front/side・座るは side・他は front', POSE_LIBRARY[0].views.join() === 'front,side' && Object.keys(POSE_LIBRARY[0].pose.bones).length === 0 && POSE_LIBRARY[5].views.join() === 'side' && POSE_LIBRARY.slice(1, 5).every((p) => p.views.join() === 'front'));
  let allOk = true, why = '';
  for (const p of POSE_LIBRARY) {
    for (const view of p.views) {
      const base = newMotion(view, { name: p.name, duration: 1, loop: false });
      const bones = Object.keys(p.pose.bones);
      const a = setKeysAt(base, 0.5, p.pose, bones.length ? bones : ['head']);
      const looped = setKeysAt(newMotion(view, { name: p.name, duration: 1, loop: true }), 0, p.pose, bones.length ? bones : ['head']);
      const fin = Object.values(p.pose.bones).every((b) => [b.rot, b.tx, b.ty, b.sx, b.sy].every(Number.isFinite) && Math.abs(b.rot) <= 150);
      if (!valid(a) || !valid(looped) || !fin) { allOk = false; why += ` ${p.id}/${view}`; }
    }
  }
  check('ポーズ集: どれも setKeysAt で新しい動きに打って validateAnimation が空（loop も）・値は有限で ±150° 以内', allOk, why);
  const turned = POSE_LIBRARY.filter((p) => p.views.includes('front')).filter((p) => JSON.stringify(POSE_LIBRARY.find((q) => q.id === `${p.id}-quarter`)?.pose) !== JSON.stringify(p.pose)).map((p) => p.name);
  check('ポーズ集: 斜めは正面と同じ姿勢（「両手を上げる」だけは、手が頭に隠れない斜めの形）', turned.join() === '両手を上げる', turned.join());
  check('ポーズ集: 左右の腕は符号が逆（構える・両手を上げる）', POSE_LIBRARY[1].pose.bones.armUpperL.rot === -POSE_LIBRARY[1].pose.bones.armUpperR.rot && POSE_LIBRARY[2].pose.bones.armUpperL.rot === -POSE_LIBRARY[2].pose.bones.armUpperR.rot);
}

// ---- 操作の連続（どの段階でも有効）----
{
  let a = newMotion('front', { name: '連続', duration: 1.5, loop: true });
  const steps: [string, (x: RigAnimation) => RigAnimation][] = [
    ['打つ 0', (x) => setKeysAt(x, 0, P({ head: 2, armUpperL: 20 }), ['head', 'armUpperL'])],
    ['打つ 0.4', (x) => setKeysAt(x, 0.4, P({ head: -2, armUpperL: 60 }), ['head', 'armUpperL'])],
    ['打つ root', (x) => setKeysAt(x, 0.8, P({}, { tx: 0.1, ty: 0.05 }), ['root'])],
    ['ease', (x) => setEase(x, [{ bone: 'head', prop: 'rot', t: 0.4 }], 'linear')],
    ['動かす', (x) => moveKeys(x, [{ bone: 'head', prop: 'rot', t: 0.4 }, { bone: 'armUpperL', prop: 'rot', t: 0.4 }], 0.25)],
    ['長さ scale', (x) => setDuration(x, 2.2, 'scale')],
    ['長さ trim', (x) => setDuration(x, 0.9, 'trim')],
    ['消す', (x) => deleteKeys(x, [{ bone: 'armUpperL', prop: 'rot', t: x.tracks[1].keys[1].t }])],
    ['loop の 長さ に打つ', (x) => setKeysAt(x, x.duration, P({ head: 7 }), ['head'])],
    ['両端を消す', (x) => deleteKeys(x, [{ bone: 'armUpperL', prop: 'rot', t: 0 }, { bone: 'root', prop: 'tx', t: 0.8 }])],
  ];
  for (const [name, f] of steps) { a = f(a); check(`連続: ${name} の後も有効`, valid(a), detail(a)); }
  let n = newMotion('front', { name: '1 回きり', duration: 1, loop: false });
  const seq: [string, (x: RigAnimation) => RigAnimation][] = [
    ['打つ', (x) => setKeysAt(setKeysAt(x, 0.2, P({ head: 1 }), ['head']), 0.9, P({ head: 4 }), ['head'])],
    ['動かす', (x) => moveKeys(x, [{ bone: 'head', prop: 'rot', t: 0.2 }], 0.5)],
    ['trim', (x) => setDuration(x, 0.6, 'trim')],
    ['scale', (x) => setDuration(x, 1.8, 'scale')],
    ['消す', (x) => deleteKeys(x, x.tracks[0].keys.map((k) => ({ bone: 'head', prop: 'rot' as const, t: k.t })))],
  ];
  for (const [name, f] of seq) { n = f(n); check(`1 回きりの連続: ${name} の後も有効`, valid(n), detail(n)); }
  check('KEY_SNAP は 1/24', KEY_SNAP === 1 / 24);
}

// ---- simplifyMotion ----
{
  const total = (a: RigAnimation): number => a.tracks.reduce((n, t) => n + t.keys.length, 0);
  let worstAll = 0, okAll = true, why = '';
  for (const src of PRESET_ANIMATIONS) {
    const before = JSON.stringify(src);
    const out = simplifyMotion(src);
    if (JSON.stringify(src) !== before) { okAll = false; why += ` 変更:${src.id}`; }
    if (!valid(out) || out.id !== src.id || out.name !== src.name || out.duration !== src.duration || out.builtin !== src.builtin || out.loop !== src.loop || out.slotTracks !== src.slotTracks) { okAll = false; why += ` 形:${src.id}:${detail(out)}`; }
    for (let ti = 0; ti < src.tracks.length; ti++) {
      const a = src.tracks[ti], b = out.tracks[ti], tol = SIMPLIFY_TOL[a.prop];
      const pts = [...a.keys.map((k) => k.t)];
      for (let i = 0; i / 96 <= src.duration; i++) pts.push(i / 96);
      for (const t of pts) { const e = Math.abs(sampleKeys(a.keys, t) - sampleKeys(b.keys, t)); worstAll = Math.max(worstAll, e / tol); if (e > tol + 1e-9) { okAll = false; why += ` 差:${src.id}.${a.bone}.${a.prop}@${t.toFixed(3)}`; break; } }
      if (src.loop && a.keys.length > 1 && Math.abs(b.keys[0].v - b.keys.at(-1)!.v) > 1e-6) { okAll = false; why += ` 端:${src.id}`; }
      if (a.keys.some((k) => k.ease === 'step') && !b.keys.some((k) => k.ease === 'step')) { okAll = false; why += ` step:${src.id}`; }
    }
  }
  check(`simplifyMotion: 組み込み ${PRESET_ANIMATIONS.length} 種（全向き）で 1/96 秒ごとに許し以下・有効・loop の端が同じ・引数は不変`, okAll, why);
  let line = '';
  let half = true;
  for (const id of ['walk', 'run', 'joy', 'wave', 'crouch', 'guard', 'cry']) {
    const src = PRESET_ANIMATIONS.find((a) => a.id === id);
    if (!src) { half = false; line += ` ${id}:無し`; continue; }
    const b = total(src), a = total(simplifyMotion(src));
    line += ` ${id} ${b}→${a}`;
    if (a * 2 > b) half = false;
  }
  check('simplifyMotion: 詰まった 7 種はキーの総数が半分以下', half, line);
  console.log('  ' + line);
  const stp = { ...m0, duration: 2, tracks: [{ bone: 'head', prop: 'rot' as const, keys: [{ t: 0, v: 0 }, { t: 0.5, v: 0 }, { t: 1, v: 0, ease: 'step' as const }, { t: 1.5, v: 10 }, { t: 2, v: 10 }] }] };
  check('simplifyMotion: step のキーとその前後は残る', simplifyMotion(stp).tracks[0].keys.length === 5);
  check('simplifyMotion: 直線は両端だけになる', simplifyMotion({ ...m0, tracks: [{ bone: 'head', prop: 'rot', keys: [0, 1, 2, 3, 4].map((i) => ({ t: i / 4, v: i * 10, ease: 'linear' as const })) }] }).tracks[0].keys.length === 2);
}

// ---- レビュー後の直し（§5）----
{
  // closeLoop
  let ok = true, why = '';
  for (const src of PRESET_ANIMATIONS) {
    const d = duplicateMotion(src);
    const open = { ...d, loop: true };
    const before = JSON.stringify(open);
    const out = closeLoop(open);
    if (JSON.stringify(open) !== before) { ok = false; why += ` 変更:${src.id}`; }
    if (!valid(out)) { ok = false; why += ` ${src.id}:${detail(out)}`; }
    for (const tr of out.tracks) {
      const o = open.tracks.find((x) => x.bone === tr.bone && x.prop === tr.prop)!;
      if (tr.keys.length > 1 && Math.abs(tr.keys.at(-1)!.v - sampleKeys(o.keys, 0)) > 1e-9) { ok = false; why += ` 値:${src.id}.${tr.bone}.${tr.prop}`; break; }
    }
  }
  check(`closeLoop: 組み込み ${PRESET_ANIMATIONS.length} 種 × loop:true で validate が空・長さの値 = 0 の値・引数は不変`, ok, why);
  const nl = duplicateMotion(PRESET_ANIMATIONS[0]);
  check('closeLoop: loop でなければそのまま返す・閉じていれば同じ物', closeLoop({ ...nl, loop: false }).tracks === nl.tracks && (() => { const c = closeLoop({ ...nl, loop: true }); return closeLoop(c) === c; })());
  const slotOpen: RigAnimation = { ...m0, loop: true, tracks: [], slotTracks: [{ slot: HUMANOID_SLOTS[0].id, alpha: [{ t: 0, v: 1 }, { t: 0.5, v: 0.5 }] }] };
  check('closeLoop: スロットの alpha の継ぎ目も閉じる', valid(closeLoop(slotOpen)) && !valid(slotOpen), detail(closeLoop(slotOpen)));

  // snapMotionTime
  const walk = duplicateMotion(PRESET_ANIMATIONS.find((a) => a.id === 'walk')!);
  const wt = keyTimes(walk).find((t) => Math.abs(t * 24 - Math.round(t * 24)) > 1e-3);
  check('snapMotionTime: 格子の外のキー（walk 複製）の時刻ちょうどに立てる', wt !== undefined && snapMotionTime(walk, wt + 0.002) === wt && snapMotionTime(walk, wt - 0.002) === wt, String(wt));
  check('snapMotionTime: 格子・0・長さ・null', snapMotionTime(m0, 0.3) === 7 / 24 && snapMotionTime(m0, -4) === 0 && snapMotionTime(m0, 4) === 1 && snapMotionTime(null, 0.3) === 7 / 24 && snapMotionTime(null, -1) === 0 && snapMotionTime(m0, NaN) === 0);
  const d13 = newMotion('front', { name: 'x', duration: 1.3, loop: false });
  check('snapMotionTime: 長さが格子の外（1.3）でも長さに立てる', snapMotionTime(d13, 1.299) === 1.3 && snapMotionTime(d13, 99) === 1.3);
  const hipFix = setKeysAt(walk, wt! + 0.001, P({ hip: 7 }), ['hip']);
  const hk = track(hipFix, 'hip', 'rot')!.keys;
  check('setKeysAt: 格子の外のキーを上書きする（隣に別のキーができない）', hk.length === track(walk, 'hip', 'rot')!.keys.length && hk.some((k) => k.t === wt && k.v === 7) && valid(hipFix), detail(hipFix));
  const mv = moveKeys(walk, [{ bone: 'hip', prop: 'rot', t: wt! }], 0.3);
  check('moveKeys: 行き先も吸着（他のキー・格子）・有効', valid(mv), detail(mv));
  const mv2 = moveKeys(d13, [], 0);
  check('moveKeys: 空の選択は変えない', JSON.stringify(mv2) === JSON.stringify(d13));

  // props
  const hipPose: FramePose = { bones: { hip: { rot: 4, tx: 0.2, ty: 0, sx: 1, sy: 1 } }, slots: {} };
  const pr = setKeysAt(m0, 0.5, hipPose, ['hip'], { props: ['rot', 'tx', 'ty', 'sx', 'sy'] });
  check('setKeysAt props: hip.tx が写る・今と同じ ty・sx・sy は書かない', pr.tracks.map((t) => t.prop).sort().join() === 'rot,tx' && vals(pr, 'hip', 'tx') === '0.5:0.2', pr.tracks.map((t) => t.prop).join());
  check('setKeysAt props: 渡さなければ rot だけ', setKeysAt(m0, 0.5, hipPose, ['hip']).tracks.map((t) => t.prop).join() === 'rot');
  const pr2 = setKeysAt(pr, 0.5, hipPose, ['hip'], { props: ['tx'] });
  check('setKeysAt props: 今の値と同じなら書かない（キーが増えない）', track(pr2, 'hip', 'tx')!.keys.length === 1);
  const lp = setKeysAt(L0, 0.5, { bones: { hip: { rot: 0, tx: 0.2, ty: 0, sx: 1, sy: 1 } }, slots: {} }, ['hip'], { props: ['tx'] });
  check('setKeysAt props: loop でも有効（新しいトラックの 1 キーはそのまま）', valid(lp) && vals(lp, 'hip', 'tx') === '0.5:0.2', vals(lp, 'hip', 'tx') + ' ' + detail(lp));

  // 行き過ぎる曲線の倍率は、画面では 0.01 で止まる（契約 §1.2）。打つ側が止めない値と比べると、触っていない倍率に 0.01 のキーが入って、前後の大きさまで変わる
  {
    const ALL = ['rot', 'tx', 'ty', 'sx', 'sy'] as const, frames = Array.from({ length: 23 }, (_, i) => (i + 1) / 24);
    const bent = (prop: BoneProp, from: number, to: number): RigAnimation => ({ ...newMotion('front', { name: '倍率', duration: 1, loop: false }), tracks: [
      { bone: 'head', prop: 'rot', keys: [{ t: 0, v: 10 }, { t: 1, v: 10 }] }, { bone: 'head', prop, keys: [{ t: 0, v: from, curve: [0.34, 1.56, 0.64, 1] }, { t: 1, v: to }] }] });
    /** 1 コマごとに、その時刻の姿勢（turn で変えた物）を打って、prop の行にキーが増えたコマの数。 */
    const grown = (prop: BoneProp, from: number, to: number, turn: (p: FramePose) => FramePose): number => {
      const a = bent(prop, from, to);
      return frames.filter((t) => { const out = setKeysAt(a, t, turn(sampleAnimation(a, t)), ['head'], { props: ALL }); return track(out, 'head', 'rot')!.keys.length !== 3 || track(out, 'head', prop)!.keys.length !== 2; }).length;
    };
    const flat = frames.filter((t) => sampleAnimation(bent('sx', 1, 0.05), t).bones.head.sx === 0.01).length;
    const flip = (p: FramePose): FramePose => mirrorPose(p, 'front'), same = (p: FramePose): FramePose => p;
    check(`setKeysAt props: 倍率が行き過ぎて止まっている間（${flat} コマ）に左右を写しても、傾きのキーだけが入る`, flat > 5 && grown('sx', 1, 0.05, flip) === 0 && grown('sy', 1, 0.05, flip) === 0, `${grown('sx', 1, 0.05, flip)}・${grown('sy', 1, 0.05, flip)} コマで増えた`);
    check('setKeysAt props: 行き過ぎた位置（tx・ty）と、端が 0 以下の倍率は、止めずに比べる（増えない）', grown('tx', 0.2, 0.01, same) === 0 && grown('ty', 0.2, 0.01, same) === 0 && grown('sx', 1, -0.4, same) === 0);
    const posed = setKeysAt(bent('sx', 1, 0.05), 0.5, { bones: { head: { ...REST_BONE, sx: 0.4 } }, slots: {} }, ['head'], { props: ALL });
    check('setKeysAt props: 止まっている間でも、違う倍率は入る', vals(posed, 'head', 'sx') === '0:1,0.5:0.4,1:0.05' && valid(posed), vals(posed, 'head', 'sx'));
  }

  // deleteKeys loop 端 3 通り
  const Lk: RigAnimation = { ...newMotion('front', { name: 'l', duration: 1, loop: true }), tracks: [{ bone: 'head', prop: 'rot', keys: [{ t: 0, v: 0 }, { t: 0.25, v: 10 }, { t: 0.5, v: 20 }, { t: 0.75, v: 5 }, { t: 1, v: 0 }] }] };
  const e1 = deleteKeys(Lk, [{ bone: 'head', prop: 'rot', t: 0 }]);
  check('deleteKeys loop: 端だけ → 両端が継ぎ目の値（0.25 → 0.75 を結ぶ）に', valid(e1) && vals(e1, 'head') === '0:7.5,0.25:10,0.5:20,0.75:5,1:7.5', vals(e1, 'head'));
  const e2 = deleteKeys(Lk, [{ bone: 'head', prop: 'rot', t: 0 }, { bone: 'head', prop: 'rot', t: 0.5 }]);
  check('deleteKeys loop: 端＋中 → 中は消える・両端は継ぎ目の値でそろう', valid(e2) && !track(e2, 'head', 'rot')!.keys.some((k) => k.t === 0.5) && vals(e2, 'head') === '0:7.5,0.25:10,0.75:5,1:7.5', vals(e2, 'head'));
  const e3 = deleteKeys(Lk, [{ bone: 'head', prop: 'rot', t: 0.5 }]);
  check('deleteKeys loop: 中だけ → 中が消え端は残る', valid(e3) && vals(e3, 'head') === '0:0,0.25:10,0.75:5,1:0', vals(e3, 'head'));
  const e4 = deleteKeys(Lk, [{ bone: 'head', prop: 'rot', t: 1 }, { bone: 'head', prop: 'rot', t: 0.25 }, { bone: 'head', prop: 'rot', t: 0.5 }, { bone: 'head', prop: 'rot', t: 0.75 }]);
  check('deleteKeys loop: 全部選ぶとトラックごと消える', e4.tracks.length === 0);
}

{
  // 2 回目のレビュー: 継ぎ目の開いた loop の読み込み・motionToJson の大きさ
  let ok = true, why = '';
  for (const src of PRESET_ANIMATIONS) {
    const open = { ...simplifyMotion(duplicateMotion(src)), loop: true };
    try { const r = motionFromUnknown(JSON.parse(motionToJson(open))); if (!valid(r)) { ok = false; why += ` ${src.id}`; } } catch { ok = false; why += ` ${src.id}:throws`; }
  }
  check('読み込み: 組み込みの複製を loop:true にした継ぎ目の開いた .ammotion が全部読める・閉じた結果で validate が空', ok, why);
  const big = { ...newMotion('front', { name: 'big', duration: 20, loop: false }), tracks: ['head', 'chest', 'hip', 'neck', 'armUpperL', 'armUpperR'].flatMap((b) => (['rot', 'tx', 'ty'] as const).map((prop) => ({ bone: b, prop, keys: Array.from({ length: 700 }, (_, i) => ({ t: i / 35, v: Math.sin(i) * 12.3456789 })) }))) };
  const pretty = JSON.stringify({ format: 'assetmaker-motion', version: 1, animation: big }, null, 2);
  const out = motionToJson(big);
  check('motionToJson: 字下げ付きが 1MB を超える時は字下げ無しで書き、読み直せる', pretty.length > 1024 * 1024 && out.length <= 1024 * 1024 && !out.includes('\n') && motionFromJson(out).tracks.length === big.tracks.length, `${pretty.length} -> ${out.length}`);
  check('motionToJson: 小さい物は今までどおり字下げ付き', motionToJson(m0).includes('\n  '));
}

// ---- まとめて端まで動かす・何も変わらない操作・ポーズ集 ----
{
  const f = (n: number) => n / 24;
  const lp: RigAnimation = { ...newMotion('front', { name: 'x', duration: 1, loop: true }), tracks: [
    { bone: 'head', prop: 'rot', keys: [{ t: 0, v: 0 }, { t: f(2), v: 22 }, { t: f(3), v: 33 }, { t: f(12), v: 99 }, { t: f(21), v: 5 }, { t: f(22), v: 6 }, { t: 1, v: 0 }] },
    { bone: 'neck', prop: 'rot', keys: [{ t: 0, v: 1 }, { t: f(4), v: 44 }, { t: 1, v: 1 }] }] };
  const at = (a: RigAnimation, bone = 'head') => track(a, bone, 'rot')!.keys.map((k) => `${Math.round(k.t * 24)}:${k.v}`).join();
  const ref = (n: number, bone = 'head') => ({ bone, prop: 'rot' as const, t: f(n) });
  const left = moveKeys(lp, [ref(2), ref(3)], -f(2));
  check('moveKeys: 繰り返しで並んだ 2 つを左端まで → 間隔のまま 1 と 2 コマ目で止まる（重なって消えない）', valid(left) && at(left) === '0:0,1:22,2:33,12:99,21:5,22:6,24:0', at(left));
  const right = moveKeys(lp, [ref(21), ref(22)], 5);
  check('moveKeys: 右端も同じ（22 と 23 コマ目）', valid(right) && at(right) === '0:0,2:22,3:33,12:99,22:5,23:6,24:0', at(right));
  const two = moveKeys(lp, [ref(2), ref(4, 'neck')], -1);
  check('moveKeys: 骨をまたいでも同じ量だけ動く', at(two) === '0:0,1:22,3:33,12:99,21:5,22:6,24:0' && at(two, 'neck') === '0:1,3:44,24:1', at(two) + ' / ' + at(two, 'neck'));
  check('clampMoveDt: 画面の影と同じ量・端のキーだけなら 0', Math.abs(clampMoveDt(lp, [ref(2), ref(3)], -f(2)) + f(1)) < 1e-9 && clampMoveDt(lp, [ref(0), ref(24)], 0.25) === 0);
  check('moveKeys・setEase: 何も変わらなければ同じ物を返す（空の 1 手を積まない）', moveKeys(lp, [ref(0)], 0.25) === lp && moveKeys(lp, [ref(2)], 0) === lp
    && setEase(lp, [ref(2)], 'inOut') === lp && setEase(lp, [ref(2)], 'step') !== lp);
  const stand = POSE_LIBRARY.find((p) => p.name === '立つ')!.pose;
  const off: string[] = [];
  for (const src of PRESET_ANIMATIONS) {
    for (const r of [0, 0.35, 0.5, 0.8]) {
      const d = duplicateMotion(src);
      const t = snapMotionTime(d, r * d.duration);
      const n = applyPoseAt(d, t, stand);
      if (!n) continue;
      if (!valid(n)) { off.push(src.id + ' 無効'); continue; }
      const p = sampleAnimation(n, t);
      for (const [b, v] of Object.entries(p.bones)) {
        const w = { ...{ rot: 0, tx: 0, ty: 0, sx: 1, sy: 1 }, ...stand.bones[b] };
        if ((['rot', 'tx', 'ty', 'sx', 'sy'] as const).some((k) => Math.abs(v[k] - w[k]) > 1e-6)) off.push(`${src.id}@${r}:${b}`);
      }
    }
  }
  check('ポーズ集: 立つを当てると、しゃがみ・倒れる・ジャンプの沈み込みや大きさも残らない', off.length === 0, off.slice(0, 5).join());
}

// ---- 端数の付いた長さの右端 ----
{
  // 小数 6 桁に丸めた長さ（読み込んだ動き）は、1/24 秒の格子より 1e-6 秒以内だけ長い事がある。その格子は長さ（継ぎ目）と同じ時刻と見なされるので、そこまで動かしたキーが継ぎ目に飲まれて消えていた
  const f = (n: number) => n / 24;
  const of = (duration: number, loop = true): RigAnimation => ({ ...newMotion('front', { name: 'x', duration: 1, loop }), duration, tracks: [{ bone: 'head', prop: 'rot', keys: [{ t: 0, v: 5 }, { t: f(3), v: 10 }, { t: f(4), v: 20 }, { t: duration, v: 5 }] }] });
  const refs = [f(3), f(4)].map((t) => ({ bone: 'head', prop: 'rot' as const, t }));
  const m = moveKeys(of(0.541667), refs, 9);
  check('moveKeys: 長さ 0.541667 秒の繰り返しで右端まで動かしても、キーが消えない（11 と 12 コマ目で止まる）', valid(m) && vals(m, 'head') === '0:5,0.4583:10,0.5:20,0.5417:5' && Math.abs(clampMoveDt(of(0.541667), refs, 9) - f(8)) < 1e-9, vals(m, 'head'));
  check('moveKeys: 1 回きりの動きは、今までどおり長さまで動く', vals(moveKeys(of(0.541667, false), refs, 9), 'head') === '0:5,0.5417:20');
  const bad: string[] = [];
  for (let n = 6; n <= 480; n++) for (const [name, d, edge] of [['ちょうど', f(n), n - 1], ['6 桁に丸めた', +f(n).toFixed(6), n - 1], ['5e-7 短い', f(n) - 5e-7, n - 1], ['5e-7 長い', f(n) + 5e-7, n - 1], ['2e-6 長い', f(n) + 2e-6, n], ['半コマ長い', f(n + 0.5), n]] as const) {
    const a = moveKeys(of(d), refs, 99), keys = track(a, 'head', 'rot')!.keys, all = moveRefs(of(d), refs.map((r) => ({ kind: 'bone' as const, ...r })), 99).anim;
    if (!valid(a) || keys.length !== 4 || Math.abs(keys[2].t - f(edge)) > 1e-9 || Math.abs(keys[1].t - f(edge - 1)) > 1e-9 || lastGridOf(d) !== f(edge) || vals(all, 'head') !== vals(a, 'head')) bad.push(`${n} コマ・${name}: ${vals(a, 'head')} / ${vals(all, 'head')}`);
  }
  check('moveKeys: 6〜480 コマの長さ（ちょうど・6 桁に丸めた物・少し短い・少し長い）で、右端は継ぎ目のひとつ手前の格子。key-ops.ts の moveRefs と同じ所で止まる', bad.length === 0, bad.slice(0, 3).join(' | '));
}

// ---- キーが上限いっぱいの行 ----
{
  // 継ぎ目（0 と長さ）にキーの無い行では、両端に打ち直す 2 個で上限を超えて、保存した動きが「キーが多すぎる」で開けなくなっていた
  const N = MOTION_MAX_KEYS;
  const line = (n: number, from: number, to: number, last = 0.5): Key[] => Array.from({ length: n }, (_, i): Key => ({ t: i === n - 1 ? to : from + (i * (to - from)) / (n - 1), v: i === n - 1 ? last : i ? 0.2 + (i % 7) / 10 : 0.5 }));
  const row = (keys: Key[], loop = true): RigAnimation => ({ ...newMotion('front', { name: 'x', duration: 20, loop }), tracks: [{ bone: 'head', prop: 'rot', keys }] });
  const inner = line(N, 0.5, 19.5), head = line(N, 0, 19.5), late = line(N, 0.5, 15), open = line(N, 0.5, 19.5, 9), R = (t: number) => [{ bone: 'head', prop: 'rot' as const, t }], nine = P({ head: 9 });
  const bad: string[] = [];
  /** 上限の中・正しい・保存して開ける。残ったキーは、両端のほかは元のキーのまま（moved = 動かしたキーは数えない）。 */
  const test = (name: string, a: RigAnimation, from: readonly Key[], n: number, ends: number | null, moved = 0): void => {
    const keys = track(a, 'head', 'rot')!.keys, kept = keys.slice(1, -1).filter((k) => !from.includes(k) && !from.some((x) => x.t === k.t && x.v === k.v)).length;
    const back = (() => { try { return deepSame(motionFromJson(motionToJson(a)), a); } catch { return false; } })();
    if (keys.length !== n || !valid(a) || !back || kept > moved || (ends !== null && (keys[0].v !== ends || keys[n - 1].v !== ends))) bad.push(`${name}: ${keys.length} 個・${back ? '開ける' : '開けない'}・違うキー ${kept}・両端 ${keys[0].v} ${keys[keys.length - 1].v} ${detail(a)}`);
  };
  test('最初を動かす', moveKeys(row(inner), R(0.5), 5.003), inner, N, 0.5, 1);
  test('最後を動かす', moveKeys(row(inner), R(19.5), -5.003), inner, N, 0.5, 1);
  test('最初を消す', deleteKeys(row(inner), R(0.5)), inner, N - 1, 0.5);
  test('最後を消す', deleteKeys(row(inner), R(19.5)), inner, N - 1, 0.5);
  test('0 のキーを消す', deleteKeys(row(head), R(0)), head, N - 1, null);
  for (const [name, keys] of [['両端に無い', inner], ['0 にだけある', head]] as const) for (const t of [0, 20]) {
    test(`${t} 秒に打つ（${name}）`, setKeysAt(row(keys), t, nine, ['head']), keys, N, 9);
    test(`${t} 秒に姿勢を当てる（${name}）`, applyPoseAt(row(keys), t, nine)!, keys, N, 9);
  }
  test('空いた時刻に打つ', setKeysAt(row(late), 17, nine, ['head']), late, N, 0.5);
  test('1 回きりの動きの、空いた時刻に打つ', setKeysAt(row(late, false), 17, nine, ['head']), late, N, 0.5);
  test('継ぎ目を閉じる', closeLoop(row(open)), open, N, 0.5);
  test('継ぎ目の開いた動きを読む', motionFromUnknown(JSON.parse(motionToJson(row(open)))), open, N, 0.5);
  const alpha = closeLoop({ ...row(inner), slotTracks: [{ slot: 'head', alpha: line(N, 0.5, 19.5, 1) }] }).slotTracks![0].alpha!;
  if (alpha.length !== N || alpha[N - 1].v !== 0.5) bad.push(`透明度の継ぎ目を閉じる: ${alpha.length} 個`);
  check(`1 行 ${N} 個の行で、端のキーを動かす・消す・打つ、継ぎ目を閉じるの後も、上限の中（足さずに、最初と最後の値をそろえる・保存して開ける）`, bad.length === 0, bad.slice(0, 4).join(' | '));
  const on = (t: number, v: number) => vals(setKeysAt(row(late), t, P({ head: v }), ['head']), 'head');
  check('いっぱいの行でも、今あるキーの上には打てる・空いた時刻には足さない', on(late[700].t, 77).split(':77').length === 2 && on(17, 77) === vals(row(late), 'head') && setKeysAt(row(late), 17, nine, ['head']).tracks[0].keys === late);
  const near = setKeysAt(row(line(N - 2, 0.5, 19.5)), 0, nine, ['head']), k = track(near, 'head', 'rot')!.keys;
  check(`上限に届かない行は、今までどおり両端に足す（${N - 2} 個 → ちょうど ${N} 個）`, k.length === N && k[0].t === 0 && k[0].v === 9 && k[1].t === 0.5 && k[1].v === 0.5 && k[N - 1].t === 20 && k[N - 1].v === 9 && valid(near) && deepSame(motionFromJson(motionToJson(near)), near), `${k.length} 個`);
}

// ---- 乱択の操作列（setKeysAt・deleteKeys・moveKeys・setEase・setDuration・closeLoop）----
{
  let seed = 987654321;
  const rnd = (): number => { seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
  const pick = <T,>(xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)];
  const boneIds = HUMANOID_BONES.map((b) => b.id);
  const eases = ['linear', 'in', 'out', 'inOut', 'step'] as const;
  const RUNS = 2400;
  let bad = '', badCount = 0;
  for (let run = 0; run < RUNS && !bad; run++) {
    let a: RigAnimation = rnd() < 0.5 ? simplifyMotion(duplicateMotion(pick(PRESET_ANIMATIONS))) : newMotion('front', { name: 'n', duration: pick([0.25, 0.5, 1, 1.3, 2.37]), loop: rnd() < 0.6 });
    if (rnd() < 0.3) a = closeLoop({ ...a, loop: true });
    const log: string[] = [`start ${a.id} loop=${a.loop} dur=${a.duration}`];
    for (let step = 0; step < 20; step++) {
      const r = rnd();
      const refs = (): { bone: string; prop: 'rot' | 'tx' | 'ty' | 'sx' | 'sy'; t: number }[] => {
        const out: { bone: string; prop: 'rot' | 'tx' | 'ty' | 'sx' | 'sy'; t: number }[] = [];
        const n = 1 + Math.floor(rnd() * 4);
        for (let i = 0; i < n && a.tracks.length; i++) { const tr = pick(a.tracks); const k = pick(tr.keys); out.push({ bone: tr.bone, prop: tr.prop, t: k.t }); }
        return out;
      };
      let op = '';
      if (r < 0.3) {
        const t = rnd() < 0.2 ? pick([0, a.duration, a.duration - 0.01]) : rnd() * a.duration;
        const bs = Array.from({ length: 1 + Math.floor(rnd() * 3) }, () => pick(boneIds));
        const p = sampleAnimation(a, t);
        for (const b of bs) p.bones[b] = { rot: (rnd() - 0.5) * 200, tx: rnd() - 0.5, ty: rnd() - 0.5, sx: 0.5 + rnd(), sy: 0.5 + rnd() };
        const withProps = rnd() < 0.4;
        a = setKeysAt(a, t, p, bs, withProps ? { props: ['rot', 'tx', 'ty', 'sx', 'sy'] } : undefined);
        op = `setKeysAt t=${t.toFixed(3)} ${bs} props=${withProps}`;
      } else if (r < 0.5) { const rf = refs(); a = deleteKeys(a, rf); op = `deleteKeys ${JSON.stringify(rf)}`; }
      else if (r < 0.68) { const rf = refs(); const dt = (rnd() - 0.5) * a.duration * 2; a = moveKeys(a, rf, dt); op = `moveKeys dt=${dt.toFixed(3)} ${JSON.stringify(rf)}`; }
      else if (r < 0.78) { const rf = refs(); a = setEase(a, rf, pick(eases)); op = 'setEase'; }
      else if (r < 0.9) { const d = pick([0.25, 0.5, 0.9, 1, 1.3, 2, 3.33, 20, 25]); const mode = rnd() < 0.5 ? 'scale' : 'trim'; a = setDuration(a, d, mode); if (a.loop && rnd() < 0.7) a = closeLoop(a); op = `setDuration ${d} ${mode}`; }
      else if (r < 0.95) { a = closeLoop(a); op = 'closeLoop'; }
      else { a = { ...a, loop: !a.loop }; if (a.loop) a = closeLoop(a); op = `toggle loop -> ${a.loop}`; }
      log.push(op);
      const prob = validateAnimation(a);
      if (prob.length) { bad = `${prob[0]} :: ${log.slice(-4).join(' | ')}`; badCount++; break; }
    }
  }
  check(`乱択の操作列 ${RUNS} 通り（各 20 手）で validate が常に空`, bad === '', bad);
}

// ---- keepStart（初めて打つキーで、0 秒の姿を変えない）----
{
  const once = newMotion('front', { name: 'x', duration: 2, loop: false, id: 'user-00000001' }), loop = { ...once, loop: true };
  const raise = (a: RigAnimation, t: number, v = -100): RigAnimation => keepStart(a, setKeysAt(a, t, P({ armUpperR: v }), ['armUpperR']));
  const a1 = raise(once, 1), a2 = raise(loop, 1);
  check('keepStart: 1 秒で初めて打つと、0 秒に直す前の値が残る', vals(a1, 'armUpperR') === '0:0,1:-100' && sampleAnimation(a1, 0).bones.armUpperR.rot === 0 && sampleAnimation(a1, 0.5).bones.armUpperR.rot === -50 && valid(a1), vals(a1, 'armUpperR'));
  check('keepStart: 繰り返す動きは、終わりも 0 秒とそろう', vals(a2, 'armUpperR') === '0:0,1:-100,2:0' && valid(a2), vals(a2, 'armUpperR'));
  check('keepStart: 0 秒に打つ時・繰り返しの終わりに打つ時は、足さない', vals(raise(once, 0), 'armUpperR') === '0:-100' && vals(raise(loop, 2), 'armUpperR') === '0:-100,2:-100');
  const late = setKeysAt(once, 1, P({ armUpperR: 20 }), ['armUpperR']);
  check('keepStart: もうキーのある項目には足さない（0 秒に無くても）', vals(raise(late, 1.5), 'armUpperR') === '1:20,1.5:-100');
  check('keepStart: 何も足さない時は、同じ物を返す', keepStart(once, once) === once && keepStart(late, late) === late && ((n: RigAnimation) => keepStart(once, n) === n)(setKeysAt(once, 0, P({ armUpperR: 5 }), ['armUpperR'])));
  const big = keepStart(once, setKeysAt(once, 1, { bones: { hip: { rot: 5, tx: 0.1, ty: 0.2, sx: 1.5, sy: 0.5 } }, slots: {} }, ['hip'], { props: ['tx', 'ty', 'sx', 'sy'] }));
  check('keepStart: ずれは 0・大きさは 1 から', ['rot', 'tx', 'ty', 'sx', 'sy'].map((p) => track(big, 'hip', p)?.keys[0]).map((k) => `${k?.t}:${k?.v}`).join() === '0:0,0:0,0:0,0:1,0:1' && valid(big));
  const art = keepStart(loop, setZ(setSwap(setAlpha(loop, 'mouth', 1, 0.2), 'mouth', 1, { tag: 'closed' }), 'mouth', 1, 100)), row = art.slotTracks?.[0];
  check('keepStart: 透明度は 100 % から・差し替えと描く順には足さない', row?.alpha?.map((k) => `${k.t}:${k.v}`).join() === '0:1,1:0.2,2:1' && row.tags?.length === 1 && row.z?.length === 1 && sampleAnimation(art, 0).slots.mouth?.z === undefined && valid(art), JSON.stringify(row));
  const full: RigAnimation = { ...once, tracks: [{ bone: 'armUpperR', prop: 'rot', keys: Array.from({ length: MOTION_MAX_KEYS }, (_, i) => ({ t: 0.5 + i / 2000, v: i % 7 })) }] };
  check(`keepStart: ${MOTION_MAX_KEYS} 個でいっぱいの行は、そのまま`, vals(raise(full, 1.9), 'armUpperR').split(',').length === MOTION_MAX_KEYS);
  const two = ['お座り', '両手を上げる'].map((name) => {
    const p = POSE_LIBRARY.find((x) => x.name === name)!.pose, m = { ...once, family: name === 'お座り' ? 'quadruped' as const : 'humanoid' as const }, n = keepStart(m, applyPoseAt(m, 1, p)!);
    return Object.values(sampleAnimation(n, 0).bones).every((b) => Math.abs(b.rot) + Math.abs(b.tx) + Math.abs(b.ty) + Math.abs(b.sx - 1) + Math.abs(b.sy - 1) < 1e-9) && Object.values(sampleAnimation(n, 1).bones).some((b) => Math.abs(b.rot) > 1);
  });
  check('keepStart: ポーズ集を 1 秒に当てても、0 秒は立ったまま', two.every(Boolean), two.join());
}

console.log(`\n${passes} 件 PASS・${failures} 件 FAIL`);
if (failures > 0) process.exit(1);
