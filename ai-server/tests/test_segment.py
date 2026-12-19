"""切り出し（/api/segment/*）。偽のセッションで、形・座標の変換・候補の選び方・LRU・期限・中止・名前の対応表を確かめる。"""
import io
import json
import threading
import time

import numpy as np
import pytest
from fastapi.testclient import TestClient
from PIL import Image

from assetmaker_ai import segment as segment_mod
from assetmaker_ai.app import create_app
from assetmaker_ai.config import Config
from assetmaker_ai.gpu import GpuProbe
from assetmaker_ai.models import ModelFile, ModelSpec, ModelStore
from assetmaker_ai.segment import SegmentRunner

SMI = {"present": False, "name": None, "total_mb": 0, "free_mb": 0}
LANE = {"reachable": True, "busy": False, "holder": None}


class Arg:
    def __init__(self, name, type_="tensor(float)", shape=None):
        self.name, self.type, self.shape = name, type_, shape


class FakeEncoder:
    """入力を控え、小さな埋め込み 3 つを返す。gate があればそれが開くまで待つ。"""
    calls: list = []

    def __init__(self, in_name="pixel_values", out_names=("image_embeddings.0", "image_embeddings.1", "image_embeddings.2"),
                 gate: threading.Event | None = None):
        self.in_name, self.out_names, self.gate = in_name, out_names, gate

    def get_inputs(self):
        return [Arg(self.in_name, shape=[1, 3, 1024, 1024])]

    def get_outputs(self):
        return [Arg(n) for n in self.out_names]

    def run(self, outs, feed):
        x = feed[self.in_name]
        FakeEncoder.calls.append(x)
        if self.gate is not None:
            self.gate.wait(10)
        assert list(outs) == list(self.out_names)
        return [np.zeros((1, 32, 4, 4), np.float32), np.zeros((1, 64, 2, 2), np.float32), np.zeros((1, 256, 1, 1), np.float32)]


class FakeDecoder:
    """候補 3 つ（256×256 のロジット）。点を使うとき: 0 = 半径 20・1 = 半径 60（自信 0.9）・2 = 半径 100（自信 0.5）の円（1024 座標の 4 分の 1）。
    箱があるとき: 全候補が箱の中。mode='halves' では左右の半分（自動の試験用）。"""
    calls: list = []

    def __init__(self, names=None, point_rank=4, label_rank=3, box_rank=3, delay=0.0, halves=False, track=False,
                 nested=False, point_iou=(0.6, 0.9, 0.5)):
        self.nested = nested
        self.point_iou = point_iou                         # 点だけのときの 3 候補の自信
        self.names = names or {"points": "input_points", "labels": "input_labels", "boxes": "input_boxes",
                               "embeds": ("image_embeddings.0", "image_embeddings.1", "image_embeddings.2"),
                               "masks": "pred_masks", "iou": "iou_scores"}
        self.point_rank, self.label_rank, self.box_rank = point_rank, label_rank, box_rank
        self.delay, self.halves = delay, halves
        self.active = 0
        self.max_active = 0
        self._lk = threading.Lock()
        self.track = track

    def get_inputs(self):
        n = self.names
        out = [Arg(e, shape=[1, 1, 1, 1]) for e in n["embeds"]]
        out.append(Arg(n["points"], shape=[1] * self.point_rank))
        out.append(Arg(n["labels"], "tensor(int64)", [1] * self.label_rank))
        if n.get("boxes"):
            out.append(Arg(n["boxes"], shape=[1] * self.box_rank))
        return out

    def get_outputs(self):
        return [Arg(self.names["masks"]), Arg(self.names["iou"])]

    def run(self, outs, feed):
        with self._lk:
            self.active += 1
            self.max_active = max(self.max_active, self.active)
        try:
            if self.delay:
                time.sleep(self.delay)
            n = self.names
            pts = feed[n["points"]].reshape(-1, 2)
            labels = feed[n["labels"]].reshape(-1)
            boxes = feed[n["boxes"]].reshape(-1, 4) if n.get("boxes") else np.zeros((0, 4))
            FakeDecoder.calls.append({"points": feed[n["points"]], "labels": feed[n["labels"]],
                                      "boxes": feed[n["boxes"]] if n.get("boxes") else None})
            yy, xx = np.mgrid[0:256, 0:256]
            gx, gy = (xx + 0.5) * 4, (yy + 0.5) * 4
            if self.nested:                              # 中央の小さい四角が、全面の大きい物の中に入る
                px, py = pts[0]
                small = ((abs(gx - 512) < 128) & (abs(gy - 512) < 128)).astype(np.float32) * 2 - 1
                lg = small if (abs(px - 512) < 128 and abs(py - 512) < 128) else np.full_like(small, 1.0)
                masks = np.stack([lg * 5] * 3)
                iou = np.array([0.3, 0.95, 0.2], np.float32)
            elif self.halves:
                left = ((gx < 512).astype(np.float32) * 2 - 1) * 5
                right = -left
                lg = left if pts[0][0] < 512 else right
                masks = np.stack([lg, lg, lg])
                iou = np.array([0.3, 0.95, 0.2], np.float32)
            elif len(boxes):
                x0, y0, x1, y1 = boxes[0]
                inside = ((gx >= x0) & (gx <= x1) & (gy >= y0) & (gy <= y1)).astype(np.float32) * 2 - 1
                masks = np.stack([inside * 5] * 3)
                iou = np.array([0.8, 0.9, 0.7], np.float32)
            else:
                px, py = pts[-1]
                r = np.hypot(gx - px, gy - py)
                masks = np.stack([(rad - r) / 4 for rad in (20, 60, 100)]).astype(np.float32)
                iou = np.array(self.point_iou, np.float32)
            return [masks[None, None], iou[None, None]]            # [1,1,3,256,256] と [1,1,3]
        finally:
            with self._lk:
                self.active -= 1


