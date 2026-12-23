// 演じた姿勢の列 → 自分の動き（RigAnimation）。契約は docs/assetmaker/pro-contract.md §4 の「録り」。DOM も時計も持たない・渡された姿勢は書き換えない。
// 1) push: 不規則な間隔（20〜60 回/秒）の姿勢を、骨と項目ごとの列にためる
// 2) finish: 決まった細かさ（fps）の格子にそろえ、許す差に収まる少ないキーへ間引く（key-reduce.ts）。口は声と同じ間引き（src/voice の thinMouth）を通す
import { LID_SHUT } from '../face/params.ts';
import { boneDef, isFaceControl } from '../family.ts';
import { reduceKeys } from '../key-reduce.ts';
import { lipSyncMotion, MOUTH_SLOT } from '../lipsync.ts';
import { normDeg } from '../math.ts';
import { newMotion } from '../motion-edit.ts';
import { KEY_SNAP, MOTION_MAX_SECONDS, MOTION_MIN_SECONDS } from '../pose-types.ts';
import { REST_BONE } from '../types.ts';
import type { BoneProp, BoneTrack, FramePose, Key, MouthKey, RigAnimation, RigCharacter, RigFamily, RigView, SlotTrack } from '../types.ts';
import { cleanMouthOptions, MOUTH_OPTIONS, thinMouth } from '../../voice/index.ts';
import type { MouthOptions, MouthPiece } from '../../voice/index.ts';
import type { RecordOptions } from './types.ts';

/** 間引きの許す差（thin 1 の時）: 角度（度）・顔のつまみ・位置（体の大きさの比）・倍率。 */
const TOL_ROT = 0.35; const TOL_KNOB = 0.02; const TOL_MOVE = 0.0015; const TOL_SCALE = 0.02;
/** 1 本の動きのキーの数の上限（thin 1 以上。口も込み）。超える時は、収まるまで許す差を 1.25 倍ずつ広げる。口のキーが多くても、骨の分は KEYS_BONES 残す。 */
const KEYS = 600; const KEYS_BONES = 100;
/**
 * 広げるのは LOOSE 倍まで（もっと広げると、うなずきや首振りが丸ごと消える。上限を超えても、演技の方を残す）。
 * 震えている列（もとの許す差で 1 秒に SHAKE 個を超えるキーが要る = およそ 4 Hz より速い）だけは、上限に収まるまで広げる。
 */
const LOOSE = 6; const SHAKE = 12;
/** コマがこれより長く来なければ、穴とみなす（秒。タブを隠した間など）。 */
const HOLE = 0.25;
/** 口の印の上限（どの 1 秒にも）と、口を保つコマ数の上限（cleanMouthOptions の範囲）。 */
const MOUTH_PER_SECOND = 10; const HOLD_MAX = 6;

export interface RecordTarget {
  view: RigView; family: RigFamily; mouth?: Partial<MouthOptions>;
  /** 演じたキャラクター。口の絵が 1 枚だけの時に、口の骨の伸び縮みを、間引いた口に合わせて作り直す（lipSyncMotion と同じ）。 */
  character?: RigCharacter | null;
}
export interface Recorder { push(t: number, pose: FramePose): void; readonly seconds: number; finish(to: RecordTarget): RigAnimation | null }

interface Line { readonly bone: string; readonly prop: BoneProp; readonly v: number[] }

const PROPS: readonly BoneProp[] = ['rot', 'tx', 'ty', 'sx', 'sy'];
const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));
/** 許す差と、値の丸め（保存した時に長い数を残さない。丸めの分は、許す差から先に引いておく）。 */
const tolOf = ({ bone, prop }: Line): number => (prop === 'rot' ? TOL_ROT : prop === 'sx' || prop === 'sy' ? TOL_SCALE : isFaceControl(bone) ? TOL_KNOB : TOL_MOVE);
const gridOf = ({ bone, prop }: Line): number => (prop === 'rot' ? 1e3 : isFaceControl(bone) || prop === 'sx' || prop === 'sy' ? 1e4 : 1e5);

