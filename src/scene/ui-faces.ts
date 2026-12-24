// ③ キャラと絵の「表情」と「衣装」（docs/assetmaker/pro-ui-spec.md §11.3）。計算は faces.ts。ui-item.ts の欄（Form）の中に作る。
import './scene-voices.css';
import { FACE_PRESETS, fullFace, presetOf, presetPatch } from '../rig/face/params.ts';
import type { FacePreset, FaceState } from '../rig/face/params.ts';
import { browText, dirText, lidText, tiltText } from '../rig/face/ui-face-model.ts';
import { faceSupport } from '../rig/face/warp.ts';
import { MOUTH_SLOT } from '../rig/lipsync.ts';
import { I_X } from '../rig/ui-a-kit.ts';
import { cutOf, setItem } from './edit.ts';
import { addFace, faceRange, removeFace, removeSkinKey, setFaceClip, setSkinKey, skinAtTime } from './faces.ts';
import type { Pick } from './store.ts';
import { layoutOf, spanOfCut } from './timeline.ts';
import { SCENE_MAX_FACES, SCENE_MAX_SKIN_KEYS } from './types.ts';
import type { ActorItem, CastMember, FaceClip, SceneItem, SceneProject, SkinKey } from './types.ts';
import { h, sec } from './ui-form.ts';
import type { Form, SceneCtx } from './ui-form.ts';

export interface LookFields {
  /** 札を押した時の自動の選びを、再生位置が動いたら外す（描き直しの頭で呼ぶ）。外さないと、次に押した札が前の表情を書き替えてしまう。 */
  settle(): void;
  /** 欄を作り直す鍵（名前は入れない: 打っている間に作り直すと、変換中の字が消える）。 */
  key(it: SceneItem | null): unknown;
  build(f: Form, it: ActorItem, member: CastMember): void;
}

/** 初めの見た目（スキンを当てない）の名前。 */
const PLAIN = '取り込んだときの見た目';
const EPS = 1e-4;

