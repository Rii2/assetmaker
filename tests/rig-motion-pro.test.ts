// Run with: node --experimental-strip-types --no-warnings tests/rig-motion-pro.test.ts
// MOTION（docs/assetmaker/pro-ui-spec.md §6・§7・§8）: ③ の項目の並びと文・重ねる長さ・見ている間だけの動き・音を一緒に戻す・足りない口の文・④ の音と詰めるシート。
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { validateAnimation } from '../src/rig/anim.ts';
import { addVariant, emptyCharacter, renameVariant, setActive } from '../src/rig/character.ts';
import { composeMotion, extendMotion } from '../src/rig/compose.ts';
import { motionEvents } from '../src/rig/export/web.ts';
import { mirrorMotion, shiftMotion } from '../src/rig/key-ops.ts';
import { lipSyncMotion } from '../src/rig/lipsync.ts';
import { buildMannequin } from '../src/rig/mannequin.ts';
import { duplicateMotion, motionFromJson, motionToJson, newMotion } from '../src/rig/motion-edit.ts';
import { animationsFor } from '../src/rig/presets/index.ts';
import { createRigStore } from '../src/rig/store.ts';
import { BUILTIN_TEMPLATES } from '../src/rig/templates.ts';
import { RigError } from '../src/rig/types.ts';
import type { RigAnimation, RigCharacter, RigExportJob } from '../src/rig/types.ts';
import { buildJob, eventsNote, EXPORT_UI_DEFAULT, gifFpsNote, measureChunks, soundIds, soundNote, soundsFor, usesSound } from '../src/rig/ui-export-model.ts';
import { FOLD_IDS, foldsFromText, motionReadError, presetGroups, renameNoteText } from '../src/rig/ui-motion-model.ts';
import { composeKeeping, composeName, composeSameText, fitCompose, fitQuestion, fitToSound, keepHits, lapsText, maskFor, mirrorIn, mirrorName, ownMenu, pinnedText, readEvents, seconds, voiceStart } from '../src/rig/ui-own-model.ts';
import { EXPORT_KINDS } from '../src/scene/export/job.ts';
import { createSoundUndo } from '../src/rig/ui-sound-undo.ts';
import { createTrial } from '../src/rig/ui-trial.ts';
import type { RigGuide, RigGuideStore } from '../src/rig/ui-types.ts';
import { aimText, cutPcm, mouthGapText, putMouth, soundName, VOICE_AIMS, VOICE_WAYS, watchText } from '../src/rig/ui-voice-model.ts';

let passes = 0;
let failures = 0;
function check(name: string, ok: boolean, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
  if (ok) passes++; else failures++;
}
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
const near = (a: number, b: number, e = 1e-6): boolean => Math.abs(a - b) <= e;
const T = BUILTIN_TEMPLATES.find((t) => t.view === 'front')!;
const front = animationsFor('front');
const preset = (name: string): RigAnimation => front.find((a) => a.name === name)!;
const own = (name: string, over: Partial<RigAnimation> = {}): RigAnimation => ({ ...duplicateMotion(preset(name), { name }), ...over });

// ---- 1. `…` の項目 ----
{
  const labels = (loop: boolean, sound: boolean): string => ownMenu({ loop }, sound).map((x) => x?.label ?? '|').join(',');
  check('`…`: 今までの 4 つ → 直し方 → 音 → 消す', labels(true, false) === '直す,名前を変える,複製,書き出す,|,左右を入れ替えた動きを作る,別の動きを重ねる…,足がすべらないようにする,始まりをずらす…,|,音を敷く…,|,消す', labels(true, false));
  check('`…`: 音があれば「WAV で保存」「外す」', labels(true, true).includes('|,音を WAV で保存,音を外す,|') && !labels(true, true).includes('音を敷く'));
  check('`…`: 「始まりをずらす…」は、繰り返す動きだけ', !labels(false, false).includes('始まりをずらす'));
  const danger = ownMenu({ loop: true }, true).filter((x) => x?.danger).map((x) => x?.act);
  check('`…`: 赤いのは「消す」だけ・最後', same(danger, ['remove']) && ownMenu({ loop: true }, true).at(-1)?.act === 'remove');
}

// ---- 2. 名前と文 ----
check('左右の名前: 「歩き（左右）」・もう 1 度で元の名前', mirrorName('歩き') === '歩き（左右）' && mirrorName('歩き（左右）') === '歩き' && mirrorName('（左右）') === '（左右）（左右）');
check('左右の名前: 40 字まで', mirrorName('あ'.repeat(40)).length === 40 && mirrorName('あ'.repeat(40)).endsWith('（左右）'));
check('重ねる名前: 「歩き＋手を振る」・40 字まで', composeName('歩き', '手を振る') === '歩き＋手を振る' && composeName('あ'.repeat(40), 'い'.repeat(40)).length === 40 && composeName('あ'.repeat(40), 'い'.repeat(40)).includes('＋い'));
check('名前: 絵文字を割らない', !/[\ud800-\udbff]（/.test(mirrorName(`${'あ'.repeat(35)}\u{1f600}い`)) && encodeURIComponent(mirrorName(`${'あ'.repeat(35)}\u{1f600}い`)).length > 0);
check('足の知らせ・動きを直す 1 行', pinnedText(2) === '足が付いている 2 か所を止めました' && renameNoteText(3) === 'この名前を使っている動きが 3 本あります');
check('秒の表示: 小数 2 桁まで・終わりの 0 は出さない', seconds(1.2) === '1.2' && seconds(3) === '3' && seconds(0.999999) === '1' && seconds(1.236) === '1.24');
check('重ねても変わらない時の文: 効き 0% と、ほかで分ける', composeSameText(0) === '効きが 0% なので変わりません' && composeSameText(1).startsWith('この組み合わせでは変わりません'));

