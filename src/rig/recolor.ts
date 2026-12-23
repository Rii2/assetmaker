// 色違いのスキンを作る（契約 docs/assetmaker/top3-contract.md §2）。DOM を使わない（worker と Node の試験で動く）。
// 1. characterPalette: 今の見た目の絵から、主な色を OKLab の k-means で出す（決まった種・何度やっても同じ結果）。
// 2. recolorImage: 画素ごとに一番近い主な色を探し、その色に行き先があれば、OKLab で「行き先 − 元」だけずらす（陰影は残る）。
//    主な色から遠い画素（距離が tol を超える所）はずらす量を弱め、2 × tol で 0 にする（線や塗り残しの色は変えない）。
// 3. makeColorSkins: スロットごとに今出している絵を塗り替えてバリエーションとして足し、それを選んだスキンを作る。元の見た目は変えない。
import { oklabToRgb, rgbToOklab } from '../core/color.ts';
import type { RGBAImage } from '../core/types.ts';
import { addSkin, addVariant, cleanName, setActive } from './character.ts';
import { activeAttachment, mouthName, pickAttachment, variantTag, wornAlts } from './family.ts';
import { MOUTH_SHAPES, RIG_MAX_SKINS, RIG_MAX_VARIANTS } from './types.ts';
import type { Attachment, RigCharacter, SlotContent, VariantTag } from './types.ts';

export type RGB = [number, number, number];
export interface PaletteColor { rgb: RGB; share: number }
/** 主な色ごとの行き先（null = 変えない）。sources と同じ並び。 */
export interface ColorRecipe { name: string; sources: RGB[]; targets: (RGB | null)[] }

export const PALETTE_MAX = 12;
export const RECOLOR_TOL = 0.1;
const SAMPLE_MAX = 120_000;
const MIN_SHARE = 0.004;
const ALPHA_MIN = 128;
const ITER = 12;

function labOf(c: RGB): [number, number, number] {
  const o = new Float64Array(3);
  rgbToOklab(c[0], c[1], c[2], o, 0);
  return [o[0], o[1], o[2]];
}

/** 出している絵（active）を全部。 */
function shownImages(c: RigCharacter): RGBAImage[] {
  const out: RGBAImage[] = [];
  for (const content of Object.values(c.slots)) {
    if (content.active < 0) continue;
    const a = content.variants[content.active];
    if (a) out.push(a.image);
  }
  return out;
}

/** 今の見た目の主な色（多い順・max 色まで・0.4% 未満は落とす）。 */
export function characterPalette(c: RigCharacter, max = 8): PaletteColor[] {
  return imagesPalette(shownImages(c), max);
}

