"""偽の顔を読む係。本物の face_runner のやりとりを使い、読む所だけを台本に差し替える。

`fake_face.py <モデルのファイル> [使わない時に終わるまでの秒数]`。動きは FAKE_FACE_MODE_FILE の中の語で 1 枚ごとに決める:
ok（既定）/ noface / slow / crash / hang / freeze / garbage / huge / empty / error / errmode / print。
起動の時は FAKE_FACE_BOOT（loadfail / noready / freeze）。
起こすたびに FAKE_FACE_LOG へ 1 行（自分の番号）書く。
"""

import ctypes
import os
import sys
import time

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "assetmaker_ai"))
import face_runner  # noqa: E402

FACE = {"face": {"shapes": {"_neutral": 0.0, "jawOpen": 0.5, "eyeBlinkLeft": 0.1},
                 "matrix": [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, -30, 0, 0, 0, 1], "box": [0.3, 0.2, 0.4, 0.5]}}


def mode() -> str:
    try:
        with open(os.environ.get("FAKE_FACE_MODE_FILE", ""), encoding="ascii") as f:
            return f.read().strip() or "ok"
    except OSError:
        return "ok"


def freeze() -> None:
    """GIL を握ったまま固まる。ネイティブの中で止まった時と同じで、標準入力を見張るスレッドも動けない。"""
    if sys.platform == "win32":
        ctypes.PyDLL("kernel32").Sleep(60_000)
    else:
        ctypes.PyDLL(None).sleep(60)


def load():
    log = os.environ.get("FAKE_FACE_LOG")
    if log:
        with open(log, "a", encoding="ascii") as f:
            f.write(f"{os.getpid()}\n")
    boot = os.environ.get("FAKE_FACE_BOOT", "")
    if boot == "loadfail":
        raise ImportError("No module named 'mediapipe'")
    if boot == "noready":
        time.sleep(60)
    if boot == "freeze":
        freeze()

    def analyze(jpeg: bytes) -> dict:
        m = mode()
        if m == "crash":
            os._exit(3)
        if m in ("slow", "hang"):
            time.sleep(1.5 if m == "slow" else 60)
        if m == "freeze":
            freeze()
        if m == "error":
            raise RuntimeError("boom")
        if m == "errmode":
            return {"error": f"errmode={ctypes.windll.kernel32.GetErrorMode()}"}
        if m == "garbage":
            return {"face": {"shapes": "x", "matrix": [1], "box": []}}
        if m == "huge":                                  # 桁の多すぎる整数（float にできない）
            return {"face": {**FACE["face"], "matrix": [10 ** 400] + [0] * 15}}
        if m == "empty":
            return {}
        if m == "print":
            print("stdout noise")
            os.write(1, b"fd1 noise\n")
        return {"face": None} if m == "noface" else FACE

    return analyze


if __name__ == "__main__":
    face_runner.run(load, float(sys.argv[2]) if len(sys.argv) > 2 else 60.0)
