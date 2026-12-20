// 中央のステージ（契約 p9 §6・src/rig/ui-types.ts・仕様 p9-ui-spec.md §2）。
// <canvas> 1 枚に Canvas 2D で描く。再生の時刻・拡大と移動・骨と関節のドラッグ・下の帯・空のときの案内・ドロップはここが持つ。
// 自動の動きは auto.ts の stepAuto で 1 コマずつ進める（bakeFrames は使わない）。renderAt は時刻 0 から 1/60 秒刻みで同じ種から進め直す。
import './rig-stage.css';
import { sampleAnimation } from './anim.ts';
import { createAuto, stepAuto } from './auto.ts';
import type { AutoState } from './auto.ts';
import { setJoint } from './character.ts';
import { boneDef, boneOrder, labelFor, slotDef, usedBones } from './family.ts';
import { solve } from './skeleton.ts';
import { BitmapCache, jointPositions, paint } from './stage-draw.ts';
import {
  advanceClock, clampToCanvas, fitView, HOLD_SECONDS, hitJoint, hitSlot, infoText, itemBox, nudgeDelta, NUDGE_COMMIT_MS, stepBone,
  timeText, toWorld, wheelFactor, zoomAt, zoomPercent,
} from './stage-model.ts';
import type { Clock, ViewXform } from './stage-model.ts';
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

