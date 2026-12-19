// プリセットのアニメーション。ENGINE は待機 2 種だけ（残りは MOTION が同じフォルダへ足す）。
import type { BoneProp, Key, RigAnimation, RigView } from '../types.ts';

/** 繰り返しのトラック: 値の並び（最初と最後は同じ）を等間隔のキーにする。 */
export function loopTrack(bone: string, prop: BoneProp, duration: number, values: readonly number[]): RigAnimation['tracks'][number] {
  const n = values.length - 1;
  const keys: Key[] = values.map((v, i) => ({ t: (duration * i) / n, v }));
  return { bone, prop, keys };
}

const IDLE_DURATION = 2.4;

const idle: RigAnimation = {
  version: 1, id: 'idle', name: '待機', family: 'humanoid', views: ['front'], duration: IDLE_DURATION, loop: true, builtin: true,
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

export const PRESET_ANIMATIONS: readonly RigAnimation[] = [idle, sideIdle];

export function animationsFor(view: RigView): RigAnimation[] {
  return PRESET_ANIMATIONS.filter((a) => a.views.includes(view));
}
