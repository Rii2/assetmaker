"""顔を読む口（docs/assetmaker/pro-contract.md §2.2）。MediaPipe は別の Python の子プロセス（face_runner.py）で動かす。

- この AI サーバには何も足さない。設定 face_python（MediaPipe の入った python.exe）と face_model（.task）が要る。
- 子は最初の 1 枚で起こし、しばらく使わなければ自分で終わる。落ちたら次の 1 枚で起こし直す（1 分に 3 回まで）。
- 同時に読むのは 1 枚だけ。処理中に来た物は 429 face_busy（待たせない）。
- 絵は保存しない・ログにも出さない（メモリの中で子へ渡すだけ。落ちた時の記憶の写しも作らせない）。
- 子は Windows のジョブに入れる（winjob.py）。止める時は待たず、AI サーバが急に落ちても、子が固まっていても残らない。
"""

from __future__ import annotations

import io
import json
import math
import os
import queue
import struct
import subprocess
import sys
import threading
import time
from collections import deque
from pathlib import Path

from fastapi import FastAPI, Request
from PIL import Image
from starlette.concurrency import run_in_threadpool

from .config import Config
from .engines import CREATE_NO_WINDOW
from .errors import ApiError, too_large
from .face_runner import no_crash_report
from .winjob import CREATE_SUSPENDED, KillJob, resume

RUNNER = Path(__file__).with_name("face_runner.py")
MAX_JPEG_BYTES = 2 * 1024 * 1024
MAX_SIDE = 1280
START_TIMEOUT = 20.0
FRAME_TIMEOUT = 10.0
IDLE_SECONDS = 60.0
RESTART_MAX = 3                  # RESTART_WINDOW 秒の間に起こし直す回数
RESTART_WINDOW = 60.0
SETTING_HINT = "ai-server/config.local.toml に書いてから、AI サーバを起こし直してください"


def bad_image(msg: str) -> ApiError:
    return ApiError(400, "bad_image", msg)


def failed(msg: str) -> ApiError:
    return ApiError(503, "face_failed", msg)


def stopped_error() -> ApiError:
    return ApiError(409, "face_stopped", "顔を読む係を止めました")


def check_jpeg(data: bytes) -> None:
    """JPEG で、壊れていなくて、長辺が MAX_SIDE まで。違えば 400。"""
    if data[:3] != b"\xff\xd8\xff":
        raise bad_image("JPEG の絵を送ってください")
    try:
        with Image.open(io.BytesIO(data), formats=("JPEG",)) as im:
            if max(im.size) > MAX_SIDE:
                raise bad_image(f"絵が大きすぎます（長い辺は {MAX_SIDE} 画素まで）。縮めて送ってください")
            im.load()                    # 途中で切れた物はここで分かる
    except ApiError:
        raise
    except Exception as e:
        raise bad_image("絵が壊れていて読めません") from e


def face_config(cfg: Config) -> tuple[bool, str]:
    """設定とファイルが揃っているか。(使える, 使えない理由)"""
    if not cfg.face_python:
        return False, f"顔を読む Python が設定されていません。face_python（MediaPipe の入った python.exe の場所）を {SETTING_HINT}"
    if not Path(cfg.face_python).is_file():
        return False, f"顔を読む Python がありません（{cfg.face_python}）。face_python の場所を直して {SETTING_HINT}"
    if not cfg.face_model:
        return False, f"顔を読むモデルが設定されていません。face_model（face_landmarker の .task の場所）を {SETTING_HINT}"
    if not Path(cfg.face_model).is_file():
        return False, f"顔を読むモデルがありません（{cfg.face_model}）。face_model の場所を直して {SETTING_HINT}"
    return True, ""


