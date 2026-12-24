"""エンジン（Real-CUGAN / Real-ESRGAN ncnn-vulkan）の目録・引数の組み立て・子プロセスの実行。

引数はすべて白リスト（下の表）の値からだけ組み立てる。クライアントの文字列は一切コマンドに入らない。
"""

from __future__ import annotations

import os
import secrets
import re
import subprocess
import sys
import threading
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Callable

from .config import Config
from .errors import bad_params, engine_missing
from .winjob import CREATE_SUSPENDED, KillJob, resume

CREATE_NO_WINDOW = 0x08000000 if sys.platform == "win32" else 0

MODE_NAMES = ("illustration", "anime", "general")
SCALES = (2, 3, 4)
DENOISE_NAMES = ("conservative", "none", "denoise1", "denoise2", "denoise3")

# Real-CUGAN: 倍率ごとに使えるノイズ除去（モデルのフォルダ名は up{s}x-<suffix>）
CUGAN_DENOISE: dict[int, tuple[str, ...]] = {
    2: ("conservative", "none", "denoise1", "denoise2", "denoise3"),
    3: ("conservative", "none", "denoise3"),
    4: ("conservative", "none", "denoise3"),
}
CUGAN_N = {"conservative": -1, "none": 0, "denoise1": 1, "denoise2": 2, "denoise3": 3}
CUGAN_SUFFIX = {"conservative": "conservative", "none": "no-denoise",
                "denoise1": "denoise1x", "denoise2": "denoise2x", "denoise3": "denoise3x"}

# モード → エンジンとモデル
MODES: dict[str, dict] = {
    "illustration": {"engine": "realcugan", "model": "models-se", "models": ["models-se"]},
    "anime": {"engine": "realesrgan", "model": "realesrgan-x4plus-anime",
              "models": ["realesrgan-x4plus-anime", "realesr-animevideov3"]},
    "general": {"engine": "realesrgan", "model": "realesrgan-x4plus", "models": ["realesrgan-x4plus"]},
}

# タイル候補（大→小）と必要な空き VRAM(MB)。契約 4.3
TILE_TABLE: dict[str, list[tuple[int, int]]] = {
    "realcugan": [(200, 600), (100, 450), (64, 350)],
    "esrgan-anime": [(200, 700), (100, 550), (64, 500)],
    "esrgan-x4plus": [(100, 900), (64, 700)],
    "rife": [(0, 1200)],            # 中割り（タイルは使わない。1080p 前後のコマで 1GB 余りを見込む）
}

_PROGRESS_RE = re.compile(rb"(\d+(?:\.\d+)?)%")


@dataclass(frozen=True)
class EnginePlan:
    engine: str            # realcugan | realesrgan
    mode: str
    model: str             # 白リストのモデル名
    model_label: str       # 画面に出す名前 (例: models-se/up2x-conservative)
    scale: int
    denoise: str
    tile_key: str          # TILE_TABLE のキー
    native_scale: int      # エンジンが実際に出す倍率（x4plus 系は 2/3 でも 4）

    @property
    def supports_cpu(self) -> bool:
        return self.engine in ("realcugan", "rife")


def exe_path(cfg: Config, engine: str) -> Path:
    if engine == "rife":
        return Path(cfg.rife_exe)
    return Path(cfg.realcugan_exe if engine == "realcugan" else cfg.realesrgan_exe)


def engine_status(cfg: Config, engine: str) -> tuple[bool, str | None]:
    """(使えるか, 使えない理由)"""
    if engine == "realcugan":
        if not cfg.realcugan_exe or not Path(cfg.realcugan_exe).is_file():
            return False, "Real-CUGAN の実行ファイルが見つかりません"
        if not (Path(cfg.realcugan_models) / "models-se").is_dir():
            return False, "Real-CUGAN のモデル (models-se) が見つかりません"
        return True, None
    if not cfg.realesrgan_exe or not Path(cfg.realesrgan_exe).is_file():
        return False, "Real-ESRGAN の実行ファイルが見つかりません"
    if not Path(cfg.realesrgan_models).is_dir():
        return False, "Real-ESRGAN のモデルフォルダが見つかりません"
    return True, None


def esrgan_model_files(model: str, scale: int) -> list[str]:
    stem = f"{model}-x{scale}" if model == "realesr-animevideov3" else model
    return [f"{stem}.param", f"{stem}.bin"]


