import io
import json
import time
from types import SimpleNamespace

import pytest
from PIL import Image

from assetmaker_ai.engines import pid_alive
from conftest import png_bytes


def test_health_shape(env):
    h = env.client.get("/api/health").json()
    assert h["ok"] and h["name"] == "assetmaker-ai" and h["api"] == 1 and h["version"] == "0.1.0"
    assert set(h) == {"ok", "name", "version", "api", "engines", "modes", "gpu", "limits", "queue", "matte", "segment", "inpaint", "interpolate", "comfy", "autosplit"}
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
    from assetmaker_ai import engines

    monkeypatch.setenv("FAKE_MODE", "slow")
    # エンジンを起こした回数で見る（中止はすぐ効くので、偽のエンジンは記録を書く前に止まる）
    started, real = [], engines.run_process
    monkeypatch.setattr(engines, "run_process", lambda cmd, *a: started.append(cmd) or real(cmd, *a))
    a = env.post().json()["job_id"]
    b = env.post().json()["job_id"]
    assert env.client.get(f"/api/jobs/{b}").json()["state"] == "queued"
    env.client.delete(f"/api/jobs/{b}")
    assert env.client.get(f"/api/jobs/{b}").json()["state"] == "canceled"
    for _ in range(100):
        if started:
            break
        time.sleep(0.1)
    env.client.delete(f"/api/jobs/{a}")
    time.sleep(1)
    assert len(started) == 1


def test_timeout_kills_and_errors(env, monkeypatch):
    from assetmaker_ai import engines

    monkeypatch.setenv("FAKE_MODE", "slow")
    # 偽のエンジンが記録を書いたら、時計を job_timeout の分だけ進める（短い時間を本当に待つと、混んだ PC では書く前に止まる）
    monkeypatch.setattr(engines, "time", SimpleNamespace(
        monotonic=lambda: time.monotonic() + (env.cfg.job_timeout if env.calls() else 0)))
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


# ---- 内部倍率の上限（x4plus 系は 2/3 倍でも中は 4 倍） --------------------------------
def test_engine_px_limit_uses_native_scale(env):
    env.cfg.max_engine_px = 1000
    r = env.post({"mode": "general", "scale": 2, "denoise": "none"}, data=png_bytes(10, 10))   # 内部 1600 > 1000
    assert r.status_code == 413 and r.json()["error"]["code"] == "too_large"
    msg = r.json()["error"]["message"]
    assert "中で 4 倍" in msg and "イラスト用の AI" in msg and "小さい画像" in msg
    assert env.post({"mode": "anime", "scale": 3, "denoise": "none"}, data=png_bytes(10, 10)).status_code == 413
    # Real-CUGAN は頼んだ倍率のまま（10x10x4 = 400 <= 1000）、animevideov3 の 2 倍も内部 2 倍
    assert env.post({"scale": 2}, data=png_bytes(10, 10)).status_code == 202
    r = env.post({"mode": "anime", "scale": 2, "denoise": "none", "model": "realesr-animevideov3"}, data=png_bytes(10, 10))
    assert r.status_code == 202
    assert env.post({"mode": "general", "scale": 2, "denoise": "none"}, data=png_bytes(5, 5)).status_code == 202  # 400


def test_engine_px_default_and_health_keys(env):
    assert env.cfg.max_engine_px == 64_000_000
    h = env.client.get("/api/health").json()
    assert h["limits"]["max_engine_px"] == 64_000_000
    assert h["limits"]["max_upload_mb"] == 64 and h["limits"]["max_input_px"] == 16_000_000
    assert h["modes"]["anime"]["native_scale"] == {"2": 4, "3": 4, "4": 4}
    assert h["modes"]["general"]["native_scale"] == {"2": 4, "3": 4, "4": 4}
    assert h["modes"]["illustration"]["native_scale"] == {"2": 2, "3": 3, "4": 4}
    assert h["modes"]["anime"]["native_scale_by_model"]["realesr-animevideov3"] == {"2": 2, "3": 3, "4": 4}


