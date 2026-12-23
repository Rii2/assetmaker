// プリセットのアニメーション（並びは一覧の並び）。書き方の約束は docs/assetmaker/animal-contract.md。
import type { BoneProp, Key, RigAnimation, RigFamily, RigView } from '../types.ts';
import { motionFits } from '../family.ts';
import { FRONT_PRESETS } from './front.ts';
import { SIDE_PRESETS } from './side.ts';
import { ACT_PRESETS } from './act.ts';
import { SIDE_MORE } from './side-more.ts';
import { QUAD_PRESETS } from './quad.ts';
import { BATTLE_PRESETS, QUARTER_PRESETS } from './battle.ts';
import { FACE_ANIMATIONS } from './face.ts';
import { EXTRA_FRONT, EXTRA_SIDE } from './extra.ts';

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

export const PRESET_ANIMATIONS: readonly RigAnimation[] = [idle, ...FRONT_PRESETS, ...QUARTER_PRESETS, ...EXTRA_FRONT, ...ACT_PRESETS, ...BATTLE_PRESETS, sideIdle, ...SIDE_PRESETS, ...EXTRA_SIDE, ...SIDE_MORE, ...FACE_ANIMATIONS, ...QUAD_PRESETS];

/** その骨格の型・向きで使えるプリセット。 */
export function animationsFor(view: RigView, family: RigFamily = 'humanoid'): RigAnimation[] {
  return PRESET_ANIMATIONS.filter((a) => motionFits(a, view, family));
}
