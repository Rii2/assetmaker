// Run with: node --experimental-strip-types --no-warnings tests/scene-pro-fix.test.ts
// 11 動画の不具合の直し（docs/assetmaker/pro-contract.md §7.1）の試験: 斜めのキャラの自分の動き・アニメの今の姿・.ammotion の受け取り・入れ替えで無くなった動き・重なったセリフの口。
import { buildMannequin } from '../src/rig/mannequin.ts';
import { AMMOTION_MAX_BYTES, motionFromJson, motionToJson, newMotion } from '../src/rig/motion-edit.ts';
import { BUILTIN_TEMPLATES } from '../src/rig/templates.ts';
import { RIG_MAX_MOTIONS, RigError } from '../src/rig/types.ts';
import type { Attachment, RigAnimation, RigCharacter, RigFamily, RigView, Skin } from '../src/rig/types.ts';
import * as M from '../src/scene/cast-motion.ts';
import * as E from '../src/scene/edit.ts';
import { mouthFromText } from '../src/voice/index.ts';
import { mediaKind, takeOrder } from '../src/scene/media.ts';
import { PoseTrack, castMotions } from '../src/scene/pose-track.ts';
import { addMannequin, sampleProject } from '../src/scene/sample.ts';
import type { Pick as Picked } from '../src/scene/store.ts';
import type { ActorItem, CastMember, MouthKey, SceneProject } from '../src/scene/types.ts';

let passes = 0;
let failures = 0;
function check(name: string, ok: boolean, detail = ''): void {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
  if (ok) passes++; else failures++;
}
const must = (r: E.Added): { p: SceneProject; id: string } => { if (r.id === null) throw new Error('足せませんでした'); return { p: r.p, id: r.id }; };
/** 首を v 度だけ傾けたままの、自分の動き。 */
const mine = (id: string, view: RigView, o: { name?: string; v?: number; family?: RigFamily } = {}): RigAnimation => ({ ...newMotion(view, { name: o.name ?? id, duration: 1, loop: true, id: `user-${id}`, family: o.family }), tracks: [{ bone: 'head', prop: 'rot', keys: [{ t: 0, v: o.v ?? 20 }] }] });
const S = sampleProject();
const c2 = S.cuts[1].id;
const withMotions = (p: SceneProject, i: number, motions: readonly RigAnimation[]): SceneProject => ({ ...p, cast: p.cast.map((m, k) => (k === i ? { ...m, motions } : m)) });
const calm = { breath: 0, blink: 0, sway: 0 };

// ---- 1. 斜めのキャラで、正面で作った自分の動きが使える ----
{
  const all = [mine('front', 'front'), mine('side', 'side'), mine('quarter', 'quarter'), mine('quad', 'front', { family: 'quadruped' }), { ...mine('preset', 'front'), builtin: true }];
  const usable = (view: string): string => { const p = addMannequin(E.newProject(), '人', view).p; return castMotions({ ...p.cast[0], motions: all }).filter((a) => a.id.startsWith('user-')).map((a) => a.id.slice(5)).join(); };
  check('斜めのキャラ: 正面で作った自分の動きも使える（横向き・四足・組み込みの写しは使えない）', usable('quarter') === 'front,quarter', usable('quarter'));
  check('正面・横向きのキャラは、今までどおり向きの合う物だけ', usable('front') === 'front,preset' && usable('side') === 'side', `${usable('front')} ／ ${usable('side')}`);
  const q = must(addMannequin(E.newProject(), 'ナナメ', 'quarter')); const a = must(E.addActor(withMotions(q.p, 0, all), 'c1', q.id));
  const rot = (motionId: string | null): number => { const p = E.setItem(E.putMotion(a.p, 'c1', a.id, 0, motionId).p, 'c1', a.id, { auto: calm }); return new PoseTrack({ member: p.cast[0], item: p.cuts[0].items[0] as ActorItem, lines: [], fps: 30 }).pose(5).bones.head?.rot ?? 0; };
  check('斜めのキャラ: 正面で作った動きで、姿勢も動く', rot('user-front') === 20 && rot('user-side') === 0, `${rot('user-front')} 度`);
}

