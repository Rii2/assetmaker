// 10 アニメの枠の、画面を触らない部分（拡張子の判定・失敗の文・ファイル名・絵を足す位置など）。Node で試験する（tests/rig-panel.test.ts）。
import type { RGBAImage } from '../core/types.ts';
import { addVariant, setActive } from './character.ts';
import { RIG_MAX_SIDE, RIG_NAME_MAX } from './types.ts';
import type { BuildOptions, Rect, RigCharacter, RigErrorCode, RigFamily, RigView } from './types.ts';

export type FileKind = 'psd' | 'amchar' | 'png' | 'other';

/** 拡張子（小文字）で分ける。 */
export function fileKind(name: string): FileKind {
  const m = /\.([A-Za-z0-9]+)$/.exec(name.trim());
  const ext = m ? m[1].toLowerCase() : '';
  if (ext === 'psd') return 'psd';
  if (ext === 'amchar') return 'amchar';
  if (ext === 'png') return 'png';
  return 'other';
}

export const UNSUPPORTED_FILE_TEXT = 'PSD・.amchar・PNG を入れられます';
export const UNSUPPORTED_ART_TEXT = '絵の差し替えには PSD を選びます';

const ERROR_TEXT: Record<RigErrorCode, string> = {
  cancelled: '中止しました',
  bad_file: 'この PSD は開けませんでした',
  too_large: '大きすぎます',
  empty: '絵のあるレイヤーがありません',
  unsupported: '新しい版で作られたファイルです',
  internal: '失敗しました。もう一度試してください',
};
const CODES = Object.keys(ERROR_TEXT) as RigErrorCode[];

/** 失敗の code を取り出す（RigError でなければ internal）。 */
export function errorCodeOf(err: unknown): RigErrorCode {
  if (typeof err === 'object' && err !== null) {
    const c = (err as { code?: unknown }).code;
    if (typeof c === 'string' && (CODES as string[]).includes(c)) return c as RigErrorCode;
  }
  return 'internal';
}
/** psd-build = 読めた PSD から組み立てる時。 */
export type ErrorContext = 'psd' | 'psd-build' | 'amchar' | 'png' | 'save' | 'export' | 'template';
/**
 * 段の中に出す 1 行。.amchar を開くときの bad_file は「PSD」と言わない。大きすぎる PSD は、読む側が何がどこまでかを書いて投げるので、その文のまま。
 * 書き出し（export）と素体の読み込み（template）は、投げた側の文（message）が理由そのもの（「このブラウザは動画を作れません」など）なのでそのまま出す。
 */
export function errorText(code: RigErrorCode, context?: ErrorContext, message?: string): string {
  if ((context === 'export' || context === 'template') && message && code !== 'internal' && code !== 'cancelled') return message;
  if (code === 'too_large' && context === 'psd' && message) return message;
  if (code === 'bad_file' && context === 'psd') return `${ERROR_TEXT.bad_file}。描いたソフトで、PSD に書き出し直してください`;
  if (code === 'empty' && context === 'psd') return `${ERROR_TEXT.empty}。レイヤーに分けた PSD を選んでください`;
  // 書き出した素体の PSD を描かずに開いたか、「ガイド」に描いた時
  if (code === 'empty' && context === 'psd-build') return `${ERROR_TEXT.empty}。名前の付いたレイヤー（「頭」「胴体」など）に描いてから、開いてください。「ガイド」に描いた絵は入りません`;
  if (code === 'too_large' && context === 'png') return '大きすぎます（長辺 4096px まで）';
  if (code === 'bad_file' && context === 'amchar') return 'この .amchar は開けませんでした';
  if (code === 'bad_file' && context === 'png') return 'この PNG は開けませんでした';
  if (code === 'empty' && context === 'png') return '絵のある部分がありません';
  return ERROR_TEXT[code];
}

/** ファイルの大きさの上限（読む前に断る）。PNG は 64 MB・.psd と .amchar は 512 MB。 */
export const MAX_PNG_BYTES = 64 * 1024 * 1024;
export const MAX_PACKAGE_BYTES = 512 * 1024 * 1024;
export const TOO_LARGE_FILE_TEXT = 'ファイルが大きすぎます（512 MB まで）。要らないレイヤーを消してから開いてください';
export function tooLargeFile(kind: FileKind, size: number): boolean {
  return size > (kind === 'png' ? MAX_PNG_BYTES : MAX_PACKAGE_BYTES);
}
/** 復号した絵の長辺が RIG_MAX_SIDE（4096）を超えるか。 */
export function tooLargeImage(img: { width: number; height: number }): boolean {
  return Math.max(img.width, img.height) > RIG_MAX_SIDE;
}

/** 名前の長さを整える（前後の空白を除き、40 字まで。サロゲートを割らない）。 */
export function clampName(s: string, max = RIG_NAME_MAX): string {
  return [...s.trim()].slice(0, max).join('');
}

