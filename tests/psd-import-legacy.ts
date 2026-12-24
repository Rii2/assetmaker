// 試験の道具（試験ではない）: 「名前の整った PSD の結果を、前と 1 つも変えていない」を固定値で守る。
// 決まった絵と決まった乱数で PSD を作り、読む → 縮める → 組む → 足す の結果（名前・位置・関節・重なり順・絵の画素・知らせ）を短い値にまとめる。
// LEGACY の値は、取り込みを作り直す前のコード（コミット da43968 の src/rig/source.ts・assign.ts）に、このファイルをそのまま読ませて出した物。
// 計算の決まり（読む名前・関節の合わせ方・縮め方）をわざと変えた時だけ、なぜ変わるのが正しいかを書いて直す。素体のデータも写しを持つので、組み込みの素体を直しても変わらない。
import { createHash } from 'node:crypto';
import { writePsdUint8Array, type Layer } from 'ag-psd';
import type { RGBAImage } from '../src/core/types.ts';
import type { BuildOptions, RigCharacter, RigSource, RigSourceLayer, RigTemplate, Vec2 } from '../src/rig/types.ts';

/** 比べる関数（前のコードでも今のコードでも同じ形）。 */
export interface ReadApi {
  sourceFromPsd(bytes: Uint8Array, name: string): RigSource;
  limitSource(s: RigSource, maxSide?: number): RigSource;
  buildCharacter(s: RigSource, t: RigTemplate, o: BuildOptions): { character: RigCharacter; notes: string[] };
  addVariants(c: RigCharacter, t: RigTemplate, s: RigSource, label: string): { character: RigCharacter; added: number; notes: string[] };
}
export const LEGACY: Readonly<Record<string, string>> = {
  全身を読む: '85ee3a627594974b',
  縮める: '8ee6b1915056284a',
  全身を組む: 'e79f75d18e0b85be',
  全身を足す: '0736de071f2b5bcf',
  名前だけ: '5a0ee1cc6806f810',
  グループ: 'b9483881a31f792c',
  入れ子: 'c3fa18ccad16c79d',
  '乱数の PSD を読む': '5790f646c046475c',
};

// ---- 素体（da43968 の写し）------------------------------------------------------------------------

function template(head: Omit<RigTemplate, 'joints' | 'version' | 'name' | 'builtin'>, rows: string): RigTemplate {
  const joints: Record<string, Vec2> = {};
  for (const row of rows.split(',')) { const [id, x, y] = row.split(' '); joints[id] = { x: Number(x), y: Number(y) }; }
  return { version: 1, name: head.id, builtin: true, ...head, joints };
}
const TEMPLATES: readonly RigTemplate[] = [
  template({ id: 'front-sd', family: 'humanoid', view: 'front', width: 512, height: 512 },
    'root 256 486,hip 256 340,chest 256 300,neck 256 258,head 256 236,eyeL 216 168,eyeR 296 168,browL 216 140,browR 296 140,mouth 256 205,jaw 256 215.85,earL 200 96,earR 312 96,hairBack 256 62,hairSideL 178 125,hairSideR 334 125,hairFront 256 48,armUpperL 208 272,armLowerL 190 320,handL 180 362,armUpperR 304 272,armLowerR 322 320,handR 332 362,legUpperL 236 348,legLowerL 233 410,footL 232 462,legUpperR 276 348,legLowerR 279 410,footR 280 462,skirt 256 345,tail 256 352,tailMid 256 380.7,tailTip 256 409.4,cape 256 268'),
  template({ id: 'quarter-standard', family: 'humanoid', view: 'quarter', width: 600, height: 900, z: { armUpperR: 92, armLowerR: 93, handR: 94, itemR: 95, legUpperR: 40, legLowerR: 50, footR: 60, legUpperL: 112, legLowerL: 114, footL: 116 } },
    'root 300 860,hip 298 480,chest 298 400,neck 300 215,head 304 178,eyeL 294 119,eyeR 340 118,browL 294 99,browR 340 98,mouth 322 152,jaw 307.6 161.1,earL 290 78.8,earR 354.4 78.4,hairBack 292 62,hairSideL 252 88,hairSideR 346 88,hairFront 310 52,armUpperL 244 240,armLowerL 230 400,handL 232 547,armUpperR 350 236,armLowerR 364 392,handR 378 534,legUpperL 274 494,legLowerL 272 676,footL 264 838,legUpperR 324 490,legLowerR 330 664,footR 326 818,skirt 298 490,tail 282 500,tailMid 282 592.753,tailTip 282 685.505,cape 292 228'),
  template({ id: 'side-standard', family: 'humanoid', view: 'side', width: 600, height: 900, z: { armUpperL: 95, armLowerL: 96, handL: 97, itemL: 98, legUpperR: 125, legLowerR: 126, footR: 127 } },
    'root 300 860,hip 298 480,chest 298 400,neck 300 215,head 306 178,eyeL 350 120,eyeR 338 120,browL 350 100,browR 338 100,mouth 346 153,jaw 314 161.75,earL 350 79.2,earR 350 79.2,hairBack 278 62,hairSideL 306 88,hairSideR 312 88,hairFront 334 52,armUpperL 296 238,armLowerL 290 398,handL 286 545,armUpperR 304 238,armLowerR 310 398,handR 316 545,legUpperL 292 492,legLowerL 286 672,footL 284 835,legUpperR 306 492,legLowerR 312 672,footR 314 835,skirt 298 490,tail 286 500,tailMid 286 592.753,tailTip 286 685.505,cape 292 228'),
  template({ id: 'quad-sd', family: 'quadruped', view: 'side', width: 640, height: 560, z: { legUpperL: 40, legLowerL: 42, footL: 44, armUpperL: 50, armLowerL: 52, handL: 54, itemL: 56, tailTip: 26, tailMid: 28, tail: 30, hips: 116, neck: 118, body: 120, hairBack: 122, bodyAcc: 124, legUpperR: 130, legLowerR: 132, footR: 134, armUpperR: 140, armLowerR: 142, handR: 144, itemR: 146, animalEarR: 352 } },
    'root 280 524,hip 196 374,chest 276 372,neck 346 346,head 392 302,eyeL 462 216,eyeR 450 216,browL 462 184,browR 450 184,mouth 477 270,jaw 440 284,earL 414 116,earR 370 124,hairBack 350 240,hairSideL 390 200,hairSideR 390 200,hairFront 408 92,armUpperL 348 408,armLowerL 340 446,handL 346 482,armUpperR 328 412,armLowerR 318 450,handR 324 486,legUpperL 218 404,legLowerL 232 446,footL 214 480,legUpperR 198 408,legLowerR 212 450,footR 194 484,skirt 196 380,tail 160 358,tailMid 112 330,tailTip 72 276,cape 330 340'),
];

