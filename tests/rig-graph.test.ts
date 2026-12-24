// Run with: node --experimental-strip-types --no-warnings tests/rig-graph.test.ts
// CURVE: 数値の欄とグラフの計算（graph-model.ts）の試験。縦の幅・点の当たり・取っ手の計算・数の丸め・キーの打ち方・変わり方の相手。
import { sampleAnimation, sampleKeys, validateAnimation } from '../src/rig/anim.ts';
import { bezierEase, cleanCurve, CURVE_PRESETS, curveOfEase, sameCurve } from '../src/rig/curve.ts';
import {
  axisOf, bendRefs, bendTo, boneRefsAt, boneRow, curveSpan, dragKeys, EASE_CHOICES, easeLike, easeStateOf, easeTargets, fitAxis, fmtNum, fmtValue, GRAPH_KINDS, handlesOf, hitPoint,
  innerOf, keyBone, linePath, moveHandle, parseNum, pointsIn, propsOf, pulledBones, putValue, reach, shownOf, snap45, swapChoices, VALUES, vOf, withUnit, yOf,
} from '../src/rig/graph-model.ts';
import type { GraphPoint, ValueKind } from '../src/rig/graph-model.ts';
import { deleteRefs, refExists, refId, setEaseRefs } from '../src/rig/key-ops.ts';
import { buildMannequin } from '../src/rig/mannequin.ts';
import { newMotion, setEase } from '../src/rig/motion-edit.ts';
import { motionGesture } from '../src/rig/motion-gesture.ts';
import { changedBones, dragJoint, jointWorld } from '../src/rig/pose-edit.ts';
import { setAlpha, setSwap, Z_LIMIT } from '../src/rig/slot-keys.ts';
import { BUILTIN_TEMPLATES } from '../src/rig/templates.ts';
import type { AnyRef } from '../src/rig/pose-types.ts';
import type { Attachment, BoneProp, Ease, EaseCurve, Key, RigAnimation, RigStore, SlotContent } from '../src/rig/types.ts';

let passes = 0;
let failures = 0;
function check(name: string, ok: boolean, detail = ''): void {
  if (ok) { passes++; console.log(`  PASS  ${name}`); } else { failures++; console.log(`  FAIL  ${name}${detail ? ' — ' + detail : ''}`); }
}
const near = (a: number, b: number, e = 1e-9): boolean => Math.abs(a - b) <= e;
/** 毎回同じ乱数。 */
let seed = 20261224;
const rnd = (): number => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return (seed >>> 8) / 0x1000000; };
const between = (lo: number, hi: number): number => lo + (hi - lo) * rnd();
const EASES: readonly Ease[] = ['linear', 'in', 'out', 'inOut', 'step'];
const randomCurve = (): EaseCurve => cleanCurve([rnd(), between(-1, 2), rnd(), between(-1, 2)])!;
const randomKeys = (n: number, amp: number, mid = 0): Key[] => {
  const ts = [...new Set(Array.from({ length: n }, () => Math.round(rnd() * 48) / 24))].sort((a, b) => a - b);
  return ts.map((t): Key => ({ t, v: mid + between(-amp, amp), ease: EASES[Math.floor(rnd() * 5)], ...(rnd() < 0.5 ? { curve: randomCurve() } : {}) }));
};
const base = (loop = false, dur = 2): RigAnimation => newMotion('front', { name: 't', duration: dur, loop, id: 'user-00000001' });
const track = (a: RigAnimation, bone: string, prop: BoneProp, keys: Key[]): RigAnimation => ({ ...a, tracks: [...a.tracks, { bone, prop, keys }] });
const ref = (bone: string, prop: BoneProp, t: number): AnyRef => ({ kind: 'bone', bone, prop, t });
const keysOf = (a: RigAnimation, bone: string, prop: BoneProp): readonly Key[] => a.tracks.find((tr) => tr.bone === bone && tr.prop === prop)?.keys ?? [];
const good = (a: RigAnimation): boolean => validateAnimation(a).length === 0;

// ---- 数の丸め・読み戻し ----
{
  let bad = '';
  for (const kind of Object.keys(VALUES) as ValueKind[]) {
    const s = VALUES[kind];
    for (let i = 0; i < 4000 && !bad; i++) {
      const shown = Math.round(between(Math.max(s.min, -400), Math.min(s.max, 400)) * 100) / 100 || 0;
      const inner = innerOf(kind, shown);
      if (shownOf(kind, inner) !== shown || Number(fmtValue(kind, inner)) !== (kind === 'z' ? Number(shown.toFixed(0)) : shown) && kind !== 'z') bad = `${kind} ${shown} → ${inner} → ${fmtValue(kind, inner)}`;
      if (innerOf(kind, shownOf(kind, inner)) !== inner) bad = `${kind} ${shown} の 2 度目`;
    }
  }
  check('入れた数（小数 2 桁まで）が、どの種類でもそのまま読み戻せる（7 種 × 4,000 個）', bad === '', bad);
  check('範囲の外は端で止まる（幅は 1 % から・透明度は 0〜100 %）', near(innerOf('sx', -5), 0.01) && innerOf('alpha', 130) === 1 && innerOf('alpha', -3) === 0 && innerOf('z', 999) === Z_LIMIT && innerOf('z', -999) === -Z_LIMIT);
  check('出し方: 角度は小数 1 桁から・大きさは整数から', withUnit('rot', -32.5) === '-32.5°' && withUnit('rot', 0) === '0.0°' && withUnit('sx', 1) === '100%' && withUnit('tx', 0.125) === '12.5%' && fmtValue('rot', 12.345) === '12.35' && fmtValue('sy', 1.055) === '105.5');
  check('-0 と、2 桁で 0 になる負の数は「0」', fmtValue('rot', -0) === '0.0' && fmtValue('rot', -0.0004) === '0.0' && fmtNum(-0.001, 0, 2) === '0' && fmtNum(NaN, 1, 2) === '0.0');
  check('字の後ろの 0 を落とす', fmtNum(1.5, 0, 3) === '1.5' && fmtNum(2, 0, 3) === '2' && fmtNum(0.33, 2, 3) === '0.33' && fmtNum(0.333, 2, 3) === '0.333' && fmtNum(100, 0, 0) === '100');
}
{
  const cases: [string, number | null][] = [
    ['-32.5', -32.5], ['−３２．５', -32.5], ['－１２', -12], ['ー5', -5], ['‐5', -5], ['–7', -7], ['+3', 3], ['.5', 0.5], ['5.', 5], [' 12 ', 12], ['12。5', 12.5],
    ['30°', 30], ['30 度', 30], ['110%', 110], ['１１０％', 110], ['2倍', 2],
    ['', null], ['   ', null], ['abc', null], ['1.2.3', null], ['--5', null], ['5-', null], ['1,200', null], ['°', null], ['１２あ', null], ['1e3', null], ['Infinity', null], ['NaN', null],
  ];
  for (const [text, want] of cases) check(`数を読む「${text}」→ ${want}`, parseNum(text) === want, String(parseNum(text)));
}

