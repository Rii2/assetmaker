// セリフのすぐ下の「マイクで録る」欄（docs/assetmaker/pro-ui-spec.md §11.1）。録音は src/rig/live/mic.ts の openMic。音は PC の外へ出さない。
// マイクを放す時: 録り終えた・欄を閉じた・別のセリフを選んだ・段や画面を替えた・作品を開き直した・ページを離れた。録っている途中で外れた・ほかへ移った時は、そこまでの声を残す。
import { LiveError } from '../rig/live/device.ts';
import { listDevices, openMic } from '../rig/live/mic.ts';
import type { MicLive } from '../rig/live/types.ts';
import { I_X } from '../rig/ui-a-kit.ts';
import { speechSpans } from '../voice/index.ts';
import type { Pcm } from './mix.ts';
import { AUDIO_RATE } from './types.ts';
import { h, sec } from './ui-form.ts';
import { createListener, slicePcm } from './ui-voices-kit.ts';

/** 1 回に録れる長さ（秒。openMic の上限 20.5 秒の手前で止める）。 */
const MAX = 20;
/** 頭と終わりの静かな所を切る時に、残す長さ（秒）。 */
const PAD = 0.1;
/** 前に選んだマイク（この画面を開いている間だけ覚える）。 */
let lastDevice: string | undefined;

export interface MicHost {
  /** セリフがまだ作品に在る。 */
  exists(): boolean;
  /** そのセリフを選んでいる。 */
  picked(): boolean;
  /** 録った声をセリフに付ける。付いたら true（欄は閉じる）。 */
  use(x: Pcm): Promise<boolean>;
  closed(): void;
}
export interface MicBox {
  readonly lineId: string;
  readonly el: HTMLElement;
  /** 録ったのに、まだ使っていない声がある。 */
  readonly pending: boolean;
  /** 次に押す所へフォーカスを移して、見える所まで送る。 */
  focus(): void;
  /** 出ていてよいかを見直す（描き直しの後に呼ぶ）。 */
  check(): void;
  close(): void;
}
type State = 'opening' | 'ready' | 'rec' | 'done' | 'error';