// ---- 2. 絵が同じでも、動きが変わっていれば入れ替える ----
{
  const old: CastMember = { ...S.cast[0], motions: [mine('a', 'front'), mine('b', 'front')] };
  const r = { character: old.character, template: old.template, motions: [...old.motions] };
  check('アニメの今の姿: 絵も動きも同じなら「同じ」', M.sameCast(old, r) && M.sameCast(old, { ...r, motions: structuredClone(r.motions) as RigAnimation[], template: structuredClone(r.template) }));
  check('アニメの今の姿: 動きを直した・足した・消した・並べ替えたら「違う」', !M.sameCast(old, { ...r, motions: [mine('a', 'front', { v: 5 }), r.motions[1]] }) && !M.sameCast(old, { ...r, motions: [...r.motions, mine('c', 'front')] }) && !M.sameCast(old, { ...r, motions: [r.motions[0]] }) && !M.sameCast(old, { ...r, motions: [r.motions[1], r.motions[0]] }));
  check('アニメの今の姿: 絵が違えば「違う」・素体の可動域を直しても「違う」', !M.sameCast(old, { ...r, character: { ...old.character } }) && !M.sameCast(old, { ...r, template: { ...old.template, limits: { head: [-1, 1] } } }));
}

// ---- 3. .ammotion を受け取る ----
{
  check('.ammotion を見分ける（大文字・種類の付いた物も）', mediaKind({ name: '歩き.ammotion', type: '' }) === 'ammotion' && mediaKind({ name: 'A.AMMOTION', type: 'application/json' }) === 'ammotion', String(mediaKind({ name: '歩き.ammotion', type: '' })));
  // 正面のアキ・ハルと、横向きのヨコ
  const side = must(addMannequin(S, 'ヨコ', 'side')); const p = side.p; const [aki, haru] = p.cast.map((c) => c.id); const it = p.cuts[1].items; const have = (q: SceneProject): string => q.cast.map((c) => c.motions.map((m) => m.name).join('+') || '-').join();
  const read = motionFromJson(motionToJson(mine('投げる', 'front'))); const got = (a: RigAnimation, who: string | null, q = p): string => { const r = M.addCastMotion(q, a, who); return r.castId === null ? r.why : `${have(r.p)}${r.why}`; };
  check('.ammotion: 選んでいるキャラの動きに足す・選んでいなければ、使える最初のキャラに', got(read, haru) === '-,投げる,-' && got(read, null) === '投げる,-,-' && got(mine('横歩き', 'side'), null) === '-,-,横歩き', [got(read, haru), got(read, null), got(mine('横歩き', 'side'), null)].join(' ／ '));
  check('.ammotion: 選んでいるキャラに合わない物は、ほかのキャラに回さず、訳を言う', got(mine('横歩き', 'side'), aki) === '横向きのキャラのための動きなので、「アキ」（正面）には使えません' && M.addCastMotion(p, mine('横歩き', 'side'), aki).p === p, got(mine('横歩き', 'side'), aki));
  check('.ammotion: 使えるキャラがいない・キャラが 1 人もいない時も、訳を言う', got(mine('四足', 'side', { family: 'quadruped' }), null) === '四足・横向きのキャラのための動きです。使えるキャラがいません。合うキャラを入れてから、もう一度入れてください' && got(read, null, E.newProject()) === '動きを足すキャラがいません。先にキャラを入れてください' && got(read, 'm999').includes('使えるキャラがいません'), got(mine('四足', 'side', { family: 'quadruped' }), null));
  const once = M.addCastMotion(p, read, haru).p; const twice = M.addCastMotion(once, { ...read, id: 'user-別の番号' }, haru); const other = M.addCastMotion(once, { ...read, name: '投げる 2' }, haru); const ids = other.p.cast[1].motions.map((m) => m.id);
  check('.ammotion: 同じ動きは重ねない・id だけが同じ別の動きには新しい id を振る', twice.p === once && twice.castId === haru && have(other.p) === '-,投げる+投げる 2,-' && ids[0] === read.id && ids[1] !== read.id && ids[1].startsWith('user-'), ids.join());
  const full = withMotions(p, 1, Array.from({ length: RIG_MAX_MOTIONS }, (_, i) => mine(`m${i}`, 'front')));
  check(`.ammotion: 1 人 ${RIG_MAX_MOTIONS} 個まで・足した動きはそのまま使える`, got(read, haru, full) === `「ハル」の自分の動きは、もう ${RIG_MAX_MOTIONS} 個あります。これ以上は足せません` && castMotions(once.cast[1]).some((a) => a.id === read.id && !a.builtin) && E.putMotion(once, c2, it[1].id, 0, read.id).p.cuts[1].items.some((i) => i.kind === 'actor' && i.motions[0].motionId === read.id));
  const why = (text: string, size?: number): string => { try { motionFromJson(text, size); return '読めた'; } catch (e) { return e instanceof RigError ? e.message : '別の失敗'; } };
  check('.ammotion: 壊れた・大きすぎるファイルは、訳の付いた失敗になる', [why('{'), why('[]'), why(motionToJson(read).slice(0, -20)), why('', AMMOTION_MAX_BYTES + 1)].every((w) => w !== '読めた' && w !== '別の失敗' && w.length > 5), [why('{'), why('', AMMOTION_MAX_BYTES + 1)].join(' ／ '));
  const pic = must(E.addImage(p, { name: '絵', mime: 'image/png', bytes: new Uint8Array(4), width: 9, height: 9 })); const img = must(E.addImageItem(pic.p, c2, pic.id)); const a = it[1].id;
  const picks: [Picked, string | null][] = [
    [{ kind: 'item', id: a }, haru], [{ kind: 'motion', itemId: a, id: 'v1' }, haru], [{ kind: 'key', who: it[0].id, t: 0 }, aki], [{ kind: 'face', itemId: a, id: 'x1' }, haru], [{ kind: 'skin', itemId: a, t: 1 }, haru],
    [{ kind: 'item', id: img.id }, null], [{ kind: 'key', who: null, t: 0 }, null], [{ kind: 'line', id: 'l1' }, null], [{ kind: 'none' }, null], [{ kind: 'item', id: 'n999' }, null],
  ];
  check('.ammotion: 選んでいるキャラ = 置いた人・その動き・キー・表情・衣装（絵やセリフを選んでいる時は、選んでいない扱い）', picks.every(([k, want]) => M.pickedCast(img.p, c2, k) === want) && M.pickedCast(img.p, p.cuts[0].id, { kind: 'item', id: a }) === null, picks.filter(([k, want]) => M.pickedCast(img.p, c2, k) !== want).map(([k]) => k.kind).join());
  // まだ誰もいない作品に、キャラと動きを一緒に落とす（渡される順は、フォルダの並びしだい）
  const bundle = ['走る.ammotion', 'ハル.amchar', '背景.png', '投げる.ammotion', '声.wav'].map((name) => ({ name, k: mediaKind({ name, type: '' }) })); const order = takeOrder(bundle); let q = E.newProject(); let who: string | null = null; const fails: string[] = [];
  for (const x of order) { if (x.k === 'amchar') { const r = must(addMannequin(q, 'ハル')); q = r.p; who = r.id; } else if (x.k === 'ammotion') { const r = M.addCastMotion(q, mine(x.name.slice(0, -9), 'front'), who); q = r.p; if (!r.castId) fails.push(r.why); } }
  check('.ammotion: キャラと一緒に入れた時は、動きを最後に足す（ほかは渡された順のまま・渡した並びは書き換えない）', order.map((x) => x.name).join() === 'ハル.amchar,背景.png,声.wav,走る.ammotion,投げる.ammotion' && bundle[0].name === '走る.ammotion' && have(q) === '走る+投げる' && !fails.length, `${have(q)} ${fails.join()}`);
  check('ほかのファイルの見分けは、今までどおり', mediaKind({ name: 'a.amscene', type: '' }) === 'amscene' && mediaKind({ name: 'a.amchar', type: '' }) === 'amchar' && mediaKind({ name: 'a.png', type: '' }) === 'image' && mediaKind({ name: 'a.wav', type: '' }) === 'sound' && mediaKind({ name: 'a.json', type: 'application/json' }) === null && mediaKind({ name: 'ammotion', type: '' }) === null);
}

