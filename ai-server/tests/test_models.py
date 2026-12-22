"""モデルの登録簿・一覧・取り込み。偽の取得元（取得の関数そのものを偽物に・127.0.0.1 の偽サーバ）で、本物の URL へは出ない。"""
import errno
import hashlib
import http.server
import io
import re
import threading
import time

import pytest
from fastapi.testclient import TestClient

from assetmaker_ai.app import create_app
from assetmaker_ai.config import Config
from assetmaker_ai.errors import ApiError
from assetmaker_ai.gpu import GpuProbe
from assetmaker_ai.models import REGISTRY, FetchPolicy, ModelFile, ModelSpec, ModelStore, UrllibFetcher
from assetmaker_ai.segment import SegmentRunner

SMI = {"present": False, "name": None, "total_mb": 0, "free_mb": 0}
LANE = {"reachable": True, "busy": False, "holder": None}
BLOBS = {
    "vision_encoder.onnx": b"E" * 1000,
    "vision_encoder.onnx_data": bytes(range(256)) * 40,
    "prompt_encoder_mask_decoder.onnx": b"D" * 700,
    "prompt_encoder_mask_decoder.onnx_data": b"d" * 2500,
}


def sha(b: bytes) -> str:
    return hashlib.sha256(b).hexdigest()


def make_spec(model_id="sam2.1-hiera-small", base="https://huggingface.co/x/resolve/abc/onnx/", blobs=None):
    blobs = blobs or BLOBS
    return ModelSpec(model_id, "SAM 2.1 Small", "segment", "Apache-2.0", "https://huggingface.co/x",
                     tuple(ModelFile(n, len(b), sha(b), base + n) for n, b in blobs.items()))


class FakeResp:
    def __init__(self, data: bytes, headers=None, chunk=700, gate=None, fail_after=None):
        self._b = io.BytesIO(data)
        self.headers = headers if headers is not None else {"Content-Length": str(len(data))}
        self.chunk, self.gate, self.fail_after, self.sent = chunk, gate, fail_after, 0
        self.closed = False

    def read(self, n=-1):
        if self.gate is not None:
            self.gate.wait(10)
        if self.fail_after is not None and self.sent >= self.fail_after:
            raise OSError("接続が切れた")
        d = self._b.read(min(n, self.chunk) if n > 0 else self.chunk)
        self.sent += len(d)
        return d

    def close(self):
        self.closed = True


class FakeFetcher:
    def __init__(self, blobs=None, **kw):
        self.blobs = blobs or BLOBS
        self.kw = kw
        self.urls = []
        self.override = {}

    def open(self, url):
        self.urls.append(url)
        name = url.rsplit("/", 1)[1]
        if isinstance(self.override.get(name), Exception):
            raise self.override[name]
        if name in self.override:
            return self.override[name]
        return FakeResp(self.blobs[name], **self.kw)


class Env:
    def __init__(self, tmp_path, fetcher=None, specs=None, **store_kw):
        self.cfg = Config(work_dir=str(tmp_path / "work"), models_dir=str(tmp_path / "models"), oracle_check=False)
        self.specs = specs or {"sam2.1-hiera-small": make_spec(), "sam2.1-hiera-tiny": make_spec("sam2.1-hiera-tiny")}
        self.fetcher = FakeFetcher() if fetcher is None else (None if fetcher == "urllib" else fetcher)   # "urllib" = 本物の取得の関数
        self.store = ModelStore(self.cfg, self.specs, fetcher=self.fetcher, **store_kw)
        self.runner = SegmentRunner(self.cfg, self.store, session_factory=lambda p, n: None)
        app = create_app(self.cfg, GpuProbe(self.cfg, smi=lambda: dict(SMI), lane=lambda: dict(LANE)), segment_runner=self.runner)
        self.client = TestClient(app, base_url="http://127.0.0.1:5181")
        self.dir = self.cfg.models_path / "sam2.1-hiera-small"

    def install(self, mid="sam2.1-hiera-small"):
        r = self.client.post(f"/api/models/{mid}/install")
        assert r.status_code == 202, r.text
        return r.json()["job_id"]

    def finish(self, jid, timeout=30):
        end = time.monotonic() + timeout
        while time.monotonic() < end:
            j = self.client.get(f"/api/jobs/{jid}?wait=2").json()
            if j["state"] in ("done", "error", "canceled"):
                return j
        raise AssertionError("終わらない")


