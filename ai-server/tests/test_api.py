import io
import json
import time

import pytest
from PIL import Image

from assetmaker_ai.engines import pid_alive
from conftest import png_bytes


def test_health_shape(env):
    h = env.client.get("/api/health").json()
    assert h["ok"] and h["name"] == "assetmaker-ai" and h["api"] == 1 and h["version"] == "0.1.0"
    assert set(h) == {"ok", "name", "version", "api", "engines", "modes", "gpu", "limits", "queue"}
    assert h["engines"]["realesrgan"] == {"available": True, "cpu": False, "gpu": True, "reason": None}
    assert h["modes"]["illustration"]["denoise"]["3"] == ["conservative", "none", "denoise3"]
    assert h["modes"]["anime"]["models"] == ["realesrgan-x4plus-anime", "realesr-animevideov3"]
    assert h["gpu"]["lane"] == {"reachable": True, "busy": False, "holder": None}
    assert h["gpu"]["free_mb"] == 800 and h["queue"] == {"running": 0, "queued": 0}
    assert h["limits"]["max_upload_mb"] == 64


def test_health_engine_missing(env):
    env.cfg.realcugan_exe = "C:/nope/x.exe"
    h = env.client.get("/api/health").json()
    assert h["engines"]["realcugan"]["available"] is False and "見つかりません" in h["engines"]["realcugan"]["reason"]
    assert h["modes"]["illustration"]["available"] is False
    assert h["modes"]["anime"]["available"] is True
    r = env.post()
    assert r.status_code == 503 and r.json()["error"]["code"] == "engine_missing"


# ---- Origin / CORS ------------------------------------------------------------------
def test_origin_forbidden(env):
    r = env.client.get("/api/health", headers={"Origin": "https://evil.example"})
    assert r.status_code == 403 and r.json()["error"]["code"] == "forbidden_origin"
    assert "access-control-allow-origin" not in r.headers
    assert env.post(headers={"Origin": "http://127.0.0.1:9999"}).status_code == 403
    assert env.client.options("/api/restore", headers={"Origin": "https://evil.example",
                                                       "Access-Control-Request-Method": "POST"}).status_code == 403
    assert env.calls() == []       # 子プロセスは起きていない


def test_origin_allowed_and_cors(env):
    r = env.client.get("/api/health", headers={"Origin": "http://127.0.0.1:5180"})
    assert r.status_code == 200 and r.headers["access-control-allow-origin"] == "http://127.0.0.1:5180"
    assert env.client.get("/api/health").status_code == 200       # Origin 無しは通す
    p = env.client.options("/api/restore", headers={"Origin": "http://localhost:5173",
                                                    "Access-Control-Request-Method": "POST"})
    assert p.status_code == 204 and p.headers["access-control-allow-origin"] == "http://localhost:5173"
    assert p.headers["access-control-allow-methods"] == "GET, POST, DELETE, OPTIONS"


def test_extra_origin_from_config(env):
    env.cfg.extra_origins = ["http://127.0.0.1:5200/"]
    assert env.client.get("/api/health", headers={"Origin": "http://127.0.0.1:5200"}).status_code == 200


def test_host_header_checked(env):
    r = env.client.get("/api/health", headers={"Host": "evil.example:5181"})
    assert r.status_code == 403


# ---- 一連の流れ ---------------------------------------------------------------------
def test_full_flow(env):
    r = env.post({"scale": 2}, data=png_bytes(8, 6))
    assert r.status_code == 202 and r.json()["state"] in ("queued", "running")
    jid = r.json()["job_id"]
    j = env.wait_done(jid)
    assert j["state"] == "done" and j["progress"] == 1.0 and j["error"] is None
    assert j["engine"] == "realcugan" and j["model"] == "models-se/up2x-conservative"
    assert j["device"] == "gpu" and j["tile"] == 200 and "空き VRAM 800MB" in j["device_reason"]
    assert j["input"] == {"w": 8, "h": 6} and j["output"] == {"w": 16, "h": 12} and j["seconds"] is not None
    res = env.client.get(f"/api/jobs/{jid}/result")
    assert res.status_code == 200 and res.headers["content-type"] == "image/png"
    assert Image.open(io.BytesIO(res.content)).size == (16, 12)
    assert env.client.delete(f"/api/jobs/{jid}").json() == {"ok": True}
    assert env.client.get(f"/api/jobs/{jid}").status_code == 404
    assert not (env.cfg.work_path / jid).exists()


@pytest.mark.parametrize("mode,scale,model", [("anime", 2, None), ("general", 3, None), ("anime", 4, "realesr-animevideov3")])
def test_esrgan_output_size_is_input_times_scale(env, mode, scale, model):
    jid = env.post({"mode": mode, "scale": scale, "denoise": "none", "model": model}, data=png_bytes(10, 7)).json()["job_id"]
    j = env.wait_done(jid)
    assert j["state"] == "done", j
    im = Image.open(io.BytesIO(env.client.get(f"/api/jobs/{jid}/result").content))
    assert im.size == (10 * scale, 7 * scale)


