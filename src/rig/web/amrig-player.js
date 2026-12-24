/*!
 * AssetMaker Rig Player v1 — アセットメーカーの「Web ゲーム」の書き出し（*.amrig.json + PNG）を再生する。依存なし。
 * 形式の正本: docs/assetmaker/game-contract.md。使い方は、いっしょに入っている README.txt と demo.html。
 *
 *   const asset = await AmRig.load('hero.amrig.json');
 *   const hero = asset.create();
 *   hero.play('walk');
 *   // 毎フレーム: dt は秒。x・y は足もとの位置
 *   hero.update(dt);
 *   hero.draw(ctx, x, y, { scale: 0.5, flipX: false });
 *
 * 座標は画素・y は下向き・角度は度（正 = 時計回り）。計算は編集画面（src/rig/skeleton.ts・anim.ts・auto.ts）と同じで、
 * tests/rig-game.test.ts が全部のプリセットで一致を確かめている。片方を直したら、もう片方も直す。
 */
const FORMAT = 'assetmaker-rig';
const VERSION = 1;
/** この版が分かる追加の機能（doc.needs）。知らない物を要る書き出しは、黙って崩れた絵を出さずに断る。 */
const FEATURES = [];

// 自動の動きの数（auto.ts と同じ）
const BREATH_PERIOD = 3.2;
const BREATH_AMP = 0.012;
const BREATH_RISE = 0.004;
const BLINK_TIME = 0.2;
const BLINK_MIN_SY = 0.1;
const SIM_STEP = 1 / 120;
const DRIVE_LIN = 120;
const DRIVE_ANG = 1;
/** 1 回の update で進める長さの上限（秒）。別のタブから戻ったときに髪や服が暴れない。 */
const MAX_STEP = 0.1;

const PROPS = ['rot', 'tx', 'ty', 'sx', 'sy'];
const REST = { rot: 0, tx: 0, ty: 0, sx: 1, sy: 1 };

// ---- 行列 [a, b, c, d, e, f]（Canvas の setTransform と同じ並び）----
function mul(a, b) {
  return [
    a[0] * b[0] + a[2] * b[1], a[1] * b[0] + a[3] * b[1],
    a[0] * b[2] + a[2] * b[3], a[1] * b[2] + a[3] * b[3],
    a[0] * b[4] + a[2] * b[5] + a[4], a[1] * b[4] + a[3] * b[5] + a[5],
  ];
}
function normDeg(d) {
  let r = d % 360;
  if (r > 180) r -= 360; else if (r <= -180) r += 360;
  return r;
}

// ---- 自由な曲線（curve.ts の bezierEase と同じ。片方を直したら、もう片方も直す）----
function bezierEase(c, u) {
  if (!(u > 0)) return 0;
  if (u >= 1) return 1;
  const cx = 3 * c[0], bx = 3 * (c[2] - c[0]) - cx, ax = 1 - cx - bx;
  const cy = 3 * c[1], by = 3 * (c[3] - c[1]) - cy, ay = 1 - cy - by;
  let s = u, ok = false;
  for (let i = 0; i < 8; i++) {
    const e = ((ax * s + bx) * s + cx) * s - u;
    if (Math.abs(e) < 1e-12) { ok = true; break; }
    const d = (3 * ax * s + 2 * bx) * s + cx;
    if (Math.abs(d) < 1e-6) break;
    s -= e / d;
  }
  if (!ok || !(s >= 0 && s <= 1)) {
    let lo = 0, hi = 1;
    for (let i = 0; i < 60; i++) {
      s = (lo + hi) / 2;
      const e = ((ax * s + bx) * s + cx) * s - u;
      if (Math.abs(e) < 1e-12) break;
      if (e < 0) lo = s; else hi = s;
    }
  }
  return ((ay * s + by) * s + cy) * s;
}

// ---- 絵の選び方（family.ts の pickAttachment と同じ決まり。tests/rig-export-pro.test.ts が総当たりで確かめる）----
const OPEN_WORDS = ['開き', '開け', 'あ', 'open'];
const CLOSED_WORDS = ['閉じ', 'とじ', 'closed', 'close', 'blink'];
const SHAPE_WORDS = { a: 'a aa ah あ ア ぁ', i: 'i ih い イ', u: 'u ou う ウ', e: 'e ee eh え エ', o: 'o oh お オ', n: 'n m mbp rest sil ん ン 閉 shut' };
const HALF_WORDS = ['半', '半分', '半開き', '中', '小', 'half', 'small', 'mid'];
const NEAR_SHAPES = { a: ['a', 'o', 'e'], i: ['i', 'e', 'a'], u: ['u', 'o', 'a'], e: ['e', 'a', 'i'], o: ['o', 'u', 'a'], n: ['n'] };
const OPEN_SHAPES = ['a', 'o', 'e', 'i', 'u'];
const fold = (s) => s.normalize('NFKC').toLowerCase().replace(/\s+/g, '');
const mouthWords = (name, cut) => name.normalize('NFKC').toLowerCase().split(cut)
  .map((w) => w.replace(/^(?:口|mouth|kuchi|の)+/, '').replace(/(?:口|mouth|kuchi|の)+$/, '')).filter((w) => w !== '');
