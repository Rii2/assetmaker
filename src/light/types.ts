/**
 * 立体感（ノーマルマップ）と照明の型。契約は docs/assetmaker/light-contract.md。DOM なし。
 *
 * ノーマルマップは保存しない。絵と「立体感の設定」から、いつも同じ物を作り直す（作品のファイルが重くならず、絵を直しても古い物が残らない）。
 */
import type { RGBAImage } from '../core/types.ts';

export const clampNum = (v: unknown, lo: number, hi: number, d: number): number => (typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d);

// ---- 立体感 --------------------------------------------------------------------------------

export interface Relief {
  /** 立体の強さ（0 = 平ら・1 = 標準・2 = 強い）。 */
  readonly strength: number;
  /** 丸みの幅（0 = 縁だけ・1 = 全体がふくらむ）。 */
  readonly width: number;
  /** 線で分ける（0 = 1 つの塊・1 = 線で囲まれた所ごとにふくらむ）。 */
  readonly lines: number;
  /** 細かい凹凸（塗りの濃淡から）。 */
  readonly detail: number;
  /** なめらかさ。 */
  readonly smooth: number;
  /** キャラだけ: パーツごとの強さの倍率（スロットの id → 0〜2。書いていない所は 1）。 */
  readonly parts?: Readonly<Record<string, number>>;
}
export const RELIEF_DEFAULT: Relief = { strength: 1, width: 0.4, lines: 0.5, detail: 0.2, smooth: 0.25 };
/** 平ら（背景の絵の既定）。光の当たり方だけが変わり、凹凸は出ない。 */
export const RELIEF_FLAT: Relief = { ...RELIEF_DEFAULT, strength: 0 };
export const RELIEF_LOOKS: readonly { id: string; name: string; tip: string; relief: Relief }[] = [
  { id: 'normal', name: '標準', tip: '輪郭と線に沿って、ほどよくふくらみます', relief: RELIEF_DEFAULT },
  { id: 'puffy', name: 'ふっくら', tip: '全体が大きく丸くなります。ぬいぐるみや SD に', relief: { strength: 1.25, width: 0.85, lines: 0.35, detail: 0.05, smooth: 0.45 } },
  { id: 'crisp', name: 'くっきり', tip: '線と塗りの濃淡をはっきり起こします。毛並みや服のしわに', relief: { strength: 1.3, width: 0.25, lines: 0.75, detail: 0.6, smooth: 0.08 } },
  { id: 'thin', name: 'うすく', tip: '縁だけが少し立ちます。平らな絵柄をくずしたくないときに', relief: { strength: 0.55, width: 0.15, lines: 0.25, detail: 0.1, smooth: 0.3 } },
];
export const PART_MAX = 2;
export function cleanRelief(v: unknown): Relief | null {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>; const d = RELIEF_DEFAULT;
  const parts: Record<string, number> = {};
  if (typeof o.parts === 'object' && o.parts !== null && !Array.isArray(o.parts)) {
    for (const [k, x] of Object.entries(o.parts).slice(0, 200)) { const n = clampNum(x, 0, PART_MAX, 1); if (/^[A-Za-z][\w-]{0,63}$/.test(k) && n !== 1) parts[k] = n; }
  }
  return {
    strength: clampNum(o.strength, 0, 2, d.strength), width: clampNum(o.width, 0, 1, d.width), lines: clampNum(o.lines, 0, 1, d.lines), detail: clampNum(o.detail, 0, 1, d.detail), smooth: clampNum(o.smooth, 0, 1, d.smooth),
    ...(Object.keys(parts).length ? { parts } : {}),
  };
}
/** 同じ設定なら同じ文字列（覚えておく鍵）。 */
export const reliefKey = (r: Relief, slot?: string): string => [r.strength * (slot ? r.parts?.[slot] ?? 1 : 1), r.width, r.lines, r.detail, r.smooth].map((x) => Math.round(x * 1000)).join('_');

/** ノーマルマップ。RGB = 向き（OpenGL の決まり: 赤 = 右・緑 = 上・青 = 手前）・α = 255。絵全体と同じ範囲を覆う（画素の数は絵より少ないことがある）。 */
export type NormalMap = RGBAImage;

// ---- 光 ------------------------------------------------------------------------------------

/** point = 電球（まわりに広がる）・sun = 遠くの光（どこにも同じ向き）・spot = スポットライト（円すい）。 */
export type LightKind = 'point' | 'sun' | 'spot';
export type LightLook = 'soft' | 'toon';

/**
 * 1 コマぶんの、計算できる形にした光。場所と大きさは「枠の高さ = 1」の画面の座標（右と下が正）。
 * z は「この光は、描く物よりどれだけ手前か」を物ごとに出すための奥行き（小さいほど手前）。
 */
export interface FrameLight {
  readonly kind: LightKind;
  readonly x: number;
  readonly y: number;
  readonly depth: number;
  /** 届く広さ。 */
  readonly radius: number;
  /** 色 × 明るさ（0〜）。 */
  readonly r: number; readonly g: number; readonly b: number;
  /** sun: 光の来る向き（画面の向き・長さ 1 まで）。spot: 照らす向き（長さ 1）。 */
  readonly dx: number; readonly dy: number;
  /** spot: 円すいの半分の角度の cos（外側・内側）。 */
  readonly cosOut: number; readonly cosIn: number;
}
export interface FrameLighting {
  /** 周りの明るさ（色 × 明るさ）。 */
  readonly ambient: readonly [number, number, number];
  readonly lights: readonly FrameLight[];
  readonly look: LightLook;
  /** つや（0〜1）。 */
  readonly gloss: number;
}
/** 1 度に計算する光の数。 */
export const MAX_LIGHTS = 8;
