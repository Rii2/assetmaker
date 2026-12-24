// 控え（コピー）: キーか、今の時刻の姿勢の、最後にコピーした方。動きをまたいで残る（画面を閉じるまで）。貼る決まりは key-paste.ts。
import { sampleAnimation } from './anim.ts';
import { copyRefs, deleteRefs, listRefs, pasteClip } from './key-ops.ts';
import { mirrorBone } from './motion-turn.ts';
import { keepStart, setKeysAt, snapMotionTime } from './motion-edit.ts';
import { mirrorPose } from './pose-edit.ts';
import { KEY_SNAP, MOTION_MAX_SECONDS } from './pose-types.ts';
import type { KeyClip } from './pose-types.ts';
import type { FramePose, RigAnimation, RigFamily, RigView } from './types.ts';
import { poseDiffBones } from './ui-motion-model.ts';
import { secText, withOwn } from './ui-timeline-ctx.ts';
import type { TlCtx } from './ui-timeline-ctx.ts';

const PROPS = ['rot', 'tx', 'ty', 'sx', 'sy'] as const;
type Held = { kind: 'keys'; clip: KeyClip; n: number } | { kind: 'pose'; view: RigView; family: RigFamily; pose: FramePose };

export interface ClipState { has: boolean; keys: boolean; ok: boolean; why: string }
export interface TlClip {
  /** キーを選んでいればそのキー・選んでいなければ今の時刻の姿勢。 */
  copy(): void;
  cut(): void;
  /** 最後にコピーした方を貼る。mirror = 左右を入れ替えて・at = 時刻（省略 = 今）。 */
  paste(mirror: boolean, at?: number): void;
  /** 選んだ所のすぐ後ろへ、同じ物を足す（控えは変えない）。 */
  duplicate(): void;
  /** 今の時刻の姿勢を左右に写す。 */
  mirrorNow(): void;
  /** 控えがあるか・キーの控えか（違えば姿勢）・貼れるか（貼れなければ、その理由）。 */
  state(): ClipState;
}

/** 姿勢の左右を入れ替える。横向きは、奥と手前の手足を入れ替えるだけ（角度の向きは同じ）。 */
function turned(pose: FramePose, view: RigView): FramePose {
  if (view !== 'side') return mirrorPose(pose, view);
  return { ...pose, bones: Object.fromEntries(Object.entries(pose.bones).map(([id, b]) => [mirrorBone(id, 'rot', view).bone, b])) };
}