// ---- 3. 開け閉めを覚える ----
{
  const shut = { auto: false, deform: false, skin: false, var: false };
  check('畳み: 初めは「スキン」だけ開く', same(FOLD_IDS, ['auto', 'deform', 'skin', 'var']) && same(foldsFromText(null), { ...shut, skin: true }));
  check('畳み: 覚えた物を読む・無い欄は初めの形', same(foldsFromText('{"skin":false,"var":true}'), { ...shut, var: true }) && same(foldsFromText('{"auto":true}'), { ...shut, auto: true, skin: true }));
  check('畳み: 壊れた記録でも開ける', ['', '{', 'null', '[]', '"x"', '{"skin":"yes"}'].every((t) => same(foldsFromText(t), { ...shut, skin: true })));
}

// ---- 4. 重ねる ----
{
  const walk = preset('歩き'), wave = preset('手を振る');
  check('体のどこに: 腕の動く動きは両腕・首から先だけの動きは頭と顔・口だけの動きは口だけ', maskFor(wave) === 'arms' && maskFor(preset('うなずく')) === 'head' && maskFor(preset('ウインク')) === 'head'
    && maskFor(lipSyncMotion('front', { name: 'x', duration: 1, mouth: [{ t: 0, tag: 'open', shape: 'a' }] })) === 'mouth' && maskFor(newMotion('front', { name: 'x', duration: 1, loop: true })) === 'all');
  const miss = front.filter((a) => composeMotion(newMotion('front', { name: 'x', duration: a.duration, loop: a.loop, family: a.family }), a, { mask: maskFor(a), mode: 'replace', fade: 0 }).tracks.length === 0).map((a) => a.name);
  check(`体のどこに: 正面のプリセット ${front.length} 本のどれも、選んだ所に動きが在る`, miss.length === 0, miss.join('・'));

  const f = fitCompose(walk, wave, { start: 0, repeat: true });
  check('長さをそろえる: 歩き 0.9 秒に手を振る 1.2 秒 → 4 周・3.6 秒（手を振る 3 回）', f.laps === 4 && near(f.base.duration, 3.6) && near(f.over.duration, 1.2), `${f.laps} 周 ${f.base.duration} 秒`);
  const plain = fitCompose(preset('ジャンプ'), wave, { start: 0, repeat: true });
  check('長さをそろえる: 1 回きりの動きは、そのまま', plain.laps === 1 && plain.base === preset('ジャンプ') && plain.over === wave);
  const odd: string[] = [];
  for (const b of front.filter((a) => a.loop)) for (const o of front.filter((a) => a.loop && a.family === b.family)) {
    const x = fitCompose(b, o, { start: 0, repeat: true });
    const times = x.base.duration / x.over.duration, speed = o.duration / x.over.duration;
    if (x.base.duration > 20 + 1e-6 || !near(x.base.duration / b.duration, x.laps, 1e-3)) odd.push(`${b.name}＋${o.name}: 長さ ${x.base.duration}`);
    else if (!near(times, Math.round(times), 1e-3) || speed > Math.exp(0.151) || speed < Math.exp(-0.151)) odd.push(`${b.name}＋${o.name}: ${times.toFixed(2)} 回・速さ ${speed.toFixed(2)}`);
  }
  check('長さをそろえる: 繰り返すプリセットどうしの全部の組で、整数回・速さの変え方は 15% まで・20 秒まで', odd.length === 0, odd.slice(0, 5).join(' / '));
  const long = composeMotion(f.base, f.over, { mask: 'arms', mode: 'replace', fade: 0.15, repeat: true });
  check('重ねた動き: 形が正しい・元の動きは書き換えない', validateAnimation(long).length === 0 && near(long.duration, 3.6) && near(walk.duration, 0.9), validateAnimation(long).join(' / '));
  check('長くなる時の 1 行', lapsText('歩き', 4, 3.6) === '「歩き」を 4 周ぶん並べて、3.6 秒の動きになります');
  const once = fitCompose(walk, preset('うなずく'), { start: 0.5, repeat: false });
  check('途中から 1 回だけ重ねる: 終わりまで入る周まで並べる・速さは変えない', once.laps === Math.ceil((0.5 + preset('うなずく').duration) / 0.9) && once.over === preset('うなずく'), `${once.laps} 周`);
  const lip = lipSyncMotion('front', { name: 'x', duration: 1.7, mouth: [{ t: 0.2, tag: 'open', shape: 'a' }] }), V = { mask: 'mouth', mode: 'replace', start: 0, amount: 1, fade: 0.15, repeat: false } as const;
  check('重ねた口の声: 口を替えた時だけ、重ね始めの時刻から', voiceStart(walk, lip, V) === 0 && voiceStart(walk, lip, { ...V, mask: 'all', start: 0.4 }) === 0.4
    && [voiceStart(walk, lip, { ...V, mask: 'arms' }), voiceStart(walk, lip, { ...V, amount: 0.4 }), voiceStart(walk, wave, { ...V, mask: 'all' })].every((x) => x === null));
  check('重ねた口の声: 速さを変えて重ねる時は、口と合わないので敷かない', fitCompose(walk, { ...lip, loop: true }, { start: 0, repeat: true }).over.duration > 1.75 && voiceStart(walk, { ...lip, loop: true }, { ...V, repeat: true }) === null);
}