def test_engine_px_9m_input_2x_is_refused():
    from assetmaker_ai.config import Config
    from assetmaker_ai.errors import ApiError
    from assetmaker_ai.jobs import open_input
    b = io.BytesIO()
    Image.new("L", (3000, 3000)).save(b, format="PNG")        # 900 万画素
    cfg = Config()
    with pytest.raises(ApiError) as e:
        open_input(cfg, b.getvalue(), 2, 4)                    # 内部 1.44 億画素
    assert e.value.status == 413 and e.value.code == "too_large"
    open_input(cfg, b.getvalue(), 2, 2)                        # Real-CUGAN なら 3600 万で通る


# ---- Content-Length 無し・params の形 ------------------------------------------------
def test_chunked_post_is_411(env):
    def gen():
        yield b"--x\r\n"
    r = env.client.post("/api/restore", content=gen(), headers={"Content-Type": "multipart/form-data; boundary=x"})
    assert r.status_code == 411 and r.json()["error"]["code"] == "bad_params"
    assert env.calls() == []


def test_params_too_long_and_deeply_nested(env):
    for raw in ("[" * 3000, '{"mode":"illustration","scale":2,"pad":"' + "x" * 5000 + '"}', "[" * 100000):
        r = env.client.post("/api/restore", files={"image": ("a.png", png_bytes(), "image/png")}, data={"params": raw})
        assert r.status_code == 400 and r.json()["error"]["code"] == "bad_params", raw[:20]
    from assetmaker_ai.app import parse_params
    from assetmaker_ai.errors import ApiError
    with pytest.raises(ApiError) as e:
        parse_params("[" * 3000)              # 4KB 未満でも RecursionError を 400 にする
    assert e.value.status == 400


# ---- Origin 付きの POST・null・プリフライト --------------------------------------------
def test_post_restore_with_allowed_origin(env):
    r = env.post(headers={"Origin": "http://127.0.0.1:5180"})
    assert r.status_code == 202 and r.headers["access-control-allow-origin"] == "http://127.0.0.1:5180"
    assert r.headers["vary"] == "Origin"
    assert env.wait_done(r.json()["job_id"])["state"] == "done"


def test_post_restore_with_forbidden_origin_runs_nothing(env):
    for origin in ("https://evil.example", "null", "http://127.0.0.1:5180.evil.example", "http://127.0.0.1"):
        r = env.post(headers={"Origin": origin})
        assert r.status_code == 403 and r.json()["error"]["code"] == "forbidden_origin", origin
        assert "access-control-allow-origin" not in r.headers
    assert env.calls() == []
    assert env.client.get("/api/health").json()["queue"] == {"running": 0, "queued": 0}


def test_origin_null_rejected_everywhere(env):
    for method in ("get", "delete"):
        r = getattr(env.client, method)("/api/health", headers={"Origin": "null"})
        assert r.status_code == 403
    p = env.client.options("/api/restore", headers={"Origin": "null", "Access-Control-Request-Method": "POST"})
    assert p.status_code == 403 and "access-control-allow-origin" not in p.headers


def test_preflight_echoes_requested_headers_and_cache(env):
    p = env.client.options("/api/restore", headers={
        "Origin": "http://127.0.0.1:5180", "Access-Control-Request-Method": "POST",
        "Access-Control-Request-Headers": "content-type, x-foo"})
    assert p.status_code == 204 and p.content == b""
    assert p.headers["access-control-allow-origin"] == "http://127.0.0.1:5180"
    assert p.headers["access-control-allow-methods"] == "GET, POST, DELETE, OPTIONS"
    assert p.headers["access-control-allow-headers"] == "content-type, x-foo"
    assert p.headers["access-control-max-age"] == "600"
    assert env.calls() == []
    # Host が違えば、Origin が許可でもプリフライトは通さない
    q = env.client.options("/api/restore", headers={"Origin": "http://127.0.0.1:5180", "Host": "evil.example"})
    assert q.status_code == 403


