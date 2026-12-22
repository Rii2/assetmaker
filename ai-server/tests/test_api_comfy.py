"""ComfyUI の口（/api/comfy/workflows・/api/comfy/run）。ComfyUI は偽物の http で差し替える。"""
import json
import time

from fastapi.testclient import TestClient

from assetmaker_ai.app import create_app
from assetmaker_ai.gpu import GpuProbe
from test_comfy import TOON, FakeComfy, client, make_cfg, png, put

ORIGIN = {"Origin": "http://127.0.0.1:5180"}


def make(tmp_path, fake=None):
    cfg = make_cfg(tmp_path)
    cfg.work_dir = str(tmp_path / "jobs")
    cfg.models_dir = str(tmp_path / "models")
    put(cfg, "toon", TOON)
    probe = GpuProbe(cfg, smi=lambda: {"present": False, "name": None, "total_mb": 0, "free_mb": 0},
                     lane=lambda: {"reachable": False, "busy": False, "holder": None})
    app = create_app(cfg, probe, comfy_client=client(cfg, fake or FakeComfy(frames=2)))
    return TestClient(app, base_url="http://127.0.0.1:5181")


def test_workflows_and_health(tmp_path):
    with make(tmp_path) as c:
        r = c.get("/api/comfy/workflows", headers=ORIGIN).json()
        assert r["available"] and [w["id"] for w in r["workflows"]] == ["toon"]
        assert c.get("/api/health", headers=ORIGIN).json()["comfy"]["workflows"] == 1


def test_run_to_grid(tmp_path):
    with make(tmp_path) as c:
        files = [("image", ("a.png", png(), "image/png")), ("image2", ("b.png", png(), "image/png"))]
        r = c.post("/api/comfy/run", files=files, data={"params": json.dumps({"workflow": "toon", "seed": 2})}, headers=ORIGIN)
        assert r.status_code == 202, r.text
        jid = r.json()["job_id"]
        for _ in range(200):
            st = c.get(f"/api/jobs/{jid}", headers=ORIGIN).json()
            if st["state"] in ("done", "error"):
                break
            time.sleep(0.05)
        res = c.get(f"/api/jobs/{jid}/result", headers=ORIGIN)
        assert res.status_code == 200
        info = json.loads(res.headers["x-assetmaker-info"])
        assert info["frames"] == 2 and info["cols"] == 2


def test_run_unknown_workflow(tmp_path):
    with make(tmp_path) as c:
        files = [("image", ("a.png", png(), "image/png"))]
        r = c.post("/api/comfy/run", files=files, data={"params": json.dumps({"workflow": "nope"})}, headers=ORIGIN)
        assert r.status_code == 404


def test_run_refused_when_oracle_gpu_busy(tmp_path):
    cfg = make_cfg(tmp_path)
    cfg.work_dir = str(tmp_path / "jobs")
    cfg.models_dir = str(tmp_path / "models")
    put(cfg, "toon", TOON)
    fake = FakeComfy(frames=2)
    probe = GpuProbe(cfg, smi=lambda: {"present": False, "name": None, "total_mb": 0, "free_mb": 0},
                     lane=lambda: {"reachable": True, "busy": True, "holder": "illustration"})
    app = create_app(cfg, probe, comfy_client=client(cfg, fake))
    with TestClient(app, base_url="http://127.0.0.1:5181") as c:
        files = [("image", ("a.png", png(), "image/png")), ("image2", ("b.png", png(), "image/png"))]
        r = c.post("/api/comfy/run", files=files, data={"params": json.dumps({"workflow": "toon"})}, headers=ORIGIN)
        assert r.status_code == 409 and r.json()["error"]["code"] == "gpu_busy"
        assert "Oracle が GPU を使っている" in r.json()["error"]["message"]


def test_face_status_over_http(tmp_path):
    with make(tmp_path) as c:
        r = c.get("/api/comfy/face", headers=ORIGIN).json()
        assert r["state"] == "ready" and r["checkpoints"] == ["anime.safetensors"]