// ---- 絵（四角と楕円だけ。左右に分かれた 1 枚・離れた点・色の設定は入れない）--------------------------

const cache = new Map<string, RGBAImage>();
function blob(w: number, h: number, round: boolean, color: number): RGBAImage {
  const key = [w, h, round, color].join(), old = cache.get(key);
  if (old) return old;
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    if (!round || ((x + 0.5 - w / 2) / (w / 2)) ** 2 + ((y + 0.5 - h / 2) / (h / 2)) ** 2 <= 1) data.set([40 + color * 23, 200 - color * 17, 60 + color * 9, round && (x + y) % 7 === 0 ? 200 : 255], (y * w + x) * 4);
  }
  const img = { data, width: w, height: h };
  cache.set(key, img);
  return img;
}
/** 全身の揃った PSD（512×512）: スロットの名前のグループに「基本」と替え絵。[名前, x, y, 幅, 高さ, 丸いか, 替え絵の名前]。上（手前）から順。 */
const BODY: readonly (readonly [string, number, number, number, number, boolean, string?])[] = [
  ['前髪', 172, 52, 168, 60, true, 'ショート'], ['横髪（右）', 322, 108, 24, 110, true], ['横髪（左）', 166, 108, 24, 110, true], ['眉（右）', 282, 134, 30, 8, false], ['眉（左）', 200, 134, 30, 8, false],
  ['目（右）', 278, 148, 36, 40, true, '閉じ目'], ['目（左）', 198, 148, 36, 40, true, '閉じ目'], ['口', 244, 198, 26, 14, true, '開き'], ['頭', 170, 58, 172, 184, true],
  ['手（右）', 320, 352, 28, 32, true], ['前腕（右）', 312, 308, 26, 60, true], ['上腕（右）', 292, 260, 32, 66, true], ['手（左）', 164, 352, 28, 32, true], ['前腕（左）', 174, 308, 26, 60, true], ['上腕（左）', 190, 260, 32, 66, true],
  ['胴体', 208, 250, 96, 104, false, '私服'], ['腰', 212, 330, 88, 40, false], ['首', 240, 228, 32, 40, false], ['足（右）', 262, 452, 44, 34, true], ['すね（右）', 264, 398, 32, 70, true], ['太もも（右）', 258, 336, 38, 78, true],
  ['足（左）', 206, 452, 44, 34, true], ['すね（左）', 216, 398, 32, 70, true], ['太もも（左）', 216, 336, 38, 78, true], ['後ろ髪', 158, 48, 196, 214, true], ['ガイド', 0, 0, 512, 512, false],
];
function bodyPsd(): Uint8Array {
  const children = [...BODY].reverse().map(([name, x, y, w, h, round, alt], i): Layer => {
    const one = (label: string, hidden: boolean, color: number): Layer => { const m = blob(w, h, round, color); return { name: label, left: x, top: y, ...(hidden ? { hidden } : {}), imageData: { data: m.data, width: w, height: h } }; };
    return { name, opened: true, children: [...(alt ? [one(alt, true, (i + 5) % 10)] : []), one('基本', false, i % 10)] };
  });
  return writePsdUint8Array({ width: 512, height: 512, children }, { noBackground: true });
}

