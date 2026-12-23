// Run with: node --experimental-strip-types --no-warnings tests/voice-mouth.test.ts
// 口の決まり（docs/assetmaker/pro-contract.md §2.1）の試験: 間引き（thinMouth）・時刻の分かる音素・声の無いセリフ・設定の直し。音は使わない。
import { MOUTH_OPTIONS, cleanMouthOptions, mouthFromPhones, mouthFromText, thinMouth, type MouthPiece } from '../src/voice/index.ts';
import type { MouthKey, MouthOptions, MouthShape, Phone } from '../src/voice/types.ts';
import { rng } from './voice-synth.ts';

let passes = 0;
let failures = 0;
function check(name: string, ok: boolean, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
  if (ok) passes++; else failures++;
}
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
const is = (name: string, got: string, want: string): void => check(name, got === want, got === want ? got : `出た物「${got}」 正しい物「${want}」`);
/** 口の列を短く書く: 'a:0.5:0.6 m:0.1 _:0.3' = 形:秒:開き具合。m = ま・ば・ぱ行の閉じ、_ = 間の閉じ、n = 訳の無い閉じ。 */
function pieces(s: string): MouthPiece[] {
  let t = 0;
  return s.split(' ').map((x) => {
    const [a, d, l] = x.split(':'); const at = t; t += Number(d);
    if (a === 'm') return { t: at, shape: 'n', level: 0, close: 'lips' };
    if (a === '_') return { t: at, shape: 'n', level: 0, close: 'rest' };
    return { t: at, shape: a as MouthShape, level: a === 'n' ? 0 : Number(l ?? 1) };
  });
}
/** 印 → 「コマの番号＋形＋開き具合（1 は略す）」の並び。形が無い印は O（開き）と -（閉じ）。 */
const show = (keys: readonly MouthKey[], fps: number): string => keys.map((k) => `${Math.round(k.t * fps)}${k.shape ?? (k.tag === 'open' ? 'O' : '-')}${k.level && k.level < 1 ? k.level : ''}`).join(' ');
const TEN: Partial<MouthOptions> = { fps: 10, hold: 1, lead: 0 }; // 1 コマ 0.1 秒・最短 1 コマ・先に動かさない
const thin = (s: string, duration: number, o: Partial<MouthOptions> = TEN): string => show(thinMouth(pieces(s), duration, o), o.fps ?? 24);

// ---- 間引き: 1 つずつの決まり ---------------------------------------------------------------------