def spec():
    files = tuple(ModelFile(n, 4, "0" * 64, "https://huggingface.co/x/" + n)
                  for n in ("vision_encoder.onnx", "vision_encoder.onnx_data",
                            "prompt_encoder_mask_decoder.onnx", "prompt_encoder_mask_decoder.onnx_data"))
    return ModelSpec("sam2.1-hiera-small", "SAM 2.1 Small", "segment", "Apache-2.0", "https://huggingface.co/x", files)


def install_fake_weights(cfg, sp):
    d = cfg.models_path / sp.id
    d.mkdir(parents=True, exist_ok=True)
    for f in sp.files:
        (d / f.name).write_bytes(b"fake")


class Env:
    def __init__(self, tmp_path, enc=None, dec=None, weights=True, clock=None, **cfg_kw):
        FakeEncoder.calls, FakeDecoder.calls = [], []
        self.cfg = Config(work_dir=str(tmp_path / "work"), models_dir=str(tmp_path / "models"), oracle_check=False, **cfg_kw)
        self.sp = spec()
        if weights:
            install_fake_weights(self.cfg, self.sp)
        self.store = ModelStore(self.cfg, {self.sp.id: self.sp})
        self.enc = enc or FakeEncoder()
        self.dec = dec or FakeDecoder()
        factory = lambda path, threads: self.enc if path.name == "vision_encoder.onnx" else self.dec    # noqa: E731
        kw = {"clock": clock} if clock else {}
        self.runner = SegmentRunner(self.cfg, self.store, session_factory=factory, **kw)
        app = create_app(self.cfg, GpuProbe(self.cfg, smi=lambda: dict(SMI), lane=lambda: dict(LANE)),
                         segment_runner=self.runner)
        self.client = TestClient(app, base_url="http://127.0.0.1:5181")

    def session(self, w=200, h=100, mode="RGB", draw=None):
        b = io.BytesIO()
        im = Image.new(mode, (w, h), (255, 255, 255) if mode == "RGB" else (255, 255, 255, 255))
        if draw:
            draw(im)
        im.save(b, "PNG")
        r = self.client.post("/api/segment/session", files={"image": ("a.png", b.getvalue(), "image/png")})
        assert r.status_code == 202, r.text
        j = self.finish(r.json()["job_id"])
        assert j["state"] == "done", j
        return self.client.get(f"/api/jobs/{j['job_id']}/result").json()

    def finish(self, jid):
        end = time.monotonic() + 30
        while time.monotonic() < end:
            j = self.client.get(f"/api/jobs/{jid}?wait=2").json()
            if j["state"] in ("done", "error", "canceled"):
                return j
        raise AssertionError("終わらない")

    def predict(self, body):
        return self.client.post("/api/segment/predict", json=body)


@pytest.fixture
def env(tmp_path):
    e = Env(tmp_path)
    with e.client:
        yield e


# ---- health ----------------------------------------------------------------------------
def test_health_segment_available(env):
    h = env.client.get("/api/health").json()
    assert h["segment"] == {"available": True, "engine": "sam2.1", "device": "cpu", "model": "sam2.1-hiera-small", "reason": None}
    assert h["matte"]["engine"] == "isnet-anime" and "engines" in h     # 今までの項目は変わらない


def test_health_segment_model_missing_and_routes_503(tmp_path):
    e = Env(tmp_path, weights=False)
    with e.client:
        s = e.client.get("/api/health").json()["segment"]
        assert s["available"] is False and s["reason"] == "model_missing" and s["device"] == "cpu"
        r = e.client.post("/api/segment/session", files={"image": ("a.png", b"x", "image/png")})
        assert r.status_code == 503 and r.json()["error"]["code"] == "model_missing"
        r = e.predict({"session": "abc", "points": [[1, 1, 1]]})
        assert r.status_code == 503 and r.json()["error"]["code"] == "model_missing"
        r = e.client.post("/api/segment/auto", json={"session": "abc", "max": 4})
        assert r.status_code == 503 and r.json()["error"]["code"] == "model_missing"


def test_health_segment_wrong_size_is_missing(tmp_path):
    e = Env(tmp_path)
    (e.cfg.models_path / e.sp.id / "vision_encoder.onnx").write_bytes(b"x")     # 大きさが違う
    assert e.runner.health()["reason"] == "model_missing"