// ---- 4. 入れ替えで無くなった動き ----
{
  const a = mine('a', 'front', { name: '投げる' }); const b = mine('b', 'front', { name: '受ける' }); const p0 = withMotions(S, 0, [a, b, mine('c', 'front', { name: '使っていない' })]); const it = p0.cuts[1].items[0].id; const id = p0.cast[0].id;
  let p = E.putMotion(p0, c2, it, 1, a.id).p; p = E.putMotion(p, c2, it, 1.5, b.id).p; p = E.putMotion(p, c2, it, 2, a.id).p; p = E.putMotion(p, c2, it, 2.4, 'user-前から無い').p;
  const next = { character: p.cast[1].character, template: p.cast[1].template, motions: [b] };
  const r = E.replaceCastReport?.(p, id, next) ?? { p: null, lost: ['（関数が無い）'] };
  check('入れ替え: 使っていて無くなった動きの名前を 1 回ずつ返す（前から無かった物・使っていない物は言わない）', r.lost.join() === '投げる', r.lost.join());
  check('入れ替え: 作品は replaceCast と同じ', JSON.stringify(r.p?.cuts) === JSON.stringify(E.replaceCast(p, id, next).cuts));
  const same = E.replaceCastReport?.(p, id, { ...p.cast[0] }); const gone = E.replaceCastReport?.(p, 'm999', next);
  check('入れ替え: 無くなった動きが無ければ空・居ない出演者なら作品もそのまま', same?.lost.length === 0 && gone?.lost.length === 0 && gone?.p === p);
  // 向きの違うキャラへ: アキの動きは 待機 → 手を振る → 待機。「待機」は入れ替えた先の「待機」になるだけなので、無くなった動きに数えない
  const side = addMannequin(S, 'ヨコ', 'side').p.cast.at(-1)!; const turned = E.replaceCastReport(S, S.cast[0].id, side); const name = (q: SceneProject): string => (q.cuts[1].items[0] as ActorItem).motions.map((m) => castMotions(q.cast[0]).find((x) => x.id === m.motionId)?.name ?? '？').join();
  check('入れ替え: 向きの違うキャラでも、「待機」は無くなった動きに入れない', name(S) === '待機,手を振る,待機' && name(turned.p) === '待機,待機,待機' && turned.lost.join() === '手を振る', `無くなった動き ${turned.lost.join()}`);
}