is('コマの頭にそろう（0.23 秒の切り替えは、いちばん近い 2 コマ目の頭へ）', thin('a:0.23 i:0.37 _:0.2', 0.8), '0a 2i 6n');
is('同じコマの中では、長い物が勝つ', thin('a:0.2 u:0.06 i:0.04 e:0.2 _:0.1', 0.6), '0a 2u 3e 5n');
is('同じコマの中では、間の閉じを優先する（48% でも勝つ）', thin('a:0.2 i:0.052 _:0.048 e:0.2 _:0.1', 0.6), '0a 2n 3e 5n');
is('同じコマの中では、ま・ば・ぱ行の閉じを必ず優先する（15% でも勝つ）', thin('a:0.2 i:0.085 m:0.015 e:0.2 _:0.1', 0.6), '0a 2n 3e 5n');
const TWO = { ...TEN, hold: 2 };
is('最短のコマ数に足りない口は、長い方のとなりへ（前が長い）', thin('a:1 i:0.1 e:0.3 _:0.6', 2, TWO), '0a 11e 14n');
is('最短のコマ数に足りない口は、長い方のとなりへ（後ろが長い）', thin('a:0.3 i:0.1 e:1 _:0.6', 2, TWO), '0a 3e 14n');
is('訳の無い短い閉じは消える', thin('a:0.5 n:0.05 a:0.5 _:0.5', 1.55, TWO), '0a 10n');
is('ま・ば・ぱ行の閉じは、短くても 最短 − 1 コマで残る', thin('a:0.5 m:0.05 a:0.5 _:0.5', 1.55, TWO), '0a 5n 6a 10n');
is('ま・ば・ぱ行の閉じは、最短 1 コマの設定なら 1 コマで残る', thin('a:0.5 m:0.05 a:0.5 _:0.5', 1.55, TEN), '0a 5n 6a 10n');
is('ま・ば・ぱ行の閉じは、最短 3 コマの設定なら 2 コマで残る', thin('a:0.8 m:0.05 a:0.8 _:0.5', 2.15, { ...TEN, hold: 3 }), '0a 7n 9a 16n');
is('先に動かすコマ数だけ早まる', thin('_:0.5 a:0.5 _:0.5', 1.5, { ...TEN, lead: 2 }), '0n 3a 8n');
is('先に動かしても、0 より前へは出さない', thin('a:0.5 _:0.5', 1, { ...TEN, lead: 3 }), '0a 2n');
is('終わりは必ず閉じる（最後まで開いている声）', thin('a:2', 2, TWO), '0a 19n');
is('頭は必ず 0 秒（声が後から始まる）', show(thinMouth([{ t: 0.5, shape: 'a', level: 1 }], 1, TEN), 10), '0n 5a 9n');
is('同じ口が続けば 1 つにまとめる', thin('a:0.2 a:0.2 a:0.2 _:0.2', 0.8), '0a 6n');
is('形が同じで開き具合が違う物は、別の口', thin('a:0.3:1 a:0.3:0.4 _:0.2', 0.8), '0a 3a0.4 6n');
is('開き具合は 0.05 刻み・0.05〜1 の中', thin('a:0.2:0.333 i:0.2:0.001 u:0.2:7 _:0.2', 0.8), '0a0.35 2i0.05 4u 6n');
{
  const keys = thinMouth(pieces('a:0.3 i:0.1:0.3 e:0.3 m:0.1 o:0.4 _:0.3'), 1.5, { ...TEN, shapes: false });
  is('開け閉めだけ: 半分より小さい口は閉じ・形と開き具合は付けない', show(keys, 10), '0O 3- 4O 7- 8O 12-');
  check('開け閉めだけ: 印は t と tag だけ', keys.every((k) => same(Object.keys(k), ['t', 'tag'])));
  const run = thinMouth(pieces('a:0.3 i:0.3 u:0.3 e:0.3 _:0.3'), 1.5, { fps: 24, hold: 2, lead: 0, shapes: false });
  is('開け閉めだけ: 母音が続く所も、変わり目で小さく閉じる（開いたまま固まらない）', show(run, 24), '0O 6- 8O 13- 15O 21- 23O 29-');
}
{
  const full = thinMouth(pieces('a:0.3 m:0.1 i:0.3 _:0.3'), 1, TEN);
  check('印の形: { t, tag, shape, level }・閉じは level 0', same(full, [{ t: 0, tag: 'open', shape: 'a', level: 1 }, { t: 0.3, tag: 'closed', shape: 'n', level: 0 }, { t: 0.4, tag: 'open', shape: 'i', level: 1 }, { t: 0.7, tag: 'closed', shape: 'n', level: 0 }]), JSON.stringify(full));
  const plain = thinMouth([{ t: 0, shape: 'a', level: 1 }, { t: 0.5, shape: 'n', level: 0 }], 1); // close の印が無い物（マイクで録った口など）も渡せる
  is('設定を渡さなければ、標準の設定（24 コマ・最短 2・先に 1）', show(plain, 24), '0a 11n');
}

// ---- 間引き: 壊れた物・多すぎる物 ------------------------------------------------------------------

