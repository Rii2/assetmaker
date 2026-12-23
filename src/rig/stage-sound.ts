// ステージの音: 再生の帯の「音」のボタンと、動きの時刻を音の時計に合わせる所。仕様は docs/assetmaker/pro-ui-spec.md §2.4。
// 枠から guide（動きに敷く音）が渡されていない時、ステージはこれを作らない（音の無い、今までどおりの再生）。
import { createGuidePlayer, samePcm } from './guide-player.ts';
import type { GuidePlayer } from './guide-player.ts';
import type { Span } from './stage-live.ts';
import type { RigGuide, RigGuideStore } from './ui-types.ts';

/** 「音」の入切の控え（'0' = 消す）。 */
const SOUND_KEY = 'assetmaker.rig.sound';
/** 音のずらし・区間を引く手が止まったとみなすまで（ミリ秒）。引いている間に毎コマ鳴らし直すと、鳴り始めを待ち続けて、音も絵も止まる。 */
const SETTLE_MS = 120;
const ICON = {
  on: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 10v4h3l4 3.5v-11L8 10z"/><path d="M15.5 9.5a3.6 3.6 0 0 1 0 5M18 7a7.2 7.2 0 0 1 0 10"/></svg>',
  off: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 10v4h3l4 3.5v-11L8 10z"/><path d="M16 9.8l4.4 4.4M20.4 9.8L16 14.2"/></svg>',
};

export interface StageSound {
  /** 帯に置くボタン（音のある動きの時だけ見せる）。 */
  readonly button: HTMLButtonElement;
  /**
   * 再生しているコマごとに呼ぶ。動き id に音が敷いてあれば鳴らし、音の時計で見た動きの時刻を返す。null = 鳴っていない（画面の時計で進める）。
   * 前のコマに返した時刻と t が違う（時刻を動かした）・速さ・音が変わった時は、t から鳴らし直す。
   * 音のずらし・区間だけが変わった時は、引いている間は今の鳴らし方のまま進め、手が止まったら今の所から鳴らし直す（今の所が新しい区間の外なら、すぐ）。
   */
  follow(id: string, t: number, rate: number, loop: Span | null): number | null;
  /** 止める（再生していないコマごとに呼んでよい）。 */
  rest(): void;
  /** 時刻 t の 1 コマだけ鳴らす（目盛り・つまみを引いている間）。 */
  scrub(id: string | null, t: number): void;
  /** 今の動きに合わせて、ボタンを出し入れする。locked = 演じている間（鳴らさないので、押せなくして、わけを出す）。 */
  show(id: string | null, locked?: boolean): void;
  readonly playing: boolean;
  dispose(): void;
}

function readMuted(): boolean { try { return localStorage.getItem(SOUND_KEY) === '0'; } catch { return false; } }
function writeMuted(m: boolean): void { try { localStorage.setItem(SOUND_KEY, m ? '0' : '1'); } catch { /* 覚えられなくても動く */ } }

/** onChange = 音が敷かれた・変わった・外れた・入切した時の知らせ（描き直しときっかけ）。 */
export function createStageSound(guide: RigGuideStore, onChange: (motionId: string | null) => void, player: GuidePlayer = createGuidePlayer(), wall: () => number = () => performance.now()): StageSound {
  player.muted = readMuted();
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'rg-ibtn rg-soundbtn';
  button.hidden = true;
  const face = (): void => {
    const on = !player.muted;
    button.innerHTML = on ? ICON.on : ICON.off;
    button.classList.toggle('on', on);
    button.setAttribute('aria-pressed', String(on));
    button.setAttribute('aria-label', '敷いた音を鳴らす');
    button.setAttribute('data-tip', button.disabled ? '演じている間は鳴りません' : on ? '音を消す' : '音を鳴らす');
  };
  button.addEventListener('click', () => {
    player.muted = !player.muted;
    writeMuted(player.muted);
    face();
    onChange(null);
  });
  face();

  /** 今鳴らしている物（何が変わったら鳴らし直すか）。plan = 鳴らし始めた時の、音のずらしと区間。 */
  let song: { id: string; g: RigGuide; rate: number; plan: string; last: number } | null = null;
  /** 引いている途中の plan と、それに変わった時刻。 */
  let moving: { plan: string; since: number } | null = null;
  const rest = (): void => { moving = null; if (song) { song = null; player.stop(); } };
  const off = guide.subscribe((id) => onChange(id));

  return {
    button,
    follow(id, t, rate, loop) {
      const g = player.muted ? null : guide.get(id);
      if (!g) { rest(); return null; }
      const plan = [g.offset, loop?.from ?? '', loop?.to ?? ''].join();
      let at = t;
      if (song && song.id === id && samePcm(song.g.pcm, g.pcm) && song.rate === rate && song.last === t) {
        const now = player.now();
        if (now !== null) {
          if (plan === song.plan) moving = null;
          else if (moving?.plan !== plan) moving = { plan, since: wall() };
          const inside = !loop || (now >= loop.from && now < loop.to);
          if (!moving || (inside && wall() - moving.since < SETTLE_MS)) {
            if (song.g.volume !== g.volume) player.volume(g.volume);
            song.g = g;
            song.last = now;
            return now;
          }
          at = now;
        }
      }
      song = null;
      moving = null;
      if (!player.start(g, at, rate, loop)) return null;
      const now = player.now() ?? at;
      song = { id, g, rate, plan, last: now };
      return now;
    },
    rest,
    scrub(id, t) {
      const g = id ? guide.get(id) : null;
      if (g) { rest(); player.scrub(g, t); }
    },
    show(id, locked = false) {
      const has = !!id && guide.get(id) !== null;
      button.hidden = !has;
      button.parentElement?.classList.toggle('rg-has-sound', has);
      if (button.disabled !== locked) { button.disabled = locked; face(); }
    },
    get playing() { return song !== null; },
    dispose() { off(); song = null; player.dispose(); },
  };
}
