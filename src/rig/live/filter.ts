// 演技の値をなめらかにする（One-Euro フィルター）と、顔を見失った時の扱い。契約は docs/assetmaker/pro-contract.md §4。
// DOM も時計も持たない（時刻と間隔は呼ぶ側が渡す）。渡された値は書き換えない。
//
// One-Euro: 低い所を通すフィルターの境目の周波数（Hz）を、動きの速さに合わせて上げる。止まっている時は震えを消し、速く動いた時は遅れない。
//   境目 = 下限 + 効き × 速さ（1 秒あたりの変化）
// なめらかさ smooth（0〜1）からは、同じ比で下がっていく式で決める:
//   顔の向き・視線・まゆ・体: 下限 = 8 × 0.05^smooth（標準 0.5 で 1.8 Hz・1 で 0.4 Hz）、効き = 12 × (1/12)^smooth（標準で 3.5）
//   まぶたと口の開き:         下限 = 14 × 0.35^smooth（標準で 8.3 Hz）、効き = 20（まばたきと口は、いつも速く通す）
//   smooth = 0 は、まぶたの「閉じる線と開く線」のほかは、来た値をそのまま通す
import { LID_SHUT } from '../face/params.ts';
import { LIVE_REST } from './types.ts';
import type { LiveMouth, LiveParams } from './types.ts';

/** これより間が空いたら（秒。タブを隠して戻った時など）、飛ばずに 1/60 秒ずつ寄っていく。 */
const GAP = 0.25;
/** いったん閉じたまぶたは、ここを下回るまで開かない（閉じるのは LID_SHUT から）。 */
const LID_OPEN = 0.75;
/** 1 つの口の形を保つ長さ（秒）。境目での行ったり来たりを抑える。 */
const MOUTH_HOLD = 0.07;

type Channel = Exclude<keyof LiveParams, 'mouth'>;
const HEAD: readonly Channel[] = ['turnX', 'turnY', 'roll', 'browL', 'browR', 'browTilt', 'shiftX', 'shiftY', 'near'];
const GAZE: readonly Channel[] = ['gazeX', 'gazeY'];
const LIDS = ['lidL', 'lidR'] as const;
const ALL: readonly Channel[] = [...HEAD, ...GAZE, ...LIDS];
/** 速さを比べる時の物差し（ほかは -1〜1・roll は度）。 */
const spanOf = (k: Channel | 'level'): number => (k === 'roll' ? 25 : 1);

const finite = (v: number, or: number): number => (Number.isFinite(v) ? v : or);
const unit = (v: number): number => Math.min(1, Math.max(0, v));
/** 境目 hz の低域フィルターが、dt 秒で新しい値へ寄る割合。 */
const share = (hz: number, dt: number): number => { const k = 2 * Math.PI * hz * dt; return k / (1 + k); };

interface Line { value: number; last: number; speed: number }
/** 効かせ方: low = 境目の下限・gain = 速さの効き・edge = 速さの見積もりの境目（高いほど、動き出しに早く気づく）。 */
interface Tune { low: number; gain: number; edge: number }