// ---- 4b. 合図（足音・着地・当たり）を失わない ----
{
  const key = (l: readonly { t: number; name: string }[]): string => l.map((e) => `${e.name}@${e.t.toFixed(2)}`).join(' ');
  /** 名前と時刻（0.06 秒まで・繰り返しは輪の上）が同じ並びか。 */
  const alike = (a: readonly { t: number; name: string }[], b: readonly { t: number; name: string }[], dur: number, loop: boolean): boolean => {
    const left = [...b];
    for (const x of a) {
      const i = left.findIndex((y) => { const d = Math.abs(x.t - y.t); return x.name === y.name && (loop ? Math.min(d, dur - d) : d) <= 0.06; });
      if (i < 0) return false;
      left.splice(i, 1);
    }
    return left.length === 0;
  };
  const odd: string[] = []; let n = 0;
  for (const t of BUILTIN_TEMPLATES.filter((x) => /standard/.test(x.id))) {
    const c = buildMannequin(t), read = (a: RigAnimation) => motionEvents(c, t, a);
    for (const p of animationsFor(t.view, t.family).filter((a) => a.loop)) {
      const a = duplicateMotion(p), own = { ...a, events: read(a) }, by = p.duration * 0.4, long = p.duration * 2.5;
      n += 2;
      if (!alike(read(shiftMotion(a, -by)), read(shiftMotion(own, -by)), a.duration, true)) odd.push(`${t.id} ${p.name} ずらす`);
      if (!alike(read(extendMotion(a, long)), read(extendMotion(own, long)), extendMotion(a, long).duration, true)) odd.push(`${t.id} ${p.name} 並べる`);
    }
  }
  check(`合図: ずらす・並べる の後に動きから読み直しても、写してから直した時と同じ（繰り返すプリセットの全部・${n} 通り）`, n > 200 && odd.length === 0, odd.slice(0, 5).join(' / '));

  const c = buildMannequin(T), read = (a: RigAnimation) => motionEvents(c, T, a);
  const store = createRigStore({ templates: BUILTIN_TEMPLATES });
  check('合図: キャラクターがいなければ読まない・いれば書き出しと同じ', readEvents(store)(preset('歩き')).length === 0 && (store.load(c), same(readEvents(store)(preset('歩き')), read(preset('歩き')))) && read(preset('歩き')).length === 2);
  const attack = own('攻撃'), loopAttack = { ...attack, loop: true };
  check('合図: 繰り返す攻撃を並べると、当たりが周の数だけ残る（ほかの動きは写さない = 同じ物のまま）', read(extendMotion(keepHits(loopAttack, read), attack.duration * 3)).filter((e) => e.name === 'hit').length === 3 && read(extendMotion(loopAttack, attack.duration * 3)).filter((e) => e.name === 'hit').length === 1
    && [own('歩き'), attack, own('待機'), { ...loopAttack, events: [] }].every((a) => keepHits(a, read) === a));

  const O = { mask: 'arms', mode: 'replace', start: 0, amount: 1, fade: 0.15, repeat: true } as const;
  const steps = (a: RigAnimation): string => key(read(a).filter((e) => e.name !== 'hit'));
  const wave = composeKeeping(own('歩き'), preset('手を振る'), O, read);
  check('重ねる: どちらも自動の合図だけなら写さない（足を直すと、足音も付いて来る）', wave.events === undefined && read(wave).length === 8 && read(wave).every((e) => e.name === 'step'), key(read(wave)));
  const still = composeKeeping(own('待機'), preset('歩き'), O, read);
  check('重ねる: 歩きの腕だけを重ねても、動かない足に足音は付かない', read(still).length === 0, key(read(still)));
  const over = { ...own('手を振る'), events: [{ t: 0.3, name: 'voice' }] };
  const talk = composeKeeping(own('歩き'), over, { ...O, repeat: false }, read);
  check('重ねる: 合図を付けた動きを重ねても、元の足音が残る', same(talk.events?.filter((e) => e.name === 'step').map((e) => e.t), read({ ...talk, events: undefined }).map((e) => e.t)) && talk.events!.filter((e) => e.name === 'voice').length === 1 && talk.events!.length === 1 + read({ ...talk, events: undefined }).length, key(talk.events ?? []));
  check('重ねる: 合図を付けた動きに歩きを重ねると、歩きの足音も入る（足まで重ねた時だけ）', key(composeKeeping({ ...own('待機'), events: [{ t: 1, name: 'effect' }] }, preset('歩き'), { ...O, mask: 'all' }, read).events!.filter((e) => e.name === 'step')) !== ''
    && same(composeKeeping({ ...own('待機'), events: [{ t: 1, name: 'effect' }] }, preset('歩き'), O, read).events, [{ t: 1, name: 'effect' }]));
  const strike = composeKeeping(own('歩き'), preset('攻撃'), { ...O, repeat: false }, read), at = read(preset('攻撃')).find((e) => e.name === 'hit')!.t;
  check('重ねる: 攻撃を重ねると「当たり」が入り、歩きの足音も残る', same(strike.events?.filter((e) => e.name === 'hit').map((e) => e.t), [at]) && steps(strike) === steps(composeMotion(fitCompose(own('歩き'), preset('攻撃'), { ...O, repeat: false }).base, preset('攻撃'), { ...O, repeat: false })), key(strike.events ?? []));
  const both = composeKeeping({ ...own('歩き'), events: [{ t: 0, name: 'a' }] }, over, { ...O, repeat: false }, read);
  check('重ねる: どちらも自分の合図を持つ時は、その 2 つだけ（自動の物は足さない）', both.events!.every((e) => e.name === 'a' || e.name === 'voice') && both.events!.some((e) => e.name === 'voice'), key(both.events ?? []));
  const plain = composeMotion(own('待機'), preset('攻撃'), { ...O, mask: 'all', repeat: false }), kept = composeKeeping(own('待機'), preset('攻撃'), { ...O, mask: 'all', repeat: false }, read);
  check('重ねる: 形は見本と同じ（変わるのは合図だけ）・正しい動き', same({ ...kept, id: 0, events: 0 }, { ...plain, id: 0, events: 0 }) && validateAnimation(kept).length === 0, validateAnimation(kept).join(' / '));
  check('重ねる: 変わらない組み合わせは、元と同じ物', (() => { const b = own('歩き'); return composeKeeping(b, preset('攻撃'), { ...O, amount: 0 }, read) === b; })());
}

