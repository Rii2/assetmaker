// Run with: node --experimental-strip-types --no-warnings tests/pro-mouth.test.ts
// 口の形と絵の選び方（docs/assetmaker/pro-contract.md §1.1・§1.3）の試験: 名前 → 形・指し方 → 絵・自分のパーツの絵の行・まばたき・口パクの動き・色違いの写し。
// 新しい項目の無いデータが今と同じ事は、変更前のコードの写しとの総当たりと、変更前のコード（da43968）で計算した目印（sha256 の頭 10 字）の両方で確かめる。
// 組み込みの動きや素体の人形をわざと変えた時は、FAIL の行の後ろに出る新しい目印へ書き換える（素体や動きを足すだけなら変わらない）。
import { createHash } from 'node:crypto';
import { sampleAnimation, validateAnimation } from '../src/rig/anim.ts';
import { bakeFrames, breathAndBlink, createAuto } from '../src/rig/auto.ts';
import { addCustomSlot, addVariant, applySkin, cleanName, emptyCharacter, setActive } from '../src/rig/character.ts';
import { activeAttachment, copyTail, isSlotKey, mouthName, pickAttachment, pickHolds, slotKey, slotPoseOf, variantTag, wornAlts } from '../src/rig/family.ts';
import { JAW_OPEN_DEG, JAW_OPEN_TY, lipSyncMotion, mouthReadiness, mouthShapes, mouthStretch } from '../src/rig/lipsync.ts';
import { buildMannequin } from '../src/rig/mannequin.ts';
import { newMotion } from '../src/rig/motion-edit.ts';
import { PRESET_ANIMATIONS, animationsFor } from '../src/rig/presets/index.ts';
import { renderFrame } from '../src/rig/raster.ts';
import { copyName, makeColorSkins } from '../src/rig/recolor.ts';
import { solve, solveStill } from '../src/rig/skeleton.ts';
import { BUILTIN_TEMPLATES } from '../src/rig/templates.ts';
import { HUMANOID_SLOTS, MOUTH_SHAPES, RIG_NAME_MAX, VARIANT_TAG_WORDS } from '../src/rig/types.ts';
import type { Attachment, FramePose, MouthKey, MouthShape, RigAnimation, RigCharacter, SlotContent, SlotPose, SlotWant, SolvedPose, VariantTag } from '../src/rig/types.ts';
import type { RGBAImage } from '../src/core/types.ts';
import { removePresetHands } from './without-hands.ts';

removePresetHands(); // 目印は、手の形を足す前に取った値（手の形は rig-hands.test.ts で見る）

let passes = 0;
let failures = 0;
function check(name: string, ok: boolean, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
  if (ok) passes++; else failures++;
}
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
const hash = (s: string | Uint8ClampedArray): string => createHash('sha256').update(s).digest('hex').slice(0, 10);
/** 1/1,000,000 に丸めた JSON の目印。 */
const near = (v: unknown): string => hash(JSON.stringify(v, (_k, x: unknown) => (typeof x === 'number' ? Math.round(x * 1e6) / 1e6 || 0 : x)));
/** JSON そのままの目印（1 バイトも変わらない）。 */
const raw = (v: unknown): string => hash(JSON.stringify(v));
const T = BUILTIN_TEMPLATES[0];
const solid = (w: number, h: number, rgba: readonly number[]): RGBAImage => {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < data.length; i += 4) data.set(rgba, i);
  return { data, width: w, height: h };
};
const PX = solid(2, 2, [0, 0, 0, 255]);
/** 「|」で区切った名前の絵が入ったスロット。絵の id は v0・v1…。 */
const content = (names: string, active = 0): SlotContent => ({ variants: names.split('|').map((name, i): Attachment => ({ id: `v${i}`, name, image: PX, x: 0, y: 0 })), active });
/** 出る絵の名前（出なければ null）。 */
const got = (names: string, want: SlotWant | null | undefined, o: { slot?: string; active?: number; owned?: readonly string[] } = {}): string | null =>
  pickAttachment(o.slot ?? 'mouth', content(names, o.active ?? 0), want, o.owned)?.name ?? null;
/** 口や目に、名前だけ違う絵を入れたキャラクター。 */
const withArts = (arts: Readonly<Record<string, string>>, c: RigCharacter = emptyCharacter(T, '口', 100, 100)): RigCharacter =>
  Object.entries(arts).reduce((x, [slot, names]) => names.split('|').reduce((y, n) => addVariant(y, slot, n, PX, 0, 0), x), c);
const poseOf = (slots: Record<string, SlotPose>): FramePose => ({ bones: {}, slots });
const shownIn = (s: SolvedPose, slot: string): string | null => s.items.find((i) => i.slot === slot)?.attachment.name ?? null;

// ---- 名前 → 口の形 ----
{
  const table: [string, MouthShape | null, boolean][] = [
    ['あ', 'a', false], ['ア', 'a', false], ['ぁ', 'a', false], ['a', 'a', false], ['A', 'a', false], ['Ａ', 'a', false], ['aa', 'a', false], ['Ah', 'a', false], ['ｱ', 'a', false],
    ['い', 'i', false], ['イ', 'i', false], ['i', 'i', false], ['Ｉ', 'i', false], ['ih', 'i', false],
    ['う', 'u', false], ['ウ', 'u', false], ['U', 'u', false], ['ou', 'u', false],
    ['え', 'e', false], ['エ', 'e', false], ['e', 'e', false], ['ee', 'e', false], ['eh', 'e', false],
    ['お', 'o', false], ['オ', 'o', false], ['O', 'o', false], ['oh', 'o', false],
    ['ん', 'n', false], ['ン', 'n', false], ['n', 'n', false], ['M', 'n', false], ['mbp', 'n', false], ['rest', 'n', false], ['sil', 'n', false],
    ['閉じ', 'n', false], ['口_閉じ', 'n', false], ['とじ', 'n', false], ['closed', 'n', false], ['閉じ目', 'n', false], ['a 閉じ', 'n', false],
    ['口_あ', 'a', false], ['口-い', 'i', false], ['口/う', 'u', false], ['口 え', 'e', false], ['口　お', 'o', false], ['口（あ）', 'a', false], ['口(い)', 'i', false], ['口・う', 'u', false], ['口、え', 'e', false],
    ['口あ', 'a', false], ['口のあ', 'a', false], ['あの口', 'a', false], ['あ口', 'a', false], ['mouth_A', 'a', false], ['Mouth-i', 'i', false], ['mouthU', 'u', false], ['kuchi e', 'e', false], ['口_mouth_o', 'o', false],
    ['あ 緑', 'a', false], ['い 赤→緑', 'i', false], ['う（開き） 青', 'u', false], ['あ 2', 'a', false],
    ['い（小）', 'i', true], ['い 小', 'i', true], ['う_半分', 'u', true], ['あ 半', 'a', true], ['え・半開き', 'e', true], ['お/中', 'o', true], ['a half', 'a', true], ['A_Small', 'a', true], ['o-mid', 'o', true], ['閉じ 小', 'n', true],
    ['半開き', null, true], ['半分', null, true], ['小', null, true], ['開き（小）', null, true], ['開き 半分', null, true],
    ['基本', null, false], ['開き', null, false], ['open', null, false], ['笑顔', null, false], ['にっこり', null, false], ['口', null, false], ['mouth', null, false], ['', null, false], ['  ', null, false], ['（）', null, false],
    ['あい', null, false], ['あー', null, false], ['いー', null, false], ['もの', null, false], ['小さい', null, false], ['中央', null, false], ['基本 あ', null, false], ['緑 い', null, false], ['small talk', null, true], ['ink', null, false],
    // 頭の字や中の字が形の語と同じだけの名前（語がまるごと同じ時だけ読む）
    ['あご', null, false], ['いか口', null, false], ['mouth_open', null, false], ['口（笑い）', null, false], ['Oh!', null, false], ['a 2', 'a', false],
  ];
  const wrongOf = (list: readonly [string, MouthShape | null, boolean][]): string => list.filter(([name, shape, half]) => { const m = mouthName(name); return m.shape !== shape || m.half !== half; }).map(([n]) => `「${n}」→ ${JSON.stringify(mouthName(n))}`).join(' ');
  check(`mouthName: 名前 ${table.length} 通りの形と「半分」`, wrongOf(table) === '', wrongOf(table));
  // ほかの道具の付け方（. : [ ] 【 】 の区切り・後ろの番号・閉・shut）
  const more: [string, MouthShape | null, boolean][] = [
    ['mouth.a', 'a', false], ['Mouth.I', 'i', false], ['口:あ', 'a', false], ['口：あ', 'a', false], ['口[あ]', 'a', false], ['口［い］', 'i', false], ['口【う】', 'u', false], ['【え】', 'e', false], ['口．お', 'o', false], ['mouth.a.png', 'a', false], ['口:あ 緑', 'a', false],
    ['あ1', 'a', false], ['い２', 'i', false], ['口あ1', 'a', false], ['口_う10', 'u', false], ['a1', 'a', false], ['ee2', 'e', false], ['n3', 'n', false], ['mouth.a1', 'a', false], ['口[お2]', 'o', false],
    ['閉', 'n', false], ['口閉', 'n', false], ['口_閉', 'n', false], ['口:閉', 'n', false], ['shut', 'n', false], ['Mouth_Shut', 'n', false], ['閉2', 'n', false],
    ['口:う（小）', 'u', true], ['mouth.o.half', 'o', true], ['お1 小', 'o', true], ['口【い・半】', 'i', true],
    // 読まない物: 最初の語が形の語でない・番号が後ろに付いただけでない
    ['viseme_aa', null, false], ['viseme.aa', null, false], ['1', null, false], ['口1', null, false], ['口:1', null, false], ['1.あ', null, false], ['a1b', null, false], ['あ1い', null, false], ['1あ', null, false], ['あい1', null, false], ['ink1', null, false],
    ['基本.あ', null, false], ['基本1', null, false], ['口.笑い', null, false], ['閉鎖', null, false], ['shutter', null, false], ['mouth.half', null, false], ['.:[]【】', null, false],
  ];
  check(`mouthName: 記号と番号の付いた名前 ${more.length} 通り`, wrongOf(more) === '', wrongOf(more));
  // 記号や番号・閉・shut が入っていても、前から形が読めていた名前（と、読み足しても形が読めない名前）は、変更前（9ad1667）の結果のまま
  const kept: [string, MouthShape | null, boolean][] = [
    ['い [half]', 'i', false], ['え 【半】', 'e', false], ['あ 1.5', 'a', false], ['a 2.half', 'a', false], ['お（小:中）', 'o', false], ['う（半.分）', 'u', false], ['閉じ.小', 'n', false], ['閉じ[半]', 'n', false], ['閉じ1', 'n', false], ['closed:half', 'n', false], ['とじ1 小', 'n', true], ['Blink.2', 'n', false],
    ['あ 閉', 'a', false], ['い shut', 'i', false], ['う_閉 小', 'u', true], ['ん 1', 'n', false], ['あ [2] 小', 'a', true], ['mouth_a 【half】', 'a', false], ['口/お/1', 'o', false], ['え・[小]', 'e', false], ['半開き.a', null, false], ['小 [あ]', null, true], ['半分：い', null, false], ['基本 [小]', null, false], ['笑い.半', null, false],
  ];
  check(`mouthName: 前から読めていた名前 ${kept.length} 通りは、変更前の結果のまま`, wrongOf(kept) === '', wrongOf(kept));
  check('mouthName: 何度聞いても同じ・返した物は書き換えられない', mouthName('い（小）') === mouthName('い（小）') && Object.isFrozen(mouthName('い')) && Object.isFrozen(mouthName('基本')));
  // 覚える数を超えて別の名前を聞いても、答えは変わらない
  for (let i = 0; i < 9000; i++) { mouthName(`名前 ${i}`); variantTag(`名前 ${i}`); }
  check('mouthName・variantTag: たくさんの名前の後でも同じ答え', table.every(([name, shape, half]) => mouthName(name).shape === shape && mouthName(name).half === half) && variantTag('開き') === 'open' && variantTag('閉じ目') === 'closed' && variantTag('基本') === null);
}

