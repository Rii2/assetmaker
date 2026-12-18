"""実機の試験（-m real）。実際の Real-CUGAN / Real-ESRGAN を、小さな画像・小さなタイルで 1 回ずつ流す。

走らせる前に Oracle の見張りが busy でないことを確かめる（busy なら GPU の試験は飛ばす）。
"""
import io
import os
import time

import pytest
from fastapi.testclient import TestClient
from PIL import Image

from assetmaker_ai.app import create_app
from assetmaker_ai.config import load_config
from assetmaker_ai.gpu import read_nvidia_smi, read_oracle_lane

pytestmark = pytest.mark.real


@pytest.fixture(scope="module")
def real(tmp_path_factory):
    cfg = load_config(env={})
    cfg.work_dir = str(tmp_path_factory.mktemp("real"))
    app = create_app(cfg)
    with TestClient(app, base_url="http://127.0.0.1:5181") as c:
        yield cfg, c


def _img(n=128) -> bytes:
    im = Image.effect_mandelbrot((n, n), (-2, -1.5, 1, 1.5), 40).convert("RGB")
    b = io.BytesIO()
    im.save(b, "PNG")
    return b.getvalue()


def _run(c, params, n=128):
    import json
    r = c.post("/api/restore", files={"image": ("a.png", _img(n), "image/png")}, data={"params": json.dumps(params)})
    assert r.status_code == 202, r.text
    jid = r.json()["job_id"]
    t0 = time.monotonic()
    while True:
        j = c.get(f"/api/jobs/{jid}?wait=5").json()
        if j["state"] in ("done", "error", "canceled") or time.monotonic() - t0 > 120:
            break
    res = c.get(f"/api/jobs/{jid}/result") if j["state"] == "done" else None
    c.delete(f"/api/jobs/{jid}")
    return j, res, time.monotonic() - t0


def _gpu_ok(cfg):
    lane = read_oracle_lane(cfg)
    smi = read_nvidia_smi(cfg)
    if lane["busy"]:
        pytest.skip(f"Oracle の見張りが busy（{lane['holder']}）。GPU の実機試験は飛ばす")
    if not smi["present"] or smi["free_mb"] < 700:
        pytest.skip(f"GPU の空きが足りない（{smi}）")
    return smi


def test_real_cugan_cpu(real):
    cfg, c = real
    j, res, sec = _run(c, {"mode": "illustration", "scale": 2, "denoise": "conservative", "device": "cpu", "tile": 0}, 128)
    assert j["state"] == "done", j
    assert Image.open(io.BytesIO(res.content)).size == (256, 256)
    print(f"\n[real] cugan cpu {sec:.1f}s device={j['device']}")


def test_real_cugan_gpu_tile64(real):
    cfg, c = real
    before = _gpu_ok(cfg)
    j, res, sec = _run(c, {"mode": "illustration", "scale": 2, "denoise": "conservative", "device": "gpu", "tile": 64}, 128)
    assert j["state"] == "done", j
    assert j["device"] == "gpu" and j["tile"] == 64
    assert Image.open(io.BytesIO(res.content)).size == (256, 256)
    print(f"\n[real] cugan gpu t64 {sec:.1f}s free_before={before['free_mb']}MB")


def test_real_esrgan_gpu_tile64(real):
    cfg, c = real
    before = _gpu_ok(cfg)
    j, res, sec = _run(c, {"mode": "anime", "scale": 4, "denoise": "none", "device": "gpu", "tile": 64}, 128)
    assert j["state"] == "done", j
    assert Image.open(io.BytesIO(res.content)).size == (512, 512)
    print(f"\n[real] esrgan gpu t64 {sec:.1f}s free_before={before['free_mb']}MB")


def test_real_esrgan_x4plus_scale2_shrinks_to_2x(real):
    cfg, c = real
    _gpu_ok(cfg)
    j, res, sec = _run(c, {"mode": "general", "scale": 2, "denoise": "none", "device": "gpu", "tile": 64}, 96)
    assert j["state"] == "done", j
    assert Image.open(io.BytesIO(res.content)).size == (192, 192)
