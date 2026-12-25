// プリセットのアニメーション（並びは一覧の並び）。書き方の約束は docs/assetmaker/animal-contract.md。
import type { BoneProp, Key, RigAnimation, RigFamily, RigView } from '../types.ts';
import { motionFits } from '../family.ts';
import { FRONT_PRESETS, FRONT_QUARTER_FORMS } from './front.ts';
import { SIDE_PRESETS } from './side.ts';
import { ACT_PRESETS, ACT_QUARTER_FORMS } from './act.ts';
import { SIDE_MORE } from './side-more.ts';
import { QUAD_PRESETS } from './quad.ts';
import { BATTLE_PRESETS, BATTLE_QUARTER_FORMS, QUARTER_PRESETS } from './battle.ts';
import { FACE_ANIMATIONS } from './face.ts';
import { EXTRA_FRONT, EXTRA_QUARTER_FORMS, EXTRA_SIDE } from './extra.ts';
import { withHands } from './hands.ts';

/** 繰り返しのトラック: 値の並び（最初と最後は同じ）を等間隔のキーにする。 */
export function loopTrack(bone: string, prop: BoneProp, duration: number, values: readonly number[]): RigAnimation['tracks'][number] {
  const n = values.length - 1;
  const keys: Key[] = values.map((v, i) => ({ t: (duration * i) / n, v }));
  return { bone, prop, keys };
}

const IDLE_DURATION = 2.4;

const idle: RigAnimation = {
  version: 1, id: 'idle', name: '待機', family: 'humanoid', views: ['front', 'quarter'], duration: IDLE_DURATION, loop: true, builtin: true,
  tracks: [
    loopTrack('hip', 'ty', IDLE_DURATION, [0, 0.008, 0]),
    loopTrack('chest', 'rot', IDLE_DURATION, [0, 0.8, 0]),
    loopTrack('head', 'rot', IDLE_DURATION, [0, -1, 0]),
    loopTrack('armUpperL', 'rot', IDLE_DURATION, [0, 2, 0]),
    loopTrack('armUpperR', 'rot', IDLE_DURATION, [0, -2, 0]),
    loopTrack('armLowerL', 'rot', IDLE_DURATION, [0, 1.5, 0]),
    loopTrack('armLowerR', 'rot', IDLE_DURATION, [0, -1.5, 0]),
  ],
};

const sideIdle: RigAnimation = {
  version: 1, id: 'side-idle', name: '待機', family: 'humanoid', views: ['side'], duration: IDLE_DURATION, loop: true, builtin: true,
  tracks: [
    loopTrack('hip', 'ty', IDLE_DURATION, [0, 0.008, 0]),
    loopTrack('chest', 'rot', IDLE_DURATION, [0, 0.8, 0]),
    loopTrack('head', 'rot', IDLE_DURATION, [0, -1, 0]),
    loopTrack('armUpperR', 'rot', IDLE_DURATION, [0, 2.5, 0]),
    loopTrack('armUpperL', 'rot', IDLE_DURATION, [0, 2, 0]),
    loopTrack('armLowerR', 'rot', IDLE_DURATION, [0, 2, 0]),
    loopTrack('armLowerL', 'rot', IDLE_DURATION, [0, 1.5, 0]),
  ],
};

export const PRESET_ANIMATIONS: readonly RigAnimation[] = [idle, ...FRONT_PRESETS, ...QUARTER_PRESETS, ...EXTRA_FRONT, ...ACT_PRESETS, ...BATTLE_PRESETS, sideIdle, ...SIDE_PRESETS, ...EXTRA_SIDE, ...SIDE_MORE, ...FACE_ANIMATIONS, ...QUAD_PRESETS].map(withHands); // 手の形は hands.ts の表を重ねる

/**
 * 斜めの一覧でだけ、同じ id の動きと差し替える形（手を見せる 7 つと、しゃがみ。正面の形のままだと、頭の大きい素体で、手が頭や髪の後ろに隠れるか、目に掛かる。しゃがみは、すねと足がひしゃげる）。
 * id・名前・長さは元のままなので、id や名前で動きを指している物（保存した作品・動画のカット・一括・MCP）は切れない。
 * PRESET_ANIMATIONS（id は 1 つずつ）には入れない。
 */
const QUARTER_FORMS: ReadonlyMap<string, RigAnimation> = new Map([...FRONT_QUARTER_FORMS, ...EXTRA_QUARTER_FORMS, ...ACT_QUARTER_FORMS, ...BATTLE_QUARTER_FORMS].map((a) => [a.id, withHands(a)])); // 重ねるのは形を替えた後（同じスロットの行を替えても手の形が残る）

/** その骨格の型・向きで使えるプリセット。斜めは、手を見せる動きだけ斜めの形になる。 */
export function animationsFor(view: RigView, family: RigFamily = 'humanoid'): RigAnimation[] {
  const list = PRESET_ANIMATIONS.filter((a) => motionFits(a, view, family));
  return view === 'quarter' ? list.map((a) => QUARTER_FORMS.get(a.id) ?? a) : list;
}