# ---- session ---------------------------------------------------------------------------
def test_session_job_result_and_encoder_input(env):
    r = env.client.post("/api/segment/session", files={"image": ("a.png", _png(200, 100), "image/png")})
    assert r.status_code == 202 and set(r.json()) == {"job_id", "state"}
    j = env.finish(r.json()["job_id"])
    assert j["state"] == "done" and j["engine"] == "sam2.1" and j["device"] == "cpu"
    assert j["input"] == {"w": 200, "h": 100}
    res = env.client.get(f"/api/jobs/{j['job_id']}/result")
    assert res.status_code == 200 and res.headers["content-type"].startswith("application/json")
    body = res.json()
    assert set(body) >= {"session", "width", "height", "engine", "device", "ms"}
    assert body["width"] == 200 and body["height"] == 100 and body["device"] == "cpu" and isinstance(body["ms"], int)
    x = FakeEncoder.calls[-1]
    assert x.shape == (1, 3, 1024, 1024) and x.dtype == np.float32
    # 白（255）→ (1 - mean) / std（縦横比を保たない 1024 角・平均と標準偏差で正規化）
    assert x[0, 0, 500, 500] == pytest.approx((1 - 0.485) / 0.229, abs=1e-4)
    assert x[0, 1, 0, 0] == pytest.approx((1 - 0.456) / 0.224, abs=1e-4)
    assert x[0, 2, 1023, 1023] == pytest.approx((1 - 0.406) / 0.225, abs=1e-4)


def test_session_alpha_is_flattened_on_white(env):
    b = io.BytesIO()
    Image.new("RGBA", (40, 40), (0, 0, 0, 0)).save(b, "PNG")       # 全面透明 → 白地
    j = env.finish(env.client.post("/api/segment/session", files={"image": ("a.png", b.getvalue(), "image/png")}).json()["job_id"])
    assert j["state"] == "done"
    assert FakeEncoder.calls[-1][0, 0, 5, 5] == pytest.approx((1 - 0.485) / 0.229, abs=1e-4)


def test_session_too_large_and_bad_image(tmp_path):
    e = Env(tmp_path, max_input_px=100 * 100)
    with e.client:
        r = e.client.post("/api/segment/session", files={"image": ("a.png", _png(101, 100), "image/png")})
        assert r.status_code == 413 and r.json()["error"]["code"] == "too_large"
        r = e.client.post("/api/segment/session", files={"image": ("a.png", b"not an image", "image/png")})
        assert r.status_code == 400 and r.json()["error"]["code"] == "bad_params"
        assert e.client.post("/api/segment/session", files={"image": ("a.png", _png(100, 100), "image/png")}).status_code == 202


# ---- predict ---------------------------------------------------------------------------
def test_predict_single_point_picks_highest_iou_and_converts_coordinates(env):
    s = env.session()
    r = env.predict({"session": s["session"], "points": [[50, 25, 1]], "box": None})
    assert r.status_code == 200 and r.headers["content-type"] == "image/png"
    info = json.loads(r.headers["x-assetmaker-info"])
    assert set(info) == {"engine", "device", "ms", "score", "choices", "choice"} and info["score"] == pytest.approx(0.9) and info["device"] == "cpu"
    assert info["choices"] == 3 and info["choice"] == 1                                       # 自信が最大の候補（面積では小さい方から 2 番目）
    im = Image.open(io.BytesIO(r.content))
    assert im.mode == "L" and im.size == (200, 100)
    # 元画像 200×100 の (50, 25) → 1024 座標 (256, 256)
    c = FakeDecoder.calls[-1]
    assert c["points"].shape == (1, 1, 1, 2) and c["points"].dtype == np.float32
    assert c["points"].reshape(-1).tolist() == pytest.approx([256.0, 256.0])
    assert c["labels"].dtype == np.int64 and c["labels"].reshape(-1).tolist() == [1]
    assert c["boxes"].shape == (1, 0, 4)
    a = np.asarray(im)
    # 半径 60（1024 座標）= 元画像で横 11.7・縦 5.9 画素の楕円。中心は 255、遠くは 0、縁は中間値（sigmoid で柔らかい）
    assert a[25, 50] == 255 and a[0, 199] == 0 and a[99, 0] == 0
    assert 0 < int(a[25, 61]) < 255 or a[25, 56] in range(1, 255)


def _area(r):
    return int((np.asarray(Image.open(io.BytesIO(r.content))) > 127).sum())


def test_predict_choice_picks_by_area_order_and_reports_it(env):
    s = env.session()
    body = {"session": s["session"], "points": [[100, 50, 1]]}
    areas, infos = [], []
    for c in (None, 0, 1, 2):
        r = env.predict({**body, "choice": c} if c is not None else body)
        assert r.status_code == 200, r.text
        infos.append(json.loads(r.headers["x-assetmaker-info"]))
        areas.append(_area(r))
    assert [i["choices"] for i in infos] == [3, 3, 3, 3]
    assert [i["choice"] for i in infos] == [1, 0, 1, 2]                       # null のときは自信が最大の番号を返す
    assert areas[1] < areas[2] < areas[3] and areas[0] == areas[2]            # 番号の順に面積が増える
    assert [i["score"] for i in infos[1:]] == pytest.approx([0.6, 0.9, 0.5])
    r = env.predict({**body, "choice": None})                                 # null は省略と同じ
    assert r.status_code == 200 and json.loads(r.headers["x-assetmaker-info"])["choice"] == 1