// ---- 前からの関数は同じ（変更前のコードの写しと、総当たりで比べる）----
const oldFold = (s: string): string => s.normalize('NFKC').toLowerCase().replace(/\s+/g, '');
function oldTag(name: string): VariantTag | null {
  const n = oldFold(name);
  if (!n) return null;
  const hit = (tag: VariantTag): boolean => VARIANT_TAG_WORDS[tag].some((w) => { const fw = oldFold(w); return fw.length === 1 ? n === fw : n.includes(fw); });
  return hit('closed') ? 'closed' : hit('open') ? 'open' : null;
}
function oldActive(c: SlotContent | undefined, tag?: VariantTag | null, owned?: readonly string[]): Attachment | null {
  if (!c || c.active === -1) return null;
  if (tag) {
    const hits = c.variants.filter((v) => oldTag(v.name) === tag);
    const mine = owned && owned.length > 0 ? hits.find((v) => owned.includes(v.id)) : undefined;
    const hit = mine ?? hits[0];
    if (hit) return hit;
  }
  return c.variants[c.active] ?? null;
}
/** 名前の並び（0〜most 枚・同じ名前は 1 回だけ）を全部。 */
function* lists(names: readonly string[], most: number, head: readonly string[] = []): Generator<readonly string[]> {
  if (head.length) yield head;
  if (head.length < most) for (const n of names) if (!head.includes(n)) yield* lists(names, most, [...head, n]);
}
{
  const parts = ['', '口', '口_', '目 ', 'あ', 'い', '開き', '開け', '閉じ', 'とじ', 'OPEN', 'Close', 'ｏｐｅｎ', 'blink', '基本', ' 緑', '（小）', '半', '\u3000', '閉', 'shut', '.', '：', '【', '1'];
  let n = 0; const wrong: string[] = [];
  for (const a of parts) for (const b of parts) for (const c of parts) { n++; if (variantTag(a + b + c) !== oldTag(a + b + c)) wrong.push(a + b + c); }
  check(`variantTag: 前と同じ（${n} 通り）`, wrong.length === 0, wrong.slice(0, 5).join(' '));
}
{
  // 変更前のコードの写し（語の表は、足した 閉・shut を除いた物）との総当たり
  const words: Readonly<Record<string, readonly string[]>> = { a: ['a', 'aa', 'ah', 'あ', 'ア', 'ぁ'], i: ['i', 'ih', 'い', 'イ'], u: ['u', 'ou', 'う', 'ウ'], e: ['e', 'ee', 'eh', 'え', 'エ'], o: ['o', 'oh', 'お', 'オ'], n: ['n', 'm', 'mbp', 'rest', 'sil', 'ん', 'ン'] };
  const halves = ['半', '半分', '半開き', '中', '小', 'half', 'small', 'mid'];
  const old = (name: string): { shape: string | null; half: boolean } => {
    const w = name.normalize('NFKC').toLowerCase().split(/[\s_\-/()・、]+/).map((x) => x.replace(/^(?:口|mouth|kuchi|の)+/, '').replace(/(?:口|mouth|kuchi|の)+$/, '')).filter((x) => x !== '');
    return { shape: oldTag(name) === 'closed' ? 'n' : Object.keys(words).find((k) => words[k].includes(w[0])) ?? null, half: w.some((x) => halves.includes(x)) };
  };
  const heads = ['', '口', 'mouth', '口の', 'あ', 'I', 'う', 'え', 'お', 'ん', 'あ1', 'a2', '閉', 'shut', '閉じ', '開き', '基本', '小', '1']; const cuts = ['', ' ', '_', '.', '：', '[', '】', '（'];
  let n = 0; let readable = 0; let fresh = 0; const wrong: string[] = [];
  for (const a of heads) for (const p of cuts) for (const b of heads) for (const q of cuts) for (const c of ['', '小', 'half', '2', 'い']) {
    const name = a + p + b + q + c; const x = old(name); const y = mouthName(name); n++;
    if (x.shape) readable++; else if (y.shape) fresh++;
    if ((x.shape || !y.shape) && !same(x, { shape: y.shape, half: y.half })) wrong.push(name);
  }
  check(`mouthName: 前に形が読めた名前と、今も読めない名前の結果は 1 つも変わらない（${n} 通り・前に読めた ${readable}・新しく読めた ${fresh}）`, wrong.length === 0 && readable > 10000 && fresh > 10000, wrong.slice(0, 5).join(' / '));
}
const TAG_CHOICES: readonly (VariantTag | null | undefined)[] = [undefined, null, 'closed', 'open'];
{
  const names = ['基本', '閉じ', '開き', 'あ', 'い', '口_あ', 'ん', '半開き', '閉じ 緑', '開き 緑', 'う（小）'];
  let n = 0; let tagN = 0; const wrong: string[] = []; const wrongTag: string[] = [];
  for (const list of lists(names, 3)) for (let active = -1; active <= list.length; active++) {
    const c = content(list.join('|'), active);
    const owns: (readonly string[] | undefined)[] = [undefined, [], ['v0'], ['v1'], ['v2', 'v1'], ['ほか']];
    for (const owned of owns) for (const tag of TAG_CHOICES) {
      n++;
      const want = oldActive(c, tag, owned);
      if (activeAttachment(c, tag, owned) !== want) wrong.push(`${list.join('|')} ${active} ${String(tag)}`);
      // 印だけの指し方は、口の外ではいつも前と同じ。口でも、その印の絵が在るか、代わりになる形の絵が無ければ同じ
      tagN++;
      const spare = !!tag && active !== -1 && !list.some((x) => oldTag(x) === tag) && list.some((x) => { const s = mouthName(x).shape; return tag === 'closed' ? s === 'n' : s !== null && s !== 'n'; });
      if (pickAttachment('eyeL', c, tag === undefined ? {} : { tag }, owned) !== want || (!spare && pickAttachment('mouth', c, tag === undefined ? null : { tag }, owned) !== want)) wrongTag.push(`${list.join('|')} ${active} ${String(tag)}`);
    }
  }
  check(`activeAttachment: 前と同じ（${n} 通り）`, wrong.length === 0, wrong.slice(0, 5).join(' / '));
  check(`pickAttachment: 印だけなら前と同じ（${tagN} 通り。口で、その印の絵が無く形の絵が在る時だけ別）`, wrongTag.length === 0, wrongTag.slice(0, 5).join(' / '));
  check('activeAttachment・pickAttachment: 中身が無い・出さない（-1）は null', activeAttachment(undefined, 'open') === null && pickAttachment('mouth', undefined, { tag: 'open', shape: 'a', pick: 'あ' }) === null
    && got('あ|閉じ', { shape: 'a', pick: 'あ' }, { active: -1 }) === null);
}

