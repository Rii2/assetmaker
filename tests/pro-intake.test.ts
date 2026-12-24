// Run with: node --experimental-strip-types --no-warnings tests/pro-intake.test.ts
// PSD・「パーツ」からの取り込みの流れ（src/rig/intake.ts）: 素体の自動えらび・取り込み直し・絵だけの差し替え・元に戻す（docs/assetmaker/pro-ui-spec.md §9）。
// worker の受け口（handler.ts）は本物・store も本物。窓（素体を選ぶ・確かめ）だけ、ここで返事をする。絵は psd-import-figure.ts がその場で描く。
import { readFileSync } from 'node:fs';
import type { Layer } from 'ag-psd';
import sharp from 'sharp';
import { buildCharacter } from '../src/rig/assign.ts';
import { addSkin, setActive, setJoint } from '../src/rig/character.ts';
import { setFace } from '../src/rig/face/params.ts';
import { createRigHandler } from '../src/rig/handler.ts';
import { createIntake } from '../src/rig/intake.ts';
import type { Intake } from '../src/rig/intake.ts';
import { ART_NONE, NO_INTAKE, templateChoices, templateNotice } from '../src/rig/intake-model.ts';
import type { IntakeRecord } from '../src/rig/intake-model.ts';
import { buildMannequin } from '../src/rig/mannequin.ts';
import { packCharacter, unpackCharacter } from '../src/rig/package.ts';
import { PAPER_FIT, PAPER_OFF, PREFS_DEFAULT, UNSUPPORTED_ART_TEXT, cleanPrefs, errorCodeOf, errorText, stepAfterLoad } from '../src/rig/panel-model.ts';
import type { ErrorContext, ImportPrefs } from '../src/rig/panel-model.ts';
import { animationsFor } from '../src/rig/presets/index.ts';
import { sourceFromPsd } from '../src/rig/psd-read.ts';
import { buildRigPsd, buildTemplatePsd } from '../src/rig/psd-out.ts';
import { createRigStore } from '../src/rig/store.ts';
import { BUILTIN_TEMPLATES } from '../src/rig/templates.ts';
import { openErrorText } from '../src/layers/open-error.ts';
import { RigError } from '../src/rig/types.ts';
import type { PngCodec, RigAnimation, RigCharacter, RigReply, RigRequest, RigSource, RigStore } from '../src/rig/types.ts';
import type { RigRequestFn } from '../src/rig/ui-types.ts';
import { box, figure, group, lay, psd } from './psd-import-figure.ts';

let passes = 0;
let failures = 0;
function check(name: string, ok: boolean, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
  if (ok) passes++; else failures++;
}