// ---- 縦の幅と目盛り ----
{
  let out = '', count = '', rest = '';
  for (let i = 0; i < 3000; i++) {
    const kind = GRAPH_KINDS[i % 5], scale = kind === 'rot' ? 10 ** between(-1, 2.4) : 10 ** between(-3, 0.4);
    const keys = randomKeys(1 + Math.floor(rnd() * 8), scale, kind === 'sx' || kind === 'sy' ? 1 : between(-1, 1) * scale), ax = fitAxis(kind, keys);
    for (let u = 0; u <= 120 && !out; u++) { const v = sampleKeys(keys, (2 * u) / 120); if (v < ax.lo - 1e-9 || v > ax.hi + 1e-9) out = `${kind} ${v} が ${ax.lo}〜${ax.hi} の外`; }
    if (ax.ticks.length < 3 || ax.ticks.length > 5 || new Set(ax.ticks.map((x) => x.label)).size !== ax.ticks.length) count = `${kind} ${ax.lo}〜${ax.hi} ${ax.ticks.map((x) => x.label).join()}`;
    if (ax.ticks.some((x) => x.v < ax.lo - 1e-9 || x.v > ax.hi + 1e-9)) count = `目盛りが幅の外 ${ax.ticks.map((x) => x.v).join()}`;
    const zero = kind === 'sx' || kind === 'sy' ? 1 : 0;
    if (zero >= ax.lo && zero <= ax.hi && (ax.hi - ax.lo) * VALUES[kind].scale < 200 && !ax.ticks.some((x) => x.rest)) rest = `${kind} ${ax.lo}〜${ax.hi} ${ax.ticks.map((x) => x.label).join()}`;
  }
  check('縦の幅: でたらめなキーと曲線 3,000 組で、線（行き過ぎも）が必ず入る', out === '', out);
  check('目盛りは必ず 3〜5 本・字が重ならない（同じ字が 2 つ無い）', count === '', count);
  check('幅の中に基準の値（0・大きさは 100 %）があれば、その線が目盛りに入る', rest === '', rest);
  const flat = fitAxis('rot', [{ t: 0, v: 30 }, { t: 1, v: 30 }]);
  check('動かない線: 10° の幅で真ん中に出る', near((flat.lo + flat.hi) / 2, 30) && flat.hi - flat.lo >= 10 - 1e-9 && flat.hi - flat.lo <= 20, `${flat.lo}〜${flat.hi}`);
  let cut = '', least = Infinity;
  for (let i = 0; i < 3000 && !cut; i++) {
    const keys = randomKeys(2 + Math.floor(rnd() * 6), 50), from = between(0, 1.7), to = from + between(0.1, 2 - from), part = fitAxis('rot', keys, from, to), all = fitAxis('rot', keys);
    for (let u = 0; u <= 60 && !cut; u++) { const v = sampleKeys(keys, from + ((to - from) * u) / 60); if (v < part.lo - 1e-9 || v > part.hi + 1e-9) cut = `${v} が ${part.lo}〜${part.hi} の外（${from}〜${to}）`; }
    if (part.ticks.length < 3 || part.ticks.length > 5) cut = `目盛り ${part.ticks.length} 本`;
    least = Math.min(least, (part.hi - part.lo) / (all.hi - all.lo));
  }
  check('時間を拡大した時: 見えている所の線が必ず入る（3,000 組）・目盛りは 3〜5 本', cut === '', cut);
  const small = [{ t: 0, v: 0 }, { t: 0.5, v: 300 }, { t: 1, v: 20 }, { t: 1.5, v: 24 }, { t: 2, v: 20 }];
  check('大きな動きの中の、小さな動きの所だけを見ると、縦も寄る', fitAxis('rot', small).hi - fitAxis('rot', small).lo > 300 && fitAxis('rot', small, 1, 2).hi - fitAxis('rot', small, 1, 2).lo <= 15 + 1e-9 && least < 0.2, `${least}`);
  const none = fitAxis('sx', []);
  check('キーの無い大きさは 100 % のまわり', none.lo < 1 && none.hi > 1 && none.ticks.some((x) => x.label === '100%' && x.rest));
  const ax = axisOf('rot', -30, 60);
  check('値 → 高さ → 値の往復・上が大きい', near(vOf(ax, yOf(ax, 12.3, 168), 168), 12.3, 1e-9) && yOf(ax, 60, 168) < yOf(ax, -30, 168) && near(yOf(ax, ax.hi, 168), 0) && near(yOf(ax, ax.lo, 168), 168));
  // 引いている間の幅（端を止めて広げる）と、幅の外へ引いた分
  let held = '';
  for (let i = 0; i < 6000 && !held; i++) {
    const kind = GRAPH_KINDS[i % 5], k = VALUES[kind].scale, lo = between(-400, 400) / k, hi = lo + 10 ** between(-2, 3) / k;
    for (const keep of ['lo', 'hi'] as const) {
      const w = axisOf(kind, lo, hi, keep);
      if (!near(w[keep], keep === 'lo' ? lo : hi) || w.lo > lo + 1e-9 || w.hi < hi - 1e-9 || w.ticks.length < 3 || w.ticks.length > 5) held = `${kind} ${lo}〜${hi} の ${keep} → ${w.lo}〜${w.hi}・目盛り ${w.ticks.length} 本`;
    }
  }
  check('端を止めて広げる: その端は動かない・元の幅が入る・目盛りは 3〜5 本（6,000 組）', held === '', held);
  let odd = '';
  for (let i = 0; i < 4000 && !odd; i++) {
    const w = axisOf(GRAPH_KINDS[i % 5], between(-90, 0), between(1, 90)), a = between(w.lo, w.hi), b = between(a, w.hi), dv = between(0, 3) * (w.hi - w.lo), room = w.hi - b, up = reach(w, a, b, dv), more = reach(w, a, b, dv + 0.01);
    const flip = { ...w, lo: -w.hi, hi: -w.lo };
    if (dv <= room ? up !== dv : up <= dv || !near(reach(w, a, b, room + 1e-7), room, 1e-6)) odd = `幅 ${w.lo}〜${w.hi} の ${a}〜${b} を ${dv} → ${up}`;
    if (more <= up || !near(reach(flip, -b, -a, -dv), -up, 1e-9 * Math.max(1, up))) odd = `向き・上下 ${dv} → ${up}・${more}`;
  }
  check('縦に引いた分: 幅の中はそのまま・外は続きから速くなる・戻る所が無い・上と下で同じ（4,000 組）', odd === '', odd);
  check('値を動かす物が無い時は、そのまま', reach(ax, Infinity, -Infinity, 500) === 500 && reach(ax, 0, 10, 0) === 0);
  let span = '';
  for (let i = 0; i < 2000 && !span; i++) {
    const c = randomCurve(), [lo, hi] = curveSpan(c);
    let a = 0, b = 1;
    for (let u = 1; u < 400; u++) { const y = bezierEase(c, u / 400); a = Math.min(a, y); b = Math.max(b, y); }
    if (a < lo - 1e-9 || b > hi + 1e-9 || lo < a - 0.02 || hi > b + 0.02) span = `${c.join()} ${lo}〜${hi} 実 ${a}〜${b}`;
  }
  check('曲線の下と上: でたらめな 2,000 個で、細かく読んだ値と合う', span === '', span);
}