// ---- 指し方 → 絵（契約 §1.1 を別の書き方で書き下した物と、総当たりで比べる）----
const FALL: Readonly<Record<MouthShape, string>> = { a: 'aoe', i: 'iea', u: 'uoa', e: 'eai', o: 'oua', n: 'n' };
/** 名指しの名前に当たる絵（無ければ undefined）。 */
function byName(c: SlotContent, pick: string, owned?: readonly string[]): Attachment | undefined {
  const vs = c.variants;
  const base = vs.find((v) => v.name === pick) ?? vs.find((v) => oldFold(v.name) === oldFold(pick));
  const name = base?.name ?? pick;
  // 写しが何枚も当たれば、読み（印・形・半分）が元と同じ物 → 名前の短い物
  const read = (n: string): string => `${oldTag(n)} ${mouthName(n).shape} ${mouthName(n).half}`;
  /** 絵 v の名前の、name より後ろ（空白か（ で始まる。同じ名前なら空）。40 字に収まらない写しは、name の後ろの方が切ってある。 */
  const tail = (v: Attachment): string | undefined => {
    if (v.name.startsWith(name)) return /^(?:$|[ （])/.test(v.name.slice(name.length)) ? v.name.slice(name.length) : undefined;
    for (let k = name.length - 1; k > 0; k--) { const t = v.name.slice(k); if (v.name.startsWith(name.slice(0, k)) && /^[ （]/.test(t) && name.length + t.length > 40) return t; }
    return undefined;
  };
  // 色違いを着ている時（owned がある時）は、今の絵も「元の名前（開き・閉じ） 色」の形の写しなら数える。印・場所・大きさは元と同じ（名前の切ってある写しも、そこまで見る）
  const now = owned ? vs[c.active] : undefined;
  const place = (v: Attachment): string => [v.x, v.y, v.image.width, v.image.height].join();
  const dyed = (v: Attachment, t: string): boolean => ['', '（開き）', '（閉じ）'].some((m) => t.startsWith(`${m} `) && !/^\d+ /.test(t.slice(m.length + 1))) && oldTag(v.name) === oldTag(name) && (!base || place(v) === place(base));
  const copy = vs.filter((v) => {
    const t = tail(v); const mine = !!owned && owned.includes(v.id);
    if (t === undefined || !(mine || v === now)) return false;
    if (vs.some((o) => /^ \d+$/.test(o.name.slice(name.length)) && o.name.startsWith(name) && t.startsWith(`${o.name.slice(name.length)} `))) return false; // 番号の付いた別の絵の写し
    return (mine && v.name.startsWith(name)) || dyed(v, t);
  });
  return copy.sort((a, b) => Number(read(b.name) === read(name)) - Number(read(a.name) === read(name)) || a.name.length - b.name.length)[0] ?? base;
}
function byContract(slotId: string, c: SlotContent | undefined, want: SlotWant | null | undefined, owned?: readonly string[]): Attachment | null {
  if (!c || c.active === -1) return null;
  const vs = c.variants;
  const mine = (v: Attachment): boolean => !!owned && owned.includes(v.id);
  /** 条件に合う物。着ている色の写しが先・あとは並びの順。 */
  const one = (f: (v: Attachment) => boolean): Attachment | undefined => vs.filter(f).sort((a, b) => Number(mine(b)) - Number(mine(a)))[0];
  if (want?.pick === null) return null;
  const named = want?.pick ? byName(c, want.pick, owned) : undefined;
  if (named) return named;
  const small = (want?.level ?? 1) < 0.5;
  /** letters の順に、その形の絵。小さい口の時は「半分」が先。 */
  const byShape = (letters: string): Attachment | undefined => {
    for (const s of letters) for (const half of [small, !small]) { const v = one((x) => mouthName(x.name).shape === s && mouthName(x.name).half === half); if (v) return v; }
    return undefined;
  };
  if (slotId === 'mouth' && want?.shape) {
    const v = byShape(FALL[want.shape]);
    if (v) return v;
    if (want.shape !== 'n') {
      const half = small || 'iu'.includes(want.shape);
      const open = one((x) => oldTag(x.name) === 'open' && mouthName(x.name).half === half) ?? one((x) => oldTag(x.name) === 'open');
      if (open) return open;
    }
  }
  if (want?.tag) {
    const v = one((x) => oldTag(x.name) === want.tag) ?? (slotId === 'mouth' ? byShape(want.tag === 'closed' ? 'n' : 'aoeiu') : undefined);
    if (v) return v;
  }
  return vs[c.active] ?? null;
}
{
  const LONG = 'ながいなまえ'.repeat(6) + '笑い目４'; // 40 字
  const names = ['基本', '閉じ', '開き', '半開き', 'あ', '口_い', 'う', 'う（小）', 'え', 'お', 'ん', 'あ 緑', '開き 緑', '笑い', 'あ（小） 緑', 'あ（開き） 緑', '笑い 2', '笑い 2 緑', LONG, `${LONG.slice(0, 38)} 緑`];
  const wants: SlotWant[] = [];
  for (const tag of TAG_CHOICES) for (const shape of [undefined, ...MOUTH_SHAPES]) for (const level of [undefined, 1, 0.5, 0.49, 0]) wants.push({ ...(tag !== undefined ? { tag } : {}), ...(shape ? { shape } : {}), ...(level !== undefined ? { level } : {}) });
  for (const pick of ['あ', '笑い', '無い名前', '', null, '笑い 2', LONG]) for (const w of [{}, { tag: 'closed' }, { tag: 'open', shape: 'i', level: 0.2 }, { shape: 'n' }] as SlotWant[]) wants.push({ ...w, pick });
  let n = 0; const wrong: string[] = [];
  const tryOne = (list: readonly string[], owned: readonly string[] | undefined): void => {
    const c = content(list.join('|'), list.length - 1);
    for (const w of wants) for (const slot of ['mouth', 'eyeL']) {
      n++;
      const a = pickAttachment(slot, c, w, owned); const b = byContract(slot, c, w, owned);
      if (a !== b) wrong.push(`${slot} ${list.join('|')} ${JSON.stringify(w)} ${owned?.join() ?? ''} → ${a?.name}（決まりでは ${b?.name}）`);
    }
  };
  for (const list of lists(names, 2)) for (const owned of [undefined, ['v0']]) tryOne(list, owned);
  // 長い並びは、決まった乱数で選んだ物だけ
  let seed = 7; const rnd = (k: number): number => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return (seed >>> 8) % k; };
  for (let q = 0; q < 300; q++) {
    const rest = [...names]; const list: string[] = [];
    for (let k = 3 + rnd(8); k > 0; k--) list.push(...rest.splice(rnd(rest.length), 1));
    tryOne(list, q % 3 === 0 ? undefined : list.map((_, i) => `v${i}`).filter(() => rnd(3) === 0));
  }
  check(`pickAttachment: 契約の決まりを書き下した物と同じ（${n} 通り）`, wrong.length === 0, wrong.slice(0, 3).join(' / '));
  // 名指しが効いているか（まばたきを止める印）は、出る絵と同じ決まり: 名前の当たらない絵（★）を今の絵にすると、効いていれば★は出ない・効いていなければ★が出る。
  // 今の絵も写しに数える時（色違いを着ている時）は、名前に当たる絵が在るかどうかと同じ
  let held = 0; let m = 0; const off: string[] = [];
  for (const list of lists(names, 3)) if (list.length > 1) for (const owned of [undefined, ['v0'], ['v1', 'v2']]) for (const pick of ['あ', '笑い', '開き', '無い名前', '', LONG]) {
    const c = content([...list, '★'].join('|'), list.length); const on = pickHolds(c, { pick }, owned); m++; if (on) held++;
    if (on !== (pickAttachment('mouth', c, { pick }, owned)?.name !== '★')) off.push(`${list.join('|')} ${pick} ${owned?.join() ?? ''}`);
    for (const active of [0, 1]) { const x = { ...c, active }; if (pickHolds(x, { pick }, owned) !== (pick !== '' && !!byName(x, pick, owned))) off.push(`${list.join('|')} 今 ${active} ${pick} ${owned?.join() ?? ''}`); }
  }
  check(`pickHolds: 出る絵と同じ決まり（${m} 通り・うち効いている物 ${held}）`, off.length === 0 && held > 0 && held < m, off.slice(0, 3).join(' / '));
}
{
  const FIVE = '基本|閉じ|あ|い|う|え|お';
  check('口の形: 同じ形の絵が出る', MOUTH_SHAPES.map((shape) => got(FIVE, { tag: shape === 'n' ? 'closed' : 'open', shape })).join() === 'あ,い,う,え,お,閉じ', MOUTH_SHAPES.map((shape) => got(FIVE, { shape })).join());
  check('口の形: 無い形は近い形へ（a→o→e・i→e→a・u→o→a・e→a→i・o→u→a）', got('基本|え|お', { shape: 'a' }) === 'お' && got('基本|え', { shape: 'a' }) === 'え' && got('基本|あ|え', { shape: 'i' }) === 'え' && got('基本|あ', { shape: 'i' }) === 'あ'
    && got('基本|あ|お', { shape: 'u' }) === 'お' && got('基本|い|あ', { shape: 'e' }) === 'あ' && got('基本|い', { shape: 'e' }) === 'い' && got('基本|あ|う', { shape: 'o' }) === 'う');
  check('口の形: 近い形も無ければ「開き」。i・u と小さい口は「半開き」が先', got('基本|開き|半開き', { shape: 'a' }) === '開き' && got('基本|開き|半開き', { shape: 'i' }) === '半開き' && got('基本|開き|半開き', { shape: 'u' }) === '半開き'
    && got('基本|開き|半開き', { shape: 'o', level: 0.3 }) === '半開き' && got('基本|半開き', { shape: 'a' }) === '半開き' && got('基本|開き', { shape: 'u' }) === '開き' && got('基本|い|開き', { shape: 'a' }) === '開き');
  check('口の形: 何も無ければ印、それも無ければ今の絵', got('基本', { tag: 'open', shape: 'a' }) === '基本' && got('基本|閉じ', { tag: 'closed', shape: 'n' }) === '閉じ');
  check('開き具合: 0.5 より小さい時だけ「小」の絵が先', got('基本|う|う（小）', { shape: 'u', level: 0.49 }) === 'う（小）' && got('基本|う（小）|う', { shape: 'u', level: 0.5 }) === 'う' && got('基本|う（小）|う', { shape: 'u' }) === 'う' && got('基本|う（小）', { shape: 'u', level: 1 }) === 'う（小）' && got('基本|う', { shape: 'u', level: 0 }) === 'う');
  check('「ん」は開いた口へ落ちない', got('基本|あ|開き', { shape: 'n' }) === '基本' && got('基本|あ|ん', { shape: 'n' }) === 'ん' && got('基本|あ|閉じ', { shape: 'n', level: 0 }) === '閉じ');
  check('印だけの口パク: 「開き」が無ければ母音の絵・「閉じ」が無ければ「ん」の絵', got('基本|い|お', { tag: 'open' }) === 'お' && got('基本|う|い', { tag: 'open' }) === 'い' && got('基本|い|口_あ', { tag: 'open' }) === '口_あ' && got('基本|い|ん', { tag: 'closed' }) === 'ん' && got('基本|い', { tag: 'closed' }) === '基本');
  check('口の外では、形は見ない', got('基本|あ|閉じ', { shape: 'a' }, { slot: 'eyeL' }) === '基本' && got('基本|い', { tag: 'open', shape: 'i' }, { slot: 'eyeL' }) === '基本' && got('基本|ん', { tag: 'closed' }, { slot: 'eyeL' }) === '基本' && got('基本|笑い', { pick: '笑い' }, { slot: 'eyeL' }) === '笑い');
  check('名指し: 形や印より強い・全角半角と大小と空白はそろえて比べる', got('基本|あ|にっこり', { tag: 'open', shape: 'a', pick: 'にっこり' }) === 'にっこり' && got('基本|Smile 1', { pick: 'ｓｍｉｌｅ１' }) === 'Smile 1' && got('smile|Smile', { pick: 'Smile' }) === 'Smile');
  check('名指し: 無い名前・空の名前は、印や今の絵へ落ちる・null は何も出さない', got('基本|閉じ', { tag: 'closed', pick: '無い' }) === '閉じ' && got('基本', { pick: '無い' }) === '基本' && got('基本', { pick: '' }) === '基本' && got('基本|閉じ', { tag: 'closed', pick: null }) === null);
  // 色違いのスキン: v3・v4… が着ている色の写し
  check('色違い: 形・印・名指しのどれも、着ている色の写しが先', got('あ|い|笑い|あ（開き） 緑|い 緑|笑い 緑', { shape: 'i' }, { owned: ['v3', 'v4', 'v5'] }) === 'い 緑' && got('あ|い|笑い|あ（開き） 緑|い 緑|笑い 緑', { shape: 'a' }, { owned: ['v3', 'v4', 'v5'] }) === 'あ（開き） 緑'
    && got('あ|い|笑い|あ（開き） 緑|い 緑|笑い 緑', { tag: 'open' }, { owned: ['v3'] }) === 'あ（開き） 緑' && got('あ|い|笑い|あ（開き） 緑|い 緑|笑い 緑', { pick: 'あ' }, { owned: ['v3', 'v4', 'v5'] }) === 'あ（開き） 緑' && got('あ|い|笑い|あ（開き） 緑|い 緑|笑い 緑', { pick: '笑い' }, { owned: ['v3', 'v4', 'v5'] }) === '笑い 緑');
  check('色違い: 名前の頭が同じだけの別の絵は、写しと見なさない・写しが無ければ元の絵', got('笑い|笑い泣き 緑', { pick: '笑い' }, { owned: ['v1'] }) === '笑い' && got('笑い|泣き 緑', { pick: '笑い' }, { owned: ['v1'] }) === '笑い' && got('基本|あ|い|い 緑', { shape: 'a' }, { owned: ['v3'] }) === 'あ');
  check('色違い: 「あ」と「あ（小）」の写しを取り違えない', got('あ|あ（小）|あ（小） 緑|あ（開き） 緑', { pick: 'あ' }, { owned: ['v2', 'v3'] }) === 'あ（開き） 緑' && got('あ|あ（小）|あ（小） 緑|あ（開き） 緑', { pick: 'あ（小）' }, { owned: ['v2', 'v3'] }) === 'あ（小） 緑' && got('う|う 小|う 小 緑|う 緑', { pick: 'う' }, { owned: ['v2', 'v3'] }) === 'う 緑');
  // 色違いのスキンの今の絵（Skin.pick。印や形で選ばれる絵でなければ Skin.alts に無い）も、着ている色の写し
  check('色違い: 今の絵も着ている色の写しに数える（owned が空でも）・着ていなければ（owned が無ければ）数えない', got('基本|閉じ|基本 緑|閉じ 緑', { pick: '基本' }, { active: 2, owned: ['v3'] }) === '基本 緑' && got('基本|基本 緑', { pick: '基本' }, { active: 1, owned: [] }) === '基本 緑'
    && got('基本|基本 緑', { pick: '基本' }, { active: 1 }) === '基本' && got('基本|基本 緑|基本 赤', { pick: '基本' }, { active: 0, owned: [] }) === '基本' && got('基本|笑い|基本 緑', { pick: '笑い' }, { active: 2, owned: [] }) === '笑い');
  check('色違い: 今の絵が別の絵の写しなら数えない（番号・かっこ・印の違い）', got('基本|基本 2|基本 2 緑', { pick: '基本' }, { active: 2, owned: [] }) === '基本' && got('基本|基本 2|基本 2 緑', { pick: '基本 2' }, { active: 2, owned: [] }) === '基本 2 緑' && got('服|服（冬）|服（冬） 緑', { pick: '服' }, { active: 2, owned: [] }) === '服'
    && got('目|目 閉じ|目 閉じ 緑', { pick: '目' }, { active: 2, owned: [], slot: 'eyeL' }) === '目' && got('あ|あ（開き） 緑', { pick: 'あ' }, { active: 1, owned: [] }) === 'あ（開き） 緑');
  {
    const two = content('前髪|前髪 ロング 緑', 1); const wide = { ...two, variants: [two.variants[0], { ...two.variants[1], image: solid(2, 5, [0, 0, 0, 255]) }] }; const low = { ...two, variants: [two.variants[0], { ...two.variants[1], y: 3 }] };
    check('色違い: 置き場所か大きさの違う絵は、写しに数えない・元の絵が無ければ名前だけで数える', pickAttachment('hairFront', wide, { pick: '前髪' }, [])?.name === '前髪' && pickAttachment('hairFront', low, { pick: '前髪' }, [])?.name === '前髪' && got('ほか|基本 緑', { pick: '基本' }, { active: 1, owned: [] }) === '基本 緑'
      && pickHolds(content('ほか|基本 緑', 1), { pick: '基本' }, []) && !pickHolds(content('ほか|基本 緑', 1), { pick: '基本' }) && !pickHolds(content('ほか|基本 緑', 0), { pick: '基本' }, []));
  }
  check('色違い: 番号の付いた別の絵が在れば、その写しと取り違えない（在れば「笑い 2 緑」は「笑い 2」の写し）', got('笑い|笑い 2|笑い 2 緑', { pick: '笑い' }, { owned: ['v2'] }) === '笑い' && got('笑い|笑い 2|笑い 2 緑', { pick: '笑い 2' }, { owned: ['v2'] }) === '笑い 2 緑'
    && got('笑い|笑い 2|笑い 2 緑|笑い 緑', { pick: '笑い' }, { owned: ['v2', 'v3'] }) === '笑い 緑' && got('笑い|笑い 2 番目の色', { pick: '笑い' }, { owned: ['v1'] }) === '笑い 2 番目の色');
  {
    // 名前が 40 字の上限に当たる写しは、元の名前の後ろの方が切ってある
    const long = 'ながい名前'.repeat(8); const cut = `${long.slice(0, 38)} 緑`; const two = content(`${long}|${cut}`); const moved = { ...two, variants: [two.variants[0], { ...two.variants[1], x: 9 }] };
    check('色違い: 名前の側を詰めた写しも、元の名前で見つかる（着ている一覧でも・今の絵でも）', got(`${long}|${cut}`, { pick: long }, { owned: ['v1'] }) === cut && got(`${long}|${cut}`, { pick: long }, { active: 1, owned: [] }) === cut && got(`${long}|${cut}`, { pick: long }) === long
      && pickAttachment('mouth', moved, { pick: long }, ['v1'])?.name === long && got('ながい名前|ながい 緑', { pick: 'ながい名前' }, { owned: ['v1'] }) === 'ながい名前');
    check('copyTail: 元の名前より後ろ・写しの名前でなければ null', copyTail('い 緑', 'い') === ' 緑' && copyTail('あ（開き） 緑', 'あ') === '（開き） 緑' && copyTail('い', 'い') === '' && copyTail('いー 緑', 'い') === null && copyTail('い 緑', 'いー') === null && copyTail(cut, long) === ' 緑' && copyTail(cut, long.slice(0, 20)) === null && copyTail(`${long.slice(0, 32)}（閉じ） 赤→緑`, long) === '（閉じ） 赤→緑');
  }
  // 読み足した名前（mouth.a・口:い・あ1・閉）も、ほかの名前と同じ決まりで選ぶ
  check('形: 記号と番号の付いた名前の絵も選ぶ・番号だけの違いなら先の 1 枚', got('基本|mouth.a|口:い', { shape: 'a' }) === 'mouth.a' && got('基本|mouth.a|口:い', { shape: 'i' }) === '口:い' && got('基本|mouth.a', { tag: 'open' }) === 'mouth.a' && got('基本|a2|a1', { shape: 'a' }) === 'a2' && got('基本|あ1|あ', { shape: 'a' }) === 'あ1' && got('基本|う1（小）|う1', { shape: 'u', level: 0.2 }) === 'う1（小）' && got('基本|う1（小）|う1', { shape: 'u' }) === 'う1');
  check('形: 「閉」「shut」は閉じた口・目では今までどおり印の無い絵', got('基本|あ|閉', { shape: 'n' }) === '閉' && got('基本|あ|shut', { tag: 'closed' }) === 'shut' && got('基本|閉|閉じ', { tag: 'closed' }) === '閉じ' && got('基本|閉', { tag: 'closed' }, { slot: 'eyeL' }) === '基本' && variantTag('閉') === null && variantTag('shut') === null && variantTag('mouth.a') === null);
  check('pickHolds: 効いている名指しだけ true', pickHolds(content('基本|笑い'), { pick: '笑い' }) && pickHolds(content('基本|笑い'), { pick: null }) && !pickHolds(content('基本|笑い'), { pick: '無い' }) && !pickHolds(content('基本'), { pick: '' }) && !pickHolds(content('基本'), { tag: 'closed' }) && !pickHolds(content('基本'), undefined) && !pickHolds(undefined, { pick: '笑い' }));
  const c = content(FIVE); const before = JSON.stringify(c); const want = Object.freeze({ tag: 'open' as const, shape: 'a' as const, level: 0.2 });
  pickAttachment('mouth', c, want, Object.freeze(['v2']));
  check('pickAttachment: 引数を書き換えない', JSON.stringify(c) === before);
}