# ---- 実行直前に GPU が使えなくなった -------------------------------------------------
def test_gpu_failure_retries_on_cpu_for_cugan_auto(env, monkeypatch):
    monkeypatch.setenv("FAKE_MODE", "gpufail")
    j = env.wait_done(env.post({"scale": 2}).json()["job_id"])
    assert j["state"] == "done", j
    assert j["device"] == "cpu" and j["device_reason"] == "GPU で失敗したため CPU でやり直し"
    gs = [c["opts"]["-g"] for c in env.calls()]
    assert gs[0] != "-1" and gs[1:] == ["-1"]                 # GPU 1 回 → CPU 1 回だけ
    assert env.client.get(f"/api/jobs/{j['job_id']}/result").status_code == 200


def test_gpu_failure_cpu_also_fails_stops_after_one_retry(env, monkeypatch):
    monkeypatch.setenv("FAKE_MODE", "fail")
    j = env.wait_done(env.post({"scale": 2}).json()["job_id"])
    assert j["state"] == "error" and j["error"]["code"] == "engine_failed"
    assert len(env.calls()) == 2


@pytest.mark.parametrize("params", [
    {"mode": "anime", "denoise": "none"},                       # Real-ESRGAN は CPU が無い
    {"scale": 2, "device": "gpu"},                              # GPU 指定は勝手に変えない
])
def test_gpu_failure_not_retried_adds_hint(env, monkeypatch, params):
    monkeypatch.setenv("FAKE_MODE", "gpufail")
    j = env.wait_done(env.post(params).json()["job_id"])
    assert j["state"] == "error" and j["error"]["code"] == "engine_failed"
    assert "GPU の空きが足りない可能性があります。少し待ってからもう一度お試しください" in j["error"]["message"]
    assert len(env.calls()) == 1


def test_cpu_failure_has_no_gpu_hint(env, monkeypatch):
    monkeypatch.setenv("FAKE_MODE", "fail")
    j = env.wait_done(env.post({"device": "cpu"}).json()["job_id"])
    assert j["state"] == "error" and "GPU の空き" not in j["error"]["message"]


# ---- イベントループとロック --------------------------------------------------------------
def test_restore_is_sync_endpoint(env):
    import inspect
    route = next(r for r in env.app.routes if getattr(r, "path", "") == "/api/restore")
    assert not inspect.iscoroutinefunction(route.endpoint)


def test_event_loop_not_blocked_by_slow_restore(env):
    import threading

    def slow_smi():
        time.sleep(1.5)
        return dict(env.smi)
    env.probe._smi.fetch = slow_smi
    env.probe._smi.clear()
    out = {}
    t = threading.Thread(target=lambda: out.update(r=env.post()))
    t.start()
    time.sleep(0.4)
    t0 = time.monotonic()
    r = env.client.get("/nope")           # async の口（イベントループ上で動く）
    dt = time.monotonic() - t0
    t.join()
    assert r.status_code == 404 and dt < 1.0, dt
    assert out["r"].status_code == 202
    env.wait_done(out["r"].json()["job_id"])


def test_submit_saves_png_outside_lock(env):
    from assetmaker_ai import engines

    class SlowImage:
        size = (4, 4)

        def __init__(self, real):
            self.real = real

        def save(self, path, **kw):
            got = env.app.state.manager.cond.acquire(blocking=False)   # 保存中にロックが取れること
            if got:
                env.app.state.manager.cond.release()
            SlowImage.free = got
            self.real.save(path, **kw)

    mgr = env.app.state.manager
    plan = engines.plan_job(env.cfg, "illustration", 2, "conservative", None)
    job = mgr.submit(plan, "auto", 0, SlowImage(Image.new("RGB", (4, 4))))
    assert SlowImage.free is True
    assert env.wait_done(job.id)["state"] == "done"