type Asked = Parameters<Parameters<typeof createIntake>[0]['askTemplate']>[0];
interface Rig {
  store: RigStore; intake: Intake;
  sent: Extract<RigRequest, { type: 'build' | 'replace-art' | 'psd' }>[];
  toasts: string[]; asked: Asked[]; confirms: string[]; errors: string[];
  /** 窓の返事（素体を選ぶ窓・確かめの窓）。 */
  reply: { template: string | null; ok: boolean };
  prefs: ImportPrefs; parts: RigSource | null; busy: boolean;
  /** worker が返事をする直前に呼ぶ（待つ間に変わった時の試し）。 */
  onReply: (() => void) | null;
}
/** 枠（panel.ts）の代わり: 読み込む・段の 1 行・知らせを、同じ順で行う。 */
function rig(): Rig {
  const store = createRigStore({ templates: BUILTIN_TEMPLATES });
  const r = { store, sent: [], toasts: [], asked: [], confirms: [], errors: [], reply: { template: null, ok: true }, prefs: { ...PREFS_DEFAULT }, parts: null, busy: false, onReply: null } as unknown as Rig;
  let id = 0;
  const waits = new Map<number, (m: RigReply) => void>();
  const handler = createRigHandler({ png: { encode: async () => new Uint8Array(0), decode: async () => { throw new Error('使わない'); } }, progressMs: 0, post: (m) => { if (m.type !== 'progress') waits.get(m.id)?.(m); } });
  const request = ((body: Omit<RigRequest, 'id'>) => {
    const req = structuredClone({ ...body, id: ++id }) as RigRequest; // worker へ渡る時と同じ写し
    r.sent.push(req as Rig['sent'][number]);
    return { cancel() { /* 使わない */ }, promise: new Promise((ok, no) => { waits.set(id, (m) => { r.onReply?.(); if (m.type === 'error') no(new RigError(m.code, m.message)); else ok(structuredClone(m)); }); void handler.handle(req); }) };
  }) as unknown as RigRequestFn;
  const showError = (_step: number, err: unknown, context?: ErrorContext): void => { if (err !== null) r.errors.push(errorText(errorCodeOf(err), context, err instanceof RigError ? err.message : undefined)); };
  const animations = (): RigAnimation[] => (store.character ? [...animationsFor(store.character.view, store.character.family), ...store.motions] : []);
  r.intake = createIntake({
    store, request, animations, showError,
    run: async (step, _text, start, context) => { try { return await start(() => { /* 進みは見ない */ }).promise; } catch (e) { showError(step, e, context); return null; } },
    step: () => store.view.step, busy: () => r.busy, prefs: () => r.prefs, setPrefs: (p) => { r.prefs = cleanPrefs({ ...r.prefs, ...p }); }, parts: async () => r.parts,
    load(c, rec) { r.intake.begin(c, rec); store.load(c); store.setView({ animId: c.view === 'side' ? 'side-idle' : 'idle', step: stepAfterLoad(c, rec.notes) }); },
    toast: (m) => { r.toasts.push(m); }, confirm: async (m) => { r.confirms.push(m); return r.reply.ok; },
    askTemplate: async (o) => { r.asked.push(o); return r.reply.template; },
  });
  store.subscribe((what) => { if (what === 'character') r.intake.fitMotion(); });
  return r;
}
const notice = (r: Rig): string | null => templateNotice(r.intake.record, r.store.template.id, r.store.templates);
const joints = (c: RigCharacter | null): string => JSON.stringify(c?.joints);
/** キャラクターの全部（絵は、大きさと画素の要約）。項目の並びには依らない。 */
const facts = (c: unknown): string => JSON.stringify(c, (_k, v) => (v?.data instanceof Uint8ClampedArray ? `${v.width}x${v.height}:${v.data.reduce((n: number, x: number) => (n * 31 + x) | 0, 7)}`
  : v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1))) : v));
const png: PngCodec = {
  encode: async (im) => new Uint8Array(await sharp(Buffer.from(im.data.buffer, im.data.byteOffset, im.data.byteLength), { raw: { width: im.width, height: im.height, channels: 4 } }).png().toBuffer()),
  decode: async (b) => { const { data, info } = await sharp(b).ensureAlpha().raw().toBuffer({ resolveWithObject: true }); return { data: new Uint8ClampedArray(data), width: info.width, height: info.height }; },
};

const fig = figure(1), bytes = psd(fig.width, fig.height, fig.layers);
const file = (name: string, data: Uint8Array = bytes): File => new File([data as unknown as BlobPart], name);
/** 描き直した絵: 色だけを変える。 */
const repaint = (l: Layer): Layer => {
  if (l.children) return { ...l, children: l.children.map(repaint) };
  const d = new Uint8ClampedArray(l.imageData!.data);
  for (let i = 0; i < d.length; i += 4) d[i] = 255 - d[i];
  return { ...l, imageData: { ...l.imageData!, data: d } };
};