def child_env(base: dict | None = None) -> dict:
    env = dict(os.environ if base is None else base)
    for k in ("PYTHONPATH", "PYTHONHOME", "VIRTUAL_ENV"):      # AI サーバの環境を持ち込まない
        env.pop(k, None)
    env.update({"PYTHONUNBUFFERED": "1", "PYTHONIOENCODING": "utf-8", "PYTHONUTF8": "1", "MPLBACKEND": "Agg",
                "GLOG_minloglevel": "2", "TF_CPP_MIN_LOG_LEVEL": "2", "HF_HUB_OFFLINE": "1", "DO_NOT_TRACK": "1"})
    return env


def _finite(v) -> bool:
    try:
        return isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v)
    except OverflowError:                    # 桁の多すぎる整数
        return False


def clean_face(v) -> dict | None:
    """子の返事の顔。形が違えば ValueError。"""
    if v is None:
        return None
    if not isinstance(v, dict):
        raise ValueError("face")
    shapes, matrix, box = v.get("shapes"), v.get("matrix"), v.get("box")
    if not isinstance(shapes, dict) or not 0 < len(shapes) <= 100 or not all(_finite(x) for x in shapes.values()):
        raise ValueError("shapes")
    if not isinstance(matrix, list) or len(matrix) != 16 or not all(map(_finite, matrix)):
        raise ValueError("matrix")
    if not isinstance(box, list) or len(box) != 4 or not all(map(_finite, box)):
        raise ValueError("box")
    return {"shapes": shapes, "matrix": matrix, "box": box}


class _Dead(Exception):
    """子が返事をしないまま終わった・返事が壊れていた。"""


class _Child:
    def __init__(self, cmd: list[str]):
        self.job = KillJob()                 # 先に作っておく（止めたまま起こし、箱に入れてから動かす）
        self.proc = subprocess.Popen(cmd, env=child_env(), stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                     stderr=subprocess.PIPE, creationflags=CREATE_NO_WINDOW | CREATE_SUSPENDED)
        boxed = self.job.add(self.proc)
        resume(self.proc)
        if not boxed and sys.platform == "win32" and self.proc.poll() is None:
            print("顔を読む係をジョブに入れられません（止める時は起動役だけを止めます）", file=sys.stderr, flush=True)
        self.stopped = False                 # こちらから止めた（落ちた数に入れない）
        self.late = False                    # 時間切れで止めた（終了コードは止めた印なので、理由にしない）
        self.counted = False
        self.lines: queue.Queue = queue.Queue()
        self.tail: deque[str] = deque(maxlen=20)
        self.threads = [threading.Thread(target=f, daemon=True) for f in (self._read_out, self._read_err)]
        for t in self.threads:
            t.start()

    def _read_out(self) -> None:
        try:
            for line in iter(lambda: self.proc.stdout.readline(1 << 20), b""):
                self.lines.put(line)
        except (OSError, ValueError):
            pass
        self.lines.put(None)

    def _read_err(self) -> None:
        try:                                 # 読み捨てないと、子がログを書けずに止まる
            for line in iter(lambda: self.proc.stderr.readline(2000), b""):
                text = line.decode("utf-8", "replace").strip()
                if text:
                    self.tail.append(text[:300])
        except (OSError, ValueError):
            pass

    def kill(self) -> None:
        """起動役も実体もすぐ止める（待たない）。何度呼んでもよい。"""
        self.job.kill()
        try:
            self.proc.kill()                 # ジョブに入れられなかった時
        except OSError:
            pass

    def _expire(self) -> None:
        self.late = True
        self.kill()

    def exchange(self, payload: bytes | None, timeout: float) -> dict:
        """payload を送って（None なら送らない）返事の 1 行を読む。時間切れなら子を止める。"""
        timer = threading.Timer(timeout, self._expire)               # 送る所で詰まっても抜けられるように
        timer.daemon = True
        timer.start()
        try:
            if payload is not None:
                self.proc.stdin.write(struct.pack(">I", len(payload)) + payload)
                self.proc.stdin.flush()
            line = self.lines.get(timeout=timeout + 5)
        except (OSError, ValueError, queue.Empty) as e:
            raise _Dead from e
        finally:
            timer.cancel()
        try:
            obj = json.loads(line) if line is not None else None
        except (ValueError, RecursionError) as e:
            raise _Dead from e
        if not isinstance(obj, dict):
            raise _Dead
        return obj

    def close(self) -> int | None:
        """止めて、パイプを閉じる。自分で終わっていた時は、その終了コード。"""
        try:
            code = self.proc.wait(timeout=1)
        except subprocess.TimeoutExpired:
            code = None
            self.kill()
            try:
                self.proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                pass
        self._shut(self.proc.stdin)          # 実体だけが残っていても、これで終わる
        for t, f in zip(self.threads, (self.proc.stdout, self.proc.stderr)):
            t.join(timeout=3)
            if not t.is_alive():             # 読み待ちのパイプを閉じようとすると、読み終わるまで返らない
                self._shut(f)
        return code

    @staticmethod
    def _shut(f) -> None:
        try:
            f.close()
        except (OSError, ValueError):
            pass


