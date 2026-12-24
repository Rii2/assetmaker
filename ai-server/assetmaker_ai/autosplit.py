"""1 枚の絵の自動パーツ分け（See-through・Apache-2.0）を、別のプロセスとして呼ぶ。契約: docs/assetmaker/autosplit-contract.md §6。

- See-through は自分の Python（torch など）で動く。この AI サーバには何も足さない。
- 本体とモデルは利用者が tools/setup-see-through.ps1 で入れる。サーバは取りに行かない（HF_HUB_OFFLINE=1 で動かす）。
- 結果 = レイヤー分けの PSD（layers.psd）と、同じ並びの奥行きの PSD（depth.psd・グレー）。
"""

from __future__ import annotations

import json
import os
import re
import subprocess
import sys
import threading
import time
from collections import deque
from dataclasses import dataclass
from pathlib import Path
from typing import Callable

from .config import Config
from .engines import CREATE_NO_WINDOW, kill_tree
from .errors import ApiError, bad_params, engine_missing
from .winjob import CREATE_SUSPENDED, KillJob, resume

ENGINE = "see-through"
RESOLUTIONS = (768, 1024, 1280)
STEPS_RANGE = (8, 50)
MODELS = ("24yearsold/seethroughv0.0.2_layerdiff3d_nf4", "24yearsold/seethroughv0.0.1_marigold_nf4")
RUNNER = Path(__file__).with_name("seethrough_runner.py")
SCRIPT = Path("inference") / "scripts" / "inference_psd_quantized.py"
SETUP_HINT = "ai-server/tools/setup-see-through.ps1 で入れてください"
MAX_PARAMS_BYTES = 4096


def parse_params(raw: str) -> dict:
    """resolution（768 / 1024 / 1280）・steps（8〜50）・free_gpu（空きが足りないとき Ollama などを一時的に下ろすか）。"""
    if len(raw.encode("utf-8", "replace")) > MAX_PARAMS_BYTES:
        raise bad_params("params が長すぎます")
    try:
        p = json.loads(raw)
    except (ValueError, TypeError, RecursionError) as e:
        raise bad_params("params が JSON ではありません") from e
    if not isinstance(p, dict) or set(p) - {"resolution", "steps", "free_gpu"}:
        raise bad_params("params の項目が正しくありません")
    res, steps, free = p.get("resolution", 1280), p.get("steps", 30), p.get("free_gpu", True)
    if isinstance(res, bool) or res not in RESOLUTIONS:
        raise bad_params(f"resolution は {' / '.join(map(str, RESOLUTIONS))} のどれかです")
    if isinstance(steps, bool) or not isinstance(steps, int) or not STEPS_RANGE[0] <= steps <= STEPS_RANGE[1]:
        raise bad_params(f"steps は {STEPS_RANGE[0]}〜{STEPS_RANGE[1]} の整数です")
    if not isinstance(free, bool):
        raise bad_params("free_gpu は true か false です")
    return {"resolution": int(res), "steps": steps, "free_gpu": free}


# ---- 置き場 ------------------------------------------------------------------------------

def python_path(cfg: Config) -> Path:
    if cfg.seethrough_python:
        return Path(cfg.seethrough_python)
    venv = Path(cfg.seethrough_dir) / ".venv"
    return venv / "Scripts" / "python.exe" if sys.platform == "win32" else venv / "bin" / "python"


def model_ready(cfg: Config, repo: str) -> bool:
    """huggingface の置き方（hub/models--持ち主--名前/snapshots/<版>/）で、最後まで落とし終わっているか。"""
    d = Path(cfg.seethrough_models) / "hub" / ("models--" + repo.replace("/", "--"))
    try:
        if any((d / "blobs").glob("*.incomplete")):
            return False
        return any((s / "unet").is_dir() for s in (d / "snapshots").iterdir())
    except OSError:
        return False


def autosplit_status(cfg: Config) -> tuple[bool, str | None]:
    if not cfg.seethrough_dir or not (Path(cfg.seethrough_dir) / SCRIPT).is_file():
        return False, f"See-through が入っていません。{SETUP_HINT}"
    if not python_path(cfg).is_file():
        return False, f"See-through 用の Python がありません。{SETUP_HINT}"
    if not cfg.seethrough_models or not all(model_ready(cfg, m) for m in MODELS):
        return False, f"See-through のモデルが入っていません（または途中で止まっています）。{SETUP_HINT}"
    return True, None