def test_predict_choice_out_of_range_is_422(env):
    s = env.session()
    for bad in (3, -1, 99, 1.5, "1", True, [1]):
        r = env.predict({"session": s["session"], "points": [[100, 50, 1]], "choice": bad})
        assert r.status_code == 422 and r.json()["error"]["code"] == "bad_params", (bad, r.status_code)
    r = env.predict({"session": s["session"], "box": [20, 20, 100, 80], "choice": 2})        # 箱でも番号は効く
    assert r.status_code == 200 and json.loads(r.headers["x-assetmaker-info"])["choice"] == 2


def _choice_env(tmp_path, iou):
    e = Env(tmp_path, dec=FakeDecoder(point_iou=iou))
    return e


def test_predict_drops_low_confidence_candidates_and_renumbers(tmp_path):
    """自信 0.08 の最大面積の候補は外れ、choices は 2・番号は外した後の面積順。"""
    assert segment_mod.MIN_CHOICE_SCORE == 0.25
    e = _choice_env(tmp_path, (0.77, 0.89, 0.08))
    with e.client:
        s = e.session()
        body = {"session": s["session"], "points": [[100, 50, 1]]}
        infos, areas = [], []
        for c in (None, 0, 1):
            r = e.predict({**body, "choice": c} if c is not None else body)
            assert r.status_code == 200, r.text
            infos.append(json.loads(r.headers["x-assetmaker-info"]))
            areas.append(_area(r))
        assert [i["choices"] for i in infos] == [2, 2, 2]
        assert [i["choice"] for i in infos] == [1, 0, 1]                        # null は自信が最大（面積で 2 番目）
        assert [i["score"] for i in infos[1:]] == pytest.approx([0.77, 0.89])
        assert areas[1] < areas[2] and areas[0] == areas[2]
        r = e.predict({**body, "choice": 2})                                    # 外した候補の番号は範囲の外
        assert r.status_code == 422 and r.json()["error"]["code"] == "bad_params"
        r = e.predict({**body, "choice": 1})
        r2 = e.predict({**body, "choice": 1})                                   # 同じ入力は同じ番号・同じ面
        assert r.content == r2.content


def test_predict_low_confidence_in_the_middle_is_dropped_too(tmp_path):
    """面積の中ほどの候補が低くても外れ、番号が詰まる。"""
    e = _choice_env(tmp_path, (0.6, 0.1, 0.5))
    with e.client:
        s = e.session()
        body = {"session": s["session"], "points": [[100, 50, 1]]}
        r = e.predict({**body, "choice": 1})
        info = json.loads(r.headers["x-assetmaker-info"])
        assert info["choices"] == 2 and info["choice"] == 1 and info["score"] == pytest.approx(0.5)
        r = e.predict(body)                                                     # 自信の最大は 0.6（面積が最小）→ 0 番
        assert json.loads(r.headers["x-assetmaker-info"])["choice"] == 0


def test_predict_keeps_the_best_candidate_even_if_all_are_low(tmp_path):
    """全部が 0.25 未満でも、自信が最大の 1 つは残る（choices = 1・choice = 0）。"""
    e = _choice_env(tmp_path, (0.05, 0.2, 0.1))
    with e.client:
        s = e.session()
        body = {"session": s["session"], "points": [[100, 50, 1]]}
        r = e.predict(body)
        info = json.loads(r.headers["x-assetmaker-info"])
        assert r.status_code == 200 and info["choices"] == 1 and info["choice"] == 0 and info["score"] == pytest.approx(0.2)
        r1 = e.predict({**body, "choice": 0})
        assert r1.status_code == 200 and r1.content == r.content
        for bad in (1, 2):
            assert e.predict({**body, "choice": bad}).status_code == 422


def test_predict_threshold_is_inclusive_at_0_25(tmp_path):
    e = _choice_env(tmp_path, (0.25, 0.9, 0.2499))
    with e.client:
        s = e.session()
        r = e.predict({"session": s["session"], "points": [[100, 50, 1]]})
        info = json.loads(r.headers["x-assetmaker-info"])
        assert info["choices"] == 2 and info["choice"] == 1                      # 0.25 ちょうどは残り、0.2499 は外れる


def test_area_order_sorts_small_to_large_and_keeps_ties_stable():
    big, mid, small = np.ones((8, 8), np.float32), np.zeros((8, 8), np.float32), np.zeros((8, 8), np.float32)
    mid[:4] = 1
    small[0, 0] = 1
    lg = np.stack([big, small, mid, small.copy()]) * 2 - 1
    assert SegmentRunner.area_order(lg) == [1, 3, 2, 0]