// ---- 線の形 ----
{
  // path の字を読んで、sampleKeys と画素で比べる
  const read = (d: string): (([number, number, number, number, number, number, number, number]) | { h: number; v: number; x0: number })[] => {
    const out: (([number, number, number, number, number, number, number, number]) | { h: number; v: number; x0: number })[] = [];
    let x = 0, y = 0;
    for (const m of d.matchAll(/([MCHV])([^MCHV]*)/g)) {
      const n = m[2].trim().split(/\s+/).map(Number);
      if (m[1] === 'M') { x = n[0]; y = n[1]; } else if (m[1] === 'H') { out.push({ h: n[0], v: y, x0: x }); x = n[0]; } else if (m[1] === 'V') y = n[0];
      else { out.push([x, y, n[0], n[1], n[2], n[3], n[4], n[5]]); x = n[4]; y = n[5]; }
    }
    return out;
  };
  const X = (t: number): number => 10 + t * 200, Y = (v: number): number => 90 - v;
  let far = 0, detail = '';
  for (let i = 0; i < 400; i++) {
    const keys = randomKeys(2 + Math.floor(rnd() * 6), 40);
    for (const s of read(linePath(keys, X, Y, 0, 2))) {
      if (!Array.isArray(s)) { const m = (s.h + s.x0) / 2, v = Y(sampleKeys(keys, (m - 10) / 200)); if (s.h - s.x0 > 0.5 && Math.abs(v - s.v) > far) { far = Math.abs(v - s.v); detail = `平らな所 ${m}`; } continue; }
      for (let k = 1; k < 16; k++) {
        const u = k / 16, w = 1 - u, at = (j: 0 | 1): number => w * w * w * s[j] + 3 * w * w * u * s[2 + j] + 3 * w * u * u * s[4 + j] + u * u * u * s[6 + j];
        const x = at(0), slope = Math.abs(sampleKeys(keys, (x + 0.1 - 10) / 200) - sampleKeys(keys, (x - 0.1 - 10) / 200)) / 0.2;
        const e = Math.abs(at(1) - Y(sampleKeys(keys, (x - 10) / 200))) / Math.max(1, slope * 2);
        if (e > far) { far = e; detail = `x ${x.toFixed(2)} 曲線 ${at(1).toFixed(2)} 値 ${Y(sampleKeys(keys, (x - 10) / 200)).toFixed(2)}`; }
      }
    }
  }
  check('線の形が、動きの読み取り（sampleKeys）と同じ（400 本・ずれ 0.05 画素以内）', far <= 0.05, `${far.toFixed(4)} ${detail}`);
  const step = linePath([{ t: 0.5, v: 0, ease: 'step' }, { t: 1, v: 10 }], X, Y, 0, 2);
  check('止めて切り替え: 横へ進んでから縦に跳ぶ・前と後ろは平ら', step === 'M10 90H110H210V80H410', step);
  check('キーが無ければ空・1 つなら平らな 1 本', linePath([], X, Y, 0, 2) === '' && linePath([{ t: 1, v: 5 }], X, Y, 0, 2) === 'M10 85H210H410', linePath([{ t: 1, v: 5 }], X, Y, 0, 2));
}

