// ポーズ集: 組み込みのポーズ（presets/poses.ts）と、自分で覚えたポーズ（pose-store.ts）を、今の時刻に当てる・覚える・整理する。
import { sampleAnimation } from './anim.ts';
import { motionFits } from './family.ts';
import type { ZKey } from './key-rows.ts';
import { stateAt } from './key-split.ts';
import { applyPoseAt, keepStart } from './motion-edit.ts';
import { createPoseStore } from './pose-store.ts';
import type { PoseStore } from './pose-store.ts';
import { POSE_MAX } from './pose-types.ts';
import type { SavedPose } from './pose-types.ts';
import { POSE_LIBRARY } from './presets/poses.ts';
import { heldTime, setAlpha, setSwap, setZ, slotKeys } from './slot-keys.ts';
import type { FramePose, RigAnimation } from './types.ts';
import { showMenu } from './ui-a-kit.ts';
import type { MenuItem } from './ui-a-kit.ts';
import { h, inlineInput } from './ui-motion-dom.ts';
import { checkMotionName } from './ui-motion-model.ts';
import { ICON, iconBtn } from './ui-timeline-ctx.ts';
import type { TlCtx } from './ui-timeline-ctx.ts';
import { confirmBox, openCard } from './ui-timeline-pop.ts';

export interface TlPoses {
  /** 「ポーズ集 ▾」の中身を出す。 */
  open(from: HTMLElement): void;
}

/** 描く順までポーズの内の絵（斜めの「両手を上げる」が、腕と手を手前に出す）。描く順を決めていないポーズを後に当てたら、元へ戻す。ほかの絵の描く順は、使う人が決めた物なので触らない。 */
const POSE_Z = ['armLowerL', 'armLowerR', 'handL', 'handR'] as const;
/** 姿勢を時刻 t に当てる（骨と、姿勢に入っている絵の差し替え・透明度・描く順）。打つ物が無ければ null。 */
export function applyAll(a: RigAnimation, t: number, pose: FramePose): RigAnimation | null {
  let out = applyPoseAt(a, t, pose) ?? a;
  for (const [slot, s] of Object.entries(pose.slots)) {
    if (s.tag !== undefined || s.shape !== undefined || s.pick !== undefined) out = setSwap(out, slot, t, s);
    if (s.alpha !== undefined) out = setAlpha(out, slot, t, s.alpha);
    if (s.z !== undefined) out = setZ(out, slot, t, s.z);
  }
  for (const slot of POSE_Z) if (pose.slots[slot]?.z === undefined && stateAt(slotKeys<ZKey>(out, 'z', slot), heldTime(out, t))?.z) out = setZ(out, slot, t, 0);
  return out === a ? null : out;
}