/** onChange = 控えが変わった（貼り付けのボタンを直す）。 */
export function createClip(ctx: TlCtx, onChange: () => void): TlClip {
  const { actions, keys } = ctx;
  let held: Held | null = null;
  const hold = (h: Held): void => { held = h; onChange(); };

  /** to の中で、今の時刻の姿勢と違う骨にキーを打つ。 */
  function keyChanged(a: RigAnimation, t: number, to: FramePose, label: string, none: string): void {
    const bones = poseDiffBones(sampleAnimation(a, t), to);
    if (!bones.length) { actions.toast(none); return; }
    ctx.commit(keepStart(a, setKeysAt(a, t, to, bones, { props: PROPS })), label); // hip などの tx・ty・sx・sy も写す
  }
  /** 選んだキーの控え。合図を選んでいて、まだ自分の合図が無ければ、写してから。 */
  function take(): { clip: KeyClip; n: number } | null {
    const a = ctx.anim(), clip = a && copyRefs(withOwn(ctx, a, keys.refs), keys.refs);
    return clip ? { clip, n: keys.refs.length } : null;
  }
  function state(): ClipState {
    const k = held?.kind === 'keys';
    if (!held) return { has: false, keys: k, ok: false, why: 'まだコピーしていません' };
    if (held.kind === 'pose' && (held.view !== ctx.view() || held.family !== ctx.family())) return { has: true, keys: k, ok: false, why: 'コピーした姿勢と、向きか骨格の型が違います' };
    return { has: true, keys: k, ok: true, why: '' };
  }
  function put(clip: KeyClip, at: number, mirror: boolean, label: string): void {
    const a = ctx.anim();
    if (!a) return;
    // 自動の合図しか無い動きに合図を貼る時は、先に写す（貼った物だけになって、自動の合図が消えないように）
    const own = clip.events.length ? ctx.own(a) : a, base = at > own.duration + 1e-6 ? { ...own, duration: at } : own, r = pasteClip(base, clip, at, { mirror });
    if (typeof r === 'string') { actions.toast(r, 'error'); return; }
    if (!r.refs.length) { actions.toast('動きの長さをはみ出すので、1 つも貼れませんでした。前の時刻へ動かすか、長さを伸ばしてから貼ってください', 'error'); return; }
    ctx.commit(r.anim, label, r.refs);
    const longer = r.anim.duration > a.duration + 1e-6 ? `動きの長さを ${secText(r.anim.duration)} 秒に伸ばしました。` : '';
    const lost = r.dropped ? `はみ出した ${r.dropped} 個のキーは、入りませんでした` : '';
    if (longer || lost) actions.toast(longer + lost);
  }

  return {
    state,
    copy() {
      const a = ctx.anim(), got = a && keys.refs.length ? take() : null;
      if (!a) return;
      if (got) { hold({ kind: 'keys', ...got }); actions.toast(`キーを ${got.n} 個コピーしました`); return; }
      const p = sampleAnimation(a, ctx.now(a));
      hold({ kind: 'pose', view: ctx.view(), family: ctx.family(), pose: { bones: Object.fromEntries(Object.entries(p.bones).map(([k, v]) => [k, { ...v }])), slots: {} } });
      actions.toast('ポーズをコピーしました');
    },
    cut() {
      const a = ctx.anim(), got = a && keys.refs.length ? take() : null;
      if (!a || !got) { if (a) actions.toast('切り取るキーを選んでください'); return; }
      const base = withOwn(ctx, a, keys.refs), next = deleteRefs(base, keys.refs);
      hold({ kind: 'keys', ...got });
      ctx.commit(next, 'キーを切り取る', []);
      // 繰り返す動きの両端は、消しても継ぎ目の値で打ち直される
      actions.toast(`キーを ${got.n} 個切り取りました${a.loop && listRefs(next).length > listRefs(base).length - got.n ? '（繰り返しの初めと終わりのキーは残ります）' : ''}`);
    },
    paste(mirror, at) {
      const a = ctx.anim(), s = state();
      if (!a) return;
      if (!held || !s.ok) { actions.toast(held ? `貼り付けられません。${s.why}` : 'まだコピーしていません。キーを選ぶか、時刻を合わせてからコピーしてください'); return; }
      const t = snapMotionTime(a, at ?? ctx.now(a));
      if (held.kind === 'keys') { put(held.clip, t, mirror, mirror ? '左右を入れ替えて貼り付ける' : 'キーを貼り付ける'); return; }
      keyChanged(a, t, mirror ? turned(held.pose, held.view) : held.pose, mirror ? '左右を入れ替えて貼り付ける' : 'ポーズを貼り付ける', '変わる骨がありません');
    },
    duplicate() {
      const a = ctx.anim(), got = a && keys.refs.length ? take() : null;
      if (!a || !got) { if (a) actions.toast('足すキーを選んでください'); return; }
      // すぐ後ろが動きの外なら、1 回きりは長さを伸ばして足す（終わりへ寄せて貼ると、選んだ最後のキーを上書きしてしまう）
      const at = Math.max(...keys.refs.map((r) => r.t)) + KEY_SNAP;
      if (at > (a.loop ? a.duration : MOTION_MAX_SECONDS) + 1e-6) { actions.toast(a.loop ? '選んだキーが動きの終わりにあるので、後ろに足せません。長さを伸ばすか、終わりのキーを外して選んでください' : `動きは ${MOTION_MAX_SECONDS} 秒までなので、これより後ろには足せません`, 'error'); return; }
      put(got.clip, at, false, '同じキーを足す');
    },
    mirrorNow() {
      const a = ctx.anim();
      if (!a || ctx.view() === 'side') return;
      const t = ctx.now(a);
      keyChanged(a, t, mirrorPose(sampleAnimation(a, t), ctx.view()), '左右を写す', '左右で同じ姿勢です');
    },
  };
}
