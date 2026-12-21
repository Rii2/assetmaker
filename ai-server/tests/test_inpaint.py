"""隠れた所の描き足し（inpaint.py）。偽のセッションで、タイル・マスクの外を変えないこと・入出力の値の範囲を確かめる。"""
import numpy as np
import pytest
from PIL import Image

from assetmaker_ai.config import Config
from assetmaker_ai.errors import ApiError
from assetmaker_ai.inpaint import (LONG_MAX, TILE, InpaintRunner, crop_box, inpaint_status, mask_box, tile_starts)
from assetmaker_ai.models import REGISTRY, FetchPolicy, ModelStore


class FakeSession:
    """塗る所（mask = 1）を決まった色にする偽物。入力の形・値の範囲・塗る所が 0 になっているかを控える。"""

    def __init__(self, scale255=False, fixed=None):
        self.calls = []
        self.scale255 = scale255
        self.fixed = fixed

    class _A:
        def __init__(self, name, shape):
            self.name, self.shape = name, shape

    def get_inputs(self):
        hw = list(self.fixed) if self.fixed else ["h", "w"]
        return [self._A("image", [1, 3, *hw]), self._A("mask", [1, 1, *hw])]

    def run(self, _outputs, feed):
        x, m = feed["image"], feed["mask"]
        self.calls.append({"shape": x.shape, "min": float(x.min()), "max": float(x.max()),
                           "masked_zero": bool((x * m).max() == 0), "mask_vals": sorted(set(np.unique(m).tolist()))})
        out = x.copy()
        color = np.array([0.2, 0.6, 0.9], dtype=np.float32)[:, None, None]
        out[0] = np.where(m[0] > 0, color, x[0])
        return [out * 255.0 if self.scale255 else out]


def _store(tmp_path, installed=True):
    cfg = Config(models_dir=str(tmp_path / "models"))
    store = ModelStore(cfg)
    spec = REGISTRY["lama-manga"]
    if installed:
        d = store.model_dir(spec)
        d.mkdir(parents=True)
        for f in spec.files:
            with open(d / f.name, "wb") as fp:
                fp.truncate(f.bytes)       # 大きさだけ合わせる（installed の判定は大きさ）
    return cfg, store


def test_registry_entry_pinned():
    s = REGISTRY["lama-manga"]
    assert s.purpose == "inpaint" and s.bytes == 207_482_644
    assert s.files[0].url == ("https://huggingface.co/mayocream/lama-manga-onnx/resolve/"
                              "d306b6b639576677fef3239261a4a145c21efecf/lama-manga.onnx")
    assert s.files[0].sha256 == "4512adab295ee5a5e02ccd1bdf8d45dccbac88309d9cff1532ffd5de876f02a4"
    FetchPolicy().check(s.files[0].url)


def test_status_reasons(tmp_path):
    cfg, store = _store(tmp_path, installed=False)
    ok, reason = inpaint_status(cfg, store)
    assert not ok and reason in ("model_missing", "onnxruntime_missing")
    cfg.inpaint_model = "sam2.1-hiera-small"        # 用途の違うモデルは使わない
    ok, reason = inpaint_status(cfg, store)
    assert not ok and reason in ("unknown_model", "onnxruntime_missing")


def test_listing_marks_active_per_purpose(tmp_path):
    cfg, store = _store(tmp_path)
    rows = {r["id"]: r for r in store.listing()}
    assert rows["lama-manga"]["active"] is True and rows["lama-manga"]["installed"] is True
    assert rows["sam2.1-hiera-small"]["active"] is True and rows["sam2.1-hiera-tiny"]["active"] is False


def test_tile_starts_cover_and_end_aligned():
    assert tile_starts(300) == [0]
    s = tile_starts(1200)
    assert s[0] == 0 and s[-1] == 1200 - TILE
    assert all(b - a <= TILE - 128 for a, b in zip(s, s[1:]))


def test_mask_box_and_crop():
    m = np.zeros((100, 200), bool)
    assert mask_box(m) is None
    m[10:20, 50:60] = True
    assert mask_box(m) == (50, 10, 60, 20)
    assert crop_box((50, 10, 60, 20), 200, 100) == (18, 0, 92, 52)