def test_predict_two_points_uses_best_candidate(env):
    s = env.session()
    r = env.predict({"session": s["session"], "points": [[50, 25, 1], [60, 25, 0]]})
    assert r.status_code == 200
    assert json.loads(r.headers["x-assetmaker-info"])["score"] == pytest.approx(0.9)      # 自信が最大の候補（実機では 0 番目が外れる）
    c = FakeDecoder.calls[-1]
    assert c["points"].shape == (1, 1, 2, 2) and c["labels"].reshape(-1).tolist() == [1, 0]
    assert c["points"].reshape(-1, 2)[1].tolist() == pytest.approx([60 * 1024 / 200, 25 * 1024 / 100])


def test_predict_box_only_and_box_with_point(env):
    s = env.session()
    r = env.predict({"session": s["session"], "points": [], "box": [100, 20, 20, 80]})        # 角の順は問わない
    assert r.status_code == 200
    assert json.loads(r.headers["x-assetmaker-info"])["score"] == pytest.approx(0.9)         # 箱でも自信が最大の候補
    c = FakeDecoder.calls[-1]
    assert c["boxes"].shape == (1, 1, 4)
    assert c["boxes"].reshape(-1).tolist() == pytest.approx([20 * 1024 / 200, 20 * 1024 / 100, 100 * 1024 / 200, 80 * 1024 / 100])
    assert c["points"].shape == (1, 1, 0, 2) and c["labels"].shape == (1, 1, 0)               # 箱だけは点 0 個（−1 の埋めは実機で箱が効かなくなる）
    a = np.asarray(Image.open(io.BytesIO(r.content)))
    assert a[50, 60] > 250 and a[5, 5] < 5 and a[95, 190] < 5
    r = env.predict({"session": s["session"], "points": [[60, 50, 1]], "box": [20, 20, 100, 80]})
    assert r.status_code == 200 and json.loads(r.headers["x-assetmaker-info"])["score"] == pytest.approx(0.9)
    assert FakeDecoder.calls[-1]["labels"].reshape(-1).tolist() == [1]


def test_predict_alpha_zero_is_zero(env):
    def draw(im):
        for x in range(100):
            for y in range(100):
                im.putpixel((x, y), (10, 10, 10, 0))             # 左半分は透明
    s = env.session(w=200, h=100, mode="RGBA", draw=draw)
    r = env.predict({"session": s["session"], "box": [0, 0, 200, 100]})
    a = np.asarray(Image.open(io.BytesIO(r.content)))
    assert a[50, 50] == 0 and a[50, 150] > 250


def test_predict_errors(env):
    s = env.session()
    sid = s["session"]
    for body in ({"session": sid}, {"session": sid, "points": []}, {"session": sid, "points": [[1, 1, 2]]},
                 {"session": sid, "points": [[1, 1]]}, {"session": sid, "points": [["a", 1, 1]]},
                 {"session": sid, "points": [[1, 1, True]]},
                 {"session": sid, "points": [[1, 1, 1]] * 65}, {"session": sid, "box": [1, 2, 3]},
                 {"session": sid, "box": [5, 5, 5, 5]}, {"points": [[1, 1, 1]]}, {"session": 3, "points": [[1, 1, 1]]}):
        r = env.predict(body)
        assert r.status_code == 400 and r.json()["error"]["code"] == "bad_params", body
    r = env.predict({"session": "0" * 32, "points": [[1, 1, 1]]})
    assert r.status_code == 404 and r.json()["error"]["code"] == "session_expired"
    r = env.client.post("/api/segment/predict", content=b"[1,2]", headers={"content-type": "application/json"})
    assert r.status_code == 400
    r = env.client.post("/api/segment/predict", content=b"{bad", headers={"content-type": "application/json"})
    assert r.status_code == 400 and r.json()["error"]["code"] == "bad_params"


def test_predict_clamps_out_of_range_points(env):
    s = env.session()
    r = env.predict({"session": s["session"], "points": [[-50, 9999, 1]]})
    assert r.status_code == 200
    assert FakeDecoder.calls[-1]["points"].reshape(-1).tolist() == pytest.approx([0.0, 1024.0])


def test_predict_cors_exposes_info_header_and_origin_guard(env):
    s = env.session()
    r = env.client.post("/api/segment/predict", json={"session": s["session"], "points": [[5, 5, 1]]},
                        headers={"Origin": "http://127.0.0.1:5180"})
    assert r.status_code == 200 and r.headers["access-control-expose-headers"] == "X-Assetmaker-Info"
    r = env.client.post("/api/segment/predict", json={"session": s["session"], "points": [[5, 5, 1]]},
                        headers={"Origin": "http://evil.example"})
    assert r.status_code == 403
    r = env.client.post("/api/segment/predict", json={"session": s["session"], "points": [[5, 5, 1]]},
                        headers={"Host": "evil.example"})
    assert r.status_code == 403


# ---- セッションの数と期限 ----------------------------------------------------------------
def test_sessions_lru_two_and_touch_keeps_recent(env):
    a, b = env.session()["session"], env.session()["session"]
    assert env.predict({"session": a, "points": [[1, 1, 1]]}).status_code == 200       # a を使う → b が古くなる
    c = env.session()["session"]
    assert env.runner.session_count() == 2
    assert env.predict({"session": b, "points": [[1, 1, 1]]}).status_code == 404
    assert env.predict({"session": a, "points": [[1, 1, 1]]}).status_code == 200
    assert env.predict({"session": c, "points": [[1, 1, 1]]}).status_code == 200