/** ファイル名の使えない字を _ にする。 */
export function safeFileBase(name: string): string {
  const s = name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').replace(/[. ]+$/, '').trim();
  return s === '' ? 'character' : s;
}
export function amcharFileName(characterName: string): string {
  return `${safeFileBase(clampName(characterName))}.amchar`;
}
/** 拡張子を除いた名前（バリエーションの名前に使う）。 */
export function baseName(file: string): string {
  return clampName(file.replace(/^.*[\\/]/, '').replace(/\.[A-Za-z0-9]+$/, ''));
}

// ---- 取り込みの設定（localStorage） -----------------------------------------------------------

export const PREFS_KEY = 'assetmaker.rig.prefs';
/** 取り込みの設定。worker に渡す物（BuildOptions）と、画面だけが使う autoTemplate（素体を絵に合わせて選ぶか）。 */
export interface ImportPrefs extends BuildOptions { guess: boolean; order: 'auto' | 'template' | 'psd'; autoTemplate: boolean }
export const PREFS_DEFAULT: Readonly<ImportPrefs> = { splitLimbs: true, fillHidden: true, joints: 'auto', guess: true, order: 'auto', autoTemplate: true };
/** 保存した物・渡された物を正す。前の版の記録に無い項目は、初めの値。 */
export function cleanPrefs(v: unknown): ImportPrefs {
  const o = typeof v === 'object' && v !== null ? (v as Record<string, unknown>) : {};
  const on = (k: 'splitLimbs' | 'fillHidden' | 'guess' | 'autoTemplate'): boolean => (typeof o[k] === 'boolean' ? (o[k] as boolean) : PREFS_DEFAULT[k]);
  return {
    splitLimbs: on('splitLimbs'),
    fillHidden: on('fillHidden'),
    joints: o.joints === 'template' || o.joints === 'fit' || o.joints === 'auto' ? o.joints : PREFS_DEFAULT.joints,
    guess: on('guess'),
    order: o.order === 'template' || o.order === 'psd' || o.order === 'auto' ? o.order : PREFS_DEFAULT.order,
    autoTemplate: on('autoTemplate'),
  };
}
export function readPrefs(storage: Pick<Storage, 'getItem'> | null): ImportPrefs {
  try {
    const raw = storage?.getItem(PREFS_KEY);
    return cleanPrefs(raw ? JSON.parse(raw) : null);
  } catch { return { ...PREFS_DEFAULT }; }
}
/** worker に渡す形（画面だけの項目を外す）。08 のパーツからはこのまま。 */
export function buildOptions(p: BuildOptions): BuildOptions {
  const { splitLimbs, fillHidden, joints, guess, order } = p;
  return { splitLimbs, fillHidden, joints, ...(guess === undefined ? {} : { guess }), ...(order === undefined ? {} : { order }) };
}
/** PSD から取り込むときは「隠れた所を埋める」を使わない。 */
export function psdOptions(p: BuildOptions): BuildOptions { return { ...buildOptions(p), fillHidden: false }; }

// ---- 取り込んだ後の行き先 ---------------------------------------------------------------------

/** その骨格の型と向きの「待機」のアニメーション id。 */
export function idleIdFor(view: RigView, family: RigFamily = 'humanoid'): string {
  return family === 'quadruped' ? 'quad-idle' : view === 'side' ? 'side-idle' : 'idle';
}
/** 未割り当てが、PSD で隠してあった絵だけの時の、取り込みの知らせ（handler.ts の build が足す）。 */
export const hiddenNote = (n: number): string => `隠してあった絵 ${n} 枚は、② の未割り当てに在ります`;
/** 取り込んだ・開いた直後に開く段: 未割り当てがあれば ②、無ければ ③。隠してあった絵だけなら、見た目はそろっているので ③。notes = 取り込みの知らせ。 */
export function stepAfterLoad(c: RigCharacter, notes: readonly string[] = []): 2 | 3 { return c.loose.length > 0 && !notes.includes(hiddenNote(c.loose.length)) ? 2 : 3; }

// ---- 絵だけ差し替える（紙の縦横の比が違う PSD）の知らせ。replace-art.ts が足し、intake.ts が下の知らせの 1 件目に出す ----

/** 前の絵に合わせて置いた時。 */
export const PAPER_FIT = '紙の大きさが違うので、前の絵に合わせて置きました';
/** 縦横の比は同じでも、紙を広げた・絵を動かした PSD を、前の絵に合わせて置いた時。 */
export const PAPER_MOVED = '絵の位置が前とずれていたので、前の絵に合わせて置きました';
/** 合わせられなかった時。 */
export const PAPER_OFF = 'PSD の縦横の比が、今のキャラクターと違います。絵の位置がずれていたら、前と同じ大きさのキャンバスで書き出してください';

// ---- 元に戻す・やり直す --------------------------------------------------------------------------

export function undoTip(label: string | null): string { return label ? `元に戻す: ${label}（Ctrl+Z）` : '元に戻す（Ctrl+Z）'; }
export function redoTip(): string { return 'やり直す（Ctrl+Shift+Z）'; }