/** 前の辞書でも今の辞書でも、同じスロットに読める名前。 */
const WORDS = ['前髪', '後ろ髪', '横髪（左）', '横髪（右）', '横髪', 'もみあげ左', '頭', '顔', '目（左）', '目（右）', '目', '眉（左）', '眉（右）', '眉', '口', '鼻', '耳（左）', '耳（右）', '耳', '首', '胴体', '腰', 'スカート',
  '上腕（左）', '上腕（右）', '前腕（左）', '前腕（右）', '手（左）', '手（右）', '手', '腕', '腕（左）', '右腕', '太もも（左）', '太もも（右）', 'すね（左）', 'すね（右）', '足（左）', '足（右）', '足', '足先', '脚', '左脚', 'しっぽ', 'マント', '持ち物（左）', '武器', '帽子', '頭の飾り', '体の飾り',
  '動物の耳（左）', '動物の耳（右）', '動物の耳', '前脚', '後ろ脚', '前足', 'eye_L', 'hair_front', 'torso', 'hand_r', 'mouth/Open', '前髪/ロング', '目（左）/閉じ目', '目／笑顔', '腕（手前）', '腕（奥）', '足（手前）', '脚（奥）'];
/** どちらの辞書でも読めない名前（グループの子にはこれだけを使う。子の名前がスロットに読める時は、今は子の名前が勝つ = §6.2 でわざと変えた所）。 */
const OTHER = ['レイヤー 1', 'foo', '線画', 'ガイド', 'メモ', '#x', '小物', '閉じ目', '開き', '笑顔', '基本', 'あ', '怒り'];

type Mode = '名前だけ' | 'グループ' | '入れ子';