// ---- 4c. 左右の入れ替えは、今見ている向きの決まりで ----
{
  const every = animationsFor('side').filter((a) => a.views.length > 1).map((a) => duplicateMotion(a));
  const side = every.map((a) => ({ a, got: mirrorIn(a, 'side') }));
  const val = (a: RigAnimation): number[] => a.tracks.flatMap((t) => t.keys.map((k) => k.v)).sort((x, y) => x - y);
  check(`左右: 正面と横の両方で使える動き（${every.map((a) => a.name).join('・')}）を横で入れ替えると、L と R が替わるだけ（角度の向きは替えない）・横向き用になる`, every.length > 0 && side.every(({ a, got }) => same(val(got), val(a)) && same(got.views, ['side']))
    && side.some(({ a }) => !same(val(mirrorMotion(a)), val(a))));
  check('左右: 横向き専用の動きと、正面・斜めで見ている時は、今までと同じ', [...animationsFor('front').map((a) => [a, 'front'] as const), ...animationsFor('quarter').map((a) => [a, 'quarter'] as const), ...animationsFor('side').filter((a) => a.views.length === 1).map((a) => [a, 'side'] as const)]
    .every(([a, v]) => same(mirrorIn(a, v), mirrorMotion(a))));
}

// ---- 4d. 読めない .ammotion の文 ----
{
  const good = JSON.parse(motionToJson(own('歩き'))) as { version: number; animation: Record<string, unknown> };
  const say = (text: string): string => { try { motionFromJson(text); return '読めた'; } catch (e) { return motionReadError('歩き.ammotion', e); } };
  const NEXT = 'アセットメーカーで書き出した .ammotion を選んでください';
  const list: [string, string, string][] = [
    ['壊れた JSON', '{ なにか違う', `動きのファイルではないか、壊れています。${NEXT}`],
    ['別の形式', JSON.stringify({ format: 'x', version: 1 }), `.ammotion の形式ではありません。${NEXT}`],
    ['知らない版', JSON.stringify({ ...good, version: 9 }), `知らない版の動きです。${NEXT}`],
    ['向きが無い', JSON.stringify({ ...good, animation: { ...good.animation, views: [] } }), `使える向きがありません。${NEXT}`],
    ['知らない骨格', JSON.stringify({ ...good, animation: { ...good.animation, family: 'bird' } }), '人の形でも四足でもない骨格の動きです。人の形か四足の動きを選んでください'],
  ];
  for (const [name, text, why] of list) check(`読み込めない時の文（${name}）: どのファイルが・なぜ・次にする事`, say(text) === `「歩き.ammotion」を読めませんでした。${why}`, say(text));
  check('読み込めない時の文: ファイルそのものが読めない', motionReadError('a.json', new DOMException('x', 'NotReadableError')) === '「a.json」を読めませんでした。ファイルが動いたか、書き換わっています。もう一度選んでください' && motionReadError('a.json', new RigError('bad_file', 'x')).endsWith(NEXT));
}

// ---- 4e. 斜めの素体で形が替わる動き ----
{
  const form = (a: RigAnimation): unknown[] => [a.tracks, a.slotTracks ?? []]; // 角度と、絵・描く順（「肩をすくめる」は、描く順だけが替わる）
  const q = animationsFor('quarter'), swapped = q.filter((a) => { const f = front.find((x) => x.id === a.id); return !!f && f !== a; });
  check('斜め: 手を上げる 7 つとしゃがみは、③ の一覧でも、複製・重ねるでも、斜めの形', swapped.map((a) => a.id).sort().join() === 'attack,cast,crouch,joy,jump,shrug,victory,wave' && swapped.every((a) => presetGroups(q).some((g) => g.items.includes(a)) && same(form(duplicateMotion(a)), form(a)) && !same(form(a), form(front.find((x) => x.id === a.id)!))));
  // 画面の側は、向きに合わせた一覧（animationsFor）だけを見る。全部の一覧（PRESET_ANIMATIONS）を直に見ると、斜めの形が使われない
  const files = (dir: string): string[] => readdirSync(dir).flatMap((n) => { const p = `${dir}/${n}`; return statSync(p).isDirectory() ? files(p) : p.endsWith('.ts') ? [p] : []; });
  const src = new URL('../src/', import.meta.url), read = (p: string): string => readFileSync(p, 'utf8');
  const root = decodeURIComponent(src.pathname).replace(/^\/([A-Za-z]:)/, '$1');
  const seen = [...files(`${root}rig`), ...files(`${root}scene`)].filter((p) => !p.endsWith('/rig/presets/index.ts') && /\bPRESET_ANIMATIONS\b/.test(read(p)));
  check('斜め: ③・④・ステージ・動画に、全部の一覧を直に見ている所が無い', seen.length === 0, seen.join(' '));
}