// ---- 4b. 入れ替えで無くなった・名前の変わった、表情の段の口の絵 ----
{
  const [aki, haru] = S.cast; const rest = aki.character.slots.mouth.variants[0];
  /** 口の絵。ink が同じなら絵も同じ（配列は別の物 = ファイルから開き直した時と同じ）。 */
  const pic = (id: string, name: string, ink: number): Attachment => ({ ...rest, id, name, image: { ...rest.image, data: rest.image.data.map((v, i) => (i % 4 === 3 ? v : ink)) } });
  const who = (c: CastMember, variants: readonly Attachment[], skins: readonly Skin[] = []): CastMember => ({ ...c, character: { ...c.character, skins, slots: { ...c.character.slots, mouth: { variants, active: 0 } } } });
  /** 2 つ目のカットの i 番目の人の段を、[始まり, 口の絵の名前] だけにする（長さは次の段まで）。 */
  const act = (p: SceneProject, i: number, list: readonly (readonly [number, string])[], more: Partial<ActorItem> = {}): SceneProject => E.editItem(p, c2, p.cuts[1].items[i].id, (it) => ({ ...(it as ActorItem), ...more, faces: list.map(([start, mouth], k) => ({ id: `x9${i}${k}`, name: '顔', start, duration: null, face: {}, mouth, fade: 0 })) }));
  /** アキの口の絵を入れ替える。say = 無くなった物|入れ替えた後の、段の口の絵の名前。 */
  const swap = (p: SceneProject, variants: readonly Attachment[], skins?: readonly Skin[]): { p: SceneProject; say: string; same: boolean } => { const r = E.replaceCastReport(p, aki.id, who(aki, variants, skins)); return { p: r.p, say: `${r.faces?.join()}|${(r.p.cuts[1].items[0] as ActorItem).faces!.map((f) => f.mouth).join()}`, same: r.p.cuts[1] === p.cuts[1] && !r.lost.length }; };
  const seen = (p: SceneProject, t: number): string => new PoseTrack({ member: p.cast[0], item: { ...(p.cuts[1].items[0] as ActorItem), auto: calm }, lines: [], fps: 10 }).solve(Math.round(t * 10)).items.find((i) => i.slot === 'mouth')?.attachment.name ?? 'なし';
  const [shut, grin, puff, spare] = [pic('a1', '閉じ', 10), pic('a2', 'にこ', 20), pic('a3', 'ぷく', 30), pic('a4', '使っていない', 40)]; const was = 'ぷく,にこ,ぷく,前から無い';
  const p = act({ ...S, cast: [who(aki, [shut, grin, puff, spare]), haru] }, 0, [[0, 'ぷく'], [1, 'にこ'], [2, 'ぷく'], [3, '前から無い']]);
  const gone = swap(p, [shut]);
  check('入れ替え: 段が使っていて無くなった口の絵の名前を、使っている順に 1 回ずつ返す（前から無い物・使っていない物は言わない・段はそのまま）', gone.say === `ぷく,にこ|${was}` && gone.same && seen(p, 1.5) === 'にこ' && seen(gone.p, 1.5) === '閉じ', gone.say);
  const named = swap(p, [shut, pic('a2', 'にっこり', 20), puff]); const faces = (q: SceneProject): ActorItem['faces'] => (q.cuts[1].items[0] as ActorItem).faces;
  check('入れ替え: 名前だけが変わった口の絵は、段の名前を付け替えて、同じ絵を出す（ほかの段はそのまま）', named.say === '|ぷく,にっこり,ぷく,前から無い' && seen(named.p, 1.5) === 'にっこり' && faces(named.p)!.every((f, i) => i === 1 || f === faces(p)![i]), named.say);
  let looks = 0; const counted: Attachment = { ...grin, image: { ...grin.image, get data() { looks++; return grin.image.data; } } }; const often = act({ ...S, cast: [who(aki, [shut, counted]), haru] }, 0, [0, 1, 2, 3, 4, 5].map((t) => [t / 2, 'にこ'] as const)); looks = 0;
  const all = swap(often, [shut, pic('a2', 'にっこり', 20)]); check('入れ替え: 同じ口の絵を使う段が何個あっても、絵の画素を比べるのは 1 回', all.say === `|${Array(6).fill('にっこり').join()}` && looks === 1, `${looks} 回・${all.say}`);
  const cases: [string, readonly Attachment[], string][] = [
    ['同じ id でも絵が違う（別のキャラの、関係の無い絵）', [shut, pic('a2', '怒り', 99), puff], `にこ|${was}`], ['新しい名前の絵が先に在って、名前では指せない', [shut, pic('a8', 'にっこり', 50), pic('a2', 'にっこり', 20), puff], `にこ|${was}`],
    ['同じ名前の別の絵が在る', [shut, pic('a9', 'にこ', 99), puff], `|${was}`], ['2 枚の名前を取り替えた', [shut, pic('a2', 'ぷく', 20), pic('a3', 'にこ', 30)], '|にこ,ぷく,にこ,前から無い'], ['何も変わらない', [shut, grin, puff, spare], `|${was}`],
  ];
  const miss = cases.filter(([, v, want]) => swap(p, v).say !== want).map(([n, v]) => `${n}: ${swap(p, v).say}`); check(`入れ替え: 付け替えるのは、同じ絵の名前だけが変わった時（${cases.map(([n]) => n).join('・')}）`, miss.length === 0 && swap(p, cases[2][1]).same, miss.join(' ／ '));
  // 色違いのスキン「緑」は、閉じ・にこの写しを持つ。元の「にこ」だけを消す
  const green: Skin = { id: 's1', name: '緑', pick: { mouth: 'a6' }, alts: { mouth: ['a7'] } }; const dyed = [pic('a6', '閉じ 緑', 60), pic('a7', 'にこ 緑', 70)];
  const dye = (more: Partial<ActorItem>, left = [shut, ...dyed]): ReturnType<typeof swap> => swap(act({ ...S, cast: [who(aki, [shut, grin, ...dyed], [green]), haru] }, 0, [[0, 'にこ'], [1, '']], more), left, [green]);
  const worn = [dye({ skinId: 's1' }), dye({ skinId: 's1', skinKeys: [{ t: 1, skinId: null }] }), dye({ skinId: 's1', skinKeys: [{ t: 0.5, skinId: null }] }), dye({ skinId: null })].map((x) => x.say);
  check('入れ替え: 段の間ずっと着ている色違いに写しが残っていれば、無くなった物に数えない（段の途中で脱ぐ・着ていないなら数える）', worn.join(' ') === '|にこ, |にこ, にこ|にこ, にこ|にこ,', worn.join(' '));
  const [half, both] = [[shut, pic('a2', 'にっこり', 20), ...dyed], [shut, pic('a2', 'にっこり', 20), dyed[0], pic('a7', 'にっこり 緑', 70)]].map((left) => { const r = dye({ skinId: 's1', skinKeys: [{ t: 0.5, skinId: null }] }, left); return `${r.say} ${seen(r.p, 0.2)}→${seen(r.p, 0.8)}`; });
  check('入れ替え: 段の途中で色違いを脱ぐ時、元の絵だけ名前を変えたら、付け替えずに言う（付け替えると、着ている間の写しが元の色の絵に変わる）・写しの名前も変えてあれば付け替える', half === 'にこ|にこ, にこ 緑→閉じ' && both === '|にっこり, にっこり 緑→にっこり', `${half} ／ ${both}`);
  const plain = dye({ skinId: 's1' }, [shut, grin, dyed[0]]); check('入れ替え: 着ている色違いの写しだけが消えて、元の絵が残っていれば、何も言わず何も変えない', plain.say === '|にこ,' && plain.same, plain.say);
  const two = act(act({ ...S, cast: [who(aki, [shut, grin]), who(haru, [shut, grin])] }, 0, [[0, '']]), 1, [[0, 'にこ']]); const other = E.replaceCastReport(p, 'm999', aki); const moves = E.replaceCastReport(E.putMotion(withMotions(p, 0, [mine('a', 'front', { name: '投げる' })]), c2, p.cuts[1].items[0].id, 1, 'user-a').p, aki.id, who(aki, [shut]));
  check('入れ替え: ほかのキャラの段は見ない・居ない出演者なら空で作品もそのまま・無くなった動きは別に返す', swap(two, [shut]).say === '|' && swap(two, [shut]).same && other.p === p && other.faces?.length === 0 && moves.lost.join() === '投げる' && moves.faces?.join() === 'ぷく,にこ', `${moves.lost.join()} ／ ${moves.faces?.join()}`);
}

