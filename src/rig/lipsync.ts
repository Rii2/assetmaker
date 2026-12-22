// セリフの口パク（docs/assetmaker/more-contract.md §3）。声の時刻から「口」スロットのバリエーションを切り替える動きを作る。
// 絵は変えない。口の「開き」「閉じ」（名前に 開き/あ/open・閉じ/closed を含むバリエーション）を時刻で選ぶだけ。
import { variantTag } from './family.ts';
import { newMotion } from './motion-edit.ts';
import { MOTION_MAX_SECONDS, MOTION_MIN_SECONDS } from './pose-types.ts';
import type { BoneTrack, Key, RigAnimation, RigCharacter, RigFamily, RigView, VariantTag } from './types.ts';

export const MOUTH_SLOT = 'mouth';

export interface MouthKey { t: number; tag: 'open' | 'closed' }

/** 口のスロットの準備: ok = 開きと閉じの両方がある。 */
export type MouthReadiness = 'ok' | 'no-mouth' | 'no-open' | 'no-closed';

export function mouthReadiness(c: RigCharacter | null | undefined): MouthReadiness {
  // 下あごが別の絵なら、口の絵が 1 枚でも（無くても）あごで開け閉めできる
  if (c?.slots.jaw?.variants.length) return 'ok';
  const content = c?.slots[MOUTH_SLOT];
  if (!content || !content.variants.length) return 'no-mouth';
  const tags = content.variants.map((v) => variantTag(v.name));
  if (!tags.includes('open')) return 'no-open';
  // 閉じが無くても、印の無いバリエーション（いつもの口）で閉じの代わりになる
  if (!tags.includes('closed') && !tags.some((t) => t === null)) return 'no-closed';
  return 'ok';
}

export const MOUTH_READINESS_TEXT: Record<Exclude<MouthReadiness, 'ok'>, string> = {
  'no-mouth': '「口」のパーツがありません。② で口のパーツを入れると、セリフに合わせて開け閉めします',
  'no-open': '口の「開き」のバリエーションがありません。口に名前が「開き」「あ」「open」の絵を足すと動きます（動きは作れます）',
  'no-closed': '口の「閉じ」のバリエーションがありません。名前が「閉じ」の絵を足すと、閉じた所がはっきりします',
};

/** 下あごの開く角度（度）と、正面・斜めで下がる量（腰 → 首の長さの比）。 */
export const JAW_OPEN_DEG = 14;
export const JAW_OPEN_TY = 0.035;
/** 口の開け閉めに合わせて下あごを動かす。横向きは回す・正面と斜めは下げる。下あごの絵が無いキャラクターでは何も起きない。 */
function jawTrack(view: RigView, tags: readonly { t: number; tag: VariantTag | null }[], duration: number): BoneTrack[] {
  const open = view === 'side' ? JAW_OPEN_DEG : JAW_OPEN_TY;
  const RAMP = 0.05; // 開く・閉じるのにかける時間
  const keys: Key[] = [];
  const put = (t: number, v: number): void => {
    const time = Math.min(duration, Math.max(0, t));
    const last = keys[keys.length - 1];
    if (last && time <= last.t + 1e-6) { last.v = v; return; }
    keys.push({ t: time, v, ease: 'linear' });
  };
  let cur = 0;
  put(0, 0);
  for (const g of tags) {
    const next = g.tag === 'open' ? open : 0;
    if (next === cur) continue;
    // 声の終わりで閉じるときも、その直前まで開いたままにする
    const at = Math.max(0, Math.min(g.t, duration - RAMP));
    put(at, cur);
    put(at + RAMP, next);
    cur = next;
  }
  if (keys.length < 2) return [];
  return [{ bone: 'jaw', prop: view === 'side' ? 'rot' : 'ty', keys }];
}

/** セリフの動き。長さは声の長さ（上限 20 秒）・繰り返さない・口の印と下あごだけ。 */
export function lipSyncMotion(view: RigView, o: { name: string; duration: number; mouth: readonly MouthKey[]; id?: string; family?: RigFamily }): RigAnimation {
  const duration = Math.min(MOTION_MAX_SECONDS, Math.max(MOTION_MIN_SECONDS, o.duration));
  const m = newMotion(view, { name: o.name, duration, loop: false, id: o.id, family: o.family });
  const tags = o.mouth.filter((g) => g.t >= 0 && g.t <= duration).map((g) => ({ t: g.t, tag: g.tag }));
  if (!tags.length || tags[0].t > 0) tags.unshift({ t: 0, tag: 'closed' });
  // 終わりは口を閉じる
  if (tags[tags.length - 1].tag !== 'closed') tags.push({ t: duration, tag: 'closed' });
  return { ...m, tracks: jawTrack(view, tags, duration), slotTracks: [{ slot: MOUTH_SLOT, tags }] };
}

/** セリフから動きの名前（先頭 12 文字・「セリフ: …」）。 */
export function lipSyncName(text: string): string {
  const t = text.replace(/\s+/g, ' ').trim();
  const head = [...t].slice(0, 12).join('');
  return `セリフ: ${head}${[...t].length > 12 ? '…' : ''}`;
}

/** WAV の保存名（ファイル名に使えない文字は _）。 */
export function voiceFileName(text: string): string {
  const head = [...text.replace(/\s+/g, ' ').trim()].slice(0, 20).join('').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_');
  return `${head || 'セリフ'}.wav`;
}