export function imagesPalette(images: readonly RGBAImage[], max = 8): PaletteColor[] {
  const k = Math.max(1, Math.min(PALETTE_MAX, Math.round(max)));
  let opaque = 0;
  for (const im of images) for (let i = 3; i < im.data.length; i += 4) if (im.data[i] >= ALPHA_MIN) opaque++;
  if (opaque === 0) return [];
  const step = Math.max(1, Math.ceil(opaque / SAMPLE_MAX));
  const pts: number[] = [];
  let seen = 0;
  for (const im of images) {
    const d = im.data;
    const lab = new Float64Array(3);
    for (let i = 0; i < d.length; i += 4) {
      if (d[i + 3] < ALPHA_MIN) continue;
      if (seen++ % step !== 0) continue;
      rgbToOklab(d[i], d[i + 1], d[i + 2], lab, 0);
      pts.push(lab[0], lab[1], lab[2]);
    }
  }
  const n = pts.length / 3;
  // 種: 平均から一番遠い点 → それまでの種から一番遠い点…（決まった順・乱数なし）
  const cent: number[] = [];
  let mx = 0, my = 0, mz = 0;
  for (let i = 0; i < n; i++) { mx += pts[i * 3]; my += pts[i * 3 + 1]; mz += pts[i * 3 + 2]; }
  mx /= n; my /= n; mz /= n;
  const dmin = new Float64Array(n);
  for (let i = 0; i < n; i++) dmin[i] = (pts[i * 3] - mx) ** 2 + (pts[i * 3 + 1] - my) ** 2 + (pts[i * 3 + 2] - mz) ** 2;
  for (let j = 0; j < Math.min(k, n); j++) {
    let best = 0;
    for (let i = 1; i < n; i++) if (dmin[i] > dmin[best]) best = i;
    if (j > 0 && dmin[best] < 1e-6) break;
    cent.push(pts[best * 3], pts[best * 3 + 1], pts[best * 3 + 2]);
    for (let i = 0; i < n; i++) {
      const d2 = (pts[i * 3] - pts[best * 3]) ** 2 + (pts[i * 3 + 1] - pts[best * 3 + 1]) ** 2 + (pts[i * 3 + 2] - pts[best * 3 + 2]) ** 2;
      if (j === 0 || d2 < dmin[i]) dmin[i] = d2;
    }
  }
  const kk = cent.length / 3;
  const assign = new Int32Array(n);
  for (let it = 0; it < ITER; it++) {
    const sum = new Float64Array(kk * 3), cnt = new Float64Array(kk);
    for (let i = 0; i < n; i++) {
      let b = 0, bd = Infinity;
      for (let j = 0; j < kk; j++) {
        const d2 = (pts[i * 3] - cent[j * 3]) ** 2 + (pts[i * 3 + 1] - cent[j * 3 + 1]) ** 2 + (pts[i * 3 + 2] - cent[j * 3 + 2]) ** 2;
        if (d2 < bd) { bd = d2; b = j; }
      }
      assign[i] = b;
      cnt[b]++;
      sum[b * 3] += pts[i * 3]; sum[b * 3 + 1] += pts[i * 3 + 1]; sum[b * 3 + 2] += pts[i * 3 + 2];
    }
    for (let j = 0; j < kk; j++) if (cnt[j] > 0) { cent[j * 3] = sum[j * 3] / cnt[j]; cent[j * 3 + 1] = sum[j * 3 + 1] / cnt[j]; cent[j * 3 + 2] = sum[j * 3 + 2] / cnt[j]; }
  }
  const cnt = new Float64Array(kk);
  for (let i = 0; i < n; i++) cnt[assign[i]]++;
  const out: PaletteColor[] = [];
  for (let j = 0; j < kk; j++) {
    const share = cnt[j] / n;
    if (share < MIN_SHARE) continue;
    out.push({ rgb: oklabToRgb(cent[j * 3], cent[j * 3 + 1], cent[j * 3 + 2]), share });
  }
  return out.sort((a, b) => b.share - a.share || a.rgb[0] - b.rgb[0]);
}

/** 色相を deg 度回した色（明るさ・彩度はそのまま）。 */
export function rotateHue(c: RGB, deg: number): RGB {
  const [L, A, B] = labOf(c);
  const r = (deg * Math.PI) / 180;
  return oklabToRgb(L, A * Math.cos(r) - B * Math.sin(r), A * Math.sin(r) + B * Math.cos(r));
}

/** 塗り替えた絵と、変わった画素の数。変わらなければ image は元の物。 */
export function recolorImage(img: RGBAImage, recipe: Pick<ColorRecipe, 'sources' | 'targets'>, tol = RECOLOR_TOL): { image: RGBAImage; changed: number } {
  const src = recipe.sources.map(labOf);
  const shift = recipe.targets.map((t, i) => {
    if (!t) return null;
    const a = labOf(t), s = src[i];
    return [a[0] - s[0], a[1] - s[1], a[2] - s[2]] as const;
  });
  if (!shift.some(Boolean)) return { image: img, changed: 0 };
  const d = img.data;
  let out: Uint8ClampedArray | null = null;
  let changed = 0;
  const lab = new Float64Array(3);
  let pk = -1, pr: RGB | null = null;
  for (let i = 0; i < d.length; i += 4) {
    if (d[i + 3] === 0) continue;
    const key = (d[i] << 16) | (d[i + 1] << 8) | d[i + 2];
    let res: RGB | null;
    if (key === pk) res = pr;
    else {
      rgbToOklab(d[i], d[i + 1], d[i + 2], lab, 0);
      let b = -1, bd = Infinity;
      for (let j = 0; j < src.length; j++) {
        const s = src[j];
        const d2 = (lab[0] - s[0]) ** 2 + (lab[1] - s[1]) ** 2 + (lab[2] - s[2]) ** 2;
        if (d2 < bd) { bd = d2; b = j; }
      }
      const sh = b >= 0 ? shift[b] : null;
      const dist = Math.sqrt(bd);
      const w = !sh ? 0 : dist <= tol ? 1 : dist >= tol * 2 ? 0 : 1 - (dist - tol) / tol;
      res = sh && w > 0 ? oklabToRgb(lab[0] + sh[0] * w, lab[1] + sh[1] * w, lab[2] + sh[2] * w) : null;
      pk = key; pr = res;
    }
    if (!res || (res[0] === d[i] && res[1] === d[i + 1] && res[2] === d[i + 2])) continue;
    out ??= new Uint8ClampedArray(d);
    out[i] = res[0]; out[i + 1] = res[1]; out[i + 2] = res[2];
    changed++;
  }
  return out ? { image: { data: out, width: img.width, height: img.height }, changed } : { image: img, changed: 0 };
}

