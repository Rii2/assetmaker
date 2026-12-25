// ゲーム向けの書き出し（web・dragonbones・parts）の見積もりと実行。形式は docs/assetmaker/game-contract.md。
import { RigError } from '../types.ts';
import type { PngCodec, RigAnimation, RigCharacter, RigExportFile, RigExportJob, RigExportKind, RigExportMeasure, RigTemplate } from '../types.ts';
import { frameCount } from '../anim.ts';
import { buildDragonBones, DB_FPS } from './dragonbones.ts';
import { collectLook, dropIdleHands, drawPage, planAtlas } from './look.ts';
import { safeName } from './names.ts';
import { drawPartSheet, partsJson, planParts } from './partsheet.ts';
import { buildWebDoc, webJson } from './web.ts';

/** 書き出しに添える再生プログラムと、試すページのひな形（src/rig/web/ の中身。worker は ?raw で・試験はファイルから渡す）。 */
export interface GameFiles { player: string; partsPlayer: string; demo: string }

const GAME_KINDS: readonly RigExportKind[] = ['web', 'dragonbones', 'parts'];
export const isGameKind = (k: RigExportKind): boolean => GAME_KINDS.includes(k);

/** 書き出す絵の画素の合計の上限（1 億 = 4096 角で約 6 枚）。demo.html に全部を入れるので、これより大きいとページが重くて開けない。 */
const MAX_PIXELS = 100_000_000;
const pixels = (a: { layout: { pages: { w: number; h: number }[] } }): number => a.layout.pages.reduce((n, p) => n + p.w * p.h, 0);
const text = (s: string): Uint8Array => new TextEncoder().encode(s);
const pageName = (base: string, i: number): string => (i === 0 ? `${base}.png` : `${base}_${i + 1}.png`);

function pick(job: RigExportJob, anims: readonly RigAnimation[]): RigAnimation[] {
  const out = [...new Set(job.animIds)].map((id) => {
    const a = anims.find((x) => x.id === id);
    if (!a) throw new RigError('empty', `アニメーション「${id}」が見つかりません`);
    return a;
  });
  if (out.length === 0) throw new RigError('empty', '書き出すアニメーションを選んでください');
  return out;
}

export function measureGame(job: RigExportJob, c: RigCharacter, t: RigTemplate, anims: readonly RigAnimation[]): RigExportMeasure {
  const list = dropIdleHands(c, pick(job, anims));
  const look = collectLook(c, t, job, list);
  const base = safeName(c.name);
  try {
    if (job.kind === 'parts') {
      const p = planParts({ job, character: c, template: t, anims: list, look, dir: base });
      const sheets = p.sheets.map((s) => ({ name: s.name, w: s.w * s.cols, h: s.h * s.rows }));
      const px = sheets.reduce((n, s) => n + s.w * s.h, 0);
      return {
        frames: p.doc.frames, cellW: Math.max(...p.sheets.map((s) => s.w)), cellH: Math.max(...p.sheets.map((s) => s.h)),
        sheets, files: sheets.length + 4, tooBig: px > MAX_PIXELS,
      };
    }
    const a = planAtlas(look, job.scale, job.maxSheet);
    const sheets = a.layout.pages.map((p, i) => ({ name: pageName(job.kind === 'dragonbones' ? `${base}_tex` : base, i), w: p.w, h: p.h }));
    const frames = job.kind === 'dragonbones' ? list.reduce((n, x) => n + frameCount(x, DB_FPS), 0) : 0;
    return { frames, cellW: 0, cellH: 0, sheets, files: job.kind === 'web' ? sheets.length + 5 : sheets.length * 2 + 2, tooBig: pixels(a) > MAX_PIXELS };
  } catch (e) {
    if (e instanceof RigError && e.code === 'too_large') return { frames: 0, cellW: 0, cellH: 0, sheets: [], files: 0, tooBig: true };
    throw e;
  }
}

// ---- 添える文 ----------------------------------------------------------------------------------

/** ES モジュールの再生プログラムを、<script src> で読める形（window.<name>）にする。 */
export function globalScript(source: string, name: string): string {
  const src = source.replace(/\r\n?/g, '\n'); // Windows で取り出したコードは CRLF のことがある
  const m = /\nexport \{([^}]*)\};\s*$/.exec(src);
  const banner = /^\/\*![\s\S]*?\*\/\n/.exec(src);
  if (!m || !banner) throw new Error('再生プログラムの形が違います');
  return `${banner[0]}window.${name} = (function () {\n${src.slice(banner[0].length, m.index + 1)}return {${m[1]}};\n})();\n`;
}

/** <script> の中に置ける JSON（</script> や <!-- で閉じない）。 */
const inline = (v: unknown): string => JSON.stringify(v).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
const escapeHtml = (s: string): string => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c] as string);

export function base64(b: Uint8Array): string {
  let s = '';
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return btoa(s);
}