// ---- 取っ手 ----
{
  const k0: Key = { t: 0.5, v: 10, curve: [0.25, 0.1, 0.75, 1.4] }, k1: Key = { t: 1.5, v: 30 };
  const hs = handlesOf(k0, k1)!;
  check('取っ手の場所 = 区間の中の割合', near(hs.at[0].t, 0.75) && near(hs.at[0].v, 12) && near(hs.at[1].t, 1.25) && near(hs.at[1].v, 38));
  check('変わり方だけのキーは、同じ形の曲線の所に出る・「止めて切り替え」には無い', near(handlesOf({ t: 0, v: 0 }, { t: 3, v: 9 })!.at[1].t, 2) && near(handlesOf({ t: 0, v: 0 }, { t: 3, v: 9 })!.at[1].v, 9) && handlesOf({ t: 0, v: 0, ease: 'step' }, k1) === null);
  let bad = '';
  for (let i = 0; i < 2000 && !bad; i++) {
    const a: Key = { t: between(0, 1), v: between(-90, 90), curve: randomCurve() }, b: Key = { t: a.t + between(0.05, 1), v: between(-90, 90) };
    if (Math.abs(b.v - a.v) < 0.5) continue;
    const c = a.curve!, h = handlesOf(a, b)!;
    for (const w of [1, 2] as const) { const back = bendTo(a, b, c, w, h.at[w - 1].t, h.at[w - 1].v); if (!back.every((x, j) => Math.abs(x - c[j]) <= 0.0011)) bad = `${c.join()} → ${back.join()}`; }
  }
  check('取っ手を今ある所へ引いても、曲線は変わらない（2,000 組）', bad === '', bad);
  const far = bendTo(k0, k1, k0.curve!, 2, 9, 500);
  check('範囲の外へ引くと、x は 0〜1・y は -1〜2 で止まる', far[2] === 1 && far[3] === 2 && bendTo(k0, k1, k0.curve!, 1, -9, -500)[0] === 0 && bendTo(k0, k1, k0.curve!, 1, -9, -500)[1] === -1 && far[0] === 0.25);
  const flat = bendTo({ t: 0, v: 5 }, { t: 1, v: 5 }, [0.2, 0.3, 0.7, 0.8], 1, 0.6, 99);
  check('前後の値が同じ所では、縦に引いても y はそのまま（x だけ変わる）', flat.join() === '0.6,0.3,0.7,0.8', flat.join());
  check('下がる区間（30 → 10）でも、上へ引くと形どおり', near(bendTo(k1.t > 0 ? { t: 0, v: 30 } : k1, { t: 1, v: 10 }, [0.3, 0, 0.7, 1], 1, 0.3, 40)[1], -0.5));
  const p = (a: [number, number]): string => a.map((x) => x.toFixed(4)).join();
  check('45 度の吸着: 0・45・90 度', p(snap45(0, 0, 0.5, 0.1)) === '0.5000,0.0000' && p(snap45(0, 0, 0.3, 0.32)) === '0.3100,0.3100' && p(snap45(1, 1, 0.98, 0.4)) === '1.0000,0.4000' && p(snap45(1, 1, 0.5, 0.45)) === '0.4750,0.4750' && p(snap45(0, 0, 0, 0)) === '0.0000,0.0000');
  check('取っ手を動かす: 反対の取っ手は変わらない・1/1000 に丸める', moveHandle([0.1, 0.2, 0.3, 0.4], 2, 0.55555, -3).join() === '0.1,0.2,0.556,-1');
}

// ---- 点の当たり ----
{
  const pt = (id: string, x: number, y: number): GraphPoint => ({ id, ref: ref('head', 'rot', x), kind: 'rot', t: x, v: y, x, y });
  const pts = [pt('a', 10, 10), pt('b', 20, 10), pt('c', 20.5, 10.5)];
  check('点の当たり: 近い方・届かなければ無し', hitPoint(pts, 12, 11, 9, new Set())?.id === 'a' && hitPoint(pts, 60, 60, 9, new Set()) === null && hitPoint(pts, 10, 18.9, 9, new Set())?.id === 'a' && hitPoint(pts, 10, 19.2, 9, new Set()) === null);
  check('重なった点: 選んでいる方が先に当たる', hitPoint(pts, 20.3, 10.3, 9, new Set(['b']))?.id === 'b' && hitPoint(pts, 20.3, 10.3, 9, new Set(['c']))?.id === 'c' && hitPoint([pt('a', 5, 5), pt('b', 5, 5)], 5, 5, 9, new Set())?.id === 'b');
  check('四角で選ぶ: 引く向きによらない・縁も入る', pointsIn(pts, 25, 15, 15, 5).map((q) => q.id).join() === 'b,c' && pointsIn(pts, 0, 0, 20, 10).map((q) => q.id).join() === 'a,b' && pointsIn(pts, 30, 30, 40, 40).length === 0);
}

