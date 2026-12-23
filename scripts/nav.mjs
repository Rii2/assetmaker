// 通しの試験で共通に使う「画面へ移る」と「開いた後の画面」（e2e-*.mjs が読む）。
//
// 絵を決めずに開くと復元（PSD はレイヤー）から始まるが、多くの試験は「絵を開いたら、調べたい画面に居る」前提で書いてある。
// LANDING をページの始めに入れておくと、#file-input・サンプル・ドロップ・貼り付けで最初の画面から絵を開いたとき、
// localStorage の assetmaker.ws（試験の open({'assetmaker.ws': …}) が入れる。無ければ vector）の画面へタブで移る。
// 目的の札から開く動き（e2e-entrance.mjs）を調べる試験では入れない。
export const LANDING = `(() => {
  const KEY = 'assetmaker.ws';
  let armed = false;
  const arm = (e) => {
    if (e.type === 'change' && e.target?.id !== 'file-input') return;
    if (e.type === 'click' && !e.target?.closest?.('#btn-sample')) return;
    armed = document.getElementById('app')?.dataset.ws === 'import';
    // ファイルなら、開く前にタブを押しておく（「絵を選ぶと、その画面で始まる」になる）。途中で別の画面を通らない
    if (armed && e.type === 'change') {
      armed = false;
      const click = e.target.click;
      e.target.click = () => {}; // ファイルを選ぶ窓は出さない
      try { tab().click(); } finally { e.target.click = click; }
    }
  };
  const tab = () => { const v = localStorage.getItem(KEY); return document.querySelector('#ws-tabs [data-ws="' + (v && v !== 'import' && v !== 'export' ? v : 'vector') + '"]'); };
  for (const t of ['change', 'click', 'drop', 'paste']) window.addEventListener(t, arm, true);
  document.addEventListener('DOMContentLoaded', () => {
    const app = document.getElementById('app');
    if (!app) return;
    new MutationObserver(() => {
      const ws = app.dataset.ws;
      if (ws === 'import') return;
      if (armed && app.dataset.state === 'loaded') {
        armed = false;
        const to = tab();
        if (to && to.dataset.ws !== ws) { to.click(); return; }
      }
      try { localStorage.setItem(KEY, ws); } catch { /* 保存できない環境 */ }
    }).observe(app, { attributes: true, attributeFilter: ['data-ws', 'data-state'] });
  });
})();`;

/** 画面 name へ移る式（ページの中で動かす）。最初の画面は左上の印、書き出しは Alt+7（どちらもタブは無い）。 */
export const navTo = (name) => (name === 'import' ? `document.querySelector('.topbar .brand').click(), true`
  : name === 'export' ? `document.body.dispatchEvent(new KeyboardEvent('keydown', { altKey: true, code: 'Digit7', key: '7', bubbles: true, cancelable: true })), true`
    : `document.querySelector('#ws-tabs [data-ws="${name}"]').click(), true`);