def test_wait_returns_early_on_change_and_times_out(env):
    jid = env.post().json()["job_id"]
    t = time.monotonic()
    j = env.client.get(f"/api/jobs/{jid}?wait=10").json()
    assert time.monotonic() - t < 5 and j["state"] in ("running", "done")
    env.wait_done(jid)
    t = time.monotonic()
    env.client.get(f"/api/jobs/{jid}?wait=3")          # 終わっているので待たない
    assert time.monotonic() - t < 1


def test_result_not_ready_is_409(env, monkeypatch):
    monkeypatch.setenv("FAKE_MODE", "slow")
    jid = env.post().json()["job_id"]
    r = env.client.get(f"/api/jobs/{jid}/result")
    assert r.status_code == 409
    env.client.delete(f"/api/jobs/{jid}")


def test_unknown_job_404(env):
    for path in ("/api/jobs/abc", "/api/jobs/abc/result"):
        r = env.client.get(path)
        assert r.status_code == 404 and r.json()["error"]["code"] == "not_found"
    assert env.client.delete("/api/jobs/abc").status_code == 404


# ---- エラーコード -------------------------------------------------------------------
def test_bad_params(env):
    for params in ({"mode": "pixel"}, {"scale": 5}, {"scale": True}, {"device": "tpu"}, {"tile": 16},
                   {"denoise": "weird"}, {"model": "../x"}, {"evil": 1}):
        r = env.post(params)
        assert r.status_code == 400 and r.json()["error"]["code"] == "bad_params", params
    r = env.client.post("/api/restore", files={"image": ("a.png", png_bytes(), "image/png")}, data={"params": "{nope"})
    assert r.json()["error"]["code"] == "bad_params"
    r = env.client.post("/api/restore", data={"params": "{}"})        # image が無い
    assert r.status_code == 400 and r.json()["error"]["code"] == "bad_params"


def test_broken_image_is_bad_params(env):
    r = env.post(data=b"not an image at all")
    assert r.status_code == 400 and r.json()["error"]["code"] == "bad_params"
    r = env.post(data=png_bytes()[:40])
    assert r.status_code == 400 and r.json()["error"]["code"] == "bad_params"
    gif = io.BytesIO()
    Image.new("RGB", (4, 4)).save(gif, format="GIF")
    assert env.post(data=gif.getvalue()).json()["error"]["code"] == "bad_params"


def test_jpeg_webp_and_alpha_accepted(env):
    for data in (png_bytes(fmt="JPEG"), png_bytes(fmt="WEBP"), png_bytes(mode="RGBA")):
        r = env.post(data=data)
        assert r.status_code == 202
        assert env.wait_done(r.json()["job_id"])["state"] == "done"


def test_too_large(env):
    env.cfg.max_input_px = 100
    r = env.post(data=png_bytes(20, 20))
    assert r.status_code == 413 and r.json()["error"]["code"] == "too_large"
    env.cfg.max_input_px = 16_000_000
    env.cfg.max_output_px = 1000
    r = env.post({"scale": 4}, data=png_bytes(20, 20))      # 20*20*16 = 6400 > 1000
    assert r.status_code == 413
    assert env.post({"scale": 2}, data=png_bytes(10, 10)).status_code == 202   # 400 <= 1000


def test_upload_too_large(env):
    env.cfg.max_upload_mb = 0
    r = env.post()
    assert r.status_code == 413 and r.json()["error"]["code"] == "too_large"


def test_unsupported_cpu_realesrgan(env):
    r = env.post({"mode": "anime", "denoise": "none", "device": "cpu"})
    assert r.status_code == 400 and r.json()["error"]["code"] == "unsupported"


def test_gpu_busy_when_oracle_busy(env):
    env.lane.update(busy=True, holder="ComfyUI")
    env.probe._lane.clear()
    r = env.post({"mode": "general", "denoise": "none"})
    assert r.status_code == 409 and r.json()["error"]["code"] == "gpu_busy"
    # Real-CUGAN は CPU に倒れる
    jid = env.post({"scale": 2}).json()["job_id"]
    j = env.wait_done(jid)
    assert j["state"] == "done" and j["device"] == "cpu"
    cmd = env.calls()[-1]["opts"]
    assert cmd["-g"] == "-1"


def test_gpu_busy_when_vram_short(env):
    env.smi["free_mb"] = 300
    env.probe._smi.clear()
    assert env.post({"mode": "anime", "denoise": "none"}).status_code == 409
    j = env.wait_done(env.post().json()["job_id"])
    assert j["device"] == "cpu"