export interface KeyLike { key: string; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean; altKey: boolean }
/** Ctrl+Z = undo・Ctrl+Shift+Z / Ctrl+Y = redo。それ以外は null。 */
export function historyKey(e: KeyLike): 'undo' | 'redo' | null {
  if (!(e.ctrlKey || e.metaKey) || e.altKey) return null;
  const k = e.key.toLowerCase();
  if (k === 'z') return e.shiftKey ? 'redo' : 'undo';
  if (k === 'y' && !e.shiftKey) return 'redo';
  return null;
}

// ---- 絵を足す位置 -------------------------------------------------------------------------------

/** α > 0 の画素の外接（無ければ null）。 */
export function alphaBounds(img: RGBAImage): Rect | null {
  const { data, width: w, height: h } = img;
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let y = 0; y < h; y++) {
    const row = y * w * 4;
    for (let x = 0; x < w; x++) {
      if (data[row + x * 4 + 3] === 0) continue;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      y1 = y;
    }
  }
  return x1 < 0 ? null : { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
}
export function cropImage(img: RGBAImage, r: Rect): RGBAImage {
  if (r.x === 0 && r.y === 0 && r.w === img.width && r.h === img.height) return img;
  const out = new Uint8ClampedArray(r.w * r.h * 4);
  for (let y = 0; y < r.h; y++) {
    const s = ((r.y + y) * img.width + r.x) * 4;
    out.set(img.data.subarray(s, s + r.w * 4), y * r.w * 4);
  }
  return { data: out, width: r.w, height: r.h };
}

/**
 * 開いている画像を足す前に、変える大きさ（変えないなら null）。
 * 縦横の比がキャンバスと同じなら、拡大・縮小しただけの同じ構図とみてキャンバスの大きさにする（placeVariant が位置を保つのは同じ大きさのときだけ）。
 * 拡大・縮小の端数で 1 px ずれるので、1 px かつ 1% までの差は同じ比とみる。違う比の絵は、手で足した PNG と同じ扱い。
 */
export function fitToCanvas(canvas: { width: number; height: number }, img: { width: number; height: number }): { width: number; height: number } | null {
  if (img.width < 1 || img.height < 1 || (img.width === canvas.width && img.height === canvas.height)) return null;
  const want = (canvas.width * img.height) / canvas.height;
  const off = Math.abs(img.width - want);
  return off <= 1 && off <= want * 0.01 ? { width: canvas.width, height: canvas.height } : null;
}

export interface VariantPlacement { image: RGBAImage; x: number; y: number }
/**
 * PNG をバリエーションとして足す位置。透明の余白は切る。
 * キャンバスと同じ大きさならその位置のまま。違えば、切った絵の中心を target（今の絵の中心）に合わせる（target が無ければキャンバスの中心）。
 * 全部透明なら null。
 */
export function placeVariant(canvas: { width: number; height: number }, img: RGBAImage, target: { x: number; y: number } | null): VariantPlacement | null {
  const b = alphaBounds(img);
  if (!b) return null;
  const image = cropImage(img, b);
  if (img.width === canvas.width && img.height === canvas.height) return { image, x: b.x, y: b.y };
  const c = target ?? { x: canvas.width / 2, y: canvas.height / 2 };
  return { image, x: Math.round(c.x - b.w / 2), y: Math.round(c.y - b.h / 2) };
}

/**
 * 復号した PNG を、スロットのバリエーションとして足して選ぶ。c は**今の**キャラクター（復号を待つ間に変わるので、待つ前の物を渡さない）。
 * 足せなければ理由: empty = 全部透明・refused = スロットが無い・いっぱい。
 */
export function addPngVariant(c: RigCharacter, slotId: string, name: string, img: RGBAImage): { character: RigCharacter } | { fail: 'empty' | 'refused' } {
  const cur = c.slots[slotId];
  const att = cur && cur.active >= 0 ? cur.variants[cur.active] : cur?.variants[0];
  const placed = placeVariant(c, img, att ? { x: att.x + att.image.width / 2, y: att.y + att.image.height / 2 } : null);
  if (!placed) return { fail: 'empty' };
  const added = addVariant(c, slotId, name, placed.image, placed.x, placed.y);
  if (added === c) return { fail: 'refused' };
  return { character: setActive(added, slotId, added.slots[slotId].variants.length - 1) };
}

/** 「…」のメニューの、選べない項目。06・09 へ渡すには書き出し、絵の差し替えには読み込みが要るので、処理中は選べない。 */
export function menuDisabled(o: { character: boolean; busy: boolean }): { save: boolean; open: boolean; layers: boolean; art: boolean; batch: boolean; close: boolean } {
  const idle = o.character && !o.busy;
  return { save: !o.character, open: false, layers: !idle, art: !idle, batch: !idle, close: !o.character };
}

/** 確かめの文。 */
export const TO_LAYERS_MESSAGE = '今の絵を閉じて、キャラクターを PSD として開きます';
export const CLOSE_MESSAGE = '今のキャラクターを閉じますか。保存していない変更は消えます';
export const REPLACE_MESSAGE = '今のキャラクターを入れ替えますか。保存していない変更は消えます';
/** 編集していないキャラクターが居る時に PSD を開いた。 */
export const REPLACE_CLEAN_MESSAGE = '今のキャラクターを入れ替えますか';