export function openMicBox(lineId: string, host: MicHost): MicBox {
  let state: State = 'opening'; let live: MicLive | null = null; let opening: AbortController | null = null;
  let taken: Pcm | null = null; let closed = false; let using = false; let held = false; let t0 = 0; let level = 0; let loudest = 0; let raf = 0;
  const ears = createListener(() => show());

  const button = (text: string, cls: string, run: () => void): HTMLButtonElement => { const b = h('button', `btn btn-sm ${cls}`, text); b.type = 'button'; b.addEventListener('click', run); return b; };
  const el = h('div', 'sv-mic'); el.setAttribute('role', 'group'); el.setAttribute('aria-label', 'マイクで録る');
  const device = h('select', 'ra-input se-select'); device.setAttribute('aria-label', '使うマイク');
  const x = h('button', 'ra-ibtn sv-x'); x.type = 'button'; x.innerHTML = I_X; x.setAttribute('aria-label', 'マイクの欄を閉じる'); x.dataset.tip = '閉じる';
  const meter = h('div', 'sv-meter'); meter.setAttribute('role', 'meter'); meter.setAttribute('aria-label', 'マイクの音の大きさ'); meter.setAttribute('aria-valuemin', '0'); meter.setAttribute('aria-valuemax', '100');
  const fill = h('i'); meter.append(fill);
  const time = h('span', 'sv-time');
  const say = h('p', 'se-note'); say.setAttribute('role', 'status');
  const rec = button('● 録る', 'btn-primary sv-rec', () => { if (state === 'rec') stopRec(); else startRec(); });
  const play = button('▶ 聞く', 'btn-secondary', () => { if (taken) ears.toggle('take', taken); });
  const use = button('使う', 'btn-primary', () => void take());
  const again = button('やり直す', 'btn-secondary', () => { taken = null; ears.stop(); void open(lastDevice); });
  const retry = button('マイク', 'btn-secondary', () => void open(lastDevice));
  const top = h('div', 'sv-mic-top'); top.append(device, x);
  const mid = h('div', 'sv-mic-mid'); mid.append(meter, time);
  const acts = h('div', 'sv-mic-acts'); acts.append(rec, play, use, again, retry);
  el.append(top, mid, acts, say);
  x.addEventListener('click', () => close());
  device.addEventListener('change', () => { lastDevice = device.value; void open(device.value); });
  // 欄の中のキーは、この欄だけの物にする（Space で動画が鳴り出さない・Esc は欄を閉じるだけ）
  el.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); } else if (e.key === ' ' || e.key === 'Enter' || e.key.startsWith('Arrow')) e.stopPropagation();
  });

  function show(next: State = state, text?: string): void {
    if (closed) return;
    const moved = next !== state; const grew = moved || (text !== undefined && text !== say.textContent); const mine = el.contains(document.activeElement) || document.activeElement === document.body;
    state = next;
    device.hidden = !device.options.length; device.disabled = state === 'rec' || state === 'opening';
    mid.hidden = state === 'opening' || state === 'error'; meter.hidden = state === 'done';
    rec.hidden = state !== 'ready' && state !== 'rec'; rec.textContent = state === 'rec' ? '■ 止める' : '● 録る'; rec.classList.toggle('on', state === 'rec');
    for (const b of [play, use, again]) { b.hidden = state !== 'done'; b.disabled = using; }
    play.textContent = ears.playing ? '■ 止める' : '▶ 聞く';
    retry.hidden = state !== 'error';
    if (state === 'ready') time.textContent = `${MAX} 秒まで`; else if (state === 'done' && taken) time.textContent = sec(taken.length / AUDIO_RATE);
    if (text !== undefined) say.textContent = text;
    say.hidden = !say.textContent; say.classList.toggle('sv-bad', state === 'error');
    if (!grew || !mine) return;
    // 押したボタンが隠れたら、次に押す物へ。出た文が欄の下に隠れないように、見える所まで送る
    if (moved) (state === 'ready' || state === 'rec' ? rec : state === 'done' ? play : state === 'error' ? retry : x).focus({ preventScroll: true });
    el.scrollIntoView({ block: 'nearest' });
  }
  /** 計器と時間（1 コマに 1 回）。 */
  function paint(): void {
    raf = 0;
    const v = Math.round(Math.min(1, Math.max(0, (20 * Math.log10(Math.max(1e-6, level)) + 60) / 54)) * 100);
    fill.style.width = `${v}%`; meter.setAttribute('aria-valuenow', String(v));
    if (state === 'rec') time.textContent = `${Math.min(MAX, (performance.now() - t0) / 1000).toFixed(1)} / ${MAX} 秒`;
  }
  function onFrame(loudness: number): void {
    level = loudness; loudest = Math.max(loudest, loudness);
    if (!raf) raf = requestAnimationFrame(paint);
    const past = (performance.now() - t0) / 1000;
    if (state === 'rec' && past >= MAX) stopRec(`${MAX} 秒で止めました。もっと長いセリフは、録音したファイルを「録音した声を付ける…」で付けられます`);
    else if (state === 'ready' && past > 2.5 && loudest < 0.0008 && !say.textContent) show('ready', '音が届いていません。マイクの電源か、使うマイクの選びを確かめてください');
    else if (state === 'ready' && loudest >= 0.0008 && say.textContent) show('ready', '');
  }
  /** マイクを放す。 */
  function quit(): void { opening?.abort(); opening = null; live?.stop(); live = null; level = 0; }

  async function open(id?: string): Promise<void> {
    quit();
    const ac = new AbortController(); opening = ac;
    show('opening', 'マイクを開いています');
    const slow = setTimeout(() => { if (opening === ac) show('opening', 'ブラウザが聞いてきたら、「許可」を押してください'); }, 900);
    try {
      const m = await openMic({ deviceId: id, onFrame: (_f, loudness) => onFrame(loudness), onError: (t) => { if (state === 'rec') { stopRec('マイクが外れたので、そこまでの声で止めました'); return; } live = null; show('error', t); }, signal: ac.signal });
      if (ac.signal.aborted) { m.stop(); return; }
      opening = null; live = m; t0 = performance.now(); loudest = 0;
      const list = await listDevices('mic'); // 名前は、許しが出た後でないと分からない
      if (live !== m) return;
      device.replaceChildren(...list.map((d) => { const o = h('option', undefined, d.name); o.value = d.id; return o; }));
      device.value = list.some((d) => d.id === m.deviceId) ? m.deviceId : list[0]?.id ?? '';
      show('ready', '');
    } catch (e) {
      if (ac.signal.aborted) return;
      opening = null;
      show('error', e instanceof LiveError ? e.message : 'マイクを開けませんでした。もう一度「マイク」を押してください');
    } finally { clearTimeout(slow); }
  }
  function startRec(): void {
    if (!live || state !== 'ready') return;
    live.startRecord(); t0 = performance.now(); show('rec', '');
  }
  function stopRec(note = ''): void {
    if (state !== 'rec') return;
    const raw = live?.stopRecord() ?? null; quit();
    if (!raw?.length) { show('error', '音が録れませんでした。もう一度「マイク」を押してください'); return; }
    const all: Pcm = { channels: [raw], length: raw.length }; const [s] = speechSpans(raw, AUDIO_RATE, { gap: 60, pad: PAD });
    taken = s ? slicePcm(all, s.from, s.to) : all;
    show('done', note || (s ? '頭と終わりの静かな所は切りました' : '声が聞こえませんでした。マイクの向きと音の大きさを確かめて、「やり直す」を押してください'));
  }
  async function take(): Promise<void> {
    if (!taken || using) return;
    held = el.contains(document.activeElement); // 付けている間はボタンを押せなくするので、フォーカスが外れる。後で戻す
    ears.stop(); using = true; show();
    const ok = await host.use(taken);
    using = false;
    if (ok) { taken = null; close(); return; }
    show();
    if (held && document.activeElement === document.body) use.focus({ preventScroll: true });
  }

  function check(): void {
    if (closed) return;
    if (!host.exists()) { close(); return; }
    if (state === 'done' || (host.picked() && el.isConnected && el.checkVisibility())) return;
    // 録っている途中なら、そこまでの声は残す（マイクは放す）
    if (state === 'rec') stopRec(); else close();
  }
  function close(): void {
    if (closed) return;
    const inside = el.contains(document.activeElement) || (using === false && held && document.activeElement === document.body);
    closed = true; clearInterval(watch); window.removeEventListener('pagehide', close);
    cancelAnimationFrame(raf); quit(); ears.close();
    host.closed();
    if (inside) el.parentElement?.querySelector<HTMLElement>('[aria-haspopup="menu"]')?.focus({ preventScroll: true });
    el.remove();
  }
  // 段を閉じた・ほかの画面へ移った事は知らせが来ないので、見えているかを自分で見る
  const watch = setInterval(check, 200);
  window.addEventListener('pagehide', close);
  void open(lastDevice);
  return {
    lineId, el, check, close,
    get pending() { return state === 'done' && taken !== null; },
    focus() { (state === 'ready' ? rec : state === 'done' ? play : x).focus({ preventScroll: true }); el.scrollIntoView({ block: 'nearest' }); },
  };
}
