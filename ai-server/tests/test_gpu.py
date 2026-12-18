import pytest

from assetmaker_ai import engines
from assetmaker_ai.errors import ApiError
from assetmaker_ai.gpu import decide
from conftest import make_cfg

LANE = {"reachable": True, "busy": False, "holder": None}


def smi(free, present=True):
    return {"present": present, "name": "x", "total_mb": 12000, "free_mb": free}


@pytest.fixture
def plans(tmp_path):
    cfg = make_cfg(tmp_path)
    return {
        "cugan": engines.plan_job(cfg, "illustration", 2, "conservative", None),
        "anime": engines.plan_job(cfg, "anime", 2, "none", None),
        "x4plus": engines.plan_job(cfg, "general", 2, "none", None),
    }


@pytest.mark.parametrize("free,tile", [(5000, 200), (600, 200), (599, 100), (450, 100), (449, 64), (350, 64)])
def test_cugan_tile_by_free(plans, free, tile):
    d = decide(plans["cugan"], "auto", 0, smi(free), LANE)
    assert (d.device, d.tile) == ("gpu", tile)


def test_cugan_cpu_when_too_little(plans):
    d = decide(plans["cugan"], "auto", 0, smi(349), LANE)
    assert d.device == "cpu"


@pytest.mark.parametrize("free,tile", [(700, 200), (699, 100), (550, 100), (500, 64)])
def test_esrgan_anime_tiles(plans, free, tile):
    assert decide(plans["anime"], "auto", 0, smi(free), LANE).tile == tile


@pytest.mark.parametrize("free,tile", [(900, 100), (899, 64), (700, 64)])
def test_x4plus_tiles(plans, free, tile):
    assert decide(plans["x4plus"], "auto", 0, smi(free), LANE).tile == tile


def test_esrgan_gpu_busy_when_too_little(plans):
    with pytest.raises(ApiError) as e:
        decide(plans["x4plus"], "auto", 0, smi(699), LANE)
    assert e.value.code == "gpu_busy" and e.value.status == 409


def test_oracle_busy_blocks_gpu(plans):
    busy = {"reachable": True, "busy": True, "holder": "ComfyUI"}
    assert decide(plans["cugan"], "auto", 0, smi(5000), busy).device == "cpu"
    for mode in ("auto", "gpu"):
        with pytest.raises(ApiError) as e:
            decide(plans["anime"], mode, 0, smi(5000), busy)
        assert e.value.code == "gpu_busy" and "ComfyUI" in e.value.message
    with pytest.raises(ApiError):       # gpu 指定でも Oracle の busy は守る
        decide(plans["cugan"], "gpu", 0, smi(5000), busy)


def test_oracle_unreachable_is_not_busy(plans):
    down = {"reachable": False, "busy": False, "holder": None}
    assert decide(plans["cugan"], "auto", 0, smi(5000), down).device == "gpu"


def test_no_gpu(plans):
    assert decide(plans["cugan"], "auto", 0, smi(0, present=False), LANE).device == "cpu"
    with pytest.raises(ApiError):
        decide(plans["anime"], "auto", 0, smi(0, present=False), LANE)


def test_gpu_forced_uses_smallest_tile_ignoring_free(plans):
    d = decide(plans["cugan"], "gpu", 0, smi(10), LANE)
    assert (d.device, d.tile) == ("gpu", 64)
    assert decide(plans["x4plus"], "gpu", 0, smi(10), LANE).tile == 64


def test_cpu_device(plans):
    assert decide(plans["cugan"], "cpu", 0, smi(5000), LANE).device == "cpu"
    with pytest.raises(ApiError) as e:
        decide(plans["anime"], "cpu", 0, smi(5000), LANE)
    assert e.value.code == "unsupported"


def test_explicit_tile(plans):
    assert decide(plans["cugan"], "auto", 128, smi(400), LANE).tile == 128
    assert decide(plans["cugan"], "auto", 128, smi(200), LANE).device == "cpu"


def test_read_oracle_lane_parses_and_survives_errors(monkeypatch):
    import io, json
    from assetmaker_ai import gpu
    from assetmaker_ai.config import Config

    class R(io.BytesIO):
        def __enter__(self): return self
        def __exit__(self, *a): return False

    cfg = Config(oracle_url="http://127.0.0.1:1")
    monkeypatch.setattr(gpu, "_oracle_open",
                        lambda req, timeout: R(json.dumps({"busy": True, "holders": ["Ollama", "夜勤"]}).encode()))
    assert gpu.read_oracle_lane(cfg) == {"reachable": True, "busy": True, "holder": "Ollama・夜勤"}

    def boom(req, timeout):
        raise OSError("refused")
    monkeypatch.setattr(gpu, "_oracle_open", boom)
    assert gpu.read_oracle_lane(cfg) == {"reachable": False, "busy": False, "holder": None}


def test_oracle_read_only_get(monkeypatch):
    """Oracle には GET しか送らない。"""
    import io
    from assetmaker_ai import gpu
    from assetmaker_ai.config import Config
    seen = []

    class R(io.BytesIO):
        def __enter__(self): return self
        def __exit__(self, *a): return False

    def fake(req, timeout):
        seen.append((req.get_method(), req.full_url))
        return R(b"{}")
    monkeypatch.setattr(gpu, "_oracle_open", fake)
    gpu.read_oracle_lane(Config())
    assert seen == [("GET", "http://127.0.0.1:8789/api/gpu")]


def test_oracle_lane_ignores_system_proxy(monkeypatch):
    """HTTP_PROXY が壊れていても、ループバックの Oracle を直接読める。"""
    import http.server
    import threading

    from assetmaker_ai.config import Config
    from assetmaker_ai.gpu import read_oracle_lane

    class H(http.server.BaseHTTPRequestHandler):
        def do_GET(self):
            body = b'{"busy": true, "holders": ["ComfyUI"]}'
            self.send_response(200)
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, *a):
            pass

    srv = http.server.HTTPServer(("127.0.0.1", 0), H)
    th = threading.Thread(target=srv.serve_forever, daemon=True)
    th.start()
    try:
        for k in ("HTTP_PROXY", "http_proxy", "ALL_PROXY"):
            monkeypatch.setenv(k, "http://127.0.0.1:9")      # 誰も居ない
        monkeypatch.delenv("NO_PROXY", raising=False)
        monkeypatch.delenv("no_proxy", raising=False)
        cfg = Config(oracle_url=f"http://127.0.0.1:{srv.server_address[1]}", oracle_timeout=2.0)
        assert read_oracle_lane(cfg) == {"reachable": True, "busy": True, "holder": "ComfyUI"}
    finally:
        srv.shutdown()
        srv.server_close()
