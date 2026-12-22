"""See-through を、See-through 用の Python で 1 回だけ動かす小さな入れ物（AI サーバの Python では動かさない）。

`<See-through の python> -u seethrough_runner.py <See-through のフォルダ> <inference_psd_quantized.py への引数 …>`

- 本家の `pip install -e ./common` の代わりに、common を読み込み先へ足す（本家のファイルは変えない）。
- 標準入力が閉じたら（= AI サーバが居なくなったら）自分も終わる。GPU をつかんだまま残らないようにするため。

標準ライブラリだけで書く。AI サーバのモジュールは読まない。
"""

import os
import runpy
import sys
import threading

SCRIPT = os.path.join("inference", "scripts", "inference_psd_quantized.py")


def _watch_stdin() -> None:
    try:
        while os.read(0, 4096):             # sys.stdin で待つと、終わるときに Python が落ちる（読み手の錠を取り合う）
            pass
    except (OSError, ValueError):
        pass
    os._exit(75)


def main() -> None:
    repo = os.path.abspath(sys.argv[1])
    script = os.path.join(repo, SCRIPT)
    if sys.stdin is not None:
        threading.Thread(target=_watch_stdin, daemon=True).start()
    here = os.path.dirname(os.path.abspath(__file__))
    sys.path[:] = [p for p in sys.path if os.path.abspath(p or ".") != here]       # AI サーバの errors.py などを拾わせない
    sys.path.insert(0, os.path.join(repo, "common"))
    os.chdir(repo)
    sys.argv = [script, *sys.argv[2:]]
    runpy.run_path(script, run_name="__main__")


if __name__ == "__main__":
    main()