console.log('--- 絵に合わせて選ぶ → ほかの素体で取り込み直す → 元に戻す ---');
{
  const r = rig(), { store, intake } = r;
  check('初めは「絵に合わせて選ぶ」・取り込みの記録は空', intake.auto && intake.record === NO_INTAKE && store.template.id === 'front-standard');
  await intake.openPsd(file('子.psd'));
  const build = r.sent.find((q) => q.type === 'build') as Extract<RigRequest, { type: 'build' }>;
  check('build に pick（全部の素体・auto）と、PSD 向けの設定が渡る（画面だけの項目は混ざらない）', build.pick?.mode === 'auto' && build.pick.templates.map((t) => t.id).join() === BUILTIN_TEMPLATES.map((t) => t.id).join() && build.template.id === 'front-standard' && JSON.stringify(build.options) === '{"splitLimbs":true,"fillHidden":false,"joints":"auto","guess":true,"order":"auto"}', JSON.stringify(build.options));
  const first = store.character!;
  check('絵に合う素体で組まれる・変形は入った状態', first.templateId === 'quarter-sd' && store.template.id === 'quarter-sd' && first.deform?.enabled === true && !store.canUndo);
  check('知らせ: ① の先頭の 1 行と、下の知らせが 1 度', notice(r) === '素体は、絵の形から「斜めの SD」にしました' && r.toasts.join() === '素体は、絵の形から「斜めの SD」にしました', r.toasts.join(' / '));
  check('記録: 元のファイル・合い具合・取り込みの知らせ', intake.record.src?.kind === 'psd' && intake.record.ranks[0].id === 'quarter-sd' && intake.record.ranks.length === 9 && intake.record.notes.length >= 3 && !intake.record.edited, `${intake.record.notes.length} 件`);

  r.reply.template = null;
  await intake.retake();
  check('取り込み直す窓: 合い具合・全部の素体・今の素体が渡る。やめたら何も変わらない', r.asked.length === 1 && r.asked[0].ranks[0].id === 'quarter-sd' && r.asked[0].templates.length === BUILTIN_TEMPLATES.length && r.asked[0].now === 'quarter-sd' && store.character === first && !store.canUndo);

  store.setView({ animId: 'walk' });
  r.reply.template = 'side-standard';
  r.sent.length = 0;
  await intake.retake();
  const second = store.character!;
  check('選んだ素体で、同じ元から組み立て直す（PSD は読み直す・pick は渡さない）・1 手', second.templateId === 'side-standard' && r.sent.map((q) => q.type).join() === 'psd,build' && !(r.sent[1] as Extract<RigRequest, { type: 'build' }>).pick && store.undoLabel === 'ほかの素体で取り込み直す' && r.confirms.length === 0);
  check('取り込み直した後: 素体の知らせは出さない・合い具合は残る（もう一度選び直せる）', notice(r) === null && intake.record.ranks[0].id === 'quarter-sd' && intake.record.src !== null && r.toasts.at(-1) === '素体を「横向き」にして、取り込み直しました', r.toasts.at(-1));
  check('向きが変わって使えなくなった動きは「待機」になる', store.view.animId === 'side-idle', String(store.view.animId));
  store.undo();
  check('元に戻す: 前の素体のキャラクターと、その時の知らせに戻る・動きも使える物になる', store.character === first && store.template.id === 'quarter-sd' && notice(r) === '素体は、絵の形から「斜めの SD」にしました' && store.view.animId === 'idle', String(store.view.animId));
  store.redo();
  check('やり直す', store.character === second && notice(r) === null && store.view.animId === 'side-idle');
  store.undo();

  // 手で直した後
  store.preview(setJoint(first, 'handL', { x: 5, y: 5 }));
  const during = intake.record.edited;
  store.commit(first, '');
  check('引いている間だけの直しは、取り消せば「直した」にならない', during && !intake.record.edited);
  store.commit(setJoint(first, 'handL', { x: 5, y: 5 }), '関節を動かす');
  check('手で直すと「直した」になる・元とは同じ知らせのまま', intake.record.edited && notice(r) !== null);
  const edited = store.character;
  r.reply.template = 'front-sd'; r.reply.ok = false;
  await intake.retake();
  check('直した所がある時は確かめる・やめたら変わらない', r.confirms.join() === '「正面の SD」で取り込み直しますか。直した所は消えます（元に戻せます）' && store.character === edited);
  r.reply.ok = true;
  await intake.retake();
  check('進めると組み立て直し、元に戻すと直した所も戻る', store.template.id === 'front-sd' && (store.undo(), store.character === edited) && joints(store.character).includes('"handL":{"x":5,"y":5}'));

  // 待つ間に変わった・元が読めない
  const now = store.character!;
  r.onReply = () => { r.onReply = null; store.commit(setJoint(now, 'handR', { x: 9, y: 9 }), '関節を動かす'); };
  await intake.retake();
  check('組み立てを待つ間に別の操作が入ったら、反映しない', r.toasts.at(-1) === '途中で変わったので、反映しませんでした' && store.undoLabel === '関節を動かす');
  const src = intake.record.src as { kind: 'psd'; file: File };
  Object.defineProperty(src.file, 'arrayBuffer', { value: async () => { throw new DOMException('gone', 'NotReadableError'); } });
  const keep = store.character;
  await intake.retake();
  check('元のファイルが動いた・書き換わった: 理由と、次にすることが出る。キャラクターはそのまま', store.character === keep && r.errors.at(-1) === '「子.psd」を読めませんでした。ファイルが動いたか、書き換わっています。「PSD を開く…」から開き直してください', r.errors.at(-1));
  r.busy = true; r.asked.length = 0;
  await intake.retake();
  check('ほかの処理の間は、窓を開かない', r.asked.length === 0 && r.toasts.at(-1) === '処理中です');
}

