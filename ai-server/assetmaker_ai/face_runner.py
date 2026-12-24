"""顔を読む係。MediaPipe の入った別の Python で動く子プロセス（AI サーバの Python では動かさない）。

`<顔を読む Python> -u face_runner.py <face_landmarker*.task> [使わない時に終わるまでの秒数]`

親（face.py）との約束:
- 標準入力: 長さ（4 バイト・big endian）＋ JPEG の繰り返し。
- 標準出力: 返事だけ。1 行の JSON。最初の 1 行は {"ready": true}（読み込みに失敗したら {"ready": false, "error": ...}）、
  その後は 1 枚につき {"face": null | {shapes, matrix, box}}（読めなければ {"error": ...}）。
- ログは標準エラーへ。絵は保存しない・ログにも出さない。
- 標準入力が閉じたら（= AI サーバが居なくなったら）すぐ終わる。しばらく使われなければ自分で終わる。

標準ライブラリだけで始める（MediaPipe は load_mediapipe の中で読む）。AI サーバのモジュールは読まない。
"""

from __future__ import annotations

import io
import json
import os
import queue
import struct
import sys
import threading
import time

IDLE_SECONDS = 60.0
MAX_BYTES = 2 * 1024 * 1024          # face.py の上限と同じ（これより長い指定は壊れた流れとみなす）


def _read_exact(fd: int, n: int) -> bytes | None:
    buf = bytearray()
    while len(buf) < n:
        chunk = os.read(fd, n - len(buf))
        if not chunk:
            return None
        buf += chunk
    return bytes(buf)


def _pump(fd: int, q: queue.Queue) -> None:
    """標準入力を読み続ける。閉じたら、読み込みの途中でもその場で終わる（sys.stdin で待つと終了時に落ちる）。"""
    try:
        while True:
            head = _read_exact(fd, 4)
            if head is None:
                break
            n = struct.unpack(">I", head)[0]
            if not 0 < n <= MAX_BYTES:
                os._exit(2)
            data = _read_exact(fd, n)
            if data is None:
                break
            q.put(data)
    except (OSError, ValueError):
        pass
    os._exit(0)


def _take_pipes() -> tuple[int, int]:
    """やりとりの口を別の番号へ写す。0 は空に、1（と sys.stdout）は標準エラーへ向ける。

    MediaPipe や absl が標準出力へ書いても返事が壊れないようにする。0 を空にするのは、Windows では
    読み待ちの標準入力があると、別のスレッドの DLL の読み込みが止まることがあるため。
    """
    inp, out = os.dup(0), os.dup(1)
    nul = os.open(os.devnull, os.O_RDONLY)
    os.dup2(nul, 0)
    os.close(nul)
    os.dup2(2, 1)
    sys.stdout = sys.stderr
    if sys.platform == "win32":
        import msvcrt
        msvcrt.setmode(inp, os.O_BINARY)
        msvcrt.setmode(out, os.O_BINARY)
    return inp, out


def no_crash_report() -> None:
    """このプロセスがネイティブの中で落ちた時に、Windows のエラー報告を動かさない（係と、絵を渡す AI サーバの両方で呼ぶ）。

    報告には記憶の写し（読みかけの絵を含みうる）が付き、CrashDumps に残ったり、Microsoft へ送られたりするため。
    落ちたらその場で終わるので、親も待たされない。
    """
    if sys.platform == "win32":
        import msvcrt
        flags = msvcrt.SEM_FAILCRITICALERRORS | msvcrt.SEM_NOGPFAULTERRORBOX
        msvcrt.SetErrorMode(msvcrt.SetErrorMode(flags) | flags)         # 前の印は残す


def _send(fd: int, obj: dict) -> None:
    data = (json.dumps(obj, allow_nan=False) + "\n").encode("ascii")
    while data:
        data = data[os.write(fd, data):]


def run(load, idle: float = IDLE_SECONDS) -> None:
    """load() は「JPEG → 返事の dict」を返す関数。返らない（終わる時はプロセスごと終わる）。"""
    no_crash_report()
    inp, out = _take_pipes()
    q: queue.Queue = queue.Queue(maxsize=1)
    threading.Thread(target=_pump, args=(inp, q), daemon=True).start()     # load の前から: 読み込みの途中で親が居なくなっても残らない
    try:
        analyze = load()
    except BaseException as e:          # 読み込みの失敗は、理由を返してから終わる
        _send(out, {"ready": False, "error": f"{type(e).__name__}: {e}"[:300]})
        os._exit(1)
    try:
        _send(out, {"ready": True})
        while True:
            try:
                data = q.get(timeout=idle)
            except queue.Empty:
                break
            try:
                reply = analyze(data)
            except Exception as e:
                print(f"face_runner: {type(e).__name__}: {e}"[:300], file=sys.stderr)
                reply = {"error": type(e).__name__}
            _send(out, reply)
    except OSError:
        pass
    os._exit(0)


def load_mediapipe(model_path: str):
    import numpy as np
    import mediapipe as mp
    from mediapipe.tasks import python as mp_tasks
    from mediapipe.tasks.python import vision
    from PIL import Image

    with open(model_path, "rb") as f:            # パスでなく中身を渡す（日本語の入った場所でも開ける）
        model = f.read()
    landmarker = vision.FaceLandmarker.create_from_options(vision.FaceLandmarkerOptions(
        base_options=mp_tasks.BaseOptions(model_asset_buffer=model), running_mode=vision.RunningMode.VIDEO,
        num_faces=1, output_face_blendshapes=True, output_facial_transformation_matrixes=True))
    start = time.monotonic()
    last = 0

    def analyze(jpeg: bytes) -> dict:
        nonlocal last
        with Image.open(io.BytesIO(jpeg)) as im:
            rgb = np.ascontiguousarray(np.asarray(im.convert("RGB")))
        last = max(last + 1, int((time.monotonic() - start) * 1000))    # VIDEO の時刻は必ず増える
        r = landmarker.detect_for_video(mp.Image(image_format=mp.ImageFormat.SRGB, data=rgb), last)
        if not (r.face_landmarks and r.face_blendshapes and r.facial_transformation_matrixes):
            return {"face": None}
        xs = [p.x for p in r.face_landmarks[0]]
        ys = [p.y for p in r.face_landmarks[0]]
        return {"face": {
            "shapes": {c.category_name: round(float(c.score), 5) for c in r.face_blendshapes[0]},
            "matrix": [round(float(v), 6) for v in np.asarray(r.facial_transformation_matrixes[0]).reshape(16)],   # 行ごと
            "box": [round(float(v), 5) for v in (min(xs), min(ys), max(xs) - min(xs), max(ys) - min(ys))],
        }}

    return analyze


def main(argv: list[str]) -> None:
    here = os.path.dirname(os.path.abspath(__file__))
    sys.path[:] = [p for p in sys.path if os.path.abspath(p or ".") != here]       # AI サーバの errors.py などを拾わせない
    model = argv[1]
    idle = float(argv[2]) if len(argv) > 2 else IDLE_SECONDS
    run(lambda: load_mediapipe(model), idle)


if __name__ == "__main__":
    main(sys.argv)
