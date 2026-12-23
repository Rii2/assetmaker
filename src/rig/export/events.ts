// シートの JSON と Godot の場面に入れる合図。合図の中身は web.ts の motionEvents（Web・DragonBones・パーツ別と同じ）。
import type { RigAnimation, RigCharacter, RigTemplate } from '../types.ts';
import { motionEvents } from './web.ts';

/** t = 動きの頭からの秒・frame = その動きの中のコマの番号（0 から）。 */
export interface FrameEvent { t: number; frame: number; name: string }

/** frames = その動きのコマ数。繰り返す動きのコマは等間隔（長さ / コマ数）・1 回きりは 1 / fps。一番近いコマにする。 */
export function frameEvents(c: RigCharacter, t: RigTemplate, a: RigAnimation, frames: number, fps: number): FrameEvent[] {
  // 付けた合図が無い動きは骨を解いて読むので、素体の関節が要る
  if (!a.events && !t.joints) return [];
  return motionEvents(c, t, a).map((e) => ({
    t: e.t,
    frame: Math.max(0, Math.min(frames - 1, Math.round(a.loop && a.duration > 0 ? (e.t / a.duration) * frames : e.t * fps))),
    name: e.name,
  }));
}
