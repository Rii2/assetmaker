"""子プロセスを入れる箱（winjob.py）。止めると孫まで終わる・持ち主が居なくなれば中も終わる。"""

from __future__ import annotations

import ctypes
import subprocess
import sys
import time

import pytest

from assetmaker_ai import winjob
from assetmaker_ai.engines import CREATE_NO_WINDOW

windows = pytest.mark.skipif(sys.platform != "win32", reason="Windows のジョブの確かめ")
SLEEP = "import time; print(1, flush=True); time.sleep(60)"


class _Accounting(ctypes.Structure):            # JOBOBJECT_BASIC_ACCOUNTING_INFORMATION
    _fields_ = [("times", ctypes.c_int64 * 4), ("faults", ctypes.c_uint32), ("total", ctypes.c_uint32),
                ("active", ctypes.c_uint32), ("ended", ctypes.c_uint32)]


def inside(job: winjob.KillJob) -> int:
    """箱の中で今動いているプロセスの数（起動役・実体・孫も数える）。"""
    a = _Accounting()
    assert ctypes.windll.kernel32.QueryInformationJobObject(
        ctypes.c_void_p(int(job._handle)), 1, ctypes.byref(a), ctypes.sizeof(a), None)
    return a.active


def emptied(job: winjob.KillJob, seconds: float = 10) -> bool:
    """seconds 秒までに空になったか。"""
    end = time.monotonic() + seconds
    while inside(job):
        if time.monotonic() > end:
            return False
        time.sleep(0.01)
    return True


def start(code: str, late: float = 0) -> tuple[winjob.KillJob, subprocess.Popen]:
    """止めたまま起こし、late 秒たってから箱に入れて、動かす。"""
    job = winjob.KillJob()
    proc = subprocess.Popen([sys.executable, "-c", code], stdout=subprocess.PIPE, creationflags=CREATE_NO_WINDOW | winjob.CREATE_SUSPENDED)
    time.sleep(late)
    assert job.add(proc)
    winjob.resume(proc)
    assert proc.stdout.readline().strip() == b"1"          # いちばん奥のプロセスが動き出した
    return job, proc


@windows
@pytest.mark.parametrize("late", [0, 0.3])
def test_kill_takes_grandchildren(late):
    """venv の起動役は、実体の子を自分のジョブから外す。それでも、この箱からは出られない（忙しいサーバで、入れるのが遅れても）。"""
    job, proc = start(f"import subprocess, sys; subprocess.run([sys.executable, '-c', {SLEEP!r}])", late)
    try:
        assert inside(job) >= 3
        job.kill()
        assert proc.wait(10) == 1
        assert emptied(job)
        job.kill()                                         # 空になった後でも害は無い
    finally:
        proc.kill()
        proc.stdout.close()


@windows
def test_box_without_owner_kills_what_is_inside():
    """AI サーバが急に落ちた時と同じ: 箱を持つ物が居なくなると、中の子も終わる。"""
    job, proc = start(SLEEP)
    try:
        del job
        proc.wait(10)
    finally:
        proc.kill()
        proc.stdout.close()


@windows
def test_ended_process_is_refused():
    proc = subprocess.Popen([sys.executable, "-c", ""], creationflags=CREATE_NO_WINDOW)
    proc.wait(30)
    job = winjob.KillJob()
    assert job.add(proc) is False
    job.kill()
    winjob.resume(proc)                                    # もう居ない物に呼んでも害は無い
    assert proc.returncode == 0


def test_without_windows_it_does_nothing(monkeypatch):
    monkeypatch.setattr(sys, "platform", "linux")
    job = winjob.KillJob()
    assert job.add(None) is False and job.kill() is None and winjob.resume(None) is None