// ---- 自分で足したパーツの絵の行 ----
{
  let c = withArts({ head: '基本', eyeL: '基本|閉じ' });
  const tear = addCustomSlot(c, '涙', 'head'); c = withArts({ [tear.slotId]: '基本|大粒' }, tear.character);
  const sweat = addCustomSlot(c, '汗', 'head'); c = withArts({ [sweat.slotId]: '基本' }, sweat.character);
  const def = c.customSlots[0];
  check('slotKey: 組み込みは id・足したパーツは @ ＋ 名前', HUMANOID_SLOTS.every((s) => slotKey(s) === s.id) && slotKey(def) === '@涙');
  check('isSlotKey: 組み込みの id か、@ ＋ 1〜40 字', HUMANOID_SLOTS.every((s) => isSlotKey(s.id)) && isSlotKey('@涙') && isSlotKey('@' + 'あ'.repeat(RIG_NAME_MAX)) && !isSlotKey('@' + 'あ'.repeat(RIG_NAME_MAX + 1)) && !isSlotKey('@') && !isSlotKey('') && !isSlotKey('涙') && !isSlotKey('custom1') && !isSlotKey('constructor'));
  const byName: SlotPose = { alpha: 0.5 }; const byId: SlotPose = { alpha: 0.2 };
  check('slotPoseOf: id → @名前 の順', slotPoseOf(poseOf({ '@涙': byName }), def) === byName && slotPoseOf(poseOf({ '@涙': byName, [def.id]: byId }), def) === byId && slotPoseOf(poseOf({ '@汗': byName }), def) === undefined && slotPoseOf(null, def) === undefined
    && slotPoseOf(poseOf({ '@頭': byName }), HUMANOID_SLOTS.find((s) => s.id === 'head')!) === undefined);
  const order = (s: SolvedPose): string => s.items.map((i) => i.slot).join();
  const still = solve(c, T, null);
  check('自分のパーツ: 絵・透明度・出さないが、名前の行で効く', shownIn(solve(c, T, poseOf({ '@涙': { pick: '大粒' } })), def.id) === '大粒' && solve(c, T, poseOf({ '@涙': { alpha: 0.4 } })).items.find((i) => i.slot === def.id)?.alpha === 0.4
    && shownIn(solve(c, T, poseOf({ '@涙': { alpha: 0 } })), def.id) === null && shownIn(solve(c, T, poseOf({ '@涙': { pick: null } })), def.id) === null && shownIn(solve(c, T, poseOf({ '@涙': { alpha: 0 } })), sweat.slotId) === '基本');
  check('自分のパーツ: 描く順も名前の行で替わる・ほかは動かない', order(still) === `${order(solve(c, T, poseOf({ '@汗': { alpha: 1 } })))}` && order(solve(c, T, poseOf({ '@涙': { z: 100 } }))) === [...order(still).split(',').filter((s) => s !== def.id), def.id].join()
    && order(solve(c, T, poseOf({ '@涙': { z: -500 } }))) === [def.id, ...order(still).split(',').filter((s) => s !== def.id)].join());
  check('自分のパーツ: 無い名前の行は何もしない', same(solve(c, T, poseOf({ '@花': { pick: null, z: 50, alpha: 0 } })).items.map((i) => [i.slot, i.alpha, i.m]), still.items.map((i) => [i.slot, i.alpha, i.m])));
  const m: RigAnimation = { ...newMotion('front', { name: '泣く', duration: 1, loop: false }), slotTracks: [{ slot: '@涙', alpha: [{ t: 0, v: 0, ease: 'linear' }, { t: 1, v: 1 }], tags: [{ t: 0, tag: null }, { t: 0.5, tag: null, pick: '大粒' }], z: [{ t: 0, z: 0 }, { t: 0.7, z: -500 }] }] };
  const at = (t: number) => solve(c, T, sampleAnimation(m, t)).items.findIndex((i) => i.slot === def.id);
  check('自分のパーツ: 動きの中で出し入れできる', validateAnimation(m).length === 0 && at(0) === -1 && shownIn(solve(c, T, sampleAnimation(m, 0.25)), def.id) === '基本' && shownIn(solve(c, T, sampleAnimation(m, 0.6)), def.id) === '大粒' && at(0.6) > 0 && at(0.8) === 0, validateAnimation(m).join());
}

