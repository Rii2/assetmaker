// Run with: node --experimental-strip-types --no-warnings tests/layers-doc.test.ts
// 文書 worker の本体（createDocument）と依頼の受け付け（createDocServer）・AI の口（createAiFn）の試験。
// 加工の本体（ops.ts）は別担当なので、ここでは偽の runOp / 偽の AI を渡す。
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { readPsd, writePsdUint8Array, type Layer, type Psd } from 'ag-psd';
import sharp from 'sharp';
import { vectorize } from '../src/core/pipeline.ts';
import type { RGBAImage } from '../src/core/types.ts';
import { renderSharp } from '../src/export/render-node.ts';
import { compositePsd, listLayers } from '../src/export/psd-composite.ts';
import { CutoutError, type MatteFn } from '../src/cutout/types.ts';
import { PSD_GPU_SHORTFALL } from '../src/ai/gpu-guard.ts';
import { createAiFn, enlargeWithAi, type AiCodec } from '../src/layers/ai.ts';
import { runOp as realRunOp } from '../src/layers/ops.ts';
import { buildLayersSvg } from '../src/layers/svg.ts';
import { LayerOpError, OP_DEFAULTS, opLabel, type AiFn, type DocReply, type DocRequest, type LayerOp, type OpOutput, type RunOp } from '../src/layers/types.ts';
import { createDocServer, createDocument, type DocumentDeps } from '../src/psd-doc-worker.ts';

type SetRep = Extract<DocReply, { op: 'set' | 'state' }>;
let failures = 0;
function check(name: string, ok: boolean, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
  if (!ok) failures++;
}
const near = (a: ArrayLike<number>, b: number[], tol = 2) => b.every((v, i) => Math.abs(a[i] - v) <= tol);
const read = (b: Uint8Array) => readPsd(b, { useImageData: true, skipThumbnail: true });

// ---- 部品 --------------------------------------------------------------------------------------
const solid = (w: number, h: number, c: number[], left = 0, top = 0, extra: Partial<Layer> = {}): Layer => {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) data.set(c.length === 3 ? [...c, 255] : c, i * 4);
  return { name: 'L', left, top, imageData: { data, width: w, height: h }, ...extra };
};
const CW = 40;
const px = (img: { data: ArrayLike<number>; width: number }, x: number, y: number) => Array.from({ length: 4 }, (_, i) => img.data[(y * img.width + x) * 4 + i]);

/**
 * 下 → 上: 背景 / グループ「キャラ」{ 塗り・影(乗算 0.5)・光(クリッピング) } / 隠し / 半透明(0.6) / 空 / マスク付き
 * キー: 0 背景, 1 キャラ, 1/0 塗り, 1/1 影, 1/2 光, 2 隠し, 3 半透明, 4 空, 5 マスク付き
 */
function makePsd(): Uint8Array {
  const md = new Uint8ClampedArray(10 * 10 * 4).fill(255);
  const src: Psd = {
    width: CW, height: CW,
    children: [
      solid(CW, CW, [255, 255, 255], 0, 0, { name: '背景' }),
      {
        name: 'キャラ', opened: true, children: [
          solid(20, 20, [200, 40, 40], 5, 5, { name: '塗り' }),
          solid(20, 20, [100, 100, 100], 10, 10, { name: '影', blendMode: 'multiply', opacity: 0.5 }),
          solid(30, 30, [255, 255, 0], 0, 0, { name: '光', clipping: true }),
        ],
      },
      solid(6, 6, [0, 0, 255], 30, 30, { name: '隠し', hidden: true }),
      solid(8, 8, [0, 200, 0], 2, 30, { name: '半透明', opacity: 0.6 }),
      { name: '空' },
      solid(10, 10, [90, 90, 200], 28, 2, { name: 'マスク付き', mask: { left: 28, top: 2, right: 38, bottom: 12, defaultColor: 0, imageData: { data: md, width: 10, height: 10 } } }),
    ],
  };
  return writePsdUint8Array({ ...src, imageData: compositePsd(src).image }, { noBackground: true });
}
const encodePng = async (img: RGBAImage): Promise<Uint8Array> =>
  new Uint8Array(await sharp(Buffer.from(img.data.buffer, img.data.byteOffset, img.data.byteLength), { raw: { width: img.width, height: img.height, channels: 4 } }).png().toBuffer());

/** 偽の加工。denoise = 色を反転（大きさ・位置そのまま）/ edges = 1px 広げて left/top をずらす / reduce = skipped / remove-bg = 投げる / redraw = ai_unavailable / ai-clean = ctx.ai を呼ぶ */
let opCalls: string[] = [];
const fakeRunOp: RunOp = async (op, src, ctx) => {
  opCalls.push(`${op.id}:${src.width}x${src.height}@${src.left},${src.top}`);
  switch (op.id) {
    case 'denoise': {
      const d = new Uint8ClampedArray(src.data);
      for (let i = 0; i < d.length; i += 4) { d[i] = 255 - d[i]; d[i + 1] = 255 - d[i + 1]; d[i + 2] = 255 - d[i + 2]; }
      return { image: { data: d, width: src.width, height: src.height }, left: src.left, top: src.top, note: '反転しました' };
    }
    case 'edges': {
      const w = src.width + 2, h = src.height + 2;
      const d = new Uint8ClampedArray(w * h * 4);
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        const sx = Math.min(src.width - 1, Math.max(0, x - 1)), sy = Math.min(src.height - 1, Math.max(0, y - 1));
        d.set(src.data.subarray((sy * src.width + sx) * 4, (sy * src.width + sx) * 4 + 4), (y * w + x) * 4);
      }
      return { image: { data: d, width: w, height: h }, left: src.left - 1, top: src.top - 1, note: '広げました', warn: true };
    }
    case 'reduce':
      return { image: src, left: src.left, top: src.top, skipped: 'テスト用の見送り' };
    case 'remove-bg':
      throw new Error('boom');
    case 'redraw':
      throw new LayerOpError('ai_unavailable', 'AI サーバが必要です');
    case 'ai-clean': {
      if (!ctx.ai) throw new LayerOpError('ai_unavailable', 'AI サーバが必要です');
      const r = await ctx.ai(src, { mode: 'illustration', scale: 2, denoise: 'conservative' }, ctx.signal);
      return { image: { data: r.image.data, width: src.width, height: src.height }, left: src.left, top: src.top } satisfies OpOutput;
    }
  }
};
const OP_INV: LayerOp = { id: 'denoise', params: { level: 2 } };
const OP_GROW: LayerOp = { id: 'edges', params: OP_DEFAULTS.edges };
const OP_SKIP: LayerOp = { id: 'reduce', params: OP_DEFAULTS.reduce };
const OP_BOOM: LayerOp = { id: 'remove-bg', params: OP_DEFAULTS['remove-bg'] };
const OP_NOAI: LayerOp = { id: 'redraw', params: OP_DEFAULTS.redraw };
const OP_AI: LayerOp = { id: 'ai-clean', params: OP_DEFAULTS['ai-clean'] };

const mkDeps = (extra: Partial<DocumentDeps> = {}): DocumentDeps => ({ render: renderSharp, vectorize: (i, w, h, o) => vectorize(i, w, h, o), runOp: fakeRunOp, encodePng, ...extra });
const newDoc = (extra: Partial<DocumentDeps> = {}) => createDocument(makePsd(), mkDeps(extra));

// ---- 1. open: LayerInfo の新しい項目 ----------------------------------------------------------
{
  const d = newDoc();
  const o = d.open();
  const by = (n: string) => o.layers.find((l) => l.name === n)!;
  check('open: 上から順', o.layers.map((l) => l.name).join(',') === 'マスク付き,空,半透明,隠し,キャラ,光,影,塗り,背景', o.layers.map((l) => l.name).join(','));
  check('open: kind', by('キャラ').kind === 'group' && by('塗り').kind === 'raster' && by('空').kind === 'empty', o.layers.map((l) => l.kind).join(','));
  check('open: hasPixels', by('塗り').hasPixels && !by('空').hasPixels && !by('キャラ').hasPixels);
  check('open: 大きさ・位置', by('塗り').width === 20 && by('塗り').left === 5 && by('塗り').top === 5 && by('影').left === 10 && by('キャラ').width === 0);
  check('open: clipping / hasMask', by('光').clipping && !by('塗り').clipping && by('マスク付き').hasMask && !by('塗り').hasMask);
  check('open: flat（ベタ塗りは true）', by('塗り').flat && by('背景').flat && !by('空').flat);
  check('open: states に name と rev 0', o.states.length === 9 && o.states.every((s) => s.rev === 0 && s.name !== '' && !s.deleted));
  check('open: 描画モード・不透明度・非表示', by('影').blendMode === 'multiply' && Math.abs(by('半透明').opacity - 0.6) < 0.01 && by('隠し').hidden);
  // 画素の無いレイヤー・クリッピングを含んでも合成が通る
  // 光（黄・クリッピング）の土台は直下の 影（10..30）。塗りだけの所は赤・どれも無い所は白。
  // 影は乗算・50% なので、上の光も一緒に乗算・50% で載る（Photoshop と同じ）: 赤 [200,40,40] × 黄 = [200,40,0] を半分
  check('open: 合成（クリッピングは土台の上だけ）', near(px(o.composite, 15, 15), [200, 40, 20, 255]) && near(px(o.composite, 8, 8), [200, 40, 40, 255]) && near(px(o.composite, 36, 36), [255, 255, 255, 255]), [px(o.composite, 15, 15), px(o.composite, 8, 8)].join(' / '));
}

