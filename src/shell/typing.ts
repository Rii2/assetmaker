// キーを取ってよいかの見分け。画面ごとに書くと「つまみの後だけ Ctrl+Z が効かない」のような違いが出るので、ここに 1 つだけ置く。

/** 字を打つ所か（その間のキーは、字の欄の物）。つまみ・切り替え・色は字を打たないので、数えない。 */
export const typingIn = (t: EventTarget | null): boolean =>
  t instanceof Element && t.closest('input:not([type="range"]):not([type="checkbox"]):not([type="radio"]):not([type="color"]), select, textarea, [contenteditable]') !== null;

/**
 * 今のフォーカスが、マウスや指で押した後に残っているだけの物か。:focus-visible だけでは分からない（Chromium は、マウスで押したボタンでも、次のキーを押した瞬間に :focus-visible にする）。
 * 押すと true・キーでフォーカスが別の部品へ移ると false。窓を替えて戻っただけでは変えない。
 * 見張りは読み込んだ時に 1 回だけ付ける（画面を開く前に押した物も分かるように。窓の捕まえる段なので、ほかのキーの受け手より先）。
 */
let byMouse = false;
if (typeof window !== 'undefined') {
  let lastMouse = false, focused: EventTarget | null = null;
  window.addEventListener('pointerdown', () => { byMouse = lastMouse = true; }, true);
  window.addEventListener('keydown', () => { lastMouse = false; }, true);
  window.addEventListener('focusin', (e) => { if (e.target !== focused) byMouse = lastMouse; focused = e.target; }, true);
}

/** Space がその部品の物か = キーボードで来たボタン・折りたたみ・切り替え。マウスで押した後に残っているだけのフォーカスは数えない（Space は再生に使う）。 */
export const ownsSpace = (t: EventTarget | null): boolean =>
  t instanceof Element && t.closest('button, summary, a, input:not([type="range"])') !== null && t.matches(':focus-visible') && !byMouse;