export function createRigStage(deps: RigStageDeps): RigStage {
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

  /** 〔スタジオ〕タイムラインの置き場（再生の帯のすぐ上）。見せる／隠すは STAGE（第 2 波）。 */
  const timelineHost = el('div', 'rg-timeline-host');
  timelineHost.hidden = true;
  const timeSubs = new Set<(t: number) => void>();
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
  let drag: null | { kind: 'joint'; id: string; base: RigCharacter; moved: boolean }
    | { kind: 'pan'; sx: number; sy: number; ox: number; oy: number; moved: boolean; pick: boolean; button: number } = null;
  let nudge: null | { base: RigCharacter; timer: number } = null;
  let lastTap = 0;
  const cache = new BitmapCache();
  let prev = { char: store.character, animId: store.view.animId, step: store.view.step };
  /** 直前に dt > 0 で進めた姿勢（止めている間の描き直しで揺れを戻さない）。 */
  let lastPose: { pose: FramePose | null; t: number; animId: string | null } | null = null;

  const anims = (): RigAnimation[] => deps.animations();
  const curAnim = (): RigAnimation | null => {
    const id = store.view.animId;
    return id ? anims().find((a) => a.id === id) ?? null : null;
  };
  const frozen = (): boolean => store.view.step === 2;
  const bonesShown = (): boolean => !!store.character && (frozen() || store.view.showBones);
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
    if (frozen()) pose = null;
    else if (dt <= 0 && lastPose && lastPose.t === clock.t && lastPose.animId === v.animId) pose = lastPose.pose;
    else {
      const anim = curAnim();
      if (!anim && autoOff()) pose = null;
      else {
        const base = anim ? sampleAnimation(anim, clock.t) : EMPTY_POSE;
        pose = stepAuto(auto, c, t, base, dt, v.auto);
      }
      lastPose = { pose, t: clock.t, animId: v.animId };
    }
    solved = solve(c, t, pose);
  }

  function doPaint(): void {
    if (!ctx) return;
    const c = store.character;
    const cs = getComputedStyle(root);
    let bones: Parameters<typeof paint>[0]['bones'] = null;
    if (c && solved && bonesShown()) {
      const ids = usedBones(c);
      bones = {
        ids,
        pos: jointPositions(c, store.template.joints, solved.bones, ids),
        selected: store.view.selectedBone,
        hover: hoverJoint,
        view: c.view,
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
    paint({
      ctx, dpr, cssW, cssH, xf,
      canvasW: c?.width ?? 0, canvasH: c?.height ?? 0,
      bg: store.view.bg, solved, cache,
      accent: cs.getPropertyValue('--accent').trim() || '#5046e5',
      line: cs.getPropertyValue('--border-strong').trim() || '#cfd4dc',
      bones, selectedBox,
    });
    drawDirty = false;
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
    const val = String(dur > 0 ? Math.min(clock.t, dur) : 0);
    if (!isScrubbing() && range.value !== val) range.value = val;
    const fill = `${dur > 0 ? Math.min(100, Math.max(0, (clock.t / dur) * 100)).toFixed(2) : '0'}%`;
    if (range.style.getPropertyValue('--fill') !== fill) range.style.setProperty('--fill', fill);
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
    const shown = v.showBones || stop;
    bBones.setAttribute('aria-pressed', String(shown));
    bBones.classList.toggle('on', shown);
    canvas.classList.toggle('rg-bones', bonesShown());
    // 段 ② では操作を受けるので application（① ③ ④ は img のまま）
    const op = stop && has;
    const wantRole = op ? 'application' : 'img';
    if (canvas.getAttribute('role') !== wantRole) {
      canvas.setAttribute('role', wantRole);
      canvas.setAttribute('aria-label', op ? '関節を選ぶ: [ と ]・動かす: 矢印（Shift で 10 px）' : 'キャラクターのプレビュー');
    }
    syncTime();
    syncZoomText();
  }

  // ---- ストアの変化 ---------------------------------------------------------------------------
  function idleFor(list: RigAnimation[]): string | null {
    return (list.find((a) => a.id === 'idle' || a.id === 'side-idle') ?? list[0])?.id ?? null;
  }

  function onStore(what: string): void {
    if (disposed) return;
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
    }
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
    return hitJoint(jointsNow(), usedBones(c), xf, sx, sy);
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
  canvas.addEventListener('dblclick', (e) => { e.preventDefault(); fit(); kick(); });
  bFit.addEventListener('click', () => { fit(); kick(); });
  bMinus.addEventListener('click', () => setZoom(xf.zoom / 1.25, cssW / 2, cssH / 2));
  bPlus.addEventListener('click', () => setZoom(xf.zoom * 1.25, cssW / 2, cssH / 2));
  bPct.addEventListener('click', () => setZoom(1, cssW / 2, cssH / 2));

  // ---- 関節のドラッグ・パン・スロットを選ぶ -----------------------------------------------------
  function flushNudge(): void {
    if (!nudge) return;
    window.clearTimeout(nudge.timer);
    const base = nudge.base;
    nudge = null;
    const cur = store.character;
    if (cur && cur !== base) store.commit(cur, '関節を動かす');
  }

  canvas.addEventListener('pointerdown', (e) => {
    canvas.focus({ preventScroll: true });
    const c = store.character;
    if (!c) return;
    flushNudge();
    const p = localPoint(e);
    const wantPan = e.button === 1 || (e.button === 0 && spaceHeld);
    if (e.button !== 0 && e.button !== 1) return;
    if (e.button === 1) e.preventDefault();
    if (!wantPan && e.button === 0 && frozen()) {
      const id = hitJoint(jointsNow(), usedBones(c), xf, p.x, p.y);
      if (id) {
        store.setView({ selectedBone: id });
        drag = { kind: 'joint', id, base: c, moved: false };
        canvas.setPointerCapture(e.pointerId);
        e.preventDefault();
        return;
      }
    }
    if (wantPan) spaceUsed = true;
    drag = { kind: 'pan', sx: e.clientX, sy: e.clientY, ox: xf.ox, oy: xf.oy, moved: false, pick: !wantPan && e.button === 0 && frozen(), button: e.button };
    canvas.setPointerCapture(e.pointerId);
    canvas.classList.add('rg-panning');
    e.preventDefault();
  });

  canvas.addEventListener('pointermove', (e) => {
    const p = localPoint(e);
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
      canvas.classList.toggle('rg-over-joint', !!h && frozen());
      drawDirty = true;
      kick();
    }
  });

  function endDrag(e: PointerEvent, cancelled: boolean): void {
    const d = drag;
    drag = null;
    canvas.classList.remove('rg-panning');
    try { canvas.releasePointerCapture(e.pointerId); } catch { /* 持っていない */ }
    if (!d) return;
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
  canvas.addEventListener('pointerup', (e) => endDrag(e, false));
  canvas.addEventListener('pointercancel', (e) => endDrag(e, true));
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
  range.addEventListener('input', () => {
    if (frozen()) return;
    const a = curAnim();
    const dur = a?.duration ?? 0;
    if (!(dur > 0)) return;
    const t = Math.min(dur, Math.max(0, Number(range.value)));
    clock = { t, hold: 0 };
    scrubUntil = performance.now() + 300; // つまみを動かしている間と、離してから 0.3 秒は進めない
    poseDirty = true; drawDirty = true;
    syncTime();
    kick();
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

  function onKeyDown(e: KeyboardEvent): void {
    if (!active || disposed) return;
    // Ctrl+Z などは枠が受ける。その前に、溜めた矢印の動きを 1 手として積んでおく
    if (e.ctrlKey || e.metaKey) { flushNudge(); return; }
    if (e.altKey || blocked(e)) return;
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
    if ((e.key === '[' || e.key === ']') && !e.repeat) {
      const c = store.character;
      if (!c || !frozen()) return;
      e.preventDefault();
      const used = usedBones(c);
      const id = stepBone(boneOrder().map((b) => b.id).filter((b) => used.has(b)), store.view.selectedBone, e.key === ']' ? 1 : -1);
      if (!id) return;
      store.setView({ selectedBone: id });
      const def = boneDef(id);
      live.textContent = def ? `${labelFor(c.view, def.name)}を選びました` : '';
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
  const stage: RigStage = {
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
        if (!frozen() && (a || !autoOff())) {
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
        lastPose = { pose, t: clock.t, animId: store.view.animId };
      } else solved = null;
      poseDirty = false;
      syncUi();
      resizeCanvas();
      if (pendingFit && cssW > 0 && c) fit();
      doPaint();
    },
    time: () => clock.t,
    // 〔仮〕STAGE（スタジオ第 2 波）が作り直す: seek は再生を止めて t を描く・onTime は時刻が変わるたびに呼ぶ
    seek(t: number): void { stage.renderAt(t); for (const cb of [...timeSubs]) cb(clock.t); },
    onTime(cb: (t: number) => void): () => void { timeSubs.add(cb); return () => { timeSubs.delete(cb); }; },
    timelineHost,
    dispose(): void {
      if (disposed) return;
      flushNudge();
      disposed = true;
      active = false;
      if (rafId) cancelAnimationFrame(rafId);
      unsub();
      ro.disconnect();
      document.removeEventListener('keydown', onKeyDown, true);
      document.removeEventListener('keyup', onKeyUp, true);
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
