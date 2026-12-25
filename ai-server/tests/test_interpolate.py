"""手描きのコマの中割り（interpolate.py と jobs の中割りの job）。偽の rife で、呼び方・並び・アルファの戻し方を確かめる。"""
import sys
import time
from pathlib import Path

import numpy as np
from PIL import Image

from assetmaker_ai.config import Config
from assetmaker_ai.gpu import GpuProbe
from assetmaker_ai.interpolate import (build_command, has_alpha, on_background, out_count, recover_alpha,
                                       rife_status, grid, grid_cols, timesteps)
from assetmaker_ai.jobs import INTERP_PLAN, JobManager

FAKE = Path(__file__).parent / "fake_rife.py"


def rife_cfg(tmp: Path) -> Config:
    d = tmp / "rife"
    (d / "rife-v4.6").mkdir(parents=True)
    (d / "rife-ncnn-vulkan.exe").write_bytes(b"x")
    for f in ("flownet.param", "flownet.bin"):
        (d / "rife-v4.6" / f).write_bytes(b"x")
    return Config(rife_exe=str(d / "rife-ncnn-vulkan.exe"), rife_models=str(d), work_dir=str(tmp / "work"),
                  oracle_check=False, launch_prefix=[sys.executable, str(FAKE)], job_timeout=60, models_dir=str(tmp / "m"))


def test_status_and_command(tmp_path):
    cfg = rife_cfg(tmp_path)
    assert rife_status(cfg) == (True, None)
    cmd = build_command(cfg, Path("a.png"), Path("b.png"), Path("o.png"), 0.25, "gpu")
    assert cmd[cmd.index("-s") + 1] == "0.250000" and cmd[cmd.index("-g") + 1] == "0"
    assert build_command(cfg, Path("a.png"), Path("b.png"), Path("o.png"), 0.5, "cpu")[-1] == "-1"
    cfg.rife_model = "../x"
    assert rife_status(cfg)[0] is False


def test_counts_and_steps():
    assert timesteps(1) == [0.5] and timesteps(3) == [0.25, 0.5, 0.75]
    assert out_count(4, 1) == 7 and out_count(2, 7) == 9


def test_alpha_round_trip():
    rgba = np.zeros((4, 4, 4), np.uint8)
    rgba[..., 0], rgba[..., 1], rgba[..., 2] = 200, 40, 10
    rgba[..., 3] = [[0, 64, 128, 255]] * 4
    im = Image.fromarray(rgba, "RGBA")
    assert has_alpha([im]) and not has_alpha([Image.new("RGBA", (2, 2), (1, 2, 3, 255))])
    back = np.asarray(recover_alpha(on_background(im, 255), on_background(im, 0))).astype(int)
    assert np.abs(back[..., 3] - rgba[..., 3]).max() <= 1
    opaque = rgba[..., 3] >= 64
    assert np.abs(back[opaque][:, :3] - rgba[opaque][:, :3]).max() <= 4


def test_grid_layout():
    s = grid([Image.new("RGB", (3, 2), (i, 0, 0)) for i in range(4)])
    assert s.size == (12, 2) and s.getpixel((7, 1))[0] == 2
    assert grid_cols(40, 1000) == 8 and grid_cols(3, 10) == 3 and grid_cols(5, 9000) == 1
    g = grid([Image.new("RGB", (3, 2), (i, 0, 0)) for i in range(5)], cols=2)
    assert g.size == (6, 6) and g.getpixel((3, 2))[0] == 3 and g.getpixel((0, 4))[0] == 4 and g.getpixel((4, 5))[3] == 0


def _manager(cfg):
    probe = GpuProbe(cfg, smi=lambda: {"present": True, "name": "t", "total_mb": 12000, "free_mb": 4000},
                     lane=lambda: {"reachable": True, "busy": False, "holder": None})
    m = JobManager(cfg, probe)
    m.start()
    return m


def _wait(m, job):
    for _ in range(300):
        if job.state in ("done", "error", "canceled"):
            return job
        time.sleep(0.05)
    raise AssertionError("終わらない")


def test_job_makes_strip_in_order(tmp_path, monkeypatch):
    monkeypatch.setenv("FAKE_LOG", str(tmp_path / "log"))
    cfg = rife_cfg(tmp_path)
    m = _manager(cfg)
    try:
        frames = {f"frame-{i:02d}": Image.new("RGB", (6, 4), (i * 90, 0, 0)) for i in range(3)}
        job = m.submit(INTERP_PLAN, "auto", 0, None, {"frames": 3, "between": 1}, (6, 4), extra=frames)
        _wait(m, job)
        assert job.state == "done", job.error
        assert job.info["frames"] == 5 and job.info["alpha"] is False and job.info["device"] == "gpu" and job.info["cols"] == 5
        out = Image.open(job.result_path)
        assert out.size == (30, 4)
        reds = [out.getpixel((i * 6, 0))[0] for i in range(5)]
        assert reds == [0, 45, 90, 135, 180]
        assert len((tmp_path / "log").read_text().splitlines()) == 2        # 2 組 × 1 時刻
        with m.cond:        # 一時ファイルは、完了の印の後で消える（running が空になるのは、消し終わった後）
            assert m.cond.wait_for(lambda: m.running is None, 15)
        assert not any(p.name.startswith(("frame-", "rife-")) for p in job.dir.iterdir())   # 一時ファイルは消える
    finally:
        m.shutdown()


def test_job_with_alpha_runs_twice_and_keeps_transparency(tmp_path):
    cfg = rife_cfg(tmp_path)
    m = _manager(cfg)
    try:
        a = Image.new("RGBA", (4, 4), (255, 0, 0, 0))
        b = Image.new("RGBA", (4, 4), (255, 0, 0, 255))
        job = m.submit(INTERP_PLAN, "auto", 0, None, {"frames": 2, "between": 1}, (4, 4),
                       extra={"frame-00": a, "frame-01": b})
        _wait(m, job)
        assert job.state == "done", job.error
        assert job.info["alpha"] is True
        mid = Image.open(job.result_path).getpixel((4, 0))
        assert abs(mid[3] - 128) <= 2 and mid[0] >= 250
    finally:
        m.shutdown()


def test_job_engine_failure_is_reported(tmp_path, monkeypatch):
    monkeypatch.setenv("FAKE_RIFE_MODE", "fail")
    cfg = rife_cfg(tmp_path)
    m = _manager(cfg)
    try:
        job = m.submit(INTERP_PLAN, "auto", 0, None, {"frames": 2, "between": 1}, (4, 4),
                       extra={"frame-00": Image.new("RGB", (4, 4)), "frame-01": Image.new("RGB", (4, 4))})
        _wait(m, job)
        assert job.state == "error" and job.error["code"] == "engine_failed"
    finally:
        m.shutdown()