// ---- 動き → 姿勢 → 絵 ----
{
  const c = withArts({ mouth: '基本|閉じ|開き|い|う（小）|う|にっこり', eyeL: '基本|閉じ目|笑い目', eyeR: '基本|閉じ目|笑い目' });
  const show = (sp: SlotPose, slot = 'mouth', x: RigCharacter = c): string | null => shownIn(solve(x, T, poseOf({ [slot]: sp })), slot);
  check('solve: 口の形・開き具合・名指しで絵が替わる', show({}) === '基本' && show({ tag: 'open' }) === '開き' && show({ tag: 'open', shape: 'i' }) === 'い' && show({ tag: 'open', shape: 'u', level: 0.3 }) === 'う（小）' && show({ tag: 'closed', shape: 'n' }) === '閉じ' && show({ tag: 'open', shape: 'i', pick: 'にっこり' }) === 'にっこり' && show({ pick: null }) === null);
  // 表情のまぶた（ほとんど閉じ）より、印と名指しが強い
  const shut: RigCharacter = { ...c, face: { lidL: 1, lidR: 0.97 } };
  check('solve: 閉じたまぶたは閉じ目の絵・名指しと印があればそちら', show({}, 'eyeL', shut) === '閉じ目' && show({ tag: null }, 'eyeL', shut) === '閉じ目' && shownIn(solve(shut, T, poseOf({})), 'eyeR') === '閉じ目' && show({ pick: '笑い目' }, 'eyeL', shut) === '笑い目' && show({ pick: null }, 'eyeL', shut) === null && show({ pick: '無い目' }, 'eyeL', shut) === '閉じ目'
    && show({ tag: 'open' }, 'eyeL', shut) === '基本', show({ tag: 'open' }, 'eyeL', shut) ?? '');
  check('solve: 姿勢を書き換えない', (() => { const p = poseOf({ eyeL: { tag: null, pick: '笑い目' }, mouth: { tag: 'open', shape: 'i' } }); const s = JSON.stringify(p); solve(shut, T, p); return JSON.stringify(p) === s; })());

  // まばたき: 名指しの効いている目は、絵もまぶたも自動では閉じない
  const blinkAt = (x: RigCharacter, slots: Record<string, SlotPose>): FramePose => { const s = createAuto(1); s.time = s.nextBlink + 0.1; const p = poseOf(slots); breathAndBlink(s, x, T, p, { breath: 0, blink: 1, sway: 0 }); return p; };
  const both = blinkAt(c, {});
  check('まばたき: 何も無ければ両目が閉じる（今までどおり）', both.slots.eyeL?.tag === 'closed' && both.slots.eyeR?.tag === 'closed');
  const one = blinkAt(c, { eyeL: { tag: null, pick: '笑い目' } });
  check('まばたき: 名指しの目は閉じない・もう片方は閉じる', same(one.slots.eyeL, { tag: null, pick: '笑い目' }) && one.slots.eyeR?.tag === 'closed' && shownIn(solve(c, T, one), 'eyeL') === '笑い目');
  check('まばたき: 無い名前の名指しは効いていないので閉じる・何も出さない目は触らない', blinkAt(c, { eyeL: { pick: '無い目' } }).slots.eyeL?.tag === 'closed' && shownIn(solve(c, T, blinkAt(c, { eyeL: { pick: '無い目' } })), 'eyeL') === '閉じ目' && same(blinkAt(c, { eyeL: { pick: null } }).slots.eyeL, { pick: null }));
  const noShut = withArts({ eyeL: '基本|笑い目', eyeR: '基本|笑い目' });
  const lids = blinkAt(noShut, { eyeL: { pick: '笑い目' } });
  check('まばたき: 閉じ目の絵が無い時も、名指しの目のまぶたは下りない', lids.bones.lidL === undefined && Math.abs((lids.bones.lidR?.ty ?? 0) - 1) < 1e-9, JSON.stringify(lids.bones));
  // 元の絵を消して、着ている色違いのスキンの写しだけが残った目（名指しでは、その写しが出る）
  const rest = withArts({ eyeL: '基本 緑|笑い目 緑', eyeR: '基本' }); const [base, copy] = rest.slots.eyeL.variants;
  const worn: RigCharacter = { ...rest, skins: [{ id: 's1', name: '緑', pick: { eyeL: base.id }, alts: { eyeL: [copy.id] } }] };
  const kept = blinkAt(worn, { eyeL: { tag: null, pick: '笑い目' } });
  check('まばたき: 色違いの写しだけが残った目も、名指しが効いている間はまぶたが下りない', shownIn(solve(worn, T, kept), 'eyeL') === '笑い目 緑' && kept.bones.lidL === undefined && Math.abs((kept.bones.lidR?.ty ?? 0) - 1) < 1e-9, JSON.stringify(kept.bones));
  const smile: RigAnimation = { ...newMotion('front', { name: '笑う', duration: 6, loop: true }), slotTracks: [{ slot: 'eyeL', tags: [{ t: 0, tag: null, pick: '笑い目' }] }] };
  const eyes = bakeFrames(c, T, smile, 12, { breath: 1, blink: 1, sway: 1 }).map((p) => solve(c, T, p)).map((s) => [shownIn(s, 'eyeL'), shownIn(s, 'eyeR')]);
  check('まばたき: 書き出しのコマでも同じ（左は笑い目のまま・右はまばたきする）', eyes.every(([l]) => l === '笑い目') && eyes.some(([, r]) => r === '閉じ目') && eyes.some(([, r]) => r === '基本'), String(eyes.length));
}