{
  const shut = '[{"t":0,"tag":"closed","shape":"n","level":0}]';
  check('口が 1 つも無ければ、閉じた印 1 つ', [thinMouth([], 1), thinMouth([], 0), thinMouth(pieces('a:1'), NaN), thinMouth(pieces('a:1'), -5), thinMouth(pieces('a:0.01'), 0.01)].every((k) => JSON.stringify(k) === shut));
  const bad = [{ t: NaN, shape: 'a', level: 1 }, null, { t: 0.2, shape: 'x', level: 1 }, { t: 0.4, shape: 'i', level: NaN }, { t: 0, shape: 'a', level: 1 }, { t: Infinity, shape: 'e', level: 1 }, { t: 0.7, shape: 'n', level: 0 }] as unknown as MouthPiece[];
  is('壊れた物を除き、順が逆でも並べ直す', show(thinMouth(bad, 1, TEN), 10), '0a 4i 7n');
  const given = pieces('i:0.3 a:0.3 _:0.3').reverse(); const copy = JSON.stringify(given); given.forEach((p) => Object.freeze(p)); Object.freeze(given);
  thinMouth(given, 0.9, TEN); check('渡した列を書き換えない', JSON.stringify(given) === copy);
  const r = rng(4); const busy = Array.from({ length: 72000 }, (_, i): MouthPiece => ({ t: i / 20, shape: (['a', 'i', 'u', 'e', 'o'] as const)[Math.floor(r() * 5)], level: r() }));
  const keys = thinMouth(busy, 3600, { fps: 60, hold: 1, lead: 0 }); const steps = keys.slice(1).map((k, i) => k.t - keys[i].t);
  check('1 時間しゃべり続けても、印は 4,000 個まで（最後まで動いている・終わりは閉じる）', keys.length <= 4000 && keys.length > 2500 && keys[keys.length - 2].t > 3590 && keys[keys.length - 1].tag === 'closed' && Math.min(...steps) > 0, `${keys.length} 個`);
}

// ---- 間引き: 乱数の列 1,000 本 --------------------------------------------------------------------