def mode_info(cfg: Config, mode: str) -> dict:
    """health の modes[mode]。"""
    spec = MODES[mode]
    ok, reason = engine_status(cfg, spec["engine"])
    scales = list(SCALES)
    if spec["engine"] == "realcugan":
        denoise = {str(s): list(CUGAN_DENOISE[s]) for s in scales}
        devices = ["gpu", "cpu"]
        models = list(spec["models"])
    else:
        denoise = {str(s): ["none"] for s in scales}
        devices = ["gpu"]
        models = []
        for m in spec["models"]:
            if ok and not all((Path(cfg.realesrgan_models) / f).is_file()
                              for s in ((4,) if m != "realesr-animevideov3" else scales)
                              for f in esrgan_model_files(m, s)):
                continue
            models.append(m)
        if ok and not models:
            ok, reason = False, "Real-ESRGAN のモデルが見つかりません"
    def native(model: str) -> dict:
        if spec["engine"] == "realcugan":
            return {str(s): s for s in scales}
        return {str(s): (s if model == "realesr-animevideov3" else 4) for s in scales}

    info = {"available": ok and bool(models), "engine": spec["engine"], "model": spec["model"],
            "scales": scales, "denoise": denoise, "devices": devices, "models": models,
            "native_scale": native(spec["model"]),
            "native_scale_by_model": {m: native(m) for m in spec["models"]}}
    if reason:
        info["reason"] = reason
    return info


def plan_job(cfg: Config, mode: str, scale: int, denoise: str, model: str | None) -> EnginePlan:
    """白リストの検査をして EnginePlan を作る。"""
    if mode not in MODES:
        raise bad_params("mode は illustration / anime / general のどれかです")
    if scale not in SCALES:
        raise bad_params("scale は 2・3・4 のどれかです")
    if denoise not in DENOISE_NAMES:
        raise bad_params("denoise の値が正しくありません")
    spec = MODES[mode]
    engine = spec["engine"]
    ok, reason = engine_status(cfg, engine)
    if not ok:
        raise engine_missing(reason or "エンジンが使えません")
    model = model or spec["model"]
    if model not in spec["models"]:
        raise bad_params("そのモードでは使えないモデルです")
    if engine == "realcugan":
        if denoise not in CUGAN_DENOISE[scale]:
            raise bad_params(f"{scale}× では使えないノイズ除去です")
        sub = f"up{scale}x-{CUGAN_SUFFIX[denoise]}"
        if not all((Path(cfg.realcugan_models) / model / f"{sub}{ext}").is_file() for ext in (".param", ".bin")):
            raise engine_missing(f"Real-CUGAN のモデル {model}/{sub} が見つかりません")
        return EnginePlan("realcugan", mode, model, f"{model}/{sub}", scale, denoise,
                          "realcugan", scale)
    if denoise != "none":
        raise bad_params("このモードにノイズ除去の設定はありません")
    native = scale if model == "realesr-animevideov3" else 4
    for f in esrgan_model_files(model, native):
        if not (Path(cfg.realesrgan_models) / f).is_file():
            raise engine_missing(f"Real-ESRGAN のモデル {f} が見つかりません")
    key = "esrgan-x4plus" if model == "realesrgan-x4plus" else "esrgan-anime"
    return EnginePlan("realesrgan", mode, model, model, scale, "none", key, native)


def build_command(cfg: Config, plan: EnginePlan, src: Path, dst: Path, device: str, tile: int) -> list[str]:
    """子プロセスの引数。数値は int に通し、文字列はこのファイルの表と設定の値だけ。"""
    if device not in ("gpu", "cpu"):
        raise bad_params("device が正しくありません")
    tile = int(tile)
    if tile != 0 and tile < 32:
        raise bad_params("tile は 0 か 32 以上です")
    if device == "cpu" and not plan.supports_cpu:
        raise bad_params("この AI は CPU では動きません")
    gpu = "-1" if device == "cpu" else str(int(cfg.gpu_id))
    exe = str(exe_path(cfg, plan.engine))
    if plan.engine == "realcugan":
        args = ["-i", str(src), "-o", str(dst), "-s", str(plan.scale),
                "-n", str(CUGAN_N[plan.denoise]), "-t", str(tile), "-g", gpu,
                "-m", str(Path(cfg.realcugan_models) / plan.model), "-f", "png"]
    else:
        args = ["-i", str(src), "-o", str(dst), "-n", plan.model, "-s", str(plan.native_scale),
                "-t", str(tile), "-g", gpu, "-m", cfg.realesrgan_models, "-f", "png"]
    return [*cfg.launch_prefix, exe, *args]


