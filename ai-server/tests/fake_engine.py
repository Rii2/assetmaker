"""偽のエンジン。実行ファイルの代わりに `python fake_engine.py <exe> -i .. -o ..` として呼ばれる。

環境変数 FAKE_MODE: ok（既定）| slow（10% を出して長く眠る）| fail（exit 1）| wrongsize（半分の大きさで出す）
            | gpufail（GPU（-g が -1 以外）のときだけ exit 1。CPU なら成功）
FAKE_LOG があれば、引数と PID を JSON の 1 行で追記する。
"""
import json
import os
import sys
import time

from PIL import Image

argv = sys.argv[2:]          # [0]=このファイル [1]=exe のパス
opts = {}
i = 0
while i < len(argv):
    opts[argv[i]] = argv[i + 1]
    i += 2
log = os.environ.get("FAKE_LOG")
if log:
    with open(log, "a", encoding="utf-8") as f:
        f.write(json.dumps({"pid": os.getpid(), "exe": sys.argv[1], "opts": opts}) + "\n")
mode = os.environ.get("FAKE_MODE", "ok")
s = int(opts["-s"])
im = Image.open(opts["-i"])
if mode == "slow":
    print("10.00%", file=sys.stderr, flush=True)
    time.sleep(60)
if mode == "gpufail" and opts.get("-g") != "-1":
    print("vkAllocateMemory failed", file=sys.stderr, flush=True)
    sys.exit(1)
if mode == "fail":
    print("vkQueueSubmit failed", file=sys.stderr, flush=True)
    sys.exit(1)
for p in ("25.00%", "50.00%", "100.00%"):
    print(p, file=sys.stderr, flush=True)
    time.sleep(0.05)
k = s if mode != "wrongsize" else max(1, s // 2)
im.resize((im.width * k, im.height * k), Image.Resampling.NEAREST).save(opts["-o"])