const shapeOf = (word) => Object.keys(SHAPE_WORDS).find((k) => SHAPE_WORDS[k].split(' ').includes(word)) || null;
/** 名前の読み { tag, shape, half }（名指しの名前の絵が無い時に、写しを選ぶのに使う）。family.ts の variantTag・mouthName と同じ。 */
function readName(name) {
  const n = fold(name);
  const hit = (words) => !!n && words.some((w) => (fold(w).length === 1 ? n === fold(w) : n.includes(fold(w))));
  const tag = hit(CLOSED_WORDS) ? 'closed' : hit(OPEN_WORDS) ? 'open' : null;
  let words = mouthWords(name, /[\s_\-/()・、]+/);
  let shape = tag === 'closed' ? 'n' : shapeOf(words[0]);
  if (!shape) {
    const more = mouthWords(name, /[\s_\-/()・、.:[\]【】]+/);
    shape = shapeOf((more[0] || '').replace(/\d+$/, ''));
    if (shape) words = more;
  }
  return { tag, shape, half: words.some((w) => HALF_WORDS.includes(w)) };
}
/** 印・形・半分の読みが全部合う最初の絵（null の項目は見ない）。合う物の中に owned の絵があれば、それを先に。 */
function seek(list, tag, shape, half, owned) {
  let first = null;
  for (const v of list) {
    if (tag !== null && v.tag !== tag) continue;
    if (shape !== null && v.shape !== shape) continue;
    if (half !== null && !!v.half !== half) continue;
    if (!owned || !owned.length || owned.includes(v.id)) return v;
    first = first || v;
  }
  return first;
}
function seekShape(list, shapes, small, owned) {
  for (const s of shapes) { const hit = seek(list, null, s, small, owned) || seek(list, null, s, !small, owned); if (hit) return hit; }
  return null;
}
/** 名前の最後の番号（「緑 2」の「 2」）を外した物。 */
const unnumbered = (name) => name.replace(/(?: \d+)+$/, '');
/** スキンの pick の絵 v が、色違いを作った時の写しか（family.ts の dyedBy と同じ。名前の最後 = 色の名前で見て、分からなければ id = 足した順の番号で見る）。 */
function dyedBy(s, slotId, v, list) {
  const name = unnumbered(v.name);
  if (v.name.endsWith(' ' + s.name) || name.endsWith(' ' + unnumbered(s.name)) || name.endsWith(' 色違い')) return true;
  if (list.some((o) => o !== v && v.name.startsWith(o.name) && /^ \d+$/.test(v.name.slice(o.name.length)))) return false;
  const alts = s.alts || {}, slots = Object.keys(s.pick), at = slots.findIndex((k) => alts[k] && alts[k].length), i = slots.indexOf(slotId);
  const born = (k) => parseInt(String(s.pick[k]).slice(1), 10);
  return at >= 0 && born(slotId) >= born(slots[at]) - Math.max(0, at - i) && (i >= at || born(slotId) < born(slots[at]));
}
/** 着ている色の写し v は、名前が name の絵（base。無ければ null）を塗った物か（family.ts の copyOf と同じ）。 */
const COPY_TAIL = /^(?:（(?:開き|閉じ)）)? (?!\d+ )/;
const copyOf = (v, name, tag, base) => COPY_TAIL.test(copyTail(v.name, name) || '') && v.tag === tag && (!base || v.at.every((n, i) => n === base.at[i]));
/** 写しの名前の、元の名前より後ろ。写しの名前でなければ null（family.ts の copyTail と同じ。40 = 名前の字数の上限）。 */
function copyTail(copy, name) {
  const from = (i) => (i === copy.length || copy[i] === ' ' || copy[i] === '（' ? copy.slice(i) : null);
  if (copy.startsWith(name)) return from(name.length);
  for (let i = copy.length - 1; i > 0; i--) if (name.length + copy.length - i > 40 && from(i) && name.startsWith(copy.slice(0, i))) return from(i);
  return null;
}
/** now = 今の絵。色違いを着ている時（owned がある時）は、写しなら同じに数える。 */
function seekName(list, pick, owned, now) {
  let base = list.find((v) => v.name === pick) || null;
  if (!base) { const f = fold(pick); if (f) base = list.find((v) => fold(v.name) === f) || null; }
  if (!owned) return base;
  const name = base ? base.name : pick;
  const m = base ? { tag: base.tag, shape: base.shape || null, half: !!base.half } : readName(pick);
  let mine = null, least = Infinity;
  for (const v of list) {
    const own = owned.includes(v.id), tail = own || v === now ? copyTail(v.name, name) : null;
    if (tail === null || !((own && v.name.startsWith(name)) || copyOf(v, name, m.tag, base))) continue;
    const no = /^ \d+(?= )/.exec(tail);
    if (no && list.some((o) => o.name === name + no[0])) continue;
    const far = v.name.length + (v.tag === m.tag && (v.shape || null) === m.shape && !!v.half === m.half ? 0 : 1000);
    if (far < least) { least = far; mine = v; }
  }
  return mine || base;
}
/** list = そのスロットの絵・cur = 今の絵・want = 姿勢の { tag, shape, level, pick }。決まる順: pick → shape（口だけ）→ tag → 今の絵。 */
function pickImage(slotId, list, cur, want, owned) {
  if (!cur) return null;
  if (!want) return cur;
  if (want.pick === null) return null;
  let hit = want.pick ? seekName(list, want.pick, owned, cur) : null;
  if (hit) return hit;
  const small = want.level !== undefined && want.level < 0.5;
  const near = slotId === 'mouth' && want.shape ? NEAR_SHAPES[want.shape] : undefined;
  if (near) {
    hit = seekShape(list, near, small, owned);
    if (!hit && want.shape !== 'n') {
      const half = small || want.shape === 'i' || want.shape === 'u';
      hit = seek(list, 'open', null, half, owned) || seek(list, 'open', null, !half, owned);
    }
    if (hit) return hit;
  }
  if (want.tag) {
    hit = seek(list, want.tag, null, null, owned);
    if (!hit && slotId === 'mouth') hit = seekShape(list, want.tag === 'closed' ? NEAR_SHAPES.n : OPEN_SHAPES, small, owned);
    if (hit) return hit;
  }
  return cur;
}

// ---- キーの読み取り ----
function easeU(u, e) {
  if (e === 'linear') return u;
  if (e === 'in') return u * u;
  if (e === 'out') return 1 - (1 - u) * (1 - u);
  return u * u * (3 - 2 * u);
}
/** 倍率（sx・sy）を、曲線の行き過ぎで下げてよい所（anim.ts の SCALE_LOW と同じ）。0 を越えて負になると、その間だけ絵が裏返る。 */
const SCALE_LOW = 0.01;
/** keys = [[時刻, 値, ease?], …]（時刻の昇順）。ease は次のキーまでの変わり方（省略 = inOut・配列 = 自由な曲線）。low は anim.ts の sampleKeys と同じ。 */
function sampleKeys(keys, time, low = -Infinity) {
  const n = keys.length;
  if (time <= keys[0][0]) return keys[0][1];
  if (time >= keys[n - 1][0]) return keys[n - 1][1];
  let i = 0;
  while (i < n - 2 && time >= keys[i + 1][0]) i++;
  const a = keys[i], b = keys[i + 1];
  const span = b[0] - a[0];
  if (!(span > 0)) return b[1];
  if (a[2] === 'step') return a[1];
  if (Array.isArray(a[2])) {
    const v = a[1] + (b[1] - a[1]) * bezierEase(a[2], (time - a[0]) / span);
    return v < low && a[1] > 0 && b[1] > 0 ? Math.max(v, Math.min(low, a[1], b[1])) : v;
  }
  return a[1] + (b[1] - a[1]) * easeU((time - a[0]) / span, a[2]);
}
/** 補間しない列（[[時刻, 値], …]）で、その時刻に効いている値。まだなら undefined。 */
function sampleStep(keys, time) {
  let v;
  for (const k of keys) { if (k[0] > time) break; v = k[1]; }
  return v;
}