export function legacyDigest(api: ReadApi): Record<string, string> {
  let seed = 20260914;
  // mulberry32。はじめは「1103515245 を掛けて 31 ビットに切る」式だったが、掛け算が 2^53 を超えて下の桁が落ち、2,497 回の後は 10,466 回ごとに
  // 同じ並びへ戻っていた（下の 780 件と 120 件の多くが、同じ絵の繰り返しになる）。乱数の 4 つの値は、式を替えた後に、同じ da43968 のコードで出し直した
  const rnd = (): number => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const int = (a: number, b: number): number => a + Math.floor(rnd() * (b - a + 1));
  const pick = <T>(l: readonly T[]): T => l[int(0, l.length - 1)];

  const memo = new WeakMap<object, string>();
  const pixels = (d: Uint8ClampedArray): string => { let h = memo.get(d); if (!h) { h = createHash('sha1').update(new Uint8Array(d.buffer, d.byteOffset, d.byteLength)).digest('hex'); memo.set(d, h); } return h; };
  const sorted = (o: object): object => Object.fromEntries(Object.entries(o).sort(([a], [b]) => (a < b ? -1 : 1)));
  /** 絵は画素の要約に・数は 100 万分の 1 までに丸めた文字列。 */
  const plain = (v: unknown): string => JSON.stringify(v, (_k, x) => (typeof x === 'number' ? Math.round(x * 1e6) / 1e6 : x && x.data instanceof Uint8ClampedArray ? `${x.width}x${x.height}:${pixels(x.data)}` : x));
  const out: Record<string, string> = {};
  const total = new Map<string, ReturnType<typeof createHash>>();
  const add = (key: string, v: unknown): void => { let h = total.get(key); if (!h) { h = createHash('sha1'); total.set(key, h); } h.update(plain(v) + '\n'); };
  const char = (c: RigCharacter): object => ({ ...c, slotOrder: Object.keys(c.slots), joints: sorted(c.joints), z: sorted(c.z) });
  /** 投げた時は、そのコードを結果とみなす。 */
  const attempt = <T>(f: () => T): T | { error: string } => { try { return f(); } catch (e) { return { error: String((e as { code?: unknown }).code ?? e) }; } };

  // ---- 全身の揃った PSD ----
  const body = api.sourceFromPsd(bodyPsd(), '全身');
  add('全身を読む', body);
  for (const side of [400, 333, 128]) add('縮める', api.limitSource(body, side));
  const pad: RigSource = { ...body, width: body.width + 160, height: body.height + 40, layers: body.layers.map((l) => ({ ...l, x: l.x + 90, y: l.y + 20 })) };
  for (const t of TEMPLATES) for (const s of [body, pad]) {
    for (const splitLimbs of [false, true]) for (const fillHidden of [false, true]) for (const joints of ['template', 'fit', 'auto'] as const) {
      const r = api.buildCharacter(s, t, { splitLimbs, fillHidden, joints });
      add('全身を組む', [char(r.character), r.notes]);
    }
    const base = api.buildCharacter(body, t, { splitLimbs: true, fillHidden: false, joints: 'template' }).character;
    for (const c of [base, { ...base, slots: {} }]) { const r = api.addVariants(c, t, s, '替え'); add('全身を足す', [char(r.character), r.added, r.notes]); }
  }

  // ---- 乱数の名前と並び ----
  const randomSource = (mode: Mode): RigSource => {
    const width = pick([200, 300, 400]), height = pick([300, 400, 500]), n = int(1, 16), any = [...WORDS, ...OTHER];
    const layers: RigSourceLayer[] = [];
    let path: string[] = [];
    for (let i = 0; i < n; i++) {
      if (mode !== '名前だけ' && rnd() < 0.3) path = rnd() < 0.5 ? [] : mode === 'グループ' || rnd() < 0.8 ? [pick(any)] : [pick(any), pick(any)];
      const w = int(4, 14) * 4, h = int(4, 16) * 4, name = path.length === 0 && rnd() < 0.75 ? pick(WORDS) : pick(OTHER);
      const kind = rnd() < 0.06 ? pick(['hair', 'face', 'eye', 'mouth', 'ear', 'body', 'arm', 'leg', 'accessory', 'custom'] as const) : undefined;
      layers.push({ name, path: [...path], image: blob(w, h, rnd() < 0.5, int(0, 9)), x: int(0, width - w), y: int(0, height - h), hidden: rnd() < 0.2, ...(kind ? { kind } : {}) });
    }
    return { name: '乱数', width, height, layers, scale: 1, skipped: int(0, 2), ...(rnd() < 0.05 ? { keepOrder: true } : {}) };
  };
  for (const mode of ['名前だけ', 'グループ', '入れ子'] as const) for (let i = 0; i < 260; i++) {
    const t = pick(TEMPLATES), s = randomSource(mode), more = randomSource(mode);
    const o: BuildOptions = { splitLimbs: rnd() < 0.3, fillHidden: rnd() < 0.1, joints: pick(['template', 'fit', 'auto'] as const) };
    const r = attempt(() => api.buildCharacter(s, t, o));
    if ('error' in r) { add(mode, r); continue; }
    const q = attempt(() => api.addVariants(r.character, t, more, '替え'));
    add(mode, [char(r.character), r.notes, 'error' in q ? q : [char(q.character), q.added, q.notes]]);
  }

  // ---- 乱数の PSD（グループ・非表示・不透明度・はみ出し・空のレイヤー）----
  for (let i = 0; i < 120; i++) {
    const s = randomSource('名前だけ');
    const kids = s.layers.map((l): Layer => {
      const blank = rnd() < 0.05, out2 = rnd() < 0.15;
      return { name: l.name, left: l.x - (out2 ? int(0, 60) : 0), top: l.y + (out2 ? int(0, 40) : 0), hidden: l.hidden, ...(rnd() < 0.2 ? { opacity: int(1, 9) / 10 } : {}), imageData: blank ? { data: new Uint8ClampedArray(400), width: 10, height: 10 } : { data: l.image.data, width: l.image.width, height: l.image.height } };
    });
    const children: Layer[] = [];
    while (kids.length > 0) {
      const part = kids.splice(0, int(1, 4));
      if (rnd() < 0.5) children.push({ name: pick([...WORDS, ...OTHER]), hidden: rnd() < 0.1, opened: true, ...(rnd() < 0.2 ? { opacity: int(2, 9) / 10 } : {}), children: part }); else children.push(...part);
    }
    const bytes = writePsdUint8Array({ width: s.width, height: s.height, children }, { noBackground: true });
    add('乱数の PSD を読む', attempt(() => api.sourceFromPsd(bytes, 'x')));
  }

  for (const [k, h] of total) out[k] = h.digest('hex').slice(0, 16);
  return out;
}
