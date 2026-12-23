import contextlib
import os
import signal
import subprocess
import sys
import threading
import time
from pathlib import Path
from types import SimpleNamespace

import pytest

from assetmaker_ai import engines, winjob
from assetmaker_ai.errors import ApiError
from conftest import make_cfg
from test_winjob import windows


@pytest.fixture
def cfg(tmp_path):
    c = make_cfg(tmp_path)
    c.launch_prefix = []
    return c


def build(cfg, mode, scale, denoise, model, device, tile):
    plan = engines.plan_job(cfg, mode, scale, denoise, model)
    return plan, engines.build_command(cfg, plan, Path("in.png"), Path("out.png"), device, tile)


def test_cugan_gpu_args(cfg):
    plan, cmd = build(cfg, "illustration", 2, "conservative", None, "gpu", 64)
    assert cmd[0] == cfg.realcugan_exe
    o = dict(zip(cmd[1::2], cmd[2::2]))
    assert o["-s"] == "2" and o["-n"] == "-1" and o["-t"] == "64" and o["-g"] == "0"
    assert o["-m"].endswith("models-se")
    assert plan.model_label == "models-se/up2x-conservative"


@pytest.mark.parametrize("dn,n", [("none", "0"), ("denoise1", "1"), ("denoise2", "2"), ("denoise3", "3")])
def test_cugan_denoise_map(cfg, dn, n):
    _, cmd = build(cfg, "illustration", 2, dn, None, "gpu", 100)
    assert cmd[cmd.index("-n") + 1] == n


def test_cugan_cpu_uses_gpu_minus1(cfg):
    _, cmd = build(cfg, "illustration", 4, "none", None, "cpu", 0)
    assert cmd[cmd.index("-g") + 1] == "-1"


def test_cugan_unavailable_denoise_for_scale(cfg):
    with pytest.raises(ApiError) as e:
        engines.plan_job(cfg, "illustration", 3, "denoise1", None)
    assert e.value.code == "bad_params"


def test_esrgan_args_and_native_scale(cfg):
    plan, cmd = build(cfg, "general", 2, "none", None, "gpu", 64)
    o = dict(zip(cmd[1::2], cmd[2::2]))
    assert o["-n"] == "realesrgan-x4plus" and o["-s"] == "4" and plan.scale == 2   # 4× で走らせて縮める
    plan, cmd = build(cfg, "anime", 3, "none", "realesr-animevideov3", "gpu", 200)
    o = dict(zip(cmd[1::2], cmd[2::2]))
    assert o["-n"] == "realesr-animevideov3" and o["-s"] == "3"


def test_esrgan_cpu_rejected(cfg):
    plan = engines.plan_job(cfg, "anime", 2, "none", None)
    with pytest.raises(ApiError):
        engines.build_command(cfg, plan, Path("a"), Path("b"), "cpu", 0)


@pytest.mark.parametrize("args", [
    ("bogus", 2, "none", None), ("illustration", 5, "none", None), ("illustration", 2, "x; rm -rf", None),
    ("illustration", 2, "none", "../../evil"), ("anime", 2, "conservative", None), ("anime", 2, "none", "realesrgan-x4plus"),
])
def test_whitelist_rejects(cfg, args):
    with pytest.raises(ApiError) as e:
        engines.plan_job(cfg, *args)
    assert e.value.code == "bad_params"


def test_bad_tile_rejected(cfg):
    plan = engines.plan_job(cfg, "illustration", 2, "none", None)
    with pytest.raises(ApiError):
        engines.build_command(cfg, plan, Path("a"), Path("b"), "gpu", 16)


def test_engine_missing(cfg):
    cfg.realesrgan_exe = str(Path(cfg.realesrgan_exe).with_name("nope.exe"))
    with pytest.raises(ApiError) as e:
        engines.plan_job(cfg, "anime", 2, "none", None)
    assert e.value.status == 503 and e.value.code == "engine_missing"
    assert engines.mode_info(cfg, "anime")["available"] is False
    assert "見つかりません" in engines.mode_info(cfg, "anime")["reason"]


def test_parse_progress():
    assert engines.parse_progress(b"12.50%\n") == 0.125
    assert engines.parse_progress(b"1.00%\r\n55.00%\n") == 0.55
    assert engines.parse_progress(b"[0 NVIDIA] queueC=2") is None


# ---- 止める時は、子も孫も残さない ----

# 最後まで眠れた時は、番号のファイルを消す（止めずに、終わるまで待っていた印）
SLEEPER = ("import os, sys, time; open(sys.argv[1] + '.tmp', 'w').write(str(os.getpid())); "
           "os.replace(sys.argv[1] + '.tmp', sys.argv[1]); time.sleep(60); os.remove(sys.argv[1])")