// ---- 5. 音に合わせる ----
{
  const walk = own('歩き'), nod = own('うなずく');
  const a = fitToSound(walk, 2.0), b = fitToSound(nod, 2.004);
  check('音に合わせる: 繰り返す動きは周を並べる（途中で止まらない）', !!a && a.duration >= 2 && near(a.duration / 0.9, Math.round(a.duration / 0.9), 1e-3) && a.loop, String(a?.duration));
  check('音に合わせる: 1 回きりは、キーを動かさずに延ばす', !!b && near(b.duration, 2.01) && same(b.tracks[0].keys[0], nod.tracks[0].keys[0]), String(b?.duration));
  check('音に合わせる: 音の方が短い・ほぼ同じなら聞かない', fitToSound(walk, 0.5) === null && fitToSound(walk, 0.94) === null);
  check('音に合わせる: 20 秒まで', near(fitToSound(nod, 45)!.duration, 20) && fitToSound({ ...nod, duration: 20 }, 45) === null);
  check('音に合わせる: 尋ねる文', fitQuestion(0.9, 2.7) === '動きの長さを音に合わせますか（0.9 秒 → 2.7 秒）');
}

// ---- 6. 見ている間だけの動き ----
{
  type Fn = (e: unknown) => void;
  const heard = new Map<string, Set<Fn>>();
  const g = globalThis as Record<string, unknown>;
  g.document = { addEventListener: (k: string, f: Fn) => { (heard.get(k) ?? heard.set(k, new Set()).get(k)!).add(f); }, removeEventListener: (k: string, f: Fn) => { heard.get(k)?.delete(f); } };
  let seen: (() => void) | null = null;
  g.ResizeObserver = class { constructor(f: () => void) { seen = f; } observe(): void {} disconnect(): void { seen = null; } };
  g.Element = class { sel = ''; closest(q: string): unknown { return q.split(',').some((s) => s.trim() === this.sel) ? this : null; } };
  const fire = (k: string, e: Record<string, unknown>): void => { for (const f of [...(heard.get(k) ?? [])]) f({ preventDefault() { (e as { stopped?: boolean }).stopped = true; }, ...e }); };
  const listeners = (): number => [...heard.values()].reduce((n, s) => n + s.size, 0);

  const store = createRigStore({ templates: BUILTIN_TEMPLATES });
  store.load(buildMannequin(T));
  const a = own('歩き'), b = own('走り');
  store.addMotion(a, 'x'); store.addMotion(b, 'x');
  store.setView({ step: 3, animId: a.id });
  const hist = (): string => `${store.undoLabel}|${store.canRedo}|${store.settled.motions.map((m) => m.name).join(',')}`;
  const before = hist();
  let k = 1, ended = '';
  const el = { clientWidth: 100 } as HTMLElement & { clientWidth: number };
  const trial = createTrial(store, { el, make: (m) => (k === 1 ? m : { ...m, duration: m.duration * k }), ended(w) { ended += `${w} `; } });
  const now = (): number => store.motions.find((m) => m.id === a.id)!.duration;
  const begin = (): void => { ended = ''; k = 2; store.setView({ step: 3, animId: a.id, studio: false }); trial.start(a.id); };

  begin();
  check('見本: 見ている間は積まない（履歴も、保存する動きも元のまま）', near(now(), 1.8) && store.previewing && hist() === before && near(store.settled.motions[0].duration, 0.9));
  k = 3; trial.refresh();
  check('見本: 差し替えは、いつも積んである元から', near(now(), 2.7));
  k = 1; trial.refresh();
  check('見本: 変わらない時は、元のまま', near(now(), 0.9) && !store.previewing && trial.id === a.id);
  trial.stop('cancel');
  check('見本: 閉じると元の物そのもの・聞き耳も外す', store.motions.find((m) => m.id === a.id) === a && ended === 'cancel ' && hist() === before && listeners() === 0 && seen === null);

  const ends: [string, string, () => void][] = [
    ['ほかの動きを選ぶ', 'moved', () => store.setView({ animId: b.id })],
    ['ほかの段を開く', 'moved', () => store.setView({ step: 4 })],
    ['スタジオに入る', 'moved', () => store.setView({ studio: true })],
    ['Esc', 'cancel', () => fire('keydown', { key: 'Escape' })],
    ['保存（Ctrl+S）', 'leave', () => fire('keydown', { key: 's', ctrlKey: true })],
    ['画面の切り替え（Alt+数字）', 'leave', () => fire('keydown', { key: '3', altKey: true })],
    ['画面の切り替え（札を押す）', 'leave', () => fire('click', { target: Object.assign(new (g.Element as new () => { sel: string })(), { sel: '.ws-tabs' }) })],
    ['欄が見えなくなる', 'leave', () => { el.clientWidth = 0; seen?.(); }],
  ];
  for (const [name, why, go] of ends) {
    el.clientWidth = 100;
    begin();
    go();
    check(`見本: ${name}と、元へ戻る`, trial.id === null && ended === `${why} ` && store.motions.find((m) => m.id === a.id) === a && !store.previewing && hist() === before && listeners() === 0, `${ended}${now()} ${hist()}`);
  }
  el.clientWidth = 100;
  begin();
  fire('keydown', { key: 'Escape', defaultPrevented: true });
  check('見本: ほかの物が先に受けた Esc では終わらない', trial.id === a.id && near(now(), 1.8));
  store.commitMotion({ ...b, name: '走り 2' }, 'ほかの動きの名前を変える');
  check('見本: ほかの動きを直しても、見本は続く', trial.id === a.id && near(now(), 1.8) && store.settled.motions[1].name === '走り 2');
  store.undo();
  check('見本: 元に戻すを押しても、戻るのは積んだ物だけ', trial.id === a.id && near(now(), 1.8) && store.settled.motions[1].name === '走り');
  store.removeMotion(a.id, '消す');
  check('見本: 見ている動きが消えたら終わる', trial.id === null && ended === 'gone ' && !store.previewing);
  store.undo();
  begin();
  store.load(buildMannequin(T));
  check('見本: キャラクターを開き直したら終わる', trial.id === null && !store.previewing && near(now(), 0.9), `${ended} ${now()}`);
}