// ---- 口の準備・在る形・口の骨の伸ばし方 ----
{
  const ready = (names: string) => mouthReadiness(withArts({ mouth: names }));
  check('口の準備: 今までの組み合わせは同じ', mouthReadiness(null) === 'no-mouth' && mouthReadiness(emptyCharacter(T, 'x', 9, 9)) === 'no-mouth' && ready('基本') === 'no-open' && ready('閉じ') === 'no-open' && ready('基本|開き') === 'ok' && ready('閉じ|開き') === 'ok' && ready('開き') === 'no-closed' && ready('あ') === 'no-closed');
  check('口の準備: 母音の絵が 1 枚でもあれば開きが在る・閉じるのは「ん」の絵でもよい', ready('基本|い') === 'ok' && ready('基本|口_あ') === 'ok' && ready('い|ん') === 'ok' && ready('い|う') === 'no-closed' && ready('ん') === 'no-open' && ready('基本|ん') === 'no-open');
  const shapes = (names: string, active = 0) => mouthShapes(setActive(withArts({ mouth: names }), 'mouth', active)).join('');
  check('在る形: MOUTH_SHAPES の順・同じ形は 1 つ', shapes('お|え|う|い|あ|閉じ') === 'aiueon' && shapes('う（小）|う|閉じ') === 'un' && shapes('基本') === '' && shapes('基本|開き|閉じ') === 'n' && mouthShapes(null).length === 0 && mouthShapes(emptyCharacter(T, 'x', 9, 9)).length === 0);
  check('在る形: 閉じの絵が無くても、いつもの口（印も形も無い今の絵）が閉じた口の代わり', shapes('基本|O|E|U|I|a') === 'aiueon' && shapes('基本|い') === 'in' && shapes('い|基本') === 'i' && shapes('い|基本', 1) === 'in' && shapes('基本|開き') === '');
  const st = (s: MouthShape | undefined, level: number): string => { const v = mouthStretch(s, level); return `${+v.sx.toFixed(4)}/${+v.sy.toFixed(4)}`; };
  check('口の骨の伸ばし方: いっぱいの時は契約の表', [undefined, ...MOUTH_SHAPES].map((s) => st(s, 1)).join() === '0.92/1.7,0.95/1.9,1.15/1.15,0.7/1.25,1.1/1.5,0.8/1.6,1/1', [undefined, ...MOUTH_SHAPES].map((s) => st(s, 1)).join());
  check('口の骨の伸ばし方: 開き具合で 1 との間を混ぜる・外は収める', st('a', 0.5) === '0.975/1.45' && st('u', 0) === '1/1' && st('a', 7) === '0.95/1.9' && st('a', -1) === '1/1' && st('a', NaN) === '0.95/1.9' && mouthStretch(undefined, 1).sx === 0.92 && mouthStretch(undefined, 1).sy === 1.7);
}

// ---- 口パクの動き ----
{
  const plain: MouthKey[] = [{ t: 0, tag: 'closed' }, { t: 0.15, tag: 'open' }, { t: 0.25, tag: 'closed' }, { t: 0.57, tag: 'open' }];
  const fast = Array.from({ length: 60 }, (_, i): MouthKey => ({ t: 0.1 + i * 0.07, tag: i % 3 === 0 ? 'closed' : 'open' }));
  const oneArt = withArts({ mouth: '基本' });
  const all = (view: 'front' | 'side' | 'quarter', character?: RigCharacter): RigAnimation[] => [
    lipSyncMotion(view, { name: 'セリフ: こんにちは', duration: 1.08, mouth: plain, id: 'user-00000001', character }),
    lipSyncMotion(view, { name: 'x', duration: 31, mouth: [{ t: 25, tag: 'open' }], id: 'user-00000002', character }),
    lipSyncMotion(view, { name: '速い', duration: 4.3, mouth: fast, id: 'user-00000003', family: 'quadruped', character }),
    lipSyncMotion(view, { name: '空', duration: 0.1, mouth: [], id: 'user-00000004', character }),
    lipSyncMotion(view, { name: '頭から開き', duration: 0.5, mouth: [{ t: 0, tag: 'open' }], id: 'user-00000005', character }),
  ];
  for (const [view, want] of [['front', '76fd8a178d'], ['side', '3dde18006f'], ['quarter', 'c86b9f5bf1']] as const) {
    const more = ['基本|開き', '基本|笑い', '基本|閉じ', '基本|あ|い', '開き'].map((mouth) => raw(all(view, withArts({ mouth }))));
    check(`口パク（形なし・${view}）: 変更前と 1 バイトも変わらない・口の絵が 2 枚以上のキャラクター（と、下あごの在る・口の無いキャラクター）を渡しても同じ`, raw(all(view)) === want && more.every((x) => x === want) && raw(all(view, withArts({ mouth: '基本', jaw: '基本' }))) === want && raw(all(view, emptyCharacter(T, 'x', 9, 9))) === want, `${raw(all(view))} ${more.join()}`);
    // 口の絵が 1 枚なら、ただの「開き」の伸び（0.92・1.7）で話す。口の骨のほかは同じ
    const bare = all(view), one = all(view, oneArt), rest = one.map((a) => ({ ...a, tracks: a.tracks.filter((x) => x.bone !== 'mouth') }));
    const opened = one.every((a, i) => { const tags = bare[i].slotTracks![0].tags!, opens = tags.some((g) => g.tag === 'open'), sy = a.tracks.find((x) => x.bone === 'mouth' && x.prop === 'sy'); return opens ? !!sy && tags.every((g, k) => { const next = Math.min(tags[k + 1]?.t ?? a.duration, a.duration - 0.05), t = Math.min(g.t, a.duration - 0.05) + 0.05; if (t > next + 1e-9 && k < tags.length - 1) return true; const v = sampleAnimation({ ...a, loop: false }, t).bones.mouth; return Math.abs((v?.sy ?? 1) - (g.tag === 'open' ? 1.7 : 1)) < 1e-6 && Math.abs((v?.sx ?? 1) - (g.tag === 'open' ? 0.92 : 1)) < 1e-6; }) : !a.tracks.some((x) => x.bone === 'mouth'); });
    check(`口パク（形なし・${view}）: 口の絵が 1 枚のキャラクターなら、開きの伸び縮みを足す（ほかは同じ）`, raw(rest) === want && opened && one.every((a) => validateAnimation(a).length === 0), raw(rest));
  }
  const keys: MouthKey[] = [{ t: 0, tag: 'closed', shape: 'n', level: 0 }, { t: 0.2, tag: 'open', shape: 'a', level: 1 }, { t: 0.4, tag: 'open', shape: 'i', level: 0.4 }, { t: 0.7, tag: 'open', shape: 'u' }];
  const frozen = JSON.stringify(keys);
  const m = lipSyncMotion('front', { name: 'あいう', duration: 1, mouth: keys, character: oneArt });
  check('口パク（形あり）: 形と開き具合が tags へそのまま写る・終わりは閉じる', same(m.slotTracks, [{ slot: 'mouth', tags: [...keys, { t: 1, tag: 'closed', shape: 'n' }] }]) && validateAnimation(m).length === 0 && JSON.stringify(keys) === frozen, JSON.stringify(m.slotTracks));
  check('口パク（形あり）: 頭が 0 秒でなければ、閉じた口から始まる', same(lipSyncMotion('front', { name: 'x', duration: 1, mouth: keys.slice(1) }).slotTracks![0].tags![0], { t: 0, tag: 'closed', shape: 'n' }));
  const track = (a: RigAnimation, bone: string, prop: string) => a.tracks.find((x) => x.bone === bone && x.prop === prop)?.keys ?? [];
  const at = (a: RigAnimation, bone: string, prop: 'sx' | 'sy' | 'ty' | 'rot', t: number): number => +(sampleAnimation(a, t).bones[bone]?.[prop] ?? NaN).toFixed(4);
  check('口パク（形あり）: 下あごは開き具合を掛ける', at(m, 'jaw', 'ty', 0.3) === JAW_OPEN_TY && at(m, 'jaw', 'ty', 0.6) === +(JAW_OPEN_TY * 0.4).toFixed(4) && at(m, 'jaw', 'ty', 0.8) === JAW_OPEN_TY && at(m, 'jaw', 'ty', 1) === 0
    && at(lipSyncMotion('side', { name: 'x', duration: 1, mouth: keys }), 'jaw', 'rot', 0.6) === +(JAW_OPEN_DEG * 0.4).toFixed(4));
  check('口パク（形あり）: 口の絵が 1 枚なら口の骨を伸ばす（0.05 秒で立ち上がる・linear）', at(m, 'mouth', 'sy', 0.3) === 1.9 && at(m, 'mouth', 'sx', 0.3) === 0.95 && at(m, 'mouth', 'sx', 0.6) === 1.06 && at(m, 'mouth', 'sx', 0.8) === 0.7 && at(m, 'mouth', 'sy', 0.1) === 1 && at(m, 'mouth', 'sy', 0.225) === 1.45 && at(m, 'mouth', 'sy', 1) === 1
    && [...track(m, 'mouth', 'sx'), ...track(m, 'mouth', 'sy')].every((k) => k.ease === 'linear' && k.v > 0));
  const bones = (character: RigCharacter | null | undefined) => lipSyncMotion('front', { name: 'x', duration: 1, mouth: keys, character }).tracks.map((x) => `${x.bone}.${x.prop}`).join();
  check('口パク（形あり）: 開きや母音の絵が在る・下あごが在る・キャラクターが無い時は、口の骨は伸ばさない', bones(oneArt) === 'jaw.ty,mouth.sx,mouth.sy' && bones(withArts({ mouth: '基本|開き' })) === 'jaw.ty' && bones(withArts({ mouth: '基本|い' })) === 'jaw.ty' && bones(withArts({ mouth: '基本', jaw: '基本' })) === 'jaw.ty' && bones(null) === 'jaw.ty' && bones(undefined) === 'jaw.ty');
  const talk = withArts({ mouth: '基本|閉じ|あ|い|う' });
  check('口パク（形あり）: 動き → 絵', [0.1, 0.3, 0.5, 0.8, 1].map((t) => shownIn(solve(talk, T, sampleAnimation(m, t)), 'mouth')).join() === '閉じ,あ,い,う,閉じ');
  // 組み込みの素体の人形（口は「基本」と「開き」）でも、足した母音の絵が、書き出しのコマで替わる
  const shown = (c: RigCharacter, t: typeof T): string => bakeFrames(c, t, lipSyncMotion(t.view, { name: 'x', duration: 1, mouth: keys, family: t.family, character: c }), 10, { breath: 1, blink: 1, sway: 1 }).map((p) => shownIn(solve(c, t, p), 'mouth')).join();
  const odd = BUILTIN_TEMPLATES.filter((t) => {
    const c = buildMannequin(t); const lip = c.slots.mouth.variants[0];
    const five = ['口_あ', '口_い', '口_う'].reduce((x, n) => addVariant(x, 'mouth', n, lip.image, lip.x, lip.y), c);
    return shown(five, t) !== '基本,基本,口_あ,口_あ,口_い,口_い,口_い,口_う,口_う,口_う,基本' || shown(c, t) !== '基本,基本,開き,開き,開き,開き,開き,開き,開き,開き,基本';
  });
  check(`口パク（形あり）: 組み込みの素体 ${BUILTIN_TEMPLATES.length} 体の人形で、口の絵が替わる`, odd.length === 0, odd.map((t) => `${t.name}: ${shown(buildMannequin(t), t)}`).join(' / '));
}