/** 主な色の色相を、まとめて回した組を count 個（360 / (count + 1) 度ずつ）。変える色（pick）だけ回す。 */
export function hueRecipes(sources: RGB[], pick: readonly boolean[], count: number, baseName: string): ColorRecipe[] {
  const n = Math.max(1, Math.min(8, Math.round(count)));
  const out: ColorRecipe[] = [];
  for (let k = 1; k <= n; k++) {
    const deg = (360 * k) / (n + 1);
    out.push({ name: `${baseName} ${k}`, sources, targets: sources.map((s, i) => (pick[i] ? rotateHue(s, deg) : null)) });
  }
  return out;
}

export interface ColorSkinResult { character: RigCharacter; skins: number; variants: number; notes: string[] }

/**
 * 写しの名前。元と同じ動きの印（閉じ・開き・なし）になる物を選ぶ
 * （「あ」は名前全体が「あ」の時だけ開きなので、「あ 緑」にすると印が消える。色の名前に「閉じ」などが入る時も同じ）。
 * mouth = 口の絵。口の形（あ・い・う・え・お・ん）と「半分」の読みも、元と同じになる物を選ぶ（色の名前が「小」や「a」でも形が変わらない）。
 */
export function copyName(name: string, color: string, mouth = false): string {
  const tag = variantTag(name);
  const mark = tag === 'open' ? '（開き）' : tag === 'closed' ? '（閉じ）' : '';
  const list = [`${name} ${color}`, `${name}${mark} ${color}`, `${name}${mark} 色違い`];
  const same = (n: string): boolean => variantTag(n) === tag && (!mouth || (mouthName(n).shape === mouthName(name).shape && mouthName(n).half === mouthName(name).half));
  return list.find((n) => same(cleanName(n))) ?? name;
}

const TAGS: readonly VariantTag[] = ['closed', 'open'];
const MOUTH = 'mouth';
/** 動きが印や口の形で選ぶ絵か（口の外は印だけ）。 */
const isPicked = (slotId: string, v: Attachment): boolean => variantTag(v.name) !== null || (slotId === MOUTH && mouthName(v.name).shape !== null);
/** 印（閉じ・開き）と、口のスロットなら口の形（開き具合が大・小）ごとに、今の見た目で出る絵。同じ絵は 1 回だけ・今出している絵は入れない。 */
function pickedArts(slotId: string, content: SlotContent, worn: readonly string[] | undefined): Attachment[] {
  const out: Attachment[] = [];
  const now = content.variants[content.active];
  const add = (v: Attachment | null): void => { if (v && v !== now && !out.includes(v)) out.push(v); };
  for (const tag of TAGS) { const v = activeAttachment(content, tag, worn); if (v && variantTag(v.name) === tag) add(v); }
  if (slotId === MOUTH) for (const shape of MOUTH_SHAPES) for (const level of [1, 0]) add(pickAttachment(slotId, content, { shape, level }, worn));
  return out;
}