console.log('--- PSD で隠してあった絵だけが、未割り当てに残る ---');
{
  const memo = (hidden: boolean): Layer => lay('下書き', box(300, 200, 400, 500, [90, 90, 90]), { hidden }), sheet = lay('レイヤー 99', box(0, 0, fig.width, fig.height, [250, 250, 250])), HIDDEN = '隠してあった絵 2 枚は、② の未割り当てに在ります';
  const load = async (layers: Layer[], how: Partial<ImportPrefs> = {}): Promise<Rig> => { const r = rig(); r.prefs = { ...r.prefs, ...how }; await r.intake.openPsd(file('子.psd', psd(fig.width, fig.height, layers))); return r; };
  const names = (r: Rig): string => r.store.character!.loose.map((a) => a.name).join();
  const hid = await load([memo(true), ...fig.layers]), all = await load(fig.layers);
  check('隠した「下書き」が 1 枚在っても ③ で開く・② の未割り当てには残る・知らせで言う', hid.store.view.step === 3 && names(hid) === '下書き,選択部分から' && hid.intake.record.notes.at(-1) === HIDDEN && all.store.view.step === 3, `${names(hid)}・${hid.intake.record.notes.join(' / ')}`);
  hid.reply.template = 'front-sd';
  await hid.intake.retake();
  check('ほかの素体で取り込み直しても、同じ知らせ', hid.store.template.id === 'front-sd' && hid.intake.record.notes.at(-1) === HIDDEN, hid.intake.record.notes.join(' / '));
  const seen = await load([memo(true), ...fig.layers, sheet]), off = await load(fig.layers, { guess: false });
  check('見えていた絵が 1 枚でも残れば、今までどおり ②（知らせも足さない）', [seen, off].every((r) => r.store.view.step === 2 && !r.intake.record.notes.some((n) => n.startsWith('隠して'))) && names(seen).includes('レイヤー 99'), `${names(seen)} ｜ ${names(off)}`);
  const none = await load([memo(true), lay('レイヤー 1', box(400, 300, 80, 80, [200, 60, 60]), { hidden: true })]);
  check('全部隠した PSD（絵が 1 枚も入っていないキャラクター）は、② のまま', none.store.view.step === 2 && Object.keys(none.store.character!.slots).length === 0 && none.intake.record.notes.join() === '未割り当て 2', none.intake.record.notes.join(' / '));
}

console.log('--- レイヤーの画面で開けない PSD の、理由の文 ---');
{
  const BIG = 'この PSD はレイヤーが大きすぎて、レイヤーの画面では開けません', big = [new Error('Exceeded memory limit'), new RangeError('Array buffer allocation failed'), new RangeError('Invalid typed array length: 4294967296'), Object.assign(new Error('x'), { code: 'too_large' })];
  check('大きすぎた時は、そう言う・ほかの理由（英語）は出さない', big.every((e) => openErrorText(e) === BIG) && [new Error('Invalid signature'), 'x', null].every((e) => openErrorText(e) === 'この PSD は、レイヤーのままでは開けませんでした'));
}