@pytest.fixture
def env(tmp_path):
    e = Env(tmp_path)
    with e.client:
        yield e


# ---- 登録簿 ----------------------------------------------------------------------------
def test_registry_values_pinned_and_safe():
    s, t = REGISTRY["sam2.1-hiera-small"], REGISTRY["sam2.1-hiera-tiny"]
    assert s.bytes == 184_115_050 and t.bytes == 155_610_424
    assert [f.name for f in s.files] == ["vision_encoder.onnx", "vision_encoder.onnx_data",
                                         "prompt_encoder_mask_decoder.onnx", "prompt_encoder_mask_decoder.onnx_data"]
    pol = FetchPolicy()
    for spec in (s, t):
        assert spec.purpose == "segment" and spec.license == "Apache-2.0"
        for f in spec.files:
            assert re.fullmatch(r"[0-9a-f]{64}", f.sha256)
            assert re.fullmatch(r"https://huggingface\.co/onnx-community/sam2\.1-hiera-(small|tiny)-ONNX/resolve/[0-9a-f]{40}/onnx/[a-z_.]+",
                                f.url), f.url            # main ではなくコミットに固定
            pol.check(f.url)
    assert s.files[1].bytes == 162_476_288 and s.files[1].sha256.startswith("260fd1f0")


def test_unsafe_registry_names_are_refused():
    with pytest.raises(ValueError):
        ModelSpec("../x", "t", "segment", "MIT", "s", ())
    with pytest.raises(ValueError):
        ModelSpec("ok", "t", "segment", "MIT", "s", (ModelFile("a/b.onnx", 1, "0" * 64, "https://huggingface.co/x"),))


# ---- 取得先の方針 ------------------------------------------------------------------------
@pytest.mark.parametrize("url", [
    "https://huggingface.co/a/b", "https://cdn-lfs.hf.co/x", "https://cas-bridge.xethub.hf.co/y?sig=1",
    "https://cdn-lfs-us-1.huggingface.co/z", "https://HuggingFace.co/a"])
def test_policy_allows(url):
    assert FetchPolicy().check(url) == url


@pytest.mark.parametrize("url", [
    "http://huggingface.co/a", "ftp://huggingface.co/a", "https://evilhuggingface.co/a", "https://huggingface.co.evil.com/a",
    "https://hf.co.evil.com/x", "https://evil-hf.co/x", "https://hf.co/x", "https://user@huggingface.co/a",
    "https://huggingface.co:8443/a", "https://huggingface.co@evil.com/a", "https://127.0.0.1/a", "https://example.com/a",
    "file:///etc/passwd", "https://huggingface.co./a", "//huggingface.co/a", ""])
def test_policy_refuses(url):
    with pytest.raises(ApiError) as e:
        FetchPolicy().check(url)
    assert e.value.code == "download_failed"


# ---- 一覧 ------------------------------------------------------------------------------
def test_models_list_shape_and_active(env):
    r = env.client.get("/api/models")
    assert r.status_code == 200
    ms = r.json()["models"]
    assert [m["id"] for m in ms] == ["sam2.1-hiera-small", "sam2.1-hiera-tiny"]
    m = ms[0]
    assert set(m) == {"id", "title", "purpose", "license", "source", "bytes", "installed", "active", "files"}
    assert m["purpose"] == "segment" and m["installed"] is False and m["active"] is True and ms[1]["active"] is False
    assert m["bytes"] == sum(len(b) for b in BLOBS.values())
    assert m["files"][0] == {"name": "vision_encoder.onnx", "bytes": 1000, "present": False}


def test_models_list_partial_and_complete(env):
    env.dir.mkdir(parents=True)
    (env.dir / "vision_encoder.onnx").write_bytes(BLOBS["vision_encoder.onnx"])
    (env.dir / "vision_encoder.onnx_data").write_bytes(b"short")                     # 大きさが違う
    m = env.client.get("/api/models").json()["models"][0]
    assert m["installed"] is False and [f["present"] for f in m["files"]] == [True, False, False, False]
    for n, b in BLOBS.items():
        (env.dir / n).write_bytes(b)
    assert env.client.get("/api/models").json()["models"][0]["installed"] is True