{
  const r = rng(20261223); const bad: string[] = []; let lips = 0; let kept = 0; let runs = 0;
  for (let q = 0; q < 1000; q++) {
    const fps = [8, 10, 12, 15, 23.976, 24, 25, 30, 60][Math.floor(r() * 9)]; const hold = 1 + Math.floor(r() * 6); const lead = Math.floor(r() * 4); const shapes = r() < 0.8;
    const duration = r() * 4; const list: MouthPiece[] = []; let t = r() < 0.5 ? 0 : r() * 0.3; const pace = 0.02 + r() * 0.25;
    while (t < duration) {
      const s = r();
      list.push(s < 0.15 ? { t, shape: 'n', level: 0, close: 'lips' } : s < 0.25 ? { t, shape: 'n', level: 0, close: 'rest' } : s < 0.3 ? { t, shape: 'n', level: 0 } : { t, shape: (['a', 'i', 'u', 'e', 'o'] as const)[Math.floor(r() * 5)], level: r() });
      t += pace * (0.2 + r() * 1.6);
    }
    const keys = thinMouth(list, duration, { fps, hold, lead, shapes }); const count = Math.max(1, Math.ceil(duration * fps - 1e-6)); const frame = keys.map((k) => k.t * fps);
    const say = (why: string): void => { bad.push(`${q}: ${why} ${fps}/${hold}/${lead} ${show(keys, fps)}`); };
    if (keys[0]?.t !== 0) say('頭が 0 でない');
    if (keys[keys.length - 1].tag !== 'closed') say('終わりが開いている');
    if (frame.some((f) => Math.abs(f - Math.round(f)) > 1e-6 || f > count - 1 + 1e-6)) say('コマの頭でない・長さの外');
    if (frame.some((f, i) => i > 0 && f <= frame[i - 1])) say('昇順でない');
    if (keys.some((k, i) => i > 0 && k.tag === keys[i - 1].tag && k.shape === keys[i - 1].shape && k.level === keys[i - 1].level)) say('同じ口が 2 つ');
    if (shapes ? keys.some((k) => (k.shape === 'n') !== (k.tag === 'closed') || (k.tag === 'closed' ? k.level !== 0 : !(k.level! >= 0.05 && k.level! <= 1 && Math.abs(k.level! * 20 - Math.round(k.level! * 20)) < 1e-9))) : keys.some((k) => 'shape' in k || 'level' in k)) say('形・印・開き具合が合わない');
    keys.forEach((k, i) => {
      if (i === keys.length - 1) return; // 最後の閉じは、声の終わりまで（1 コマでもよい）
      runs++; const long = Math.round(frame[i + 1] - frame[i]);
      if (long >= hold) return;
      // 短くてよいのは、ま・ば・ぱ行だけ（「んま」「、ま」のように閉じが続く所は、その全体で 1 つの閉じ）
      const near = list.some((p, j) => { let a = j; while (a > 0 && list[a - 1].shape === 'n') a--; return p.close === 'lips' && list[a].t * fps - lead < frame[i + 1] && (list[j + 1]?.t ?? duration) * fps - lead > frame[i]; });
      if (k.tag === 'open' || long < Math.max(1, hold - 1) || !near) say(`短い口（${long} コマ）`);
    });
    // ま・ば・ぱ行: 前後に開いた口を置ける所では、必ず閉じる
    list.forEach((p, j) => {
      const a = p.t * fps - lead; const b = (list[j + 1]?.t ?? duration) * fps - lead;
      if (p.close !== 'lips' || a < 2 * hold || b > count - 2 * hold || list.some((x, i) => i !== j && x.shape === 'n' && Math.abs(x.t - p.t) * fps < 3 * hold + 1)) return;
      lips++; const from = Math.max(0, Math.floor(a) - hold); const to = Math.ceil(b) + hold;
      if (keys.some((k, i) => k.tag === 'closed' && frame[i] < to && (frame[i + 1] ?? count) > from)) kept++;
    });
  }
  check('乱数の列 1,000 本: 昇順・コマの頭・最短のコマ・頭は 0・終わりは閉じ・形と印の対応が崩れない', !bad.length, bad.length ? `${bad.length} 件: ${bad.slice(0, 3).join(' ／ ')}` : `口 ${runs} 個を確かめた`);
  check('乱数の列 1,000 本: ほかの閉じから離れた ま・ば・ぱ行は、1 つも消えない', lips > 100 && kept === lips, `${kept}/${lips}`);
}

// ---- 時刻の分かる音素 ------------------------------------------------------------------------------

/** 'k:0.05 a:0.1' → 時刻つきの音素。 */
function phones(s: string): Phone[] { let t = 0; return s.split(' ').map((x) => { const [p, d] = x.split(':'); const at = t; t += Number(d); return { p, t: at, d: Number(d) }; }); }
const RAW: Partial<MouthOptions> = { fps: 50, hold: 1, lead: 0 }; // 決まりをそのまま見るための細かいコマ（1 コマ 0.02 秒）
const end = (list: readonly Phone[]): number => Math.max(0, ...list.map((x) => x.t + x.d));
const talk = (s: string, o: Partial<MouthOptions> = RAW): string => { const list = phones(s); return show(mouthFromPhones(list, end(list) + 0.1, o), o.fps ?? 24); };