console.log('--- 自分で選ぶ・元の無いキャラクター・パーツから ---');
{
  const r = rig(), { store, intake } = r;
  intake.setAuto(false);
  check('「自分で選ぶ」は設定に覚える', !intake.auto && r.prefs.autoTemplate === false && r.prefs.guess === true);
  store.setTemplate('front-sd');
  await intake.openPsd(file('子.psd'));
  check('自分で選んだ素体のまま組み、合いそうな素体を知らせる', store.template.id === 'front-sd' && (r.sent.at(-1) as Extract<RigRequest, { type: 'build' }>).pick?.mode === 'hint' && notice(r) === '「斜めの SD」の方が合いそうです' && r.toasts.join() === '「斜めの SD」の方が合いそうです。「素体」の段から取り込み直せます', r.toasts.join(' / '));

  // .amchar・サンプル（枠は、記録に元を付けずに入れる）
  const sample = buildMannequin(BUILTIN_TEMPLATES[1]), rec: IntakeRecord = { ...NO_INTAKE, sample: true };
  intake.begin(sample, rec); store.load(sample);
  const asked = r.asked.length;
  await intake.retake();
  check('元の無いキャラクターでは、取り込み直せない（窓も出さない）', r.asked.length === asked && intake.record === rec && notice(r) === null);
  store.commit(setJoint(sample, 'handL', { x: 5, y: 5 }), '関節を動かす');
  check('サンプルを直すと「直したサンプル」になる・元に戻すと、触っていないサンプル', intake.record.sample && intake.record.edited && (store.undo(), !intake.record.edited));
  store.load(null);
  check('閉じると、記録は空', intake.record === NO_INTAKE);

  const parts: RigSource = { name: '絵 1', width: 300, height: 300, scale: 1, skipped: 0, layers: [['頭', 100, 20, 100, 90], ['胴体', 110, 110, 80, 90], ['左腕', 70, 120, 38, 80], ['右腕', 192, 120, 38, 80], ['左脚', 112, 200, 34, 90], ['右脚', 154, 200, 34, 90]].map(([name, x, y, w, h]) => { const a = box(x as number, y as number, w as number, h as number, [200, 60, 60]); return { name: name as string, path: [], image: a.image, x: a.x, y: a.y, hidden: false }; }) };
  r.parts = parts;
  await intake.openParts(parts);
  check('「パーツ」から: 隠れた所を埋める設定のまま・元はパーツ', (r.sent.at(-1) as Extract<RigRequest, { type: 'build' }>).options.fillHidden === true && intake.record.src?.kind === 'parts' && !!store.character);
  r.reply.template = 'front-standard';
  await intake.retake();
  check('「パーツ」から取り込んだ物も、取り込み直せる', store.template.id === 'front-standard' && store.undoLabel === 'ほかの素体で取り込み直す');
  const held = store.character;
  r.parts = { ...parts, name: '別の絵' };
  r.reply.template = 'front-sd';
  await intake.retake();
  check('「パーツ」の絵が替わっていたら、別の絵で作り直さない', store.character === held && /取り込んだ時と替わっています/.test(r.errors.at(-1) ?? ''), r.errors.at(-1));
  r.parts = null;
  await intake.retake();
  check('「パーツ」で分けた物が無くなっていたら、そう言う', store.character === held && /もうありません/.test(r.errors.at(-1) ?? ''), r.errors.at(-1));
}