def autosplit_health(cfg: Config) -> dict:
    ok, reason = autosplit_status(cfg)
    return {"available": ok, "reason": reason, "engine": ENGINE, "need_mb": cfg.autosplit_need_mb,
            "free_gpu": cfg.autosplit_free_gpu, "timeout": cfg.autosplit_timeout, "resolutions": list(RESOLUTIONS)}


def build_command(cfg: Config, src: Path, out_dir: Path, resolution: int, steps: int) -> list[str]:
    return [str(python_path(cfg)), "-u", str(RUNNER), str(Path(cfg.seethrough_dir).resolve()),
            "--srcp", str(src.resolve()), "--save_dir", str(out_dir.resolve()), "--save_to_psd",
            "--resolution", str(resolution), "--num_inference_steps", str(steps)]


def child_env(cfg: Config, base: dict | None = None) -> dict:
    env = dict(os.environ if base is None else base)
    for k in ("PYTHONPATH", "PYTHONHOME", "VIRTUAL_ENV"):      # AI サーバの環境を持ち込まない
        env.pop(k, None)
    env.update({
        "HF_HOME": str(cfg.seethrough_models), "HF_HUB_OFFLINE": "1", "HF_HUB_DISABLE_TELEMETRY": "1", "DO_NOT_TRACK": "1",
        "CUDA_DEVICE_ORDER": "PCI_BUS_ID", "CUDA_VISIBLE_DEVICES": str(int(cfg.gpu_id)),   # nvidia-smi と同じ数え方
        "PYTHONUNBUFFERED": "1", "PYTHONIOENCODING": "utf-8", "PYTHONUTF8": "1", "MPLBACKEND": "Agg",
    })
    return env


# ---- 進み具合 ----------------------------------------------------------------------------

_BAR = re.compile(r"(\d+)/(\d+) \[")
# 目印の文 → (画面の文, 始まり, 終わり)
_MARKS: tuple[tuple[str, str, str, float, float], ...] = (
    ("Building LayerDiff3D pipeline", "load", "AI を読み込んでいます", 0.02, 0.10),
    ("Running LayerDiff3D", "layers", "体を分けています", 0.10, 0.75),
    ("Building Marigold", "load2", "奥行きの AI を読み込んでいます", 0.75, 0.80),
    ("Running Marigold", "depth", "重なりの順を調べています", 0.80, 0.93),
    ("Running PSD assembly", "psd", "レイヤーにまとめています", 0.93, 0.98),
)


class Progress:
    """本家が画面に出す文から、進み具合（0..1）と一言を作る。"""

    def __init__(self, steps: int):
        self.steps = steps
        self.stage, self.text, self.lo, self.hi = "start", "準備しています", 0.0, 0.02
        self.value = 0.0
        self.passes = 0               # 体・顔の 2 回のうち、終わった数
        self._last = 0

    def feed(self, line: str) -> bool:
        """1 行（または棒の書き直し 1 回）。変わったら True。"""
        for mark, stage, text, lo, hi in _MARKS:
            if mark in line:
                self.stage, self.text, self.lo, self.hi = stage, text, lo, hi
                self.value, self._last = max(self.value, lo), 0
                return True
        m = _BAR.search(line)
        if not m or self.stage not in ("layers", "depth"):
            return False
        n, total = int(m.group(1)), int(m.group(2))
        if total < 1 or n > total or (self.stage == "layers" and total != self.steps):
            return False
        if self.stage == "layers":
            if n < self._last:
                self.passes = min(1, self.passes + 1)      # 棒が 0 に戻った = 次の回
            self._last = n
            f = (self.passes + n / total) / 2
            self.text = f"{'顔' if self.passes else '体'}を分けています {n}/{total}"
        else:
            f = n / total
            self.text = f"重なりの順を調べています {n}/{total}"
        self.value = max(self.value, self.lo + (self.hi - self.lo) * f)
        return True


# ---- 実行 --------------------------------------------------------------------------------

