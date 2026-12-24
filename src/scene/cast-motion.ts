// 出演者の中身と「自分の動き」: アニメの今の姿と同じか・.ammotion の動きを誰に足すか。DOM なし・Node で試験できる。契約は docs/assetmaker/pro-contract.md §7.1。
import { motionFits } from '../rig/family.ts';
import { newMotionId } from '../rig/motion-edit.ts';
import { RIG_MAX_MOTIONS } from '../rig/types.ts';
import type { RigAnimation, RigFamily, RigView } from '../rig/types.ts';
import { cutOf } from './edit.ts';
import type { Pick as Picked } from './store.ts';
import type { CastMember, SceneProject } from './types.ts';

const same = (a: unknown, b: unknown): boolean => a === b || JSON.stringify(a) === JSON.stringify(b);
/** アニメの今の姿 r が、出演者 old と同じか（絵・素体・自分の動きの全部。同じなら入れ替えない）。 */
export function sameCast(old: CastMember, r: Pick<CastMember, 'character' | 'template' | 'motions'>): boolean {
  return old.character === r.character && same(old.template, r.template) && old.motions.length === r.motions.length && old.motions.every((m, i) => same(m, r.motions[i]));
}

/**
 * アニメのキャラ r が、もう居る出演者のどれか（素体が同じ物だけ・契約 §12.4）: 出演者の名前が同じ人 → 入れた時のキャラの名前が同じ人（動画で名前を変えていても見つかる。何人も居たら決められない）。
 * sure = false は、聞いてから入れ替える: 入れた時のキャラの名前だけが同じで、見ている自分の動きを前から持つのでも、同じ自分の動きを使っているのでもない人（台本で作った人形など）・
 * 名前では分からないが、見ている自分の動きを持つ人。
 */
export function knownCast(p: SceneProject, r: Pick<CastMember, 'character' | 'template' | 'motions'> & { showing?: { motionId: string } | null }): { id: string; sure: boolean } | null {
  const all = p.cast.filter((c) => c.template.id === r.template.id); const named = all.filter((c) => c.character.name === r.character.name);
  const it = all.find((c) => c.name === r.character.name);
  if (it) return { id: it.id, sure: true };
  const own = r.motions.find((m) => m.id === r.showing?.motionId); const holds = (c: CastMember): boolean => !!own && c.motions.some((m) => m.id === own.id);
  if (named.length === 1) {
    const [c] = named; const uses = p.cuts.some((k) => k.items.some((i) => i.kind === 'actor' && i.castId === c.id && i.motions.some((x) => r.motions.some((m) => m.id === x.motionId))));
    return { id: c.id, sure: holds(c) || uses };
  }
  const had = all.find(holds);
  return had ? { id: had.id, sure: false } : null;
}

/** 今選んでいる物の出演者（置いた人・その動き・キー・表情・衣装）。ほかの物を選んでいれば null。 */
export function pickedCast(p: SceneProject, cutId: string, pick: Picked): string | null {
  const id = pick.kind === 'item' ? pick.id : pick.kind === 'motion' || pick.kind === 'face' || pick.kind === 'skin' ? pick.itemId : pick.kind === 'key' ? pick.who : null;
  const it = id === null ? undefined : cutOf(p, cutId)?.items.find((i) => i.id === id);
  return it?.kind === 'actor' ? it.castId : null;
}

const VIEW: Readonly<Record<RigView, string>> = { front: '正面', side: '横向き', quarter: '斜め' };
const FAMILY: Readonly<Record<RigFamily, string>> = { humanoid: '人の形', quadruped: '四足' };
/** どんなキャラのための動きか（「横向き」「四足・正面」）。 */
const made = (a: Pick<RigAnimation, 'family' | 'views'>): string => `${a.family === 'humanoid' ? '' : `${FAMILY[a.family]}・`}${a.views.map((v) => VIEW[v]).join('と')}`;

/** castId = 動きを足した出演者（null = 足せなかった。why が画面に出す訳）。castId があって p が元のままなら、同じ動きがもう入っていた。 */
export interface MotionAdded { p: SceneProject; castId: string | null; why: string }
/** 自分の動きを、出演者 picked に足す。null なら、使える最初の出演者に。同じ中身の動きは重ねない（id だけが同じ別の動きには、新しい id を振る）。 */
export function addCastMotion(p: SceneProject, a: RigAnimation, picked: string | null): MotionAdded {
  const no = (why: string): MotionAdded => ({ p, castId: null, why });
  const fits = (m: CastMember): boolean => motionFits({ ...a, builtin: false }, m.character.view, m.character.family);
  const m = p.cast.find((c) => (picked === null ? fits(c) : c.id === picked));
  if (!p.cast.length) return no('動きを足すキャラがいません。先にキャラを入れてください');
  if (!m) return no(`${made(a)}のキャラのための動きです。使えるキャラがいません。合うキャラを入れてから、もう一度入れてください`);
  if (!fits(m)) return no(`${made(a)}のキャラのための動きなので、「${m.name}」（${made({ family: m.character.family, views: [m.character.view] })}）には使えません`);
  const bare = (x: RigAnimation): RigAnimation => ({ ...x, id: '', builtin: false });
  if (m.motions.some((x) => same(bare(x), bare(a)))) return { p, castId: m.id, why: '' };
  if (m.motions.length >= RIG_MAX_MOTIONS) return no(`「${m.name}」の自分の動きは、もう ${RIG_MAX_MOTIONS} 個あります。これ以上は足せません`);
  let id = a.id;
  while (m.motions.some((x) => x.id === id)) id = newMotionId();
  const next: CastMember = { ...m, motions: [...m.motions, { ...a, id, builtin: false }] };
  return { p: { ...p, cast: p.cast.map((c) => (c === m ? next : c)) }, castId: m.id, why: '' };
}
