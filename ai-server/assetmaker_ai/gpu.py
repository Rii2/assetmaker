"""GPU の読み取りと使い方の決定（契約 4.3）。

- nvidia-smi の空き VRAM（2 秒覚える）
- Oracle の見張り: GET {oracle_url}/api/gpu → {"busy": bool, "holders": [...], ...}（読むだけ。0.5 秒で切る・3 秒覚える）
  ※ POST /api/gpu/open|close|free は絶対に呼ばない。
- decide(): 空きに収まる一番大きいタイルで GPU、収まらなければ CPU（Real-CUGAN）か gpu_busy（Real-ESRGAN）
"""

from __future__ import annotations

import json
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.request
from dataclasses import dataclass
from typing import Callable

from .config import Config
from .engines import CREATE_NO_WINDOW, TILE_TABLE, EnginePlan
from .errors import bad_params, gpu_busy, unsupported

SMI_TTL = 2.0
ORACLE_TTL = 3.0


class _Cached:
    def __init__(self, ttl: float, fetch: Callable[[], dict]):
        self.ttl, self.fetch = ttl, fetch
        self._at = -1e9
        self._val: dict | None = None
        self._lock = threading.Lock()

    def get(self) -> dict:
        with self._lock:
            now = time.monotonic()
            if self._val is None or now - self._at > self.ttl:
                self._val = self.fetch()
                self._at = time.monotonic()
            return self._val

    def clear(self) -> None:
        with self._lock:
            self._val = None


def read_nvidia_smi(cfg: Config) -> dict:
    """{"present","name","total_mb","free_mb"}。取れなければ present:false。"""
    none = {"present": False, "name": None, "total_mb": 0, "free_mb": 0}
    try:
        out = subprocess.run(
            [cfg.nvidia_smi, f"--id={int(cfg.gpu_id)}", "--query-gpu=name,memory.total,memory.free",
             "--format=csv,noheader,nounits"],
            capture_output=True, text=True, timeout=5, stdin=subprocess.DEVNULL,
            creationflags=CREATE_NO_WINDOW if sys.platform == "win32" else 0)
        if out.returncode != 0:
            return none
        name, total, free = [s.strip() for s in out.stdout.strip().splitlines()[0].split(",")]
        return {"present": True, "name": name, "total_mb": int(float(total)), "free_mb": int(float(free))}
    except (OSError, subprocess.SubprocessError, ValueError, IndexError):
        return none


def _oracle_open(req: urllib.request.Request, timeout: float):
    """システムのプロキシは通さない（ループバックの Oracle を直接読む）。"""
    return urllib.request.build_opener(urllib.request.ProxyHandler({})).open(req, timeout=timeout)


def read_oracle_lane(cfg: Config) -> dict:
    """{"reachable","busy","holder"}。届かない・読めないときは reachable:false, busy:false。"""
    down = {"reachable": False, "busy": False, "holder": None}
    if not cfg.oracle_check or not cfg.oracle_url:
        return down
    try:
        req = urllib.request.Request(cfg.oracle_url.rstrip("/") + "/api/gpu", method="GET",
                                     headers={"Accept": "application/json"})
        with _oracle_open(req, cfg.oracle_timeout) as r:
            data = json.loads(r.read(1_000_000).decode("utf-8"))
        holders = [str(h) for h in data.get("holders") or []]
        return {"reachable": True, "busy": bool(data.get("busy")),
                "holder": "・".join(holders) if holders else None}
    except (OSError, urllib.error.URLError, ValueError, AttributeError, TimeoutError):
        return down


class GpuProbe:
    """health と decide が使う読み取り口。試験では smi / lane を差し替える。"""

    def __init__(self, cfg: Config, smi: Callable[[], dict] | None = None, lane: Callable[[], dict] | None = None):
        self._smi = _Cached(SMI_TTL, smi or (lambda: read_nvidia_smi(cfg)))
        self._lane = _Cached(ORACLE_TTL, lane or (lambda: read_oracle_lane(cfg)))

    def smi(self) -> dict:
        return self._smi.get()

    def lane(self) -> dict:
        return self._lane.get()

    def snapshot(self) -> dict:
        s = self.smi()
        return {**s, "lane": self.lane()}


@dataclass(frozen=True)
class Decision:
    device: str      # gpu | cpu
    tile: int
    reason: str


def decide(plan: EnginePlan, device: str, req_tile: int, smi: dict, lane: dict) -> Decision:
    """契約 4.3。req_tile: 0=自動 / 32 以上=指定。例外は ApiError。"""
    if device not in ("auto", "gpu", "cpu"):
        raise bad_params("device は auto / gpu / cpu のどれかです")
    if req_tile != 0 and req_tile < 32:
        raise bad_params("tile は 0 か 32 以上です")
    if device == "cpu":
        if not plan.supports_cpu:
            raise unsupported("この AI は CPU では動きません（GPU のみ）")
        return Decision("cpu", req_tile, "CPU を指定")
    table = TILE_TABLE[plan.tile_key]
    present = bool(smi.get("present"))
    busy = bool(lane.get("busy"))
    free = int(smi.get("free_mb") or 0)

    def no_gpu(why: str) -> Decision:
        if device == "auto" and plan.supports_cpu:
            return Decision("cpu", req_tile, why + "のため CPU")
        raise gpu_busy(why + "。GPU しか使えない AI なので、少し待つか別の AI を選んでください")

    if not present:
        return no_gpu("GPU が見つかりません")
    if busy:
        who = lane.get("holder")
        return no_gpu("Oracle が GPU を使用中" + (f"（{who}）" if who else ""))
    if device == "gpu":
        tile = req_tile or table[-1][0]
        return Decision("gpu", tile, f"GPU を指定・空き VRAM {free}MB・タイル {tile}")
    # auto: 空きに収まる一番大きいタイル
    if req_tile:
        if free >= table[-1][1]:
            return Decision("gpu", req_tile, f"空き VRAM {free}MB・タイル {req_tile}（指定）")
    else:
        for tile, need in table:
            if free >= need:
                return Decision("gpu", tile, f"空き VRAM {free}MB・タイル {tile}")
    return no_gpu(f"GPU の空きが足りません（{free}MB）")