def test_sessions_expire_after_20_minutes(tmp_path):
    now = [1000.0]
    e = Env(tmp_path, clock=lambda: now[0])
    with e.client:
        s = e.session()["session"]
        now[0] += 19 * 60
        assert e.predict({"session": s, "points": [[1, 1, 1]]}).status_code == 200       # 使うと延びる
        now[0] += 19 * 60
        assert e.predict({"session": s, "points": [[1, 1, 1]]}).status_code == 200
        now[0] += 20 * 60 + 1
        r = e.predict({"session": s, "points": [[1, 1, 1]]})
        assert r.status_code == 404 and r.json()["error"]["code"] == "session_expired"
        assert e.runner.session_count() == 0


def test_same_session_predict_is_serialized(tmp_path):
    dec = FakeDecoder(delay=0.05)
    e = Env(tmp_path, dec=dec)
    with e.client:
        s = e.session()["session"]
        errs = []

        def go():
            try:
                e.runner.predict(s, [(5.0, 5.0, 1)], None)
            except Exception as ex:   # noqa: BLE001
                errs.append(ex)
        ts = [threading.Thread(target=go) for _ in range(6)]
        [t.start() for t in ts]
        [t.join() for t in ts]
        assert not errs and dec.max_active == 1


def test_predict_does_not_wait_for_the_queue(tmp_path):
    gate = threading.Event()
    e = Env(tmp_path)
    with e.client:
        s = e.session()["session"]
        e.enc.gate = gate                                                   # 次の準備はエンコーダで止まる
        jid = e.client.post("/api/segment/session", files={"image": ("a.png", _png(40, 40), "image/png")}).json()["job_id"]
        time.sleep(0.3)
        t0 = time.monotonic()
        assert e.predict({"session": s, "points": [[1, 1, 1]]}).status_code == 200
        assert time.monotonic() - t0 < 2
        gate.set()
        assert e.finish(jid)["state"] == "done"


# ---- auto ------------------------------------------------------------------------------
def test_auto_returns_numbered_labels_and_count(tmp_path):
    e = Env(tmp_path, dec=FakeDecoder(halves=True))
    with e.client:
        s = e.session()["session"]
        r = e.client.post("/api/segment/auto", json={"session": s, "max": 8})
        assert r.status_code == 202 and set(r.json()) == {"job_id", "state"}
        j = e.finish(r.json()["job_id"])
        assert j["state"] == "done" and j["input"] == {"w": 200, "h": 100}
        res = e.client.get(f"/api/jobs/{j['job_id']}/result")
        info = json.loads(res.headers["x-assetmaker-info"])
        assert set(info) == {"count", "ms"} and info["count"] == 2
        im = Image.open(io.BytesIO(res.content))
        assert im.mode == "L" and im.size == (200, 100)
        a = np.asarray(im)
        assert set(np.unique(a).tolist()) == {1, 2}
        assert a[50, 10] != a[50, 190]                                     # 左と右で別の番号
        # 重複（同じ半分を指す点）は 1 つにまとまる・点の数は格子（長辺 12）→ 6 × 12 近く
        assert len(FakeDecoder.calls) <= 12 * 6


def test_auto_max_limits_and_validation(tmp_path):
    e = Env(tmp_path, dec=FakeDecoder(halves=True))
    with e.client:
        s = e.session()["session"]
        j = e.finish(e.client.post("/api/segment/auto", json={"session": s, "max": 2}).json()["job_id"])
        assert j["state"] == "done"
        j = e.finish(e.client.post("/api/segment/auto", json={"session": s, "max": 2}).json()["job_id"])
        for bad in (1, 25, "3", True, 2.5):
            r = e.client.post("/api/segment/auto", json={"session": s, "max": bad})
            assert r.status_code == 400 and r.json()["error"]["code"] == "bad_params", bad
        r = e.client.post("/api/segment/auto", json={"session": "0" * 32, "max": 4})
        assert r.status_code == 404 and r.json()["error"]["code"] == "session_expired"
        # max = 2 でも 2 つ・多くても max 個
        a = np.asarray(Image.open(io.BytesIO(e.client.get(f"/api/jobs/{j['job_id']}/result").content)))
        assert a.max() == 2


def test_auto_select_rules():
    sub = np.ones((256, 256), bool)
    big = np.full((256, 256), -1.0, np.float32)
    big[:, :128] = 1
    dup = big.copy()
    dup[0, :3] = -1                                 # ほぼ同じ（IoU > 0.8）
    tiny = np.full((256, 256), -1.0, np.float32)
    tiny[:2, :2] = 1                                # 被写体の 0.5% 未満
    small = np.full((256, 256), -1.0, np.float32)
    small[:50, 200:] = 1
    picked = SegmentRunner._select([(0.8, dup), (0.95, big), (0.9, tiny), (0.75, small)], sub, 24)
    assert len(picked) == 2 and picked[0] is big and picked[1] is small      # 自信の高い方が残る・面積の大きい順
    assert len(SegmentRunner._select([(0.8, dup), (0.95, big), (0.75, small)], sub, 1)) == 1
    assert SegmentRunner._select([], sub, 5) == []