// ---- 2. process と rev ---------------------------------------------------------------------------
{
  opCalls = [];
  const d = newDoc();
  const o = d.open();
  const paint = o.layers.find((l) => l.name === '塗り')!.key;
  const r1 = await d.process({ keys: [paint], op: OP_INV });
  check('process: results done', r1.results.length === 1 && r1.results[0].status === 'done' && r1.results[0].note === '反転しました' && r1.results[0].name === '塗り');
  const u = r1.updates[0];
  check('process: update rev 1・chain・大きさ位置', r1.updates.length === 1 && u.rev === 1 && u.chain.join() === opLabel(OP_INV) && u.width === 20 && u.left === 5 && !!u.thumb, JSON.stringify({ rev: u.rev, chain: u.chain }));
  check('process: states の rev が 1', r1.states.find((s) => s.key === paint)!.rev === 1);
  // 5,5 の光（黄）の下の塗りが反転しても光が上に乗る → 見える所を変えて確かめる: 光を隠す
  const hidLight = d.set([{ key: o.layers.find((l) => l.name === '光')!.key, hidden: true }]);
  check('process: 合成は今の rev の画素（赤 → 反転）', near(px(hidLight.composite, 6, 6), [55, 215, 215, 255]), String(px(hidLight.composite, 6, 6)));
  // 2 回目: rev 2・chain が伸びる
  const r2 = await d.process({ keys: [paint], op: OP_GROW });
  check('process: 2 回目は rev 2・chain 2 つ・1px 広がり', r2.updates[0].rev === 2 && r2.updates[0].chain.length === 2 && r2.updates[0].width === 22 && r2.updates[0].left === 4 && r2.updates[0].top === 4, JSON.stringify(r2.updates[0].chain));
  check('process: warn と note が結果に', r2.results[0].warn === true && r2.results[0].note === '広げました');
  // 元に戻す
  const back = d.set([{ key: paint, rev: 0 }]);
  check('set rev:0: 元の画素に戻る', back.updates.length === 1 && back.updates[0].rev === 0 && back.updates[0].chain.length === 0 && back.updates[0].width === 20 && near(px(back.composite, 6, 6), [200, 40, 40, 255]));
  // state で rev 2 へ
  const fwd = d.state(back.states.map((s) => (s.key === paint ? { ...s, rev: 2 } : s)));
  check('state: rev 2 に進む（古い rev も残っている）', fwd.missing.length === 0 && fwd.updates.length === 1 && fwd.updates[0].rev === 2 && fwd.updates[0].width === 22);
  const fwd1 = d.state(back.states.map((s) => (s.key === paint ? { ...s, rev: 1 } : s)));
  check('state: rev 1 へ戻れる', fwd1.updates[0].rev === 1 && fwd1.updates[0].chain.length === 1 && fwd1.updates[0].width === 20);
  // 引数なしの state([]) は rev 0 に戻す（昔の動き）
  const z = d.state([]);
  check('state([]): 全部元へ', z.states.every((s) => s.rev === 0) && z.updates.length === 1);
}

// ---- 3. rev の予算 ----------------------------------------------------------------------------
{
  // 塗り 20x20x4 = 1600B。予算 2000B なら 2 つ目の rev で 1 つ目が捨てられる（今の状態が使っていないので）。
  const d = newDoc({ revBudgetBytes: 2000 });
  const o = d.open();
  const paint = o.layers.find((l) => l.name === '塗り')!.key;
  const base = d.states();
  await d.process({ keys: [paint], op: OP_INV }); // rev 1
  const r2 = await d.process({ keys: [paint], op: OP_INV }); // rev 2（反転の反転）。サイズ同じ
  check('budget: rev 2 を作れる', r2.updates[0].rev === 2);
  const asked = d.state(base.map((s) => (s.key === paint ? { ...s, rev: 1 } : s)));
  check('budget: 使っていない古い rev 1 は捨てられ missing', asked.missing.join() === paint, JSON.stringify(asked.missing));
  check('budget: missing のレイヤーは今の rev（2）のまま', asked.states.find((s) => s.key === paint)!.rev === 2 && asked.updates.length === 0);

  // 今の状態が使っている rev は予算を超えても捨てない
  const d2 = newDoc({ revBudgetBytes: 1 });
  const o2 = d2.open();
  const keys = o2.layers.filter((l) => l.hasPixels).map((l) => l.key);
  const r = await d2.process({ keys, op: OP_INV });
  check('budget: 使用中の rev は予算 1B でも残る', r.updates.length === keys.length && r.states.filter((s) => s.rev > 0).length === keys.length);
  // 戻して別の加工をすると、使われなくなった rev から捨てられる
  d2.state([]);
  const again = d2.state(r.states);
  check('budget: 予算 1B では戻したあとの rev は復元できない（missing）', again.missing.length === keys.length, `${again.missing.length}`);
}

// ---- 4. process: 複数枚・グループ・失敗・skipped --------------------------------------------------
{
  opCalls = [];
  const d = newDoc();
  const o = d.open();
  const key = (n: string) => o.layers.find((l) => l.name === n)!.key;
  const prog: string[] = [];
  const r = await d.process({ keys: [key('キャラ'), key('塗り'), key('背景'), key('空')], op: OP_INV }, { onProgress: (n, t, name) => prog.push(`${n}/${t}:${name}`) });
  check('process: グループは中の画素レイヤーに開く・重複は 1 回・空は skipped', r.results.map((e) => `${e.name}:${e.status}`).join(',') === '光:done,影:done,塗り:done,背景:done,空:skipped', r.results.map((e) => `${e.name}:${e.status}`).join(','));
  check('process: skipped の理由', r.results.find((e) => e.name === '空')!.note === '画素がありません');
  check('process: progress は 1 枚ごと', prog.join('|') === '1/5:光|2/5:影|3/5:塗り|4/5:背景|5/5:空', prog.join('|'));
  check('process: 1 枚ごとに 1 回ずつ runOp', opCalls.length === 4);
  check('process: updates は done の分だけ', r.updates.map((u) => u.rev).join() === '1,2,3,4' && r.updates.map((u) => u.key).join() === '1/2,1/1,1/0,0', r.updates.map((u) => u.key + '#' + u.rev).join());

  // skipped を返す加工: 何も変わらない
  const d2 = newDoc();
  const o2 = d2.open();
  const rs = await d2.process({ keys: [o2.layers[3].key], op: OP_SKIP });
  check('process: runOp が skipped → skipped・rev 変わらず', rs.results[0].status === 'skipped' && rs.results[0].note === 'テスト用の見送り' && rs.updates.length === 0 && rs.states.every((s) => s.rev === 0));

  // 1 枚の失敗は failed で続行
  let n = 0;
  const flaky: RunOp = async (op, src, ctx) => { if (++n === 2) throw new Error('2 枚目だけ失敗'); return fakeRunOp(op, src, ctx); };
  const d3 = newDoc({ runOp: flaky });
  const o3 = d3.open();
  const rf = await d3.process({ keys: [o3.layers.find((l) => l.name === 'キャラ')!.key], op: OP_INV });
  check('process: 1 枚の失敗は failed で続行', rf.results.map((e) => e.status).join() === 'done,failed,done' && rf.results[1].note === '2 枚目だけ失敗' && rf.updates.length === 2, rf.results.map((e) => e.status).join());

  // ai_unavailable は全体 error・何も変わらない
  const d4 = newDoc();
  const o4 = d4.open();
  let err: unknown = null;
  try { await d4.process({ keys: o4.layers.filter((l) => l.hasPixels).map((l) => l.key), op: OP_NOAI }); } catch (e) { err = e; }
  check('process: ai_unavailable は全体 error', err instanceof LayerOpError && err.code === 'ai_unavailable');
  check('process: ai_unavailable のあと状態は元のまま', d4.states().every((s) => s.rev === 0));

  // 加工が AI を使う: process の ai 設定から作った AiFn が ctx.ai に入る
  const seen: string[] = [];
  const d6 = newDoc({ ai: (cfg) => async (input) => { seen.push(cfg.baseUrl); return { image: input, info: { engine: 'f', model: 'f', device: 'cpu', seconds: 0 } }; } });
  const o6 = d6.open();
  const ra = await d6.process({ keys: [o6.layers.find((l) => l.name === '塗り')!.key], op: OP_AI, ai: { baseUrl: 'http://127.0.0.1:5181' } });
  check('process: ai の設定が ctx.ai になる', ra.results[0].status === 'done' && seen.join() === 'http://127.0.0.1:5181');
  const rn = await d6.process({ keys: [o6.layers.find((l) => l.name === '背景')!.key], op: OP_AI }).then(() => 'ok', (e: LayerOpError) => e.code);
  check('process: ai の設定が無いと runOp が ai_unavailable → 全体 error', rn === 'ai_unavailable');

  // 消去済みは skipped（明示）・グループの展開からは外れる
  const d5 = newDoc();
  const o5 = d5.open();
  d5.set([{ key: o5.layers.find((l) => l.name === '影')!.key, deleted: true }]);
  const rd = await d5.process({ keys: [o5.layers.find((l) => l.name === 'キャラ')!.key, o5.layers.find((l) => l.name === '影')!.key], op: OP_INV });
  check('process: 消去済みはグループの展開に入らず、明示すれば skipped', rd.results.map((e) => `${e.name}:${e.status}`).join(',') === '光:done,塗り:done,影:skipped', rd.results.map((e) => `${e.name}:${e.status}`).join(','));
}