/** どこかの 1 秒に、口の印が多すぎる。 */
const crowded = (keys: readonly MouthKey[]): boolean => keys.some((k, i) => i >= MOUTH_PER_SECOND && k.t - keys[i - MOUTH_PER_SECOND].t < 1 - 1e-6);
/** 口の列 → 印。1 秒に 10 個を超える所があれば、口を保つ長さを延ばして選び直す。 */
function mouthKeys(frames: readonly MouthPiece[], duration: number, o?: Partial<MouthOptions>): MouthKey[] {
  const q = cleanMouthOptions({ ...MOUTH_OPTIONS, ...o });
  for (let hold = q.hold; ; hold++) {
    const keys = thinMouth(frames, duration, { ...q, hold });
    if (hold >= HOLD_MAX || !crowded(keys)) return keys;
  }
}

export function createRecorder(o: RecordOptions): Recorder {
  const name = o.name.trim() || '演じた動き';
  const fps = Number.isFinite(o.fps) ? clamp(o.fps, 1, 60) : 1 / KEY_SNAP; const thin = Number.isFinite(o.thin) ? clamp(o.thin, 0, 4) : 1;
  const times: number[] = []; const lines = new Map<string, Line>(); const mouth: MouthPiece[] = [];
  const last = (): number => (times.length ? times[times.length - 1] : 0);

  /** 列を、格子の時刻の値へ（間は直線）。角度は、近い回り方で続けてから結ぶ（-180〜180 をまたいでも回り込まない）。 */
  function onGrid(line: Line, grid: readonly number[]): number[] {
    const v = [...line.v]; const q = gridOf(line); const lid = line.bone === 'lidL' || line.bone === 'lidR';
    if (line.prop === 'rot') { v[0] = normDeg(v[0]); for (let i = 1; i < v.length; i++) v[i] = v[i - 1] + normDeg(v[i] - v[i - 1]); }
    let i = 0;
    const out = grid.map((t) => {
      while (i < times.length - 2 && times[i + 1] <= t) i++;
      const u = clamp((t - times[i]) / (times[i + 1] - times[i]), 0, 1);
      if (lid && u > 0 && u < 1 && times[i + 1] - times[i] > HOLE) return Math.min(v[i], v[i + 1]); // まばたきの途中の穴で、半目のまま止まらない
      return v[i] + (v[i + 1] - v[i]) * u;
    });
    // 1 コマより短いまばたきも、いちばん近い格子に残す
    if (lid) v.forEach((x, k) => { if (x >= LID_SHUT) { const at = Math.min(grid.length - 1, Math.round(times[k] * fps)); if (x > out[at]) out[at] = x; } });
    return out.map((x) => Math.round(x * q) / q);
  }

  const say = (t: number, shape: MouthPiece['shape'], level: number): void => { const b = mouth[mouth.length - 1]; if (!b || b.shape !== shape || b.level !== level) mouth.push({ t, shape, level }); };

  return {
    push(t, pose) {
      if (!Number.isFinite(t) || last() >= MOTION_MAX_SECONDS) return;
      const at = clamp(t, 0, MOTION_MAX_SECONDS); const n = times.length;
      if (n && !(at > last())) return; // 同じ時刻と逆戻りは飛ばす
      for (const [bone, p] of Object.entries(pose.bones)) {
        if (!boneDef(bone)) continue;
        for (const prop of PROPS) {
          const x = p[prop]; const id = `${bone}.${prop}`; let line = lines.get(id);
          if (!line) {
            if (!Number.isFinite(x) || x === REST_BONE[prop]) continue; // 動くまでは持たない（動いた時に、前を基準の値で埋める）
            line = { bone, prop, v: new Array<number>(n).fill(REST_BONE[prop]) }; lines.set(id, line);
          }
          line.v[n] = !Number.isFinite(x) ? line.v[n - 1] ?? REST_BONE[prop] : prop === 'sx' || prop === 'sy' ? Math.max(0.01, x) : x;
        }
      }
      if (n && at - last() > HOLE) say(last() + KEY_SNAP, 'n', 0); // 穴の間は、口を開けたままにしない
      times.push(at);
      for (const line of lines.values()) if (line.v.length <= n) line.v[n] = REST_BONE[line.prop]; // 姿勢に入っていない骨は基準のまま
      const m = pose.slots[MOUTH_SLOT]; const shape = m?.shape ?? 'n'; say(at, shape, shape === 'n' ? 0 : m?.level ?? 1);
    },
    get seconds() { return last(); },
    finish(to) {
      if (times.length < 2) return null;
      const duration = clamp(Math.ceil(last() / KEY_SNAP - 1e-3) * KEY_SNAP, MOTION_MIN_SECONDS, MOTION_MAX_SECONDS);
      const grid: number[] = [];
      for (let k = 0; k / fps < duration - 1e-6; k++) grid.push(k / fps);
      grid.push(duration);

      let slotTracks: SlotTrack[] = []; let talk: BoneTrack[] = []; let byMouth = new Set<string>();
      const marks = mouth.some((m) => m.shape !== 'n') ? mouthKeys(mouth, duration, to.mouth) : [];
      if (marks.some((m) => m.tag === 'open')) {
        const said = lipSyncMotion(to.view, { name, duration, mouth: marks, family: to.family, character: to.character });
        slotTracks = said.slotTracks ?? []; talk = said.tracks.filter((x) => lines.has(`${x.bone}.${x.prop}`)); // 下あごの無いキャラクターには、下あごのキーを入れない
        byMouth = new Set(talk.map((x) => x.bone));
      } else if (marks.length) byMouth = new Set(['jaw', MOUTH_SLOT]); // 一瞬だけ開いて、間引きで消えた口。下あごと口の骨にも残さない
      const fixed = slotTracks.reduce((s, x) => s + (x.tags?.length ?? 0), 0) + talk.reduce((s, x) => s + x.keys.length, 0);

      const moving = [...lines.values()].map((line) => ({ line, v: onGrid(line, grid), tol: tolOf(line) * thin - 0.5 / gridOf(line) }))
        .filter(({ line, v, tol }) => !byMouth.has(line.bone) && v.some((x) => Math.abs(x - REST_BONE[line.prop]) > Math.max(0, tol))); // 動かなかった骨は入れない
      const reduce = ({ v, tol }: (typeof moving)[number], loose: number): Key[] => (thin === 0 && v.some((x) => x !== v[0])
        ? grid.map((t, i) => ({ t, v: v[i], ease: 'linear' })) : reduceKeys(grid.map((t, i) => ({ t, v: v[i] })), Math.max(0, tol * loose), { curve: true }));
      let keys = moving.map((m) => reduce(m, 1));
      const most = thin > 0 ? Math.max(KEYS_BONES, KEYS / Math.min(1, thin) - fixed) : Infinity;
      const shaky = keys.map((k) => k.length > Math.min(SHAKE, fps / 2) * duration);
      for (let loose = 1.25; loose < 1e3 && keys.reduce((s, k) => s + k.length, 0) > most; loose *= 1.25) {
        const wide = keys.map((k, i) => loose <= LOOSE || (shaky[i] && k.length > most / keys.length)); // 震えの列も、1 本の分け前まで減れば、そこで止める
        if (!wide.includes(true)) break;
        keys = keys.map((k, i) => (wide[i] ? reduce(moving[i], loose) : k));
      }
      const tracks: BoneTrack[] = [...moving.map(({ line }, i) => ({ bone: line.bone, prop: line.prop, keys: keys[i] })), ...talk];
      if (!tracks.length && !slotTracks.length) return null;
      return { ...newMotion(to.view, { name, duration, loop: false, family: to.family }), tracks, ...(slotTracks.length ? { slotTracks } : {}) };
    },
  };
}