function webReadme(json: string, motions: { id: string; name: string }[], skins: { name: string }[]): string {
  return [
    'Web ゲーム用の書き出し（アセットメーカー）', '',
    'demo.html をダブルクリックすると、動きと着せ替えを試せます（1 つのファイルで動きます）。', '',
    '■ ゲームに入れる物',
    `  ${json}（骨と動き）と、同じ名前の PNG（絵）`,
    '  amrig-player.js（ES モジュール）か amrig-player.global.js（<script src> で読む物。window.AmRig になります）', '',
    '■ 使い方',
    "  import * as AmRig from './amrig-player.js';",
    `  const asset = await AmRig.load(${JSON.stringify(json)});`,
    '  const hero = asset.create();            // 何体でも作れます（絵は共有）',
    `  hero.play(${JSON.stringify(motions[0]?.id ?? 'idle')});`,
    '  hero.update(dt);                        // 毎フレーム。dt は秒',
    '  hero.draw(ctx, x, y, { scale: 0.5, flipX: false });   // x・y は足もと。alpha: 0.5 で全体を薄く', '',
    "  hero.play('attack', { then: 'idle' })   1 回きりの動きのあとに戻る",
    "  hero.play('wave', { layer: 1 })         今の動きに重ねる（hero.stop(1) で外す）",
    "  hero.setSkin('名前') / hero.setSlot('hairFront', '絵の名前')   着せ替え",
    "  hero.on('event', (e) => …)              合図（step = 足が着いた・land = 着地・hit = 攻撃の振り抜き）",
    "  hero.point('handR', { scale: 0.5 })     手の位置（効果や持ち物を付ける所）",
    '  hero.moveTo(x, { scale, flipX })        歩いて進むとき、髪や服が動きに付いてくる',
    '  hero.items()                            Pixi・Phaser など自分のエンジンで描くための、絵と行列の並び', '',
    '■ 入っている動き', ...motions.map((m) => `  ${m.id}（${m.name}）`),
    ...(skins.length ? ['', '■ スキン', ...skins.map((s) => `  ${s.name}`)] : []), '',
    '※ fetch を使うので、ゲームのページは http:// か https:// で開いてください（file:// では JSON を読めません）。', '',
  ].join('\r\n');
}

function dbReadme(base: string, pages: number, motions: { id: string; name: string }[], all: boolean, extras: boolean): string {
  return [
    'DragonBones 5.5 の書き出し（アセットメーカー）', '',
    `  ${base}_ske.json   骨・スキン・動き`,
    pages === 1 ? `  ${base}_tex.json・${base}_tex.png   絵` : `  ${base}_tex.json・${base}_tex.png から ${pages} 組   絵（全部の _tex.json を読み込んでください）`, '',
    `  アーマチュアの名前: ${base}`, '',
    '■ 入っている動き', ...motions.map((m) => `  ${m.id}（${m.name}）`), '',
    '■ 着せ替え',
    '  スキンは factory.replaceSkin で替えます。',
    '  スロットの displayIndex の決まり: 0 = 今の絵・1 = 閉じ・2 = 開き' + (all ? '・3 から = 全部の替えの絵（順番どおり）' : ''),
    ...(extras ? ['  口の形や名前で絵を選ぶ動きがあるので、その後ろに、選んだ絵の番号を足しています（-1 = 出さない）。'] : []),
    ...(all ? ['  再生コードは play のたびに displayIndex を 0 に戻します。絵を 1 つだけ替えて残すときは、そのスロットの displayController に',
      "  動きに無い名前（'none' など）を入れてから displayIndex を変えてください（そのスロットは、まばたきなどでも替わらなくなります）。"] : []), '',
    '  呼吸・まばたき・髪や服の揺れは、1 秒 30 コマで動きの中に焼いてあります。', '',
  ].join('\r\n');
}

function partsReadme(json: string, dir: string, motions: { id: string; name: string }[]): string {
  return [
    'パーツ別シートの書き出し（アセットメーカー）', '',
    `  ${json}   コマの並び・重なり順・スキン`,
    `  ${dir}/   スロットと替えの絵ごとの PNG。同じスロットの絵は全部同じ並びなので、差し替えるだけで着せ替えられます`, '',
    '■ 使い方（amparts-player.js か amparts-player.global.js）',
    "  import * as AmParts from './amparts-player.js';",
    `  const asset = await AmParts.load(${JSON.stringify(json)});`,
    '  const hero = asset.create();',
    `  hero.play(${JSON.stringify(motions[0]?.id ?? 'idle')});  hero.update(dt);  hero.draw(ctx, x, y);   // x・y は足もと`,
    "  hero.setSlot('hairFront', '名前');  await asset.need(ファイル名);   // 使う絵だけあとから読めます", '',
    '■ 自分で描くとき',
    '  コマ f の絵は、シートの ((f % cols) × w, floor(f / cols) × h) から w × h。足もとから (x, y) ずらした所に置きます。',
    '  slots の順（奥 → 手前）に重ねます。order に入っているコマだけ、その並びで重ねます。', '',
    '■ 入っている動き', ...motions.map((m) => `  ${m.id}（${m.name}）`), '',
  ].join('\r\n');
}

