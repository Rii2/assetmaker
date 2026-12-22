// 「サンプルで試す」: 人形 2 人の短い掛け合い（3 カット）。どの機能が何をするかが見て分かる物。DOM なし。
import { buildMannequin } from '../rig/mannequin.ts';
import { BUILTIN_TEMPLATES } from '../rig/templates.ts';
import type { RigTemplate } from '../rig/types.ts';
import { addActor, addCast, addCut, addLine, applyCameraMove, cutOf, fitCut, newProject, nextLineTime, place, putMotion, setCut, setCutDuration, setItem, setLine, setProject } from './edit.ts';
import { castMotions } from './pose-track.ts';
import type { SceneProject } from './types.ts';

const template = (view: string): RigTemplate => BUILTIN_TEMPLATES.find((t) => t.view === view) ?? BUILTIN_TEMPLATES[0];
/** 素の人形を 1 人足す。 */
export function addMannequin(p: SceneProject, name = '人形', view = 'front'): { p: SceneProject; id: string | null } {
  const t = template(view);
  return addCast(p, { name, character: buildMannequin(t), template: t });
}

export function sampleProject(base: SceneProject = newProject()): SceneProject {
  let p = setProject(newProject({ width: base.width, height: base.height, fps: base.fps }), { name: 'サンプル', ending: { kind: 'black', duration: 0.6 } });
  const id = (r: { p: SceneProject; id: string | null }): string => { p = r.p; return r.id!; };
  const a = id(addMannequin(p, 'アキ')); const b = id(addMannequin(p, 'ハル'));
  const motion = (cast: string, name: string): string | null => castMotions(p.cast.find((m) => m.id === cast)!).find((x) => x.name === name)?.id ?? null;
  const say = (cut: string, actor: string | null, text: string): void => {
    const c = cutOf(p, cut)!; const t = c.lines.length ? nextLineTime(c) : 0.5;
    p = setCutDuration(p, cut, Math.max(c.duration, t + 3));
    const l = id(addLine(p, cut, t, { text, actorId: actor }));
    p = setLine(p, cut, l, { start: t });
  };
  const wide = p.width > p.height;

  const c1 = p.cuts[0].id;
  p = setCut(p, c1, { name: '題名', bg: { kind: 'gradient', color: '#2b3a67', color2: '#e08e79' } });
  const l0 = id(addLine(p, c1, 0.3, { text: 'はじめての動画', position: 'center' }));
  p = setLine(p, c1, l0, { duration: 1.6 });
  p = setCutDuration(p, c1, 2.2);

  const c2 = id(addCut(p, c1));
  p = setCut(p, c2, { name: '出会い', bg: { kind: 'gradient', color: '#bfe3ff', color2: '#fdf3e0' }, transition: { kind: 'fade', duration: 0.5 } });
  const a2 = id(addActor(p, c2, a, { x: wide ? 0.36 : 0.3, y: wide ? 0.93 : 0.8 })); const b2 = id(addActor(p, c2, b, { x: wide ? 0.64 : 0.72, y: wide ? 0.93 : 0.8 }));
  p = setItem(p, c2, a2, { shadow: 0.35 }); p = setItem(p, c2, b2, { shadow: 0.35 });
  say(c2, a2, 'やあ、ここが新しいスタジオだよ。');
  say(c2, b2, 'すごい！もう動いてるね。');
  p = putMotion(p, c2, a2, 0.5, motion(a, '手を振る')).p; p = putMotion(p, c2, a2, 2.6, motion(a, '待機')).p;
  p = fitCut(p, c2);
  p = applyCameraMove(p, c2, 'zoom-in');

  const c3 = id(addCut(p, c2));
  p = setCut(p, c3, { name: '別れ', bg: { kind: 'gradient', color: '#ffd9c0', color2: '#ff9f7f' }, transition: { kind: 'wipe-left', duration: 0.4 } });
  const b3 = id(addActor(p, c3, b, { x: 0.5, y: wide ? 1.1 : 0.95 }));
  p = place(p, c3, b3, 0, { size: wide ? 1.1 : 0.8 });
  say(c3, b3, 'つぎはきみのキャラで作ってみて。');
  p = fitCut(p, c3);
  return p;
}
