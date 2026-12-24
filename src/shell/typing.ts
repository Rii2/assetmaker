// キーを取ってよいかの見分け。画面ごとに書くと「つまみの後だけ Ctrl+Z が効かない」のような違いが出るので、ここに 1 つだけ置く。

/** 字を打つ所か（その間のキーは、字の欄の物）。つまみ・切り替え・色は字を打たないので、数えない。 */
export const typingIn = (t: EventTarget | null): boolean =>
  t instanceof Element && t.closest('input:not([type="range"]):not([type="checkbox"]):not([type="radio"]):not([type="color"]), select, textarea, [contenteditable]') !== null;

/**
 * 今のフォーカスが、マウスや指で押した後に残っているだけの物か。:focus-visible だけでは分からない（Chromium は、マウスで押したボタンでも、次のキーを押した瞬間に :focus-visible にする）。
 * 押すと true・Tab で来るか、キーでフォーカスが別の部品へ移ると false。窓を替えて戻っただけ・欄が作り直されて戻されただけ（前の部品が画面から消えている）では変えない。
 * 見張りは読み込んだ時に 1 回だけ付ける（画面を開く前に押した物も分かるように。窓の捕まえる段なので、ほかのキーの受け手より先）。
 */
let byMouse = false;
if (typeof window !== 'undefined') {
  let lastMouse = false, tab = false, focused: Node | null = null;
  window.addEventListener('pointerdown', () => { byMouse = lastMouse = true; }, true);
  window.addEventListener('keydown', (e) => { lastMouse = false; tab = e.key === 'Tab'; }, true);
  window.addEventListener('focusin', (e) => { if (tab || (e.target !== focused && focused?.isConnected !== false)) byMouse = lastMouse; focused = e.target as Node | null; }, true);
}

/** Space がその部品の物か = キーボードで来たボタン・折りたたみ・切り替え。マウスで押した後に残っているだけのフォーカスは数えない（Space は再生に使う）。 */
export const ownsSpace = (t: EventTarget | null): boolean =>
  t instanceof Element && t.closest('button, summary, a, input:not([type="range"])') !== null && t.matches(':focus-visible') && !byMouse;
