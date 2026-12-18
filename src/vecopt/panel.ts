import { makeHelp } from '../help.ts';
import {
  detectPreset, diffText, loadVecopt, reportRows, sanitizeVecopt, saveVecopt, summaryText, warnPlan, weakerPreset,
  type VecoptPreset, type VecoptSettings,
} from './model.ts';
import { OPTIMIZE_PRESETS, OPTIMIZE_PRESET_META, type OptimizeDiff, type OptimizeOptions, type OptimizePresetId, type OptimizeReport } from './types.ts';
import './vecopt.css';

/**
 * 04 ベクター の「最適化」（p345-ui-spec §3）。#vecopt-panel の中身を描く。
 * 計算・worker・中央の出し分けは main.ts の [P4] の区画（このパネルは host の関数でやりとりするだけ）。
 */

export type VecoptView = 'after' | 'before';

export interface VecoptHost {
  root: HTMLElement;
  /** 設定が変わった（what: on = 入り切り・opts = 強さと細かい設定）。連打されるので、受け取り側で 150ms ほど待つ。 */
  change(s: VecoptSettings, what: 'on' | 'opts'): void;
  /** 中央に出すベクターの切替。 */
  view(v: VecoptView): void;
}

export interface VecoptState {
  /** 図形が 1 つ以上あるベクターが在る。 */
  hasShapes: boolean;
  /** 計算中（report は前の結果のまま薄く出す）。 */
  busy: boolean;
  report: OptimizeReport | null;
  diff: OptimizeDiff | null;
  /** 失敗の文（あるとき札の代わりに出す）。 */
  error: string | null;
}

export interface VecoptPanel {
  settings(): VecoptSettings;
  setState(s: VecoptState): void;
  view(): VecoptView;
  /** 中央の切替を「最適化後」に戻す（別の画像を開いたとき）。 */
  resetView(): void;
  /** 最適化の設定を既定（オフ・標準）に戻す。区画の開閉は変えない。戻した設定を返す。 */
  resetSettings(): VecoptSettings;
  /** 試験・統合用: 設定を外から変える（画面も直す）。 */
  apply(s: VecoptSettings): void;
}

const CHEV = '<svg class="chev" viewBox="0 0 24 24" aria-hidden="true"><use href="#i-chevron" /></svg>';
const STRENGTHS: { id: VecoptPreset; title: string; sub: string }[] = [
  { id: 'light', title: OPTIMIZE_PRESET_META.light.title, sub: OPTIMIZE_PRESET_META.light.sub },
  { id: 'standard', title: OPTIMIZE_PRESET_META.standard.title, sub: OPTIMIZE_PRESET_META.standard.sub },
  { id: 'strong', title: OPTIMIZE_PRESET_META.strong.title, sub: OPTIMIZE_PRESET_META.strong.sub },
  { id: 'custom', title: 'カスタム', sub: '細かい設定を手で変えています' },
];
const PRECISIONS = [0, 1, 2, 3];
const SWITCHES: { key: 'dedupe' | 'mergeSameColor' | 'straighten' | 'repair'; text: string }[] = [
  { key: 'dedupe', text: '重なった図形を除く' },
  { key: 'mergeSameColor', text: '同じ色をまとめる' },
  { key: 'straighten', text: 'ほぼ直線を直線に' },
  { key: 'repair', text: '壊れた形を直す' },
];