console.log('--- 絵だけ差し替える ---');
{
  const r = rig(), { store, intake } = r;
  await intake.openPsd(file('子.psd'));
  store.commit(setJoint(store.character!, 'handL', { x: 111, y: 222 }), '関節を動かす');
  store.addMotion({ version: 1, id: 'user-00000001', name: '自分の動き', family: 'humanoid', views: ['quarter'], duration: 1, loop: true, tracks: [], builtin: false }, '');
  const before = store.character!, red = psd(fig.width, fig.height, fig.layers.map(repaint));
  r.toasts.length = 0;
  await intake.replaceArt(file('子.psd', red));
  const after = store.character!;
  check('絵だけが替わる: 関節・骨組み・自分の動きはそのまま・1 手', after !== before && joints(after) === joints(before) && joints(after).includes('"handL":{"x":111,"y":222}') && store.undoLabel === '絵を差し替える' && store.motions.length === 1 && after.slots.head.variants[0].image.data[4 * (after.slots.head.variants[0].image.width * 40 + 60)] !== before.slots.head.variants[0].image.data[4 * (before.slots.head.variants[0].image.width * 40 + 60)]);
  check('知らせ: 何枚を差し替えたかが下に出て、取り込みの記録にも入る・素体の知らせは出さない', /^\d+ 枚を差し替え/.test(r.toasts.at(-1) ?? '') && /^\d+ 枚を差し替え/.test(intake.record.notes[0]) && notice(r) === null, `${r.toasts.at(-1)} / ${intake.record.notes.join(' / ')}`);
  check('同じ名前の PSD は、次から取り込みの元になる（前のファイルはもう読めない）', intake.record.src?.kind === 'psd' && intake.record.src.file.size === red.length);
  store.undo();
  // 紙を広げて描き直した PSD
  const on = (l: Layer, dx: number): Layer => (l.children ? { ...l, children: l.children.map((k) => on(k, dx)) } : { ...l, left: l.left! + dx });
  await intake.replaceArt(file('子.psd', psd(fig.width + 400, fig.height, fig.layers.filter((l) => l.name !== '背景').map((l) => on(repaint(l), 200)))));
  const said = (): string => (r.toasts.at(-1) ?? '').replace(/\u00a0/g, ' ').replace(/\u2060/g, ''); // 折らない印は、文ではない
  const spots = (c: RigCharacter): string => JSON.stringify(Object.values(c.slots).flatMap((s) => s.variants.map((v) => [v.id, v.x, v.y])));
  check('紙の大きさが違う PSD: 前の所に入り、合わせた事を、下の知らせの 1 件目で言う・1 手で戻る', spots(store.character!) === spots(before) && said() === `${PAPER_FIT}。29 枚を差し替えました` && /^29 枚/.test(intake.record.notes[0]) && (store.undo(), store.character === before), r.toasts.at(-1));
  await intake.replaceArt(file('顔だけ.psd', psd(fig.width + 400, fig.height, fig.layers.filter((l) => l.name === '顔').map((l) => on(l, 200)))));
  check('合わせられなかった時も、注意を 1 件目で言う', said() === `${PAPER_OFF}。1 枚を差し替えました。ほかの知らせは「素体」の段にあります`, r.toasts.at(-1));
  store.undo();
  check('元に戻すと、前の絵・前の知らせ・前の元', store.character === before && intake.record.notes[0].startsWith('素体は') && notice(r) !== null);

  const label = store.undoLabel, none = psd(64, 64, [lay('ぜんぜん違う名前', box(2, 2, 3, 3, [1, 2, 3]))]);
  await intake.replaceArt(file('別.psd', none));
  check('1 枚も合わなければ、変えずに、次にすることを言う', store.character === before && store.undoLabel === label && r.toasts.at(-1) === `${ART_NONE}。取り込んだ時と同じレイヤーの名前の PSD を選んでください`, r.toasts.at(-1));
  const sent = r.sent.length;
  await intake.replaceArt(file('絵.png'));
  check('PSD でない物は、読まずに断る', r.sent.length === sent && r.toasts.at(-1) === UNSUPPORTED_ART_TEXT);
  await intake.replaceArt(file('壊れた.psd', new Uint8Array([1, 2, 3, 4])));
  check('壊れた PSD: 段の 1 行に出る・キャラクターはそのまま', store.character === before && r.errors.at(-1) === 'この PSD は開けませんでした。描いたソフトで、PSD に書き出し直してください', r.errors.at(-1));
  r.onReply = () => { if (r.sent.at(-1)!.type === 'replace-art') { r.onReply = null; store.commit(setJoint(before, 'handR', { x: 1, y: 1 }), '関節を動かす'); } };
  await intake.replaceArt(file('子.psd', red));
  check('待つ間に別の操作が入ったら、反映しない', r.toasts.at(-1) === '途中で変わったので、反映しませんでした' && store.undoLabel === '関節を動かす');
}

