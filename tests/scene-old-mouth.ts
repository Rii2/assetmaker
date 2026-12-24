// 試験の用意: 声の無いセリフの口を、形と開き具合（MouthKey の shape・level）が付く前の作り方に戻す。
// 今の guessMouth（src/scene/text.ts → src/voice/text.ts）は形も付けるので、サンプルの作品も「新しい項目の無い作品」ではなくなった（docs/assetmaker/pro-ui-spec.md §11.1）。
// 強化の前に保存した作品は、こちらの口を持っている。それが前と同じに動く・保存される事を見る試験（scene-pro・scene-pro-file）が使う。
import { guessMouth } from '../src/scene/text.ts';
import type { MouthKey, SceneProject } from '../src/scene/types.ts';

// ---- 変える前（abe2f46）の src/scene/text.ts の写し ----
const kana = (s: string): number => {
  let n = 0;
  for (const c of s) {
    if (/[ぁぃぅぇぉゃゅょゎァィゥェォャュョヮ\s]/u.test(c)) continue;
    if (/[、，,]/u.test(c)) n += 1.5;
    else if (/[。．.！!？?…‥]/u.test(c)) n += 2.5;
    else if (/[\p{sc=Han}]/u.test(c)) n += 1.9;
    else if (/[A-Za-z0-9]/u.test(c)) n += 0.7;
    else if (/[\p{L}ー]/u.test(c)) n += 1;
  }
  return n;
};
function oldGuess(text: string, duration: number): MouthKey[] {
  const out: MouthKey[] = [{ t: 0, tag: 'closed' }];
  const total = kana(text);
  if (total <= 0 || !(duration > 0)) return out;
  const talk = Math.max(0.2, duration - 0.3);
  let at = 0.05;
  for (const c of text) {
    const n = kana(c);
    if (n <= 0) continue;
    const d = (n / total) * talk;
    if (!/[、，,。．.！!？?…‥]/u.test(c)) {
      const beats = Math.max(1, Math.round(d / 0.15));
      for (let i = 0; i < beats; i++) out.push({ t: at + (d * i) / beats, tag: 'open' }, { t: at + (d * (i + 0.6)) / beats, tag: 'closed' });
    }
    at += d;
  }
  return out.filter((k) => k.t < duration);
}

/** 今の guessMouth が作った口だけを、前の口に替える（声の口・自分で決めた口・分けたカットの続きの口は、そのまま）。 */
export const oldMouths = (p: SceneProject): SceneProject => ({
  ...p, cuts: p.cuts.map((c) => ({ ...c, lines: c.lines.map((l) => (JSON.stringify(l.mouth) === JSON.stringify(guessMouth(l.text, l.duration)) ? { ...l, mouth: oldGuess(l.text, l.duration) } : l)) })),
});