// ---- 7. 音も一緒に元に戻す ----
{
  const pcm = (v: number) => ({ channels: [new Float32Array(480).fill(v)], length: 480 });
  const sounds = new Map<string, RigGuide>();
  // 本物の置き場と同じで、入れるたびに新しい物になる（音そのものは同じ）
  const guide: RigGuideStore = { get: (id) => sounds.get(id) ?? null, set(id, v) { if (v) sounds.set(id, { ...v }); else sounds.delete(id); }, copy() {}, subscribe: () => () => {} };
  const store = createRigStore({ templates: BUILTIN_TEMPLATES });
  store.load(buildMannequin(T));
  const m0 = own('歩き');
  store.addMotion(m0, 'x');
  const undo = createSoundUndo(store, guide);
  const name = (): string => guide.get(m0.id)?.name ?? 'なし';
  const put = (from: RigAnimation, n: string, v: number): RigAnimation => {
    const next = { ...from, name: n };
    store.commitMotion(next, n);
    undo.swap(from, next, { name: n, pcm: pcm(v), offset: 0, volume: 1 });
    return next;
  };
  const m1 = put(m0, '声 1', 0.1);
  put(m1, '声 2', 0.2);
  guide.set(m0.id, { ...guide.get(m0.id)!, volume: 0.5 });
  const seq = [name()];
  store.undo(); seq.push(name()); store.undo(); seq.push(name()); store.redo(); seq.push(name()); store.redo(); seq.push(name());
  check('音: 元に戻す・やり直すで、動きと一緒に音も戻る', same(seq, ['声 2', '声 1', 'なし', '声 1', '声 2']), seq.join(' → '));
  check('音: 後で変えた音量も覚えている', guide.get(m0.id)?.volume === 0.5);
  guide.set(m0.id, { name: '敷き直した音', pcm: pcm(0.9), offset: 0, volume: 1 });
  store.undo();
  check('音: 自分で敷き直した音は、元に戻すで替えない', name() === '敷き直した音');
  // 音の無い動きに声を付けてから、その音を外す
  const s0 = own('走り');
  store.addMotion(s0, 'x');
  const s1 = { ...s0, name: '声つき' };
  store.commitMotion(s1, '声');
  undo.swap(s0, s1, { name: '声', pcm: pcm(0.3), offset: 0, volume: 1 });
  const on = (): string => guide.get(s0.id)?.name ?? 'なし', put1 = on();
  guide.set(s0.id, null);
  store.addMotion(own('待機'), 'x');
  const kept = on();
  store.undo(); store.undo(); store.redo();
  check('音: 外した音は、ほかの動きを足しても、元に戻す・やり直すでも、戻ってこない', put1 === '声' && kept === 'なし' && on() === 'なし', `${put1} → ${kept} → ${on()}`);
  // 同じ音のファイルで 2 回作り、間に音量を変える
  const t0 = own('手を振る'), voice = pcm(0.4), vol = (): string => String(guide.get(t0.id)?.volume ?? 'なし');
  store.addMotion(t0, 'x');
  const t1 = { ...t0, name: '1 回目' }, t2 = { ...t0, name: '2 回目' };
  store.commitMotion(t1, '声');
  undo.swap(t0, t1, { name: '声', pcm: voice, offset: 0, volume: 1 });
  guide.set(t0.id, { ...guide.get(t0.id)!, volume: 0.4 });
  store.commitMotion(t2, '声');
  undo.swap(t1, t2, { name: '声', pcm: voice, offset: 0, volume: 1 });
  const vols = [vol()];
  for (const go of ['undo', 'undo', 'redo', 'redo'] as const) { store[go](); vols.push(vol()); }
  check('音: 同じ音で作り直しても、音量はその時の値に戻る', same(vols, ['1', '0.4', 'なし', '0.4', '1']), vols.join(' → '));
  undo.dispose();
}