console.log('--- 絵だけ差し替えた後の、いつもの顔・スキン・動き・保存・元に戻す・取り込み直し ---');
{
  const r = rig(), { store, intake } = r;
  await intake.openPsd(file('子.psd'));
  store.commit(setFace(store.character!, { turnX: 0.4, gazeY: -0.2, lidL: 0.3 }), 'いつもの顔');
  store.commit(addSkin(setActive(store.character!, 'mouth', 2), '口を開けた子'), 'スキンを足す');
  store.addMotion({ version: 1, id: 'user-00000001', name: '口の動き', family: 'humanoid', views: ['quarter'], duration: 1, loop: true, tracks: [], slotTracks: [{ slot: 'mouth', tags: [{ t: 0, tag: null, pick: 'I' }, { t: 0.5, tag: 'open' }] }], builtin: false }, '');
  const before = store.character!, moves = store.motions, red = psd(fig.width, fig.height, fig.layers.map(repaint));
  await intake.replaceArt(file('子.psd', red));
  const after = store.character!;
  /** 絵の画素と置き場所のほかの全部（絵は id と名前）。 */
  const frame = (c: RigCharacter): string => facts({ ...c, slots: Object.fromEntries(Object.entries(c.slots).map(([k, s]) => [k, [s.active, s.variants.map((v) => [v.id, v.name])]])), loose: c.loose.map((v) => [v.id, v.name]) });
  check('いつもの顔・スキン・重なり順・変形の設定・出している絵が残る。動きは指した名前の絵のまま', facts(after) !== facts(before) && frame(after) === frame(before) && after.face?.turnX === 0.4 && after.skins[0].pick.mouth === after.slots.mouth.variants[2].id && store.motions === moves && after.slots.mouth.variants.some((v) => v.name === 'I'), JSON.stringify(after.face));
  const back = await unpackCharacter(await packCharacter(after, store.template, png, store.motions), png);
  check('保存して開き直しても、差し替えた後と同じ（絵・関節・いつもの顔・スキン・自分の動き）', facts(back.character) === facts(after) && facts(back.motions) === facts(moves));
  store.undo();
  check('元に戻す・やり直す: いつもの顔・スキンごと、前の物・差し替えた物になる', store.character === before && store.motions === moves && (store.redo(), store.character === after) && /^\d+ 枚を差し替え/.test(intake.record.notes[0]));

  // 描き直した所だけの PSD: 前の絵のまま残ったパーツは、取り込み直すと消える
  for (const [name, src] of [['子.psd', '子.psd'], ['口だけ.psd', '子.psd']]) {
    const p = rig();
    await p.intake.openPsd(file('子.psd'));
    const whole = p.store.character!;
    await p.intake.replaceArt(file(name, psd(fig.width, fig.height, fig.layers.filter((l) => l.name === '口').map(repaint))));
    const part = p.store.character!;
    p.reply.template = 'front-sd'; p.reply.ok = false;
    await p.intake.retake();
    check(`描き直した所だけの PSD（${name}）の後に取り込み直す: 残っている前の絵が消えるので、確かめる`, Object.keys(part.slots).length === Object.keys(whole.slots).length && p.intake.record.notes.some((n) => n.startsWith('PSD に無かった')) && (p.intake.record.src as { file: File }).file.name === src && p.confirms.length === 1 && p.store.character === part, `${p.confirms.length} 回`);
  }
}