def test_restore_16bit_gray_reaches_engine_like_8bit(env):
    import numpy as np
    rng = np.random.default_rng(5)
    v8 = rng.integers(0, 256, (6, 8), dtype=np.uint8)
    b8, b16 = io.BytesIO(), io.BytesIO()
    Image.fromarray(v8, "L").save(b8, "PNG")
    Image.fromarray(v8.astype(np.uint16) * 257).save(b16, "PNG")
    assert Image.open(io.BytesIO(b16.getvalue())).mode.startswith("I")
    outs = []
    for data in (b8.getvalue(), b16.getvalue()):
        r = env.post(data=data)
        assert r.status_code == 202
        jid = r.json()["job_id"]
        assert env.wait_done(jid)["state"] == "done"
        outs.append(np.asarray(Image.open(io.BytesIO(env.client.get(f"/api/jobs/{jid}/result").content))))
    assert np.array_equal(outs[0], outs[1]) and outs[0].min() < 255      # 全面 255 に頭打ちされない


# ---- 作業フォルダの片付け・ワーカーを落とさない ------------------------------------------
def dead_pid() -> int:
    import subprocess
    import sys
    p = subprocess.Popen([sys.executable, "-c", ""])
    p.wait()
    return p.pid


def test_sweep_only_dead_job_folders(tmp_path):
    from assetmaker_ai.gpu import GpuProbe
    from assetmaker_ai.jobs import JobManager
    from conftest import make_cfg

    cfg = make_cfg(tmp_path)
    m = JobManager(cfg, GpuProbe(cfg, smi=lambda: {"present": False}, lane=lambda: {"reachable": False}))
    stale = f"{dead_pid():08x}" + "0" * 24                                       # 落ちたサーバの取り残し
    old = "ffffffff" + "0" * 24                                                  # 前の版の名前（先頭が PID ではない）
    for name in (stale, old, "my-project/art"):
        (cfg.work_path / name).mkdir(parents=True)
    (cfg.work_path / "my-project" / "art" / "chara.psd").write_bytes(b"x")       # 利用者が work_dir に置いていた物
    m.start()
    try:
        assert sorted(p.name for p in cfg.work_path.iterdir()) == ["my-project"]
        assert (cfg.work_path / "my-project" / "art" / "chara.psd").is_file()
    finally:
        m.shutdown()


def test_second_server_keeps_live_jobs(env, monkeypatch):
    """同じ置き場で 2 つ目のサーバが起きて終わっても、1 つ目の結果と待ちの入力は残る。"""
    from assetmaker_ai.jobs import JobManager

    done = env.post().json()["job_id"]
    assert env.wait_done(done)["state"] == "done"
    monkeypatch.setenv("FAKE_MODE", "slow")
    running = env.post().json()["job_id"]
    for _ in range(100):
        if len(env.calls()) >= 2:
            break
        time.sleep(0.1)
    queued = env.post().json()["job_id"]
    second = JobManager(env.cfg, env.probe)
    second.start()
    second.shutdown()
    assert env.client.get(f"/api/jobs/{done}/result").status_code == 200
    monkeypatch.setenv("FAKE_MODE", "ok")
    env.client.delete(f"/api/jobs/{running}")
    assert env.wait_done(queued)["state"] == "done"


def test_worker_survives_locked_temp_file(env, monkeypatch):
    """Windows で一時ファイルを誰かが掴んでいて消せなくても、次の job が動く。"""
    from pathlib import Path
    real, hits = Path.unlink, []

    def unlink(self, missing_ok=False):
        if self.name == "input.png" and not hits:
            hits.append(self)
            raise PermissionError(13, "使用中")
        return real(self, missing_ok=missing_ok)
    monkeypatch.setattr(Path, "unlink", unlink)
    assert env.wait_done(env.post().json()["job_id"])["state"] == "done"
    j = env.wait_done(env.post().json()["job_id"])
    assert hits and j["state"] == "done"
