// Run with: node --experimental-strip-types --no-warnings tests/scene-spill.test.ts
// カットをまたぐ声の口（src/scene/timeline.ts の spillLines・docs/assetmaker/pro-contract.md §12.3）の試験:
// 声の途中で分ける・短くする・2 つより前から続く長い声・足さない物（声なし・収まっている・鳴らない）・同じ人が 2 人・切り替え。
import { buildMannequin } from '../src/rig/mannequin.ts';
import { BUILTIN_TEMPLATES } from '../src/rig/templates.ts';
import type { MouthKey } from '../src/rig/types.ts';
import * as E from '../src/scene/edit.ts';
import { mixPlan } from '../src/scene/mix.ts';
import { ScenePainter } from '../src/scene/paint.ts';
import { layoutOf, spillLines } from '../src/scene/timeline.ts';
import { AUDIO_RATE } from '../src/scene/types.ts';
import type { ActorItem, SceneProject } from '../src/scene/types.ts';

let passes = 0;
let failures = 0;
function check(name: string, ok: boolean, detail = ''): void {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
  if (ok) passes++; else failures++;
}
const J = JSON.stringify;
const must = (r: E.Added): { p: SceneProject; id: string } => { if (r.id === null) throw new Error('足せませんでした'); return { p: r.p, id: r.id }; };
const front = BUILTIN_TEMPLATES.find((t) => t.view === 'front')!;
const doll = buildMannequin(front);
const env = { createCanvas: () => { throw new Error('絵は描かない'); }, image: () => null };
/** 0.2 秒ごとに開いて閉じる口（コマの境目から外す）。 */
const flap = (sec: number): MouthKey[] => Array.from({ length: Math.floor(sec / 0.2) }, (_, i) => ({ t: i * 0.2 + 0.01, tag: i % 2 ? 'closed' : 'open' }));

/** i 番目のカットの k 番目の人の、コマごとの口（画面に描く物と同じ道）。o = 開き。 */
const lips = (p: SceneProject, i: number, k = 0, painter = new ScenePainter(env)): string => {
  const c = p.cuts[i]; const it = c.items.filter((x): x is ActorItem => x.kind === 'actor')[k]; const t = painter.trackOf(p, c, it, p.cast.find((m) => m.id === it.castId)!);
  return Array.from({ length: Math.round(c.duration * p.fps) }, (_, f) => (t.solve(f).items.some((x) => x.slot === 'mouth' && x.attachment.name === '開き') ? 'o' : '-')).join('');
};
/** 1 つのカット（sec 秒）に 1 人。 */
const room = (sec: number): { p: SceneProject; cast: string; who: string } => { const a = must(E.addCast(E.newProject(), { character: doll, template: front, name: 'アキ' })); const b = must(E.addActor(a.p, 'c1', a.id)); return { p: E.setCutDuration(b.p, 'c1', sec), cast: a.id, who: b.id }; };
/** 声つきのセリフを足す。voice = null なら声なし（長さは sec）。 */
const say = (p: SceneProject, cutId: string, who: string, start: number, sec: number, voice: number | null = sec): SceneProject => {
  const l = must(E.addLine(p, cutId, start, { text: 'あ', actorId: who }));
  const q = voice === null ? E.setLine(l.p, cutId, l.id, { duration: sec }) : E.setLineVoice(l.p, cutId, l.id, { mime: 'audio/wav', bytes: new Uint8Array([1, 2]), duration: voice, mouth: [] });
  return E.setLineMouth(q, cutId, l.id, flap(sec), false);
};
/** 後ろへ、同じ出演者の居るカットを足す。 */
const next = (p: SceneProject, cast: string, sec: number): { p: SceneProject; cut: string; who: string } => { const c = must(E.addCut(p, null)); const a = must(E.addActor(c.p, c.id, cast)); return { p: E.setCutDuration(a.p, c.id, sec), cut: c.id, who: a.id }; };

// ---- 1. 声の途中で分ける ----
{
  const r = room(6); const p = say(r.p, 'c1', r.who, 0.5, 4); const was = lips(p, 0);
  const bad: string[] = [];
  for (const at of [0.7, 1.1, 2, 3.3, 4.4, 4.6]) { const q = must(E.splitCut(p, 'c1', at)).p; const now = lips(q, 0) + lips(q, 1); if (now !== was) bad.push(`${at} 秒: ${now}`); if (q.cuts[1].lines.length) bad.push(`${at} 秒: セリフが増えた`); }
  check('声の途中のどこで分けても、どのコマの口も分ける前と同じ・後ろのカットにセリフは増えない', was.slice(60).includes('o') && !bad.length, bad.join(' ／ '));
  let q = must(E.splitCut(p, 'c1', 3)).p; q = must(E.splitCut(q, 'c1', 1.5)).p; const all = lips(q, 0) + lips(q, 1) + lips(q, 2);
  check('2 回分けても、2 つ前のカットからはみ出した声で口が続く', q.cuts.length === 3 && all === was, all);
  const s = spillLines(q, q.cuts[2].id, r.cast); check('始まりは、そのカットの頭からの秒（負）', s.length === 1 && Math.abs(s[0].start - (0.5 - 3)) < 1e-9 && spillLines(q, 'c1', r.cast).length === 0, J(s.map((l) => l.start)));
}

