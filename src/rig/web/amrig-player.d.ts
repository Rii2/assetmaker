// amrig-player.js の型（形式の正本は docs/assetmaker/game-contract.md）。

/** [時刻（秒）, 値, 次のキーまでの変わり方（省略 = inOut）]。配列なら自由な曲線 [x1, y1, x2, y2]（CSS の cubic-bezier と同じ）。 */
export type RigKey = [number, number] | [number, number, 'linear' | 'in' | 'out' | 'inOut' | 'step' | [number, number, number, number]];
export type RigTag = 'closed' | 'open';
export type RigShape = 'a' | 'i' | 'u' | 'e' | 'o' | 'n';
/**
 * 絵の差し替えのキー [時刻, 印, 口の形, 開き具合, 名前]（後ろの省略できる物は省く。形・開き具合の null = 決めない）。
 * 名前: 文字列 = その名前の絵・false = 何も出さない・無し = 決めない。
 */
export type RigTagKey = [number, RigTag | null] | [number, RigTag | null, RigShape | null] | [number, RigTag | null, RigShape | null, number | null]
  | [number, RigTag | null, RigShape | null, number | null, string | false];
export type RigMat = [number, number, number, number, number, number];

export interface RigDocImage {
  id: string;
  name: string;
  tag: RigTag | null;
  /** 名前から読んだ口の形と、半分だけ開いた絵の印（要る書き出しにだけ付く）。 */
  shape?: RigShape;
  half?: boolean;
  /** pages の番号。 */
  page: number;
  /** ページの中の [x, y, w, h]（画素）。 */
  src: [number, number, number, number];
  /** 基準の姿勢のキャンバスでの [x, y, w, h]。 */
  at: [number, number, number, number];
  /** 不透明な所の凸包 [x0, y0, x1, y1, …]（キャンバスの座標）。接地する動きがあるときだけ。 */
  hull?: number[];
}
export interface RigDocBone { id: string; name: string; parent: string | null; x: number; y: number; /** 動いている間いつも足す角度。 */ rot?: number; sway?: { k: number; c: number; inertia: number; max: number } }
export interface RigDocSlot { id: string; name: string; bone: string; z: number; /** 入れられる絵の id。 */ images: string[]; /** 最初に出す絵。 */ use: string | null; /** use が、入れていない色違いスキンの写しの時の、同じ色の写しの id（形や名前で絵を指す動きのあるスロットにだけ付く。空 = 塗った絵だけで、対になる写しは無い）。 */ alts?: string[] }
export interface RigDocSkin { id: string; name: string; pick: Record<string, string | null>; /** スロット → 同じ色の写しの id（空は RigDocSlot.alts と同じ意味）。 */ alts?: Record<string, string[]> }
export interface RigDocMotion {
  id: string;
  name: string;
  duration: number;
  loop: boolean;
  ground?: boolean;
  bones: Record<string, Partial<Record<'rot' | 'tx' | 'ty' | 'sx' | 'sy', RigKey[]>>>;
  /** 目の骨の sy の内訳（いつもの顔が半目・見開きのキャラクターと、まぶたを動かす動きにだけ付く）: lid = まぶたの分（目の絵だけに掛ける。「閉じ」の絵と、目の骨に付けたほかのパーツには掛けない）・sy = それを除いた分（無ければ 1）。 */
  lids?: Record<string, { lid: RigKey[]; sy?: RigKey[] }>;
  slots?: Record<string, { alpha?: RigKey[]; tag?: RigTagKey[]; z?: [number, number][] }>;
  events?: { t: number; name: string }[];
}
export interface RigDoc {
  format: 'assetmaker-rig';
  version: 1;
  /** 再生に要る追加の機能（今は無い）。知らない物があれば再生プログラムは断る。 */
  needs?: string[];
  name: string;
  view: string;
  size: { w: number; h: number };
  /** 足もと（draw の x・y が来る所）。 */
  origin: { x: number; y: number };
  /** 腰 → 首の長さ。tx・ty の 1。 */
  unit: number;
  /** 絵の縮尺（ページの画素 ÷ キャンバスの画素）。 */
  scale: number;
  /** 全部の動きで絵が届く範囲（足もとが 0,0）。 */
  bounds: { x: number; y: number; w: number; h: number };
  pages: { image: string; w: number; h: number }[];
  bones: RigDocBone[];
  slots: RigDocSlot[];
  images: RigDocImage[];
  skins: RigDocSkin[];
  motions: RigDocMotion[];
  /** 接地の測り方（無ければ、全部の絵の一番低い点）。skip = 数えないスロット（しっぽと、しっぽに付けたパーツ）・lift = 頭が地面より下へ出たら、この骨を max 度まで起こす（四足）。 */
  ground?: { skip?: string[]; lift?: { bone: string; slots: string[]; max: number } };
  auto: { breath: number; blink: number; sway: number; eyes: { slot: string; bone: string }[]; brace?: Record<string, number> };
}

export interface RigItem { slot: string; image: RigDocImage; matrix: RigMat; alpha: number; z: number; i: number }
export interface RigDrawOptions { scale?: number; flipX?: boolean; rotation?: number; alpha?: number }
export interface RigPlayOptions { fade?: number; loop?: boolean; speed?: number; then?: string; layer?: number; bones?: string[]; restart?: boolean }
export interface RigCreateOptions { skin?: string; play?: string | null; seed?: number; drag?: number; auto?: Partial<{ breath: number; blink: number; sway: number }> }
export type RigEventType = 'event' | 'loop' | 'end';
export interface RigPlayerEvent { motion: string; layer: number; name?: string; time?: number }

export class RigAsset {
  constructor(doc: RigDoc, pages?: unknown[]);
  readonly doc: RigDoc;
  readonly name: string;
  readonly pages: unknown[];
  readonly bones: RigDocBone[];
  readonly slots: RigDocSlot[];
  readonly skins: RigDocSkin[];
  readonly motions: RigDocMotion[];
  motion(key: string): RigDocMotion | null;
  skin(key: string): RigDocSkin | null;
  slot(key: string): RigDocSlot | null;
  image(id: string): RigDocImage | null;
  variants(slotKey: string): RigDocImage[];
  addImage(slotKey: string, o: { name?: string; image: { width: number; height: number }; x: number; y: number; w?: number; h?: number }): string;
  create(options?: RigCreateOptions): RigCharacter;
}
export class RigCharacter {
  constructor(asset: RigAsset, options?: RigCreateOptions);
  readonly asset: RigAsset;
  auto: { breath: number; blink: number; sway: number };
  speed: number;
  drag: number;
  play(name: string, options?: RigPlayOptions): boolean;
  stop(layer: number, options?: { fade?: number }): void;
  playing(layer?: number): string | null;
  time(layer?: number): number;
  seek(time: number, layer?: number): void;
  on(type: RigEventType, fn: (e: RigPlayerEvent) => void): () => void;
  setSkin(key: string): boolean;
  setSlot(slot: string, image: string | null): boolean;
  look(): Record<string, string | null>;
  setLook(look: Record<string, string | null>): void;
  moveTo(x: number, options?: { scale?: number; flipX?: boolean }): void;
  update(dt: number): void;
  items(): RigItem[];
  draw(ctx: unknown, x: number, y: number, options?: RigDrawOptions): void;
  point(bone: string, options?: { scale?: number; flipX?: boolean }): { x: number; y: number } | null;
}
export function load(source: string | RigDoc, options?: { image?(name: string): string }): Promise<RigAsset>;
export const VERSION: number;
