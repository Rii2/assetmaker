"""AI の切り抜き（/api/matte）。偽のセッションで、形・大きさ・ヘッダ・上限・重みが無いときを確かめる。"""
import io
import json

import numpy as np
import pytest
from fastapi.testclient import TestClient
from PIL import Image

from assetmaker_ai.app import create_app
from assetmaker_ai.config import Config
from assetmaker_ai.gpu import GpuProbe
from assetmaker_ai.matte import MatteRunner, flatten_on_white, postprocess, preprocess


class FakeSession:
    """入力の中心に円の山を作る。入力の形と値の範囲も控える。"""
    calls: list = []

    class _In:
        name = "img"

    def get_inputs(self):
        return [self._In()]

    def run(self, _outputs, feed):
        x = feed["img"]
        FakeSession.calls.append((x.shape, x.dtype, float(x.min()), float(x.max())))
        yy, xx = np.mgrid[0:1024, 0:1024]
        r = np.hypot(yy - 512, xx - 512)
        out = np.where(r < 300, 5.0, -3.0).astype(np.float32)[None, None]   # 最小最大で 0..1 にされる
        return [out, out]


@pytest.fixture
def matte_env(tmp_path):
    FakeSession.calls = []
    weights = tmp_path / "isnet-anime.onnx"
    weights.write_bytes(b"fake")
    cfg = Config(work_dir=str(tmp_path / "work"), oracle_check=False, matte_model=str(weights))
    runner = MatteRunner(cfg, session_factory=FakeSession)
    probe = GpuProbe(cfg, smi=lambda: {"present": False, "name": None, "total_mb": 0, "free_mb": 0},
                     lane=lambda: {"reachable": True, "busy": False, "holder": None})
    app = create_app(cfg, probe, runner)
    with TestClient(app, base_url="http://127.0.0.1:5181") as c:
        yield c, cfg, runner


def png(w, h, mode="RGB", color=(200, 100, 50)):
    b = io.BytesIO()
    c = color if mode == "RGB" else (*color, 255)
    Image.new(mode, (w, h), c).save(b, "PNG")
    return b.getvalue()


def run_matte(c, data, model=None, headers=None):
    form = {"model": model} if model else {}
    r = c.post("/api/matte", files={"image": ("a.png", data, "image/png")}, data=form, headers=headers or {})
    return r


def finish(c, jid):
    for _ in range(30):
        j = c.get(f"/api/jobs/{jid}?wait=2").json()
        if j["state"] in ("done", "error", "canceled"):
            return j
    raise AssertionError("終わらない")


def test_health_matte_available(matte_env):
    c, _, _ = matte_env
    h = c.get("/api/health").json()
    assert h["matte"] == {"available": True, "engine": "isnet-anime", "device": "cpu", "reason": None}
    assert h["engines"]["realcugan"]["gpu"] is True      # 今までの項目は変わらない


def test_matte_result_gray_same_size_and_info_header(matte_env):
    c, _, _ = matte_env
    r = run_matte(c, png(200, 120))
    assert r.status_code == 202
    body = r.json()
    assert set(body) == {"job_id", "state"}
    j = finish(c, body["job_id"])
    assert j["state"] == "done" and j["engine"] == "isnet-anime" and j["device"] == "cpu"
    assert j["input"] == {"w": 200, "h": 120} and j["output"] == {"w": 200, "h": 120}
    res = c.get(f"/api/jobs/{body['job_id']}/result")
    assert res.status_code == 200 and res.headers["content-type"] == "image/png"
    info_raw = res.headers["x-assetmaker-info"]
    info_raw.encode("ascii")
    info = json.loads(info_raw)
    assert set(info) == {"engine", "device", "ms"} and info["engine"] == "isnet-anime" and info["device"] == "cpu"
    assert isinstance(info["ms"], int) and info["ms"] >= 0
    im = Image.open(io.BytesIO(res.content))
    assert im.mode == "L" and im.size == (200, 120)
    a = np.asarray(im)
    assert a[60, 100] == 255 and a[0, 0] == 0 and a[119, 199] == 0


def test_matte_uses_1024_normalized_input(matte_env):
    c, _, _ = matte_env
    j = finish(c, run_matte(c, png(50, 70)).json()["job_id"])
    assert j["state"] == "done"
    shape, dtype, lo, hi = FakeSession.calls[-1]
    assert shape == (1, 3, 1024, 1024) and dtype == np.float32
    # 255 で割って平均を引く: 一様色 (200,100,50) → R は 200/255-0.485
    assert lo == pytest.approx(50 / 255 - 0.406, abs=1e-3)
    assert hi == pytest.approx(200 / 255 - 0.485, abs=1e-3)