export function createPoses(ctx: TlCtx, poses: PoseStore = createPoseStore()): TlPoses {
  const { actions } = ctx;
  const mine = (): SavedPose[] => poses.list().filter((p) => motionFits({ family: p.family, views: [p.view], builtin: false }, ctx.view(), ctx.family()));

  function use(pose: FramePose): void {
    const a = ctx.anim(), next = a && applyAll(a, ctx.now(a), pose);
    if (!a) return;
    if (!next) { actions.toast(Object.keys(pose.bones).length + Object.keys(pose.slots).length ? 'キーを打つ骨がありません' : 'もう「立つ」の姿です。ほかの時刻でポーズを付けると、ここは「立つ」のまま残ります'); return; }
    ctx.commit(keepStart(a, next), 'ポーズを当てる');
  }

  // ---- 覚える ----
  function keep(from: HTMLElement): void {
    const a = ctx.anim();
    if (!a) return;
    const pose = sampleAnimation(a, ctx.now(a)); // 窓を開いた時の姿勢
    const card = openCard(from, '今の姿勢を覚える', () => from.focus()), row = h('div', 'tl-card-row');
    const box = h('input', 'rg-input'), ok = h('button', 'btn btn-primary btn-sm', '覚える');
    box.type = 'text'; box.maxLength = 40; box.autocomplete = 'off';
    box.value = freeName();
    box.setAttribute('aria-label', 'ポーズの名前（40 字まで）');
    ok.type = 'button';
    const go = (): void => {
      const name = checkMotionName(box.value);
      if (!name) { box.focus(); return; }
      const full = poses.list().length >= POSE_MAX, got = poses.add({ name, family: ctx.family(), view: ctx.view(), pose });
      if (!got) { actions.toast(full ? `自分のポーズは ${POSE_MAX} 個までです。「自分のポーズを整理…」で、使わない物を消してください` : 'ブラウザの保存場所がいっぱいで、覚えられませんでした。使わない動きやポーズを消してから、もう一度試してください', 'error'); return; }
      card.close();
      actions.toast(`ポーズ「${got.name}」を覚えました。「ポーズ集」から当てられます`);
    };
    box.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); go(); } });
    ok.addEventListener('click', go);
    row.append(box, ok);
    card.body.append(row);
    requestAnimationFrame(() => box.select());
  }
  /** まだ使っていない「ポーズ N」。 */
  function freeName(): string {
    const used = new Set(poses.list().map((p) => p.name));
    let n = 1;
    while (used.has(`ポーズ ${n}`)) n++;
    return `ポーズ ${n}`;
  }

  // ---- 整理 ----
  function tidy(from: HTMLElement): void {
    const card = openCard(from, '自分のポーズ', () => { off(); from.focus(); }, () => off());
    const list = h('ul', 'tl-poses');
    card.body.append(list);
    /** 名前を直している物の id。 */
    let editing: string | null = null;
    function draw(focus?: string): void {
      const all = poses.list();
      if (!all.length) { card.close(); return; }
      list.replaceChildren(...all.map((p) => {
        const li = h('li', 'tl-pose'), fits = mine().some((m) => m.id === p.id);
        if (editing === p.id) {
          li.append(inlineInput(p.name, `「${p.name}」の新しい名前`, (v) => {
            editing = null;
            const to = v === null ? null : checkMotionName(v);
            if (to && to !== p.name) poses.rename(p.id, to); // 変わった知らせで描き直す
            draw(p.id);
          }));
          return li;
        }
        const name = h('span', 'tl-pose-n', p.name), ren = h('button', 'btn btn-ghost btn-sm', '名前'), del = iconBtn('tl-add', ICON.close, `「${p.name}」を消す`);
        name.title = p.name;
        if (!fits) name.append(h('small', undefined, '（この向きでは使えません）'));
        ren.type = 'button';
        ren.dataset.id = p.id;
        ren.setAttribute('aria-label', `「${p.name}」の名前を変える`);
        ren.addEventListener('click', () => { editing = p.id; draw(); });
        del.addEventListener('click', () => {
          void confirmBox(`自分のポーズ「${p.name}」を消しますか。元に戻せません。`, '消す', 'やめる', true).then((yes) => {
            if (yes) { const at = all.indexOf(p), next = all[at + 1] ?? all[at - 1]; poses.remove(p.id); draw(next?.id); } else del.focus();
          });
        });
        li.append(name, ren, del);
        return li;
      }));
      card.place();
      if (focus) list.querySelector<HTMLElement>(`[data-id="${CSS.escape(focus)}"]`)?.focus();
    }
    const off = poses.subscribe(() => { if (editing === null) draw(); });
    draw();
  }

  return {
    open(from) {
      if (!ctx.anim()) return;
      const item = (name: string, pose: FramePose): MenuItem => ({ label: name, run() { use(pose); } });
      const own = mine(), sep: MenuItem = { label: '', run() { /* 区切り */ }, sep: true };
      const built = POSE_LIBRARY.filter((p) => motionFits({ family: p.family ?? 'humanoid', views: p.views, builtin: true }, ctx.view(), ctx.family()));
      showMenu(from, [
        ...built.map((p) => item(p.name, p.pose)),
        ...(built.length ? [sep] : []),
        ...own.map((p) => item(p.name, p.pose)),
        ...(own.length ? [sep] : []),
        { label: '今の姿勢を覚える…', run() { keep(from); } },
        ...(poses.list().length ? [{ label: '自分のポーズを整理…', run() { tidy(from); } }] : []),
      ], 'ポーズ集');
    },
  };
}