/** 動き 1 つの、時刻 time での姿勢。無い骨・スロットは入れない。 */
function samplePose(motion, time) {
  const bones = {}, slots = {};
  const mb = motion.bones || {}, ms = motion.slots || {};
  for (const id in mb) {
    const p = { rot: 0, tx: 0, ty: 0, sx: 1, sy: 1 };
    for (const prop in mb[id]) p[prop] = sampleKeys(mb[id][prop], time, prop === 'sx' || prop === 'sy' ? SCALE_LOW : undefined);
    bones[id] = p;
  }
  // 半目・見開きの顔の目: 骨の sy はまぶたの分こみなので、除いた分に替えて、まぶたの分（lid）は出す絵が決まってから掛ける（_items）
  for (const id in motion.lids || {}) {
    const l = motion.lids[id];
    bones[id] = Object.assign({}, bones[id] || REST, { sy: l.sy ? sampleKeys(l.sy, time, SCALE_LOW) : 1, lid: sampleKeys(l.lid, time) });
  }
  for (const id in ms) {
    const s = {};
    if (ms[id].alpha) s.alpha = Math.min(1, Math.max(0, sampleKeys(ms[id].alpha, time)));
    if (ms[id].z) { const z = sampleStep(ms[id].z, time); if (z !== undefined) s.z = z; }
    if (ms[id].tag) {
      let g;
      for (const k of ms[id].tag) { if (k[0] > time) break; g = k; }
      if (g) {
        s.tag = g[1];
        if (g[2] != null) s.shape = g[2];
        if (g[3] != null) s.level = g[3];
        if (g[4] !== undefined) s.pick = g[4] === false ? null : g[4];
      }
    }
    slots[id] = s;
  }
  return { bones, slots, ground: motion.ground ? 1 : 0 };
}
const emptyPose = () => ({ bones: {}, slots: {}, ground: 0 });

/** a と b を w（0 = a・1 = b）で混ぜる。only（{ bones, slots }）があれば、そこにある骨とスロットだけを混ぜて、ほかは a のまま。 */
function blendPose(a, b, w, only) {
  if (w <= 0) return a;
  if (w >= 1 && !only) return b;
  const bones = {}, slots = {};
  const mix = (id) => {
    const p = a.bones[id] || REST, q = b.bones[id] || REST;
    const o = {};
    for (const k of PROPS) o[k] = p[k] + (q[k] - p[k]) * w;
    if (p.lid !== undefined || q.lid !== undefined) { const from = p.lid === undefined ? 1 : p.lid; o.lid = from + ((q.lid === undefined ? 1 : q.lid) - from) * w; }
    return o;
  };
  for (const id in a.bones) bones[id] = only && !only.bones.has(id) ? a.bones[id] : mix(id);
  for (const id in b.bones) if (!bones[id] && (!only || only.bones.has(id))) bones[id] = mix(id);
  const late = w >= 0.5;
  const pick = (id) => {
    const p = a.slots[id] || {}, q = b.slots[id] || {};
    const o = {};
    const main = late ? q : p; // 補間できない物（印・重なり順）は、半分を超えた所で替わる
    if (main.tag !== undefined) o.tag = main.tag;
    for (const k of ['shape', 'level', 'pick']) if (main[k] !== undefined) o[k] = main[k];
    if (main.z !== undefined) o.z = main.z;
    if (p.alpha !== undefined || q.alpha !== undefined) {
      const pa = p.alpha === undefined ? 1 : p.alpha, qa = q.alpha === undefined ? 1 : q.alpha;
      o.alpha = pa + (qa - pa) * w;
    }
    return o;
  };
  for (const id in a.slots) slots[id] = only && !only.slots.has(id) ? a.slots[id] : pick(id);
  for (const id in b.slots) if (!slots[id] && (!only || only.slots.has(id))) slots[id] = pick(id);
  return { bones, slots, ground: only ? a.ground : a.ground + (b.ground - a.ground) * w };
}

/** 重ねる骨とスロットの集まりを合わせる・分ける（{ bones, slots }）。 */
function joined(a, b) {
  return b ? { bones: new Set([...a.bones, ...b.bones]), slots: new Set([...a.slots, ...b.slots]) } : a;
}
function split(a, b, both) {
  const f = (x, y) => new Set([...x].filter((k) => y.has(k) === both));
  return { bones: f(a.bones, b.bones), slots: f(a.slots, b.slots) };
}
/** 1 回転して終わった動きから混ぜるとき、逆に 1 回転して戻らないように引く角度（360 の倍数。骨 → 度）。 */
function turns(from, to) {
  const out = {};
  for (const id in from.bones) {
    const k = Math.round((from.bones[id].rot - (to.bones[id] || REST).rot) / 360) * 360;
    if (k) out[id] = k;
  }
  return out;
}
function unwind(pose, turn) {
  let bones = pose.bones;
  for (const id in turn || {}) if (bones[id]) bones = Object.assign({}, bones, { [id]: Object.assign({}, bones[id], { rot: bones[id].rot - turn[id] }) });
  return bones === pose.bones ? pose : { bones, slots: pose.slots, ground: pose.ground };
}

// ---- 読み込んだ物 ----------------------------------------------------------------------------

