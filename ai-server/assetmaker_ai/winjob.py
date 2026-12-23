"""子プロセスを入れる箱（Windows のジョブ オブジェクト）。AI サーバが終われば、中の子も必ず終わる。

- 箱を持つのは AI サーバだけ。サーバが急に落ちると OS が箱を閉じ、中のプロセスを孫まで止める。
  子が固まっていて「標準入力が閉じたら自分で終わる」が働かない時も残らない。
- kill() は 1 回の呼び出しで全部を止め、待たない（taskkill は、混んだ PC では 10 秒以上返らないことがある）。
- venv の python.exe は起動役で、実体は別のプロセス。どちらも箱に入る。
- 動き出した物を後から入れると、その前に起こした子は箱の外に残る（忙しいサーバでは、入れるまでに 10 ミリ秒ほど空く）。
  CREATE_SUSPENDED で止めたまま起こし、箱に入れてから resume で動かす。
"""

from __future__ import annotations

import ctypes
import subprocess
import sys

KILL_ON_JOB_CLOSE = 0x2000
EXTENDED_LIMIT_INFORMATION = 9
CREATE_SUSPENDED = 0x4 if sys.platform == "win32" else 0


class _Limits(ctypes.Structure):
    """JOBOBJECT_EXTENDED_LIMIT_INFORMATION（中の構造体は平らに並べた。使うのは flags だけ）。"""
    _fields_ = [("process_time", ctypes.c_int64), ("job_time", ctypes.c_int64), ("flags", ctypes.c_uint32),
                ("min_set", ctypes.c_size_t), ("max_set", ctypes.c_size_t), ("active", ctypes.c_uint32),
                ("affinity", ctypes.c_size_t), ("priority", ctypes.c_uint32), ("scheduling", ctypes.c_uint32),
                ("io", ctypes.c_uint64 * 6), ("memory", ctypes.c_size_t * 4)]


def _kernel32():
    from ctypes import wintypes as w

    k = ctypes.WinDLL("kernel32", use_last_error=True)
    k.CreateJobObjectW.restype, k.CreateJobObjectW.argtypes = w.HANDLE, [w.LPVOID, w.LPCWSTR]
    k.SetInformationJobObject.argtypes = [w.HANDLE, ctypes.c_int, w.LPVOID, w.DWORD]
    k.AssignProcessToJobObject.argtypes = [w.HANDLE, w.HANDLE]
    k.TerminateJobObject.argtypes = [w.HANDLE, w.UINT]
    return k


class KillJob:
    """作れない時（Windows でない・断られた）は、add が False を返し、kill は何もしない。"""

    def __init__(self) -> None:
        self._k = self._handle = None
        if sys.platform != "win32":
            return
        self._k = _kernel32()
        h = self._k.CreateJobObjectW(None, None)
        if not h:
            return
        handle = subprocess.Handle(h)            # この物が消える時に閉じる（中に残っていれば、そこで止まる）
        info = _Limits(flags=KILL_ON_JOB_CLOSE)
        if self._k.SetInformationJobObject(handle, EXTENDED_LIMIT_INFORMATION, ctypes.byref(info), ctypes.sizeof(info)):
            self._handle = handle

    def add(self, proc: subprocess.Popen) -> bool:
        """入れる。これより後に子が起こすプロセスも、同じ箱に入る。"""
        return self._handle is not None and bool(self._k.AssignProcessToJobObject(self._handle, int(proc._handle)))

    def kill(self) -> None:
        if self._handle is not None:
            self._k.TerminateJobObject(self._handle, 1)


def resume(proc: subprocess.Popen) -> None:
    """CREATE_SUSPENDED で起こした物を動かす。動かせなければ止める（止まったまま残さない）。"""
    if sys.platform == "win32" and ctypes.WinDLL("ntdll").NtResumeProcess(ctypes.c_void_p(int(proc._handle))):
        proc.kill()