// ---- キーを打つ ----
{
  const a = track(base(), 'head', 'rot', [{ t: 0, v: 0, ease: 'in' }, { t: 1, v: 20 }]);
  const b = putValue(a, boneRow('head', 'rot'), 0.5, 12.5);
  check('数を入れると、その時刻にキーが 1 つ増え、変わり方は前のキーの物', keysOf(b, 'head', 'rot').length === 3 && keysOf(b, 'head', 'rot')[1].v === 12.5 && keysOf(b, 'head', 'rot')[1].ease === 'in' && good(b));
  check('同じ時刻に同じ値なら、元の動きのまま（空の 1 手を積まない）', putValue(b, boneRow('head', 'rot'), 0.5, 12.5) === b && putValue(a, boneRow('head', 'rot'), 1, 20) === a);
  check('ほかの項目は触らない（横だけ打てば、回すは増えない）', (() => { const c = putValue(a, boneRow('head', 'tx'), 0.5, 0.1); return keysOf(c, 'head', 'rot') === keysOf(a, 'head', 'rot') && keysOf(c, 'head', 'tx').length === 1 && good(c); })());
  check('大きさは 0 以下にならない・数でない値は何もしない', (() => { const c = putValue(a, boneRow('head', 'sx'), 0.5, 0); return keysOf(c, 'head', 'sx')[0].v > 0 && good(c); })() && putValue(a, boneRow('head', 'rot'), 0.5, NaN) === a);
  const loop = track(base(true), 'head', 'rot', [{ t: 0, v: 5 }, { t: 1, v: 20 }, { t: 2, v: 5 }]);
  const seam = putValue(loop, boneRow('head', 'rot'), 2, -8);
  check('繰り返す動きの終わりに打つと、頭も同じ値になる', keysOf(seam, 'head', 'rot')[0].v === -8 && keysOf(seam, 'head', 'rot')[2].v === -8 && good(seam));
  check('透明度の行にも打てる・差し替えの行には打たない', putValue(a, { kind: 'alpha', slot: 'head' }, 0.5, 2).slotTracks?.[0].alpha?.[0].v === 1 && putValue(a, { kind: 'swap', slot: 'head' }, 0.5, 1) === a);
  // ◆（骨の全部）
  const two = track(track(base(), 'hip', 'rot', [{ t: 0, v: 0 }, { t: 1, v: 10 }]), 'hip', 'ty', [{ t: 0, v: 0 }, { t: 1, v: 0.2 }]);
  const pose = sampleAnimation(two, 0.5), k = keyBone(two, 'hip', 0.5, (p) => pose.bones.hip[p]);
  check('◆: 動いている項目の全部に今の値で打つ・姿勢は変わらない', boneRefsAt(k, 'hip', 0.5).length === 2 && near(sampleAnimation(k, 0.5).bones.hip.ty, pose.bones.hip.ty) && keysOf(k, 'hip', 'tx').length === 0 && good(k));
  check('◆: 何も動いていない骨は「回す」だけ', boneRefsAt(keyBone(base(), 'head', 0.5, () => 0), 'head', 0.5).map(refId).join() === 'head|rot|0.500000');
  check('顔のつまみは、ずらすだけ（まぶたは縦だけ）・ほかの骨は 5 つ', propsOf('lidL').join() === 'ty' && propsOf('gaze').join() === 'tx,ty' && propsOf('faceTurn').join() === 'tx,ty' && propsOf('head').join() === 'rot,tx,ty,sx,sy');
  check('◆: 動いていない顔のつまみは、使う項目に打つ', keyBone(base(), 'gaze', 0.5, () => 0).tracks.map((tr) => tr.prop).join() === 'tx,ty' && keyBone(base(), 'lidR', 0.5, () => 0).tracks.map((tr) => tr.prop).join() === 'ty');
  check('◆ を押し直す（消す）と元どおりの数', boneRefsAt(deleteRefs(k, boneRefsAt(k, 'hip', 0.5)), 'hip', 0.5).length === 0);
}