/** 書き出し 1 つ（JSON と絵）。create() で、何体でも作れる（絵は共有する）。 */
class RigAsset {
  constructor(doc, pages) {
    if (!doc || doc.format !== FORMAT) throw new Error('AmRig: アセットメーカーの Web ゲーム用の書き出しではありません');
    if (doc.version !== VERSION) throw new Error(`AmRig: この再生プログラムは version ${VERSION} 用です（ファイルは ${doc.version}）`);
    for (const f of doc.needs || []) if (!FEATURES.includes(f)) throw new Error(`AmRig: 新しい再生プログラムが要ります（${f}）`);
    if (pages && pages.length < doc.pages.length) throw new Error('AmRig: 絵が足りません');
    this.doc = doc;
    this.pages = pages ? pages.slice() : [];
    this.name = doc.name;
    this.bones = doc.bones;
    this.slots = doc.slots.map((s) => Object.assign({}, s, { images: s.images.slice() })); // addImage が、渡された doc を書き換えないように
    this.skins = doc.skins || [];
    this.motions = doc.motions || [];
    this._bone = new Map(doc.bones.map((b) => [b.id, b]));
    this._slot = new Map(this.slots.map((s) => [s.id, s]));
    this._image = new Map(doc.images.map((m) => [m.id, m]));
    this._seq = 0;
  }
  /** 動きを id か名前で引く（無ければ null）。 */
  motion(key) { return this.motions.find((m) => m.id === key) || this.motions.find((m) => m.name === key) || null; }
  skin(key) { return this.skins.find((s) => s.id === key) || this.skins.find((s) => s.name === key) || null; }
  slot(key) { return this._slot.get(key) || this.slots.find((s) => s.name === key) || null; }
  image(id) { return this._image.get(id) || null; }
  /** スロットに入れられる絵の一覧（[{ id, name, tag }]）。 */
  variants(slotKey) { const s = this.slot(slotKey); return s ? s.images.map((id) => this._image.get(id)) : []; }
  /**
   * あとから絵を足す（別に読み込んだ帽子や武器など）。x・y は、書き出したときのキャンバスでの左上。
   * 戻り値の id を hero.setSlot(slot, id) に渡す。
   */
  addImage(slotKey, o) {
    const s = this.slot(slotKey);
    if (!s) throw new Error(`AmRig: スロット「${slotKey}」がありません`);
    const w = o.w === undefined ? o.image.width : o.w, h = o.h === undefined ? o.image.height : o.h;
    let id;
    do id = `x${++this._seq}`; while (this._image.has(id));
    const page = Math.max(this.pages.length, this.doc.pages.length);
    this.pages[page] = o.image;
    this._image.set(id, {
      id, name: o.name || id, tag: null, page,
      src: [0, 0, o.image.width, o.image.height], at: [o.x, o.y, w, h],
      hull: [o.x, o.y, o.x + w, o.y, o.x + w, o.y + h, o.x, o.y + h],
    });
    s.images = s.images.concat(id);
    return id;
  }
  create(options) { return new RigCharacter(this, options); }
}

// ---- 1 体 --------------------------------------------------------------------------------------

/** 動いている 1 体。play・setSkin・update・draw を使う。 */
class RigCharacter {
  constructor(asset, options) {
    const o = options || {};
    this.asset = asset;
    const a = asset.doc.auto || {};
    /** 自動の動きの強さ（0 = 切・1 = 標準・2 まで）。いつでも変えてよい。 */
    this.auto = Object.assign({ breath: a.breath || 0, blink: a.blink || 0, sway: a.sway || 0 }, o.auto);
    /** 全体の速さ（1 = そのまま・0 = 止まる）。 */
    this.speed = 1;
    /** 体の外の動き（歩いて進む・急に止まる）で髪や服を揺らす強さ。0 = 切。moveTo で位置を知らせる。 */
    this.drag = o.drag === undefined ? 1 : o.drag;
    this._look = {};
    for (const s of asset.slots) this._look[s.id] = s.use;
    this._stand = null;
    this._layers = [];
    this._fns = {};
    this._seed(o.seed === undefined ? 1 : o.seed);
    this._sway = {};
    this._moved = 0;
    this._last = null;
    this._dirty = true;
    if (o.skin) this.setSkin(o.skin);
    const first = o.play === undefined ? (asset.motions[0] && asset.motions[0].id) : o.play;
    if (first) this.play(first, { fade: 0 });
    else this._compute(0);
  }

  // ---- 動き ----