def _runner(tmp_path, sess):
    cfg, store = _store(tmp_path)
    r = InpaintRunner(cfg, store, session_factory=lambda _p: sess)
    r.require = lambda: None          # onnxruntime が無い機械でも回す
    return r


@pytest.mark.parametrize("w,h", [(64, 48), (1300, 700)])
def test_fills_only_mask_and_keeps_outside(tmp_path, w, h):
    sess = FakeSession()
    r = _runner(tmp_path, sess)
    rng = np.random.default_rng(1)
    src = rng.integers(0, 255, (h, w, 4), dtype=np.uint8)
    src[..., 3] = 255
    src[: h // 3, : w // 3, 3] = 0            # 透明な所もある
    m = np.zeros((h, w), np.uint8)
    m[h // 4: h // 2, w // 4: w // 2] = 255
    out = np.asarray(r.inpaint(Image.fromarray(src, "RGBA"), Image.fromarray(m, "L")))
    inside = m > 0
    assert (out[~inside] == src[~inside]).all()                       # 見えている所は 1 画素も変えない
    assert (out[inside][:, 3] == 255).all()
    assert np.abs(out[inside][:, :3].astype(int) - [51, 153, 230]).max() <= 1
    for c in sess.calls:
        assert c["shape"][2] >= TILE and c["shape"][3] >= TILE           # 512 角に満たない分は埋めて渡す
        assert 0.0 <= c["min"] and c["max"] <= 1.0 and c["masked_zero"]
        assert set(c["mask_vals"]) <= {0.0, 1.0}


def test_output_in_0_255_is_scaled(tmp_path):
    sess = FakeSession(scale255=True)
    r = _runner(tmp_path, sess)
    m = np.zeros((40, 40), np.uint8)
    m[5:10, 5:10] = 255
    out = np.asarray(r.inpaint(Image.new("RGB", (40, 40), (0, 0, 0)), Image.fromarray(m, "L")))
    assert np.abs(out[7, 7, :3].astype(int) - [51, 153, 230]).max() <= 1


def test_skips_tiles_without_mask_and_shrinks_huge_crop(tmp_path):
    sess = FakeSession()
    r = _runner(tmp_path, sess)
    w, h = 3000, 600
    m = np.zeros((h, w), np.uint8)
    m[100:110, 100:110] = 255
    r.inpaint(Image.new("RGB", (w, h), (9, 9, 9)), Image.fromarray(m, "L"))
    assert len(sess.calls) == 1                     # 小さいマスクはタイル 1 枚だけ
    sess.calls.clear()
    m[:] = 0
    m[10:590, 10:2990] = 255                        # 長辺が LONG_MAX を超える → 縮めて回す
    out = np.asarray(r.inpaint(Image.new("RGB", (w, h), (9, 9, 9)), Image.fromarray(m, "L")))
    assert all(c["shape"][3] <= max(TILE, LONG_MAX) for c in sess.calls)
    assert (out[0, 0, :3] == 9).all() and out[300, 1500, 3] == 255


def test_fixed_size_model_and_size_mismatch(tmp_path):
    sess = FakeSession(fixed=(512, 512))
    r = _runner(tmp_path, sess)
    m = np.zeros((30, 30), np.uint8)
    m[1:3, 1:3] = 255
    r.inpaint(Image.new("RGB", (30, 30)), Image.fromarray(m, "L"))
    assert sess.calls[0]["shape"][2:] == (512, 512)
    with pytest.raises(ApiError):
        r.inpaint(Image.new("RGB", (30, 30)), Image.new("L", (31, 30)))


def test_empty_mask_returns_input_without_running(tmp_path):
    sess = FakeSession()
    r = _runner(tmp_path, sess)
    out = r.inpaint(Image.new("RGB", (20, 20), (1, 2, 3)), Image.new("L", (20, 20), 0))
    assert out.getpixel((0, 0)) == (1, 2, 3, 255) and sess.calls == []


def test_cancel_returns_none(tmp_path):
    sess = FakeSession()
    r = _runner(tmp_path, sess)
    m = Image.new("L", (20, 20), 255)
    assert r.inpaint(Image.new("RGB", (20, 20)), m, canceled=lambda: True) is None