// ---- 変わり方の相手 ----
{
  const a = setAlpha(setAlpha(setSwap(track(track(track(base(), 'head', 'rot', [{ t: 0, v: 0 }, { t: 0.5, v: 10 }, { t: 1, v: 20 }]), 'head', 'tx', [{ t: 0.25, v: 0 }, { t: 1, v: 0.1 }]), 'neck', 'rot', [{ t: 0, v: 0 }, { t: 1, v: 5 }]), 'mouth', 0.5, { shape: 'a' }), 'mouth', 0, 1), 'mouth', 1, 0);
  const ids = (r: { refs: readonly AnyRef[] }): string => r.refs.map(refId).join(' ');
  check('選んでいなければ、今の時刻までの最後のキー（この骨だけ）', ids(easeTargets(a, [], 'head', 0.7)) === 'head|rot|0.500000' && ids(easeTargets(a, [], 'head', 0.3)) === 'head|tx|0.250000' && !easeTargets(a, [], 'head', 0.7).picked);
  check('ちょうどキーの上なら、そのキー', ids(easeTargets(a, [], 'head', 0.5)) === 'head|rot|0.500000');
  check('最後のキーの後ろは「次」が無いので、その前のキー', ids(easeTargets(a, [], 'head', 1.6)) === 'head|rot|0.500000' && ids(easeTargets(a, [], 'neck', 2)) === 'neck|rot|0.000000', ids(easeTargets(a, [], 'head', 1.6)));
  check('同じ時刻に 2 つの項目があれば、どちらも', (() => { const b = putValue(a, boneRow('head', 'tx'), 0.5, 0.05); return ids(easeTargets(b, [], 'head', 0.6)) === 'head|rot|0.500000 head|tx|0.500000'; })());
  check('骨が無い・キーが無い・前に無い時は 0 個', easeTargets(a, [], null, 1).refs.length === 0 && easeTargets(a, [], 'tail', 1).refs.length === 0 && easeTargets(track(base(), 'head', 'rot', [{ t: 1, v: 0 }, { t: 2, v: 5 }]), [], 'head', 0.5).refs.length === 0);
  const pick: AnyRef[] = [ref('neck', 'rot', 0), ref('head', 'rot', 0.5), { kind: 'alpha', slot: 'mouth', t: 0 }, { kind: 'swap', slot: 'mouth', t: 0.5 }, ref('head', 'rot', 0.77)];
  const t = easeTargets(a, pick, 'head', 0);
  check('選んでいれば、その全部（骨をまたぐ・透明度も）。もう無いキーと差し替えは数えない', t.picked && ids(t) === 'neck|rot|0.000000 head|rot|0.500000 @mouth|alpha|0.000000', ids(t));
  check('差し替えだけを選んでいる時は 0 個（骨のキーに勝手に掛けない）', easeTargets(a, [{ kind: 'swap', slot: 'mouth', t: 0.5 }], 'head', 1).refs.length === 0 && easeTargets(a, [{ kind: 'swap', slot: 'mouth', t: 0.5 }], 'head', 1).picked);
}

// ---- 変わり方の今・掛ける ----
{
  let a = track(track(base(), 'head', 'rot', [{ t: 0, v: 0 }, { t: 0.5, v: 10 }, { t: 1, v: 20 }]), 'neck', 'rot', [{ t: 0, v: 0, ease: 'inOut' }, { t: 1, v: 5 }]);
  a = setAlpha(setAlpha(a, 'mouth', 0, 1), 'mouth', 1, 0);
  const three: AnyRef[] = [ref('head', 'rot', 0), ref('neck', 'rot', 0), { kind: 'alpha', slot: 'mouth', t: 0 }];
  check('書いていない変わり方 = なめらか', easeStateOf(a, three)?.ease === 'inOut' && easeStateOf(a, three)?.label === 'なめらか' && sameCurve(easeStateOf(a, three)?.shape, curveOfEase('inOut')));
  const mixed = setEase(a, [{ bone: 'neck', prop: 'rot', t: 0 }], 'step');
  const m = easeStateOf(mixed, three)!;
  check('ばらばら = いろいろ（札は 1 つも押されない・箱の形は 1 つ目の物）', m.label === 'いろいろ' && m.ease === null && m.curve === null && m.shape !== null);
  check('止めて切り替えの混ざり方が 1 つ目でも、箱の形は残りの物', easeStateOf(mixed, [three[1], three[0]])?.shape !== null);
  check('全部が止めて切り替えなら、箱の形は無い', easeStateOf(setEase(a, [{ bone: 'head', prop: 'rot', t: 0 }], 'step'), [three[0]])?.shape === null);
  check('次の無いキーは、変わり方の表示に混ぜない', easeStateOf(setEase(a, [{ bone: 'head', prop: 'rot', t: 1 }], 'step'), [three[0], ref('head', 'rot', 1)])?.ease === 'inOut' && easeStateOf(setEase(a, [{ bone: 'head', prop: 'rot', t: 1 }], 'step'), [ref('head', 'rot', 1)])?.ease === 'step');
  const curve: EaseCurve = [0.2, 1.4, 0.6, 1];
  const b = bendRefs(a, three, curve);
  const at = (x: RigAnimation): number[] => [sampleAnimation(x, 0.25).bones.head.rot, sampleAnimation(x, 0.5).bones.neck.rot, sampleAnimation(x, 0.5).slots.mouth.alpha ?? 1];
  const want = [10 * bezierEase(curve, 0.5), 5 * bezierEase(curve, 0.5), Math.min(1, Math.max(0, 1 - bezierEase(curve, 0.5)))];
  check('曲線が 3 個のキーに一度に掛かり、途中の姿勢が変わる', at(b).every((v, i) => near(v, want[i], 1e-6)) && !at(b).every((v, i) => near(v, at(a)[i], 0.1)) && good(b), `${at(b).join()} / ${want.join()}`);
  const st = easeStateOf(b, three)!;
  check('掛けた後は「自由な曲線」・見本の曲線なら見本の名前', st.label === '自由な曲線' && sameCurve(st.curve, curve) && easeStateOf(bendRefs(a, three, CURVE_PRESETS[3].curve), three)?.label === '行き過ぎて戻る');
  check('同じ形をもう一度掛けても、動きは同じ物のまま（空の 1 手を積まない）', bendRefs(b, three, curve) === b && EASE_CHOICES.every((e) => { const x = setEaseRefs(a, three, e.id); return setEaseRefs(x, three, e.id) === x; }));
  check('曲線を知らない古い読み手のための ease が付く・元の動きは書き換えない', keysOf(b, 'head', 'rot')[0].ease === 'out' && keysOf(a, 'head', 'rot')[0].curve === undefined);
  check('前からの変わり方と同じ形は、曲線を持たせない', EASE_CHOICES.every((e) => { const c = curveOfEase(e.id); return !c || (easeLike(cleanCurve(c)!) === e.id && keysOf(bendRefs(b, three, cleanCurve(c)!), 'head', 'rot')[0].curve === undefined); }) && easeLike([0.3, 0, 0.7, 1]) === null);
  check('5 つの札の文と並び', EASE_CHOICES.map((e) => e.label).join() === 'なめらか,一定,だんだん速く,だんだん遅く,止めて切り替え');
}

