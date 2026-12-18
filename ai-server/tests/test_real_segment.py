"""実機の試験（-m real）: 本物の SAM 2.1 の重みでの切り出し。重みが入っていなければ skip（入れるのは主が利用者の許しを得てから）。

重みを入れた後: `uv run pytest -q -m real tests/test_real_segment.py -s`
絵は白地のクマ（tests/fixtures/restore/full-w-cugan2.png・640×640）。顔の真ん中 ≈ (350, 295)・頭の箱 ≈ (190, 100, 460, 360)。
入出力の名前が segment.IO_TABLE と違うと、最初のテストが「IO_TABLE を直してください」で落ちる（対応表だけ直せばよい）。
"""
import io
import json
import time
from pathlib import Path

import numpy as np
import pytest
from fastapi.testclient import TestClient
from PIL import Image

from assetmaker_ai.app import create_app
from assetmaker_ai.config import load_config

pytestmark = pytest.mark.real

FIXTURE = Path(__file__).resolve().parents[2] / "tests" / "fixtures" / "restore" / "full-w-cugan2.png"
FACE = (350, 295)
HEAD_BOX = (190, 100, 460, 360)


@pytest.fixture(scope="module")
def real(tmp_path_factory):
    cfg = load_config(env={})
    cfg.work_dir = str(tmp_path_factory.mktemp("real-seg"))
    app = create_app(cfg)
    with TestClient(app, base_url="http://127.0.0.1:5181") as c:
        seg = c.get("/api/health").json()["segment"]
        if not seg["available"]:
            pytest.skip(f"重みが入っていない（{seg['model']}・理由 {seg['reason']}）。画面の「AI のモデルを入れる」か POST /api/models/{{id}}/install で入れてから")
        yield cfg, c


def _wait(c, jid, timeout=180):
    t0 = time.monotonic()
    while True:
        j = c.get(f"/api/jobs/{jid}?wait=5").json()
        if j["state"] in ("done", "error", "canceled") or time.monotonic() - t0 > timeout:
            return j, time.monotonic() - t0


@pytest.fixture(scope="module")
def session(real):
    cfg, c = real
    r = c.post("/api/segment/session", files={"image": ("a.png", FIXTURE.read_bytes(), "image/png")})
    assert r.status_code == 202, r.text
    j, sec = _wait(c, r.json()["job_id"])
    assert j["state"] == "done", j
    body = c.get(f"/api/jobs/{j['job_id']}/result").json()
    print(f"\n[real] encode {sec:.2f}s ms={body['ms']} model={body['model']}")
    assert body["width"] == 640 and body["height"] == 640 and body["device"] == "cpu"
    return body["session"]


def _predict(c, session, **kw):
    t0 = time.monotonic()
    r = c.post("/api/segment/predict", json={"session": session, **kw})
    sec = time.monotonic() - t0
    assert r.status_code == 200, r.text
    im = Image.open(io.BytesIO(r.content))
    assert im.mode == "L" and im.size == (640, 640)
    return np.asarray(im), json.loads(r.headers["x-assetmaker-info"]), sec


def _corners_zero(a):
    for x, y in ((2, 2), (637, 2), (2, 637), (637, 637)):
        assert a[y, x] < 25, (x, y, a[y, x])


def test_real_one_click_on_face(real, session):
    _, c = real
    a, info, sec = _predict(c, session, points=[[*FACE, 1]])
    assert a[FACE[1], FACE[0]] > 200                    # 顔の真ん中を含む
    _corners_zero(a)                                    # 四隅は 0
    assert 0 < info["score"] <= 1
    print(f"[real] 1 click {sec:.3f}s ms={info['ms']} score={info['score']} fg={(a > 127).mean():.2f}")


def test_real_box(real, session):
    _, c = real
    a, info, _ = _predict(c, session, box=list(HEAD_BOX))
    assert a[FACE[1], FACE[0]] > 200
    _corners_zero(a)


def test_real_two_points_positive_and_negative(real, session):
    _, c = real
    a, _, _ = _predict(c, session, points=[[*FACE, 1], [60, 60, 0]])         # 背景（左上）を除く点
    assert a[FACE[1], FACE[0]] > 200
    _corners_zero(a)


def test_real_auto_gives_two_or_more_candidates(real, session):
    _, c = real
    r = c.post("/api/segment/auto", json={"session": session, "max": 12})
    assert r.status_code == 202, r.text
    j, sec = _wait(c, r.json()["job_id"])
    assert j["state"] == "done", j
    res = c.get(f"/api/jobs/{j['job_id']}/result")
    info = json.loads(res.headers["x-assetmaker-info"])
    lab = np.asarray(Image.open(io.BytesIO(res.content)))
    assert lab.shape == (640, 640) and info["count"] >= 2 and int(lab.max()) == info["count"]
    print(f"[real] auto {sec:.1f}s count={info['count']} sizes={[(int((lab == i).sum())) for i in range(1, info['count'] + 1)]}")