// ---- 5. cancel: 何も変えない ------------------------------------------------------------------
{
  const ctl = new AbortController();
  let n = 0;
  const abortAt2: RunOp = async (op, src, c) => { if (++n === 2) ctl.abort(); return fakeRunOp(op, src, c); };
  const d = newDoc({ runOp: abortAt2 });
  const o = d.open();
  const before = d.states();
  const compBefore = d.set([]).composite;
  let err: unknown = null;
  try { await d.process({ keys: o.layers.filter((l) => l.hasPixels).map((l) => l.key), op: OP_INV }, { signal: ctl.signal }); } catch (e) { err = e; }
  check('cancel: code cancelled の error', err instanceof LayerOpError && err.code === 'cancelled');
  check('cancel: 状態（rev・名前）は何も変わらない', JSON.stringify(d.states()) === JSON.stringify(before));
  const compAfter = d.set([]).composite;
  check('cancel: 合成も変わらない', Buffer.compare(Buffer.from(compBefore.data), Buffer.from(compAfter.data)) === 0);
  // 最初から中止済み
  const ctl2 = new AbortController(); ctl2.abort();
  let err2: unknown = null;
  try { await d.process({ keys: [o.layers[0].key], op: OP_INV }, { signal: ctl2.signal }); } catch (e) { err2 = e; }
  check('cancel: 始まる前の中止も cancelled', err2 instanceof LayerOpError && err2.code === 'cancelled');
}

// ---- 6. preview ----------------------------------------------------------------------------------
{
  opCalls = [];
  const d = newDoc();
  const o = d.open();
  const paint = o.layers.find((l) => l.name === '塗り')!.key;
  d.set([{ key: o.layers.find((l) => l.name === '光')!.key, hidden: true }]);
  const before = JSON.stringify(d.states());
  const p = await d.preview({ key: paint, op: OP_INV, view: 'composite' });
  check('preview: composite は全体の合成（キャンバスの大きさ）', p.before.width === CW && p.after.width === CW && near(px(p.before, 6, 6), [200, 40, 40, 255]) && near(px(p.after, 6, 6), [55, 215, 215, 255]), String(px(p.after, 6, 6)));
  check('preview: 状態を変えない', JSON.stringify(d.states()) === before);
  const s = await d.preview({ key: paint, op: OP_INV, view: 'solo' });
  check('preview: solo はそのレイヤーだけ（まわりは透明）', s.before.width === CW && near(px(s.before, 6, 6), [200, 40, 40, 255]) && px(s.before, 0, 0)[3] === 0 && px(s.before, 30, 30)[3] === 0 && near(px(s.after, 6, 6), [55, 215, 215, 255]));
  check('preview: note / warn', p.note === '反転しました' && !p.skipped);
  const g = await d.preview({ key: paint, op: OP_GROW, view: 'solo' });
  check('preview: 広げた結果が solo に出る（位置が 1px ずれる）', px(g.before, 4, 4)[3] === 0 && px(g.after, 4, 4)[3] === 255 && g.warn === true);
  // 使い回し: 同じ key・op・元の rev の process は runOp を呼ばない
  opCalls = [];
  const r = await d.process({ keys: [paint], op: OP_GROW });
  check('preview → process: 結果を使い回す（runOp 0 回）', opCalls.length === 0 && r.updates[0].width === 22 && r.updates[0].left === 4, opCalls.join());
  // 元の rev が変わった（rev 1 になった）ので、もう使い回さない
  opCalls = [];
  await d.process({ keys: [paint], op: OP_GROW });
  check('preview の使い回しは元の rev が同じ時だけ', opCalls.length === 1);
  // skipped / 画素なし
  const sk = await d.preview({ key: paint, op: OP_SKIP, view: 'composite' });
  check('preview: skipped', sk.skipped === 'テスト用の見送り' && sk.after.data !== sk.before.data);
  const em = await d.preview({ key: o.layers.find((l) => l.name === '空')!.key, op: OP_INV, view: 'solo' });
  check('preview: 画素の無いレイヤーは skipped', em.skipped === '画素がありません');
  // before / after は別のバッファ（transfer できる）
  check('preview: before と after は別のバッファ', p.before.data.buffer !== p.after.data.buffer);
}

// ---- 7. 名前の変更・保存・読み戻し --------------------------------------------------------------------
{
  const d = newDoc();
  const o = d.open();
  const key = (n: string) => o.layers.find((l) => l.name === n)!.key;
  const long = 'あ'.repeat(300);
  const r = d.set([{ key: key('塗り'), name: '  新しい名前  ' }, { key: key('影'), name: '   ' }, { key: key('キャラ'), name: 'グループ改' }, { key: key('背景'), name: long }]);
  const nm = (k: string) => r.states.find((s) => s.key === k)!.name;
  check('name: 前後の空白は落とす', nm(key('塗り')) === '新しい名前');
  check('name: 空は無視', nm(key('影')) === '影');
  check('name: 255 字まで', nm(key('背景')).length === 255);
  check('name: グループも変えられる', nm(key('キャラ')) === 'グループ改');
  check('name: open() の LayerInfo は元の名前のまま', d.open().layers.find((l) => l.key === key('塗り'))!.name === '塗り');
  // 加工 + 名前 + 表示 + 消去を保存して読み戻す
  await d.process({ keys: [key('塗り')], op: OP_GROW });
  d.set([{ key: key('半透明'), opacity: 0.3 }, { key: key('隠し'), deleted: true }]);
  const saved = d.save();
  const back = read(saved);
  const L = listLayers(back);
  check('save: 名前（加工したレイヤーとグループ）', L.some((e) => e.layer.name === '新しい名前') && L.some((e) => e.layer.name === 'グループ改') && !L.some((e) => e.layer.name === '塗り'), L.map((e) => e.layer.name).join(','));
  check('save: 消去したレイヤーは無い', !L.some((e) => e.layer.name === '隠し'));
  check('save: 順序とグループ', L.map((e) => e.layer.name).join(',') === 'マスク付き,空,半透明,グループ改,光,影,新しい名前,' + 'あ'.repeat(255), L.map((e) => (e.layer.name ?? '').slice(0, 6)).join(','));
  const grp = L.find((e) => e.layer.name === 'グループ改')!;
  check('save: グループの子 3 枚', (grp.layer.children ?? []).length === 3);
  const painted = L.find((e) => e.layer.name === '新しい名前')!.layer;
  check('save: 加工後の画素・位置（22x22 @4,4）', painted.imageData!.width === 22 && painted.left === 4 && painted.top === 4 && painted.imageData!.data[(1 * 22 + 1) * 4] === 200);
  const shadow = L.find((e) => e.layer.name === '影')!.layer;
  check('save: 描画モード・不透明度・位置', shadow.blendMode === 'multiply' && Math.abs((shadow.opacity ?? 1) - 0.5) < 0.01 && shadow.left === 10 && shadow.top === 10);
  check('save: 不透明度の変更', Math.abs((L.find((e) => e.layer.name === '半透明')!.layer.opacity ?? 1) - 0.3) < 0.01);
  check('save: クリッピング・マスク', !!L.find((e) => e.layer.name === '光')!.layer.clipping && !!L.find((e) => e.layer.name === 'マスク付き')!.layer.mask);
  check('save: 合成画像が今の状態', back.imageData!.width === CW);
  // 保存は元のバイト列を書き換えない（もう一度 open しても元の名前）
  const again = d.open();
  check('save: 元の psd は触らない', again.layers.find((l) => l.name === '塗り')!.width === 20);
  // upscale も名前と画素を使う
  const up = await d.upscale(2);
  const upL = listLayers(read(up.bytes));
  check('upscale: 名前と加工後の画素（22→44）を使う', upL.some((e) => e.layer.name === '新しい名前' && e.layer.imageData!.width === 44) && up.scale === 2, upL.map((e) => e.layer.name).join(','));
}