export function createLook(ctx: SceneCtx): LookFields {
  const { store } = ctx; const p = (): SceneProject => store.project;
  /** 札を押した時に選んだ段と、その時の再生位置。 */
  let auto: { pick: Pick; frame: number } | null = null;

  /** 時刻 t（カットの中の秒）の、全体のコマ。 */
  const frameAt = (t: number): number => { const s = spanOfCut(layoutOf(p()), store.view.cutId)!; return s.start + Math.max(0, Math.min(s.frames - 1, Math.round(t * p().fps))); };
  /** 段の顔がいっぱいに出ている時刻（入りの間は、まだ混ざっている）。今がそうなら、今のまま。 */
  function seenAt(faces: readonly FaceClip[], c: FaceClip): number {
    const r = faceRange(faces, c.id, ctx.now().cut.duration); const now = ctx.now().t;
    if (!r) return now;
    const full = Math.min(c.start <= 0 ? 0 : c.start + Math.min(c.fade, c.duration === null ? Infinity : c.duration / 2), r.end - 1 / p().fps);
    return now >= full - EPS && now < r.end - EPS ? now : Math.max(r.start, full);
  }

  /** つまみ: 引いている間は見るだけ・離したら 1 手・Esc で元へ。 */
  function live(f: Form, label: string, o: { min: number; max: number; step: number; fmt(v: number): string; get(): number; next(q: SceneProject, v: number): SceneProject; merge: string; help?: string }): HTMLElement {
    let from: SceneProject | null = null; let dead = false;
    const el = f.range(label, { ...o, set: (v) => { if (dead) return; from ??= p(); store.preview(o.next(from, v)); } });
    const i = el.querySelector('input')!;
    const back = (): void => { const v = o.get(); i.value = String(v); el.querySelector('output')!.textContent = o.fmt(v); i.style.setProperty('--fill', `${((v - o.min) / (o.max - o.min)) * 100}%`); };
    i.addEventListener('pointerdown', () => { dead = false; });
    i.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape' || !from) { dead = false; return; }
      e.preventDefault(); e.stopPropagation(); from = null; dead = true; store.cancelPreview(); back();
    });
    i.addEventListener('change', () => {
      const q = from; from = null;
      if (dead) { dead = false; back(); } else if (q) ctx.commit(o.next(q, Number(i.value)), label, o.merge);
    });
    // 引いて元の値に戻して離すと、change が来ない。見るだけの状態を残すと、ほかの仕事が終わるのを待ち続けてしまう
    const end = (): void => { setTimeout(() => { if (from) { from = null; store.cancelPreview(); back(); } }); };
    for (const t of ['pointerup', 'pointercancel', 'blur']) i.addEventListener(t, end);
    return el;
  }
  /** 段・切り替えの並び（押すと選んで、そこへ移る）。 */
  function cues<T>(f: Form, label: string, list: readonly T[], o: { at(x: T): number; name(x: T): string; on(x: T): boolean; go(x: T): void; drop(x: T): void }): void {
    if (!list.length) return;
    const box = f.add(h('div', 'se-list sv-cues')); box.setAttribute('role', 'listbox'); box.setAttribute('aria-label', label);
    for (const x of list) {
      const row = h('div', 'se-item'); const at = h('span', 'se-sub'); const b = h('button', 'se-item-name'); b.type = 'button'; b.setAttribute('role', 'option'); b.addEventListener('click', () => o.go(x));
      const del = h('button', 'ra-ibtn sv-x'); del.type = 'button'; del.innerHTML = I_X; del.dataset.tip = '消す'; del.addEventListener('click', () => o.drop(x));
      f.on(() => { const n = o.name(x); at.textContent = `${o.at(x).toFixed(1)} 秒`; b.textContent = n; b.setAttribute('aria-selected', String(o.on(x))); del.setAttribute('aria-label', `${o.at(x).toFixed(1)} 秒の「${n}」を消す`); });
      row.append(at, b, del); box.append(row);
    }
  }

  function faceFields(f: Form, it: ActorItem, member: CastMember): void {
    const cutId = store.view.cutId; const id = it.id; const act = (): ActorItem => (cutOf(p(), cutId)?.items.find((x) => x.id === id) as ActorItem | undefined) ?? it;
    const faces = (): readonly FaceClip[] => act().faces ?? []; const pk = store.view.pick; const chosen = pk.kind === 'face' && pk.itemId === id ? pk.id : null;
    const why = faceSupport(member.character); const said = (t: string): string => t.replace('② で', '「アニメ」の ② で');
    f.title('表情', '押すと、今の時刻からその顔になります。次の表情まで続きます。下で選んでいる間に押すと、その表情が替わります');
    if (why.turn && why.gaze && why.brow) { f.note(`このキャラは顔を動かせません。${said(why.gaze)}`); return; }
    /** 今の時刻に出ている段。 */
    const shown = (): FaceClip | undefined => { const t = ctx.now().t; const all = faces(); return all.filter((c) => { const r = faceRange(all, c.id, ctx.now().cut.duration); return r && t >= r.start - EPS && t < r.end - EPS; }).at(-1); };
    const press = (x: FacePreset): void => {
      const all = faces(); const now = ctx.now().t; const label = `表情: ${x.name}`;
      // 選んでいる段か、始まったばかり（まだなじんでいる途中）の段なら、その段の顔を替える。向きは今のまま
      const cur = all.find((c) => c.id === chosen) ?? all.find((c) => now >= c.start - EPS && now <= c.start + c.fade + EPS && c === shown());
      const r = cur ? { p: setFaceClip(p(), cutId, id, cur.id, { name: x.name, face: { ...fullFace(cur.face), ...presetPatch(x) } }), id: cur.id } : addFace(p(), cutId, id, now, { name: x.name, face: x.face });
      if (!r.id) { ctx.toast(`表情は 1 つのカットに ${SCENE_MAX_FACES} 個までです。使っていない物を消してから足してください`, 'error'); return; }
      ctx.commit(r.p, label);
      if (chosen) return;
      // 足した段を選んで、顔がいっぱいに出る所を見せる（入りの頭では、まだ前の顔のまま）
      const c = faces().find((y) => y.id === r.id);
      if (!c) return;
      const pick: Pick = { kind: 'face', itemId: id, id: c.id }; store.setView({ pick, frame: frameAt(seenAt(faces(), c)), step: 3 }); auto = { pick, frame: store.view.frame };
    };
    const box = f.add(h('div', 'se-chips')); box.setAttribute('role', 'group'); box.setAttribute('aria-label', '表情の札');
    for (const x of FACE_PRESETS) {
      const b = f.button(x.name, () => press(x)); b.dataset.face = x.id; box.append(b);
      f.on(() => { const c = faces().find((y) => y.id === chosen) ?? shown(); b.setAttribute('aria-pressed', String(!!c && presetOf(fullFace(c.face)) === x.id)); });
    }
    const now = (c: FaceClip): FaceClip => faces().find((x) => x.id === c.id) ?? c;
    cues(f, '表情の並び', faces(), {
      at: (c) => Math.max(0, now(c).start), name: (c) => now(c).name, on: (c) => c.id === chosen,
      go: (c) => { auto = null; store.setView({ pick: { kind: 'face', itemId: id, id: c.id }, frame: frameAt(seenAt(faces(), now(c))) }); },
      drop: (c) => ctx.commit(removeFace(p(), cutId, id, c.id), '表情を消す'),
    });
    const c0 = faces().find((c) => c.id === chosen);
    if (!c0) return;

    // ---- 選んでいる段 ----
    const c = (): FaceClip => now(c0); const put = (patch: Partial<Omit<FaceClip, 'id'>>, label: string, m?: string): void => ctx.commit(setFaceClip(p(), cutId, id, c0.id, patch), label, m && `fc-${c0.id}-${m}`);
    const span = (): number => { const r = faceRange(faces(), c0.id, ctx.now().cut.duration); return r ? r.end - r.start : 1; };
    /** 前のカットから続いている段（始まりが負）の、このカットの頭より前の長さ（0 か負）。欄に出す長さは、このカットで見えている分にする。 */
    const lead = (): number => Math.min(0, c().start);
    f.text('表情の名前', () => c().name, (v) => put({ name: v }, '表情の名前', 'n'));
    f.seg('長さ', [{ id: 'next', name: '次の表情まで' }, { id: 'sec', name: '秒で決める' }], () => (c().duration === null ? 'next' : 'sec'), (v) => put({ duration: v === 'next' ? null : span() - lead() }, '表情の長さ'));
    const long = f.number('続ける', () => { const n = c().duration; return n === null ? span() : n + lead(); }, (v) => put({ duration: v - lead() }, '表情の長さ'), { min: 0.1, max: 120, step: 0.1, unit: '秒' }); f.on(() => { long.hidden = c().duration === null; });
    f.row(f.number('始まり', () => Math.max(0, c().start), (v) => {
      const n = c().duration, t = Math.round(v * p().fps) / p().fps;
      if (faces().some((x) => x.id !== c0.id && Math.abs(x.start - t) < 1e-3)) ctx.toast('その時刻には、別の表情が始まっています');
      put({ start: v, ...(n === null ? {} : { duration: n + lead() }) }, '表情の時刻');
    }, { min: 0, max: 120, step: 0.1, unit: '秒' }), long);
    live(f, 'なじませ', { min: 0, max: 2, step: 0.05, fmt: sec, get: () => c().fade, next: (q, v) => setFaceClip(q, cutId, id, c0.id, { fade: v }), merge: `fc-${c0.id}-f`, help: '前の顔から、この長さで移ります' });
    const knob = (label: string, fmt: (v: number) => string, get: (s: FaceState) => number, patch: (v: number) => Partial<FaceState>, off: string | null): void => {
      const el = live(f, label, { min: -1, max: 1, step: 0.05, fmt, get: () => get(fullFace(c().face)), next: (q, v) => { const k = cutOf(q, cutId)?.items.find((x) => x.id === id) as ActorItem | undefined; const cur = k?.faces?.find((x) => x.id === c0.id); return cur ? setFaceClip(q, cutId, id, c0.id, { face: { ...fullFace(cur.face), ...patch(v) } }) : q; }, merge: `fc-${c0.id}-${label}` });
      if (off) { el.classList.add('sv-off'); el.querySelector('input')!.disabled = true; }
    };
    f.fold('顔を細かく決める', () => {
      knob('顔の向き（横）', (v) => dirText(v, 0), (s) => s.turnX, (v) => ({ turnX: v }), why.turn); knob('顔の向き（縦）', (v) => dirText(0, v), (s) => s.turnY, (v) => ({ turnY: v }), why.turn);
      knob('視線（横）', (v) => dirText(v, 0), (s) => s.gazeX, (v) => ({ gazeX: v }), why.gaze); knob('視線（縦）', (v) => dirText(0, v), (s) => s.gazeY, (v) => ({ gazeY: v }), why.gaze);
      knob('まぶた', lidText, (s) => (s.lidL + s.lidR) / 2, (v) => ({ lidL: v, lidR: v }), why.lid);
      knob('まゆの高さ', browText, (s) => (s.browL + s.browR) / 2, (v) => ({ browL: v, browR: v }), why.brow); knob('まゆの傾き', tiltText, (s) => s.browTilt, (v) => ({ browTilt: v }), why.brow);
      for (const t of new Set([why.turn, why.gaze, why.brow])) if (t) f.note(said(t));
    }).classList.add('sv-fold');
    const mouths = [...new Set((member.character.slots[MOUTH_SLOT]?.variants ?? []).map((v) => v.name))];
    if (mouths.length) f.select('話していない時の口', [{ id: '', name: 'そのまま' }, ...mouths.map((n) => ({ id: n, name: n }))], () => { const m = c().mouth ?? ''; return mouths.includes(m) ? m : ''; }, (v) => put({ mouth: v || undefined }, '話していない時の口'), 'セリフを話している間は、声に合わせた口が出ます');
    f.row(f.button('この表情を消す', () => ctx.commit(removeFace(p(), cutId, id, c0.id), '表情を消す')));
  }

  function skinFields(f: Form, it: ActorItem, member: CastMember): void {
    const { skins } = member.character;
    if (!skins.length) return;
    const cutId = store.view.cutId; const id = it.id; const act = (): ActorItem => (cutOf(p(), cutId)?.items.find((x) => x.id === id) as ActorItem | undefined) ?? it;
    const pk = store.view.pick; const chosen = pk.kind === 'skin' && pk.itemId === id ? pk.t : null; const keys = (): readonly SkinKey[] => act().skinKeys ?? [];
    const nameOf = (s: string | null): string => skins.find((x) => x.id === s)?.name ?? PLAIN; const same = (t: number) => (k: SkinKey): boolean => Math.abs(k.t - t) < EPS;
    f.title('衣装', '「ここから着替える」を押すと、今の時刻から見た目が替わります。次の着替えまで続きます');
    f.select('初めの見た目', [{ id: '', name: PLAIN }, ...skins.map((s) => ({ id: s.id, name: s.name }))], () => act().skinId ?? '', (x) => ctx.commit(setItem(p(), cutId, id, { skinId: x || null }), '初めの見た目'));
    const wear = (s: string | null): void => {
      const at = chosen ?? ctx.now().t; const had = keys().find(same(at));
      if (!had && skinAtTime(act(), at) === s) return; // もう着ている
      // カットの頭では、切り替えの印を打たずに、初めの見た目を替える
      const n = at < EPS && !had ? setItem(p(), cutId, id, { skinId: s }) : setSkinKey(p(), cutId, id, at, s);
      if (n === p()) { if (!had && keys().length >= SCENE_MAX_SKIN_KEYS) ctx.toast(`着替えは 1 つのカットに ${SCENE_MAX_SKIN_KEYS} 回までです。使っていない物を消してから足してください`, 'error'); return; }
      ctx.commit(n, `着替える: ${nameOf(s)}`);
    };
    const box = f.add(h('div', 'se-chips')); box.setAttribute('role', 'group'); box.setAttribute('aria-label', 'ここから着替える');
    box.append(h('span', 'se-chiplab', chosen === null ? 'ここから着替える' : '選んだ着替えを替える'));
    for (const s of [{ id: null, name: PLAIN }, ...skins]) {
      const b = f.button(s.name, () => wear(s.id)); b.dataset.skin = s.id ?? ''; box.append(b);
      f.on(() => b.setAttribute('aria-pressed', String(skinAtTime(act(), chosen ?? ctx.now().t) === s.id)));
    }
    cues(f, '着替えの並び', keys(), {
      at: (k) => k.t, name: (k) => nameOf(keys().find(same(k.t))?.skinId ?? null), on: (k) => chosen !== null && same(chosen)(k),
      go: (k) => store.setView({ pick: { kind: 'skin', itemId: id, t: k.t }, frame: frameAt(k.t) }),
      drop: (k) => ctx.commit(removeSkinKey(p(), cutId, id, k.t), '着替えを消す'),
    });
  }

  return {
    settle() {
      if (!auto) return;
      const v = store.view;
      if (v.pick === auto.pick && v.frame === auto.frame) return;
      const mine = v.pick === auto.pick && auto.pick.kind === 'face' ? auto.pick.itemId : null; auto = null;
      if (mine) store.setView({ pick: { kind: 'item', id: mine } });
    },
    key(it) {
      if (it?.kind !== 'actor') return 0;
      const v = store.view.pick;
      return [(it.faces ?? []).map((c) => c.id), (it.skinKeys ?? []).map((k) => k.t), v.kind === 'face' ? v.id : v.kind === 'skin' ? v.t : 0];
    },
    build(f, it, member) { faceFields(f, it, member); skinFields(f, it, member); },
  };
}
