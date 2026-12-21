"""描き足し（/api/inpaint）と中割り（/api/interpolate）の口。入力の検査・health・結果の形を確かめる。"""
import io
import json

import numpy as np
from fastapi.testclient import TestClient
from PIL import Image

from assetmaker_ai.app import create_app
from assetmaker_ai.gpu import GpuProbe
from assetmaker_ai.inpaint import InpaintRunner
from assetmaker_ai.models import REGISTRY, ModelStore
from test_inpaint import FakeSession
from test_interpolate import rife_cfg

ORIGIN = {"Origin": "http://127.0.0.1:5180"}


def png(im: Image.Image) -> bytes:
    b = io.BytesIO()
    im.save(b, format="PNG")
    return b.getvalue()


def make_client(tmp_path, installed=True, rife=True):
    cfg = rife_cfg(tmp_path)
    if not rife:
        cfg.rife_exe = str(tmp_path / "nope.exe")
    store = ModelStore(cfg)
    if installed:
        spec = REGISTRY["lama-manga"]
        d = store.model_dir(spec)
        d.mkdir(parents=True)
        with open(d / spec.files[0].name, "wb") as fp:
            fp.truncate(spec.files[0].bytes)
    runner = InpaintRunner(cfg, store, session_factory=lambda _p: FakeSession())
    if installed:
        runner.require = lambda: None
    probe = GpuProbe(cfg, smi=lambda: {"present": True, "name": "t", "total_mb": 12000, "free_mb": 4000},
                     lane=lambda: {"reachable": True, "busy": False, "holder": None})
    app = create_app(cfg, probe, model_store=store, inpaint_runner=runner)
    return TestClient(app, base_url="http://127.0.0.1:5181")


def wait(c, jid):
    for _ in range(100):
        j = c.get(f"/api/jobs/{jid}?wait=1").json()
        if j["state"] in ("done", "error", "canceled"):
            return j
    raise AssertionError("終わらない")


def test_health_has_inpaint_and_interpolate(tmp_path):
    with make_client(tmp_path, installed=False, rife=False) as c:
        h = c.get("/api/health").json()
        assert h["inpaint"]["model"] == "lama-manga" and h["inpaint"]["available"] is False
        assert h["interpolate"]["available"] is False and h["interpolate"]["between"] == [1, 7]


def test_inpaint_model_missing(tmp_path):
    with make_client(tmp_path, installed=False) as c:
        r = c.post("/api/inpaint", files={"image": ("a.png", png(Image.new("RGB", (8, 8))), "image/png"),
                                          "mask": ("m.png", png(Image.new("L", (8, 8), 255)), "image/png")})
        assert r.status_code == 503 and r.json()["error"]["code"] in ("model_missing", "engine_missing")


def test_inpaint_size_mismatch_and_result(tmp_path):
    with make_client(tmp_path) as c:
        bad = c.post("/api/inpaint", files={"image": ("a.png", png(Image.new("RGB", (8, 8))), "image/png"),
                                            "mask": ("m.png", png(Image.new("L", (9, 8))), "image/png")})
        assert bad.status_code == 400 and bad.json()["error"]["code"] == "bad_params"
        m = Image.new("L", (16, 16), 0)
        m.paste(255, (4, 4, 8, 8))
        src = Image.new("RGBA", (16, 16), (10, 20, 30, 0))
        r = c.post("/api/inpaint", files={"image": ("a.png", png(src), "image/png"),
                                          "mask": ("m.png", png(m), "image/png")}, headers=ORIGIN)
        assert r.status_code == 202
        j = wait(c, r.json()["job_id"])
        assert j["state"] == "done", j
        res = c.get(f"/api/jobs/{j['job_id']}/result")
        info = json.loads(res.headers["x-assetmaker-info"])
        assert info["engine"] == "lama" and info["model"] == "lama-manga"
        out = np.asarray(Image.open(io.BytesIO(res.content)))
        assert out.shape == (16, 16, 4) and out[5, 5, 3] == 255 and out[0, 0, 3] == 0


def test_interpolate_validation(tmp_path):
    with make_client(tmp_path) as c:
        one = c.post("/api/interpolate", files=[("frames", ("a.png", png(Image.new("RGB", (4, 4))), "image/png"))])
        assert one.status_code == 400
        files = [("frames", (f"{i}.png", png(Image.new("RGB", (4 + i, 4))), "image/png")) for i in range(2)]
        diff = c.post("/api/interpolate", files=files)
        assert diff.status_code == 400
        files = [("frames", (f"{i}.png", png(Image.new("RGB", (4, 4))), "image/png")) for i in range(2)]
        assert c.post("/api/interpolate", files=files, data={"params": json.dumps({"between": 9})}).status_code == 400
        assert c.post("/api/interpolate", files=files, data={"params": json.dumps({"x": 1})}).status_code == 400


def test_interpolate_engine_missing(tmp_path):
    with make_client(tmp_path, rife=False) as c:
        files = [("frames", (f"{i}.png", png(Image.new("RGB", (4, 4))), "image/png")) for i in range(2)]
        r = c.post("/api/interpolate", files=files)
        assert r.status_code == 503 and r.json()["error"]["code"] == "engine_missing"


def test_interpolate_strip_result(tmp_path):
    with make_client(tmp_path) as c:
        files = [("frames", (f"{i}.png", png(Image.new("RGB", (4, 4), (i * 200, 0, 0))), "image/png")) for i in range(2)]
        r = c.post("/api/interpolate", files=files, data={"params": json.dumps({"between": 3, "device": "auto"})})
        assert r.status_code == 202, r.text
        j = wait(c, r.json()["job_id"])
        assert j["state"] == "done", j
        res = c.get(f"/api/jobs/{j['job_id']}/result")
        info = json.loads(res.headers["x-assetmaker-info"])
        assert info["frames"] == 5 and info["w"] == 4 and info["h"] == 4 and info["cols"] == 5
        assert Image.open(io.BytesIO(res.content)).size == (20, 4)