// ---- 4c. 入れ替えで無くなった衣装 ----
{
  const [aki, haru] = S.cast; const skin = (id: string, name: string): Skin => ({ id, name, pick: {} }); const dress = (c: CastMember, skins: readonly Skin[]): CastMember => ({ ...c, character: { ...c.character, skins } });
  const all = [skin('s1', '夏服'), skin('s2', '色違い'), skin('s3', '使っていない'), skin('s4', '夏服')];
  /** 2 つ目のカットのアキの衣装（初めの見た目と、着替えのキー）。 */
  const act = (p: SceneProject, skinId: string | null, keys: readonly (readonly [number, string | null])[], i = 0): SceneProject => E.editItem(p, c2, p.cuts[1].items[i].id, (it) => ({ ...(it as ActorItem), skinId, ...(keys.length ? { skinKeys: keys.map(([t, s]) => ({ t, skinId: s })) } : {}) }));
  const base = { ...S, cast: [dress(aki, all), dress(haru, all)] }; const swap = (p: SceneProject, skins: readonly Skin[]): ReturnType<typeof E.replaceCastReport> => E.replaceCastReport(p, aki.id, dress(aki, skins));
  const look = (p: SceneProject, i = 0): string => { const it = p.cuts[1].items[i] as ActorItem; return `${it.skinId ?? '-'}|${(it.skinKeys ?? []).map((k) => `${k.t}:${k.skinId ?? '-'}`).join()}`; };
  const p = act(base, 's1', [[1, 's2'], [2, null], [3, 's1'], [4, 's9']]); const gone = swap(p, [all[2]]); const half = swap(p, [all[0], all[2]]);
  check('入れ替え: 使っていて無くなった衣装の名前を、使っている順に 1 回ずつ返す（前から無い物・使っていない物は言わない）・その所は今の見た目に', gone.skins.join() === '夏服,色違い' && look(gone.p) === '-|1:-,2:-,3:-,4:-' && half.skins.join() === '色違い' && look(half.p) === 's1|1:-,2:-,3:s1,4:-', `${gone.skins.join()} ${look(gone.p)} ／ ${half.skins.join()} ${look(half.p)}`);
  const key = swap(act(base, null, [[1, 's2']]), []); const first = swap(act(base, 's4', []), []); check('入れ替え: 着替えのキーだけ・初めの見た目だけ（カットの頭で着替えた物）でも言う', key.skins.join() === '色違い' && first.skins.join() === '夏服' && look(first.p) === '-|', `${key.skins.join()} ／ ${first.skins.join()}`);
  const kept = act(base, 's1', [[1, 's2']]); const none = swap(kept, all); const other = swap(act(base, 's1', [], 1), []); check('入れ替え: 衣装が残っていれば空・ほかのキャラの衣装は見ない・居ない出演者なら空・動きと口の絵とは別に返す', !none.skins.length && none.p.cuts[1] === kept.cuts[1] && !other.skins.length && look(other.p, 1) === 's1|' && E.replaceCastReport(p, 'm999', aki).skins.length === 0 && !gone.lost.length && !gone.faces.length);
}