// ---- 8. export ------------------------------------------------------------------------------------
{
  const d = newDoc();
  const o = d.open();
  const key = (n: string) => o.layers.find((l) => l.name === n)!.key;
  d.set([{ key: key('塗り'), name: 'A&B "x"' }, { key: key('半透明'), hidden: true }]);
  const e = await d.export([key('キャラ'), key('半透明')], 'svg');
  const svg = new TextDecoder().decode(e.bytes);
  check('export svg: mime / ext', e.mime === 'image/svg+xml' && e.ext === 'svg');
  check('export svg: キャンバスの大きさ', svg.includes(`viewBox="0 0 ${CW} ${CW}"`) && svg.includes(`width="${CW}" height="${CW}"`));
  check('export svg: レイヤーごとの <g id data-name>（名前は XML エスケープ）', svg.includes('id="layer-1-0" data-name="A&amp;B &quot;x&quot;"') && svg.includes('id="layer-1-1"'));
  check('export svg: グループは入れ子', /<g id="layer-1" data-name="キャラ">[\s\S]*<g id="layer-1-0"[\s\S]*<\/g>\s*<\/g>/.test(svg));
  check('export svg: 位置は translate', svg.includes('id="layer-1-0"') && /id="layer-1-0"[^>]*transform="translate\(5 5\)"/.test(svg) && /id="layer-1-1"[^>]*transform="translate\(10 10\)"/.test(svg));
  check('export svg: 乗算は mix-blend-mode・不透明度は opacity', /id="layer-1-1"[^>]*opacity="0\.50\d?"[^>]*mix-blend-mode:multiply/.test(svg), svg.match(/<g id="layer-1-1"[^>]*>/)?.[0] ?? '');
  check('export svg: 非表示は display="none"', /id="layer-3"[^>]*display="none"/.test(svg));
  check('export svg: keys に無いレイヤーは出ない', !svg.includes('id="layer-0"') && !svg.includes('id="layer-5"') && !svg.includes('id="layer-4"'));
  check('export svg: 中身は図形（path）', (svg.match(/<path /g) ?? []).length >= 3 && /<path fill="#c82828"/.test(svg), `${(svg.match(/<path /g) ?? []).length} paths`);
  // 単体のレイヤーだけを選ぶとグループは入れ物として出る
  const one = new TextDecoder().decode((await d.export([key('影')], 'svg')).bytes);
  check('export svg: 子だけ選ぶと親の <g> は入れ物として残る', one.includes('id="layer-1"') && one.includes('id="layer-1-1"') && !one.includes('id="layer-1-0"') && !one.includes('id="layer-1-2"'));
  // png
  const png = await d.export([key('塗り')], 'png');
  const dec = await sharp(Buffer.from(png.bytes)).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  check('export png: キャンバスの大きさ・keys だけ合成', png.mime === 'image/png' && dec.info.width === CW && dec.info.height === CW && near(px({ data: dec.data, width: CW }, 6, 6), [200, 40, 40, 255]) && px({ data: dec.data, width: CW }, 30, 30)[3] === 0 && px({ data: dec.data, width: CW }, 0, 0)[3] === 0);
  const pg = await d.export([key('キャラ')], 'png');
  const dg = await sharp(Buffer.from(pg.bytes)).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  check('export png: グループは中身ごと', near(px({ data: dg.data, width: CW }, 15, 15), [200, 40, 20, 255]) && near(px({ data: dg.data, width: CW }, 8, 8), [200, 40, 40, 255]) && px({ data: dg.data, width: CW }, 35, 35)[3] === 0);
  // 加工後の画素が SVG / PNG に使われる
  await d.process({ keys: [key('塗り')], op: OP_INV });
  const inv = new TextDecoder().decode((await d.export([key('塗り')], 'svg')).bytes);
  check('export svg: 加工後の画素（反転した色）', inv.includes('fill="#37d7d7"'), inv.match(/fill="#[0-9a-f]{6}"/)?.[0] ?? '');
  // XML に書けない制御文字（レイヤー名・理由）は落とす
  const ctrl = buildLayersSvg(10, 10, [{ key: '0', name: 'a\u0001b\u000bc', hidden: false, opacity: 1, blendMode: null, left: 0, top: 0, note: 'x\u0002y' }]);
  check('buildLayersSvg: 制御文字を名前・コメントに入れない', ctrl.includes('data-name="abc"') && ctrl.includes('<!-- xy -->') && !/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/.test(ctrl));
  // buildLayersSvg 単体: コメント・hidden・CSS に無い描画モード
  const raw = buildLayersSvg(10, 10, [{ key: '0', name: 'x', hidden: false, opacity: 1, blendMode: 'hue', left: 0, top: 0, note: '理由 -- テスト' }]);
  check('buildLayersSvg: 空のレイヤーは理由をコメントに・コメントに -- を入れない', raw.includes('<!-- 理由 - テスト -->') && !raw.includes('理由 --'));
}

// ---- 9. upscale enlarge:'ai' ----------------------------------------------------------------------
{
  const mk = (w: number, h: number, f: (x: number, y: number) => number[]): RGBAImage => {
    const data = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) data.set(f(x, y), (y * w + x) * 4);
    return { data, width: w, height: h };
  };
  const grad = mk(32, 32, (x, y) => [x * 8, y * 8, 100, 255]);
  const src: Psd = {
    width: 64, height: 64,
    children: [
      { name: 'グラデ', left: 4, top: 4, imageData: grad },
      { name: 'ベタ', left: 40, top: 40, imageData: mk(20, 20, () => [200, 40, 40, 255]) },
      { name: 'ちび', left: 0, top: 50, imageData: mk(8, 8, (x, y) => [x * 30, y * 30, 9, 255]) },
    ],
  };
  const bytes = writePsdUint8Array({ ...src, imageData: compositePsd(src).image }, { noBackground: true });
  const aiCalls: string[] = [];
  // 偽の AI: 入力を k 倍の最近傍で拡大
  const fakeAi = (cfg: { baseUrl: string }): AiFn => async (input, req) => {
    aiCalls.push(`${cfg.baseUrl}|${input.width}x${input.height}|x${req.scale}|${req.mode}`);
    const k = req.scale, w = input.width * k, h = input.height * k;
    const data = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) data.set(input.data.subarray((((y / k) | 0) * input.width + ((x / k) | 0)) * 4, (((y / k) | 0) * input.width + ((x / k) | 0)) * 4 + 4), (y * w + x) * 4);
    return { image: { data, width: w, height: h }, info: { engine: 'fake', model: 'fake', device: 'cpu', seconds: 0 } };
  };
  const d = createDocument(bytes, mkDeps({ ai: fakeAi }));
  const prog: string[] = [];
  const up = await d.upscale(2, { enlarge: 'ai', ai: { baseUrl: 'http://127.0.0.1:5181' }, onProgress: (n, t, nm) => prog.push(`${n}/${t}:${nm}`) });
  const m = (n: string) => up.report.find((r) => r.name === n)?.method;
  check('upscale ai: 平らでないレイヤーは ai・平らは vector', m('グラデ') === 'ai' && m('ベタ') === 'vector', JSON.stringify(up.report));
  check('upscale ai: 16px 未満は補間（AI を呼ばない）', m('ちび') === 'smooth' && aiCalls.length === 1, aiCalls.join(' ; '));
  check('upscale ai: 倍率は 2〜4 の整数で scale 以上の最小（2 倍 → x2）・anime（Real-ESRGAN）', aiCalls[0] === 'http://127.0.0.1:5181|32x32|x2|anime', aiCalls[0]);
  const out = read(up.bytes);
  const g = out.children!.find((l) => l.name === 'グラデ')!;
  check('upscale ai: 結果の大きさと位置', out.width === 128 && g.imageData!.width === 64 && g.left === 8 && g.top === 8);
  check('upscale ai: progress は 1 枚ごと', prog.join('|') === '1/3:グラデ|2/3:ベタ|3/3:ちび', prog.join('|'));
  // 3 倍 → x3
  aiCalls.length = 0;
  await d.upscale(3, { enlarge: 'ai', ai: { baseUrl: 'http://127.0.0.1:5181' } });
  check('upscale ai: 3 倍は x3', aiCalls[0]?.includes('|x3|'), aiCalls[0]);
  aiCalls.length = 0;
  await d.upscale(1.5, { enlarge: 'ai', ai: { baseUrl: 'http://127.0.0.1:5181' } });
  check('upscale ai: 1.5 倍は x2 で作って縮める', aiCalls[0]?.includes('|x2|'), aiCalls[0]);
  // 失敗 → 補間に落ちて warnings・ai_unavailable は残りで試さない
  let tries = 0;
  const dead: AiFn = async () => { tries++; throw new LayerOpError('ai_unavailable', 'つながりません'); };
  const bytes2 = writePsdUint8Array({ ...src, children: [{ name: 'a', imageData: grad }, { name: 'b', imageData: mk(32, 32, (x, y) => [y * 8, x * 8, 50, 255]) }], imageData: mk(64, 64, () => [0, 0, 0, 0]) }, { noBackground: true });
  const d2 = createDocument(bytes2, mkDeps({ ai: () => dead }));
  const up2 = await d2.upscale(2, { enlarge: 'ai', ai: { baseUrl: 'http://127.0.0.1:5181' } });
  check('upscale ai: 失敗は補間に落ちて warnings に書く', up2.report.every((r) => r.method === 'smooth') && up2.warnings.some((w) => w === 'AI が使えないため補間で拡大しました（つながりません）'), up2.warnings.join(' / '));
  check('upscale ai: ai_unavailable のあとは AI を試さない', tries === 1 && up2.warnings.filter((w) => w.includes('AI が使えない')).length === 1, `tries=${tries}`);
  // gpu_busy も同じ（以降は AI を呼ばず警告 1 行）・その 1 枚だけの失敗（engine_failed）は 1 枚ごと
  for (const code of ['gpu_busy', 'engine_failed']) {
    let n = 0;
    const f: AiFn = async () => { n++; throw new LayerOpError(code, '理由X'); };
    const dd = createDocument(bytes2, mkDeps({ ai: () => f }));
    const ur = await dd.upscale(2, { enlarge: 'ai', ai: { baseUrl: 'http://127.0.0.1:5181' } });
    const aiWarn = ur.warnings.filter((w) => w.includes('AI '));
    if (code === 'gpu_busy') check('upscale ai: gpu_busy も 1 枚目で打ち切り・警告は 1 行', n === 1 && aiWarn.length === 1 && aiWarn[0] === PSD_GPU_SHORTFALL && aiWarn[0].includes('Oracle が使用中・空き不足'), `n=${n} ${aiWarn.join(' / ')}`);
    else check('upscale ai: その 1 枚だけの失敗は 1 枚ごと', n === 2 && aiWarn.length === 2 && aiWarn.every((w) => w.includes('AI で拡大できなかった')), `n=${n}`);
  }
  let e1: unknown = null;
  try { await d2.upscale(2, { enlarge: 'ai' }); } catch (e) { e1 = e; }
  check("upscale ai: ai の設定が無ければ ai_unavailable", e1 instanceof LayerOpError && e1.code === 'ai_unavailable');
  // 中止
  const ctl = new AbortController(); ctl.abort();
  let e2: unknown = null;
  try { await d.upscale(2, { signal: ctl.signal }); } catch (e) { e2 = e; }
  check('upscale: 中止は cancelled', e2 instanceof LayerOpError && e2.code === 'cancelled');
  // enlargeWithAi の直接: 大きすぎ・小さすぎは null
  check('enlargeWithAi: 16px 未満は null', (await enlargeWithAi(fakeAi({ baseUrl: '' }), mk(8, 40, () => [1, 2, 3, 255]), 16, 80, 2)) === null);
  const big = await enlargeWithAi(fakeAi({ baseUrl: '' }), mk(20, 20, (x) => [x * 10, 0, 0, x < 5 ? 0 : 255]), 100, 100, 5);
  check('enlargeWithAi: 倍率が 4 を超えたら補間で合わせる（4 倍 → 5 倍）', !!big && big.width === 100 && big.height === 100);
  check('enlargeWithAi: 透明は保たれる', !!big && big.data[3] === 0 && big.data[(50 * 100 + 90) * 4 + 3] === 255);
}

