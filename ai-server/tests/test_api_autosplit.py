"""自動パーツ分けの HTTP の口（/api/autosplit・結果の PSD・始める前の様子）。中身の試験は test_autosplit.py。"""
import json
import sys
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from assetmaker_ai.app import create_app
from assetmaker_ai.gpu import GpuProbe
from assetmaker_ai.gpu_yield import GpuApps

sys.path.insert(0, str(Path(__file__).parent))
from conftest import make_cfg, png_bytes  # noqa: E402
from fake_gpu_apps import FakeApps  # noqa: E402
from test_autosplit import FAKE_REPO, put_models  # noqa: E402


@pytest.fixture
def api(tmp_path, monkeypatch):
    monkeypatch.setenv("FAKE_ST_LOG", str(tmp_path / "st.log"))
    monkeypatch.delenv("FAKE_ST", raising=False)
    apps = FakeApps({"gemma": {"mb": 7000}}, {"u": True})
    cfg = make_cfg(tmp_path)
    put_models(tmp_path / "hf")
    cfg.seethrough_dir, cfg.seethrough_python, cfg.seethrough_models = str(FAKE_REPO), sys.executable, str(tmp_path / "hf")
    cfg.ollama_url = cfg.voice_url = apps.url
    cfg.autosplit_guard = False
    probe = GpuProbe(cfg, smi=lambda: {"present": True, "name": "T", "total_mb": 12000, "free_mb": apps.free_mb()},
                     lane=lambda: {"reachable": True, "busy": False, "holder": None})
    app = create_app(cfg, probe, gpu_apps=GpuApps(apps.url, apps.url, poll=0.02))
    with TestClient(app, base_url="http://127.0.0.1:5181") as c:
        yield c, cfg, apps
    apps.close()


def post(c, params=None):
    return c.post("/api/autosplit", files={"image": ("a.png", png_bytes(30, 20, mode="RGBA"), "image/png")}, data={"params": json.dumps(params or {"steps": 8})})


def test_round_trip(api):
    c, _, apps = api
    assert c.get("/api/health").json()["autosplit"]["available"] is True
    g = c.get("/api/autosplit/gpu").json()
    assert g["free_mb"] == 3300 and {i["name"] for i in g["loaded"]} == {"gemma", "声 u"} and g["yield"]["phase"] == "idle"
    r = post(c)
    assert r.status_code == 202
    jid = r.json()["job_id"]
    for _ in range(60):
        j = c.get(f"/api/jobs/{jid}?wait=1").json()
        if j["state"] in ("done", "error", "canceled"):
            break
    assert j["state"] == "done", j
    res = c.get(f"/api/jobs/{jid}/result")
    assert res.headers["content-type"] == "image/vnd.adobe.photoshop" and res.content[:4] == b"8BPS"
    assert json.loads(res.headers["x-assetmaker-info"])["parts"] == ["layers", "depth"]
    assert c.get(f"/api/jobs/{jid}/result?part=depth").content.endswith(b"_depth")
    assert c.get(f"/api/jobs/{jid}/result?part=x").status_code == 404
    for _ in range(100):
        if c.get("/api/autosplit/gpu").json()["yield"]["phase"] == "restored":
            break
    assert "gemma" in apps.loaded and apps.voices["u"]


def test_refusals(api):
    c, cfg, _ = api
    assert post(c, {"steps": 1}).status_code == 400
    cfg.seethrough_dir = ""
    r = post(c)
    assert r.status_code == 503 and r.json()["error"]["code"] == "engine_missing"
    h = c.get("/api/health").json()["autosplit"]
    assert h["available"] is False and "setup-see-through" in h["reason"]