PARENT = ("import os, subprocess, sys, time\n"
          f"SLEEPER = {SLEEPER!r}\n"
          "open(sys.argv[1], 'w').write(str(os.getpid()))\n"
          "subprocess.Popen([sys.executable, '-c', SLEEPER, sys.argv[2]], stdin=subprocess.DEVNULL)\n"
          "while not os.path.exists(sys.argv[2]): time.sleep(0.01)\n"
          "time.sleep(float(sys.argv[3]))\n")


def tree_command(tmp_path: Path, stay: int = 60) -> tuple[list[str], list[Path]]:
    """孫を起こして stay 秒眠る偽のエンジン。子と孫は、自分の番号（実体の PID）をファイルへ書く。孫は、子の標準エラー（のパイプ）を受け継ぐ。"""
    files = [tmp_path / "child.pid", tmp_path / "grandchild.pid"]
    return [sys.executable, "-c", PARENT, *map(str, files), str(stay)], files


@contextlib.contextmanager
def stopping(monkeypatch, module, files: list[Path], how: str, boxed: bool):
    """子と孫が出そろってから、中止（how = cancel）か時間切れ（timeout）にする。終わったら両方とも居ないこと。

    boxed なら taskkill は使わない（混んだ PC では返らない物として、呼ばれたら返らなかった事にする）。箱に入れるのは遅らせる
    （忙しいサーバでは間が空く。その間に起こした物を、箱の外へ逃がさない）。
    boxed でなければ箱に入れられない事にして、前の道（taskkill）で止まることを見る。
    """
    real_run, real_add, killed, cancel, done, pids = subprocess.run, winjob.KillJob.add, [], threading.Event(), threading.Event(), []

    def run(cmd, *a, **k):
        if cmd[0] != "taskkill":
            return real_run(cmd, *a, **k)
        killed.append(cmd)
        if boxed:
            raise subprocess.TimeoutExpired(cmd, 10)
        return real_run(cmd, *a, **k)

    def add(self, proc) -> bool:
        time.sleep(0.3)
        return boxed and real_add(self, proc)

    def said(f: Path) -> str:
        try:
            return f.read_text()
        except OSError:                # まだ無いか、名前を替えている最中（Windows では、その瞬間は開けない）
            return ""

    monkeypatch.setattr(subprocess, "run", run)
    monkeypatch.setattr(winjob.KillJob, "add", add)
    real = time.monotonic
    ready = lambda: all(map(said, files))
    if how == "timeout":           # 出そろったら、時計だけを先へ進める（起こすのに掛かる時間に左右されない）
        monkeypatch.setattr(module, "time", SimpleNamespace(monotonic=lambda: real() + (10**6 if ready() else 0)))

    def watch() -> None:
        while not done.is_set() and not ready():
            time.sleep(0.01)
        if how == "cancel":
            cancel.set()

    w = threading.Thread(target=watch, daemon=True)
    w.start()
    try:
        yield cancel
        pids = [int(said(f) or 0) for f in files]
        assert all(pids), "止めずに、孫が終わるまで待っていました"
        end = real() + 10
        while any(map(engines.pid_alive, pids)) and real() < end:
            time.sleep(0.01)
        assert not [p for p in pids if engines.pid_alive(p)], "子か孫が残っています"
        assert bool(killed) != boxed, killed
    finally:
        done.set()
        w.join(5)
        for f in files:            # 直っていない時に、この試験が起こした物を残さない
            if said(f) and engines.pid_alive(int(said(f))):
                os.kill(int(said(f)), signal.SIGTERM)


@windows
@pytest.mark.parametrize("how", ["cancel", "timeout"])
@pytest.mark.parametrize("boxed", [True, False], ids=["box", "taskkill"])
def test_stop_takes_the_whole_tree(tmp_path, monkeypatch, how, boxed):
    cmd, files = tree_command(tmp_path)
    with stopping(monkeypatch, engines, files, how, boxed) as cancel:
        res = engines.run_process(cmd, None, 600, lambda _p: None, cancel)
    assert (res.canceled, res.timed_out) == (how == "cancel", how == "timeout")
    assert res.returncode == 1 and res.stderr_tail == ""


@windows
def test_grandchild_of_an_ended_engine(tmp_path, monkeypatch):
    """エンジンが孫を残して先に終わっても、孫の終わりを待たずに返る・孫も残さない（孫がパイプを握っているので、止めないと返れない）。"""
    cmd, files = tree_command(tmp_path, stay=0)
    with stopping(monkeypatch, engines, files, "end", True) as cancel:
        res = engines.run_process(cmd, None, 600, lambda _p: None, cancel)
    assert (res.returncode, res.canceled, res.timed_out) == (0, False, False)
