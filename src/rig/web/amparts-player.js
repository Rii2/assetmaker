/*!
 * AssetMaker Parts Player v1 — アセットメーカーの「パーツ別シート」の書き出し（*.parts.json + PNG）を重ねて再生する。依存なし。
 * 形式の正本: docs/assetmaker/game-contract.md §4。
 *
 *   const asset = await AmParts.load('hero.parts.json');
 *   const hero = asset.create();
 *   hero.setSlot('hairFront', 'ショート');
 *   hero.play('walk');
 *   hero.update(dt);           // 秒
 *   hero.draw(ctx, x, y);      // 足もとの位置
 */
const FORMAT = 'assetmaker-parts';
const VERSION = 1;

class PartsAsset {
  /** images = ファイル名 → 絵。無い絵のスロットは描かずに飛ばす（あとから入れてもよい）。 */
  constructor(doc, images, base) {
    if (!doc || doc.format !== FORMAT) throw new Error('AmParts: アセットメーカーのパーツ別シートではありません');
    if (doc.version !== VERSION) throw new Error(`AmParts: この再生プログラムは version ${VERSION} 用です（ファイルは ${doc.version}）`);
    this.doc = doc;
    this.images = images || {};
    this.base = base || '';
  }
  /** まだ読んでいない絵を読む（着せ替えるときに 1 枚ずつ読めば、最初が軽い）。 */
  async need(file) {
    if (!this.images[file]) this.images[file] = await loadImage(resolve(file, this.base));
    return this.images[file];
  }
  create(options) { return new PartsCharacter(this, options); }
}

class PartsCharacter {
  constructor(asset, options) {
    this.asset = asset;
    this.speed = 1;
    this._look = {};
    for (const s of asset.doc.slots) this._look[s.id] = s.use;
    this._fns = {};
    const o = options || {};
    if (o.skin) this.setSkin(o.skin);
    const first = asset.doc.motions[0];
    this._motion = null;
    this.play(o.play || (first && first.id));
  }
  play(name, options) {
    const o = options || {};
    const m = this.asset.doc.motions.find((x) => x.id === name) || this.asset.doc.motions.find((x) => x.name === name);
    if (!m) return false;
    const same = this._motion === m && !o.restart && !this._done;
    this._loop = o.loop === undefined ? m.loop : !!o.loop;
    this._then = o.then || null;
    if (same) return true;
    this._motion = m;
    this._time = 0;
    this._seen = -1;
    this._done = false;
    this._run = (this._run || 0) + 1; // 合図の中で始め直したかを見る
    return true;
  }
  playing() { return this._motion ? this._motion.id : null; }
  on(type, fn) {
    (this._fns[type] = this._fns[type] || []).push(fn);
    return () => { this._fns[type] = this._fns[type].filter((f) => f !== fn); };
  }
  _emit(type, e) { for (const f of (this._fns[type] || []).slice()) f(e); }
  /** 今のコマ（シートの番号）。 */
  frame() {
    const m = this._motion;
    return m ? m.from + Math.min(m.to - m.from, Math.floor(this._time * this.asset.doc.fps + 1e-6)) : 0;
  }
  update(dt) {
    const m = this._motion;
    const d = dt * this.speed;
    if (!m || this._done || !(d > 0) || !isFinite(d)) return;
    const n = m.to - m.from + 1, len = n / this.asset.doc.fps;
    this._time += d;
    const run = this._run, live = () => this._run === run;
    const fire = (to) => {
      const after = this._seen;
      this._seen = to;
      for (const e of m.events || []) if (e.frame > after && e.frame <= to && live()) this._emit('event', { name: e.name, motion: m.id });
    };
    if (this._time >= len) {
      fire(n - 1);
      if (!live()) return;
      if (this._loop) { this._time %= len; this._seen = -1; this._emit('loop', { motion: m.id }); } else {
        this._time = len;
        this._done = true;
        if (this._then) this.play(this._then);
        this._emit('end', { motion: m.id });
        return;
      }
      if (!live()) return;
    }
    fire(this.frame() - m.from);
  }
  /** スロットの絵を替える。番号か名前・null = 出さない。 */
  setSlot(slotId, variant) {
    const s = this.asset.doc.slots.find((x) => x.id === slotId || x.name === slotId);
    if (!s) return false;
    const i = variant === null ? -1 : typeof variant === 'number' ? variant : s.variants.findIndex((v) => v.name === variant);
    if (variant !== null && !s.variants[i]) return false;
    this._look[s.id] = i;
    return true;
  }
  /** スキンを着る。id か名前。 */
  setSkin(key) {
    const k = this.asset.doc.skins.find((x) => x.id === key) || this.asset.doc.skins.find((x) => x.name === key);
    if (!k) return false;
    for (const id in k.pick) this._look[id] = k.pick[id];
    return true;
  }
  /** 今の見た目で使うファイルの一覧（asset.need で先に読むため）。 */
  files() { return this.asset.doc.slots.filter((s) => s.variants[this._look[s.id]]).map((s) => s.variants[this._look[s.id]].image); }
  draw(ctx, x, y, options) {
    const o = options || {}, k = o.scale === undefined ? 1 : o.scale, d = this.asset.doc, f = this.frame();
    const run = d.order.find((r) => f >= r.from && f <= r.to);
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(o.flipX ? -k : k, k);
    for (let i = 0; i < d.slots.length; i++) {
      const s = d.slots[run ? run.slots[i] : i];
      const v = s.variants[this._look[s.id]];
      const img = v && this.asset.images[v.image];
      if (img) ctx.drawImage(img, (f % s.cols) * s.w, Math.floor(f / s.cols) * s.h, s.w, s.h, s.x, s.y, s.w, s.h);
    }
    ctx.restore();
  }
}

function resolve(file, base) { return /^(data|blob):/.test(file) || !base ? file : new URL(file.split('/').map(encodeURIComponent).join('/'), base).href; }
function loadImage(url) {
  return new Promise((ok, ng) => {
    const img = new Image();
    if (/^https?:/i.test(url)) img.crossOrigin = 'anonymous';
    img.onload = () => ok(img);
    img.onerror = () => ng(new Error(`AmParts: 絵を読めません（${String(url).slice(0, 120)}）`));
    img.src = url;
  });
}
/** .parts.json を読む。最初の見た目で使う絵だけを先に読む（options.all = true で全部）。 */
async function load(url, options) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`AmParts: ${url} を読めません（${r.status}）`);
  const asset = new PartsAsset(await r.json(), {}, new URL(url, document.baseURI).href);
  const files = options && options.all ? asset.doc.slots.flatMap((s) => s.variants.map((v) => v.image)) : asset.create(options).files();
  await Promise.all(files.map((f) => asset.need(f)));
  return asset;
}

export { load, PartsAsset, PartsCharacter, VERSION };
