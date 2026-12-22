// 書き出しの「動きの呼び名」。ファイル名と Godot のアニメ名の両方で使う（純粋な関数）。
import type { RigAnimation } from '../types.ts';

/** ファイル名に使えない字を _ にする。 */
const WIN_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;
export const safeName = (s: string): string => {
  const n = s.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').replace(/^\.+$/, '_')
    .replace(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, '_') // 半分に切れた絵文字は URL にも UTF-8 にもできない
    .replace(/[. ]+$/, '') || '_'; // Windows は末尾の「.」と空白を落とす（フォルダの名前にすると、JSON の中の名前と食い違う）
  // Windows の予約名（拡張子付き・大小文字違いも）は末尾に _ を足す
  const dot = n.indexOf('.');
  const stem = dot < 0 ? n : n.slice(0, dot);
  return WIN_RESERVED.test(stem.replace(/ +$/, '')) ? stem + '_' + (dot < 0 ? '' : n.slice(dot)) : n;
};

/**
 * 動きごとの呼び名（id → 名前）。builtin は safe(id)、自分の動きは safe(name)（空白だけなら id）。
 * 重なったら（大文字小文字は同じ扱い）自分の動きに _2・_3… を付ける。builtin の名前を先に確保し、自分の動きは並び順。
 */
export function motionLabels(anims: readonly RigAnimation[]): Map<string, string> {
  const out = new Map<string, string>();
  const used = new Set<string>();
  for (const a of anims) if (a.builtin) { const n = safeName(a.id); out.set(a.id, n); used.add(n.toLowerCase()); }
  for (const a of anims) {
    if (a.builtin) continue;
    const t = (a.name ?? '').trim();
    const b = safeName(t === '' ? a.id : t);
    let n = b, i = 2;
    while (used.has(n.toLowerCase())) n = `${b}_${i++}`;
    used.add(n.toLowerCase());
    out.set(a.id, n);
  }
  return out;
}
