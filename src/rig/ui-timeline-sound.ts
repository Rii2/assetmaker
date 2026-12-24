// 音の行: 敷いた音の波形・ずらす・音量などの小さな窓・音を選んで敷く。音の置き場は guide（guide-store.ts）で、動きの履歴には入らない。
import { MAX_SOUND_BYTES, SOUND_ACCEPT, decodeSound } from '../scene/media.ts';
import { encodeWav, peaks } from '../scene/mix.ts';
import type { Pcm } from '../scene/mix.ts';
import { AUDIO_RATE } from '../scene/types.ts';
import { safeName } from './export/names.ts';
import { GUIDE_MAX_SECONDS } from './guide-store.ts';
import { closeLoop, setDuration, snapMotionTime } from './motion-edit.ts';
import { KEY_SNAP, MOTION_MAX_SECONDS } from './pose-types.ts';
import { TRACK_PAD } from './timeline-model.ts';
import { h, rangeEl } from './ui-motion-dom.ts';
import { ICON, iconBtn, secText } from './ui-timeline-ctx.ts';
import type { TlCtx } from './ui-timeline-ctx.ts';
import type { TlPointer } from './ui-timeline-pointer.ts';
import { closeCard, confirmBox, openCard } from './ui-timeline-pop.ts';
import type { RigGuide } from './ui-types.ts';
import type { TlWin } from './ui-timeline-view.ts';

export interface TlSound {
  /** 音の行（音が無ければ hidden）。 */
  readonly el: HTMLElement;
  /** 音のある無し・名前・波形。 */
  render(): void;
  /** 波形だけ（横の見え方・明暗が変わった）。 */
  paint(): void;
  /** 音のファイルを選んで敷く。 */
  lay(): Promise<void>;
  dispose(): void;
}
/** 1 秒を何個に分けて、波の高さを覚えるか（いちばん拡大した時の 1 px = 1 個）。 */
const PEAK_HZ = 600;
const waves = new WeakMap<Pcm, { peak: Float32Array; gain: number }>();
/** 波の高さ（音ごとに 1 回だけ数える）と、小さい声も見えるように持ち上げる倍率。 */
function waveOf(pcm: Pcm): { peak: Float32Array; gain: number } {
  let w = waves.get(pcm);
  if (!w) {
    const peak = peaks(pcm, Math.max(1, Math.ceil((pcm.length / AUDIO_RATE) * PEAK_HZ)));
    let top = 0;
    for (const v of peak) if (v > top) top = v;
    waves.set(pcm, w = { peak, gain: 1 / Math.max(0.25, top) });
  }
  return w;
}
const secondsOf = (g: RigGuide): number => g.pcm.length / AUDIO_RATE;
const signed = (t: number): string => `${t > 0 ? '+' : t < 0 ? '−' : ''}${Math.abs(t).toFixed(2)} 秒`;
const stem = (file: string): string => file.replace(/\.[^.]+$/, '').trim() || '音';