// ---- 色違いのスキン: 口の形の絵も写す ----
{
  const RED = [220, 40, 40] as [number, number, number]; const GREEN = [40, 200, 60] as [number, number, number];
  const paint = (arts: Readonly<Record<string, string>>, c: RigCharacter = emptyCharacter(T, '色', 100, 100)): RigCharacter =>
    Object.entries(arts).reduce((x, [slot, names]) => names.split('|').reduce((y, n) => addVariant(y, slot, n, solid(6, 6, [...RED, 255]), 10, 10), x), c);
  const green = (name: string) => [{ name, sources: [RED], targets: [GREEN] }];
  const isGreen = (a: Attachment | null | undefined): boolean => !!a && a.image.data[1] > 150 && a.image.data[0] < 100;
  const FIVE = '基本|閉じ|あ|い|う|え|お|う（小）';
  const made = makeColorSkins(paint({ mouth: FIVE, eyeL: '基本|閉じ目|い' }), green('緑'));
  const mc = made.character; const skin = mc.skins[mc.skins.length - 1];
  const copies = mc.slots.mouth.variants.slice(8);
  check('色違い: 口は、在る形の絵も全部写す（基本 ＋ 閉じ・あ・い・う・え・お・う（小））', made.skins === 1 && copies.length === 8 && skin.alts?.mouth?.length === 7 && copies.every(isGreen), copies.map((v) => v.name).join());
  check('色違い: 写しの名前は、元と同じ形・同じ印に読める', ['基本', '閉じ', 'あ', 'い', 'う', 'え', 'お', 'う（小）'].every((n) => copies.filter((v) => same(mouthName(v.name), mouthName(n)) && variantTag(v.name) === variantTag(n)).length >= 1) && new Set(copies.map((v) => v.name)).size === 8, copies.map((v) => v.name).join());
  check('色違い: 口の外の「い」は写さない（今までどおり印だけ）', mc.slots.eyeL.variants.length === 5 && skin.alts?.eyeL?.length === 1);
  const worn = applySkin(mc, skin.id);
  const art = (c: RigCharacter, want: SlotWant) => pickAttachment('mouth', c.slots.mouth, want, wornAlts(c.skins, 'mouth', c.slots.mouth));
  const wants: SlotWant[] = [...MOUTH_SHAPES.flatMap((shape) => [1, 0.2].map((level): SlotWant => ({ tag: shape === 'n' ? 'closed' : 'open', shape, level }))), { tag: 'open' }, { tag: 'closed' }, { tag: null }, { pick: 'い' }, { pick: 'う（小）' }, { pick: '基本' }, { pick: '閉じ' }];
  check('色違い: 着ている間は、どの形・開き具合・印でも同じ色', wants.every((w) => isGreen(art(worn, w))) && wants.every((w) => isGreen(solve(worn, T, poseOf({ mouth: w as SlotPose })).items.find((i) => i.slot === 'mouth')?.attachment)), wants.filter((w) => !isGreen(art(worn, w))).map((w) => JSON.stringify(w)).join());
  check('色違い: 着ていなければ元の色・同じ形の絵', wants.every((w) => !isGreen(art(mc, w))) && art(mc, { shape: 'i' })?.name === 'い' && mouthName(art(worn, { shape: 'u', level: 0.1 })!.name).half);
  // 印や形の絵の無いスロット（髪・服）: 写しの一覧（alts）には載らないが、名指しでも着ている色の絵が出る。変わる色の無い絵（剣）・写しを作らない絵（ショート）は元のまま
  {
    const blue = solid(6, 6, [40, 60, 210, 255]);
    const h = addVariant(setActive(paint({ hairBack: '基本|ショート', eyeL: '基本|閉じ目', body: '服|服 汚れ' }), 'body', 1), 'itemR', '剣', blue, 10, 10);
    const d = makeColorSkins(h, green('緑')).character; const s = d.skins[0]; const on = applySkin(d, s.id);
    const pick = (c: RigCharacter, slot: string, name: string): string | undefined => solve(c, T, poseOf({ [slot]: { tag: null, pick: name } })).items.find((i) => i.slot === slot)?.attachment.name;
    check('色違い: 印や形の絵の無いスロットも、名指しで着ている色の絵', s.alts !== undefined && Object.keys(s.alts).join() === 'eyeL' && pick(on, 'hairBack', '基本') === '基本 緑' && pick(on, 'eyeL', '基本') === '基本 緑' && pick(on, 'body', '服 汚れ') === '服 汚れ 緑' && pick(on, 'hairBack', 'ショート') === 'ショート' && pick(on, 'itemR', '剣') === '剣',
      [pick(on, 'hairBack', '基本'), pick(on, 'eyeL', '基本'), pick(on, 'body', '服 汚れ')].join());
    check('色違い: 着ていなければ、名指しは元の絵のまま', pick(d, 'hairBack', '基本') === '基本' && pick(d, 'eyeL', '基本') === '基本' && pick(d, 'body', '服 汚れ') === '服 汚れ' && pick(d, 'body', '服') === '服');
    // 着たまま作った 2 つ目の色を着ても、名指しはその色（間の緑でも、元の色でもない）
    const e = makeColorSkins(on, [{ name: '青', sources: [GREEN], targets: [[40, 60, 210]] }]).character; const both = applySkin(e, e.skins[1].id);
    check('色違い: 着たまま作った 2 つ目の色も、名指しで着ている色の絵', ([['hairBack', '基本'], ['eyeL', '基本'], ['body', '服 汚れ']] as const).every(([slot, name]) => pick(both, slot, name) === `${name} 緑 青` && pick(both, slot, `${name} 緑`) === `${name} 緑 青` && pick(applySkin(e, s.id), slot, name) === `${name} 緑`), [pick(both, 'hairBack', '基本'), pick(both, 'eyeL', '基本'), pick(both, 'body', '服 汚れ')].join());
    // 変わる色の無かったスロット: スキンの pick は元の絵のまま。名前の頭が同じ別の絵（場所も大きさも同じ）を、着ている色の写しと取り違えない
    const plain = { ...h, slots: { ...h.slots, body: { ...h.slots.body, variants: h.slots.body.variants.map((v) => ({ ...v, image: blue })) } } };
    const p = makeColorSkins(plain, green('緑')).character; const pw = applySkin(p, p.skins[0].id);
    check('色違い: 塗り替えなかった絵は、写しに数えない（着ていても・いなくても）', p.skins[0].pick.body === plain.slots.body.variants[1].id && pick(p, 'body', '服') === '服' && pick(pw, 'body', '服') === '服' && pick(pw, 'hairBack', '基本') === '基本 緑');
  }
  // 着たまま次の色を作っても、写しの写しで増えすぎない（1 回に、基本 ＋ 形の数だけ）
  const two = makeColorSkins(worn, [{ name: '青', sources: [GREEN], targets: [[40, 60, 210]] }]);
  check('色違い: 着たまま作った 2 つ目も、形の絵の分だけ増える', two.character.slots.mouth.variants.length === 24 && two.skins === 1, String(two.character.slots.mouth.variants.length));
  const full = makeColorSkins(applySkin(two.character, two.character.skins[1].id), [{ name: '黄', sources: [[40, 60, 210]], targets: [[230, 220, 40]] }]);
  check('色違い: 上限に収まらない口は変えずに知らせる', full.character.slots.mouth.variants.length === 24 && full.notes.some((n) => n.includes('24')));
  // 今出しているのが形の絵の時（口が「あ」だけで始まるキャラなど）も、その写しが形で選ばれる
  const first = makeColorSkins(paint({ mouth: 'あ|い' }), green('小'));
  const fw = applySkin(first.character, first.character.skins[0].id);
  check('色違い: 今の絵が形の絵でも、着た時に元の色へ戻らない', isGreen(art(fw, { shape: 'a' })) && isGreen(art(fw, { shape: 'i' })) && isGreen(art(fw, { tag: 'open' })) && first.character.skins[0].alts?.mouth?.length === 2, first.character.slots.mouth.variants.map((v) => v.name).join());
  const names = ['あ', 'い', 'う（小）', '口_え', 'お 半分', 'ん', 'n', '閉じ', '開き', '半開き', '基本', '笑顔', '口', 'mouth.a', '口：い', '口【う・小】', 'え1', '閉', 'shut'];
  const colors = ['緑', '小', '半', 'あ', 'a', 'い', 'ん', '閉じ色', '開き', 'small', '（中）', 'x'.repeat(60), ' ', '口の'];
  const wrong = names.flatMap((n) => colors.map((k) => [n, k] as const)).filter(([n, k]) => { const x = cleanName(copyName(n, k, true)); return variantTag(x) !== variantTag(n) || !same(mouthName(x), mouthName(n)); });
  check(`copyName（口）: 色の名前が何でも、形・半分・印が変わらない（${names.length * colors.length} 通り）`, wrong.length === 0, wrong.map(([n, k]) => `${n}＋${k}→${copyName(n, k, true)}`).slice(0, 5).join(' '));
  check('copyName: 口でない時は今までどおり', copyName('い', '小') === 'い 小' && copyName('あ', '緑') === 'あ（開き） 緑' && copyName('基本', '緑') === '基本 緑');

  // 形の絵の無いキャラクターは、変更前と 1 バイトも変わらない
  const c = paint({ mouth: '基本|閉じ|開き|ほか', eyeL: '基本|閉じ目', eyeR: 'あ|とじ', head: '基本|笑顔' });
  const r = [{ name: '赤→緑', sources: [RED], targets: [GREEN] }, { name: '閉じ色', sources: [RED], targets: [[40, 60, 210] as [number, number, number]] }];
  const p1 = makeColorSkins(c, r); const p2 = makeColorSkins(applySkin(p1.character, p1.character.skins[0].id), [{ name: '2 回目', sources: [GREEN], targets: [[250, 200, 60]] }]);
  const flat = (x: ReturnType<typeof makeColorSkins>) => ({ skins: x.character.skins, notes: x.notes, n: [x.skins, x.variants], slots: Object.entries(x.character.slots).map(([k, v]) => [k, v.active, v.variants.map((q) => [q.id, q.name, q.x, q.y, hash(q.image.data)])]) });
  check('色違い: 形の絵が無ければ変更前と同じ', raw([flat(p1), flat(p2)]) === '6ccacb902e', raw([flat(p1), flat(p2)]));
}