// ---- 8. セリフと声 ----
{
  check('声の札と行き先', VOICE_WAYS.map((w) => w.t).join() === '声を作る,声のファイル,文字だけ' && VOICE_AIMS.map((a) => a.t).join() === '新しい動きにする,今の動きの口にする');
  const walk = own('歩き');
  check('行き先の 1 行: 自分の動きは直す・プリセットは複製・動きが無ければ理由', aimText(walk, false) === '「歩き」の口を替えます' && aimText(walk, true) === '「歩き」の口と音を替えます' && aimText(preset('歩き'), true) === '「歩き」を複製して、口を付けます'
    && aimText(null, false) === '「今の動きの口にする」は、動きを選ぶと使えます');
  check('できた動きを見せるボタン: 音が在れば「聞く」・無ければ「見る」', watchText(true) === '口と一緒に聞く' && watchText(false) === '動かして見る');
  check('音の名前: セリフの頭 20 字', soundName(' おはよう\nございます ') === 'おはよう ございます' && soundName('あ'.repeat(30)) === `${'あ'.repeat(20)}…` && soundName('  ') === '声');
  const p = { channels: [new Float32Array(48000 * 25), new Float32Array(48000 * 25)], length: 48000 * 25 };
  const c = cutPcm(p, 20);
  check('長い声: 初めの 20 秒だけ（短ければ同じ物）', c.length === 960000 && c.channels.every((x) => x.length === 960000) && cutPcm(c, 20) === c);

  const lip = lipSyncMotion('front', { name: 'セリフ', duration: 2.5, mouth: [{ t: 0, tag: 'closed', shape: 'n' }, { t: 0.3, tag: 'open', shape: 'a' }, { t: 0.8, tag: 'open', shape: 'i' }, { t: 2.4, tag: 'closed', shape: 'n' }] });
  const m = putMouth(walk, lip);
  const mouth = (x: RigAnimation) => x.slotTracks?.find((t) => t.slot === 'mouth')?.tags ?? [];
  check('今の動きの口: 声の長さ以上に伸ばす（繰り返す動きは周を並べる）・名前と id はそのまま', near(m.duration, 2.7) && m.loop && m.id === walk.id && m.name === '歩き', String(m.duration));
  check('今の動きの口: 口の形が入る・形が正しい', same([...new Set(mouth(m).map((k) => k.shape))].sort(), ['a', 'i', 'n']) && validateAnimation(m).length === 0, validateAnimation(m).join(' / '));
  check('今の動きの口: 足や腕の動きは元のまま', m.tracks.filter((t) => t.bone !== 'jaw' && t.bone !== 'mouth').length === walk.tracks.filter((t) => t.bone !== 'jaw' && t.bone !== 'mouth').length);
  const lip2 = lipSyncMotion('front', { name: 'セリフ', duration: 2.5, mouth: [{ t: 0.5, tag: 'open', shape: 'o' }] });
  check('口を作り直す: 前の口は残らない・長さは変わらない', same([...new Set(mouth(putMouth(m, lip2)).map((k) => k.shape))].sort(), ['n', 'o']) && near(putMouth(m, lip2).duration, 2.7));
  const short = lipSyncMotion('front', { name: 'セリフ', duration: 0.6, mouth: [{ t: 0.1, tag: 'open', shape: 'e' }] });
  const after = mouth(putMouth(m, short));
  check('今の動きの口: 短いセリフに替えると、前のセリフの口は後ろにも残らない（声の後は閉じたまま）', same(after.map((k) => k.shape), ['n', 'e', 'n']) && after.every((k) => k.t <= 0.6 + 1e-6) && near(putMouth(m, short).duration, 2.7), JSON.stringify(after));
  const nod = own('うなずく');
  check('今の動きの口: 1 回きりの短い動きは、終わりの姿勢のまま延びる', near(putMouth(nod, lip).duration, 2.5) && !putMouth(nod, lip).loop);
}

// ---- 9. 足りない口の絵 ----
{
  const img = { data: new Uint8ClampedArray(4), width: 1, height: 1 };
  const mouth = (...names: string[]): RigCharacter => names.reduce((c, n) => addVariant(c, 'mouth', n, img, 0, 0), emptyCharacter(T, 'x', 100, 100));
  check('口: パーツが無い', mouthGapText(mouth(), true).startsWith('「口」のパーツがありません'));
  check('口: 絵が 1 枚', mouthGapText(mouth('口'), true) === '口の絵が 1 枚なので、口の形は伸び縮みで表します');
  check('口: 閉じの絵ばかり 2 枚', mouthGapText(mouth('閉じ', '笑い'), true) === '口の「開き」の絵が無いので、口の形は伸び縮みで表します', mouthGapText(mouth('閉じ', '笑い'), true));
  check('口: 開きと閉じだけ', mouthGapText(mouth('閉じ', '開き'), true) === '「あいうえお」の口の絵が無いので、開きと閉じで表します');
  check('口: 1 つ足りない', mouthGapText(mouth('ん', 'あ', 'う', 'え', 'お'), true) === '「い」の絵が無いので、「え」で代わります', mouthGapText(mouth('ん', 'あ', 'う', 'え', 'お'), true));
  check('口: 2 つ足りない', mouthGapText(mouth('ん', 'あ', 'え', 'お'), true) === '「い」「う」の絵が無いので、「え」「お」で代わります', mouthGapText(mouth('ん', 'あ', 'え', 'お'), true));
  check('口: 代わりが同じ絵なら、1 回だけ書く', mouthGapText(mouth('ん', 'あ'), true) === '「い」「う」「え」「お」の絵が無いので、「あ」で代わります', mouthGapText(mouth('ん', 'あ'), true));
  check('口: 全部そろっていれば何も言わない・英字の名前でも同じ', mouthGapText(mouth('ん', 'あ', 'い', 'う', 'え', 'お'), true) === '' && mouthGapText(mouth('n', 'a', 'i', 'u', 'e', 'o'), true) === '');
  check('口: 「あいうえおの形を使う」を切っていれば、足りない形は言わない', mouthGapText(mouth('閉じ', '開き'), false) === '' && mouthGapText(mouth('ん', 'あ'), false) === '');
  const hid = setActive(mouth('ん', 'あ', 'う', 'え', 'お'), 'mouth', -1);
  check('口: 今「なし」にしていても、代わりは同じ', mouthGapText(hid, true) === '「い」の絵が無いので、「え」で代わります', mouthGapText(hid, true));
  check('口: 名前を変えて足すと、言わなくなる', mouthGapText(renameVariant(mouth('ん', 'あ', 'い', 'う', 'え', 'x'), 'mouth', mouth('ん', 'あ', 'い', 'う', 'え', 'x').slots.mouth.variants[5].id, 'お'), true) === '');
}