console.log('--- 書き出した素体の PSD を、描かずに開く・「ガイド」に描いて開く ---');
{
  const NEXT = '絵のあるレイヤーがありません。名前の付いたレイヤー（「頭」「胴体」など）に描いてから、開いてください。「ガイド」に描いた絵は入りません', art = box(200, 200, 80, 80, [200, 60, 60]);
  const t = BUILTIN_TEMPLATES[0], blank = buildTemplatePsd(buildMannequin(t), t), r = rig(), names = sourceFromPsd(buildRigPsd(buildMannequin(t), t), '子').layers.map((l) => l.path[0]);
  await r.intake.openPsd(file('素体.psd', blank));
  await r.intake.openPsd(file('素体.psd', psd(t.width, t.height, [group('頭', []), lay('ガイド', art)])));
  check('次にする事まで言う（キャラクターは入らない・文に書いた名前のレイヤーが、素体の PSD に在る）', r.errors.length === 2 && r.errors.every((e) => e === NEXT) && r.store.character === null && ['頭', '胴体'].every((n) => names.includes(n)), `${r.errors.join(' ｜ ')}`);
  await r.intake.openPsd(file('子.psd'));
  const before = r.store.character;
  await r.intake.openPsd(file('素体.psd', blank));
  check('キャラクターが居る時も同じ文・今のキャラクターはそのまま', r.errors.length === 3 && r.errors[2] === NEXT && r.store.character === before);
  const a = box(100, 20, 60, 60, [200, 60, 60]);
  await r.intake.openParts({ name: '絵 1', width: 300, height: 300, scale: 1, skipped: 0, layers: [{ name: 'メモ', path: [], image: a.image, x: a.x, y: a.y, hidden: false }] });
  check('「分けたパーツから」では、PSD の描き方を言わない', r.errors.length === 4 && r.errors[3] === '絵のあるレイヤーがありません', r.errors[3]);
}

console.log('--- 名前の整った PSD は、今までと同じ ---');
for (const id of ['front-standard', 'quarter-sd', 'beast-side', 'quad-sd']) {
  // 前の版の設定（形から当てない・素体の順・素体は選んだ物）で取り込んだ時と比べる
  const t = BUILTIN_TEMPLATES.find((x) => x.id === id)!, art = buildRigPsd(buildMannequin(t), t), old = buildCharacter(sourceFromPsd(art, '子'), t, { splitLimbs: true, fillHidden: false, joints: 'auto' });
  const r = rig();
  r.store.setTemplate(id);
  await r.intake.openPsd(file('子.psd', art));
  const c = r.store.character!;
  check(`${t.name}: 絵に合わせて選ばせても、素体・割り当て・関節・重なり・知らせが同じ`, facts({ ...c, deform: null }) === facts({ ...old.character, deform: null }) && r.intake.record.notes.join() === old.notes.join() && notice(r) === null && r.toasts.length === 0 && r.errors.length === 0, r.intake.record.notes.join(' / '));
}
{
  // 実物（絵を色ごとに分けた 26 枚。部位には分かれていない）
  const art = new Uint8Array(readFileSync(new URL('./fixtures/layers/lea-layers.psd', import.meta.url))), old = buildCharacter(sourceFromPsd(art, '子'), BUILTIN_TEMPLATES.find((t) => t.id === 'front-standard')!, { splitLimbs: true, fillHidden: false, joints: 'auto' });
  const r = rig();
  r.store.setTemplate('front-standard');
  await r.intake.openPsd(file('子.psd', art));
  const c = r.store.character!;
  check('部位に分かれていない実物の PSD: 前と同じく全部が未割り当て・知らせも同じ・素体は替えない', c.loose.length === 25 && facts({ ...c, deform: null }) === facts({ ...old.character, deform: null }) && r.intake.record.notes.join() === old.notes.join() && notice(r) === null && r.toasts.length === 0 && r.errors.length === 0, r.intake.record.notes.join('・'));
  await r.intake.retake();
  const { ranks, templates, now } = r.asked[0], { top } = templateChoices(ranks, templates, now);
  check('部位に分かれていない実物の PSD: どの素体にも当たらない（0 点）ので、選び直す窓で「いちばん合う」と言わない', top.length === 3 && top.every((e) => !e.best) && ranks.every((e) => e.score === 0), ranks.map((e) => e.score).join());
}

console.log(`\n${passes} 件 PASS・${failures} 件 FAIL`);
if (failures) process.exit(1);