def test_auto_drops_candidates_that_are_painted_over():
    def box(y0, y1, x0, x1):
        m = np.zeros((100, 100), bool)
        m[y0:y1, x0:x1] = True
        return m
    big = box(0, 100, 0, 100)                       # 全面。後の 3 つに塗りつぶされ、見えるのは 2%
    a, b, c = box(0, 100, 0, 40), box(0, 100, 40, 80), box(0, 100, 80, 99)
    kept = SegmentRunner._drop_hidden([big, a, b, c])
    assert len(kept) == 3 and kept[0] is a and kept[2] is c                 # 落として番号を詰める
    # 半分が残る候補は落ちない（全面でも、半分しか塗りつぶされなければ残る）
    half = box(0, 100, 0, 50)
    kept = SegmentRunner._drop_hidden([big, half])
    assert len(kept) == 2 and kept[0] is big
    assert SegmentRunner._drop_hidden([]) == []


def test_auto_respects_alpha_subject(tmp_path):
    e = Env(tmp_path, dec=FakeDecoder(halves=True))
    with e.client:
        def draw(im):
            for x in range(200):
                for y in range(100):
                    if x < 20:
                        im.putpixel((x, y), (0, 0, 0, 0))            # 左端は透明
                    else:
                        im.putpixel((x, y), (0, 0, 0, 255))
        s = e.session(mode="RGBA", draw=draw)["session"]
        j = e.finish(e.client.post("/api/segment/auto", json={"session": s, "max": 8}).json()["job_id"])
        a = np.asarray(Image.open(io.BytesIO(e.client.get(f"/api/jobs/{j['job_id']}/result").content)))
        assert (a[:, :20] == 0).all() and (a[:, 20:] > 0).any()


def test_auto_cancel_mid_run(tmp_path):
    e = Env(tmp_path, dec=FakeDecoder(halves=True, delay=0.05))
    with e.client:
        s = e.session()["session"]
        jid = e.client.post("/api/segment/auto", json={"session": s, "max": 8}).json()["job_id"]
        for _ in range(40):
            if FakeDecoder.calls:
                break
            time.sleep(0.05)
        n0 = len(FakeDecoder.calls)
        assert e.client.delete(f"/api/jobs/{jid}").json() == {"ok": True}
        time.sleep(0.5)
        n1 = len(FakeDecoder.calls)
        time.sleep(0.5)
        assert len(FakeDecoder.calls) == n1 and n1 < 12 * 6          # 止まった
        after = e.client.get(f"/api/jobs/{jid}")
        assert after.status_code == 404 or after.json()["state"] == "canceled"
        assert n0 >= 1


def test_auto_session_vanishes_between_post_and_run_is_job_error(tmp_path):
    now = [0.0]
    gate = threading.Event()
    e = Env(tmp_path, dec=FakeDecoder(halves=True), clock=lambda: now[0])
    with e.client:
        s = e.session()["session"]
        e.enc.gate = gate
        blocker = e.client.post("/api/segment/session", files={"image": ("a.png", _png(30, 30), "image/png")}).json()["job_id"]
        time.sleep(0.3)
        jid = e.client.post("/api/segment/auto", json={"session": s, "max": 4}).json()["job_id"]     # 列で待つ
        now[0] += 21 * 60                                                                              # 待つ間に期限が来る
        gate.set()
        e.finish(blocker)
        j = e.finish(jid)
        assert j["state"] == "error" and j["error"]["code"] == "session_expired"


# ---- 入出力の対応表 ----------------------------------------------------------------------
def test_io_aliases_and_rank_adaptation(tmp_path):
    names = {"points": "point_coords", "labels": "point_labels", "boxes": None,
             "embeds": ("high_res_feats_0", "high_res_feats_1", "image_embed"), "masks": "masks", "iou": "iou_predictions"}
    enc = FakeEncoder(in_name="image", out_names=("high_res_feats_0", "high_res_feats_1", "image_embed"))
    dec = FakeDecoder(names=names, point_rank=3, label_rank=2)
    e = Env(tmp_path, enc=enc, dec=dec)
    with e.client:
        s = e.session()["session"]
        r = e.predict({"session": s, "box": [20, 20, 100, 80]})                       # 箱の入口が無い → 角 2 点（ラベル 2・3）
        assert r.status_code == 200
        c = FakeDecoder.calls[-1]
        assert c["points"].shape == (1, 2, 2) and c["labels"].shape == (1, 2)         # モデルの次元数に合わせる
        assert c["labels"].reshape(-1).tolist() == [2, 3] and c["boxes"] is None


def test_unknown_names_fail_with_the_table_hint(tmp_path):
    enc = FakeEncoder(in_name="weird_input")
    e = Env(tmp_path, enc=enc)
    with e.client:
        jid = e.client.post("/api/segment/session", files={"image": ("a.png", _png(20, 20), "image/png")}).json()["job_id"]
        j = e.finish(jid)
        assert j["state"] == "error" and j["error"]["code"] == "engine_failed"
        assert "IO_TABLE" in j["error"]["message"] and "weird_input" in j["error"]["message"]


