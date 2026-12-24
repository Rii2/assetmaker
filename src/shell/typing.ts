// キーを取ってよいかの見分け。画面ごとに書くと「つまみの後だけ Ctrl+Z が効かない」のような違いが出るので、ここに 1 つだけ置く。

/** 字を打つ所か（その間のキーは、字の欄の物）。つまみ・切り替え・色は字を打たないので、数えない。 */
export const typingIn = (t: EventTarget | null): boolean =>
  t instanceof Element && t.closest('input:not([type="range"]):not([type="checkbox"]):not([type="radio"]):not([type="color"]), select, textarea, [contenteditable]') !== null;

/** Space がその部品の物か = キーボードで来たボタン・折りたたみ・切り替え。マウスで押した後に残っているだけのフォーカスは数えない（Space は再生に使う）。 */
export const ownsSpace = (t: EventTarget | null): boolean =>
  t instanceof Element && t.closest('button, summary, a, input:not([type="range"])') !== null && t.matches(':focus-visible');