// ---- 5. 同じキャラのセリフが重なったら、後から始まった方の口 ----
{
  const art = (c: RigCharacter): RigCharacter => { const v = c.slots.mouth.variants[0]; return { ...c, slots: { ...c.slots, mouth: { ...c.slots.mouth, variants: [{ ...v, id: 'mouth-c', name: '閉じ' }, { ...v, id: 'mouth-o', name: '開き' }] } } }; };
  const base = E.setCutDuration({ ...S, cast: S.cast.map((m, i) => (i === 1 ? { ...m, character: art(m.character) } : m)) }, c2, 30); const who = base.cuts[1].items[1].id;
  const one = (tag: MouthKey['tag']): MouthKey[] => [{ t: 0, tag }];
  /** [始まり, 長さ, 口] のセリフだけにした時の、時刻ごとの口（o = 開き・c = 閉じ）。 */
  const mouths = (lines: readonly (readonly [number, number, MouthKey[]])[], times: readonly number[]): string => {
    let p = base; for (const l of p.cuts[1].lines) p = E.removeLine(p, c2, l.id);
    for (const [start, duration, mouth] of lines) { const r = must(E.addLine(p, c2, start, { text: 'あ', actorId: who })); p = E.setLine(r.p, c2, r.id, { start, duration, mouth }); }
    const it = p.cuts[1].items[1] as ActorItem; const t = new PoseTrack({ member: p.cast[1], item: { ...it, auto: calm }, lines: p.cuts[1].lines, fps: 10 });
    return times.map((s) => (t.solve(Math.round(s * 10)).items.some((i) => i.attachment.id === 'mouth-o') ? 'o' : 'c')).join('');
  };
  const a = mouths([[1, 4, one('open')], [2, 1, one('closed')]], [0.5, 1.5, 2, 2.5, 2.9, 3, 4, 5.1]);
  check('重なったセリフ: 後から始まった方の口・終わったら前のセリフの口に戻る', a === 'cocccooc', `${a}（正しくは cocccooc）`);
  const b = mouths([[0, 24, one('open')], [14, 4, one('closed')]], [13.9, 14, 15, 17.9, 18, 23]);
  check('重なったセリフ: 長いセリフの区切り（15 秒）をまたいでも同じ', b === 'occcoo', `${b}（正しくは occcoo）`);
  const c = mouths([[1, 1, one('open')], [2, 1, one('closed')], [3, 1, one('open')]], [1, 1.9, 2, 2.9, 3, 3.9, 4]);
  check('続くセリフ（重ならない）は、今までどおり', c === 'ooccooc', c);
}