// ---- 2. カットを短くする・次のカットの自分のセリフ ----
{
  const r = room(5); const n = next(say(r.p, 'c1', r.who, 0.5, 4), r.cast, 4); const quiet = lips(n.p, 1); const short = E.setCutDuration(n.p, 'c1', 2); const full = lips(E.setCutDuration(n.p, 'c1', 5), 0);
  check('声がカットの中に収まっていれば、次のカットの口は動かない・足す物が無い', !quiet.includes('o') && spillLines(n.p, n.cut, r.cast).length === 0);
  const got = lips(short, 1); check('カットを短くして声がはみ出したら、次のカットで口が続き、声の終わりで止まる', got.slice(0, 75) === full.slice(60, 135) && got.slice(0, 75).includes('o') && !got.slice(75).includes('o'), got);
  // 自分のセリフが始まったら、そちらの口
  const added = say(short, n.cut, n.who, 1, 0.5); const talk = E.setLineMouth(added, n.cut, added.cuts[1].lines[0].id, [{ t: 0, tag: 'closed' }], false); const mine = lips(talk, 1);
  check('そのカットの自分のセリフが始まったら、そちらが勝つ・終わったら、はみ出した声の口に戻る', talk.cuts[1].lines.length === 1 && mine.slice(0, 30) === got.slice(0, 30) && !mine.slice(30, 52).includes('o') && mine.slice(53) === got.slice(53), mine);
  // 続きから計算しても同じ（短くした後に、同じ道具で描き続ける）
  const painter = new ScenePainter(env); lips(n.p, 1, 0, painter); check('先に描いた後で短くしても、口が替わる（覚えた姿勢を使い回さない）', lips(short, 1, 0, painter) === got && lips(n.p, 1, 0, painter) === quiet);
  let far = short; far = E.setCutDuration(far, 'c1', 0.4); check('短くしたカットの終わりより後ろに始まるセリフ（鳴らない）は、足さない', far.cuts[0].duration < 0.5 + 1e-9 && spillLines(far, n.cut, r.cast).length === 0 && !mixPlan(far).clips.length);
}

// ---- 3. 足さない物 ----
{
  const r = room(5); const base = (voice: number | null, sec = 4): SceneProject => E.setCutDuration(next(say(r.p, 'c1', r.who, 0.5, sec, voice), r.cast, 4).p, 'c1', 2); const cut = (p: SceneProject): string => p.cuts[1].id;
  check('声の無いセリフは足さない（字幕といっしょに、カットの終わりで止まる）', spillLines(base(null), cut(base(null)), r.cast).length === 0 && !lips(base(null), 1).includes('o'));
  const tail = base(1.4); const l = tail.cuts[0].lines[0]; check('はみ出しているのが字幕の余りだけ（声はカットの中で終わる）なら、足さない = 前からの作品は変わらない', l.start + l.duration > 2 && l.start + 1.4 < 2 && spillLines(tail, cut(tail), r.cast).length === 0, `${l.start + l.duration}`);
  const other = must(E.addCast(base(4), { character: doll, template: front, name: 'ハル' })); const b = must(E.addActor(other.p, cut(other.p), other.id));
  check('ほかの出演者・話す人の居ないセリフは、足さない', spillLines(b.p, cut(b.p), other.id).length === 0 && !lips(b.p, 1, 1).includes('o') && lips(b.p, 1, 0).includes('o') && spillLines(E.setLine(base(4), 'c1', base(4).cuts[0].lines[0].id, { actorId: null }), cut(base(4)), r.cast).length === 0);
  const twin = must(E.addActor(base(4), cut(base(4)), r.cast)).p; check('同じ出演者が 2 人居るカットでは、並びの 1 人目だけ', lips(twin, 1, 0) === lips(base(4), 1) && !lips(twin, 1, 1).includes('o'));
}

// ---- 4. 音とそろう: はみ出した口の始まり = 混ぜた音の始まり ----
{
  const r = room(3); const n = next(say(r.p, 'c1', r.who, 0.5, 5), r.cast, 3); const m = next(n.p, r.cast, 3); const faded = E.setCut(m.p, n.cut, { transition: { kind: 'fade', duration: 0.5 } });
  const off = [E.setProject(faded, { fps: 24 }), faded, E.setProject(faded, { fps: 60 })].flatMap((p) => { const v = mixPlan(p).clips.find((c) => c.kind === 'voice')!; return layoutOf(p).spans.slice(1, 2).map((s) => (s.start / p.fps + spillLines(p, s.cut.id, r.cast)[0].start) * AUDIO_RATE - v.start); });
  check('切り替えの在るカットでも、コマの数が違っても、口の始まりは音の始まりと同じ', off.length === 3 && off.every((x) => Math.abs(x) <= 1), J(off));
  check('保存する作品には何も足さない', J(faded.cuts.map((c) => c.lines.length)) === '[1,0,0]');
}

console.log(`\n${passes} PASS・${failures} FAIL`);
if (failures) process.exit(1);
