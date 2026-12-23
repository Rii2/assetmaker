// シートの JSON と Godot の場面に入れる合図。合図の中身は web.ts の motionEvents（Web・DragonBones・パーツ別と同じ）。
import type { RigAnimation, RigCharacter, RigTemplate } from '../types.ts';
import { motionEvents } from './web.ts';

/** t = 動きの頭からの秒・frame = その動きの中のコマの番号（0 から）。 */
export interface FrameEvent { t: number; frame: number; name: string }

/**
 * frames = その動きのコマ数。一番近いコマにする。コマの時刻は anim.ts の frameTime と同じ:
 * 繰り返す動きは等間隔（長さ / コマ数）・1 回きりは 1 / fps で、最後のコマだけは長さちょうど（間隔が短い）。
 */
export function frameEvents(c: RigCharacter, t: RigTemplate, a: RigAnimation, frames: number, fps: number): FrameEvent[] {
  // 付けた合図が無い動きは骨を解いて読むので、素体の関節が要る
  if (!a.events && !t.joints) return [];
  const last = frames - 1;
  const near = (at: number): number => {
    const i = Math.max(0, Math.min(last, Math.round(a.loop && a.duration > 0 ? (at / a.duration) * frames : at * fps)));
    if (a.loop || last < 1) return i;
    const j = Math.min(i, last - 1);
    return Math.abs(a.duration - at) <= Math.abs(j / fps - at) ? last : j;
  };
  return motionEvents(c, t, a).map((e) => ({ t: e.t, frame: near(e.t), name: e.name }));
}
