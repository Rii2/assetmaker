// 中央のステージ（契約 p9 §6・src/rig/ui-types.ts・仕様 p9-ui-spec.md §2）。
// <canvas> 1 枚に Canvas 2D で描く。再生の時刻・拡大と移動・骨と関節のドラッグ・下の帯・空のときの案内・ドロップはここが持つ。
// 自動の動きは auto.ts の stepAuto で 1 コマずつ進める（bakeFrames は使わない）。renderAt は時刻 0 から 1/60 秒刻みで同じ種から進め直す。
// スタジオ（view.studio && step 3 && 今の動きが自分の動き）: 再生を止め、姿勢 = その動きの今の時刻そのまま（自動の動きと接地は掛けない）。
// 関節を引く・回す取っ手・ピン・K でキー・可動域の弧・オニオンはここ（docs/assetmaker/studio-contract.md §3）。
import { deformOn } from './deform/plan.ts';
import { stagePose } from './deform/timeline.ts';
import './rig-stage.css';
import { sampleAnimation } from './anim.ts';
import { createAuto, stepAuto } from './auto.ts';
import type { AutoState } from './auto.ts';
import { setJoint } from './character.ts';
import { boneDef, boneOrder, childrenOf, boneLabel, slotDef, usedBones } from './family.ts';
import { limitsFor, widenLimits } from './limits.ts';
import { keyTimes, setKeysAt, snapMotionTime } from './motion-edit.ts';
import { changedBones, dragJoint, grabKind, jointWorld, rotateBone } from './pose-edit.ts';
import type { JointLimits } from './pose-types.ts';
import { solve } from './skeleton.ts';
import { BitmapCache, jointPositions, paint } from './stage-draw.ts';
import type { StudioMarks } from './stage-draw.ts';
import {
  accumulateRotation, advanceClock, canReusePose, createPrevTracker, clampToCanvas, fitView, HANDLE_HIT_R, HOLD_SECONDS, hitJoint, handlePoint, hitSlot, infoText, isRotatable, itemBox,
  limitHits, nudgeDelta, NUDGE_COMMIT_MS, onionTimes, rotStep, keyFlushesRot, sliderKeyTime, snapStudioTime, stepBone, studioBoneOrder, studioKeyTarget, timeText,
  toScreen, toWorld, togglePin, wheelFactor, zoomAt, zoomPercent, PINNABLE,
} from './stage-model.ts';
import type { Clock, LastPose, LimitHit, ViewXform } from './stage-model.ts';
import type { RigStage, RigStageDeps } from './ui-types.ts';
import type { FramePose, RigAnimation, RigCharacter, RigStageBg, SolvedPose, Vec2 } from './types.ts';

const BG_LIST: readonly { id: RigStageBg; name: string }[] = [
  { id: 'checker', name: '格子' }, { id: 'dark', name: '暗' }, { id: 'light', name: '明' }, { id: 'green', name: '緑' },
];
const SPEEDS: readonly number[] = [0.25, 0.5, 1, 2];
const SVG = {
  play: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.5v13l11-6.5z" fill="currentColor" stroke="none"/></svg>',
  pause: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="6.5" y="5.5" width="3.8" height="13" rx="1" fill="currentColor" stroke="none"/><rect x="13.7" y="5.5" width="3.8" height="13" rx="1" fill="currentColor" stroke="none"/></svg>',
  bones: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="6" cy="6" r="2.4"/><circle cx="18" cy="12" r="2.4"/><circle cx="8" cy="19" r="2.4"/><path d="M7.7 7.6l8.6 3M16.4 13.8l-6.8 4"/></svg>',
  minus: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 12h12"/></svg>',
  plus: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 12h12M12 6v12"/></svg>',
};
const PHYSICS_STEP = 1 / 60;
const EMPTY_POSE: FramePose = { bones: {}, slots: {} };

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', attrs: Record<string, string> = {}): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  return e;
}

/** 枠が元に戻す／やり直すの前に呼ぶ口（溜めた矢印の回転を先に 1 手にする）。 */
export type RigStageWithFlush = RigStage & { flushPending(): void };

