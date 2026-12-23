"""セリフの声の口（/api/voice/speakers・/api/voice）。エンジンは偽物の http で差し替える。"""
import base64

from fastapi.testclient import TestClient

from assetmaker_ai.app import create_app
from assetmaker_ai.config import Config
from assetmaker_ai.gpu import GpuProbe
from test_voice import FakeEngine

ORIGIN = {"Origin": "http://127.0.0.1:5180"}


def make_client(tmp_path, engine=None, url="http://127.0.0.1:10101"):
    cfg = Config()
    cfg.work_dir = str(tmp_path / "jobs")
    cfg.models_dir = str(tmp_path / "models")
    cfg.voice_url = url
    probe = GpuProbe(cfg, smi=lambda: {"present": False, "name": None, "total_mb": 0, "free_mb": 0},
                     lane=lambda: {"reachable": False, "busy": False, "holder": None})
    app = create_app(cfg, probe, voice_http=engine or FakeEngine())
    return TestClient(app, base_url="http://127.0.0.1:5181")


def test_speakers(tmp_path):
    with make_client(tmp_path) as c:
        r = c.get("/api/voice/speakers", headers=ORIGIN)
        assert r.status_code == 200
        assert r.json()["speakers"][0]["styles"][0]["name"] == "ノーマル"


def test_speakers_engine_down(tmp_path):
    with make_client(tmp_path, FakeEngine(fail="down")) as c:
        r = c.get("/api/voice/speakers", headers=ORIGIN)
        assert r.status_code == 503 and r.json()["error"]["code"] == "engine_missing"


def test_voice_ok(tmp_path):
    with make_client(tmp_path) as c:
        r = c.post("/api/voice", json={"text": "こんにちは", "speaker": 1, "speed": 1.0}, headers=ORIGIN)
        assert r.status_code == 200
        body = r.json()
        assert body["duration"] > 1 and body["mouth"][0]["tag"] == "closed"
        assert base64.b64decode(body["wav"])[:4] == b"RIFF"


def test_voice_bad_params_and_far_url(tmp_path):
    with make_client(tmp_path) as c:
        r = c.post("/api/voice", json={"text": "", "speaker": 1}, headers=ORIGIN)
        assert r.status_code == 400 and r.json()["error"]["code"] == "bad_params"
    eng = FakeEngine()
    with make_client(tmp_path, eng, url="http://192.168.1.5:10101") as c:
        r = c.post("/api/voice", json={"text": "あ", "speaker": 1}, headers=ORIGIN)
        assert r.status_code == 503 and eng.calls == []


def test_voice_returns_phones_and_reading(tmp_path):
    eng = FakeEngine()
    with make_client(tmp_path, eng) as c:
        body = c.post("/api/voice", json={"text": "こんにちは", "speaker": 1}, headers=ORIGIN).json()
        assert body["timed"] is True and body["phones"][0]["p"] == "pau" and "mouth" in body and "wav" in body
        eng.calls.clear()
        r = c.post("/api/voice/reading", json={"text": "こんにちは"}, headers=ORIGIN)
        assert r.status_code == 200 and r.json()["timed"] is False and r.json()["phones"][0] == {"p": "k", "t": 0.0, "d": 0.0}
        assert not any("/synthesis" in u for _, u, _ in eng.calls)
        r = c.post("/api/voice/reading", json={"text": ""}, headers=ORIGIN)
        assert r.status_code == 400 and r.json()["error"]["code"] == "bad_params"
        r = c.post("/api/voice/reading", content=b"x" * 9000, headers=ORIGIN)
        assert r.status_code == 413
