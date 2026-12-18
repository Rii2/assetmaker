from pathlib import Path

import pytest

from assetmaker_ai import engines
from assetmaker_ai.errors import ApiError
from conftest import make_cfg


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
