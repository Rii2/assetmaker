"""実機の試験（-m real）。実際の Real-CUGAN / Real-ESRGAN を、小さな画像・小さなタイルで 1 回ずつ流す。

走らせる前に Oracle の見張りが busy でないことを確かめる（busy なら GPU の試験は飛ばす）。
"""
import io
import os
import time
from pathlib import Path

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


# ---- AI の切り抜き（isnet-anime・onnxruntime の CPU。GPU は使わない） ----------------------------

FIXTURE_W = Path(__file__).resolve().parents[2] / "tests" / "fixtures" / "restore" / "full-w-cugan2.png"   # 白地のクマ 640×640


def _matte(c, data: bytes):
    import json
    r = c.post("/api/matte", files={"image": ("a.png", data, "image/png")})
    assert r.status_code == 202, r.text
    jid = r.json()["job_id"]
    t0 = time.monotonic()
    while True:
        j = c.get(f"/api/jobs/{jid}?wait=5").json()
        if j["state"] in ("done", "error", "canceled") or time.monotonic() - t0 > 120:
            break
    assert j["state"] == "done", j
    res = c.get(f"/api/jobs/{jid}/result")
    c.delete(f"/api/jobs/{jid}")
    return res, json.loads(res.headers["x-assetmaker-info"]), time.monotonic() - t0


def test_real_matte_white_background_illustration(real):
    import numpy as np
    cfg, c = real
    m = c.get("/api/health").json()["matte"]
    if not m["available"]:
        pytest.skip(f"重みが無い: {m['reason']}")
    data = FIXTURE_W.read_bytes()
    src = Image.open(io.BytesIO(data))
    res, info, sec = _matte(c, data)
    mask = Image.open(io.BytesIO(res.content))
    assert mask.mode == "L" and mask.size == src.size                          # 入力と同じ大きさ・8bit グレー
    a = np.asarray(mask)
    w, h = mask.size
    for x, y in ((2, 2), (w - 3, 2), (2, h - 3), (w - 3, h - 3)):             # 四隅は背景
        assert a[y, x] < 25, (x, y, a[y, x])
    assert a[h // 2 - 10:h // 2 + 10, w // 2 - 10:w // 2 + 10].min() > 230     # 絵の中心付近は被写体
    assert info["engine"] == "isnet-anime" and info["device"] == "cpu"
    print(f"\n[real] matte {w}x{h} {sec:.2f}s ms={info['ms']} fg={(a > 127).mean():.2f}")


def _real_available(c):
    m = c.get("/api/health").json()["matte"]
    if not m["available"]:
        pytest.skip(f"重みが無い: {m['reason']}")


def test_real_matte_blank_white_is_empty(real):
    import numpy as np
    cfg, c = real
    _real_available(c)
    b = io.BytesIO()
    Image.new("RGB", (800, 800), (255, 255, 255)).save(b, "PNG")
    res, info, sec = _matte(c, b.getvalue())
    a = np.asarray(Image.open(io.BytesIO(res.content)))
    assert a.shape == (800, 800) and a.mean() / 255 < 0.05              # 被写体が無ければほぼ空
    print(f"\n[real] blank white mean={a.mean():.2f} max={a.max()} {sec:.2f}s")


def test_real_matte_portrait_keeps_position_and_size(real):
    import numpy as np
    cfg, c = real
    _real_available(c)
    bear = Image.open(FIXTURE_W).convert("RGB")                          # 640×640
    canvas = Image.new("RGB", (800, 1600), (255, 255, 255))
    canvas.paste(bear, (80, 480))                                        # 縦長の中央（上下に 480 の余白）
    b = io.BytesIO()
    canvas.save(b, "PNG")
    res, info, sec = _matte(c, b.getvalue())
    a = np.asarray(Image.open(io.BytesIO(res.content)))
    assert a.shape == (1600, 800)                                        # 入力と同じ大きさ
    assert a[:400].max() < 25 and a[1200:].max() < 25                    # 余白の所は 0
    assert a[800 - 10:800 + 10, 400 - 10:400 + 10].min() > 230          # 被写体の位置が合う
    ys, xs = np.nonzero(a > 127)
    print(f"\n[real] portrait 800x1600 {sec:.2f}s fg_bbox=({xs.min()},{ys.min()})-({xs.max()},{ys.max()})")


def _centroid(a):
    import numpy as np
    w = a.astype(np.float64) / 255.0
    ys, xs = np.mgrid[0:a.shape[0], 0:a.shape[1]]
    return (w * xs).sum() / w.sum(), (w * ys).sum() / w.sum()


def test_real_matte_position_matches_placement_within_2px(real):
    """既知の絵（白地 320×320）を、広い白地のキャンバスの任意の場所に置く。マスクの重心は「正方形のときの重心 + 置いた位置」と 2 画素以内で合う。"""
    import numpy as np
    cfg, c = real
    _real_available(c)
    bear = Image.open(FIXTURE_W).convert("RGB").resize((320, 320), Image.Resampling.LANCZOS)
    b = io.BytesIO()
    bear.save(b, "PNG")
    res, _, _ = _matte(c, b.getvalue())
    ref = np.asarray(Image.open(io.BytesIO(res.content)))
    assert ref.shape == (320, 320)
    rx, ry = _centroid(ref)
    for size, (ox, oy) in (((700, 420), (130, 60)), ((321, 700), (1, 333)), ((420, 700), (50, 0)), ((700, 700), (380, 380))):
        canvas = Image.new("RGB", size, (255, 255, 255))
        canvas.paste(bear, (ox, oy))
        b = io.BytesIO()
        canvas.save(b, "PNG")
        res, _, _ = _matte(c, b.getvalue())
        a = np.asarray(Image.open(io.BytesIO(res.content)))
        assert a.shape == (size[1], size[0])
        cx, cy = _centroid(a)
        print(f"\n[real] place {size} at {(ox, oy)}: d=({cx - ox - rx:+.2f},{cy - oy - ry:+.2f})")
        assert abs(cx - ox - rx) <= 2.0 and abs(cy - oy - ry) <= 2.0, (size, ox, oy, cx - ox - rx, cy - oy - ry)