// ---- 10. ④ 書き出し ----
{
  const guides: Record<string, RigGuide> = {
    a: { name: '声', pcm: { channels: [new Float32Array(10), new Float32Array(10)], length: 10 }, offset: -0.5, volume: 0.8 },
    c: { name: '無音', pcm: { channels: [new Float32Array(10)], length: 10 }, offset: 0, volume: 0 },
  };
  const get = (id: string): RigGuide | null => guides[id] ?? null;
  const job = (kind: RigExportJob['kind'], ...animIds: string[]) => ({ kind, animIds });
  const s = soundsFor(job('mp4', 'a', 'b', 'c'), true, get);
  check('音: 選んだ動きのうち、音のある物だけ（音量 0 は無いのと同じ）', s.length === 1 && s[0].animId === 'a' && s[0].channels.length === 2 && s[0].channels[0] === guides.a.pcm.channels[0] && s[0].offset === -0.5 && s[0].volume === 0.8);
  check('音: WebM も同じ・ほかの種類や「切」では渡さない', soundsFor(job('webm', 'a'), true, get).length === 1 && soundsFor(job('mp4', 'a'), false, get).length === 0 && (['gif', 'sheet', 'frames', 'template-psd'] as const).every((k) => soundsFor(job(k, 'a'), true, get).length === 0));
  check('音: 選んでいない動きの音は渡さない', soundsFor(job('mp4', 'b'), true, get).length === 0 && same(soundIds(['b', 'a'], get), ['a']) && usesSound('mp4') && usesSound('webm') && !usesSound('gif'));
  check('音: 音の無い動きも選んでいる時だけ 1 行', soundNote(3, 1) === '音のある動き（3 本のうち 1 本）だけに入ります' && soundNote(1, 1) === '' && soundNote(2, 0) === '');
  const ui = { ...EXPORT_UI_DEFAULT, animIds: ['a'] };
  const make = (p: Partial<typeof ui>) => buildJob({ ...ui, ...p }, [], { breath: 0, blink: 0, sway: 0 }, [{ id: 'a' }]);
  check('詰める: 初めは切・シートで入れた時だけ trim が付く', !('trim' in make({})) && make({ trim: true }).trim === true && !('trim' in make({ kind: 'godot', trim: true })) && !('trim' in make({ kind: 'frames', trim: true })));
  check('音: 初めは入', EXPORT_UI_DEFAULT.sound === true && EXPORT_UI_DEFAULT.trim === false);
  check('GIF で 60 コマ: 50 コマで作る 1 行', gifFpsNote({ kind: 'gif', fps: 60 }) === 'GIF は 50 コマで作ります' && gifFpsNote({ kind: 'gif', fps: 30 }) === '' && gifFpsNote({ kind: 'mp4', fps: 60 }) === '');
  const anims = [{ id: 'a', events: [{ t: 0, name: 'step' }, { t: 0.5, name: 'step' }] }, { id: 'b', events: [{ t: 0, name: 'hit' }] }, { id: 'c' }];
  check('合図: シート・Godot・Web・DragonBones だけ・選んだ動きの分を数える', (['sheet', 'godot', 'web', 'dragonbones'] as const).every((k) => eventsNote(k, ['a', 'b', 'c'], anims) === '合図 3 個も入ります') && eventsNote('sheet', ['b'], anims) === '合図 1 個も入ります'
    && eventsNote('sheet', ['c'], anims) === '' && (['gif', 'mp4', 'frames', 'parts'] as const).every((k) => eventsNote(k, ['a'], anims) === ''));
  const m = { frames: 12, cellW: 100, cellH: 200, sheets: [{ name: 'walk', w: 400, h: 600 }], files: 2, tooBig: false };
  check('見積もり: 詰める時は、シートの大きさを言い切らない', measureChunks(m).includes('シート 400 × 600 px') && measureChunks(m, true).join('・') === '12 コマ・1 コマ 100 × 200 px・シートは詰めた大きさ・2 ファイル', measureChunks(m, true).join('・'));
}

// 動画の ⑥ の種類の説明: 数と単位の間・英字と助詞の間は、折らない空白（\u00a0）
{
  const note = (id: string) => EXPORT_KINDS.find((k) => k.id === id)!.note;
  check('⑥ の説明は、単位と助詞の前で折れない', note('frames').startsWith('1\u00a0コマ 1\u00a0枚の PNG\u00a0と音の WAV') && note('wav').includes('BGM\u00a0を') && note('webm').includes('」\u2060なら') && note('srt').includes('YouTube\u00a0などに'), note('frames'));
  check('⑥ の説明: 折らない所を付けた長いかたまりに、折ってよい所がある（狭い札で「付けられ／る」と切れない）', note('srt').includes('などに\u200b付けられる') && note('webm').includes('なら\u200b透明のまま\u200b重ねられる'));
}

console.log(`\n${failures ? 'FAIL' : 'ALL PASS'}  ${passes} 件${failures ? `・失敗 ${failures} 件` : ''}`);
process.exit(failures ? 1 : 0);
