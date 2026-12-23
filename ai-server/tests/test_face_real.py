"""本物の顔を読む係（MediaPipe）。-m real の時だけ。config.local.toml に face_python と face_model が要る。"""

from __future__ import annotations

import io
from pathlib import Path

import pytest
from PIL import Image

from assetmaker_ai.config import load_config
from assetmaker_ai.face import FaceService, face_config
from test_winjob import emptied, inside

pytestmark = pytest.mark.real

PHOTO = Path(r"D:\AI\tools\joyvasa\assets\examples\imgs\joyvasa_003.png")


def as_jpeg(im: Image.Image) -> bytes:
    b = io.BytesIO()
    im.convert("RGB").save(b, format="JPEG", quality=80)
    return b.getvalue()


def test_real_face():
    cfg = load_config()
    ok, reason = face_config(cfg)
    if not ok:
        pytest.skip(reason)
    if not PHOTO.is_file():
        pytest.skip("写真の見本が無い")
    im = Image.open(PHOTO)
    im.thumbnail((480, 480))
    s = FaceService(cfg)
    try:
        r = s.frame(as_jpeg(im))
        assert r["face"] and len(r["face"]["shapes"]) == 52 and len(r["face"]["matrix"]) == 16
        assert s.frame(as_jpeg(Image.new("RGB", (480, 360))))["face"] is None
        job = s._child.job
        assert inside(job) >= 1 and s.stop() and emptied(job)         # MediaPipe の入った実体も残らない
    finally:
        s.stop()