# ---- 取り込み --------------------------------------------------------------------------
def test_install_ok_progress_and_usable_without_restart(env):
    assert env.client.get("/api/health").json()["segment"]["reason"] == "model_missing"
    r = env.client.post("/api/models/sam2.1-hiera-small/install")
    assert r.status_code == 202 and set(r.json()) == {"job_id", "state"}
    j = env.finish(r.json()["job_id"])
    assert j["state"] == "done" and j["progress"] == 1.0 and j["error"] is None
    total = sum(len(b) for b in BLOBS.values())
    assert j["text"] == f"{total // 1_000_000} / {total // 1_000_000} MB" and j["engine"] == "download"
    for n, b in BLOBS.items():
        assert (env.dir / n).read_bytes() == b
    assert not list(env.dir.glob("*.part"))
    assert env.client.get(f"/api/jobs/{j['job_id']}/result").json() == {"id": "sam2.1-hiera-small", "installed": True}
    assert env.client.get("/api/models").json()["models"][0]["installed"] is True
    assert env.client.get("/api/health").json()["segment"] == {
        "available": True, "engine": "sam2.1", "device": "cpu", "model": "sam2.1-hiera-small", "reason": None}
    assert [u.rsplit("/", 1)[1] for u in env.fetcher.urls] == list(BLOBS)             # 登録簿の URL だけ


def test_install_reports_progress_in_steps(tmp_path):
    gate = threading.Event()
    e = Env(tmp_path, FakeFetcher(chunk=100, gate=gate))
    with e.client:
        jid = e.install()
        time.sleep(0.3)
        mid = e.client.get(f"/api/jobs/{jid}").json()
        assert mid["state"] == "running" and mid["stage"] == "downloading" and mid["progress"] == 0 and mid["text"].endswith(" MB")
        gate.set()
        seen = []
        end = time.monotonic() + 30
        while time.monotonic() < end:
            j = e.client.get(f"/api/jobs/{jid}?wait=1").json()
            seen.append(j["progress"])
            if j["state"] != "running":
                break
        assert j["state"] == "done" and seen == sorted(seen)


def test_install_already_complete_does_not_fetch(env):
    env.dir.mkdir(parents=True)
    for n, b in BLOBS.items():
        (env.dir / n).write_bytes(b)
    j = env.finish(env.install())
    assert j["state"] == "done" and env.fetcher.urls == []


def test_install_replaces_wrong_content_of_right_size(env):
    env.dir.mkdir(parents=True)
    for n, b in BLOBS.items():
        (env.dir / n).write_bytes(b)
    (env.dir / "vision_encoder.onnx").write_bytes(b"X" * 1000)                       # 大きさは同じ・中身が違う
    j = env.finish(env.install())
    assert j["state"] == "done" and len(env.fetcher.urls) == 1
    assert (env.dir / "vision_encoder.onnx").read_bytes() == BLOBS["vision_encoder.onnx"]


def test_install_checksum_mismatch_removes_part_and_file(env):
    env.fetcher.override["vision_encoder.onnx_data"] = FakeResp(b"Z" * len(BLOBS["vision_encoder.onnx_data"]))
    j = env.finish(env.install())
    assert j["state"] == "error" and j["error"]["code"] == "checksum_mismatch" and "照合" in j["error"]["message"]
    assert not (env.dir / "vision_encoder.onnx_data").exists() and not list(env.dir.glob("*.part"))
    assert env.client.get("/api/models").json()["models"][0]["installed"] is False
    assert env.client.get(f"/api/jobs/{j['job_id']}/result").status_code == 409


@pytest.mark.parametrize("data,headers", [
    (b"E" * 5000, None),                                                              # 想定より大きく届く（長さの申告なし）
    (b"E" * 5000, {"Content-Length": "5000"}),                                       # 申告からして大きい
    (b"E" * 400, {"Content-Length": "400"}),                                         # 途中で終わる
])
def test_install_size_violations_are_download_failed(env, data, headers):
    env.fetcher.override["vision_encoder.onnx"] = FakeResp(data, headers={} if headers is None else headers)
    j = env.finish(env.install())
    assert j["state"] == "error" and j["error"]["code"] == "download_failed"
    assert not list(env.dir.glob("*.part")) and not (env.dir / "vision_encoder.onnx").exists()