// ---- 組み込みの素体と動き: 絵の並び・自動の動き・画素が変更前と同じ ----
{
  // 素体ごとの目印: [solve・bakeFrames・画素]。見る動きは、変更前から在る物だけ（後から足した動きでは変わらない）
  const KNOWN = new Set((`idle walk run jump attack hit down joy wave nod quarter-walk quarter-run crouch guard cast cry talk talk-big think point shrug bow arms-crossed clap look-around beckon laugh angry sad surprise shy scared sleepy
    tail-wag ear-twitch howl sniff stance punch kick dodge aim shoot charge blast taunt victory knockback side-idle side-walk side-run side-jump side-attack side-hit side-down side-crouch side-talk side-nod side-point side-think side-bow side-wave
    side-look side-pick-up side-sit side-sit-floor side-joy side-laugh side-angry side-sad side-cry side-surprise side-scared side-stance side-punch side-kick side-guard side-dodge side-aim side-shoot side-charge side-blast side-victory side-knockback
    side-get-up side-tail-wag side-howl side-sniff face-turn face-glance face-no face-yes face-up face-down face-half face-jito face-wink face-wide face-doubt quad-idle quad-walk quad-trot quad-run quad-jump quad-sit quad-lie quad-sleep quad-talk quad-eat
    quad-look quad-paw quad-happy quad-angry quad-scared quad-sad quad-surprise quad-attack quad-claw quad-pounce quad-hit quad-down quad-bark quad-howl quad-sniff quad-tail-wag quad-shake quad-scratch quad-stretch quad-play`).split(/\s+/));
  const BEFORE: Readonly<Record<string, readonly [string, string, string]>> = {
    'front-standard': ['90f3a0a00b', '28ab00ca97', 'b1cb191119'], 'front-sd': ['0da01d0128', 'c0a4937825', '32ced4342f'], 'side-standard': ['c5656a1a5e', '639d413b6d', '8ce47f1509'],
    'quarter-standard': ['ce5ebdc798', 'f1509db991', 'ec7f7715e9'], 'beast-front': ['9e6d484df8', 'c188035588', 'fbed79b04f'], 'beast-sd': ['53373fe6b6', '778662a7e7', '8529ee7c59'],
    'beast-quarter': ['bd4dac0e1c', '4c653a2fae', '07657e9d6f'], 'beast-side': ['423073500e', '1fb5a41e43', '91be1e8bc8'], 'quad-standard': ['4f918b45a2', '1cd3f2dd3b', 'fb0a7324fb'], 'quad-sd': ['d715492a88', '065a324919', 'b421edb9ba'],
  };
  const itemsOf = (s: SolvedPose) => s.items.map((i) => [i.slot, i.attachment.id, i.m, i.alpha, i.mesh ? Array.from(i.mesh.xy) : 0]);
  const AUTO = { breath: 1, blink: 1, sway: 1 };
  for (const [id, want] of Object.entries(BEFORE)) {
    const t = BUILTIN_TEMPLATES.find((x) => x.id === id);
    if (!t) { check(`素体 ${id} がある`, false); continue; }
    const c = buildMannequin(t);
    // 斜めの一覧で形が替わる物（後から足した「斜めの形」）は、変更前から在る元の形で比べる
    const list = animationsFor(t.view, t.family).filter((a) => KNOWN.has(a.id)).map((a) => PRESET_ANIMATIONS.find((x) => x.id === a.id)!);
    const shut: RigCharacter = { ...applySkin(c, c.skins[1].id), face: { lidL: 1, lidR: 0.9, gazeX: 0.3 } };
    const rows: unknown[] = [itemsOf(solveStill(c, t)), itemsOf(solveStill(shut, t))];
    for (const a of list) for (const u of [0, 0.13, 0.37, 0.61, 1]) rows.push(itemsOf(solve(c, t, sampleAnimation(a, a.duration * u))));
    for (const a of list.slice(0, 12)) rows.push(itemsOf(solve(shut, t, sampleAnimation(a, a.duration * 0.3))));
    // まばたきの入る長さの待機・印のある動き・描く順の替わる動き を、自動の動きも入れて
    const tagged = list.find((a) => a.slotTracks?.some((s) => s.tags));
    const zed = list.find((a) => a.slotTracks?.some((s) => s.z));
    const some = [...new Set([list[0], tagged, zed].filter((a): a is RigAnimation => !!a))];
    const baked = near([bakeFrames(c, t, null, 12, AUTO, { seconds: 4 }), ...some.map((a) => bakeFrames(c, t, a, 12, AUTO))]);
    const still = zed ?? list[0];
    const px = hash(renderFrame(solve(c, t, sampleAnimation(still, still.duration * 0.5)).items, { x: 0, y: 0, w: t.width, h: t.height }).data);
    const now = [near(rows), baked, px];
    check(`素体「${t.name}」: 動き ${list.length} 本の絵の並び・自動の動き・画素が変更前と同じ`, same(now, want), now.join(' '));
  }
}

console.log(`\n${passes} passed, ${failures} failed`);
if (failures) process.exit(1);