export function createSound(ctx: TlCtx, win: TlWin, pointer: TlPointer): TlSound {
  const { store, stage, guide, actions } = ctx;
  const el = h('div', 'tl-line tl-sndrow'), lab = h('div', 'tl-lab'), two = h('span', 'tl-lab-2'), name = h('span', 'tl-lab-sub');
  const more = iconBtn('tl-add tl-snd-more', ICON.more, '音の操作');
  more.setAttribute('aria-haspopup', 'dialog');
  two.append(h('span', 'tl-lab-text', '音'), name);
  lab.append(two, more);
  const track = h('div', 'tl-track tl-snd-track'), canvas = h('canvas', 'tl-wave'), tip = h('span', 'tl-tip');
  track.tabIndex = 0;
  track.setAttribute('role', 'slider');
  track.setAttribute('aria-label', '音の頭の時刻');
  track.title = '引く = 音をずらす・ダブルクリック = 音量など';
  tip.hidden = true;
  track.append(canvas, tip);
  el.append(lab, track);
  el.hidden = true;

  const current = (): { id: string; g: RigGuide } | null => { const a = ctx.anim(), g = a && guide?.get(a.id); return a && g ? { id: a.id, g } : null; };
  function place(id: string, g: RigGuide, offset: number): void {
    if (Math.abs(offset - (guide?.get(id)?.offset ?? 0)) > 1e-9) guide?.set(id, { name: g.name, pcm: g.pcm, volume: g.volume, offset, ...(g.text !== undefined ? { text: g.text } : {}) });
  }
  /** 頭のずれを、音の少なくとも 1 コマが動きの中に残る所までに収める。 */
  const shift = (id: string, g: RigGuide, to: number): void => place(id, g, Math.min((ctx.anim()?.duration ?? 0) - KEY_SNAP, Math.max(KEY_SNAP - secondsOf(g), to)));

  // ---- 引いてずらす ----
  track.addEventListener('pointerdown', (e) => {
    const c = current();
    if (e.button !== 0 || pointer.busy || !c) return;
    ctx.focus();
    const t0 = win.raw(e.clientX), off0 = c.g.offset;
    pointer.start(e, {
      cls: 'is-ew',
      auto: (p, dt) => win.edge(p.x, dt),
      move(p) {
        shift(c.id, guide?.get(c.id) ?? c.g, off0 + win.raw(p.x) - t0);
        tip.hidden = false;
        tip.textContent = `音の頭 ${signed(guide?.get(c.id)?.offset ?? 0)}`;
        tip.style.left = `${Math.min(win.w - tip.offsetWidth - 4, Math.max(4, p.x - track.getBoundingClientRect().left + 12))}px`;
      },
      end(moved, p) { tip.hidden = true; const a = ctx.anim(); if (!moved && a) { ctx.keys.set([]); stage.seek(snapMotionTime(a, win.time(p.x))); } }, // 押しただけなら、ほかの行と同じく、その時刻へ
      cancel() { tip.hidden = true; const g = guide?.get(c.id); if (g) place(c.id, g, off0); }, // 元のずれは、動きを短くした後だと、引ける範囲の外の事もある
    });
  });
  track.addEventListener('dblclick', () => openMenu(track));
  track.addEventListener('keydown', (e) => {
    const c = current();
    if (!c || e.ctrlKey || e.metaKey || e.altKey) return;
    const to = e.key === 'ArrowLeft' ? c.g.offset - KEY_SNAP : e.key === 'ArrowRight' ? c.g.offset + KEY_SNAP : e.key === 'Home' ? 0 : null;
    if (to === null && e.key !== 'Enter') return;
    e.preventDefault();
    e.stopPropagation();
    if (to === null) openMenu(track); else shift(c.id, c.g, to);
  });
  more.addEventListener('click', () => openMenu(more));

  // ---- 小さな窓 ----
  function openMenu(from: HTMLElement): void {
    const c = current();
    if (!c) return;
    const back = (): void => { if (from.isConnected && !el.hidden) from.focus({ preventScroll: true }); else ctx.focus(); };
    const anchor = from === track ? new DOMRect(track.getBoundingClientRect().left + 8, track.getBoundingClientRect().top, 1, track.offsetHeight) : from;
    const card = openCard(anchor, `音「${c.g.name}」`, back);
    const now = (): RigGuide => guide?.get(c.id) ?? c.g;
    const volume = rangeEl('音量', 0, 1, 0.01, (v) => `${Math.round(v * 100)}%`, (v) => { const g = now(); guide?.set(c.id, { name: g.name, pcm: g.pcm, offset: g.offset, volume: v, ...(g.text !== undefined ? { text: g.text } : {}) }); });
    volume.set(c.g.volume);
    const btn = (text: string, run: () => void, cls = 'btn btn-secondary btn-sm'): HTMLButtonElement => { const b = h('button', cls, text); b.type = 'button'; b.addEventListener('click', run); return b; };
    const where = h('p', 'tl-card-note'), head = btn('頭をそろえる', () => { shift(c.id, now(), 0); told(); });
    const told = (): void => { const off = now().offset; where.textContent = `長さ ${secText(secondsOf(c.g))} 秒・音の頭 ${signed(off)}`; head.disabled = Math.abs(off) < 1e-6; };
    told();
    const list = h('div', 'tl-card-btns');
    list.append(
      head,
      btn('WAV で保存', () => saveWav(now())),
      btn('別の音に替える…', () => { card.close(false); void lay(true); }),
      btn('外す', () => { void remove(c.id, c.g.name, card.close); }, 'btn btn-secondary btn-sm tl-danger'),
    );
    card.body.append(volume.el, where, list);
  }
  function saveWav(g: RigGuide): void {
    const [l, r] = g.pcm.channels;
    ctx.save(new Blob([encodeWav([[l, r ?? l]]) as BlobPart], { type: 'audio/wav' }), `${safeName(g.name)}.wav`);
  }
  async function remove(id: string, title: string, close: (refocus?: boolean) => void): Promise<void> {
    if (!(await confirmBox(`音「${title}」を、この動きから外しますか。外した音は、元に戻せません。`, '外す', 'やめる', true))) return;
    close(false);
    guide?.set(id, null);
    ctx.focus();
    actions.toast('音を外しました');
  }

  // ---- 敷く ----
  /** replace = 「別の音に替える…」から来た（入れ替えを確かめない）。 */
  async function lay(replace = false): Promise<void> {
    const a = ctx.anim();
    if (!a || !guide) return;
    const file = await actions.pickFile(SOUND_ACCEPT);
    if (!file) return;
    if (file.size > MAX_SOUND_BYTES) { actions.toast(`音のファイルが大きすぎます（${MAX_SOUND_BYTES / 1024 / 1024} MB まで）。短く切ってから入れてください`, 'error'); return; }
    const slow = window.setTimeout(() => actions.toast('音を読んでいます…'), 500);
    let pcm: Pcm;
    try { pcm = await decodeSound(new Uint8Array(await file.arrayBuffer())); if (!(pcm.length > 0)) throw new Error('空の音'); } catch {
      actions.toast(`「${file.name}」を音として読めませんでした。WAV・MP3・M4A・OGG などの音のファイルを選んでください`, 'error');
      return;
    } finally { clearTimeout(slow); }
    const had = guide.get(a.id);
    if (had && !replace && !(await confirmBox(`この動きには、もう音「${had.name}」があります。「${stem(file.name)}」に入れ替えますか。前の音は、元に戻せません。`, '入れ替える'))) return;
    if (!store.motions.some((m) => m.id === a.id)) return; // 読んでいる間に、動きが消された
    guide.set(a.id, { name: stem(file.name), pcm, offset: 0, volume: had?.volume ?? 1 });
    const sec = guide.get(a.id) ? secondsOf(guide.get(a.id)!) : 0;
    if (pcm.length / AUDIO_RATE > GUIDE_MAX_SECONDS + 0.01) actions.toast(`音は ${GUIDE_MAX_SECONDS} 秒までです。初めの ${GUIDE_MAX_SECONDS} 秒を敷きました`);
    await matchLength(a.id, sec);
  }
  /** 音の方が長ければ、動きの長さを合わせるかを聞く。 */
  async function matchLength(id: string, sec: number): Promise<void> {
    const a = ctx.anim();
    if (!a || a.id !== id) return;
    const to = Math.min(MOTION_MAX_SECONDS, Math.ceil(sec * 100 - 1e-6) / 100);
    if (to <= a.duration + 0.02) return;
    const cut = sec > MOTION_MAX_SECONDS ? `動きは ${MOTION_MAX_SECONDS} 秒までなので、音の後ろは入りません。` : '';
    if (!(await confirmBox(`動きの長さを、音に合わせますか（${secText(a.duration)} 秒 → ${secText(to)} 秒）。今のキーの時刻は変わりません。${cut}`, '合わせる', 'そのまま'))) return;
    const now = ctx.anim();
    if (!now || now.id !== id) return;
    const next = setDuration(now, to, 'trim');
    ctx.commit(next.loop ? closeLoop(next) : next, '長さを音に合わせる');
  }

  // ---- 描く ----
  function paint(): void {
    const c = current(), a = ctx.anim();
    if (!c || !a || el.hidden) return;
    const w = Math.round(win.w), H = track.clientHeight, k = Math.min(2, window.devicePixelRatio || 1);
    if (!w || !H) return;
    if (canvas.width !== Math.round(w * k) || canvas.height !== Math.round(H * k)) { canvas.width = Math.round(w * k); canvas.height = Math.round(H * k); canvas.style.width = `${w}px`; canvas.style.height = `${H}px`; }
    const g = canvas.getContext('2d');
    if (!g) return;
    const st = getComputedStyle(canvas), { peak, gain } = waveOf(c.g.pcm);
    g.setTransform(k, 0, 0, k, 0, 0);
    g.clearRect(0, 0, w, H);
    // 鳴る所（動きの中にある分）だけ: 薄い地の上に波
    const x0 = Math.max(0, win.x(Math.max(0, c.g.offset))), x1 = Math.min(w, win.x(Math.min(a.duration, c.g.offset + secondsOf(c.g))));
    if (x1 <= x0) return;
    g.fillStyle = st.borderTopColor;
    g.fillRect(x0, 1, x1 - x0, H - 2);
    g.fillStyle = st.color;
    const mid = H / 2, room = mid - 3, per = PEAK_HZ / win.pps, first = Math.floor(x0);
    let b = (win.now.from + (first - TRACK_PAD) / win.pps - c.g.offset) * PEAK_HZ; // 左端の px の、波の番号
    for (let x = first; x < x1; x++, b += per) {
      let v = 0;
      for (let i = Math.max(0, Math.floor(b)), end = Math.min(peak.length, Math.max(Math.floor(b) + 1, Math.floor(b + per))); i < end; i++) if (peak[i] > v) v = peak[i];
      const y = Math.max(0.5, Math.min(1, v * gain) * room);
      g.fillRect(x, mid - y, 1, y * 2);
    }
  }
  function render(): void {
    const c = current();
    el.hidden = !c;
    if (!c) return;
    if (name.textContent !== c.g.name) { name.textContent = c.g.name; lab.title = `音「${c.g.name}」`; }
    const a = ctx.anim();
    track.setAttribute('aria-valuemin', String(-Math.ceil(secondsOf(c.g))));
    track.setAttribute('aria-valuemax', String(a?.duration ?? 0));
    track.setAttribute('aria-valuenow', c.g.offset.toFixed(2));
    track.setAttribute('aria-valuetext', `音の頭 ${signed(c.g.offset)}`);
    paint();
  }
  const off = guide?.subscribe((id) => { if (id === store.view.animId && store.view.studio) render(); });

  return { el, render, paint, lay: () => lay(), dispose() { off?.(); closeCard(); } };
}