is('母音は、その形', talk('a:0.1 i:0.1 u:0.1 e:0.1 o:0.1'), '0a 5i 10u 15e 20o 25n');
is('同じ母音が続く時は、1 つおきに 0.6 へ小さくして動きを残す（ああ・長音）', talk('a:0.1 a:0.1 a:0.1 a:0.1'), '0a 5a0.6 10a 15a0.6 20n');
is('無声の母音（大文字）は 0.35', talk('a:0.1 U:0.1 o:0.1 I:0.1'), '0a 5u0.35 10o 15i0.35 20n');
is('ま・ば・ぱ行は閉じる（拗音も）', ['m', 'b', 'p', 'my', 'by', 'py'].map((c) => talk(`a:0.1 ${c}:0.06 a:0.1`)).filter((x, i, all) => all.indexOf(x) === i).join(' ／ '), '0a 5n 8a 13n');
is('「ま・ば・ぱ行で閉じる」を切ると、ほかの子音と同じ', talk('a:0.1 m:0.06 i:0.1', { ...RAW, lips: false }), '0a 5i0.45 8i 13n');
is('わ・ふぁ行は、小さい「う」の口（0.35）', ['w', 'f'].map((c) => talk(`a:0.1 ${c}:0.06 a:0.1`)).filter((x, i, all) => all.indexOf(x) === i).join(' ／ '), '0a 5u0.35 8a 13n');
is('ほかの子音は、次の母音の形を 0.45 で先に作る（閉じない）', ['k', 's', 'sh', 't', 'n', 'h', 'r', 'y', 'g', 'z', 'ny', 'ch'].map((c) => talk(`a:0.1 ${c}:0.06 i:0.1`)).filter((x, i, all) => all.indexOf(x) === i).join(' ／ '), '0a 5i0.45 8i 13n');
is('消えるほど短い子音は、次の母音を早く始める', talk('a:0.2 r:0.02 i:0.2', { fps: 24, hold: 2, lead: 0 }), '0a 5i 10n');
is('「ん」は閉じる', talk('a:0.1 N:0.1 i:0.1'), '0a 5n 10i 15n');
is('母音にはさまれた 0.06 秒より短い「ん」は飛ばす', talk('a:0.1 N:0.04 i:0.1'), '0a 7i 12n');
is('短い「ん」でも、後ろが母音でなければ閉じる', talk('a:0.1 N:0.04 k:0.06 i:0.1'), '0a 5n 7i0.45 10i 15n');
is('「っ」は、直前の形を 0.3 で保つ', talk('a:0.1 cl:0.1 t:0.06 e:0.1'), '0a 5a0.3 10e0.45 13e 18n');
{
  const closings = (s: string, o: Partial<MouthOptions>): number => { const list = phones(s); return mouthFromPhones(list, end(list) + 0.3, o).filter((k, i, all) => k.tag === 'closed' && i > 0 && i < all.length - 1).length; };
  const words = { さんま: 's:0.09 a:0.1 N:0.08 m:0.06 a:0.12', がんばれ: 'g:0.05 a:0.09 N:0.07 b:0.05 a:0.09 r:0.03 e:0.12', しんぱい: 'sh:0.09 i:0.09 N:0.08 p:0.06 a:0.09 i:0.12', 'あ、まあ': 'a:0.12 pau:0.3 m:0.06 a:0.1 a:0.1' };
  const bad = Object.entries(words).flatMap(([w, s]) => [[12, 1], [12, 2], [24, 1], [24, 2], [24, 3], [30, 2], [60, 1], [60, 3]].map(([fps, hold]) => ({ w, fps, hold, n: closings(s, { fps, hold, lead: 0 }) }))).filter((x) => x.n !== 1);
  check('「んま」「んば」「、ま」: ひと続きに 1 回だけ閉じる（途中で口が開き直さない）', !bad.length, bad.slice(0, 5).map((x) => `${x.w} ${x.fps}/${x.hold} = ${x.n} 回`).join(' ／ '));
  is('「がんばれ」: 「ん」から閉じ始める（「ば」まで待たない）', talk(words['がんばれ'], { fps: 24, hold: 2, lead: 0 }), '0a 3n 6a 8e 12n');
}
is('間（pau）は閉じる', talk('a:0.1 pau:0.2 i:0.1'), '0a 5n 15i 20n');
is('音素の間が 0.03 秒より空いていれば閉じる', show(mouthFromPhones([{ p: 'a', t: 0, d: 0.1 }, { p: 'i', t: 0.2, d: 0.1 }], 0.4, RAW), 50), '0a 5n 10i 15n');
{
  const mame = phones('m:0.06 a:0.09 m:0.06 i:0.09 m:0.06 u:0.09 m:0.06 e:0.09 m:0.06 o:0.09');
  is('標準の設定（24 コマ・最短 2）でも、「まみむめも」は 5 回とも閉じて、5 つの母音が全部出る', mouthFromPhones(mame, 1).map((k) => k.shape).join(''), 'naninunenon');
  const odd = [{ p: 'i', t: 0.2, d: 0.1 }, { p: 'a', t: 0, d: 0.3 }, null, { p: 'u', t: NaN, d: 1 }, { p: 'e', t: 0.3, d: -1 }, { p: 5, t: 0, d: 1 }] as unknown as Phone[]; const copy = JSON.stringify(odd); Object.freeze(odd);
  is('順が逆・重なり・壊れた物: 後の音に譲り、落ちない', show(mouthFromPhones(odd, 0.4, RAW), 50), '0a 10i 15n');
  check('渡した音素を書き換えない', JSON.stringify(odd) === copy);
  is('知らない音素は、ほかの子音と同じ', talk('a:0.1 xx:0.06 i:0.1'), '0a 5i0.45 8i 13n');
  check('空・長さ 0 でも、閉じた印 1 つ', mouthFromPhones([], 1).length === 1 && mouthFromPhones(phones('a:0.1'), 0).length === 1);
}