/**
 * recipes ごとに、出している絵を塗り替えたバリエーションを足し、それを選んだスキンを足す。元の見た目（active）は戻す。
 * そのスロットの動きの印（閉じ・開き。口パク・まばたき）や口の形（あ・い・う・え・お）で選ばれるバリエーションも、同じ色で写しを作ってスキンに持たせる（Skin.alts）。
 * 写すのは、印・形ごとに**今の見た目で出る 1 枚**だけ（色違いのスキンを着ていれば、そのスキンの写し）。着ている間は、印で選ぶときもこの写しが出る。
 * 出している絵に変える色が無くても、印の絵にあれば（開いた目には肌色が無い・閉じた目には有る など）両方を写す。
 * 塗り替えても変わらないスロットは、スキンでも今の絵のまま。写しを含めて上限（RIG_MAX_VARIANTS）に収まらないスロットは変えない（notes に出す）。
 */
export function makeColorSkins(c: RigCharacter, recipes: readonly ColorRecipe[], tol = RECOLOR_TOL): ColorSkinResult {
  let cur = c;
  let skins = 0, variants = 0;
  const notes: string[] = [];
  const full = new Set<string>();
  const before: Record<string, number> = {};
  for (const [id, content] of Object.entries(c.slots)) before[id] = content.active;
  for (const r of recipes) {
    if (cur.skins.length >= RIG_MAX_SKINS) { notes.push(`スキンは ${RIG_MAX_SKINS} 個までなので、「${r.name}」から先は作りませんでした`); break; }
    const made: Record<string, number> = {};
    const alts: Record<string, string[]> = {};
    for (const [slotId, content] of Object.entries(cur.slots)) {
      const active = before[slotId] ?? content.active;
      if (active < 0) continue;
      const att = content.variants[active];
      if (!att) continue;
      const { image, changed } = recolorImage(att.image, r, tol);
      const shown: SlotContent = { variants: content.variants, active };
      const worn = wornAlts(cur.skins, slotId, shown);
      const tagged: { name: string; image: RGBAImage; x: number; y: number }[] = [];
      const kept: string[] = []; // 着ているスキンの写しで、この色では変わらない物（そのまま使う）
      for (const v of pickedArts(slotId, shown, worn)) {
        const t = recolorImage(v.image, r, tol);
        if (t.changed > 0) tagged.push({ name: v.name, image: t.image, x: v.x, y: v.y });
        else if (worn?.includes(v.id)) kept.push(v.id);
      }
      if (changed === 0 && tagged.length === 0) continue;
      if (content.variants.length + 1 + tagged.length > RIG_MAX_VARIANTS) { full.add(slotId); continue; }
      let next = addVariant(cur, slotId, copyName(att.name, r.name, slotId === MOUTH), image, att.x, att.y);
      if (next === cur) continue;
      const mine: string[] = [...kept];
      const baseId = next.slots[slotId].variants[next.slots[slotId].variants.length - 1].id;
      if (isPicked(slotId, att)) mine.push(baseId);
      variants++;
      for (const t of tagged) {
        const n2 = addVariant(next, slotId, copyName(t.name, r.name, slotId === MOUTH), t.image, t.x, t.y);
        if (n2 === next) break;
        next = n2;
        const vs = next.slots[slotId].variants;
        mine.push(vs[vs.length - 1].id);
        variants++;
      }
      cur = next;
      made[slotId] = cur.slots[slotId].variants.findIndex((v) => v.id === baseId);
      if (mine.length > 0) alts[slotId] = mine;
    }
    if (Object.keys(made).length === 0) { notes.push(`「${r.name}」は変わる色がありませんでした`); continue; }
    for (const [slotId, index] of Object.entries(made)) cur = setActive(cur, slotId, index);
    const n0 = cur.skins.length;
    cur = addSkin(cur, r.name);
    if (cur.skins.length > n0) {
      skins++;
      if (Object.keys(alts).length > 0) {
        const last = cur.skins[cur.skins.length - 1];
        cur = { ...cur, skins: [...cur.skins.slice(0, -1), { ...last, alts }] };
      }
    }
    for (const slotId of Object.keys(made)) cur = setActive(cur, slotId, before[slotId] ?? 0);
  }
  if (full.size > 0) notes.push(`バリエーションが ${RIG_MAX_VARIANTS} 枚に収まらないパーツ（${full.size} 個）は元の色のままです`);
  return { character: cur, skins, variants, notes };
}