export function createVecoptPanel(host: VecoptHost): VecoptPanel {
  const root = host.root;
  const s: VecoptSettings = loadVecopt(localStorage);
  let state: VecoptState = { hasShapes: false, busy: false, report: null, diff: null, error: null };
  let view: VecoptView = 'after';
  let hadReport = false;
  let lastUserScroll = 0;
  const scroller = root.closest('.inspector-scroll');
  for (const t of ['wheel', 'touchmove', 'keydown', 'pointerdown']) scroller?.addEventListener(t, () => { lastUserScroll = Date.now(); }, { passive: true });

  root.innerHTML = `
  <details class="section vo-sec" data-sec="optimize" data-vo="sec">
    <summary><span>最適化</span><span class="summary-value" data-vo="sum"></span>${CHEV}</summary>
    <div class="section-body vo-body">
      <label class="switch vo-first">
        <span class="switch-text">最適化する<small>節点を減らして、ファイルを軽くします</small></span>
        <input type="checkbox" role="switch" data-vo="on" />
        <span class="track" aria-hidden="true"></span>
      </label>
      <div class="vo-main" data-vo="main" hidden>
        <div class="field">
          <div class="label"><span class="label-text"><span id="vo-l-strength">強さ</span><span data-help="vo-h-strength|強さの説明|強いほど節点とファイルが減ります。そのぶん形が少し変わるので、下の「形の差」を見て選んでください。"></span></span></div>
          <div class="seg" role="radiogroup" aria-labelledby="vo-l-strength" data-vo="strength">
            ${STRENGTHS.map((p) => `<button type="button" role="radio" aria-checked="false" data-value="${p.id}" aria-label="${p.title}（${p.sub}）" data-tip="${p.sub}">${p.title}</button>`).join('')}
          </div>
        </div>
        <p class="vo-empty" data-vo="empty" hidden>ベクターがまだありません</p>
        <p class="rs-reason vo-error" data-vo="error" hidden role="alert"></p>
        <div class="rs-card vo-card" data-vo="card" hidden aria-live="polite">
          <div class="rs-card-head"><span class="rs-card-title">最適化の結果</span><span class="vo-spin" data-vo="spin" hidden role="status" aria-label="計算中"></span></div>
          <dl class="vo-rows" data-vo="rows"></dl>
          <p class="vo-diff" data-vo="diff"></p>
          <div class="vo-warn" data-vo="warn" hidden>
            <span class="vo-warn-text" data-vo="warn-text"></span>
            <button type="button" class="btn btn-secondary btn-sm" data-vo="weaker">弱くする</button>
          </div>
          <div class="vo-warn vo-prec" data-vo="prec" hidden>
            <span class="vo-warn-text">座標の細かさが原因かもしれません</span>
            <button type="button" class="btn btn-secondary btn-sm" data-vo="prec-fix">細かさを 2 に戻す</button>
          </div>
          <p class="vo-advice" data-vo="advice" hidden>弱くしても変わるときは、最適化をオフにしてください</p>
        </div>
        <div class="seg vo-view" role="radiogroup" aria-label="中央に出すベクター" data-vo="view" hidden>
          <button type="button" role="radio" aria-checked="true" data-value="after">最適化後</button>
          <button type="button" role="radio" aria-checked="false" data-value="before">最適化前</button>
        </div>
        <details class="section vo-fine" data-vo="fine">
          <summary><span>細かく設定</span>${CHEV}</summary>
          <div class="section-body">
            <div class="field">
              <div class="label"><span class="label-text"><label for="vo-simplify">節点の削減</label><span data-help="vo-h-simplify|節点の削減の説明|大きいほど、曲線を少ない節点でまとめ直します。"></span></span><output data-vo="out-simplify"></output></div>
              <input type="range" id="vo-simplify" min="0" max="100" step="1" data-vo="simplify" />
            </div>
            <div class="field">
              <div class="label"><span class="label-text"><label for="vo-smooth">曲線の滑らかさ</label><span data-help="vo-h-smooth|曲線の滑らかさの説明|大きいほど、細かな凹凸をならして節点を減らします。"></span></span><output data-vo="out-smooth"></output></div>
              <input type="range" id="vo-smooth" min="0" max="100" step="1" data-vo="smooth" />
            </div>
            <div class="field">
              <div class="label"><span class="label-text"><label for="vo-corner">角の鋭さ</label><span data-help="vo-h-corner|角の鋭さの説明|この角度より急な折れは角として残し、丸めません。"></span></span><output data-vo="out-corner"></output></div>
              <input type="range" id="vo-corner" min="90" max="175" step="5" data-vo="corner" />
            </div>
            <div class="field">
              <div class="label"><span class="label-text"><label for="vo-minarea">小さな図形を除く</label><span data-help="vo-h-minarea|小さな図形を除くの説明|この面積（元画像の画素²）より小さい図形を除きます。0 は除きません。重ね方が「切り抜き」のときは、穴が空く物は除きません。"></span></span><output data-vo="out-minarea"></output></div>
              <input type="range" id="vo-minarea" min="0" max="50" step="1" data-vo="minarea" />
            </div>
            <div class="field">
              <div class="label"><span class="label-text"><span id="vo-l-precision">座標の細かさ（小数の桁）</span><span data-help="vo-h-precision|座標の細かさの説明|書き出すときの小数の桁数です。桁を減らすとファイルが軽くなり、形が少し荒くなります。"></span></span></div>
              <div class="seg" role="radiogroup" aria-labelledby="vo-l-precision" data-vo="precision">
                ${PRECISIONS.map((p) => `<button type="button" role="radio" aria-checked="false" data-value="${p}">${p}</button>`).join('')}
              </div>
            </div>
            <div class="field vo-switches">
              <div class="label"><span class="label-text"><span>処理</span><span data-help="vo-h-steps|処理の説明|重なった図形を除く: 同じ色・同じ形の重複を 1 つにします。同じ色をまとめる: 隣り合う同じ色を 1 つの path にします。ほぼ直線を直線に: ほぼまっすぐな曲線を直線にします。壊れた形を直す: 閉じていない・点が足りない path を直します。"></span></span></div>
              ${SWITCHES.map((w) => `<label class="switch"><span class="switch-text">${w.text}</span><input type="checkbox" role="switch" data-vo="sw-${w.key}" /><span class="track" aria-hidden="true"></span></label>`).join('')}
            </div>
          </div>
        </details>
      </div>
    </div>
  </details>`;

  for (const slot of root.querySelectorAll<HTMLElement>('[data-help]')) {
    const [id, label, text] = slot.dataset.help!.split('|');
    slot.replaceWith(makeHelp(text, label, id));
  }

  const q = <T extends HTMLElement = HTMLElement>(k: string) => root.querySelector<T>(`[data-vo="${k}"]`)!;
  const sec = q<HTMLDetailsElement>('sec');
  const fine = q<HTMLDetailsElement>('fine');
  const onIn = q<HTMLInputElement>('on');
  const main = q('main');
  const ranges = {
    simplify: q<HTMLInputElement>('simplify'),
    smooth: q<HTMLInputElement>('smooth'),
    corner: q<HTMLInputElement>('corner'),
    minarea: q<HTMLInputElement>('minarea'),
  };
  const sw = Object.fromEntries(SWITCHES.map((w) => [w.key, q<HTMLInputElement>(`sw-${w.key}`)])) as Record<(typeof SWITCHES)[number]['key'], HTMLInputElement>;

  const save = () => saveVecopt(localStorage, s);
  const rangeFill = (input: HTMLInputElement) => {
    const f = (Number(input.value) - Number(input.min)) / (Number(input.max) - Number(input.min));
    input.style.setProperty('--fill', `${f * 100}%`);
  };

  function setRadio(group: HTMLElement, value: string | null) {
    const btns = [...group.querySelectorAll<HTMLButtonElement>('[role="radio"]')];
    btns.forEach((b, i) => {
      const on = b.dataset.value === value;
      b.setAttribute('aria-checked', String(on));
      b.tabIndex = on || (value === null && i === 0) ? 0 : -1;
    });
  }
  function bindRadio(group: HTMLElement, onPick: (v: string) => void) {
    const btns = [...group.querySelectorAll<HTMLButtonElement>('[role="radio"]')];
    const pick = (b: HTMLButtonElement) => { setRadio(group, b.dataset.value ?? ''); onPick(b.dataset.value ?? ''); };
    btns.forEach((b, i) => {
      b.addEventListener('click', () => pick(b));
      b.addEventListener('keydown', (e) => {
        const d = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0;
        if (!d) return;
        e.preventDefault();
        const next = btns[(i + d + btns.length) % btns.length];
        next.focus();
        pick(next);
      });
    });
  }

  /** 設定 → 部品（値・ラベル・押されている札）。 */
  function syncControls() {
    const o = s.opts;
    onIn.checked = s.on;
    main.hidden = !s.on;
    ranges.simplify.value = String(Math.round(o.simplify * 100));
    ranges.smooth.value = String(Math.round(o.smooth * 100));
    ranges.corner.value = String(o.cornerAngle);
    ranges.minarea.value = String(o.minArea);
    q('out-simplify').textContent = String(Math.round(o.simplify * 100));
    q('out-smooth').textContent = String(Math.round(o.smooth * 100));
    q('out-corner').textContent = `${o.cornerAngle}°`;
    q('out-minarea').textContent = o.minArea === 0 ? 'しない' : `${o.minArea} px²`;
    for (const r of Object.values(ranges)) rangeFill(r);
    for (const w of SWITCHES) sw[w.key].checked = o[w.key];
    setRadio(q('strength'), s.preset);
    setRadio(q('precision'), String(o.precision));
    q('sum').textContent = summaryText(s.on, state.hasShapes, state.report);
    sec.open = s.open;
    fine.open = s.fine;
  }

  /** 部品を動かして値が変わった。プリセットと同じ値ならその札、違えば「カスタム」。 */
  function edited(patch: Partial<OptimizeOptions>) {
    s.opts = { ...s.opts, ...patch };
    s.preset = detectPreset(s.opts);
    syncControls();
    save();
    host.change(structuredClone(s), 'opts');
  }

  onIn.addEventListener('change', () => {
    s.on = onIn.checked;
    syncControls();
    renderState();
    save();
    host.change(structuredClone(s), 'on');
  });
  bindRadio(q('strength'), (v) => {
    if (v === 'custom') {
      // 値は変えず、札だけ「カスタム」にして細かい設定を開く。
      s.preset = 'custom';
      s.fine = true;
      syncControls();
      save();
      return;
    }
    s.opts = { ...OPTIMIZE_PRESETS[v as OptimizePresetId] };
    s.preset = v as OptimizePresetId;
    syncControls();
    save();
    host.change(structuredClone(s), 'opts');
  });
  ranges.simplify.addEventListener('input', () => edited({ simplify: Number(ranges.simplify.value) / 100 }));
  ranges.smooth.addEventListener('input', () => edited({ smooth: Number(ranges.smooth.value) / 100 }));
  ranges.corner.addEventListener('input', () => edited({ cornerAngle: Number(ranges.corner.value) }));
  ranges.minarea.addEventListener('input', () => edited({ minArea: Number(ranges.minarea.value) }));
  bindRadio(q('precision'), (v) => edited({ precision: Number(v) }));
  for (const w of SWITCHES) sw[w.key].addEventListener('change', () => edited({ [w.key]: sw[w.key].checked }));
  sec.addEventListener('toggle', () => { s.open = sec.open; save(); });
  fine.addEventListener('toggle', () => { s.fine = fine.open; save(); });
  bindRadio(q('view'), (v) => { view = v === 'before' ? 'before' : 'after'; host.view(view); });
  q('prec-fix').addEventListener('click', () => edited({ precision: 2 }));
  q('weaker').addEventListener('click', () => {
    const id = weakerPreset(s.opts);
    if (!id) return;
    s.opts = { ...OPTIMIZE_PRESETS[id] };
    s.preset = id;
    syncControls();
    save();
    host.change(structuredClone(s), 'opts');
  });

  /** 結果の札・警告・空の文・計算中の印。 */
  function renderState() {
    const { hasShapes, busy, report, diff, error } = state;
    const on = s.on;
    q('sum').textContent = summaryText(on, hasShapes, report, !!error);
    q('empty').hidden = !(on && !hasShapes);
    q('error').hidden = !(on && hasShapes && !!error);
    q('error').textContent = error ? `最適化できませんでした（${error}）。そのまま書き出します。` : '';
    const showCard = on && hasShapes && !error;
    const card = q('card');
    card.hidden = !showCard;
    q('view').hidden = !showCard;
    card.classList.toggle('vo-busy', busy);
    card.setAttribute('aria-busy', String(busy));
    q('spin').hidden = !busy;
    const rows = q('rows');
    if (showCard) {
      const list = report ? reportRows(report) : [
        { key: 'nodes', label: '節点', before: '—', after: '—', delta: '' },
        { key: 'shapes', label: '図形', before: '—', after: '—', delta: '' },
        { key: 'bytes', label: 'サイズ', before: '—', after: '—', delta: '' },
      ];
      rows.replaceChildren(...list.map((r) => {
        const div = document.createElement('div');
        div.dataset.row = r.key;
        const dt = document.createElement('dt');
        dt.textContent = r.label;
        const dd = document.createElement('dd');
        dd.className = 'vo-vals';
        dd.innerHTML = '<span class="vo-before"></span><span class="vo-arrow" aria-hidden="true">→</span><span class="vo-after"></span>';
        dd.querySelector('.vo-before')!.textContent = r.before;
        dd.querySelector('.vo-after')!.textContent = r.after;
        const dl = document.createElement('dd');
        dl.className = `vo-delta${r.delta.startsWith('−') ? ' vo-down' : ''}`;
        dl.textContent = r.delta;
        div.append(dt, dd, dl);
        return div;
      }));
      // 試験・統合用に、数値そのものを属性で持つ（表示は丸めた文字）。
      if (report) {
        card.dataset.nodesBefore = String(report.before.nodes);
        card.dataset.nodesAfter = String(report.after.nodes);
        card.dataset.shapesBefore = String(report.before.shapes);
        card.dataset.shapesAfter = String(report.after.shapes);
        card.dataset.bytesBefore = String(report.before.bytes);
        card.dataset.bytesAfter = String(report.after.bytes);
      } else for (const k of ['nodesBefore', 'nodesAfter', 'shapesBefore', 'shapesAfter', 'bytesBefore', 'bytesAfter']) delete card.dataset[k];
      const d = diffText(report ? diff : null);
      const diffEl = q('diff');
      diffEl.hidden = !report || d.warn;
      diffEl.textContent = report ? d.text : '';
      const warn = report && d.warn;
      q('warn').hidden = !warn;
      q('warn-text').textContent = warn ? d.text : '';
      card.classList.toggle('vo-warned', !!warn);
      const plan = warnPlan(s.opts);
      q('prec').hidden = !(warn && plan.precision);
      q('weaker').hidden = !plan.weaker;
      q('advice').hidden = !(warn && plan.advice);
      // 結果が最初に出たとき、札が画面の下端で見切れていたら静かに送る（利用者がスクロールしている最中は動かさない）
      if (report && !hadReport && Date.now() - lastUserScroll > 800) card.scrollIntoView({ block: 'nearest' });
    }
    hadReport = showCard && !!report;
  }

  syncControls();
  renderState();

  return {
    settings: () => structuredClone(s),
    setState(next) { state = next; renderState(); },
    view: () => view,
    resetView() { view = 'after'; setRadio(q('view'), 'after'); },
    resetSettings() {
      const keep = { open: s.open, fine: s.fine };
      Object.assign(s, structuredClone(sanitizeVecopt(null)), keep);
      syncControls();
      renderState();
      save();
      return structuredClone(s);
    },
    apply(next) {
      Object.assign(s, structuredClone(next));
      syncControls();
      renderState();
      save();
    },
  };
}