// ---- 実行 ----------------------------------------------------------------------------------------

export async function runGame(job: RigExportJob, c: RigCharacter, t: RigTemplate, anims: readonly RigAnimation[], png: PngCodec, files: GameFiles,
  hooks?: { onProgress?(done: number, total: number, label: string): void; signal?: AbortSignal; onNote?(text: string): void }): Promise<RigExportFile[]> {
  const stop = (): void => { if (hooks?.signal?.aborted) throw new RigError('cancelled', '書き出しを止めました'); };
  stop();
  // なめらかな変形（Phase 11）は、まだ形式に入れていない（game-contract.md §2.5）。黙って硬い動きにしない
  if ((c as { deform?: { enabled?: boolean } }).deform?.enabled) hooks?.onNote?.('なめらかな変形は入らず、硬いパーツの動きで書き出しました');
  const list = dropIdleHands(c, pick(job, anims));
  const look = collectLook(c, t, job, list);
  const base = safeName(c.name);
  let done = 0;
  const ticker = (total: number, label: string) => async (): Promise<void> => {
    hooks?.onProgress?.(++done, total, label);
    await new Promise<void>((r) => setTimeout(r, 0));
    stop();
  };

  if (job.kind === 'parts') {
    const p = planParts({ job, character: c, template: t, anims: list, look, dir: base });
    if (p.sheets.reduce((n, s) => n + s.w * s.cols * s.h * s.rows, 0) > MAX_PIXELS) throw new RigError('too_large', '大きすぎて書き出せません。大きさ・コマ数・動きの数を下げてください');
    const total = p.sheets.length * p.doc.frames;
    const out: RigExportFile[] = [];
    for (const s of p.sheets) out.push({ name: s.name, data: await png.encode(await drawPartSheet(p, s, ticker(total, p.doc.slots.find((x) => x.variants.some((v) => v.image === s.name))?.name ?? 'パーツ'))) });
    const json = `${base}.parts.json`;
    out.push({ name: json, data: text(partsJson(p.doc)) });
    out.push({ name: 'amparts-player.js', data: text(files.partsPlayer) }, { name: 'amparts-player.global.js', data: text(globalScript(files.partsPlayer, 'AmParts')) });
    out.push({ name: 'README.txt', data: text('\ufeff' + partsReadme(json, base, p.doc.motions)) });
    return out;
  }

  const atlas = planAtlas(look, job.scale, job.maxSheet);
  if (pixels(atlas) > MAX_PIXELS) throw new RigError('too_large', '絵が多すぎるか大きすぎます。大きさを下げるか、入れるスキンを選んでください');
  const pages: Uint8Array[] = [];
  const tick = ticker(atlas.entries.length, '絵を詰めています');
  for (let i = 0; i < atlas.layout.pages.length; i++) { pages.push(await png.encode(await drawPage(atlas, i, tick))); stop(); }

  if (job.kind === 'dragonbones') {
    const names = pages.map((_, i) => pageName(`${base}_tex`, i));
    const d = buildDragonBones({ job, character: c, template: t, anims: list, look, atlas, pageNames: names, name: base });
    const ids = (JSON.parse(d.ske) as { armature: { animation: { name: string }[] }[] }).armature[0].animation;
    return [
      { name: `${base}_ske.json`, data: text(d.ske) },
      ...pages.flatMap((data, i) => [{ name: names[i].replace(/\.png$/, '.json'), data: text(d.tex[i]) }, { name: names[i], data }]),
      { name: 'README.txt', data: text('\ufeff' + dbReadme(base, pages.length, ids.map((x, i) => ({ id: x.name, name: list[i].name })), job.allVariants === true, d.extras)) },
    ];
  }

  const names = pages.map((_, i) => pageName(base, i));
  const doc = buildWebDoc({ job, character: c, template: t, anims: list, look, atlas, pageNames: names });
  const json = `${base}.amrig.json`;
  const global = globalScript(files.player, 'AmRig');
  const urls = Object.fromEntries(pages.map((b, i) => [names[i], `data:image/png;base64,${base64(b)}`]));
  const fill: Record<string, string> = {
    '%TITLE%': escapeHtml(c.name), '/*%PLAYER%*/': global.replace(/<\/(script)/gi, '<\\/$1'), '/*%DOC%*/null': inline(doc), '/*%IMAGES%*/{}': inline(urls),
    "'%JSON%'": inline(json),
  };
  const demo = files.demo.replace(/%TITLE%|\/\*%PLAYER%\*\/|\/\*%DOC%\*\/null|\/\*%IMAGES%\*\/\{\}|'%JSON%'/g, (k) => fill[k]);
  return [
    { name: json, data: text(webJson(doc)) },
    ...pages.map((data, i) => ({ name: names[i], data })),
    { name: 'amrig-player.js', data: text(files.player) },
    { name: 'amrig-player.global.js', data: text(global) },
    { name: 'demo.html', data: text(demo) },
    { name: 'README.txt', data: text('\ufeff' + webReadme(json, doc.motions, doc.skins)) },
  ];
}
