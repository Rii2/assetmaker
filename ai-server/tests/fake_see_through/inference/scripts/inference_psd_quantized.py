"""偽の See-through。本家と同じ引数・同じ文・同じ置き方で結果（PSD の印だけの物）を書く。FAKE_ST で振る舞いを変える。

ok（既定）/ slow（終わらない）/ oom / ram / nomodule / noresult / nodepth
"""
import argparse
import json
import os
import sys
import time

ap = argparse.ArgumentParser()
ap.add_argument("--srcp")
ap.add_argument("--save_dir")
ap.add_argument("--save_to_psd", action="store_true")
ap.add_argument("--resolution", type=int)
ap.add_argument("--num_inference_steps", type=int)
a = ap.parse_args()
mode = os.environ.get("FAKE_ST", "ok")
name = os.path.splitext(os.path.basename(a.srcp))[0]
os.makedirs(os.path.join(a.save_dir, name), exist_ok=True)

import fake_common  # noqa: E402  common が読み込み先に入っているか

with open(os.environ["FAKE_ST_LOG"], "a", encoding="utf-8") as f:
    f.write(json.dumps({"argv": sys.argv[1:], "cwd": os.getcwd(), "offline": os.environ.get("HF_HUB_OFFLINE"), "hf": os.environ.get("HF_HOME"),
                        "cuda": os.environ.get("CUDA_VISIBLE_DEVICES"), "common": fake_common.OK, "pid": os.getpid(), "src": os.path.isfile(a.srcp),
                        "errors": "errors" in sys.modules}) + "\n")


def bar(label, total, wait=0.0):
    for i in range(total + 1):
        sys.stderr.write(f"\r{label}{100 * i // total:3d}%|###| {i}/{total} [00:01<00:01,  1.0it/s]")
        sys.stderr.flush()
        time.sleep(wait)
    sys.stderr.write("\n")


print("\nBuilding LayerDiff3D pipeline...")
bar("Loading pipeline components...: ", 5)
if mode == "nomodule":
    raise ModuleNotFoundError("No module named 'psd_tools'", name="psd_tools")
if mode == "ram":
    raise OSError("The paging file is too small for this operation to complete. (os error 1455)")
print("Running LayerDiff3D (body + head)...")
bar("", a.num_inference_steps, 0.01)
if mode == "oom":
    raise RuntimeError("CUDA out of memory. Tried to allocate 1.50 GiB.")
while mode == "slow":
    time.sleep(0.05)
bar("", a.num_inference_steps)
print("\nBuilding Marigold depth pipeline...")
print("Running Marigold depth...")
bar("", 4)
print("\nRunning PSD assembly...")
if mode != "noresult":
    for suffix in ("", "_depth") if mode != "nodepth" else ("",):
        with open(os.path.join(a.save_dir, name + suffix + ".psd"), "wb") as f:
            f.write(b"8BPS" + bytes(200) + (suffix or "layers").encode())
print("psd saved")