def test_queue_full_and_cancel_everything(env, monkeypatch):
    monkeypatch.setenv("FAKE_MODE", "slow")
    ids = []
    for _ in range(9):          # 実行 1 + 待ち 8
        r = env.post()
        assert r.status_code == 202
        ids.append(r.json()["job_id"])
    r = env.post()
    assert r.status_code == 429 and r.json()["error"]["code"] == "queue_full"
    assert env.client.get("/api/health").json()["queue"]["queued"] >= 7
    for i in ids:
        assert env.client.delete(f"/api/jobs/{i}").status_code == 200


# ---- 状態遷移・中止・タイムアウト -----------------------------------------------------
def test_cancel_running_kills_process_tree(env, monkeypatch):
    monkeypatch.setenv("FAKE_MODE", "slow")
    jid = env.post().json()["job_id"]
    for _ in range(100):
        if env.calls():
            break
        time.sleep(0.1)
    pid = env.calls()[0]["pid"]
    assert pid_alive(pid)
    j = env.client.get(f"/api/jobs/{jid}").json()
    assert j["state"] == "running" and j["stage"] == "processing"
    assert env.client.delete(f"/api/jobs/{jid}").json() == {"ok": True}
    assert env.client.get(f"/api/jobs/{jid}").json()["state"] == "canceled"
    for _ in range(100):
        if not pid_alive(pid):
            break
        time.sleep(0.1)
    assert not pid_alive(pid)
    time.sleep(0.5)
    assert not (env.cfg.work_path / jid).exists()
    # 中止のあと、次のジョブが走る
    monkeypatch.delenv("FAKE_MODE")
    assert env.wait_done(env.post().json()["job_id"])["state"] == "done"


def test_cancel_queued_never_runs(env, monkeypatch):
    monkeypatch.setenv("FAKE_MODE", "slow")
    a = env.post().json()["job_id"]
    b = env.post().json()["job_id"]
    assert env.client.get(f"/api/jobs/{b}").json()["state"] == "queued"
    env.client.delete(f"/api/jobs/{b}")
    assert env.client.get(f"/api/jobs/{b}").json()["state"] == "canceled"
    env.client.delete(f"/api/jobs/{a}")
    time.sleep(1)
    assert len(env.calls()) == 1


def test_timeout_kills_and_errors(env, monkeypatch):
    monkeypatch.setenv("FAKE_MODE", "slow")
    env.cfg.job_timeout = 2
    jid = env.post().json()["job_id"]
    j = env.wait_done(jid, tries=40)
    assert j["state"] == "error" and j["error"]["code"] == "timeout"
    assert not pid_alive(env.calls()[0]["pid"])
    assert env.client.get(f"/api/jobs/{jid}/result").status_code == 409


def test_engine_failure(env, monkeypatch):
    monkeypatch.setenv("FAKE_MODE", "fail")
    j = env.wait_done(env.post().json()["job_id"])
    assert j["state"] == "error" and j["error"]["code"] == "engine_failed" and "vkQueueSubmit" in j["error"]["message"]


def test_wrong_output_size_is_error(env, monkeypatch):
    monkeypatch.setenv("FAKE_MODE", "wrongsize")
    j = env.wait_done(env.post({"scale": 4}).json()["job_id"])
    assert j["state"] == "error" and "大きさ" in j["error"]["message"]


def test_progress_reported(env, monkeypatch):
    monkeypatch.setenv("FAKE_MODE", "slow")
    jid = env.post().json()["job_id"]
    prog = 0
    for _ in range(50):
        prog = env.client.get(f"/api/jobs/{jid}?wait=1").json()["progress"]
        if prog:
            break
    assert prog == pytest.approx(0.1)
    env.client.delete(f"/api/jobs/{jid}")


def test_results_pruned_by_count_and_ttl(env):
    env.cfg.result_keep = 2
    ids = [env.post().json()["job_id"] for _ in range(4)]
    for i in ids:
        env.wait_done(i)
    alive = [i for i in ids if env.client.get(f"/api/jobs/{i}").status_code == 200]
    assert alive == ids[-2:]
    for i in ids[:2]:
        assert not (env.cfg.work_path / i).exists()
    env.cfg.result_ttl = 0
    time.sleep(0.05)
    assert env.client.get(f"/api/jobs/{ids[-1]}").status_code == 404


def test_temp_input_removed_after_done(env):
    jid = env.post().json()["job_id"]
    env.wait_done(jid)
    time.sleep(0.3)
    files = sorted(p.name for p in (env.cfg.work_path / jid).iterdir())
    assert files == ["result.png"]


def test_sequential_one_at_a_time(env, monkeypatch):
    ids = [env.post().json()["job_id"] for _ in range(3)]
    for i in ids:
        assert env.wait_done(i)["state"] == "done"
    pids = [c["pid"] for c in env.calls()]
    assert len(pids) == 3


def test_unknown_route(env):
    r = env.client.get("/nope")
    assert r.status_code == 404 and r.json()["error"]["code"] == "not_found"