// ---- 10. createDocServer: 順番・progress・cancel・transfer ----------------------------------------------
{
  const msgs: { m: DocReply; tr: Transferable[] }[] = [];
  const srv = createDocServer((m, tr) => msgs.push({ m, tr }), mkDeps());
  const bytes = makePsd();
  const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  let id = 0;
  type DistOmit<T> = T extends unknown ? Omit<T, 'id'> : never;
  const send = (r: DistOmit<DocRequest>) => { const n = ++id; srv.handle({ ...r, id: n } as DocRequest); return n; };
  const reply = (n: number) => msgs.find((x) => x.m.id === n && x.m.type !== 'progress')?.m;
  send({ type: 'open', bytes: ab });
  await srv.idle();
  const opened = reply(1) as Extract<DocReply, { op: 'open' }>;
  check('server: open の返信と transfer（合成とサムネイル）', opened.type === 'ok' && opened.layers.length === 9 && msgs[0].tr.length === 1 + opened.layers.filter((l) => l.thumb).length && msgs[0].tr[0] === opened.composite.data.buffer);
  const key = (n: string) => opened.layers.find((l) => l.name === n)!.key;

  // process の途中に set を送っても順番に処理される（set は process が終わってから）
  const pId = send({ type: 'process', keys: [key('キャラ'), key('背景')], op: OP_INV });
  const sId = send({ type: 'set', changes: [{ key: key('背景'), name: '床' }] });
  await srv.idle();
  const order = msgs.map((x) => `${x.m.id}:${x.m.type === 'ok' ? x.m.op : x.m.type}`).filter((s) => !s.startsWith('1:'));
  check('server: progress は依頼の id で 1 枚ごと・返信の前', order.join(',') === `${pId}:progress,${pId}:progress,${pId}:progress,${pId}:progress,${pId}:process,${sId}:set`, order.join(','));
  const pr = reply(pId) as Extract<DocReply, { op: 'process' }>;
  const sr = reply(sId) as SetRep;
  check('server: process の transfer は合成と更新のサムネイル', pr.updates.length === 4 && msgs.find((x) => x.m === pr)!.tr.length === 1 + 4);
  check('server: 待たされた set は process の後の状態に名前を足す（rev は残る）', sr.states.find((s) => s.key === key('背景'))!.name === '床' && sr.states.find((s) => s.key === key('背景'))!.rev > 0);
  const progress = msgs.filter((x) => x.m.id === pId && x.m.type === 'progress').map((x) => (x.m.type === 'progress' ? `${x.m.done}/${x.m.total}` : ''));
  check('server: progress の done/total', progress.join() === '1/4,2/4,3/4,4/4');

  // cancel（待ち行列の中で、始まる前）
  const before = (reply(sId) as SetRep).states;
  const slow = send({ type: 'process', keys: [key('背景')], op: OP_INV });
  const c = send({ type: 'cancel', target: slow });
  await srv.idle();
  const slowRep = reply(slow)!;
  check('server: cancel は即 ok・target は code cancelled の error', reply(c)?.type === 'ok' && slowRep.type === 'error' && slowRep.code === 'cancelled');
  const st = send({ type: 'state', states: before });
  await srv.idle();
  check('server: cancel された process は何も変えない', JSON.stringify((reply(st) as SetRep).updates) === '[]');

  // cancel（実行中。2 枚目の runOp の中で届く）
  let nn = 0; let cancelTarget = 0;
  const msgs2: { m: DocReply; tr: Transferable[] }[] = [];
  const srv2 = createDocServer((m, tr) => msgs2.push({ m, tr }), mkDeps({ runOp: async (op, src, ctx) => { if (++nn === 2) srv2.handle({ id: 99, type: 'cancel', target: cancelTarget }); return fakeRunOp(op, src, ctx); } }));
  srv2.handle({ id: 1, type: 'open', bytes: ab.slice(0) });
  cancelTarget = 2;
  srv2.handle({ id: 2, type: 'process', keys: [key('キャラ'), key('背景')], op: OP_INV });
  srv2.handle({ id: 3, type: 'state', states: [] });
  await srv2.idle();
  const r2 = msgs2.find((x) => x.m.id === 2 && x.m.type !== 'progress')!.m;
  const r3 = msgs2.find((x) => x.m.id === 3)!.m as SetRep;
  check('server: 実行中の cancel → cancelled の error', r2.type === 'error' && r2.code === 'cancelled');
  check('server: 実行中の cancel のあと、後続の依頼は動き状態は元のまま', r3.type === 'ok' && r3.states.every((s) => s.rev === 0));

  // preview は新しいものが前を中止する
  const p1 = send({ type: 'preview', key: key('塗り'), op: OP_INV, view: 'solo' });
  const p2 = send({ type: 'preview', key: key('塗り'), op: OP_INV, view: 'composite' });
  await srv.idle();
  check('server: 新しい preview が来ると前の preview は cancelled', reply(p1)?.type === 'error' && (reply(p1) as { code?: string }).code === 'cancelled' && reply(p2)?.type === 'ok');
  const pv = reply(p2) as Extract<DocReply, { op: 'preview' }>;
  const tr = msgs.find((x) => x.m === pv)!.tr;
  check('server: preview の transfer は before と after', tr.length === 2 && tr[0] === pv.before.data.buffer && tr[1] === pv.after.data.buffer);

  // save / export / upscale の bytes は transfer
  const sv = send({ type: 'save' });
  const ex = send({ type: 'export', keys: [key('塗り')], format: 'svg' });
  const upn = send({ type: 'upscale', scale: 2 });
  await srv.idle();
  const svr = reply(sv) as Extract<DocReply, { op: 'save' }>;
  const exr = reply(ex) as Extract<DocReply, { op: 'export' }>;
  const upr = reply(upn) as Extract<DocReply, { op: 'upscale' }>;
  check('server: save / export / upscale は bytes を transfer', msgs.find((x) => x.m === svr)!.tr[0] === svr.bytes && msgs.find((x) => x.m === exr)!.tr[0] === exr.bytes && msgs.find((x) => x.m === upr)!.tr[0] === upr.bytes && exr.ext === 'svg' && upr.scale === 2);
  check('server: 保存した bytes は読める PSD', read(new Uint8Array(svr.bytes)).width === CW);
  const upProg = msgs.filter((x) => x.m.id === upn && x.m.type === 'progress').length;
  check('server: upscale の progress（レイヤー数）', upProg === 8, String(upProg));

  // エラーの code
  const e1 = send({ type: 'process', keys: [key('塗り')], op: OP_NOAI });
  const e2 = send({ type: 'process', keys: [key('塗り')], op: OP_BOOM });
  await srv.idle();
  const ee1 = reply(e1)!, ee2 = reply(e2)!;
  check('server: ai_unavailable は全体 error（code つき）', ee1.type === 'error' && ee1.code === 'ai_unavailable');
  check('server: 1 枚の失敗は error にならず failed', ee2.type === 'ok' && (ee2 as Extract<DocReply, { op: 'process' }>).results[0].status === 'failed');
  const msgs3: DocReply[] = [];
  const s3 = createDocServer((m) => msgs3.push(m), mkDeps());
  s3.handle({ id: 1, type: 'set', changes: [] });
  await s3.idle();
  check('server: 開く前の依頼は error', msgs3[0].type === 'error' && /開かれていません/.test((msgs3[0] as { message: string }).message));
}

