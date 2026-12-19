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

from assetmaker_ai import segment as segment_mod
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


EAR = (237, 175)                 # 左の耳（頭の箱の中）
FOREHEAD = (330, 170)            # 額（頭の箱の中・顔の点の上）
SUIT = (375, 475)                # 服の右下（頭の箱の外）


def test_real_box(real, session):
    """箱だけ。実機の ONNX は 3 候補を返し 0 番目は自信が低く顔が入らない（iou 0.36）。自信の最大（1 番目・0.83）を採る。"""
    _, c = real
    a, info, _ = _predict(c, session, box=list(HEAD_BOX))
    assert a[FACE[1], FACE[0]] > 200 and a[EAR[1], EAR[0]] > 150 and a[FOREHEAD[1], FOREHEAD[0]] > 150   # 頭の中
    assert a[SUIT[1], SUIT[0]] < 60                     # 箱の外（服）は入らない
    _corners_zero(a)
    assert info["score"] > 0.6
    assert 0.05 < (a > 127).mean() < 0.3


def test_real_box_with_point(real, session):
    _, c = real
    a, _, _ = _predict(c, session, box=list(HEAD_BOX), points=[[*FACE, 1]])
    assert a[FACE[1], FACE[0]] > 200 and a[FOREHEAD[1], FOREHEAD[0]] > 150
    assert a[SUIT[1], SUIT[0]] < 60
    _corners_zero(a)


def test_real_box_with_negative_point(real, session):
    _, c = real
    a, _, _ = _predict(c, session, box=list(HEAD_BOX), points=[[*FACE, 0]])       # 箱の中の顔を除く
    assert a[FACE[1], FACE[0]] < 128                                              # 除いた点は入らない
    assert a[FOREHEAD[1], FOREHEAD[0]] > 150                                      # 頭の他の所は残る
    assert a[SUIT[1], SUIT[0]] < 60
    _corners_zero(a)


def test_real_two_points_positive_and_negative(real, session):
    _, c = real
    a, _, _ = _predict(c, session, points=[[*FACE, 1], [60, 60, 0]])         # 背景（左上）を除く点
    assert a[FACE[1], FACE[0]] > 200
    _corners_zero(a)


def test_real_negative_point_on_body_excludes_body(real, session):
    _, c = real
    a, _, _ = _predict(c, session, points=[[*FACE, 1], [*SUIT, 0]])
    assert a[FACE[1], FACE[0]] > 200
    assert a[SUIT[1], SUIT[0]] < 60 and a[EAR[1], EAR[0]] < 60                     # 除いた服と、顔と別の部位の耳は入らない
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


def test_real_auto_candidates_stay_visible(real, session):
    """他の候補に塗りつぶされてほぼ残らない候補は返さない（見える面積 ÷ 元の面積 ≥ 5%・候補は 2 個以上）。"""
    from assetmaker_ai import segment as sg
    from assetmaker_ai.models import ModelStore
    cfg, c = real
    r = sg.SegmentRunner(cfg, ModelStore(cfg))
    e = r.get_entry(r.create_session(Image.open(FIXTURE))["session"])
    step = 640 / sg.AUTO_GRID
    cands = []
    for y in range(sg.AUTO_GRID):
        for x in range(sg.AUTO_GRID):
            lg, iou = r._decode(e, [((x + .5) * step, (y + .5) * step, 1)], None)
            i = r.choose(1, False, iou)
            if iou[i] >= sg.AUTO_MIN_SCORE:
                cands.append((float(iou[i]), lg[i]))
    picked = r._select(cands, r._subject256(e), 12)
    orig = [int((r._upsample(lg, e) > 0).sum()) for lg in picked]
    lab, n = r.auto(e.id, 12)
    a = np.asarray(lab)
    vis = [int((a == i).sum()) for i in range(1, n + 1)]
    print(f"[real] picked {len(picked)} orig={orig}  ->  kept {n} visible={vis}")
    assert n >= 2 and int(a.max()) == n and n <= len(picked)
    # 残った候補の元の面積は picked の部分列（順序を保つ）。見える面積 ≤ 元の面積なので、順に突き合わせる
    j = 0
    for k, v in enumerate(vis):
        while j < len(orig) and orig[j] < v:      # 見える ≤ 元の面積
            j += 1
        assert j < len(orig) and v >= sg.AUTO_MIN_VISIBLE * orig[j], (k, v, orig)
        j += 1


def test_real_choice_orders_by_area_and_changes_the_mask(real, session):
    """狭く／広く: クマの顔の 1 クリックでは自信 0.08 の「絵全体のごみ」が外れて 2 候補・番号の順に面積が増える・
    どの候補も絵の 50% を超えない・null は自信が最大の番号を返す。箱では 3 候補のまま。"""
    _, c = real
    areas, scores, masks = [], [], []
    for k in (0, 1):
        a, info, _ = _predict(c, session, points=[[*FACE, 1]], choice=k)
        assert info["choices"] == 2 and info["choice"] == k, info          # 3 → 2（自信 0.25 未満の候補が外れた）
        areas.append(int((a > 127).sum()))
        scores.append(info["score"])
        masks.append(a > 127)
        assert areas[-1] <= 0.5 * a.size, (k, areas[-1], a.size)           # 絵全体に散ったごみは出ない
    print(f"[real] choice areas={areas} scores={scores}")
    assert min(scores) >= segment_mod.MIN_CHOICE_SCORE
    assert areas[0] < areas[1]                                             # 番号の順に面積が増える
    assert not np.array_equal(masks[0], masks[1])
    a, info, _ = _predict(c, session, points=[[*FACE, 1]])                 # null = 自信が最大（今までどおり）
    assert info["choices"] == 2 and info["choice"] == int(np.argmax(scores)) and int((a > 127).sum()) == areas[info["choice"]]
    assert info["score"] == pytest.approx(max(scores), abs=1e-3)
    a, info, _ = _predict(c, session, box=list(HEAD_BOX))
    assert info["choices"] == 3 and info["choice"] == 1                    # 箱は 3 候補のまま（0.42/0.83/0.69）・自信の最大は 1 番目
    r = c.post("/api/segment/predict", json={"session": session, "points": [[*FACE, 1]], "choice": 2})
    assert r.status_code == 422 and r.json()["error"]["code"] == "bad_params"   # 外した後の範囲は 0〜1