// ---- 声の無いセリフ --------------------------------------------------------------------------------

/** 文 → 形の並び（同じ形が続く所は 1 つ。細かいコマで、間引きの影響を除く）。 */
const vowelsOf = (text: string, duration = 4): string => mouthFromText(text, duration, { fps: 60, hold: 1, lead: 0 }).filter((k) => k.shape === 'n' || k.level! > 0.5).map((k) => k.shape).join('').replace(/^n/, '').replace(/(.)\1+/g, '$1');
is('かなは、読めるとおりの母音', vowelsOf('あいうえお'), 'aiueon');
is('「こんにちは」（は は そのまま字の母音・同じ母音の続く所は 1 つに数える）', vowelsOf('こんにちは'), 'onian');
is('へ・を も、そのまま字の母音', vowelsOf('へを'), 'eon');
is('カタカナ・半角のカナも同じ', ['アメ', 'ｱﾒ', 'あめ'].map((x) => vowelsOf(x)).filter((x, i, all) => all.indexOf(x) === i).join(' ／ '), 'anen');
is('拗音は、後ろの小さい字の母音', ['きゃ', 'しゅ', 'ちょ', 'にゃ', 'りゅ', 'じょ'].map((x) => vowelsOf(x)).join(' '), 'an un on an un on');
is('外来の音（ふぁ・てぃ・うぇ）', ['ファ', 'ティ', 'ウェ'].map((x) => vowelsOf(x)).join(' '), 'an in en');
is('長音は、前の母音を伸ばす', vowelsOf('らーい'), 'ain');
is('まみむめも は、1 字ごとに閉じる', vowelsOf('まみむめも'), 'aninunenon');
is('間のすぐ後の「ま」で、口が一瞬開かない（最短 1 コマ）', show(mouthFromText('まみ', 2.3, { fps: 60, hold: 1, lead: 0 }), 60), '0n 7a 63n 67i 123n');
{
  const keys = mouthFromText('あっい', 3.3, { fps: 60, hold: 1, lead: 0 }); // 声の長さ 3 秒を 3 字で分ける。頭の 0.05 秒は閉じ
  is('促音は、前の形を 0.3 で保つ', keys.map((k) => `${k.shape}${k.level}`).join(' '), 'n0 a1 a0.3 i1 n0');
  const comma = mouthFromText('あ、い', 3.8, { fps: 60, hold: 1, lead: 0 }); // 長さの割り振り: 1 : 1.5 : 1（終わりの 0.3 秒を除いた 3.5 秒を分ける）
  check('句読点で閉じる・長さの割り振りは 字 1・読点 1.5', comma.map((k) => k.shape).join('') === 'nanin' && Math.abs(comma[2].t - 1.05) < 0.02 && Math.abs(comma[3].t - 2.55) < 0.02 && Math.abs(comma[4].t - 3.55) < 0.02, comma.map((k) => `${k.shape}@${k.t.toFixed(2)}`).join(' '));
  check('句点・感嘆符・点々でも閉じる', ['あ。い', 'あ！い', 'あ?い', 'あ…い'].every((x) => vowelsOf(x) === 'anin'));
}
{
  const a = '今日は良い天気だから、新しい世界の話をしよう。'; const b = '明日は悪い天気だから、古い宇宙の話をしよう。';
  check('漢字: 同じ文なら必ず同じ・違う漢字なら違う', same(mouthFromText(a, 4), mouthFromText(a, 4)) && !same(mouthFromText(a, 4), mouthFromText(b, 4)));
  const each = [...'山川空海花鳥風月東西南北人間世界'].map((c) => vowelsOf(c, 1)); // 1 字ずつ
  check('漢字 1 字は、1〜2 個の母音', each.every((x) => /^[aiueo]{1,2}n$/.test(x)) && each.some((x) => x.length === 3) && new Set(each).size > 5, each.join(' '));
  check('英数字にも口が付く', vowelsOf('ABC 123').length > 3, vowelsOf('ABC 123'));
  const keys = mouthFromText('むかしむかし、あるところに、おじいさんとおばあさんがいました。', 6); const last = keys[keys.length - 1];
  check('終わりは閉じている（0.3 秒の余韻）', last.tag === 'closed' && last.t <= 5.75 && keys.some((k) => k.tag === 'open' && k.t > 5), `最後の印 ${last.t.toFixed(2)} 秒`);
  check('記号だけ・空・長さ 0 / NaN: 閉じた印 1 つ', [mouthFromText('', 2), mouthFromText('  \n', 2), mouthFromText('★♪', 2), mouthFromText('あ', 0), mouthFromText('あ', NaN)].every((k) => k.length === 1 && k[0].tag === 'closed'));
  const long = mouthFromText('あいうえおかきくけこ'.repeat(1000), 900); check('1 万字でも 4,000 個まで', long.length <= 4000 && long.length > 1000, `${long.length} 個`);
}