export function createRigStage(deps: RigStageDeps): RigStageWithFlush {
  const { root, store, actions } = deps;

  // ---- DOM --------------------------------------------------------------------------------
  const wrap = el('div', 'rg-root');
  const viewEl = el('div', 'rg-view');
  const canvas = el('canvas', 'rg-canvas', { tabindex: '0', role: 'img', 'aria-label': 'キャラクターのプレビュー' });
  canvas.dataset.raf = '0';
  const info = el('div', 'rg-info');
  info.setAttribute('aria-live', 'off');
  const bgs = el('div', 'rg-bgs', { role: 'radiogroup', 'aria-label': '下地' });
  for (const b of BG_LIST) {
    const btn = el('button', `rg-bg rg-bg-${b.id}`, { type: 'button', role: 'radio', 'data-bg': b.id, 'data-tip': b.name, 'aria-label': `下地: ${b.name}` });
    btn.addEventListener('click', () => store.setView({ bg: b.id }));
    bgs.append(btn);
  }

  const empty = el('div', 'rg-empty');
  const eTitle = el('h2', 'rg-empty-title');
  eTitle.textContent = '絵に骨を入れて動かす';
  const eText = el('p', 'rg-empty-text');
  eText.textContent = '素体を選んで、絵を入れます';
  const eBtns = el('div', 'rg-empty-btns');
  const bSample = el('button', 'btn btn-secondary', { type: 'button' });
  bSample.textContent = 'サンプルで試す';
  const bPsd = el('button', 'btn btn-primary', { type: 'button' });
  bPsd.textContent = 'PSD を開く…';
  eBtns.append(bSample, bPsd);
  empty.append(eTitle, eText, eBtns);

  const dropHint = el('div', 'rg-drop-hint');
  dropHint.textContent = 'PSD・.amchar・PNG を入れられます';
  const live = el('div', 'rg-sr', { 'aria-live': 'polite', 'aria-atomic': 'true' });
  viewEl.append(canvas, info, bgs, empty, dropHint, live);

  const band = el('div', 'rg-band', { role: 'toolbar', 'aria-label': '再生' });
  const bPlay = el('button', 'rg-ibtn', { type: 'button', 'data-tip': '再生／停止（Space）', 'aria-label': '再生／停止' });
  const range = el('input', 'rg-scrub', { type: 'range', min: '0', max: '1', step: '0.01', value: '0', 'aria-label': '時刻' });
  const timeEl = el('span', 'rg-time');
  const speed = el('select', 'rg-speed', { 'aria-label': '速さ' });
  for (const s of SPEEDS) {
    const o = el('option');
    o.value = String(s);
    o.textContent = `${s}×`;
    speed.append(o);
  }
  const bBones = el('button', 'rg-ibtn rg-bonesbtn', { type: 'button', 'data-tip': '骨を表示（B）', 'aria-label': '骨を表示', 'aria-pressed': 'false' });
  bBones.innerHTML = SVG.bones;
  const sep = el('span', 'rg-sep');
  const zoomGroup = el('div', 'rg-zoom');
  const bMinus = el('button', 'rg-ibtn', { type: 'button', 'data-tip': '縮小', 'aria-label': '縮小' });
  bMinus.innerHTML = SVG.minus;
  const bPct = el('button', 'rg-pct', { type: 'button', 'data-tip': '100% にする', 'aria-label': '倍率を 100% にする' });
  const bPlus = el('button', 'rg-ibtn', { type: 'button', 'data-tip': '拡大', 'aria-label': '拡大' });
  bPlus.innerHTML = SVG.plus;
  const bFit = el('button', 'rg-fit', { type: 'button', 'data-tip': '全体を見る（ダブルクリック）', 'aria-label': '全体を見る' });
  bFit.textContent = '全体';
  zoomGroup.append(bMinus, bPct, bPlus, bFit);
  band.append(bPlay, range, timeEl, speed, bBones, sep, zoomGroup);

  /** タイムラインの置き場（再生の帯のすぐ上）。スタジオの間だけ見せる。 */
  const timelineHost = el('div', 'rg-timeline-host');
  timelineHost.hidden = true;
  wrap.append(viewEl, timelineHost, band);
  root.replaceChildren(wrap);

  const ctx = canvas.getContext('2d');

  // ---- 状態 -------------------------------------------------------------------------------
  let active = false;
  let disposed = false;
  let rafId = 0;
  let lastNow = 0;
  let cssW = 0;
  let cssH = 0;
  let dpr = window.devicePixelRatio || 1;
  let xf: ViewXform = { zoom: 1, ox: 0, oy: 0 };
  let userMoved = false;
  let pendingFit = true;
  let fitKey = '';
  let clock: Clock = { t: 0, hold: 0 };
  let auto: AutoState = createAuto(1);
  let solved: SolvedPose | null = null;
  let poseDirty = true;
  let drawDirty = true;
  let pointerScrub = false;
  let scrubUntil = 0;
  const isScrubbing = (): boolean => pointerScrub || performance.now() < scrubUntil;
  let spaceHeld = false;
  let spaceUsed = false;
  let hoverJoint: string | null = null;
  /** スタジオのドラッグ: pose = 関節を引く（dragJoint）・rot = 回す取っ手（rotateBone）。a0/p0/t = 押した時の動き・姿勢・時刻。 */
  interface StudioDrag {
    a0: RigAnimation; p0: FramePose; t: number; id: string; sx: number; sy: number; moved: boolean; a1: RigAnimation;
    limits: JointLimits | null;
  }
  let drag: null | { kind: 'joint'; id: string; base: RigCharacter; moved: boolean }
    | ({ kind: 'spose'; offset: Vec2; pinTargets: Record<string, Vec2> } & StudioDrag)
    | ({ kind: 'srot'; pivot: Vec2; last: Vec2; acc: number } & StudioDrag)
    | { kind: 'pan'; sx: number; sy: number; ox: number; oy: number; moved: boolean; pick: boolean; button: number } = null;
  let nudge: null | { base: RigCharacter; timer: number } = null;
  /** スタジオで矢印キーが溜めている回転（600 ms 止まったら 1 手として積む）。a0 = 溜め始めの動き。 */
  let rotNudge: null | { id: string; a0: RigAnimation; timer: number; animId: string | null; step: number; studio: boolean; tpl: string } = null;
  /** 可動域の端に当たった骨（最後の操作の結果）。 */
  let limitMarks: LimitHit[] = [];
  /** スタジオで今描いている姿勢と、オニオンの 2 枚。 */
  let studioPose: FramePose | null = null;
  let onionSolved: SolvedPose[] = [];
  let studioJoints: Record<string, Vec2> = {};
  let lastEmit = Number.NaN;
  /** 自分が previewMotion／commitMotion を呼んでいる間（その事件では弧を消さない）。 */
  let selfEmit = false;
  let dragPointer = -1;
  /** 関節を引く間の dragJoint の直前の結果（PoseEditOptions.prev）。ドラッグごと・Esc・取り消しで捨てる。 */
  const dragPrev = createPrevTracker();
  const timeSubs = new Set<(t: number) => void>();
  let lastTap = 0;
  const cache = new BitmapCache();
  let prev = { char: store.character, animId: store.view.animId, step: store.view.step, sel: store.view.selectedBone, studio: false };
  /** 直前に dt > 0 で進めた姿勢（止めている間の描き直しで揺れを戻さない）。 */
  let lastPose: LastPose | null = null;

  const anims = (): RigAnimation[] => deps.animations();
  /** スタジオで再生中なら止める（止めると時刻は格子に吸着する）。 */
  /** スタジオの時刻の吸着（今の動きのキー・長さに立てる）。 */
  const snapNow = (t: number): number => snapStudioTime(curMotion(), t, snapMotionTime);
  const stopStudioPlay = (): void => { if (studioOn() && store.view.playing) store.setView({ playing: false }); };
  const emitMotion = (fn: () => void): void => { selfEmit = true; try { fn(); } finally { selfEmit = false; } };
  const curMotion = (): RigAnimation | null => {
    const id = store.view.animId;
    return id ? store.motions.find((m) => m.id === id) ?? null : null;
  };
  const curAnim = (): RigAnimation | null => {
    const id = store.view.animId;
    return id ? curMotion() ?? anims().find((a) => a.id === id) ?? null : null;
  };
  const frozen = (): boolean => store.view.step === 2;
  /** スタジオ（ポーズ操作）か。 */
  const studioOn = (): boolean => !!store.character && store.view.studio && store.view.step === 3 && curMotion() !== null;
  const bonesShown = (): boolean => !!store.character && (frozen() || studioOn() || store.view.showBones);
  /** 引く前の姿勢 p0 が可動域の外なら、そこまで広げる（掴んだとたんに端へ飛ばないように）。 */
  const limitsNow = (p0: FramePose): JointLimits | null => (store.view.limitsOn ? widenLimits(limitsFor(store.template), p0) : null);
  /** スタジオで掴める骨（絵のある骨のうち grabKind が none でない物）。 */
  const grabIds = (c: RigCharacter): string[] => [...usedBones(c)].filter((b) => grabKind(b) !== 'none');
  const autoOff = (): boolean => { const a = store.view.auto; return !(a.breath > 0 || a.blink > 0 || a.sway > 0); };

  // ---- 描画 -------------------------------------------------------------------------------
  function resizeCanvas(): void {
    const r = viewEl.getBoundingClientRect();
    cssW = Math.max(0, Math.floor(r.width));
    cssH = Math.max(0, Math.floor(r.height));
    dpr = window.devicePixelRatio || 1;
    const w = Math.max(1, Math.round(cssW * dpr));
    const h = Math.max(1, Math.round(cssH * dpr));
    if (canvas.width !== w) canvas.width = w;
    if (canvas.height !== h) canvas.height = h;
    canvas.style.width = `${cssW}px`;
    canvas.style.height = `${cssH}px`;
  }

  function fit(): void {
    const c = store.character;
    if (!c) return;
    if (cssW <= 0 || cssH <= 0) { pendingFit = true; return; }
    xf = fitView(c.width, c.height, cssW, cssH);
    userMoved = false;
    pendingFit = false;
    drawDirty = true;
    syncZoomText();
  }

  function computePose(dt: number): void {
    const c = store.character;
    if (!c) { solved = null; return; }
    const t = store.template;
    const v = store.view;
    let pose: FramePose | null;
    const motion = studioOn() ? curMotion() : null;
    if (motion) {
      // スタジオ: その動きの今の時刻そのまま（自動の動きと接地は掛けない）
      studioPose = sampleAnimation(motion, clock.t);
      solved = solve(c, t, studioPose);
      studioJoints = jointWorld(c, t, studioPose, c.poseMatch);
      onionSolved = [];
      if (v.onion && !v.playing) {
        const { prev: pv, next: nx } = onionTimes(keyTimes(motion), clock.t);
        for (const at of [pv, nx]) if (at !== null) onionSolved.push(solve(c, t, sampleAnimation(motion, at)));
      }
      lastPose = null;
      return;
    }
    studioPose = null;
    onionSolved = [];
    if (frozen()) pose = null;
    else if (!deformOn(c) && canReusePose(lastPose, dt, clock.t, v.animId, curAnim())) pose = lastPose.pose;
    else {
      const anim = curAnim();
      if (!anim && autoOff()) pose = null;
      else if (deformOn(c)) pose = stagePose(c, t, anim, v.auto, clock.t); // 書き出しと同じ計算
      else {
        const base = anim ? sampleAnimation(anim, clock.t) : EMPTY_POSE;
        pose = stepAuto(auto, c, t, base, dt, v.auto);
      }
      lastPose = { pose, t: clock.t, animId: v.animId, anim };
    }
    solved = solve(c, t, pose);
  }

  function doPaint(): void {
    if (!ctx) return;
    const c = store.character;
    const cs = getComputedStyle(root);
    let bones: Parameters<typeof paint>[0]['bones'] = null;
    let studio: StudioMarks | null = null;
    const st = studioOn();
    if (c && solved && bonesShown()) {
      const used = usedBones(c);
      let ids: ReadonlySet<string> = used;
      const pos = jointPositions(c, store.template.joints, solved.bones, used);
      if (st) {
        const sel = store.view.selectedBone;
        const g = new Set(grabIds(c));
        if (sel && used.has(sel)) g.add(sel);
        ids = g;
        studio = studioMarks(c, pos);
      }
      bones = {
        ids,
        pos,
        selected: store.view.selectedBone,
        hover: hoverJoint,
        view: c.view,
        family: c.family,
        rootY: (c.joints.root ?? store.template.joints.root)?.y ?? null,
      };
    }
    let selectedBox: { x: number; y: number; w: number; h: number } | null = null;
    const sel = store.view.selectedSlot;
    if (c && solved && sel && (store.view.step === 2 || store.view.step === 3)) {
      const it = solved.items.find((i) => i.slot === sel);
      if (it) selectedBox = itemBox(it);
    }
    canvas.dataset.xf = [xf.zoom, xf.ox, xf.oy].map((n) => n.toFixed(4)).join(',');
    // 通しの試験の目印（スタジオの印を画素ではなく値で見る）
    canvas.dataset.studio = st ? '1' : '0';
    canvas.dataset.pins = st ? store.view.pins.join(',') : '';
    canvas.dataset.arcs = st ? limitMarks.map((m) => m.bone).join(',') : '';
    canvas.dataset.onion = String(st ? onionSolved.length : 0);
    canvas.dataset.handle = studio?.handle ? [studio.handle.from.x, studio.handle.from.y, studio.handle.to.x, studio.handle.to.y].map((n) => n.toFixed(1)).join(',') : '';
    canvas.dataset.joints = st ? JSON.stringify(Object.fromEntries(Object.entries(studioJoints).map(([k, v]) => [k, [Math.round(v.x * 10) / 10, Math.round(v.y * 10) / 10]]))) : '';
    paint({
      ctx, dpr, cssW, cssH, xf,
      canvasW: c?.width ?? 0, canvasH: c?.height ?? 0,
      bg: store.view.bg, solved, cache,
      accent: cs.getPropertyValue('--accent').trim() || '#5046e5',
      line: cs.getPropertyValue('--border-strong').trim() || '#cfd4dc',
      bones, selectedBox,
      onion: st ? onionSolved : [],
      studio,
    });
    drawDirty = false;
  }

  /** 骨 id の向きの目印（絵の座標）: 向き先（aim）の関節 → 子の関節 → 親から伸ばした先。無ければ null。 */
  function towardOf(id: string, pos: Readonly<Record<string, Vec2>>): Vec2 | null {
    const def = boneDef(id);
    const p = pos[id];
    if (!def || !p) return null;
    if (def.aim && pos[def.aim]) return pos[def.aim];
    for (const ch of childrenOf(id)) if (pos[ch]) return pos[ch];
    const q = def.parent ? pos[def.parent] : undefined;
    return q ? { x: 2 * p.x - q.x, y: 2 * p.y - q.y } : null;
  }
  /** 選んだ骨の回す取っ手（画面の座標）。回せない・位置が無いときは null。 */
  function handleFor(c: RigCharacter): { from: Vec2; to: Vec2 } | null {
    const sel = store.view.selectedBone;
    if (!sel || !isRotatable(sel) || !usedBones(c).has(sel)) return null;
    const p = studioJoints[sel];
    if (!p) return null;
    const tw = towardOf(sel, studioJoints);
    const from = toScreen(xf, p.x, p.y);
    const to = handlePoint(from, tw ? toScreen(xf, tw.x, tw.y) : null);
    return { from, to };
  }
  function studioMarks(c: RigCharacter, pos: Readonly<Record<string, Vec2>>): StudioMarks {
    const cs = getComputedStyle(root);
    const arcs: { at: Vec2; dir: number; edge: 'lo' | 'hi' }[] = [];
    for (const m of limitMarks) {
      const p = pos[m.bone] ?? studioJoints[m.bone];
      if (!p) continue;
      const tw = towardOf(m.bone, studioJoints);
      const a = toScreen(xf, p.x, p.y);
      const b = tw ? toScreen(xf, tw.x, tw.y) : { x: a.x, y: a.y - 1 };
      arcs.push({ at: p, dir: Math.atan2(b.y - a.y, b.x - a.x), edge: m.edge });
    }
    return {
      pins: store.view.pins.filter((p) => pos[p]).map((p) => pos[p]),
      arcs,
      handle: handleFor(c),
      warn: cs.getPropertyValue('--warn').trim() || '#b54708',
    };
  }

  // ---- 帯・案内の表示 -----------------------------------------------------------------------
  function syncZoomText(): void { bPct.textContent = zoomPercent(xf.zoom); }

  function syncTime(): void {
    const a = frozen() ? null : curAnim();
    const dur = a?.duration ?? 0;
    const txt = timeText(clock.t, dur);
    if (timeEl.textContent !== txt) timeEl.textContent = txt;
    const max = dur > 0 ? String(dur) : '1';
    if (range.max !== max) range.max = max;
    const stepWant = studioOn() ? 'any' : '0.01'; // スタジオの吸着は snapMotionTime が持つ（格子の外のキーにも立てる）
    if (range.step !== stepWant) range.step = stepWant;
    const val = String(dur > 0 ? Math.min(clock.t, dur) : 0);
    if (!isScrubbing() && range.value !== val) range.value = val;
    const fill = `${dur > 0 ? Math.min(100, Math.max(0, (clock.t / dur) * 100)).toFixed(2) : '0'}%`;
    if (range.style.getPropertyValue('--fill') !== fill) range.style.setProperty('--fill', fill);
    if (clock.t !== lastEmit) {
      lastEmit = clock.t;
      for (const cb of [...timeSubs]) cb(clock.t);
    }
  }

  function syncUi(): void {
    const c = store.character;
    const v = store.view;
    const has = !!c;
    empty.hidden = has;
    info.hidden = !has;
    bgs.hidden = !has;
    band.hidden = !has;
    wrap.classList.toggle('rg-has', has);
    if (c) info.textContent = infoText(store.template, c);
    for (const b of bgs.querySelectorAll<HTMLButtonElement>('.rg-bg')) b.setAttribute('aria-checked', String(b.dataset.bg === v.bg));
    const stop = frozen();
    const studio = studioOn();
    bPlay.innerHTML = v.playing && !stop ? SVG.pause : SVG.play;
    bPlay.setAttribute('aria-pressed', String(v.playing && !stop));
    const lock = '骨を直している間は止まります';
    for (const e of [bPlay, range, speed] as HTMLElement[]) {
      const dis = stop;
      (e as HTMLButtonElement).disabled = dis;
      e.classList.toggle('rg-locked', dis);
    }
    const labelWrap = (e: HTMLElement, tip: string): void => { e.setAttribute('data-tip', tip); };
    labelWrap(bPlay, stop ? lock : '再生／停止（Space）');
    labelWrap(range, stop ? lock : '時刻');
    labelWrap(speed, stop ? lock : '速さ');
    speed.value = String(v.speed);
    timelineHost.hidden = !studio;
    const shown = v.showBones || stop || studio;
    bBones.setAttribute('aria-pressed', String(shown));
    bBones.classList.toggle('on', shown);
    canvas.classList.toggle('rg-bones', bonesShown());
    // 段 ② とスタジオでは操作を受けるので application（① ③ ④ は img のまま）
    const op = (stop || studio) && has;
    const wantRole = op ? 'application' : 'img';
    const wantLabel = studio ? 'ポーズを付ける: 関節を引く・[ と ] で選ぶ・←→ で回す・P でピン・K でキー'
      : op ? '関節を選ぶ: [ と ]・動かす: 矢印（Shift で 10 px）' : 'キャラクターのプレビュー';
    if (canvas.getAttribute('role') !== wantRole) canvas.setAttribute('role', wantRole);
    if (canvas.getAttribute('aria-label') !== wantLabel) canvas.setAttribute('aria-label', wantLabel);
    syncTime();
    syncZoomText();
  }

  // ---- ストアの変化 ---------------------------------------------------------------------------
  function idleFor(list: RigAnimation[]): string | null {
    return (list.find((a) => a.id === 'idle' || a.id === 'side-idle') ?? list[0])?.id ?? null;
  }

  function onStore(what: string): void {
    if (disposed) return;
    if (rotNudge) {
      const v0 = store.view;
      if (v0.animId !== rotNudge.animId || v0.studio !== rotNudge.studio || v0.step !== rotNudge.step || store.template.id !== rotNudge.tpl) flushRot();
    }
    const c = store.character;
    const v = store.view;
    if (what === 'character' || what === 'template') {
      if (c !== prev.char) {
        if (what === 'character') cache.prune(c);
        const first = !prev.char && !!c;
        if (c) {
          const key = `${c.width}x${c.height}:${c.templateId}`;
          if (first || key !== fitKey) { fitKey = key; pendingFit = true; userMoved = false; }
        } else fitKey = '';
        // 入れた直後（または向きが変わって今のアニメーションが使えない）→ その向きの「待機」
        const list = anims();
        if (c && (first || (v.animId !== null && !list.some((a) => a.id === v.animId)))) {
          const id = idleFor(list);
          if (id !== null && id !== v.animId) store.setView({ animId: id });
        }
        if (first || !c) { clock = { t: 0, hold: 0 }; auto = createAuto(1); lastPose = null; }
        prev.char = c;
      }
    }
    if (what === 'view' || what === 'character') {
      if (v.animId !== prev.animId || (v.step === 2) !== (prev.step === 2)) { clock = { t: 0, hold: 0 }; auto = createAuto(1); lastPose = null; }
      prev.animId = v.animId;
      prev.step = v.step;
      if (v.selectedBone !== null && !c) store.setView({ selectedBone: null });
      if (v.selectedBone !== prev.sel) limitMarks = [];
      prev.sel = v.selectedBone;
    }
    if (what === 'motions' && !selfEmit) limitMarks = [];
    const stNow = studioOn();
    if (stNow) {
      // スタジオに入った時は止める。止まっている間は、時刻を格子に吸着・長さに収める（再生中は動かさない）
      if (!prev.studio && v.playing) store.setView({ playing: false });
      if (!store.view.playing) {
        const t = snapNow(clock.t);
        if (t !== clock.t || clock.hold !== 0) clock = { t, hold: 0 };
      }
    }
    prev.studio = stNow;
    poseDirty = true;
    drawDirty = true;
    if (pendingFit && cssW > 0) fit();
    syncUi();
    kick();
  }
  const unsub = store.subscribe(onStore);

  // ---- ループ ---------------------------------------------------------------------------------
  function kick(): void {
    if (!active || rafId || disposed) return;
    rafId = requestAnimationFrame(frame);
    canvas.dataset.raf = String(Number(canvas.dataset.raf) + 1);
  }

  function frame(now: number): void {
    rafId = 0;
    if (!active || disposed) return;
    const dt = Math.min(0.1, Math.max(0, (now - lastNow) / 1000));
    lastNow = now;
    const c = store.character;
    const v = store.view;
    if (c && !frozen() && v.playing && !isScrubbing()) {
      const anim = curAnim();
      const step = dt * v.speed;
      const before = clock;
      clock = advanceClock(clock, step, anim?.duration ?? 0, anim?.loop ?? true);
      computePose(step);
      poseDirty = false;
      drawDirty = true;
      if (clock.t !== before.t) syncTime();
    } else if (poseDirty) { computePose(0); poseDirty = false; }
    if (drawDirty) doPaint();
    kick();
  }

  // ---- 座標 -----------------------------------------------------------------------------------
  function localPoint(e: { clientX: number; clientY: number }): Vec2 {
    const r = canvas.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }
  function jointsNow(): Record<string, Vec2> {
    const c = store.character;
    if (!c || !solved) return {};
    return jointPositions(c, store.template.joints, solved.bones, usedBones(c));
  }
  function jointAt(sx: number, sy: number): string | null {
    const c = store.character;
    if (!c || !bonesShown()) return null;
    return hitJoint(jointsNow(), studioOn() ? grabIds(c) : usedBones(c), xf, sx, sy);
  }

  // ---- 拡大・移動 -----------------------------------------------------------------------------
  function setZoom(z: number, px: number, py: number): void {
    xf = zoomAt(xf, z, px, py);
    userMoved = true;
    drawDirty = true;
    syncZoomText();
    kick();
  }
  canvas.addEventListener('wheel', (e) => {
    if (!store.character) return;
    e.preventDefault();
    const p = localPoint(e);
    setZoom(xf.zoom * wheelFactor(e.deltaY, e.deltaMode), p.x, p.y);
  }, { passive: false });
  function togglePinFor(id: string): void {
    const c = store.character;
    const next = togglePin(store.view.pins, id);
    store.setView({ pins: next });
    const def = boneDef(id);
    if (c && def) live.textContent = `${boneLabel(c, id)}のピンを${next.includes(id) ? '付けました' : '外しました'}`;
  }
  canvas.addEventListener('dblclick', (e) => {
    e.preventDefault();
    if (studioOn()) {
      // スタジオ: 手先・足先の関節 = ピンの切り替え・ほかの関節 = 何もしない・空いた所 = 全体
      const p = localPoint(e);
      const id = jointAt(p.x, p.y);
      if (id) { if (PINNABLE.includes(id)) togglePinFor(id); return; }
    }
    fit();
    kick();
  });
  bFit.addEventListener('click', () => { fit(); kick(); });
  bMinus.addEventListener('click', () => setZoom(xf.zoom / 1.25, cssW / 2, cssH / 2));
  bPlus.addEventListener('click', () => setZoom(xf.zoom * 1.25, cssW / 2, cssH / 2));
  bPct.addEventListener('click', () => setZoom(1, cssW / 2, cssH / 2));

  // ---- 関節のドラッグ・パン・スロットを選ぶ -----------------------------------------------------
  /** スタジオで溜めた矢印キーの回転を 1 手として積む。 */
  function flushRot(): void {
    if (!rotNudge) return;
    window.clearTimeout(rotNudge.timer);
    const id = rotNudge.id; // 保留を始めた時の動き（今の動きとは限らない）
    rotNudge = null;
    const m = store.motions.find((x) => x.id === id);
    if (m) emitMotion(() => store.commitMotion(m, '骨を回す'));
  }

  function flushNudge(): void {
    flushRot();
    if (!nudge) return;
    window.clearTimeout(nudge.timer);
    const base = nudge.base;
    nudge = null;
    const cur = store.character;
    if (cur && cur !== base) store.commit(cur, '関節を動かす');
  }

  /** どこかを押した時（document の capture）: 溜めた矢印の 1 手（スタジオの回転・② の関節）を先に積む。 */
  const onDocPointerDown = (): void => { flushNudge(); };
  document.addEventListener('pointerdown', onDocPointerDown, true);
  document.addEventListener('input', onDocPointerDown, true);
  document.addEventListener('change', onDocPointerDown, true);

  canvas.addEventListener('pointerdown', (e) => {
    if (drag && e.pointerId !== dragPointer) return; // 引いている間の 2 本目の指は無視
    canvas.focus({ preventScroll: true });
    const c = store.character;
    if (!c) return;
    flushNudge();
    const p = localPoint(e);
    const wantPan = e.button === 1 || (e.button === 0 && spaceHeld);
    if (e.button !== 0 && e.button !== 1) return;
    if (e.button === 1) e.preventDefault();
    if (!wantPan && e.button === 0 && studioOn()) {
      stopStudioPlay();
      const m = curMotion();
      if (m) {
        const t = clock.t;
        const p0 = sampleAnimation(m, t);
        const limits = limitsNow(p0);
        limitMarks = [];
        dragPrev.reset();
        const base = { a0: m, p0, t, sx: p.x, sy: p.y, moved: false, a1: m, limits };
        const h = handleFor(c);
        const sel = store.view.selectedBone;
        const w0 = toWorld(xf, p.x, p.y);
        if (h && sel && Math.hypot(p.x - h.to.x, p.y - h.to.y) <= HANDLE_HIT_R) {
          const pivot = studioJoints[sel];
          if (pivot) {
            drag = { kind: 'srot', ...base, id: sel, pivot, last: w0, acc: 0 };
            dragPointer = e.pointerId;
            canvas.setPointerCapture(e.pointerId);
            e.preventDefault();
            return;
          }
        }
        const id = hitJoint(jointsNow(), grabIds(c), xf, p.x, p.y);
        if (id) {
          store.setView({ selectedBone: id });
          const jw = jointWorld(c, store.template, p0, c.poseMatch);
          const pinTargets: Record<string, Vec2> = {};
          for (const pin of store.view.pins) if (jw[pin]) pinTargets[pin] = jw[pin];
          drag = { kind: 'spose', ...base, id, offset: { x: jw[id].x - w0.x, y: jw[id].y - w0.y }, pinTargets };
          dragPointer = e.pointerId;
          canvas.setPointerCapture(e.pointerId);
          e.preventDefault();
          return;
        }
      }
    }
    if (!wantPan && e.button === 0 && frozen()) {
      const id = hitJoint(jointsNow(), usedBones(c), xf, p.x, p.y);
      if (id) {
        store.setView({ selectedBone: id });
        drag = { kind: 'joint', id, base: c, moved: false };
        dragPointer = e.pointerId;
        canvas.setPointerCapture(e.pointerId);
        e.preventDefault();
        return;
      }
    }
    if (wantPan) spaceUsed = true;
    dragPointer = e.pointerId;
    drag = { kind: 'pan', sx: e.clientX, sy: e.clientY, ox: xf.ox, oy: xf.oy, moved: false, pick: !wantPan && e.button === 0 && frozen(), button: e.button };
    canvas.setPointerCapture(e.pointerId);
    canvas.classList.add('rg-panning');
    e.preventDefault();
  });

  canvas.addEventListener('pointermove', (e) => {
    if (drag && e.pointerId !== dragPointer) return;
    const p = localPoint(e);
    if (drag?.kind === 'spose' || drag?.kind === 'srot') {
      const d = drag;
      const c = store.character;
      if (!c) return;
      if (!d.moved && Math.hypot(p.x - d.sx, p.y - d.sy) < 2) return;
      d.moved = true;
      const w = toWorld(xf, p.x, p.y);
      let pose: FramePose;
      let bones: string[];
      if (d.kind === 'spose') {
        pose = dragJoint(c, store.template, d.p0, d.id, { x: w.x + d.offset.x, y: w.y + d.offset.y }, {
          limits: d.limits, pins: store.view.pins, pinTargets: d.pinTargets, match: c.poseMatch, prev: dragPrev.get(),
        });
        dragPrev.set(pose);
        bones = changedBones(d.p0, pose);
      } else {
        d.acc = accumulateRotation(d.acc, d.pivot, d.last, w); // 前の move からの小さな差を積む（180 度で巻き戻さない）
        d.last = w;
        pose = rotateBone(d.p0, d.id, d.acc, d.limits);
        bones = changedBones(d.p0, pose).length ? [d.id] : [];
      }
      d.a1 = bones.length ? setKeysAt(d.a0, d.t, pose, bones) : d.a0;
      emitMotion(() => store.previewMotion(d.a1));
      limitMarks = limitHits(pose, d.limits, bones);
      drawDirty = true;
      kick();
      return;
    }
    if (drag?.kind === 'joint') {
      const c = drag.base;
      const w = toWorld(xf, p.x, p.y);
      const to = clampToCanvas(w, c.width, c.height);
      const next = setJoint(c, drag.id, to, { withChildren: e.shiftKey });
      if (next !== c || drag.moved) {
        drag.moved = true;
        store.preview(next);
      }
      return;
    }
    if (drag?.kind === 'pan') {
      const dx = e.clientX - drag.sx;
      const dy = e.clientY - drag.sy;
      if (!drag.moved && Math.hypot(dx, dy) > 3) drag.moved = true;
      if (drag.moved) {
        xf = { ...xf, ox: drag.ox + dx, oy: drag.oy + dy };
        userMoved = true;
        drawDirty = true;
        kick();
      }
      return;
    }
    const h = jointAt(p.x, p.y);
    if (h !== hoverJoint) {
      hoverJoint = h;
      canvas.classList.toggle('rg-over-joint', !!h && (frozen() || studioOn()));
      drawDirty = true;
      kick();
    }
  });

  function endDrag(e: PointerEvent, cancelled: boolean): void {
    const d = drag;
    drag = null;
    dragPrev.reset();
    canvas.classList.remove('rg-panning');
    try { canvas.releasePointerCapture(e.pointerId); } catch { /* 持っていない */ }
    if (!d) return;
    if (d.kind === 'spose' || d.kind === 'srot') {
      limitMarks = [];
      if (d.moved) {
        if (cancelled || d.a1 === d.a0) emitMotion(() => store.previewMotion(d.a0));
        else emitMotion(() => store.commitMotion(d.a1, 'ポーズを付ける'));
      }
      drawDirty = true;
      kick();
      return;
    }
    if (d.kind === 'joint') {
      const cur = store.character;
      if (d.moved && cur) {
        if (cancelled || cur === d.base) store.preview(d.base);
        else store.commit(cur, '関節を動かす');
      }
      return;
    }
    if (d.moved || cancelled || !d.pick) {
      // ダブルタップ（タッチ）= 全体
      if (!d.moved && !cancelled && e.pointerType !== 'mouse' && d.button === 0) {
        const now = performance.now();
        if (now - lastTap < 350) { fit(); kick(); lastTap = 0; } else lastTap = now;
      }
      return;
    }
    // 動かさずに離した = そのスロットを選ぶ（手前の絵から・α > 16）
    const p = localPoint(e);
    const w = toWorld(xf, p.x, p.y);
    const slot = solved ? hitSlot(solved.items, w) : null;
    store.setView({ selectedSlot: slot, selectedBone: null });
  }
  canvas.addEventListener('pointerup', (e) => { if (drag && e.pointerId !== dragPointer) return; endDrag(e, false); });
  // 掴んだ直後に画面が組み替わる（選んだ骨の欄が開くなど）と、ボタンを押したままなのにブラウザが捕まえを外すことがある。
  // すぐには取り消さず、次のポインターの知らせで決める: 押したままなら掴み直して続ける・離していれば終える。
  let regrab = false;
  const onAfterLost = (e: PointerEvent): void => {
    if (!regrab || e.pointerId !== dragPointer) return;
    regrab = false;
    if (!drag) return;
    if (e.type === 'pointermove' && e.buttons !== 0) { try { canvas.setPointerCapture(e.pointerId); return; } catch { /* もう押していない */ } }
    endDrag(e, e.type !== 'pointerup');
  };
  for (const k of ['pointermove', 'pointerup', 'pointercancel'] as const) document.addEventListener(k, onAfterLost, true);
  canvas.addEventListener('lostpointercapture', (e) => { if (drag && e.pointerId === dragPointer) regrab = true; });
  canvas.addEventListener('pointercancel', (e) => { if (drag && e.pointerId !== dragPointer) return; endDrag(e, true); });
  canvas.addEventListener('pointerleave', () => {
    if (hoverJoint && !drag) { hoverJoint = null; canvas.classList.remove('rg-over-joint'); drawDirty = true; kick(); }
  });
  canvas.addEventListener('contextmenu', (e) => e.preventDefault());

  // ---- 帯 -------------------------------------------------------------------------------------
  bPlay.addEventListener('click', () => { if (!frozen()) store.setView({ playing: !store.view.playing }); });
  bBones.addEventListener('click', () => store.setView({ showBones: !store.view.showBones }));
  speed.addEventListener('change', () => store.setView({ speed: Number(speed.value) }));
  range.addEventListener('pointerdown', () => { pointerScrub = true; });
  const endScrub = (): void => { pointerScrub = false; };
  range.addEventListener('pointerup', endScrub);
  range.addEventListener('pointercancel', endScrub);
  range.addEventListener('blur', endScrub);
  window.addEventListener('pointerup', endScrub);
  const onScrubInput = (): void => {
    if (frozen()) return;
    const a = curAnim();
    const dur = a?.duration ?? 0;
    if (!(dur > 0)) return;
    const raw = Math.min(dur, Math.max(0, Number(range.value))); // 止める前に読む（止めると syncTime がつまみを今の時刻へ戻す）
    stopStudioPlay();
    const t = studioOn() ? snapNow(raw) : raw;
    if (studioOn()) limitMarks = [];
    clock = { t, hold: 0 };
    scrubUntil = performance.now() + 300; // つまみを動かしている間と、離してから 0.3 秒は進めない
    poseDirty = true; drawDirty = true;
    syncTime();
    kick();
  };
  range.addEventListener('input', onScrubInput);
  // スタジオの ←→・Home・End: step = any は 1% ずつ動くので自分で 1/24 秒ずつ（Shift で 1 秒）動かす
  range.addEventListener('keydown', (e) => {
    if (!studioOn() || e.ctrlKey || e.metaKey || e.altKey) return;
    const dur = curMotion()?.duration ?? 0;
    const t = sliderKeyTime(e.key, e.shiftKey, clock.t, dur);
    if (t === null) return;
    e.preventDefault();
    range.value = String(t);
    onScrubInput();
  });

  // ---- 空のとき・ドロップ ---------------------------------------------------------------------
  bSample.addEventListener('click', () => { void actions.loadSample(); });
  bPsd.addEventListener('click', () => {
    void (async () => {
      const f = await actions.pickFile('.psd');
      if (f) await actions.openFile(f);
    })();
  });

  const hasFiles = (e: DragEvent): boolean => !!e.dataTransfer && Array.from(e.dataTransfer.types).includes('Files');
  function overOn(e: DragEvent): void {
    if (!hasFiles(e)) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
    wrap.classList.add('rg-over');
  }
  root.addEventListener('dragenter', overOn);
  root.addEventListener('dragover', overOn);
  root.addEventListener('dragleave', (e) => {
    if (e.relatedTarget instanceof Node && root.contains(e.relatedTarget)) return;
    wrap.classList.remove('rg-over');
  });
  root.addEventListener('drop', (e) => {
    e.preventDefault();
    e.stopPropagation();
    wrap.classList.remove('rg-over');
    const f = e.dataTransfer?.files?.[0];
    if (!f) return;
    const ext = /\.([^.]+)$/.exec(f.name)?.[1]?.toLowerCase() ?? '';
    if (ext === 'png') {
      const slot = store.character ? store.view.selectedSlot : null;
      if (slot && slotDef(store.character, slot)) void actions.addImageVariant(slot, f);
      else actions.toast('スロットを選んでから入れます');
      return;
    }
    void actions.openFile(f); // .psd・.amchar・ほか（枠が断りの文を出す）
  });

  // ---- キー -----------------------------------------------------------------------------------
  const typing = (t: EventTarget | null): boolean =>
    t instanceof Element && t.closest('input, select, textarea, [contenteditable="true"], [contenteditable=""], dialog, [role="dialog"]') !== null;
  const blocked = (e: KeyboardEvent): boolean => typing(e.target) || document.querySelector('dialog[open]') !== null;

  /** スタジオ: 選んだ骨を deg 度回してキーを打つ（600 ms 止まったら 1 手として積む）。 */
  function rotateSelected(deg: number): void {
    if (drag) return; // 引いている最中の矢印は無視（引いている途中の形を積まない）
    stopStudioPlay();
    const c = store.character;
    const m = curMotion();
    const sel = store.view.selectedBone;
    if (!c || !m) return;
    if (!sel || !isRotatable(sel) || !usedBones(c).has(sel)) { live.textContent = '回せる骨を選んでください（[ と ]）'; return; }
    const p0 = sampleAnimation(m, clock.t);
    const limits = limitsNow(p0);
    const pose = rotateBone(p0, sel, deg, limits);
    limitMarks = limitHits(pose, limits, [sel]);
    drawDirty = true;
    if (changedBones(p0, pose).length === 0) { kick(); return; } // 可動域の端で動かない
    if (rotNudge && rotNudge.id !== m.id) flushRot();
    if (!rotNudge) { const v = store.view; rotNudge = { id: m.id, a0: m, timer: 0, animId: v.animId, step: v.step, studio: v.studio, tpl: store.template.id }; }
    window.clearTimeout(rotNudge.timer);
    rotNudge.timer = window.setTimeout(flushRot, NUDGE_COMMIT_MS);
    const a1 = setKeysAt(m, clock.t, pose, [sel]);
    emitMotion(() => store.previewMotion(a1));
    kick();
  }

  /** スタジオ: 今の時刻に、選んだ骨のキーを今の値で打つ。 */
  function keyAtNow(): void {
    stopStudioPlay();
    const c = store.character;
    const m = curMotion();
    const sel = store.view.selectedBone;
    if (!c || !m) return;
    if (!sel || !usedBones(c).has(sel) || !boneDef(sel)) { live.textContent = 'キーを打つ骨を選んでください（[ と ]）'; return; }
    flushRot();
    const cur = curMotion();
    if (!cur) return;
    const a1 = setKeysAt(cur, clock.t, sampleAnimation(cur, clock.t), [sel]);
    const def = boneDef(sel);
    const name = def ? boneLabel(c, sel) : sel;
    if (JSON.stringify(a1.tracks) === JSON.stringify(cur.tracks)) { live.textContent = `${name}のキーは ${clock.t.toFixed(2)} 秒にすでにあります`; return; }
    emitMotion(() => store.commitMotion(a1, 'キーを打つ'));
    live.textContent = `${name}のキーを ${clock.t.toFixed(2)} 秒に打ちました`;
  }

  function onKeyDown(e: KeyboardEvent): void {
    if (!active || disposed) return;
    // Ctrl+Z などは枠が受ける。その前に、溜めた矢印の動きを 1 手として積んでおく
    if (e.ctrlKey || e.metaKey) { flushNudge(); return; }
    {
      const takes = studioOn() && !blocked(e) && studioKeyTarget(e.target as Node | null, { body: document.body, wrap, timelineHost });
      if (rotNudge && keyFlushesRot(e.key, takes)) flushRot();
    }
    if (e.altKey || blocked(e)) return;
    // スタジオのキー（←→・K・P・[ ]）は、body かステージの中だけ取る。タイムライン・メニュー・右の欄は取らない
    const stKey = !studioOn() || studioKeyTarget(e.target as Node | null, { body: document.body, wrap, timelineHost });
    if (e.key === 'Escape') {
      // スタジオ: 引いている最中・回している最中の取り消し（取り消した時だけ、ほかの Esc の受け手へ渡さない）
      const d = drag;
      if (d && (d.kind === 'spose' || d.kind === 'srot')) {
        drag = null;
        dragPrev.reset();
        limitMarks = [];
        emitMotion(() => store.previewMotion(d.a0));
        canvas.classList.remove('rg-panning');
        try { canvas.releasePointerCapture(dragPointer); } catch { /* 持っていない */ }
        drawDirty = true;
        e.preventDefault();
        e.stopPropagation();
        kick();
        return;
      }
      if (rotNudge) {
        const a0 = rotNudge.a0;
        window.clearTimeout(rotNudge.timer);
        rotNudge = null;
        limitMarks = [];
        emitMotion(() => store.previewMotion(a0));
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      return;
    }
    if (e.key === ' ' || e.code === 'Space') {
      const t = e.target;
      if (t instanceof Element && t.closest('button, a, summary, [role="button"], [role="tab"]') && t !== canvas) return;
      e.preventDefault();
      if (!e.repeat) { spaceHeld = true; spaceUsed = false; canvas.classList.add('rg-space'); }
      return;
    }
    if ((e.key === 'b' || e.key === 'B') && !e.repeat) {
      if (!store.character) return;
      e.preventDefault();
      store.setView({ showBones: !store.view.showBones });
      return;
    }
    if (studioOn() && stKey && (e.key === 'p' || e.key === 'P') && !e.repeat) {
      e.preventDefault();
      stopStudioPlay();
      const id = store.view.selectedBone;
      if (id && PINNABLE.includes(id)) togglePinFor(id);
      else live.textContent = 'ピンは手・足の関節に付けます。手か足を選んでください';
      return;
    }
    if (studioOn() && stKey && (e.key === 'k' || e.key === 'K') && !e.repeat) {
      e.preventDefault();
      keyAtNow();
      return;
    }
    if ((e.key === '[' || e.key === ']') && !e.repeat) {
      const c = store.character;
      if (!c || !(frozen() || studioOn()) || !stKey) return;
      e.preventDefault();
      const used = usedBones(c);
      const all = boneOrder().map((b) => b.id);
      const id = stepBone(studioOn() ? studioBoneOrder(all, used) : all.filter((b) => used.has(b)), store.view.selectedBone, e.key === ']' ? 1 : -1);
      if (!id) return;
      store.setView({ selectedBone: id });
      const def = boneDef(id);
      live.textContent = def ? `${boneLabel(c, id)}を選びました` : '';
      return;
    }
    if (studioOn()) {
      if (!stKey) return;
      const dr = rotStep(e.key, e.shiftKey);
      if (dr !== null) { e.preventDefault(); rotateSelected(dr); }
      return;
    }
    const d = nudgeDelta(e.key, e.shiftKey);
    if (d) {
      const c = store.character;
      const id = store.view.selectedBone;
      if (!c || !frozen() || !id || !boneDef(id)) return;
      e.preventDefault();
      const cur = c.joints[id] ?? store.template.joints[id];
      if (!cur) return;
      if (!nudge) nudge = { base: c, timer: 0 };
      window.clearTimeout(nudge.timer);
      nudge.timer = window.setTimeout(flushNudge, NUDGE_COMMIT_MS);
      store.preview(setJoint(c, id, clampToCanvas({ x: cur.x + d.x, y: cur.y + d.y }, c.width, c.height)));
    }
  }
  function onKeyUp(e: KeyboardEvent): void {
    if (e.key !== ' ' && e.code !== 'Space') return;
    if (!spaceHeld) return;
    spaceHeld = false;
    canvas.classList.remove('rg-space');
    if (!active || disposed || spaceUsed || blocked(e) || !store.character || frozen()) return;
    store.setView({ playing: !store.view.playing });
  }
  document.addEventListener('keydown', onKeyDown, true);
  document.addEventListener('keyup', onKeyUp, true);
  const onBlur = (): void => { spaceHeld = false; canvas.classList.remove('rg-space'); flushNudge(); };
  window.addEventListener('blur', onBlur);

  // ---- 大きさの追従 ---------------------------------------------------------------------------
  const ro = new ResizeObserver(() => {
    resizeCanvas();
    if (store.character && (pendingFit || !userMoved)) fit();
    drawDirty = true;
    if (cssW > 0) kick();
  });
  ro.observe(viewEl);
  const onDpr = (): void => { resizeCanvas(); drawDirty = true; kick(); };
  window.addEventListener('resize', onDpr);

  // ---- 外へ見せる口 ---------------------------------------------------------------------------
  /** スタジオで時刻 time（吸着）の姿勢を描く。 */
  function placeStudio(time: number): void {
    clock = { t: snapNow(time), hold: 0 };
    limitMarks = [];
    computePose(0);
    poseDirty = false;
    syncUi();
    resizeCanvas();
    if (pendingFit && cssW > 0 && store.character) fit();
    doPaint();
  }
  const stage: RigStageWithFlush = {
    canvas,
    setActive(on: boolean): void {
      if (disposed || on === active) return;
      active = on;
      if (on) {
        resizeCanvas();
        if (store.character && (pendingFit || !userMoved)) fit();
        poseDirty = true; drawDirty = true;
        lastNow = performance.now();
        syncUi();
        kick();
      } else {
        if (rafId) { cancelAnimationFrame(rafId); rafId = 0; }
        flushNudge();
        spaceHeld = false;
        canvas.classList.remove('rg-space');
      }
    },
    renderAt(t: number): void {
      if (studioOn()) { stopStudioPlay(); placeStudio(t); return; }
      const c = store.character;
      const time = Number.isFinite(t) && t > 0 ? t : 0;
      if (store.view.playing) store.setView({ playing: false });
      // 時刻 0 から同じ種で 1/60 秒刻みに進め直す（何度呼んでも同じ画素）
      auto = createAuto(1);
      lastPose = null;
      const a = frozen() ? null : curAnim();
      const dur = a?.duration ?? 0;
      clock = a && dur > 0
        ? (a.loop ? { t: time % dur, hold: 0 } : { t: Math.min(time, dur), hold: time >= dur ? HOLD_SECONDS : 0 })
        : { t: time, hold: 0 };
      if (c) {
        const tpl = store.template;
        let pose: FramePose | null = null;
        if (deformOn(c) && !frozen() && (a || !autoOff())) pose = stagePose(c, tpl, a, store.view.auto, clock.t);
        else if (!frozen() && (a || !autoOff())) {
          const sample = (at: number): FramePose => (a ? sampleAnimation(a, at) : EMPTY_POSE);
          let cur = 0;
          pose = stepAuto(auto, c, tpl, sample(0), 0, store.view.auto);
          while (cur < time - 1e-9) {
            const step = Math.min(PHYSICS_STEP, time - cur);
            cur += step;
            pose = stepAuto(auto, c, tpl, sample(cur), step, store.view.auto);
          }
        }
        solved = solve(c, tpl, pose);
        lastPose = { pose, t: clock.t, animId: store.view.animId, anim: a };
      } else solved = null;
      poseDirty = false;
      syncUi();
      resizeCanvas();
      if (pendingFit && cssW > 0 && c) fit();
      doPaint();
    },
    time: () => clock.t,
    // seek: 再生を止めて t（0〜長さ・スタジオでは 1/24 秒に吸着）へ動かして描く。onTime の皆へは syncTime が知らせる
    seek(t: number): void {
      const time = Number.isFinite(t) ? Math.max(0, t) : 0;
      if (store.view.playing) store.setView({ playing: false });
      if (studioOn()) { placeStudio(time); return; }
      const dur = curAnim()?.duration ?? 0;
      stage.renderAt(dur > 0 ? Math.min(time, dur) : time);
    },
    onTime(cb: (t: number) => void): () => void { timeSubs.add(cb); return () => { timeSubs.delete(cb); }; },
    timelineHost,
    flushPending(): void { flushNudge(); },
    dispose(): void {
      if (disposed) return;
      flushNudge();
      timeSubs.clear();
      disposed = true;
      active = false;
      if (rafId) cancelAnimationFrame(rafId);
      unsub();
      ro.disconnect();
      document.removeEventListener('keydown', onKeyDown, true);
      document.removeEventListener('keyup', onKeyUp, true);
      for (const k of ['pointermove', 'pointerup', 'pointercancel'] as const) document.removeEventListener(k, onAfterLost, true);
      document.removeEventListener('pointerdown', onDocPointerDown, true);
      document.removeEventListener('input', onDocPointerDown, true);
      document.removeEventListener('change', onDocPointerDown, true);
      window.removeEventListener('blur', onBlur);
      window.removeEventListener('resize', onDpr);
      window.removeEventListener('pointerup', endScrub);
      cache.clear();
      wrap.remove();
    },
  };

  resizeCanvas();
  syncUi();
  return stage;
}