class FaceService:
    def __init__(self, cfg: Config, runner: Path = RUNNER, start_timeout: float = START_TIMEOUT,
                 frame_timeout: float = FRAME_TIMEOUT, idle: float = IDLE_SECONDS, clock=time.monotonic):
        self.cfg, self.runner, self.idle, self.clock = cfg, runner, idle, clock
        self.start_timeout, self.frame_timeout = start_timeout, frame_timeout
        self._busy = threading.Lock()            # 同時に 1 枚
        self._mu = threading.Lock()              # _child・_fails
        self._child: _Child | None = None
        self._fails: deque[float] = deque()
        self._last_error = ""
        self._closed = False
        self.stops = 0                           # 止めた回数（止める前に受けた 1 枚が、後から係を起こし直さないように見比べる）

    # ---- 様子 ------------------------------------------------------------------------------
    def _blocked(self) -> str:
        """起こし直しすぎなら理由（_mu を持って呼ぶ）。"""
        now = self.clock()
        while self._fails and now - self._fails[0] >= RESTART_WINDOW:
            self._fails.popleft()
        if len(self._fails) <= RESTART_MAX:
            return ""
        return f"顔を読む係が 1 分の間に何度も止まりました。1 分ほど待ってからもう一度。続くなら設定を確かめてください（{self._last_error}）"

    def status(self) -> dict:
        ok, reason = face_config(self.cfg)
        with self._mu:
            running = self._child is not None and self._child.proc.poll() is None
            blocked = self._blocked()
        if ok and blocked:
            ok, reason = False, blocked
        return {"available": ok, "running": running, "reason": reason}

    def _count(self, child: _Child, why: str) -> None:
        with self._mu:
            if not child.counted and not child.stopped:
                child.counted = True
                self._fails.append(self.clock())
                self._last_error = why[:300]

    def _drop(self, child: _Child) -> int | None:
        with self._mu:
            if self._child is child:
                self._child = None
        return child.close()

    # ---- 1 枚 ------------------------------------------------------------------------------
    def _ensure(self, stops: int) -> _Child:
        with self._mu:
            old = self._child
        if old is not None:
            if old.proc.poll() is None:
                return old
            code = self._drop(old)               # 使っていない間に終わった（0 = 自分で終わった）
            if code != 0:
                self._count(old, f"終了コード {code}")
        with self._mu:
            if self._closed or self.stops != stops:
                raise stopped_error()
            blocked = self._blocked()
            if blocked:
                raise failed(blocked)
            cmd = [str(self.cfg.face_python), "-u", str(self.runner), str(Path(self.cfg.face_model).resolve()), str(self.idle)]
            try:
                child = self._child = _Child(cmd)
            except OSError as e:
                raise failed(f"顔を読む Python を起動できません（{e.strerror or e}）。face_python を確かめてください") from e
        try:
            ready = child.exchange(None, self.start_timeout)
        except _Dead:
            ready = {}
        if ready.get("ready") is True:
            return child
        code = self._drop(child)
        if child.stopped:
            raise stopped_error()
        why = "" if child.late else str(ready.get("error") or "") or (child.tail[-1] if child.tail else "")
        why = why[:300] or (f"{self.start_timeout:.0f} 秒待っても準備ができません" if child.late else f"終了コード {code}")
        self._count(child, why)
        print(f"顔を読む係を起動できません: {why}", file=sys.stderr, flush=True)
        raise failed(f"顔を読む係を起動できません。MediaPipe の入った Python とモデルを確かめてください（{why}）")

    def frame(self, data: bytes, stops: int | None = None) -> dict:
        """JPEG 1 枚 → {face: FaceRaw | None, ms}。stops = 受け取った時の self.stops（省けば今）。"""
        stops = self.stops if stops is None else stops
        ok, reason = face_config(self.cfg)
        if not ok:
            raise ApiError(503, "face_unavailable", reason)
        no_crash_report()                        # このサーバも、絵を開いて子へ渡す間は中身を持つ
        check_jpeg(data)
        if not self._busy.acquire(blocking=False):
            raise ApiError(429, "face_busy", "前の 1 枚を読んでいる途中です")
        try:
            for attempt in (0, 1):
                child = self._ensure(stops)
                t0 = time.perf_counter()
                try:
                    reply = child.exchange(data, self.frame_timeout)
                    if "error" not in reply:
                        face = clean_face(reply["face"])
                except (_Dead, ValueError, KeyError):
                    code = self._drop(child)
                    if child.stopped:
                        raise stopped_error() from None
                    if code == 0 and attempt == 0:      # 使っていないので終わる所へ送ってしまった: 起こして送り直す
                        continue
                    why = child.tail[-1] if child.tail else f"終了コード {code}"
                    self._count(child, f"{self.frame_timeout:.0f} 秒待っても返事がありません" if child.late else why)
                    raise failed("顔を読む係が止まりました。次の 1 枚で起こし直します") from None
                if "error" in reply:
                    raise failed(f"顔を読めませんでした（{str(reply['error'])[:80]}）")
                return {"face": face, "ms": round((time.perf_counter() - t0) * 1000, 1)}
            raise failed("顔を読む係が止まりました。次の 1 枚で起こし直します")
        finally:
            self._busy.release()

    # ---- 止める ----------------------------------------------------------------------------
    def stop(self) -> bool:
        """子を止める（読んでいる途中でも）。動いていた子を止めたら True。"""
        with self._mu:
            self.stops += 1
            child, self._child = self._child, None
            if child is None:
                return False
            running = child.proc.poll() is None
            child.stopped = True
        child.kill()
        child.close()
        return running

    def shutdown(self) -> None:
        with self._mu:
            self._closed = True
        self.stop()


def add_routes(app: FastAPI, service: FaceService) -> None:
    """/api/face/* を足す。Host・Origin・Content-Length の守りは app の middleware がそのまま効く。"""

    @app.get("/api/face/status")
    def face_status():
        return service.status()

    @app.post("/api/face/frame")
    async def face_frame(request: Request):
        stops = service.stops
        if (request.headers.get("content-type") or "").split(";")[0].strip().lower() != "image/jpeg":
            raise bad_image("本体は image/jpeg で送ってください")
        if int(request.headers.get("content-length") or 0) > MAX_JPEG_BYTES:
            raise too_large(f"絵が大きすぎます（上限 {MAX_JPEG_BYTES // (1024 * 1024)}MB）")
        data = await request.body()
        if len(data) > MAX_JPEG_BYTES:
            raise too_large(f"絵が大きすぎます（上限 {MAX_JPEG_BYTES // (1024 * 1024)}MB）")
        return await run_in_threadpool(service.frame, data, stops)

    @app.post("/api/face/stop")
    def face_stop():
        return {"stopped": service.stop()}