  /**
   * 動きを始める。名前は id（'walk'）でも画面の名前（'歩き'）でもよい。無い名前なら false。
   *   fade  前の動きから混ぜる秒数（既定 0.15）       loop  繰り返すか（既定 = 書き出しのまま）
   *   speed この動きの速さ（既定 1）                  then  1 回きりの動きが終わったら続けて始める動き
   *   layer 重ねる段（既定 0）。1 以上は 0 の上に重なり、その動きが触る骨だけを上書きする（歩きながら手を振る）
   *   bones 重ねる骨とスロットの id の一覧（省略 = 動きが触る物ぜんぶ）
   *   restart 同じ動きの再生中でも頭から始めるか（既定 false）
   */
  play(name, options) {
    const o = options || {};
    const m = this.asset.motion(name);
    if (!m) return false;
    const n = o.layer || 0;
    const cur = this._layers[n];
    const loop = o.loop === undefined ? !!m.loop : !!o.loop;
    const speed = o.speed === undefined ? 1 : o.speed;
    if (cur && !cur.out && cur.motion === m && !o.restart && (loop || !cur.done)) {
      cur.speed = speed; cur.loop = loop; cur.then = o.then || null;
      return true;
    }
    const fade = Math.max(0, o.fade === undefined ? 0.15 : o.fade);
    const next = {
      motion: m, time: 0, speed, loop, done: false, then: o.then || null, fade, mix: fade > 0 ? 0 : 1, from: null, out: 0,
      only: n > 0 ? { bones: new Set(o.bones || Object.keys(m.bones || {})), slots: new Set(o.bones || Object.keys(m.slots || {})) } : null,
      started: false,
    };
    if (n === 0 && cur && fade > 0) {
      // 混ぜている途中でさらに替えたら、今の見た目（姿勢）から混ぜ直す
      next.from = cur.mix < 1 ? { pose: this._layerPose(cur) } : cur;
      if (next.from === cur) cur.from = null;
      next.turn = turns(next.from.pose || samplePose(cur.motion, cur.time), samplePose(m, 0));
    } else if (n === 0) next.mix = 1;
    else if (cur && fade > 0) {
      // 重ねた段を替えるとき（外している途中も）は、今の見た目から混ぜる
      const pose = this._basePose(n);
      next.from = { pose, only: joined(cur.only, cur.from && cur.from.only) };
      next.turn = turns(pose, samplePose(m, 0));
    }
    this._layers[n] = next;
    this._dirty = true;
    return true;
  }
  /** 重ねた段（1 以上）を外す。fade 秒で元へ戻る。 */
  stop(layer, options) {
    const l = this._layers[layer];
    if (!l || layer === 0) return;
    const fade = options && options.fade !== undefined ? options.fade : 0.15;
    if (fade > 0) l.out = fade; else this._layers[layer] = null;
    this._dirty = true;
  }
  /** 今の動きの id（段ごと）。 */
  playing(layer) { const l = this._layers[layer || 0]; return l ? l.motion.id : null; }
  /** 今の動きの時刻（秒）。 */
  time(layer) { const l = this._layers[layer || 0]; return l ? l.time : 0; }
  /** 時刻を動かす（合図は出さない）。 */
  seek(time, layer) {
    const l = this._layers[layer || 0];
    if (!l || !isFinite(time)) return;
    const dur = l.motion.duration, r = time % dur;
    // 正の時刻に長さを足して引くと端数が落ちて、キーの時刻をわずかに下回る。負のときだけ足す（anim.ts の sampleAnimation と同じ）
    l.time = l.loop ? (r < 0 ? (r + dur) % dur : r) : Math.min(Math.max(time, 0), dur);
    l.done = !l.loop && l.time >= l.motion.duration;
    l.started = true;
    this._dirty = true;
  }

  // ---- 合図 ----

  /** 'event'（動きに付いた印: 足音・当たり）・'loop'（1 周した）・'end'（1 回きりが終わった）。戻り値を呼ぶと外れる。 */
  on(type, fn) {
    (this._fns[type] = this._fns[type] || []).push(fn);
    return () => { this._fns[type] = this._fns[type].filter((f) => f !== fn); };
  }
  _emit(type, e) { for (const f of (this._fns[type] || []).slice()) f(e); }

  // ---- 着せ替え ----

  /** スキン（着せ替えの組）を着る。id か名前。無ければ false。スキンに入っていないスロットは変えない。 */
  setSkin(key) {
    const s = this.asset.skin(key);
    if (!s) return false;
    for (const slot in s.pick) if (slot in this._look) this._look[slot] = s.pick[slot];
    this._stand = null;
    this._dirty = true;
    return true;
  }
  /** スロット 1 つの絵を替える。絵は id か名前・null = 出さない。無ければ false。 */
  setSlot(slotKey, image) {
    const s = this.asset.slot(slotKey);
    if (!s) return false;
    if (image === null) this._look[s.id] = null;
    else {
      const list = s.images.map((id) => this.asset.image(id));
      const hit = list.find((m) => m.id === image) || list.find((m) => m.name === image);
      if (!hit) return false;
      this._look[s.id] = hit.id;
    }
    this._stand = null;
    this._dirty = true;
    return true;
  }
  /** 今の見た目（スロット → 絵の id）。保存して、あとで setLook に渡すと戻る。 */
  look() { return Object.assign({}, this._look); }
  setLook(look) { for (const s in look) if (look[s] === null || this.asset.image(look[s])) this.setSlot(s, look[s]); }

  // ---- 進める ----

  /** 世界での足もとの位置を知らせる（髪や服が、進む・止まる動きに付いてくる）。draw と同じ x と、同じ scale・flipX を渡す。呼ばなければ体の中の動きだけで揺れる。 */
  moveTo(x, options) {
    const o = options || {};
    const k = (o.flipX ? -1 : 1) / (o.scale || 1);
    const d = this._last && this._last.k === k ? (x - this._last.x) * k : 0;
    // 向きが変わったとき・遠くへ飛んだときは、揺れの元にしない
    if (Math.abs(d) <= this.asset.doc.unit * 2) this._moved += d * this.drag;
    this._last = { x, k };
  }
  /** dt 秒ぶん進める。 */
  update(dt) {
    const raw = dt > 0 && isFinite(dt) ? dt : 0;
    const d = raw * this.speed;
    for (let n = 0; n < this._layers.length; n++) if (this._layers[n]) this._advance(n, d);
    this._compute(Math.min(Math.abs(d), MAX_STEP));
  }
  _advance(n, d) {
    const l = this._layers[n];
    if (l.mix < 1) l.mix = l.fade > 0 ? Math.min(1, l.mix + Math.abs(d) / l.fade) : 1;
    if (l.mix >= 1 && l.from) l.from = null;
    if (l.from && l.from.motion) this._step(l.from, d, null);
    const before = this._layers[n];
    this._step(l, d, n);
    if (this._layers[n] !== before) return; // 合図の中で別の動きが始まった
    if (l.out > 0) {
      l.gone = (l.gone || 0) + Math.abs(d);
      if (l.gone >= l.out) this._layers[n] = null;
    }
  }
  /** 時刻を進める。n = null は、消えていく側（合図を出さない）。 */
  _step(l, d, n) {
    const m = l.motion, dur = m.duration;
    if (l.done || !(dur > 0)) return;
    const from = l.started ? l.time : -1e-9;
    let to = l.time + d * l.speed;
    l.started = true;
    let loops = 0;
    if (l.loop) { loops = Math.max(0, Math.floor(to / dur)); if (loops) to -= loops * dur; if (to < 0) to = ((to % dur) + dur) % dur; }
    else if (to >= dur) { to = dur; l.done = true; } else if (to < 0) to = 0;
    l.time = to;
    if (n === null) return;
    // 合図を受けた側が別の動きを始めたら（play・stop）、前の動きの残りの合図は出さない
    const live = () => this._layers[n] === l;
    const fire = (a, b) => { for (const e of m.events || []) if (e.t > a && e.t <= b && live()) this._emit('event', { name: e.name, motion: m.id, layer: n, time: e.t }); };
    if (loops) {
      fire(from, dur);
      if (live()) this._emit('loop', { motion: m.id, layer: n });
      fire(-1e-9, to);
    } else fire(from, to);
    if (l.done && this._layers[n] === l) {
      if (l.then) this.play(l.then, { layer: n });
      else if (n > 0 && !l.out) l.out = l.fade || 0.15;
      this._emit('end', { motion: m.id, layer: n });
    }
  }
  _layerPose(l) {
    const cur = samplePose(l.motion, l.time);
    if (!l.from) return cur;
    return blendPose(unwind(l.from.pose || samplePose(l.from.motion, l.from.time), l.turn), cur, l.mix);
  }
  /** 段を重ねた姿勢（自動の動きの前）。upto = その段まで（省略 = 全部）。 */
  _basePose(upto) {
    let pose = this._layers[0] ? this._layerPose(this._layers[0]) : emptyPose();
    for (let n = 1; n < this._layers.length && !(n > upto); n++) {
      const l = this._layers[n];
      if (!l) continue;
      const left = l.out > 0 ? Math.max(0, 1 - (l.gone || 0) / l.out) : 1, w = l.mix * left;
      if (l.from) {
        // 替える前の見た目: 新しい動きも触る骨は、上から混ぜる・触らない骨は、下の段へ戻していく
        const old = unwind(l.from.pose, l.turn);
        pose = blendPose(pose, old, left, split(l.from.only, l.only, true));
        pose = blendPose(pose, old, left * (1 - l.mix), split(l.from.only, l.only, false));
      }
      pose = blendPose(pose, samplePose(l.motion, l.time), w, l.only);
    }
    return pose;
  }