def kill_tree(proc: subprocess.Popen, box: KillJob | None = None) -> None:
    """子プロセスを木ごと止める。

    box = proc を入れてある箱。一度に止まり、待たない（起動役が先に終わっていても、残った孫まで止まる）。
    入れられなかった時（None）は、Windows は taskkill /T /F。
    """
    if box is not None:
        box.kill()
    elif proc.poll() is not None:
        return
    elif sys.platform == "win32":
        try:
            subprocess.run(["taskkill", "/T", "/F", "/PID", str(proc.pid)], stdout=subprocess.DEVNULL,
                           stderr=subprocess.DEVNULL, creationflags=CREATE_NO_WINDOW, timeout=10)
        except (OSError, subprocess.SubprocessError):
            pass
    try:
        proc.kill()
    except OSError:
        pass


def parse_progress(chunk: bytes) -> float | None:
    """標準エラーの塊から最後の `12.50%` を拾う（0..1）。"""
    found = _PROGRESS_RE.findall(chunk)
    if not found:
        return None
    try:
        return max(0.0, min(1.0, float(found[-1]) / 100.0))
    except ValueError:
        return None


@dataclass
class RunResult:
    returncode: int | None
    stderr_tail: str
    canceled: bool = False
    timed_out: bool = False


def run_process(cmd: list[str], cwd: str | None, timeout: float, on_progress: Callable[[float], None],
                cancel: threading.Event) -> RunResult:
    job = KillJob()                      # 先に作っておく（止めたまま起こし、箱に入れてから動かす）
    try:
        proc = subprocess.Popen(cmd, cwd=cwd, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                                stderr=subprocess.PIPE, creationflags=CREATE_NO_WINDOW | CREATE_SUSPENDED)
    except OSError as e:
        raise engine_missing(f"エンジンを起動できません: {e.strerror or e}") from e
    box = job if job.add(proc) else None
    resume(proc)
    tail = bytearray()

    def pump() -> None:
        assert proc.stderr is not None
        while True:
            chunk = proc.stderr.read1(4096) if hasattr(proc.stderr, "read1") else proc.stderr.read(1)
            if not chunk:
                break
            tail.extend(chunk)
            del tail[:-2000]
            p = parse_progress(chunk)
            if p is not None:
                on_progress(p)

    t = threading.Thread(target=pump, daemon=True)
    t.start()
    deadline = time.monotonic() + timeout
    canceled = timed_out = False
    try:
        while True:
            try:
                proc.wait(timeout=0.1)
                break
            except subprocess.TimeoutExpired:
                pass
            if cancel.is_set():
                canceled = True
            elif time.monotonic() > deadline:
                timed_out = True
            if canceled or timed_out:
                kill_tree(proc, box)
                proc.wait(timeout=10)
                break
    finally:
        kill_tree(proc, box)             # 子が先に終わっていても、残った孫を止める（孫がパイプを握っていると、下の close が返らない）
        t.join(timeout=2)
        if proc.stderr:
            proc.stderr.close()
    return RunResult(proc.returncode, tail.decode("utf-8", "replace").strip(), canceled, timed_out)


def new_job_id() -> str:
    """32 桁の 16 進。先頭 8 桁は自分の PID（一時フォルダと .part の持ち主。落ちた後の片付けで使う）。"""
    return f"{os.getpid() & 0xFFFFFFFF:08x}{secrets.token_hex(12)}"


def owner_alive(name: str) -> bool:
    """new_job_id で始まる名前の持ち主のプロセスがまだ居るか。"""
    pid = int(name[:8], 16)
    return 0 < pid < 2**31 and pid_alive(pid)


def pid_alive(pid: int) -> bool:
    """そのプロセスがまだ居るか（Windows は os.kill(pid, 0) が殺してしまうので ctypes）。"""
    if sys.platform != "win32":
        try:
            os.kill(pid, 0)
            return True
        except OSError:
            return False
    import ctypes
    from ctypes import wintypes

    k32 = ctypes.WinDLL("kernel32", use_last_error=True)
    k32.OpenProcess.restype = wintypes.HANDLE
    h = k32.OpenProcess(0x1000, False, pid)  # PROCESS_QUERY_LIMITED_INFORMATION
    if not h:
        return False
    try:
        code = wintypes.DWORD()
        if not k32.GetExitCodeProcess(h, ctypes.byref(code)):
            return False
        return code.value == 259  # STILL_ACTIVE
    finally:
        k32.CloseHandle(h)