export function createLiveFilter(): { step(p: LiveParams, dt: number, smooth: number): LiveParams; reset(): void } {
  const lines = new Map<Channel | 'level', Line>();
  let out: LiveParams | null = null;
  const shut = { lidL: false, lidR: false };
  let shape: LiveMouth['shape'] = 'n'; let held = 0; // held = 今の口の形になってからの秒

  /** 値をそのまま入れる（なめらかにしない）。 */
  function put(k: Channel | 'level', x: number): number {
    const l = lines.get(k);
    if (l) { l.value = x; l.last = x; l.speed = 0; } else lines.set(k, { value: x, last: x, speed: 0 });
    return x;
  }
  function run(k: Channel | 'level', x: number, dt: number, t: Tune | null): number {
    const l = lines.get(k);
    if (!l || !t) return put(k, x);
    const gap = dt > GAP; const go = gap ? 1 / 60 : dt;
    l.speed = gap ? 0 : l.speed + ((x - l.last) / spanOf(k) / dt - l.speed) * share(t.edge, dt);
    l.last = x;
    return l.value += (x - l.value) * share(t.low + t.gain * Math.abs(l.speed), go);
  }

  return {
    step(p, dt, smooth) {
      const was = out;
      if (was && !(dt > 0)) return was; // 同じ時刻・逆戻り・数でない間隔では動かさない
      const s = unit(finite(smooth, 0.5));
      const slow: Tune | null = s > 0 ? { low: 8 * 0.05 ** s, gain: 12 * (1 / 12) ** s, edge: 4 } : null;
      const quick: Tune | null = s > 0 ? { low: 14 * 0.35 ** s, gain: 20, edge: 12 } : null;
      const next: LiveParams = { ...(was ?? LIVE_REST) };
      for (const k of HEAD) next[k] = run(k, finite(p[k], next[k]), dt, slow);

      // まぶた: 閉じる時は、その場で閉じ切る（1〜2 コマのまばたきも落とさない）
      for (const k of LIDS) {
        const x = finite(p[k], next[k]);
        shut[k] = x >= (shut[k] ? LID_OPEN : LID_SHUT);
        next[k] = shut[k] ? put(k, 1) : run(k, x, dt, quick);
      }
      // 視線: 閉じかけの目からは黒目を読めず、下へ飛ぶ。両目が半分より閉じていくほど、前の向きのまま待つ
      const see = was && slow ? 1 - unit((Math.min(next.lidL, next.lidR) - 0.45) / 0.35) : 1; const eye = slow && { ...slow, edge: 8 };
      for (const k of GAZE) next[k] = run(k, next[k] + (finite(p[k], next[k]) - next[k]) * see, dt, eye);

      // 口: 形は 0.07 秒より細かく替えない。開きは速く追う
      const m = p.mouth; const open = m.shape !== 'n';
      held += dt > 0 ? dt : 0;
      if (m.shape !== shape && (!was || !quick || held >= MOUTH_HOLD)) { shape = m.shape; held = 0; }
      const level = run('level', open ? unit(finite(m.level, 0)) : 0, dt, quick);
      if (shape === 'n') next.mouth = { shape, level: 0 };
      else next.mouth = { shape, level: open ? Math.max(0.05, unit(level)) : was?.mouth.level || 0.05 }; // 閉じるのを待っている間は、前の開きのまま
      return out = next;
    },
    reset() { lines.clear(); out = null; shut.lidL = false; shut.lidR = false; shape = 'n'; held = 0; },
  };
}

// ---- 見失い ------------------------------------------------------------------------------------

/** 顔が見えなくなってから、最後の値のまま待つ秒と、そこから正面へ戻る秒。 */
const KEEP = 0.3; const BACK = 0.5;

/**
 * 顔の値の置き場。push(null, 時刻) = 顔が写っていない。push が来なくなった時も同じ扱いになる。
 * at の seen が false の間は、目を追えていない（自動のまばたきに任せる）。返す params は書き換えない。
 */
export function createLiveTracker(): { push(p: LiveParams | null, now: number): void; at(now: number): { params: LiveParams; seen: boolean } } {
  let last: LiveParams | null = null; let when = 0;
  return {
    push(p, now) { if (p && Number.isFinite(now)) { last = p; when = now; } },
    at(now) {
      const gone = now - when - KEEP;
      if (last && gone <= 1e-9) return { params: last, seen: true };
      if (!last || !(gone < BACK)) return { params: LIVE_REST, seen: false }; // 数でない時刻も、見失った後と同じ
      const u = gone / BACK; const k = 1 - u * u * (3 - 2 * u); const params: LiveParams = { ...LIVE_REST };
      for (const c of ALL) params[c] = LIVE_REST[c] + (last[c] - LIVE_REST[c]) * k;
      const level = last.mouth.level * k;
      if (last.mouth.shape !== 'n' && level >= 0.12) params.mouth = { shape: last.mouth.shape, level };
      return { params, seen: false };
    },
  };
}