// ---- もう居る人の見分け（契約 §12.4） ----
{
  const t = BUILTIN_TEMPLATES.find((x) => x.view === 'front')!; const doll = (name: string): RigCharacter => ({ ...buildMannequin(t), name });
  const own = newMotion('front', { name: '自分の', duration: 1, loop: true, id: 'user-own' }); const cast = (p: SceneProject, name: string, inside: string, motions: RigAnimation[] = []): SceneProject => E.addCast(p, { character: doll(inside), template: t, motions, name }).p;
  const r = (name: string, motionId = 'user-own'): Parameters<typeof M.knownCast>[1] => ({ character: doll(name), template: t, motions: [own], showing: { motionId } }); const who = (p: SceneProject, x = r('ユイ')): string => { const k = M.knownCast(p, x); return k ? `${p.cast.find((c) => c.id === k.id)!.name}${k.sure ? '' : '？'}` : '-'; };
  const none = E.newProject(); const renamed = cast(none, 'アキ', 'ユイ', [own]);
  check('もう居る人: 名前が同じ人・動画で名前を変えた人（入れた時の名前で）', who(cast(none, 'ユイ', 'ユイ')) === 'ユイ' && who(renamed) === 'アキ');
  // 入れた時の名前だけが同じ人は、同じ自分の動きを持つ・使っている時だけ、聞かずに入れ替える（台本で作った人形「アキ」に、アニメのサンプルの人形を黙って重ねない）
  const script = addMannequin(none, 'アキ', t.view).p;
  const other = newMotion('front', { name: 'べつの動き', duration: 1, loop: true, id: 'user-other' }); const using = (id: string): SceneProject => { const p = cast(none, 'アキ', 'ユイ', [other]); const a = E.addActor(p, p.cuts[0].id, p.cast[0].id); return { ...a.p, cuts: a.p.cuts.map((c) => ({ ...c, items: c.items.map((i) => (i.kind === 'actor' ? { ...i, motions: [{ ...i.motions[0], motionId: id }] } : i)) })) }; };
  check('もう居る人: 入れた時の名前だけが同じ人形には、聞く（台本の人形・自分の動きの無い人）', script.cast.length === 1 && who(script, { ...r('人形', 'walk'), motions: [] }) === 'アキ？' && who(script, r('人形')) === 'アキ？' && who(cast(none, 'アキ', 'ユイ')) === 'アキ？' && script.cast[0].character.name === '人形', `${script.cast[0]?.name}・${script.cast[0]?.character.name}`);
  check('もう居る人: 見ている動きは違っても、同じ自分の動きを使っていれば聞かない・使っている動きが違えば聞く', who(using('user-other'), { ...r('ユイ'), motions: [own, other] }) === 'アキ' && who(using('walk'), { ...r('ユイ'), motions: [own, other] }) === 'アキ？');
  check('もう居る人: 出演者の名前が同じ人を先に', who(cast(renamed, 'ユイ', 'べつ')) === 'ユイ');
  check('もう居る人: 違うキャラ・素体の違うキャラは、別の人（足す）', who(cast(none, 'ハル', 'ハル')) === '-' && who(none) === '-' && M.knownCast(renamed, { ...r('ユイ'), template: { ...t, id: 'べつの素体' } }) === null);
  check('もう居る人: 入れた時の名前が同じ人が何人も居たら、決めない（サンプルの 2 人の人形）', who(cast(cast(none, 'アキ', 'ユイ'), 'ハル', 'ユイ')) === '-' && who(sampleProject(), r('人形')) === '-');
  check('もう居る人: 名前では分からず、見ている自分の動きを持つ人が居れば、聞く。組み込みの動き・見ている動きが無い時は聞かない', who(cast(none, 'アキ', 'べつ', [own])) === 'アキ？' && who(cast(none, 'アキ', 'べつ', [own]), r('ユイ', 'walk')) === '-' && M.knownCast(cast(none, 'アキ', 'べつ', [own]), { ...r('ユイ'), showing: null }) === null);
}