// ---- 11. createAiFn（本物の restore() を、偽の AI サーバに向けて）---------------------------------------------
{
  const sharpCodec: AiCodec = {
    encode: async (img) => new Blob([new Uint8Array(await encodePng(img))], { type: 'image/png' }),
    decode: async (blob) => {
      const { data, info } = await sharp(Buffer.from(await blob.arrayBuffer())).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
      return { data: new Uint8ClampedArray(data), width: info.width, height: info.height };
    },
  };
  let mode: 'ok' | 'too_large' | 'gpu_busy' | 'job_error' | 'forbidden' = 'ok';
  let posts = 0, deletes = 0;
  const out2x = await sharp({ create: { width: 40, height: 40, channels: 4, background: { r: 10, g: 20, b: 30, alpha: 1 } } }).png().toBuffer();
  const srv = createServer((req, res) => {
    const json = (code: number, body: unknown) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
    if (req.method === 'POST' && req.url === '/api/restore') {
      posts++;
      req.resume();
      req.on('end', () => {
        if (mode === 'too_large') return json(413, { error: { code: 'too_large', message: '大きすぎます' } });
        if (mode === 'gpu_busy') return json(409, { error: { code: 'gpu_busy', message: 'GPU が使えません' } });
        if (mode === 'forbidden') return json(403, { error: { code: 'forbidden_origin', message: '許可されていません' } });
        json(202, { job_id: 'abc', state: 'queued' });
      });
    } else if (req.method === 'GET' && req.url?.startsWith('/api/jobs/abc/result')) {
      res.writeHead(200, { 'content-type': 'image/png' }); res.end(out2x);
    } else if (req.method === 'GET' && req.url?.startsWith('/api/jobs/abc')) {
      if (mode === 'job_error') return json(200, { job_id: 'abc', state: 'error', progress: 0, stage: 'processing', engine: null, model: null, device: null, tile: 0, seconds: 0, error: { code: 'engine_failed', message: '失敗' } });
      json(200, { job_id: 'abc', state: 'done', progress: 1, stage: 'saving', engine: 'realcugan', model: 'm', device: 'gpu', tile: 0, seconds: 1.5, error: null });
    } else if (req.method === 'DELETE') { deletes++; json(200, { ok: true }); }
    else json(404, { error: { code: 'not_found', message: 'x' } });
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  const port = (srv.address() as AddressInfo).port;
  const ai = createAiFn({ baseUrl: `http://127.0.0.1:${port}` }, sharpCodec);
  const input: RGBAImage = { data: new Uint8ClampedArray(20 * 20 * 4).fill(255), width: 20, height: 20 };
  const codeOf = async (f: AiFn, sig?: AbortSignal) => { try { await f(input, { mode: 'illustration', scale: 2, denoise: 'conservative' }, sig); return 'ok'; } catch (e) { return e instanceof LayerOpError ? e.code : `?${e}`; } };
  const r = await ai(input, { mode: 'illustration', scale: 2, denoise: 'conservative' });
  check('createAiFn: 成功（PNG → restore → 画素・info）', r.image.width === 40 && near(px(r.image, 5, 5), [10, 20, 30, 255]) && r.info.engine === 'realcugan' && r.info.device === 'gpu' && r.info.seconds === 1.5);
  mode = 'too_large';
  check('createAiFn: 413 too_large → too_large', (await codeOf(ai)) === 'too_large');
  mode = 'gpu_busy';
  check('createAiFn: 409 gpu_busy → gpu_busy', (await codeOf(ai)) === 'gpu_busy');
  mode = 'job_error';
  check('createAiFn: ジョブの失敗 → engine_failed', (await codeOf(ai)) === 'engine_failed');
  mode = 'forbidden';
  check('createAiFn: forbidden_origin → ai_unavailable', (await codeOf(ai)) === 'ai_unavailable');
  mode = 'ok';
  const ctl = new AbortController(); ctl.abort();
  check('createAiFn: 中止済みの signal → cancelled', (await codeOf(ai, ctl.signal)) === 'cancelled');
  check('createAiFn: 中止済みなら送らない', posts === 5);
  check('createAiFn: 自分の PC 以外は断る（送らない）', (await codeOf(createAiFn({ baseUrl: 'http://example.com:5181' }, sharpCodec))) === 'ai_unavailable' && posts === 5);
  srv.close();
  await new Promise((r2) => setTimeout(r2, 20));
  const dead = createAiFn({ baseUrl: `http://127.0.0.1:${port}` }, { ...sharpCodec });
  check('createAiFn: サーバが無い → ai_unavailable', (await codeOf(dead)) === 'ai_unavailable');
  void deletes;
}

// ---- 12. 実物 lea-layers.psd（1300×1300・26 枚）------------------------------------------------------------
const REAL = 'tests/fixtures/layers/lea-layers.psd';
if (existsSync(REAL)) {
  const bytes = readFileSync(REAL);
  const d = createDocument(bytes, mkDeps());
  const t0 = Date.now();
  const o = d.open();
  const pix = o.layers.filter((l) => l.hasPixels);
  check('lea: 開く（26 枚・1300×1300・グループなし）', o.width === 1300 && o.height === 1300 && o.layers.length === 26 && !o.layers.some((l) => l.isGroup), `${o.layers.length} layers, ${Date.now() - t0}ms`);
  check('lea: LayerInfo の項目が全部ある', o.layers.every((l) => typeof l.kind === 'string' && typeof l.flat === 'boolean' && typeof l.width === 'number' && typeof l.clipping === 'boolean' && typeof l.hasMask === 'boolean'));
  const pick = pix.slice(0, 3).map((l) => l.key);
  const t1 = Date.now();
  const r = await d.process({ keys: pick, op: OP_INV });
  check('lea: 数枚を process', r.results.length === 3 && r.results.every((e) => e.status === 'done') && r.updates.length === 3, `${Date.now() - t1}ms`);
  const saved = read(d.save());
  const orig = read(bytes);
  const eqLayer = (a: Layer, b: Layer) => a.imageData!.width === b.imageData!.width && Buffer.compare(Buffer.from(a.imageData!.data.buffer, a.imageData!.data.byteOffset, 64), Buffer.from(b.imageData!.data.buffer, b.imageData!.data.byteOffset, 64)) === 0;
  const origL = listLayers(orig), savedL = listLayers(saved);
  const names = pick.map((k) => o.layers.find((l) => l.key === k)!.name);
  const changed = savedL.filter((e, i) => !eqLayer(e.layer, origL[i].layer)).length;
  check('lea: 保存して読み戻す（レイヤー数・名前・順序が同じ）', saved.width === 1300 && savedL.length === 26 && savedL.map((e) => e.layer.name).join() === origL.map((e) => e.layer.name).join());
  check('lea: 加工した 3 枚だけ画素が変わっている', changed === 3, `changed=${changed} (${names.join(',')})`);
  // 反転した画素: 元のレイヤーの最初の不透明画素の色が 255 - c
  const idx = origL.findIndex((e) => e.layer.name === names[0]);
  const od = origL[idx].layer.imageData!, sd = savedL[idx].layer.imageData!;
  let j = 0; while (j < od.data.length && od.data[j + 3] === 0) j += 4;
  check('lea: 保存した画素は加工後（反転）', j < od.data.length && Math.abs(sd.data[j] - (255 - od.data[j])) <= 1, `orig=${od.data[j]} saved=${sd.data[j]}`);
} else console.log('SKIP  lea-layers.psd not found');

// ---- 13. 画面確認用の painted.psd（scripts/make-layers-fixture.mjs の出力）-----------------------------------------
const PAINTED = 'tests/fixtures/layers/painted.psd';
if (existsSync(PAINTED)) {
  const d = createDocument(readFileSync(PAINTED), mkDeps());
  const o = d.open();
  const by = (n: string) => o.layers.find((l) => l.name === n)!;
  check('painted: 640×640・レイヤー 10 本（グループ 1 + 子 3 + 6）', o.width === 640 && o.height === 640 && o.layers.length === 10, o.layers.map((l) => l.name).join(','));
  check('painted: 構成（グループ・クリッピング・乗算・非表示・60%・空）', by('キャラ').isGroup && by('光').clipping && by('影').blendMode === 'multiply' && by('非表示').hidden && Math.abs(by('半透明 60%').opacity - 0.6) < 0.01 && by('空').kind === 'empty');
  check('painted: 平ら / 平らでない（JPEG 風・グラデは平らでない）', !by('ノイズ（JPEG 風）').flat && !by('背景').flat);
  const r = await d.process({ keys: [by('キャラ').key], op: OP_INV });
  check('painted: グループを選ぶと中の 3 枚に掛かる', r.results.length === 3 && r.results.every((e) => e.status === 'done'));
} else console.log('SKIP  painted.psd not found (node --experimental-strip-types scripts/make-layers-fixture.mjs)');

// ---- 14. 独立レビューでの追加: gpu_busy・ためる量の上限・クリッピングの書き出し・実物の通し ---------------------------------
{
  // gpu_busy は ai_unavailable と同じく全体 error（全レイヤーで同じ失敗を繰り返さない）・too_large / engine_failed は 1 枚の failed で続行
  const failWith = (code: string): RunOp => { let n = 0; return async (op, src, ctx) => { if (++n === 1) throw new LayerOpError(code, `${code} です`); return fakeRunOp(op, src, ctx); }; };
  for (const code of ['gpu_busy', 'ai_unavailable']) {
    const d = newDoc({ runOp: failWith(code) });
    const o = d.open();
    let err: unknown = null;
    try { await d.process({ keys: [o.layers.find((l) => l.name === 'キャラ')!.key], op: OP_INV }); } catch (e) { err = e; }
    check(`process: 1 枚目の ${code} は全体 error・何も変わらない`, err instanceof LayerOpError && err.code === code && d.states().every((s) => s.rev === 0), String((err as Error)?.message));
  }
  for (const code of ['too_large', 'engine_failed']) {
    const d = newDoc({ runOp: failWith(code) });
    const o = d.open();
    const r = await d.process({ keys: [o.layers.find((l) => l.name === 'キャラ')!.key], op: OP_INV });
    check(`process: ${code} は 1 枚の failed で続行`, r.results.map((e) => e.status).join() === 'failed,done,done' && r.updates.length === 2, r.results.map((e) => e.status).join());
  }
  const out: DocReply[] = [];
  const sv = createDocServer((m) => { out.push(m); }, mkDeps({ runOp: failWith('gpu_busy') }));
  sv.handle({ id: 1, type: 'open', bytes: new Uint8Array(makePsd()).buffer as ArrayBuffer });
  sv.handle({ id: 2, type: 'process', keys: ['1'], op: OP_INV });
  await sv.idle();
  const e2 = out.find((m) => m.id === 2)!;
  check('server: gpu_busy は全体 error（code gpu_busy）', e2.type === 'error' && e2.code === 'gpu_busy');

  // 確定前にためる画素の上限（既定 1GB・DocumentDeps で上書き）
  {
    const d = newDoc({ maxStagedBytes: 3000 });
    const o = d.open();
    const k = (n: string) => o.layers.find((l) => l.name === n)!.key;
    let err: unknown = null;
    try { await d.process({ keys: [k('塗り'), k('影')], op: OP_INV }); } catch (e) { err = e; }
    check('process: ためた画素が上限を超えたら全体 too_large・何も変えない', err instanceof LayerOpError && err.code === 'too_large' && err.message === '一度に加工する枚数が多すぎます。分けて適用してください' && d.states().every((s) => s.rev === 0), String((err as Error)?.message));
    const ok = await d.process({ keys: [k('塗り')], op: OP_INV });
    check('process: 上限に収まる分は通る（1600 バイト）', ok.updates.length === 1 && ok.updates[0].rev === 1);
    const d2 = newDoc();
    const o2 = d2.open();
    const all = await d2.process({ keys: o2.layers.filter((l) => l.hasPixels).map((l) => l.key), op: OP_INV });
    check('process: 既定の上限（1GB）では小さい文書は通る', all.updates.length > 0);
  }

  // クリッピング: 土台が keys に無い層も、選んだなら出る（png）。土台も選べば今までどおり土台でクリップ
  {
    const d = newDoc();
    const o = d.open();
    const k = (n: string) => o.layers.find((l) => l.name === n)!.key;
    const png = async (keys: string[]) => { const r = await d.export(keys, 'png'); const x = await sharp(Buffer.from(r.bytes)).ensureAlpha().raw().toBuffer({ resolveWithObject: true }); return { data: x.data, width: CW }; };
    const only = await png([k('光')]);
    check('export png: 土台を選ばない光は、クリッピングなしで出る', near(px(only, 15, 15), [255, 255, 0, 255]) && near(px(only, 2, 2), [255, 255, 0, 255]) && near(px(only, 28, 28), [255, 255, 0, 255]), [px(only, 2, 2), px(only, 15, 15)].join(' / '));
    const both = await png([k('光'), k('影')]);
    check('export png: 土台も選べば土台の上だけ（土台の 50% は光にも掛かる）', near(px(both, 15, 15), [255, 255, 0, 128]) && px(both, 2, 2)[3] === 0, [px(both, 2, 2), px(both, 15, 15)].join(' / '));
    const grp = await png([k('キャラ')]);
    check('export png: グループごとなら画面と同じ', near(px(grp, 15, 15), [200, 40, 20, 255]) && px(grp, 2, 2)[3] === 0 && near(px(grp, 8, 8), [200, 40, 40, 255]));
    d.set([{ key: k('影'), deleted: true }]);
    const del = await png([k('光')]);
    check('export png: 消去した土台の上の層は今までどおり出ない', del.data.every((v, i) => i % 4 !== 3 || v === 0));
    const svg = new TextDecoder().decode((await d.export([k('光')], 'svg')).bytes);
    check('export svg: 土台を選ばない光も消えない', svg.includes('id="layer-1-2"') && (svg.match(/<path /g) ?? []).length >= 1);
  }
}

// ---- 15. 実物 painted.psd を本物の runOp で通す（前後の合成を TEST_OUT へ）---------------------------------------------
if (existsSync(PAINTED)) {
  const OUT = process.env.TEST_OUT;
  const dump = async (name: string, img: { data: ArrayLike<number>; width: number; height: number }) => {
    if (!OUT) return;
    mkdirSync(OUT, { recursive: true });
    await sharp(Buffer.from(new Uint8Array(img.data as Uint8ClampedArray)), { raw: { width: img.width, height: img.height, channels: 4 } }).png().toFile(join(OUT, name));
  };
  const d = createDocument(readFileSync(PAINTED), { render: renderSharp, vectorize: (i, w, h, o) => vectorize(i, w, h, o), encodePng });
  const o = d.open();
  const key = (n: string) => o.layers.find((l) => l.name === n)!.key;
  await dump('painted-0-before.png', o.composite);
  const r1 = await d.process({ keys: [key('白地つき')], op: { id: 'remove-bg', params: OP_DEFAULTS['remove-bg'] } });
  check('painted 実物: 背景を除く → done', r1.results[0].status === 'done' && /背景 #ffffff を除きました/.test(r1.results[0].note ?? ''), r1.results[0].note);
  await dump('painted-1-removebg.png', r1.composite);
  const r2 = await d.process({ keys: [key('ノイズ（JPEG 風）')], op: { id: 'denoise', params: OP_DEFAULTS.denoise } });
  check('painted 実物: ノイズ除去 → done・note は無くてよい', r2.results[0].status === 'done' && r2.results[0].note === undefined);
  await dump('painted-2-denoise.png', r2.composite);
  const r3 = await d.process({ keys: [key('キャラ')], op: { id: 'redraw', params: OP_DEFAULTS.redraw } });
  const st = Object.fromEntries(r3.results.map((e) => [e.name, e.status + (e.note ? ':' + e.note : '')]));
  check('painted 実物: ベクターで描き直す → 影と光は半透明のぼかしで skipped', st['影'] === 'skipped:半透明のぼかしが多いため描き直せません' && st['光'] === 'skipped:半透明のぼかしが多いため描き直せません' && st['塗り']?.startsWith('done'), JSON.stringify(st));
  await dump('painted-3-redraw.png', r3.composite);
  // 保存して読み戻すと、今の合成と同じ絵（クリッピング・乗算・不透明度・非表示つき）
  const saved = read(d.save());
  const back = compositePsd(saved).image;
  let maxDiff = 0;
  for (let i = 0; i < back.data.length; i++) maxDiff = Math.max(maxDiff, Math.abs(back.data[i] - r3.composite.data[i]));
  check('painted 実物: 保存して読み戻した合成が今の合成と同じ', maxDiff <= 2, `maxDiff=${maxDiff}`);
  await dump('painted-4-reloaded.png', back);
}

// ---- 16. 線画の描き直し（lea-layers.psd の「線画」・アンチエイリアスの細い線は skipped にしない）----------------------------
if (existsSync('tests/fixtures/layers/lea-layers.psd')) {
  const d = createDocument(readFileSync('tests/fixtures/layers/lea-layers.psd'), { render: renderSharp, vectorize: (i, w, h, o) => vectorize(i, w, h, o), encodePng });
  const o = d.open();
  const line = o.layers.find((l) => l.name === '線画');
  if (!line) check('lea 線画: レイヤーがある', false);
  else {
    const before = d.set([]).composite;
    const r = await d.process({ keys: [line.key], op: { id: 'redraw', params: OP_DEFAULTS.redraw } });
    const e = r.results[0];
    check('lea 線画: 描き直しは done（skipped でも warn でもない）', e.status === 'done' && !e.warn, `${e.status} warn=${e.warn} ${e.note}`);
    const OUT = process.env.TEST_OUT;
    if (OUT) {
      mkdirSync(OUT, { recursive: true });
      const dump = (n: string, img: { data: ArrayLike<number>; width: number; height: number }) => sharp(Buffer.from(new Uint8Array(img.data as Uint8ClampedArray)), { raw: { width: img.width, height: img.height, channels: 4 } }).extract({ left: Math.max(0, line.left), top: Math.max(0, line.top), width: Math.min(line.width, 700), height: Math.min(line.height, 700) }).png().toFile(join(OUT, n));
      await dump('lea-line-before.png', before);
      await dump('lea-line-after.png', r.composite);
    }
  }
}

// ---- 17. 背景を除く（AI）: DocumentDeps.matte → ctx.matte（Phase 5）------------------------------------------------
{
  const OP_BG_AI: LayerOp = { id: 'remove-bg', params: { ...OP_DEFAULTS['remove-bg'], mode: 'ai', feather: 0 } };
  const OP_BG_COLOR: LayerOp = { id: 'remove-bg', params: OP_DEFAULTS['remove-bg'] };
  const AI_CFG = { baseUrl: 'http://127.0.0.1:5181' };
  const seen: string[] = [];
  // 左半分だけ残す偽の AI
  const halfMatte = (cfg: { baseUrl: string }): MatteFn => async (img) => {
    seen.push(`${cfg.baseUrl}|${img.width}x${img.height}`);
    const d = new Uint8Array(img.width * img.height);
    for (let y = 0; y < img.height; y++) for (let x = 0; x < img.width / 2; x++) d[y * img.width + x] = 255;
    return { mask: { data: d, width: img.width, height: img.height }, info: { engine: 'fake', device: 'cpu', ms: 1 } };
  };
  const mkReal = (extra: Partial<DocumentDeps> = {}) => createDocument(makePsd(), mkDeps({ runOp: realRunOp, ...extra }));
  const d = mkReal({ matte: halfMatte });
  const o = d.open();
  const fill = o.layers.find((l) => l.name === '塗り')!;
  const pv = await d.preview({ key: fill.key, op: OP_BG_AI, view: 'solo', ai: AI_CFG });
  check('remove-bg ai: preview は ai の設定から matte を作って使う', !pv.skipped && /^AI で切り抜きました（残り 50%）$/.test(pv.note ?? '') && seen.join() === 'http://127.0.0.1:5181|20x20', `${pv.note} ${seen.join()}`);
  check('remove-bg ai: preview の前後（before は不透明・after は右半分が透明）', pv.before.data[(10 * 40 + 20) * 4 + 3] === 255 && pv.after.data[(10 * 40 + 10) * 4 + 3] === 255 && pv.after.data[(10 * 40 + 20) * 4 + 3] === 0, `${pv.after.data[(10 * 40 + 20) * 4 + 3]}`);
  seen.length = 0;
  const pr = await d.process({ keys: [fill.key], op: OP_BG_AI, ai: AI_CFG });
  check('remove-bg ai: process は done・rev が進む（preview の結果は使い回さない = matte を 1 回呼ぶ）', pr.results[0].status === 'done' && pr.updates.length === 1 && pr.updates[0].chain.join() === '背景を除く（AI）' && seen.length === 0, `${pr.updates[0]?.chain.join()} seen=${seen.length}`);
  // 色で抜く・ほかの加工では matte を作らない
  let made = 0;
  const d2 = mkReal({ matte: () => { made++; return halfMatte(AI_CFG); } });
  const o2 = d2.open();
  const f2 = o2.layers.find((l) => l.name === '塗り')!;
  await d2.process({ keys: [f2.key], op: OP_BG_COLOR, ai: AI_CFG });
  await d2.process({ keys: [f2.key], op: { id: 'denoise', params: OP_DEFAULTS.denoise }, ai: AI_CFG });
  check("remove-bg: mode 'color' やほかの加工では matte を作らない", made === 0);
  // ai の設定が無い → ai_unavailable で全体 error・何も変わらない
  const d3 = mkReal({ matte: halfMatte });
  const o3 = d3.open();
  const e3 = await d3.process({ keys: [o3.layers.find((l) => l.name === '塗り')!.key], op: OP_BG_AI }).then(() => 'ok', (e: LayerOpError) => e.code);
  check('remove-bg ai: ai の設定が無いと ai_unavailable で全体 error・状態は元のまま', e3 === 'ai_unavailable' && d3.states().every((s) => s.rev === 0), String(e3));
  const e3p = await d3.preview({ key: o3.layers.find((l) => l.name === '塗り')!.key, op: OP_BG_AI, view: 'solo' }).then(() => 'ok', (e: LayerOpError) => e.code);
  check('remove-bg ai: preview も ai の設定が無いと ai_unavailable', e3p === 'ai_unavailable');
  // matte の失敗: ai_unavailable は全体・too_large / engine_failed は 1 枚の failed で続行
  for (const code of ['ai_unavailable', 'too_large', 'engine_failed']) {
    let n = 0;
    const dd = mkReal({ matte: (cfg) => { const ok = halfMatte(cfg); return async (img, sig) => { if (++n === 1) throw new CutoutError(code, `${code} です`); return ok(img, sig); }; } });
    const oo = dd.open();
    const keys = oo.layers.filter((l) => l.hasPixels && ['塗り', '影', '光'].includes(l.name)).map((l) => l.key);
    const rr = await dd.process({ keys, op: OP_BG_AI, ai: AI_CFG }).then((x) => x.results.map((e) => e.status).join(), (e: LayerOpError) => `error:${e.code}`);
    if (code === 'ai_unavailable') check('remove-bg ai: matte の ai_unavailable は全体 error', rr === 'error:ai_unavailable' && dd.states().every((s) => s.rev === 0), rr);
    else check(`remove-bg ai: matte の ${code} は 1 枚の failed で続行`, rr === 'failed,done,done', rr);
  }
  // サーバ経由: ai_unavailable の code がそのまま返る
  const out: DocReply[] = [];
  const sv = createDocServer((m) => { out.push(m); }, mkDeps({ runOp: realRunOp, matte: halfMatte }));
  sv.handle({ id: 1, type: 'open', bytes: new Uint8Array(makePsd()).buffer as ArrayBuffer });
  sv.handle({ id: 2, type: 'process', keys: ['1/0'], op: OP_BG_AI });
  sv.handle({ id: 3, type: 'process', keys: ['1/0'], op: OP_BG_AI, ai: AI_CFG });
  await sv.idle();
  const r2 = out.find((m) => m.id === 2 && m.type !== 'progress')!, r3 = out.find((m) => m.id === 3 && m.type !== 'progress')!;
  check('server: remove-bg ai の ai 設定なしは error ai_unavailable・ありは ok', r2.type === 'error' && r2.code === 'ai_unavailable' && r3.type === 'ok' && r3.op === 'process', `${r2.type} ${r3.type}`);
  check('opLabel: 背景を除く（AI）', opLabel(OP_BG_AI) === '背景を除く（AI）' && opLabel(OP_BG_COLOR) === '背景を除く');
}

console.log(failures ? `\n${failures} check(s) FAILED` : '\nAll checks passed');
process.exit(failures ? 1 : 0);