@dataclass
class SplitResult:
    returncode: int | None
    tail: str
    canceled: bool = False
    timed_out: bool = False


def run_split(cmd: list[str], cwd: str, env: dict, steps: int, timeout: float, on_progress: Callable[[float, str], None],
              cancel: threading.Event, on_start: Callable[[int], None] = lambda _p: None) -> SplitResult:
    """子プロセスを動かす。標準入力は開けたままにしておく（閉じる = サーバが居なくなった合図。seethrough_runner.py）。

    子は箱（winjob.py）にも入れる。サーバが急に落ちると、合図を待たずに OS が止める。
    """
    job = KillJob()                      # 先に作っておく（止めたまま起こし、箱に入れてから動かす）
    try:
        proc = subprocess.Popen(cmd, cwd=cwd, env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                                creationflags=CREATE_NO_WINDOW | CREATE_SUSPENDED)
    except OSError as e:
        raise engine_missing(f"See-through を起動できません: {e.strerror or e}") from e
    box = job if job.add(proc) else None
    resume(proc)
    tail: deque[str] = deque(maxlen=40)
    prog = Progress(steps)

    def pump() -> None:
        assert proc.stdout is not None
        buf = ""
        while True:
            chunk = proc.stdout.read1(4096)
            if not chunk:
                break
            buf += chunk.decode("utf-8", "replace")
            *lines, buf = re.split(r"[\r\n]+", buf)
            for line in lines:
                if line.strip() and not _BAR.search(line):
                    tail.append(line.strip()[:400])
                if prog.feed(line):
                    on_progress(prog.value, prog.text)
        if buf.strip():
            tail.append(buf.strip()[:400])

    t = threading.Thread(target=pump, daemon=True)
    canceled = timed_out = False
    try:
        on_start(proc.pid)
        t.start()
        deadline = time.monotonic() + timeout
        while proc.poll() is None:
            if cancel.wait(0.1):
                canceled = True
            elif time.monotonic() > deadline:
                timed_out = True
            if canceled or timed_out:
                kill_tree(proc, box)
                proc.wait(timeout=15)
    finally:
        kill_tree(proc, box)             # 子が先に終わっていても、残った孫を止める（孫がパイプを握っていると、下の close が返らない）
        if t.ident is not None:
            t.join(timeout=3)
        for f in (proc.stdin, proc.stdout):
            try:
                if f:
                    f.close()
            except OSError:
                pass
    return SplitResult(proc.returncode, "\n".join(tail), canceled, timed_out)


def explain_failure(code: int | None, tail: str) -> ApiError:
    """本家の出した最後の文から、次に何をすればよいかが分かる一言にする。"""
    low = tail.lower()
    last = next((s for s in reversed(tail.splitlines()) if s.strip()), "")[:160]
    if "out of memory" in low or "outofmemoryerror" in low:
        return ApiError(500, "gpu_memory", "GPU のメモリが足りなくなりました。画質を「軽い」にするか、ほかに GPU を使うアプリを閉じてからもう一度")
    if "paging file" in low or "os error 1455" in low or "memoryerror" in low or "defaultcpuallocator" in low:
        return ApiError(500, "ram_memory", "PC のメモリが足りなくなりました。ほかのアプリを閉じてからもう一度")
    m = re.search(r"No module named '([\w.]{1,60})'", tail)
    if m:
        return ApiError(500, "engine_failed", f"See-through の部品（{m.group(1)}）が足りません。{SETUP_HINT}")
    if "localentrynotfound" in low or "offlinemode" in low or "cannot find the requested files in the disk cache" in low:
        return ApiError(503, "engine_missing", f"See-through のモデルが足りません。{SETUP_HINT}")
    if "torch not compiled with cuda" in low or "no cuda gpus are available" in low:
        return ApiError(500, "engine_failed", f"See-through から GPU が見えません。{SETUP_HINT}")
    return ApiError(500, "engine_failed", f"パーツ分けの AI が途中で止まりました（終了コード {code}）{last}")


def looks_like_psd(p: Path) -> bool:
    try:
        with p.open("rb") as f:
            return f.read(4) == b"8BPS" and p.stat().st_size > 64
    except OSError:
        return False