// ---- 6. コマの頭に在る絵の替わりは、そのコマで替わる（時刻の足し引きの端数で 1 コマ遅れない・早まらない）----
{
  const m = S.cast[0]; const base = S.cuts[1].items[0] as ActorItem; const TAG = ['open', 'closed'] as const;
  const track = (fps: number, o: { motion?: RigAnimation; speed?: number; start?: number; mouth?: MouthKey[]; len?: number }): PoseTrack => new PoseTrack({
    member: { ...m, motions: o.motion ? [o.motion] : [] }, fps,
    item: { ...base, castId: m.id, auto: calm, motions: o.motion ? [{ id: 'k', motionId: o.motion.id, start: o.start ?? 0, speed: o.speed ?? 1, blend: 0 }] : [] },
    lines: o.mouth ? [{ ...S.cuts[1].lines[0], start: o.start ?? 0, duration: o.len!, mouth: o.mouth }] : [],
  });
  /** 始まりから n コマの口が、want と違うコマの数。 */
  const wrong = (t: PoseTrack, from: number, n: number, want: (f: number) => string | null): number => { let bad = 0; for (let f = 0; f < n; f++) if ((t.pose(from + f).slots.mouth?.tag ?? null) !== want(f)) bad++; return bad; };
  const got: string[] = []; let total = 0;
  const count = (name: string, n: number): void => { total += n; if (n) got.push(`${name}: ${n}`); };
  for (const fps of [24, 30, 60]) for (const start of [0, 1, 2.5]) {
    const n = fps * 8; const from = Math.round(start * fps); const us = (x: number): number => Math.round(x * 1e6) / 1e6;
    // セリフ: 口が 1 コマごとに開く・閉じる
    count(`セリフ ${fps} コマ/秒・始まり ${start}`, wrong(track(fps, { start, len: 8, mouth: Array.from({ length: n }, (_, f) => ({ t: us(f / fps), tag: TAG[f % 2] })) }), from, n, (f) => TAG[f % 2]));
    // 動き: 同じ並びを 1 回きりで・0.9 秒と 1.1 秒の繰り返しで（つなぎ目 = 頭のキー）・2 倍の速さで
    for (const [dur, loop, speed] of [[8, false, 1], [0.9, true, 1], [1.1, true, 1], [1.6, true, 2]] as const) {
      const keys = Math.round((dur * fps) / speed); if (Math.abs(keys - (dur * fps) / speed) > 1e-9) continue; // 24 コマ/秒の 0.9・1.1 秒は、つなぎ目がコマの頭に来ない
      const at = (f: number): 'open' | 'closed' => TAG[Math.floor(f / 3) % 2]; const tags = Array.from({ length: Math.ceil(keys / 3) }, (_, i) => ({ t: us((i * 3 * speed) / fps), tag: at(i * 3) }));
      const motion: RigAnimation = { ...mine('tags', 'front'), duration: dur, loop, tracks: [], slotTracks: [{ slot: 'mouth', tags }] };
      count(`動き ${dur} 秒${loop ? '（繰り返す）' : ''} ×${speed}・${fps} コマ/秒・始まり ${start}`, wrong(track(fps, { motion, speed, start }), from, n - 1, (f) => at(loop ? f % keys : f)));
    }
  }
  check('コマの頭に在る口の替わり: 24・30・60 コマ/秒 × 始まり 0・1・2.5 秒で、遅れも早まりも 0（セリフ・動き・繰り返しのつなぎ目・2 倍の速さ）', total === 0, `${total} コマ ${got.slice(0, 6).join(' ／ ')}`);
  // 文から作った口（画面の「口を作る」と同じ物）
  let late = 0; let keys = 0;
  for (const fps of [24, 30, 60]) for (const start of [0, 1, 2.5]) {
    const mouth = mouthFromText('きょうは とても いい てんきですね。あしたも はれると いいな', 5, { fps }); const t = track(fps, { start, len: 5, mouth }); const shape = (f: number): string => { const s = t.pose(f).slots.mouth; return JSON.stringify([s?.tag, s?.shape, s?.level]); };
    for (const k of mouth) { const f = Math.round((start + k.t) * fps); if (k.t <= 0 || Math.abs(f / fps - start - k.t) > 1e-6) continue; keys++; if (shape(f) === shape(f - 1) && shape(f + 1) !== shape(f)) late++; }
  }
  check('文から作った口: コマの頭に在るキーが 1 コマ遅れて替わらない', late === 0 && keys > 100, `${keys} 個のうち ${late} 個`);
}

console.log(`\n${passes} passed, ${failures} failed`);
if (failures) process.exit(1);