// ---- グラフの点を引く ----
{
  const a = track(track(base(), 'head', 'rot', [{ t: 0, v: 0 }, { t: 0.5, v: 10.04 }, { t: 1, v: 20 }]), 'head', 'tx', [{ t: 0.5, v: 0.1 }, { t: 1, v: 0 }]);
  const r = [ref('head', 'rot', 0.5), ref('head', 'tx', 0.5)];
  const d = dragKeys(a, r, 'rot', 0.25, 5.123, null);
  check('時刻と値が同時に動く・値は 0.1 にそろう・ほかの項目は時刻だけ', keysOf(d.anim, 'head', 'rot').map((k) => `${k.t}:${k.v}`).join(' ') === '0:0 0.75:15.2 1:20' && keysOf(d.anim, 'head', 'tx').map((k) => `${k.t}:${k.v}`).join(' ') === '0.75:0.1 1:0' && good(d.anim), JSON.stringify(d.anim.tracks));
  check('選びが、動いた後のキーを指す', d.refs.map(refId).join() === 'head|rot|0.750000,head|tx|0.750000' && d.refs.every((x) => refExists(d.anim, x)));
  check('値だけ・時刻だけ', keysOf(dragKeys(a, r, 'rot', 0, 1, null).anim, 'head', 'rot')[1].t === 0.5 && keysOf(dragKeys(a, r, 'rot', 0.25, 0, null).anim, 'head', 'rot')[1].v === 10.04 && dragKeys(a, r, 'rot', 0, 0, null).anim === a);
  check('可動域で止まる', keysOf(dragKeys(a, [r[0]], 'rot', 0, 90, [-35, 35]).anim, 'head', 'rot')[1].v === 35 && keysOf(dragKeys(a, [r[0]], 'rot', 0, -90, [-35, 35]).anim, 'head', 'rot')[1].v === -35);
  const loop = track(base(true), 'head', 'rot', [{ t: 0, v: 5 }, { t: 1, v: 20 }, { t: 2, v: 5 }]);
  const s = dragKeys(loop, [ref('head', 'rot', 0)], 'rot', 0.5, 7, null);
  check('繰り返しの継ぎ目: 時刻は動かず、頭と終わりが同じ値で動く', keysOf(s.anim, 'head', 'rot').map((k) => `${k.t}:${k.v}`).join(' ') === '0:12 1:20 2:12' && good(s.anim));
  check('大きさは % で 0.1 にそろい、0 以下にならない', (() => { const x = track(base(), 'head', 'sx', [{ t: 0, v: 1 }]); return keysOf(dragKeys(x, [ref('head', 'sx', 0)], 'sx', 0, 0.12345, null).anim, 'head', 'sx')[0].v === 1.123 && keysOf(dragKeys(x, [ref('head', 'sx', 0)], 'sx', 0, -9, null).anim, 'head', 'sx')[0].v === 0.01; })());
  let bad = '';
  for (let i = 0; i < 1500 && !bad; i++) {
    let x = base(i % 2 === 0);
    for (const prop of GRAPH_KINDS) if (rnd() < 0.6) for (let j = 0; j < 4; j++) x = putValue(x, boneRow('hip', prop), between(0, 2), between(-1, 1));
    const refs = GRAPH_KINDS.flatMap((p) => keysOf(x, 'hip', p).filter(() => rnd() < 0.5).map((k) => ref('hip', p, k.t)));
    const kind = GRAPH_KINDS[Math.floor(rnd() * 5)], res = dragKeys(x, refs, kind, Math.round(between(-24, 24)) / 24, between(-2, 2), kind === 'rot' ? [-1, 1] : null);
    const wrong = validateAnimation(res.anim);
    if (wrong.length || !res.refs.every((q) => refExists(res.anim, q))) bad = wrong[0] ?? '指し方が切れた';
  }
  check('でたらめに 1,500 回引いても、動きが壊れない・選びが切れない', bad === '', bad);
}

// ---- 絵の選び方 ----
{
  const art = (...names: string[]): SlotContent => ({ active: 0, variants: names.map((name, i): Attachment => ({ id: `v${i}`, name, x: 0, y: 0, image: { width: 1, height: 1, data: new Uint8ClampedArray(4) } })) });
  const labels = (slot: string, c: SlotContent, cur = null as Parameters<typeof swapChoices>[2]): string => swapChoices(slot, c, cur).map((x) => x.label).join();
  check('口: そのまま・あいうえお・閉じ・絵の名前・出さない', labels('mouth', art('あ', 'い', 'ん')) === 'そのまま,あ,い,う,え,お,閉じ,あ,い,ん,出さない', labels('mouth', art('あ', 'い', 'ん')));
  check('目: 閉じの絵があれば「閉じ」', labels('eyeL', art('基本', '閉じ目')) === 'そのまま,閉じ,基本,閉じ目,出さない', labels('eyeL', art('基本', '閉じ目')));
  check('絵が 1 枚だけ: そのまま・出さない', labels('head', art('基本')) === 'そのまま,出さない' && labels('mouth', art('口')) === 'そのまま,出さない');
  check('一覧に無い今の指し方（半分だけの「あ」）も、選んだ物として出す', labels('mouth', art('あ', '閉じ'), { tag: 'open', shape: 'a', level: 0.3 }) === 'そのまま,あ（小）,あ,い,う,え,お,閉じ,あ,閉じ,出さない', labels('mouth', art('あ', '閉じ'), { tag: 'open', shape: 'a', level: 0.3 }));
  check('口の「あ」の形と、「あ」という名前の絵を、見出しで分けられる', swapChoices('mouth', art('あ', 'い'), null).map((x) => x.by ?? '-').join() === '-,shape,shape,shape,shape,shape,shape,name,name,-');
  const cur = setSwap(base(), 'mouth', 0, swapChoices('mouth', art('あ', 'い'), null)[1].want);
  check('口の「あ」は、形と印の両方が入る（形を知らない古い読み手のため）', JSON.stringify(cur.slotTracks?.[0].tags?.[0]) === '{"t":0,"tag":"open","shape":"a"}', JSON.stringify(cur.slotTracks));
}

