"""偽の rife-ncnn-vulkan。`python fake_rife.py <exe> -0 a.png -1 b.png -o out.png -s t ...` として呼ばれる。

出力 = a と b を t で混ぜた絵（RGB）。FAKE_RIFE_MODE=fail なら exit 1。FAKE_LOG があれば引数を JSON の 1 行で追記する。
"""
import json
import os
import sys

import numpy as np
from PIL import Image

argv = sys.argv[2:]
opts = {argv[i]: argv[i + 1] for i in range(0, len(argv), 2)}
log = os.environ.get("FAKE_LOG")
if log:
    with open(log, "a", encoding="utf-8") as f:
        f.write(json.dumps({"exe": sys.argv[1], "opts": opts}) + "\n")
if os.environ.get("FAKE_RIFE_MODE") == "fail":
    print("vkAllocateMemory failed", file=sys.stderr, flush=True)
    sys.exit(1)
t = float(opts["-s"])
a = np.asarray(Image.open(opts["-0"]).convert("RGB"), dtype=np.float32)
b = np.asarray(Image.open(opts["-1"]).convert("RGB"), dtype=np.float32)
Image.fromarray(np.rint(a * (1 - t) + b * t).astype(np.uint8)).save(opts["-o"])