def test_install_stops_reading_at_expected_size(env):
    resp = FakeResp(b"E" * 10_000_000, headers={}, chunk=1 << 20)
    env.fetcher.override["vision_encoder.onnx"] = resp
    j = env.finish(env.install())
    assert j["error"]["code"] == "download_failed" and resp.sent <= 1 << 20 and resp.closed   # 登録簿の大きさを超えたら止める


def test_install_connection_drop_and_fetch_errors(env):
    env.fetcher.override["vision_encoder.onnx"] = FakeResp(BLOBS["vision_encoder.onnx"], fail_after=300, chunk=100)
    j = env.finish(env.install())
    assert j["error"]["code"] == "download_failed" and "途中で切れ" in j["error"]["message"]
    assert not list(env.dir.glob("*.part"))
    env.fetcher.override["vision_encoder.onnx"] = OSError("name resolution")
    assert env.finish(env.install())["error"]["code"] == "download_failed"


def test_install_disk_full_variants(tmp_path):
    e = Env(tmp_path, disk_free=lambda p: 1000)                                      # 空き 1KB: 余白 64MB に足りない
    with e.client:
        j = e.finish(e.install())
        assert j["state"] == "error" and j["error"]["code"] == "disk_full" and e.fetcher.urls == []
    e2 = Env(tmp_path / "b")
    with e2.client:
        e2.fetcher.override["vision_encoder.onnx_data"] = OSError(errno.ENOSPC, "No space left on device")
        j = e2.finish(e2.install())
        assert j["error"]["code"] == "disk_full" and not list(e2.dir.glob("*.part"))


def test_install_unknown_id_is_404_and_ids_never_reach_the_filesystem(env):
    for mid in ("nope", "..", "sam2.1-hiera-small%2F..", "%2e%2e%2fetc", "SAM2.1-HIERA-SMALL", "x" * 500):
        r = env.client.post(f"/api/models/{mid}/install")
        assert r.status_code == 404 and r.json()["error"]["code"] == "not_found", mid
    assert env.fetcher.urls == [] and not env.cfg.models_path.exists()
    # URL・パスをリクエストから受け取らない（ボディの url は無視される）
    jid = env.client.post("/api/models/sam2.1-hiera-small/install", json={"url": "https://evil.example/x"}).json()["job_id"]
    env.finish(jid)
    assert all(u.startswith("https://huggingface.co/x/resolve/abc/onnx/") for u in env.fetcher.urls)


def test_install_inside_host_and_origin_guard(env):
    r = env.client.post("/api/models/sam2.1-hiera-small/install", headers={"Origin": "http://evil.example"})
    assert r.status_code == 403 and r.json()["error"]["code"] == "forbidden_origin"
    r = env.client.post("/api/models/sam2.1-hiera-small/install", headers={"Host": "evil.example"})
    assert r.status_code == 403
    assert env.client.get("/api/models", headers={"Origin": "http://evil.example"}).status_code == 403
    assert env.fetcher.urls == []
    r = env.client.post("/api/models/sam2.1-hiera-small/install", headers={"Origin": "http://127.0.0.1:5180"})
    assert r.status_code == 202 and r.headers["access-control-allow-origin"] == "http://127.0.0.1:5180"
    env.finish(r.json()["job_id"])


def test_install_one_at_a_time_and_same_model_shares_the_job(tmp_path):
    gate = threading.Event()
    e = Env(tmp_path, FakeFetcher(gate=gate))
    with e.client:
        a = e.install("sam2.1-hiera-small")
        assert e.install("sam2.1-hiera-small") == a                                  # 同じモデルなら今の job
        r = e.client.post("/api/models/sam2.1-hiera-tiny/install")
        assert r.status_code == 409 and r.json()["error"]["code"] == "install_busy"
        gate.set()
        assert e.finish(a)["state"] == "done"
        assert e.finish(e.install("sam2.1-hiera-tiny"))["state"] == "done"


def test_install_does_not_block_the_restore_lane(tmp_path):
    gate = threading.Event()
    e = Env(tmp_path, FakeFetcher(gate=gate))
    with e.client:
        e.install()
        assert e.client.get("/api/health").json()["queue"] == {"running": 0, "queued": 0}
        gate.set()


