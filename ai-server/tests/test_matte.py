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


def test_matte_uses_letterboxed_1024_input_divided_by_255(matte_env):
    c, _, _ = matte_env
    j = finish(c, run_matte(c, png(50, 70)).json()["job_id"])     # 縦長
    assert j["state"] == "done"
    shape, dtype, lo, hi = FakeSession.calls[-1]
    assert shape == (1, 3, 1024, 1024) and dtype == np.float32
    # 255 で割るだけ（平均は引かない）: 絵の部分の最大は 200/255。余白は 0 のまま
    assert hi == pytest.approx(200 / 255, abs=1e-3)
    assert lo == 0.0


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


def test_preprocess_letterbox_box_and_padding():
    x, box = preprocess(Image.new("RGB", (50, 100), (255, 255, 255)))       # 縦長: 高さ 1024・幅 512・左右に 256 ずつ余白
    assert x.shape == (1, 3, 1024, 1024) and box == (0, 256, 1024, 512)
    assert x[0, 0, 500, 100] == 0.0 and x[0, 0, 500, 900] == 0.0            # 余白は 0
    assert x[0, 0, 500, 512] == pytest.approx(1.0, abs=1e-4)                # 平均は引かない
    x, box = preprocess(Image.new("RGB", (100, 50), (255, 255, 255)))       # 横長
    assert box == (256, 0, 512, 1024) and x[0, 1, 100, 500] == 0.0
    x, box = preprocess(Image.new("RGB", (7, 7), (0, 0, 0)))                # 正方形: 余白なし
    assert box == (0, 0, 1024, 1024)


def test_postprocess_uses_raw_output_clipped_and_cropped():
    out = np.full((1, 1, 1024, 1024), 0.3, dtype=np.float32)
    out[0, 0, :, :256] = 5.0                                               # 余白側（切り捨てられる）
    flat = postprocess(out, (9, 4), (0, 256, 1024, 512))
    assert flat.size == (9, 4) and flat.mode == "L"
    assert np.asarray(flat).min() == np.asarray(flat).max() in (76, 77)          # 0.3 × 255 をそのまま（最小最大で引き伸ばさない）
    hi = postprocess(np.full((1, 1, 1024, 1024), 3.0, dtype=np.float32), (4, 4), (0, 0, 1024, 1024))
    lo = postprocess(np.full((1, 1, 1024, 1024), -2.0, dtype=np.float32), (4, 4), (0, 0, 1024, 1024))
    assert np.asarray(hi).min() == 255 and np.asarray(lo).max() == 0       # 0..1 を外れたら切り詰める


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


def _png16(arr: np.ndarray, color_type: int) -> bytes:
    """Pillow で書けない 16bit の RGB(2)／RGBA(6)／グレー(0) の PNG を手で作る。"""
    import struct
    import zlib
    h, w = arr.shape[:2]
    raw = b"".join(b"\x00" + arr[y].astype(">u2").tobytes() for y in range(h))

    def chunk(t: bytes, d: bytes) -> bytes:
        c = struct.pack(">I", len(d)) + t + d
        return c + struct.pack(">I", zlib.crc32(t + d))
    return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 16, color_type, 0, 0, 0))
            + chunk(b"IDAT", zlib.compress(raw)) + chunk(b"IEND", b""))


def test_16bit_gray_input_equals_8bit(matte_env):
    from assetmaker_ai.jobs import open_matte_input
    _, cfg, _ = matte_env
    rng = np.random.default_rng(3)
    v8 = rng.integers(0, 256, (24, 40), dtype=np.uint8)
    b8, b16 = io.BytesIO(), io.BytesIO()
    Image.fromarray(v8, "L").save(b8, "PNG")
    Image.fromarray(v8.astype(np.uint16) * 257).save(b16, "PNG")
    im16 = Image.open(io.BytesIO(b16.getvalue()))
    assert im16.mode.startswith("I")
    a, b = open_matte_input(cfg, b8.getvalue()), open_matte_input(cfg, b16.getvalue())
    assert a.mode == b.mode == "RGB" and np.array_equal(np.asarray(a), np.asarray(b))
    assert np.array_equal(preprocess(a)[0], preprocess(b)[0])       # 前処理の結果も同じ
    white = io.BytesIO()
    Image.fromarray(np.full((8, 8), 65535, np.uint16)).save(white, "PNG")
    assert np.asarray(open_matte_input(cfg, white.getvalue())).min() == 255
    dark = io.BytesIO()
    Image.fromarray(np.full((8, 8), 257 * 40, np.uint16)).save(dark, "PNG")
    assert np.asarray(open_matte_input(cfg, dark.getvalue())).max() == 40     # 頭打ちで 255 にならない


def test_to_8bit_other_modes():
    from assetmaker_ai.matte import to_8bit
    for mode in ("I;16", "I;16B", "I;16L"):
        a = Image.new(mode, (2, 2), 257 * 10)
        assert np.asarray(to_8bit(a)).max() == 10, mode
    assert np.asarray(to_8bit(Image.new("I", (2, 2), 257 * 30))).max() == 30
    assert np.asarray(to_8bit(Image.new("I", (2, 2), 77))).max() == 77              # 8bit 範囲の I はそのまま
    assert np.asarray(to_8bit(Image.new("F", (2, 2), 0.5))).max() == 128            # 0..1 の F
    rgb = Image.new("RGB", (2, 2))
    assert to_8bit(rgb) is rgb


def test_16bit_rgb_and_rgba_png_have_no_clipping(matte_env):
    from assetmaker_ai.jobs import open_matte_input
    _, cfg, _ = matte_env
    base = np.zeros((6, 6, 4), np.uint16)
    base[..., 0], base[..., 1], base[..., 2], base[..., 3] = 257 * 200, 257 * 100, 257 * 50, 65535
    rgb = open_matte_input(cfg, _png16(base[..., :3], 2))
    assert rgb.mode == "RGB" and rgb.getpixel((0, 0)) == (200, 100, 50)
    rgba = open_matte_input(cfg, _png16(base, 6))
    assert rgba.mode == "RGBA" and rgba.getpixel((0, 0)) == (200, 100, 50, 255)
    g = open_matte_input(cfg, _png16(base[..., 0], 0))
    assert g.mode == "RGB" and g.getpixel((0, 0)) == (200, 200, 200)