def test_matte_session_reused(matte_env):
    c, _, runner = matte_env
    made = []
    orig = runner._factory
    runner._factory = lambda: made.append(1) or orig()
    for _ in range(2):
        assert finish(c, run_matte(c, png(30, 30)).json()["job_id"])["state"] == "done"
    assert len(made) == 1 and runner.load_ms is not None


def test_matte_alpha_is_multiplied(matte_env):
    c, _, _ = matte_env
    im = Image.new("RGBA", (100, 100), (10, 200, 10, 255))
    px = im.load()
    for x in range(100):
        for y in range(100):
            if x < 50:
                px[x, y] = (10, 200, 10, 0)       # 左半分は透明
    b = io.BytesIO()
    im.save(b, "PNG")
    j = finish(c, run_matte(c, b.getvalue()).json()["job_id"])
    assert j["state"] == "done"
    a = np.asarray(Image.open(io.BytesIO(c.get(f"/api/jobs/{j['job_id']}/result").content)))
    assert a[50, 25] == 0 and a[50, 75] == 255


def test_flatten_on_white_keeps_alpha():
    im = Image.new("RGBA", (2, 1), (0, 0, 0, 0))
    im.putpixel((1, 0), (0, 0, 0, 255))
    rgb, alpha = flatten_on_white(im)
    assert rgb.getpixel((0, 0)) == (255, 255, 255) and rgb.getpixel((1, 0)) == (0, 0, 0)
    assert alpha.tolist() == [[0, 255]]
    assert flatten_on_white(Image.new("RGB", (2, 2)))[1] is None


def test_pre_and_post_shapes():
    x = preprocess(Image.new("RGB", (7, 5), (255, 255, 255)))
    assert x.shape == (1, 3, 1024, 1024) and x[0, 0, 0, 0] == pytest.approx(1 - 0.485, abs=1e-4)
    flat = postprocess(np.full((1, 1, 1024, 1024), 0.3, dtype=np.float32), (9, 4))
    assert flat.size == (9, 4) and flat.mode == "L" and np.asarray(flat).max() == 0   # 一様 → 0（割り算の 0 除け）


def test_matte_too_large(matte_env):
    c, cfg, _ = matte_env
    cfg.max_input_px = 100 * 100
    r = run_matte(c, png(101, 100))
    assert r.status_code == 413 and r.json()["error"]["code"] == "too_large"
    assert run_matte(c, png(100, 100)).status_code == 202


def test_matte_bad_inputs(matte_env):
    c, _, _ = matte_env
    r = run_matte(c, b"not an image")
    assert r.status_code == 400 and r.json()["error"]["code"] == "bad_params"
    r = run_matte(c, png(8, 8), model="u2net")
    assert r.status_code == 400 and r.json()["error"]["code"] == "bad_params"
    assert c.post("/api/matte").status_code in (400, 411)


def test_matte_cancel_before_start(matte_env):
    c, _, _ = matte_env
    jid = run_matte(c, png(40, 40)).json()["job_id"]
    assert c.delete(f"/api/jobs/{jid}").json() == {"ok": True}
    after = c.get(f"/api/jobs/{jid}")
    assert after.status_code == 404 or after.json()["state"] == "canceled"
    assert c.get(f"/api/jobs/{jid}/result").status_code in (404, 409)


def test_matte_cors_exposes_info_header(matte_env):
    c, _, _ = matte_env
    r = run_matte(c, png(10, 10), headers={"Origin": "http://127.0.0.1:5180"})
    assert r.status_code == 202
    assert r.headers["access-control-expose-headers"] == "X-Assetmaker-Info"
    r2 = run_matte(c, png(10, 10), headers={"Origin": "http://evil.example"})
    assert r2.status_code == 403


def test_matte_missing_weights(tmp_path):
    cfg = Config(work_dir=str(tmp_path / "work"), oracle_check=False, matte_model=str(tmp_path / "nope.onnx"))
    app = create_app(cfg, GpuProbe(cfg, smi=lambda: {"present": False, "name": None, "total_mb": 0, "free_mb": 0},
                                   lane=lambda: {"reachable": True, "busy": False, "holder": None}),
                     MatteRunner(cfg, session_factory=FakeSession))
    with TestClient(app, base_url="http://127.0.0.1:5181") as c:
        m = c.get("/api/health").json()["matte"]
        assert m["available"] is False and "重み" in m["reason"] and m["engine"] == "isnet-anime" and m["device"] == "cpu"
        r = run_matte(c, png(8, 8))
        assert r.status_code == 503 and r.json()["error"]["code"] == "engine_missing"