def test_install_cancel_removes_part(tmp_path):
    gate = threading.Event()
    e = Env(tmp_path, FakeFetcher(chunk=100, gate=gate))
    with e.client:
        jid = e.install()
        time.sleep(0.3)
        assert e.client.delete(f"/api/jobs/{jid}").json() == {"ok": True}
        gate.set()
        for _ in range(50):
            if not list(e.dir.glob("*.part")):
                break
            time.sleep(0.1)
        assert not list(e.dir.glob("*.part"))
        assert not any((e.dir / n).exists() for n in BLOBS)
        # 中止のあと、もう一度入れられる
        e.fetcher.kw["gate"] = None
        for _ in range(100):                                                         # 古いスレッドが終わるまでは 409
            r = e.client.post("/api/models/sam2.1-hiera-small/install")
            if r.status_code == 202:
                break
            assert r.status_code == 409 and r.json()["error"]["code"] == "install_busy"
            time.sleep(0.05)
        assert e.finish(r.json()["job_id"])["state"] == "done"


# ---- 本物の取得の関数（urllib）を 127.0.0.1 の偽サーバで ----------------------------------------
class _Handler(http.server.BaseHTTPRequestHandler):
    files: dict = {}
    redirects: dict = {}

    def log_message(self, *a):
        pass

    def do_GET(self):
        if self.path in self.redirects:
            self.send_response(302)
            self.send_header("Location", self.redirects[self.path])
            self.end_headers()
            return
        data = self.files.get(self.path)
        if data is None:
            self.send_response(404)
            self.end_headers()
            return
        self.send_response(200)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)


@pytest.fixture
def server():
    srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), type("H", (_Handler,), {"files": {}, "redirects": {}}))
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    yield srv, f"http://127.0.0.1:{srv.server_address[1]}"
    srv.shutdown()
    srv.server_close()


def test_urllib_fetcher_follows_allowed_redirect_and_refuses_others(server):
    srv, base = server
    h = srv.RequestHandlerClass
    h.files["/blob"] = b"hello"
    h.redirects["/ok"] = base + "/blob"                                              # 同じホストへ（許す）
    h.redirects["/evil"] = base.replace("127.0.0.1", "localhost") + "/blob"          # 許さないホストへ
    h.redirects["/https"] = "https://huggingface.co/x"                               # 方針が http のとき https は…（ホスト違い）
    pol = FetchPolicy(("127.0.0.1",), https_only=False)
    f = UrllibFetcher(pol, timeout=5)
    r = f.open(base + "/ok")
    assert r.read() == b"hello"
    r.close()
    with pytest.raises(ApiError) as e:
        f.open(base + "/evil")
    assert e.value.code == "download_failed" and "localhost" in e.value.message
    with pytest.raises(ApiError):
        f.open(base + "/https")
    with pytest.raises(ApiError):
        f.open("http://localhost:1/x")                                              # 最初の URL にも同じ検査
    # 既定の方針（https だけ・HF のホストだけ）では 127.0.0.1 の http は最初から使えない
    with pytest.raises(ApiError):
        UrllibFetcher(FetchPolicy()).open(base + "/blob")


def test_install_end_to_end_with_urllib_against_local_server(tmp_path, server):
    srv, base = server
    h = srv.RequestHandlerClass
    for n, b in BLOBS.items():
        h.files["/real/" + n] = b
    h.redirects["/redir/vision_encoder.onnx"] = base + "/real/vision_encoder.onnx"
    spec = make_spec(base=base + "/real/")
    files = list(spec.files)
    files[0] = ModelFile(files[0].name, files[0].bytes, files[0].sha256, base + "/redir/vision_encoder.onnx")
    spec = ModelSpec(spec.id, spec.title, spec.purpose, spec.license, spec.source, tuple(files))
    e = Env(tmp_path, specs={spec.id: spec}, fetcher="urllib", policy=FetchPolicy(("127.0.0.1",), https_only=False))
    with e.client:
        j = e.finish(e.install(spec.id))
        assert j["state"] == "done", j
        for n, b in BLOBS.items():
            assert (e.dir / n).read_bytes() == b
    # 許さないホストへの回し先は、取り込み全体が download_failed で止まり、何も残らない
    h.redirects["/redir/vision_encoder.onnx"] = base.replace("127.0.0.1", "localhost") + "/real/vision_encoder.onnx"
    e2 = Env(tmp_path / "2", specs={spec.id: spec}, fetcher="urllib", policy=FetchPolicy(("127.0.0.1",), https_only=False))
    with e2.client:
        j = e2.finish(e2.install(spec.id))
        assert j["state"] == "error" and j["error"]["code"] == "download_failed"
        assert not any(e2.dir.glob("*"))