def test_io_table_covers_draft_names():
    t = segment_mod.IO_TABLE
    assert "pixel_values" in t["encoder_image"] and "input_points" in t["decoder_points"]
    assert t["decoder_embeds"][0][0] == "image_embeddings.0" and "pred_masks" in t["decoder_masks"]


def test_session_loaded_once_and_reloaded_when_weights_change(tmp_path):
    e = Env(tmp_path)
    made = []
    orig = e.runner._factory
    e.runner._factory = lambda p, n: made.append(p.name) or orig(p, n)
    with e.client:
        e.session()
        e.session()
        assert len(made) == 2                                                          # エンコーダとデコーダを 1 回ずつ
        p = e.cfg.models_path / e.sp.id / "vision_encoder.onnx_data"
        p.write_bytes(b"new!")                                                         # 同じ大きさで中身と mtime だけ違う
        import os
        os.utime(p, ns=(time.time_ns() + 10**9, time.time_ns() + 10**9))
        e.session()
        assert len(made) == 4


def test_routes_unknown_and_methods(env):
    assert env.client.get("/api/segment/predict").status_code == 404


def _png(w, h):
    b = io.BytesIO()
    Image.new("RGB", (w, h), (255, 255, 255)).save(b, "PNG")
    return b.getvalue()


# ---- レビュー指摘の追加分 ------------------------------------------------------------------
def test_predict_huge_numbers_are_400_not_500(env):
    s = env.session()["session"]
    for body in ({"session": s, "points": [[10**400, 1, 1]]}, {"session": s, "points": [[1, -10**400, 1]]},
                 {"session": s, "box": [0, 0, 10**400, 5]}, {"session": s, "box": [-10**400, 0, 5, 5]}):
        r = env.client.post("/api/segment/predict", content=json.dumps(body), headers={"content-type": "application/json"})
        assert r.status_code == 400 and r.json()["error"]["code"] == "bad_params", body
    r = env.client.post("/api/segment/predict", content=b'{"session":"%s","points":[[1e999,1,1]]}' % s.encode(),
                        headers={"content-type": "application/json"})
    assert r.status_code == 400


def test_predict_to_mask_runs_one_at_a_time(env):
    s = env.session()["session"]
    active, peak, lk = [0], [0], threading.Lock()
    orig = env.runner._to_mask

    def counted(logit, e):
        with lk:
            active[0] += 1
            peak[0] = max(peak[0], active[0])
        time.sleep(0.05)
        try:
            return orig(logit, e)
        finally:
            with lk:
                active[0] -= 1
    env.runner._to_mask = counted
    codes = []
    ts = [threading.Thread(target=lambda: codes.append(env.predict({"session": s, "points": [[5, 5, 1]]}).status_code))
          for _ in range(8)]
    [t.start() for t in ts]
    [t.join() for t in ts]
    assert codes == [200] * 8 and peak[0] == 1


def test_portrait_predict_orientation_and_auto_coordinates(tmp_path):
    e = Env(tmp_path)
    with e.client:
        s = e.session(w=200, h=300)
        assert (s["width"], s["height"]) == (200, 300)
        r = e.predict({"session": s["session"], "points": [[50, 225, 1]]})
        c = FakeDecoder.calls[-1]["points"].reshape(-1)
        assert c.tolist() == pytest.approx([50 * 1024 / 200, 225 * 1024 / 300])
        a = np.asarray(Image.open(io.BytesIO(r.content)))
        assert a.shape == (300, 200) and a[225, 50] > 250 and a[50, 150] < 5 and a[0, 0] < 5
    e2 = Env(tmp_path / "h", dec=FakeDecoder(halves=True))
    with e2.client:
        s = e2.session(w=200, h=300)["session"]
        j = e2.finish(e2.client.post("/api/segment/auto", json={"session": s, "max": 8}).json()["job_id"])
        a = np.asarray(Image.open(io.BytesIO(e2.client.get(f"/api/jobs/{j['job_id']}/result").content)))
        assert a.shape == (300, 200) and a[150, 10] != a[150, 190] and set(np.unique(a).tolist()) == {1, 2}
        pts = np.array([p.reshape(-1)[:2] for p in [c["points"] for c in FakeDecoder.calls[-72:]]])
        assert pts[:, 0].max() < 1024 and pts[:, 1].max() < 1024 and len(set(map(tuple, pts.round(3)))) == len(pts)


def test_auto_nested_objects_through_the_png(tmp_path):
    e = Env(tmp_path, dec=FakeDecoder(nested=True))
    with e.client:
        s = e.session(w=240, h=240)["session"]
        j = e.finish(e.client.post("/api/segment/auto", json={"session": s, "max": 8}).json()["job_id"])
        res = e.client.get(f"/api/jobs/{j['job_id']}/result")
        assert json.loads(res.headers["x-assetmaker-info"])["count"] == 2
        a = np.asarray(Image.open(io.BytesIO(res.content)))
        assert a[120, 120] == 2 and a[5, 5] == 1 and a[235, 235] == 1       # 大きい物が 1・中の小さい物は 2 で上に残る
        assert (a == 2).sum() < (a == 1).sum()
