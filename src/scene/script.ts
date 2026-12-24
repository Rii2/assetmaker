// 台本（書いた文）からカットを作る。読み取り（parseScript）と組み立て（buildFromScript）。DOM なし・AI は使わない。
import { addActor, addCut, addLine, camera, cleanText, cutOf, editCut, fitCut, setCut, setCutDuration, setItem, setLine, shotTime } from './edit.ts';
import { spread } from './layouts.ts';
import { letters } from './text.ts';
import { CUT_MAX, CUT_MIN, SCENE_MAX_LINES } from './types.ts';
import type { Bubble, BubbleKind, SceneProject } from './types.ts';
import { samplePlace } from './view.ts';

export interface ScriptLine { who: string; text: string; tone: 'say' | 'shout' | 'think' }
export interface ScriptScene { title: string; lines: ScriptLine[] }
export interface Script { scenes: ScriptScene[]; people: string[]; /** 読み飛ばしたト書き。 */ notes: number }

const OPEN = '「『'; const CLOSE: Record<string, string> = { '「': '」', '『': '』' };
const NAME = /^[^\s「『」』。、！？!?:：（）()#＃]{1,16}$/u;
/** max 字までの文か。見た目の字の数は s.length を超えないので、短い文は数えない（letters は短い文でも 1 回 10〜20 マイクロ秒かかり、短い文が何万個も続く台本で止まって見える）。 */
const within = (s: string, max: number): boolean => s.length <= max || letters(s).length <= max;
/** 1 つのセリフが長いとき、文の切れ目で分ける（1 つ 60 字まで）。 */
export function splitLong(text: string, max = 60): string[] {
  if (within(text, max)) return [text];
  const parts = text.match(/[^。！？!?\n]+[。！？!?」』…]*\n?|[。！？!?\n]+/gu) ?? [text];
  const out: string[] = [];
  for (const s of parts) { const last = out[out.length - 1]; if (last !== undefined && within(last + s, max)) out[out.length - 1] += s; else out.push(s); }
  return out.flatMap((s) => { const cs = letters(s.trim()); return cs.length <= max ? [cs.join('')] : Array.from({ length: Math.ceil(cs.length / max) }, (_, i) => cs.slice(i * max, (i + 1) * max).join('')); }).filter(Boolean);
}
const toneOf = (t: string): ScriptLine['tone'] => (/^[（(].*[）)]$/su.test(t) ? 'think' : /(！！|!!|！？|!\?|ッ！|っ！|ー！)[」』]?$/u.test(t) ? 'shout' : 'say');
/** 話す人にしない見出し: 地の文（NA）と、音の指示。全角・小文字でも同じ。 */
const cueOf = (name: string): 'na' | 'sound' | null => { const k = name.length <= 16 ? name.normalize('NFKC').toUpperCase() : ''; return k === 'NA' ? 'na' : /^(音|(SE|BGM|効果音|音楽)\d*)$/u.test(k) ? 'sound' : null; };
const bare = (t: string): string => (/^[（(][^（(]*[）)]$/su.test(t) ? t.slice(1, -1).trim() : t);

/**
 * 読める書き方:
 *  場面の区切り  `# 題`・`【題】`・`○題`・`---`（題なし）・`第1話 …`・`シーン1 …`
 *  セリフ        `名前「…」`（次の行に続いてもよい）・`名前：…`・`名前: …`（文の中にかぎかっこが在っても、「：」の後ろは全部その人のセリフ）
 *  心の声        `名前（…）`（ほかの行に出てくる名前・出演者の名前・カタカナだけの名前）・`名前「（…）」`
 *  ト書き        行全体が（…）の物・`名前（小声で）「…」` のかっこ・`SE：…`・`BGM：…`・`効果音：…`・`音：…`・`音楽：…`・`SE（…）`・`SE …`・`SE1：…`（`音` だけは「：」と「」の形だけ。出演者にその名前の人が居れば、その人のセリフ） → 使わない
 *  その他の文    ナレーション（`NA：…` も）
 */
export function parseScript(src: string, cast: readonly string[] = []): Script {
  // 名前（…）は、ほかの行か出演者にその名前があるときだけ心の声と読む。後ろの行で初めて名前が出ることもあるので、2 回読む（1 回目は名前だけを集める）
  const first = readScript(src, cast, true);
  return readScript(src, [...cast, ...first.people]);
}
/** かっこの中を除いた名前。 */
const plain = (s: string): string => s.replace(/[（(][^）)]*[）)]/gu, '').trim();
/** 「名前：」の後ろが、かぎかっこ 1 つ（前後のト書きと句読点は数えない）だけか。閉じずに次の行へ続く物も。 */
function quoteOnly(t: string): boolean {
  const s = t.replace(/^(?:[（(][^）)]*[）)][\s　]*)+/u, ''); const open = s[0]; const close = CLOSE[open]; let n = 0; let end = -1;
  if (!close) return false;
  for (let k = 0; k < s.length; k++) if (s[k] === open) n++; else if (s[k] === close && --n === 0 && end < 0) end = k;
  return n > 0 || /^[。、\s　]*(?:[（(].*[）)])?$/u.test(s.slice(end + 1));
}
function readScript(src: string, known: readonly string[], namesOnly = false): Script {
  const names = new Set(known); const cue = (name: string): 'na' | 'sound' | null => (names.has(name) ? null : cueOf(name));
  const scenes: ScriptScene[] = []; let cur: ScriptScene | null = null; const people: string[] = []; let notes = 0;
  const scene = (title: string): void => { if (cur && !cur.lines.length && !cur.title) cur.title = title; else { cur = { title, lines: [] }; scenes.push(cur); } };
  const push = (name: string, raw: string): void => {
    const text = raw.trim(); const who = /^(ナレ(ーション|ーター)?|語り手?|N|Ｎ)$/u.test(name) || cue(name) === 'na' ? '' : name;
    if (!text) return;
    if (!cur) scene('');
    if (who && !people.includes(who)) people.push(who);
    if (namesOnly) return;
    const tone = toneOf(text);
    for (const s of splitLong(tone === 'think' ? bare(text) : text)) if (s) cur!.lines.push({ who, text: s, tone });
  };
  const rows = src.replace(/\r\n?/g, '\n').split('\n');
  for (let i = 0; i < rows.length; i++) {
    const s = rows[i].trim();
    if (!s) continue;
    if (/^([-－ー―—*＊=＝]\s*){3,}$/u.test(s)) { cur = null; scene(''); continue; }
    const h = /^[#＃]+[\s　]*(.*)$/u.exec(s) ?? /^【(.+)】$/u.exec(s) ?? /^[○◯〇●■□◆◇][\s　]*(.+)$/u.exec(s) ?? /^((?:第[\d０-９一二三四五六七八九十百]+[話章場幕]|シーン[\s　]*[\d０-９]+|場面[\s　]*[\d０-９]+).{0,30})$/u.exec(s);
    if (h && (/^[#＃]/u.test(s) || /^第[\d０-９一二三四五六七八九十百]+[話章場幕]/u.test(s) || !/[「『]/u.test(s))) { scene(h[1].trim()); continue; }
    if (/^[（(].*[）)]$/u.test(s)) { notes++; continue; }
    // NA：…・SE：…（後ろの文にかぎかっこが在っても、1 行まるごと）
    const label = /^([^：:「『]{1,24})[：:][\s　]*(?![\s　「『])/u.exec(s); const kind = label && cue(plain(label[1]));
    if (kind) { if (kind === 'sound') notes++; else push('', s.slice(label[0].length)); continue; }
    // SE（ドアの音）・SE ドアの音・SE1 ドアの音（かぎかっこが在れば、下で閉じるまで読む）
    const head = /^([^\s（(「『：:]{1,16})[\s　（(]/u.exec(s)?.[1] ?? ''; const sound = head !== '音' && cue(head) === 'sound'; if (sound && !/[「『]/u.test(s)) { notes++; continue; }
    const c = /^[^：:]*\d[：:]\d/u.test(s) ? null : /^([^：:]{1,24})[：:][\s　]*(.+)$/u.exec(s); let who = '';
    if (c) { const raw = plain(c[1]); const name = /^[^\x00-\x7f]{1,6}[\s　][^\x00-\x7f]{1,6}$/u.test(raw) ? raw.replace(/[\s　]/gu, '') : raw; // 「山田 太郎：」は 1 人の名前
      if (NAME.test(name) && !/^(https?|\d+)$/i.test(name)) who = name; }
    // 名前：彼は「はい」と言った。（「：」が、初めのかぎかっこより前に在る）
    if (c && who && !sound && cue(who) !== 'sound' && !/[「『]/u.test(c[1]) && !quoteOnly(c[2])) { push(who, c[2]); continue; }
    // 名前「セリフ」（閉じるまで次の行も読む）
    const q = [...s].findIndex((c) => OPEN.includes(c));
    if (q >= 0) {
      const cs = [...s]; const name = cs.slice(0, q).join('').replace(/[（(][^）)]*([）)]|$)/gu, (m, end: string) => (end ? '' : m)).replace(/[\s　：:]+/gu, ''); // 閉じないかっこは、行の終わりまでを 1 回で読んで残す（1 つずつ探し直すと、かっこの続く長い行で止まって見える）
      if (sound || name === '' || NAME.test(name)) {
        const close = CLOSE[cs[q]]; let body = cs.slice(q + 1).join(''); const i0 = i; const open = cs[q]; const depth = (n: number, t: string): number => { for (const x of t) { if (x === open) n++; else if (x === close) n--; } return n; };
        // 閉じるかっこが無ければ、空行か 12 行先までの間に探す（1 行ずつ数え足す）。無ければこの行だけ
        let deep = depth(1, body);
        if (deep > 0) for (let j = i + 1; j < Math.min(rows.length, i + 12) && rows[j].trim(); j++) { deep = depth(deep, rows[j]); if (deep <= 0) { body = [body, ...rows.slice(i + 1, j + 1).map((r) => r.trim())].join('\n'); i = j; break; } }
        const at = body.lastIndexOf(close); const rest = at < 0 ? '' : body.slice(at + 1).replace(/^[。、\s　]+/u, '').trim();
        if (sound || cue(name) === 'sound') { notes++; continue; }
        // 「〜」と言った。のような地の文は、丸ごとナレーション
        if (name !== '' || !rest) { push(name, at < 0 ? body : body.slice(0, at)); if (rest && !/^[（(].*[）)]$/u.test(rest)) push('', rest); continue; }
        if (i > i0) { push('', rows.slice(i0, i + 1).map((r) => r.trim()).join('\n')); continue; }
      }
    }
    if (c && who) { push(who, c[2]); continue; }
    const th = /^([^（(]{1,16})[（(](.+)[）)]$/u.exec(s);
    if (th && (names.has(th[1].trim()) || /^[ァ-ヶー・]{2,10}$/u.test(th[1].trim()))) { push(th[1].trim(), `（${th[2]}）`); continue; }
    push('', s);
  }
  const all = scenes.filter((x) => x.lines.length || x.title);
  return { scenes: all, people, notes };
}

export interface ScriptOptions {
  /** カットの分け方: 場面ごと・セリフごと。 */
  unit: 'scene' | 'line';
  /** 名前 → 出演者の id（null = 画面に出さない）。 */
  cast: Readonly<Record<string, string | null>>;
  /** 名前 → スキン（省くと、その出演者が今の作品で最後に着ていた初めの見た目。まだ着ていなければ、取り込んだ見た目）。 */
  skins?: Readonly<Record<string, string | null>>;
  /** セリフの見せ方。 */
  look: 'subtitle' | 'bubble';
  vertical: boolean;
  /** 話している人に寄ったり引いたりする。 */
  shots: boolean;
  /** 今あるカットを消して作り直す（false = 後ろに足す）。 */
  replace: boolean;
}
export interface Built { p: SceneProject; made: number; /** 上限で入らなかったセリフの数。 */ dropped: number; first: string | null }
/** 1 つのカットに出す人数の上限（多いと小さくなって分からない）。 */
const CROWD = 4;

/** その出演者が、いちばん後ろのカットで着ている初めの衣装（無くなった衣装・まだ置いていない人は null）。 */
function lastSkin(p: SceneProject, castId: string): string | null {
  const it = p.cuts.flatMap((c) => c.items).filter((i) => i.kind === 'actor' && i.castId === castId).at(-1); const id = it?.kind === 'actor' ? it.skinId : null;
  return p.cast.find((m) => m.id === castId)?.character.skins.some((s) => s.id === id) ? id : null;
}
/**
 * 足した人形（出演者 id）に着せる衣装。作品に居る同じ人形が、取り込んだ見た目（null）と色違いのどちらを多く着ているかを数えて、少ない方。
 * worn = まだカットに居ない人の衣装。
 */
export function dollLook(p: SceneProject, id: string, worn: ReadonlyMap<string, string | null> = new Map()): string | null {
  const me = p.cast.find((m) => m.id === id)?.character; const alt = me?.skins.at(-1)?.id;
  if (!me || !alt) return null;
  const same = p.cast.filter((m) => m.id !== id && m.character.name === me.name && m.character.templateId === me.templateId);
  const odd = same.filter((m) => (worn.get(m.id) ?? lastSkin(p, m.id)) === alt).length;
  return odd < same.length - odd ? alt : null;
}
/** まだ何もしていない作品か（カットが 1 つだけで、その中も音楽も空）。 */
function untouched(p: SceneProject): boolean {
  const [c] = p.cuts;
  return p.cuts.length === 1 && !p.music.length && !(c.bg.kind === 'image' && c.bg.imageId) && c.camera.length <= 1 && !c.lighting && [c.items, c.lines, c.sounds, c.effects, c.shakes].every((x) => !x.length);
}

/** 今のカット（from）の背景を引き継いで、台本の順にカットを足す。まだ何も入れていない作品なら、頭に空のカットを残さない。 */
export function buildFromScript(p0: SceneProject, s: Script, o: ScriptOptions, from: string): Built {
  const model = cutOf(p0, from) ?? p0.cuts[p0.cuts.length - 1];
  const replace = o.replace || untouched(p0);
  // 作り直すときは、手本のカットだけを短く残して始める（最後に消す）
  let p: SceneProject = replace ? { ...p0, cuts: [{ ...model, duration: CUT_MIN }] } : p0; let made = 0; let dropped = 0; let first: string | null = null; let last: string | null = p.cuts[p.cuts.length - 1].id;
  const stub = replace ? p.cuts[0] : null;
  const total = s.scenes.reduce((n, x) => n + x.lines.length, 0);
  const jobs: { title: string; head: boolean; people: string[]; lines: ScriptLine[]; n: number }[] = [];
  for (const sc of s.scenes) {
    const people = [...new Set(sc.lines.map((l) => l.who))].filter((w) => w && o.cast[w]);
    if (!sc.lines.length) { jobs.push({ title: sc.title, head: true, people: [], lines: [], n: 0 }); continue; }
    if (o.unit === 'line') sc.lines.forEach((l, i) => jobs.push({ title: sc.title ? `${sc.title}${i ? ` ${i + 1}` : ''}` : '', head: i === 0, people, lines: [l], n: i }));
    else {
      // 1 カットに入りきらない長さ・数なら続きのカットに分ける（1 セリフ平均 3 秒として）
      const size = Math.min(SCENE_MAX_LINES, 24);
      for (let i = 0; i < sc.lines.length; i += size) jobs.push({ title: sc.title ? `${sc.title}${i ? ` ${i / size + 1}` : ''}` : '', head: i === 0, people, lines: sc.lines.slice(i, i + size), n: 0 });
    }
  }
  let used = 0;
  for (let j = 0; j < jobs.length; j++) {
    const job = jobs[j];
    if (stub && p.cuts.length > 1 && p.cuts[0] === stub) p = { ...p, cuts: p.cuts.slice(1) };
    const c = addCut(p, last);
    if (!c.id) break;
    const id = c.id;
    let q = setCut(c.p, id, { bg: model.bg, ...(job.title ? { name: cleanText(job.title) } : replace ? { name: `カット ${made + 1}` } : {}), transition: { kind: job.head && j > 0 ? 'fade' : 'cut', duration: 0.5 } });
    // 話す人を優先して並べる（いつも同じ左右になるように、並びは場面の登場順）
    const speak = new Set(job.lines.map((l) => l.who)); const on = [...job.people].sort((a, b) => Number(speak.has(b)) - Number(speak.has(a))).slice(0, CROWD); const order = job.people.filter((w) => on.includes(w));
    const xs = spread(order.length, p); const item = new Map<string, string>();
    order.forEach((w, i) => {
      const a = addActor(q, id, o.cast[w]!, { x: xs[i], y: p.height > p.width ? 0.8 : 0.93 });
      if (!a.id) return;
      q = setItem(a.p, id, a.id, { shadow: 0.35, skinId: o.skins && Object.hasOwn(o.skins, w) ? o.skins[w] : lastSkin(p0, o.cast[w]!) }); item.set(w, a.id);
    });
    let t = job.head ? 0.4 : 0.15;
    for (const [n, l] of job.lines.entries()) {
      const actorId = item.get(l.who) ?? null;
      const kind: BubbleKind = l.tone === 'shout' ? 'shout' : l.tone === 'think' ? 'think' : actorId ? 'round' : 'box';
      const bubble: Bubble | null = o.look === 'bubble' ? { kind, vertical: o.vertical, size: 1, at: null } : null;
      // 先に長さを確保してから置く（カットの終わりより後ろには置けない）
      const room = setCutDuration(q, id, Math.min(CUT_MAX, t + 25));
      const a = addLine(room, id, t, { text: l.text, actorId, bubble });
      const x = a.id ? cutOf(a.p, id)!.lines.find((y) => y.id === a.id)! : null;
      if (!x || x.start < t - 0.05 || x.start + x.duration > cutOf(a.p, id)!.duration + 1e-6) { if (n > 0) { jobs.splice(j + 1, 0, { ...job, head: false, lines: job.lines.slice(n) }); break; } dropped++; continue; }
      q = l.who ? setLine(a.p, id, x.id, { speaker: l.who }) : a.p;
      t = x.start + x.duration + 0.25;
    }
    const done = cutOf(q, id)!;
    q = done.lines.length ? fitCut(q, id, 0.35) : setCutDuration(q, id, 2);
    if (!done.lines.length && job.lines.length) break; // 全体の長さがいっぱい
    if (o.shots) q = shoot(q, id, o.unit, job.n);
    p = q; last = id; first ??= id; made++; used += cutOf(q, id)!.lines.length;
  }
  if (replace && first) p = { ...p, cuts: p.cuts.filter((c) => c !== stub) };
  return { p: made ? p : p0, made, dropped: total - used, first };
}

/** カメラ: 場面の頭は引き、その後は話している人に寄る。3 つに 1 つは引きに戻す。 */
function shoot(p: SceneProject, id: string, unit: ScriptOptions['unit'], n: number): SceneProject {
  const c = cutOf(p, id)!; const zoom = 1.55;
  const at = (actorId: string | null): { x: number; y: number; zoom: number } => {
    const it = c.items.find((i) => i.id === actorId);
    if (!it) return { x: 0.5, y: 0.5, zoom: 1 };
    const pl = samplePlace(it.keys, 0); const half = 0.5 / zoom;
    // 寄っても足もとより下・頭より上が空きすぎないように
    return { x: pl.x, y: Math.max(half, Math.min(1 - half, pl.y - pl.size * 0.68)), zoom };
  };
  if (unit === 'line') return n % 3 === 0 || !c.lines[0]?.actorId ? p : camera(p, id, 0, at(c.lines[0].actorId));
  if (c.lines.length < 2) return p;
  let q = p;
  c.lines.forEach((l, i) => { const v = i % 3 === 0 ? at(null) : at(l.actorId); q = camera(q, id, i === 0 ? 0 : shotTime(l.start, p.fps), v, i > 0); });
  return editCut(q, id, (x) => ({ ...x, camera: x.camera.map((k) => ({ ...k, ease: 'step' as const })) }));
}