# ---- レビュー指摘の追加分 ------------------------------------------------------------------
def test_policy_review_cases():
    p = FetchPolicy()
    for bad in ("https://evilhf.co/a", "https://hf.co.evil.com/a", "https://evil.com\\.hf.co/a", "https://huggingface.co./a",
                "https://evil.com\\huggingface.co/a", "https://hf.co./a"):
        with pytest.raises(ApiError):
            p.check(bad)
    for ok in ("https://cdn-lfs.hf.co/a", "https://CDN-LFS.HF.CO/a", "https://HUGGINGFACE.CO/a"):
        assert p.check(ok) == ok
    assert not p.host_ok("evil.com\\.hf.co")


def test_install_part_names_carry_job_id(tmp_path):
    gate = threading.Event()
    e = Env(tmp_path, FakeFetcher(chunk=100, gate=gate))
    with e.client:
        jid = e.install()
        time.sleep(0.3)
        parts = [p.name for p in e.dir.glob("*.part")]
        gate.set()
        e.finish(jid)
        assert parts and all(jid[:12] in n and n.startswith("vision_encoder.onnx.") for n in parts)
        assert not list(e.dir.glob("*.part"))


def test_reinstall_after_cancel_waits_for_old_thread(tmp_path):
    gate = threading.Event()
    e = Env(tmp_path, FakeFetcher(chunk=100, gate=gate))
    with e.client:
        jid = e.install()
        time.sleep(0.3)
        e.client.delete(f"/api/jobs/{jid}")
        r = e.client.post("/api/models/sam2.1-hiera-small/install")
        assert r.status_code == 409 and r.json()["error"]["code"] == "install_busy"        # 古いスレッドが生きている
        gate.set()
        for _ in range(200):
            r = e.client.post("/api/models/sam2.1-hiera-small/install")
            if r.status_code == 202:
                break
            time.sleep(0.05)
        assert r.status_code == 202
        assert e.finish(r.json()["job_id"])["state"] == "done"
        assert not list(e.dir.glob("*.part"))
        assert all((e.dir / n).read_bytes() == b for n, b in BLOBS.items())


def test_stale_parts_are_swept_at_startup_and_install(tmp_path):
    e = Env(tmp_path)
    d = e.dir
    d.mkdir(parents=True)
    stale = [d / "vision_encoder.onnx.part", d / "vision_encoder.onnx_data.deadbeef.part"]
    keep = [d / "other.part", d / "notes.txt"]
    for p in stale + keep:
        p.write_bytes(b"x")
    with e.client:                                                       # 起動で掃除
        assert not any(p.exists() for p in stale) and all(p.exists() for p in keep)
        (d / "prompt_encoder_mask_decoder.onnx.old.part").write_bytes(b"x")
        assert e.finish(e.install())["state"] == "done"                  # 取り込みの開始でも掃除
        assert not list(d.glob("*.part")) or [p.name for p in d.glob("*.part")] == ["other.part"]
        assert all(p.exists() for p in keep)


def test_sweep_keeps_parts_of_another_live_server(tmp_path):
    """別の AI サーバ（生きているプロセス）が取り込み中の .part は消さない。持ち主が居なければ消す。"""
    import subprocess
    import sys
    e = Env(tmp_path)
    e.dir.mkdir(parents=True)
    p = subprocess.Popen([sys.executable, "-c", "import sys; sys.stdin.read()"], stdin=subprocess.PIPE)
    part = e.dir / f"vision_encoder.onnx.{p.pid:08x}{'a' * 8}.part"
    part.write_bytes(b"x")
    try:
        with e.client:
            assert part.exists()
    finally:
        p.communicate()
    with e.client:
        assert not part.exists()
