// キャラクターの小さい絵（待機の 1 コマ目）。動画の出演者の札と、最初の画面の「続きから」の札で使う。
import type { RigAnimation, RigCharacter, RigTemplate } from '../rig/types.ts';
import { addActor, addCast, newProject, place, setCut } from './edit.ts';
import { ScenePainter } from './paint.ts';

export function castPicture(m: { character: RigCharacter; template: RigTemplate; motions?: readonly RigAnimation[] }, px: number): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = c.height = px;
  const cast = addCast(newProject({ width: 512, height: 512 }), m);
  const q = addActor(cast.p, cast.p.cuts[0].id, cast.id!, { x: 0.5, y: 0.98 }).p;
  const p = setCut(place(q, q.cuts[0].id, q.cuts[0].items[0].id, 0, { size: 0.95 }), q.cuts[0].id, { bg: { kind: 'none' } });
  const painter = new ScenePainter({ createCanvas: (w, h) => { const x = document.createElement('canvas'); x.width = w; x.height = h; return { ctx: x.getContext('2d')!, source: x }; }, image: () => null });
  painter.paintCut(c.getContext('2d')!, px, px, p, { index: 0, local: 0 }, { transparent: true });
  painter.dispose();
  return c;
}