// ---- 引いている間は見せるだけ・離したら 1 手（motion-gesture.ts）----
{
  const first = putValue(putValue(base(), boneRow('head', 'rot'), 0, 0), boneRow('head', 'rot'), 1, 20);
  /** 要る口だけの小さな store（commitMotion は、積んである物そのものなら積まずに、見せている姿を解く）。 */
  const make = () => {
    const past: RigAnimation[] = [], log: string[] = [];
    let saved = first;
    const s = {
      view: { studio: true, animId: first.id }, character: {}, motions: [first] as RigAnimation[],
      previewMotion(m: RigAnimation) { s.motions = [m]; log.push('見せる'); },
      commitMotion(m: RigAnimation, label: string) { if (m !== saved) { past.push(saved); saved = m; log.push(label); } s.motions = [m]; },
      undo() { saved = past.pop() ?? saved; s.motions = [saved]; },
    };
    return { s, past, log, g: motionGesture(s as unknown as RigStore) };
  };
  const put = (v: number) => (a: RigAnimation): RigAnimation => putValue(a, boneRow('head', 'rot'), 0.5, v);
  const head = (a: RigAnimation | null): string => (a ? keysOf(a, 'head', 'rot') : []).map((k) => `${k.t}:${k.v}`).join(' ');
  const a = make();
  a.g.preview(put(3)); a.g.preview(put(9));
  const mid = a.past.length === 0 && a.g.busy && head(a.s.motions[0]) === '0:0 0.5:9 1:20';
  a.g.commit('直す');
  check('見せている間は積まない・決めると 1 手だけ', mid && a.past.length === 1 && !a.g.busy && head(a.s.motions[0]) === '0:0 0.5:9 1:20' && a.log.filter((x) => x === '直す').length === 1);
  const b = make();
  b.g.preview(put(9)); b.g.cancel();
  check('やめると、直し始める前の動きそのものに戻る・積まない', b.s.motions[0] === first && b.past.length === 0 && !b.g.busy);
  const c = make();
  c.g.commit('1', put(5)); c.g.preview(put(9)); c.s.undo(); c.g.cancel();
  check('見せている途中で「元に戻す」が入ったら、やめても古い姿を積み直さない', c.s.motions[0] === first && c.past.length === 0);
  const d = make();
  d.g.commit('同じ', (x) => x);
  check('何も変わらない直しは積まない', d.past.length === 0 && d.s.motions[0] === first);
  d.g.commit('同じ中身', (x) => structuredClone(x));
  check('中身の同じ新しい物でも積まない', d.past.length === 0 && d.s.motions[0] === first);
  const e = make();
  e.s.view.studio = false;
  check('スタジオの外では何もしない', e.g.motion() === null && e.g.preview(put(9)) === null && e.g.commit('x', put(9)) === null && e.log.length === 0);
}

// ---- 引くと動く骨 ----
{
  const say = (b: string): string => pulledBones(b).join('+');
  check('引くと動く骨: 手と足は上の 2 本・ひじ・ひざ・首・頭・胸は 1 つ根元・腰は全身', ['handR', 'footL', 'armLowerR', 'legLowerL', 'neck', 'head', 'chest', 'hip'].map(say).join() === 'armUpperR+armLowerR,legUpperL+legLowerL,armUpperR,legUpperL,chest,neck,hip,root', ['handR', 'footL', 'armLowerR', 'legLowerL', 'neck', 'head', 'chest', 'hip'].map(say).join());
  check('引くと動く骨: 自分が動く物・引けない物・知らない骨は空', ['root', 'armUpperL', 'hairFront', 'gaze', 'x'].every((b) => pulledBones(b).length === 0));
  // 本当に引いて、値の変わった骨と比べる
  const FRONT = BUILTIN_TEMPLATES.find((t) => t.id === 'front-standard')!, c = buildMannequin(FRONT), still = { bones: {}, slots: {} }, j = jointWorld(c, FRONT, still);
  const bad = ['handR', 'footL', 'armLowerR', 'legLowerL', 'neck', 'head', 'chest', 'hip'].filter((b) => {
    const to = dragJoint(c, FRONT, still, b, { x: j[b].x + 12, y: j[b].y - 9 }, { limits: null, pins: [] }), moved = changedBones(still, to).filter((x) => x !== b);
    return !moved.length || [...moved].sort().join() !== pulledBones(b).sort().join();
  });
  check('引くと動く骨: 本当に引いて動いた骨と同じ', bad.length === 0, bad.join());
}

console.log(`\n${passes} 件 PASS・${failures} 件 FAIL`);
if (failures > 0) process.exit(1);