  // ---- 自動の動き（呼吸・まばたき・揺れ）----

  _seed(seed) {
    this._rng = (seed >>> 0) ^ 0x9e3779b9;
    this._clock = 0;
    this._rand(); this._rand();
    this._nextBlink = 0.6 + this._rand() * 2.4;
  }
  _rand() {
    this._rng = (this._rng + 0x6d2b79f5) >>> 0;
    let t = this._rng;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  _blink() {
    while (this._clock >= this._nextBlink + BLINK_TIME) this._nextBlink += BLINK_TIME + 3 + this._rand() * 3;
    if (this._clock < this._nextBlink) return 0;
    return 1 - Math.abs((2 * (this._clock - this._nextBlink)) / BLINK_TIME - 1);
  }
  _applyAuto(pose, step) {
    const doc = this.asset.doc, def = doc.auto || {}, m = this.auto;
    const bones = Object.assign({}, pose.bones), slots = Object.assign({}, pose.slots);
    const own = new Set();
    const bone = (id) => {
      if (!own.has(id)) { own.add(id); bones[id] = Object.assign({}, bones[id] || REST); }
      return bones[id];
    };
    this._clock += step;
    if (m.breath > 0 && this.asset._bone.has('chest')) {
      const ph = Math.sin((2 * Math.PI * this._clock) / BREATH_PERIOD);
      const chest = bone('chest');
      const k = 1 + BREATH_AMP * m.breath * ph;
      chest.sy *= k;
      chest.ty -= BREATH_RISE * m.breath * ph;
      for (const id in def.brace || {}) {
        // 四足: 前脚は胸の伸び縮みを打ち消して、足先を地面に残す
        const arm = bone(id);
        arm.sy /= k;
        arm.ty += (BREATH_RISE * m.breath * ph - def.brace[id] * (k - 1)) / k;
      }
    }
    if (m.blink > 0) {
      const amt = this._blink();
      if (amt > 0) for (const e of def.eyes || []) {
        const sd = this.asset._slot.get(e.slot);
        // 名前で絵を選んでいる目（「笑い目」など）は、絵もまぶたも自動では閉じない（auto.ts の pickHolds）
        const w = slots[e.slot];
        if (w && w.pick !== undefined && (w.pick === null || (w.pick !== '' && sd && seekName(sd.images.map((id) => this.asset.image(id)), w.pick, this._owned(e.slot), this.asset.image(this._look[e.slot]))))) continue;
        if (sd && sd.images.some((id) => this.asset.image(id).tag === 'closed')) {
          const cur = slots[e.slot];
          if (amt >= 0.5 && (!cur || cur.tag === undefined || cur.tag === null)) slots[e.slot] = Object.assign({}, cur, { tag: 'closed' });
        } else bone(e.bone).sy *= 1 - (1 - BLINK_MIN_SY) * Math.min(1, m.blink) * amt;
      }
    }
    if (m.sway > 0 && !(step > 0)) {
      // 時間を進めずに計算し直すとき（止めている間・着せ替えた直後）も、今の揺れのまま
      for (const id in this._sway) bone(id).rot += this._sway[id].phi * m.sway;
    } else if (m.sway > 0) {
      const n = Math.max(1, Math.ceil(step / SIM_STEP - 1e-9));
      const h = step / n;
      const mats = this._solve({ bones, slots });
      for (const b of doc.bones) {
        if (!b.sway || !b.parent) continue;
        const sw = b.sway, dm = mats[b.parent];
        const px = dm[0] * b.x + dm[2] * b.y + dm[4] + this._moved;
        const th = (Math.atan2(dm[1], dm[0]) * 180) / Math.PI;
        let st = this._sway[b.id];
        if (!st) st = this._sway[b.id] = { phi: 0, omega: 0, px, vx: 0, th, w: 0, steps: 0 };
        const vx = (px - st.px) / step, w = normDeg(th - st.th) / step;
        let ax = 0, al = 0;
        if (st.steps >= 2) { ax = (vx - st.vx) / step; al = (w - st.w) / step; }
        st.px = px; st.th = th; st.vx = vx; st.w = w; st.steps++;
        const drive = sw.inertia * (DRIVE_LIN * (ax / doc.unit) - DRIVE_ANG * al);
        for (let k = 0; k < n; k++) {
          st.omega += (-sw.k * st.phi - sw.c * st.omega + drive) * h;
          st.phi += st.omega * h;
          if (st.phi > sw.max) { st.phi = sw.max; if (st.omega > 0) st.omega = 0; }
          else if (st.phi < -sw.max) { st.phi = -sw.max; if (st.omega < 0) st.omega = 0; }
        }
        bone(b.id).rot += st.phi * m.sway;
      }
    }
    return { bones, slots, ground: pose.ground };
  }
  // ---- 骨の計算 ----

  /** 骨ごとの行列（基準の姿勢のキャンバス → 動かした後のキャンバス）。 */
  _solve(pose) {
    const doc = this.asset.doc, u = doc.unit;
    const world = {}, out = {};
    for (const b of doc.bones) {
      const p = pose.bones[b.id] || REST;
      const parent = b.parent ? this.asset._bone.get(b.parent) : null;
      const r = ((p.rot + (b.rot || 0)) * Math.PI) / 180;
      const cos = Math.cos(r), sin = Math.sin(r);
      const lx = b.x - (parent ? parent.x : 0) + p.tx * u, ly = b.y - (parent ? parent.y : 0) + p.ty * u;
      let w = [cos * p.sx, sin * p.sx, -sin * p.sy, cos * p.sy, lx, ly];
      if (parent) w = mul(world[parent.id], w);
      world[b.id] = w;
      out[b.id] = mul(w, [1, 0, 0, 1, -b.x, -b.y]);
    }
    return out;
  }
  /**
   * 色違いのスキンを着ている時の、その色の写しの id（絵を選ぶ時に先に見る。family.ts の wornAlts と同じ）。
   * 着ているスキンが書き出しに入っていない時は、最初の絵のままの間だけ、スロットの alts を使う。
   * 印や形の写しの無いスロット（髪など）は、塗った絵を着ていれば空の一覧（書き出しに空の一覧があるか、無ければ名前で見る）。
   */
  _owned(slotId) {
    const id = this._look[slotId];
    if (id === null || id === undefined) return undefined;
    const sd = this.asset._slot.get(slotId), now = this.asset.image(id);
    let worn;
    for (const s of this.asset.skins) {
      if (s.pick[slotId] !== id) continue;
      const alts = s.alts && s.alts[slotId];
      if (alts && alts.length) return alts;
      if (!worn && (alts || (sd && now && dyedBy(s, slotId, now, sd.images.map((k) => this.asset.image(k)))))) worn = [];
    }
    return sd && sd.alts && sd.use === id ? sd.alts : worn;
  }
  /** スロットに今出す絵。want（姿勢の tag・shape・level・pick）があれば、それに合う絵を選ぶ（pickImage）。 */
  _imageOf(slot, want) {
    const id = this._look[slot.id];
    if (id === null || id === undefined) return null;
    if (!want || (!want.tag && !want.shape && want.pick === undefined)) return this.asset.image(id);
    const owned = want.tag || want.shape || want.pick ? this._owned(slot.id) : undefined;
    return pickImage(slot.id, slot.images.map((k) => this.asset.image(k)), this.asset.image(id), want, owned);
  }
  _items(pose, mats) {
    const list = [], eyes = (this.asset.doc.auto || {}).eyes || [];
    this.asset.slots.forEach((s, i) => {
      const sp = pose.slots[s.id];
      const alpha = sp && sp.alpha !== undefined ? sp.alpha : 1;
      if (alpha <= 0) return;
      const image = this._imageOf(s, sp);
      if (!image) return;
      // まぶたの分は、目の絵だけに掛ける。「閉じ」の絵と、目の骨に付けたほかのパーツ（まつ毛など）には掛けない（編集画面の faceItems と同じ）
      const lid = (pose.bones[s.bone] || REST).lid;
      let matrix = mats[s.bone];
      if (lid !== undefined && image.tag !== 'closed' && eyes.some((e) => e.slot === s.id)) matrix = mul(matrix, [1, 0, 0, lid, 0, this.asset._bone.get(s.bone).y * (1 - lid)]);
      list.push({ slot: s.id, image, matrix, alpha: Math.min(1, alpha), z: s.z + ((sp && sp.z) || 0), i });
    });
    return list.sort((a, b) => a.z - b.z || a.i - b.i);
  }
  /** 見えている絵の一番低い点。part = 'body'・'head'（四足で、体と首から先を分けて測る）・省略 = 全部。 */
  _lowest(items, part) {
    const g = this.asset.doc.ground || {}, skip = g.skip || [], head = (g.lift && g.lift.slots) || [];
    let low = -Infinity;
    for (const it of items) {
      if (skip.includes(it.slot) || (part && head.includes(it.slot) !== (part === 'head'))) continue;
      const h = it.image.hull, m = it.matrix;
      if (h) for (let k = 0; k < h.length; k += 2) low = Math.max(low, m[1] * h[k] + m[3] * h[k + 1] + m[5]);
    }
    return low;
  }
  /** 基準の姿勢（骨を動かしていない）での低い点。出している絵だけで決まるので、_compute が 1 度測って覚え（_stand）、着せ替えたら測り直す。 */
  _standing() {
    const I = [1, 0, 0, 1, 0, 0], still = {};
    for (const b of this.asset.bones) still[b.id] = I;
    const at = this._items(emptyPose(), still);
    const part = (this.asset.doc.ground || {}).lift && isFinite(this._lowest(at, 'body')) ? 'body' : undefined;
    const rest = this._lowest(at, part);
    // 立っているときから足より下にある物（長いたてがみ・手綱など）は、その高さまで許す（編集画面の applyGround と同じ）
    return { part, rest, floor: Math.max(rest, this._lowest(at, 'head')) + 0.5 };
  }
  _compute(step) {
    let pose = this._applyAuto(this._basePose(), step);
    let mats = this._solve(pose);
    let items = this._items(pose, mats);
    if (pose.ground > 0) {
      // 接地: 一番低い点を、基準の姿勢の足の裏の高さにそろえる
      const { part, rest, floor } = this._stand || (this._stand = this._standing());
      const lift = (this.asset.doc.ground || {}).lift, amount = pose.ground;
      const dy = (rest - this._lowest(items, part)) * amount;
      if (isFinite(dy) && dy !== 0) {
        const root = this.asset.bones[0].id, p = pose.bones[root] || REST;
        pose = { bones: Object.assign({}, pose.bones, { [root]: Object.assign({}, p, { ty: p.ty + dy / this.asset.doc.unit }) }), slots: pose.slots, ground: 0 };
        mats = this._solve(pose);
        items = this._items(pose, mats);
      }
      if (part && isFinite(rest) && amount >= 1 && this._lowest(items, 'head') > floor) {
        // 四足: 頭が地面より下へ出る分だけ、首を起こす（編集画面の applyGround と同じ探し方）
        const base = pose, p = base.bones[lift.bone] || REST;
        const raise = (a) => {
          pose = { bones: Object.assign({}, base.bones, { [lift.bone]: Object.assign({}, p, { rot: p.rot - a }) }), slots: base.slots, ground: 0 };
          mats = this._solve(pose);
          items = this._items(pose, mats);
        };
        let lo = 0, hi = lift.max;
        for (let i = 0; i < 8; i++) { const m = (lo + hi) / 2; raise(m); if (this._lowest(items, 'head') > floor) lo = m; else hi = m; }
        raise(hi);
      }
    }
    this._mats = mats;
    this._list = items;
    this._dirty = false;
  }
  _fresh() { if (this._dirty) this._compute(0); }

  // ---- 描く ----

  /**
   * 今の絵の並び（奥 → 手前）。自分のエンジン（Pixi・Phaser・WebGL など）で描くときに使う。
   * image.page = 何枚目の絵か・image.src = その中の [x, y, w, h]・image.at = 基準の姿勢での [x, y, w, h]・
   * matrix = at の座標を動かす行列 [a, b, c, d, e, f]。足もとは asset.doc.origin。
   */
  items() { this._fresh(); return this._list; }
  /** Canvas 2D に描く。x・y は足もとの位置。options.alpha = 全体の透け（パーツの重なりは透けない）。 */
  draw(ctx, x, y, options) {
    this._fresh();
    const o = options || {};
    if (o.alpha !== undefined && o.alpha < 1) {
      if (o.alpha <= 0) return;
      const sheet = scratch(ctx);
      if (sheet) {
        // 1 枚の絵にまとめてから薄くする（パーツごとに薄くすると、下のパーツが透けて見える）
        this.draw(sheet, x, y, Object.assign({}, o, { alpha: 1 }));
        ctx.save();
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.globalAlpha *= o.alpha;
        ctx.drawImage(sheet.canvas, 0, 0);
        ctx.restore();
        return;
      }
    }
    const s = o.scale === undefined ? 1 : o.scale, org = this.asset.doc.origin;
    const alpha = ctx.globalAlpha, whole = o.alpha === undefined ? 1 : o.alpha;
    ctx.save();
    ctx.translate(x, y);
    if (o.rotation) ctx.rotate((o.rotation * Math.PI) / 180);
    ctx.scale(o.flipX ? -s : s, s);
    ctx.translate(-org.x, -org.y);
    for (const it of this._list) {
      const page = this.asset.pages[it.image.page], a = it.image.src, b = it.image.at, m = it.matrix;
      if (!page) continue;
      ctx.save();
      ctx.transform(m[0], m[1], m[2], m[3], m[4], m[5]);
      ctx.globalAlpha = alpha * whole * it.alpha;
      ctx.drawImage(page, a[0], a[1], a[2], a[3], b[0], b[1], b[2], b[3]);
      ctx.restore();
    }
    ctx.restore();
  }
  /** 骨の付け根の位置（足もとが 0,0。draw と同じ scale・flipX を渡すと、描いた絵の上の位置になる）。手に効果を出す・頭に名札を出すのに使う。 */
  point(boneId, options) {
    this._fresh();
    const b = this.asset._bone.get(boneId);
    if (!b) return null;
    const o = options || {}, s = o.scale === undefined ? 1 : o.scale, m = this._mats[boneId], org = this.asset.doc.origin;
    return {
      x: (m[0] * b.x + m[2] * b.y + m[4] - org.x) * (o.flipX ? -s : s),
      y: (m[1] * b.x + m[3] * b.y + m[5] - org.y) * s,
    };
  }
}

// ---- 全体を薄くするときの下書き ----
let spare = null;
/** ctx と同じ大きさ・同じ変形の、空の Canvas（使い回す）。作れない環境では null（パーツごとに薄くする）。 */
function scratch(ctx) {
  const c = ctx.canvas;
  if (!c || !ctx.getTransform || !ctx.setTransform || !(c.width > 0 && c.height > 0)) return null;
  if (!spare) {
    const made = typeof OffscreenCanvas === 'function' ? new OffscreenCanvas(1, 1) : typeof document === 'object' ? document.createElement('canvas') : null;
    spare = made && made.getContext('2d');
    if (!spare) return null;
  }
  spare.canvas.width = c.width; // 大きさを入れ直すと、空になり変形も元に戻る
  spare.canvas.height = c.height;
  spare.setTransform(ctx.getTransform());
  spare.imageSmoothingEnabled = ctx.imageSmoothingEnabled;
  return spare;
}

// ---- 読み込み（ブラウザ）-------------------------------------------------------------------------

function loadImage(url) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    if (/^https?:/i.test(url)) img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`AmRig: 絵を読めません（${String(url).slice(0, 120)}）`));
    img.src = url;
  });
}
/** .amrig.json の URL か、読み込み済みの中身から RigAsset を作る。絵は JSON と同じ場所から読む（options.image(name) で変えられる）。 */
async function load(source, options) {
  let doc = source, base = '';
  if (typeof source === 'string') {
    const r = await fetch(source);
    if (!r.ok) throw new Error(`AmRig: ${source} を読めません（${r.status}）`);
    doc = await r.json();
    base = new URL(source, document.baseURI).href;
  }
  const at = (name) => {
    if (options && options.image) return options.image(name);
    return /^(data|blob):/.test(name) || !base ? name : new URL(encodeURIComponent(name), base).href;
  };
  if (!doc || doc.format !== FORMAT) return new RigAsset(doc);
  return new RigAsset(doc, await Promise.all(doc.pages.map((p) => loadImage(at(p.image)))));
}

export { load, RigAsset, RigCharacter, VERSION };