// ---- 設定 ------------------------------------------------------------------------------------------

check('標準の設定: 24 コマ・最短 2・先に 1・ま行で閉じる・母音の形を使う', same(MOUTH_OPTIONS, { fps: 24, hold: 2, lead: 1, lips: true, shapes: true }));
check('設定: 足りない・型が違う物は標準の値', [undefined, null, 5, 'x', [], {}, { fps: '24', hold: NaN, lead: null, lips: 1, shapes: 'no' }].every((v) => same(cleanMouthOptions(v), MOUTH_OPTIONS)));
check('設定: 範囲の外は端へ・コマ数は整数へ', same(cleanMouthOptions({ fps: 1, hold: 0, lead: -3, lips: false, shapes: false }), { fps: 8, hold: 1, lead: 0, lips: false, shapes: false }) && same(cleanMouthOptions({ fps: 500, hold: 99, lead: 99 }), { fps: 60, hold: 6, lead: 3, lips: true, shapes: true }) && same(cleanMouthOptions({ fps: 23.976, hold: 2.6, lead: 0.4 }), { fps: 23.976, hold: 3, lead: 0, lips: true, shapes: true }));
check('設定: 余計な項目は持ち込まない', same(Object.keys(cleanMouthOptions({ fps: 12, evil: 1 })), ['fps', 'hold', 'lead', 'lips', 'shapes']));

console.log(`\n${passes} passed, ${failures} failed`);
if (failures) process.exit(1);
