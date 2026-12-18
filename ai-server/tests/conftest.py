import io
import json
import os
import sys
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from assetmaker_ai.app import create_app  # noqa: E402
from assetmaker_ai.config import Config  # noqa: E402
from assetmaker_ai.gpu import GpuProbe  # noqa: E402

FAKE = Path(__file__).parent / "fake_engine.py"
GOOD_SMI = {"present": True, "name": "Test GPU", "total_mb": 12000, "free_mb": 800}
IDLE_LANE = {"reachable": True, "busy": False, "holder": None}


def make_cfg(tmp: Path) -> Config:
    cg = tmp / "cugan"
    for sub in ("up2x-conservative", "up2x-no-denoise", "up2x-denoise1x", "up2x-denoise2x", "up2x-denoise3x",
                "up3x-conservative", "up3x-no-denoise", "up3x-denoise3x",
                "up4x-conservative", "up4x-no-denoise", "up4x-denoise3x"):
        (cg / "models-se").mkdir(parents=True, exist_ok=True)
        for ext in (".param", ".bin"):
            (cg / "models-se" / f"{sub}{ext}").write_bytes(b"x")
    (cg / "realcugan-ncnn-vulkan.exe").write_bytes(b"x")
    es = tmp / "esrgan"
    (es / "models").mkdir(parents=True)
    (es / "realesrgan-ncnn-vulkan.exe").write_bytes(b"x")
    for stem in ("realesrgan-x4plus", "realesrgan-x4plus-anime", "realesr-animevideov3-x2",
                 "realesr-animevideov3-x3", "realesr-animevideov3-x4"):
        for ext in ("param", "bin"):
            (es / "models" / f"{stem}.{ext}").write_bytes(b"x")
    return Config(
        realcugan_exe=str(cg / "realcugan-ncnn-vulkan.exe"), realcugan_models=str(cg),
        realesrgan_exe=str(es / "realesrgan-ncnn-vulkan.exe"), realesrgan_models=str(es / "models"),
        work_dir=str(tmp / "work"), oracle_check=False, launch_prefix=[sys.executable, str(FAKE)],
        job_timeout=20, result_ttl=600)


def png_bytes(w=8, h=6, fmt="PNG", mode="RGB") -> bytes:
    b = io.BytesIO()
    Image.new(mode, (w, h), (10, 120, 200) if mode == "RGB" else (10, 120, 200, 128)).save(b, format=fmt)
    return b.getvalue()


class Env:
    def __init__(self, tmp_path: Path, monkeypatch):
        self.cfg = make_cfg(tmp_path)
        self.smi = dict(GOOD_SMI)
        self.lane = dict(IDLE_LANE)
        self.log = tmp_path / "fake.log"
        monkeypatch.setenv("FAKE_LOG", str(self.log))
        monkeypatch.delenv("FAKE_MODE", raising=False)
        self.probe = GpuProbe(self.cfg, smi=lambda: dict(self.smi), lane=lambda: dict(self.lane))
        self.app = create_app(self.cfg, self.probe)
        self.client = TestClient(self.app, base_url="http://127.0.0.1:5181")

    def post(self, params=None, data=None, headers=None, **kw):
        p = {"mode": "illustration", "scale": 2, "denoise": "conservative", "device": "auto", "tile": 0, "model": None}
        p.update(params or {})
        return self.client.post("/api/restore", files={"image": ("a.png", data if data is not None else png_bytes(), "image/png")},
                                data={"params": json.dumps(p)}, headers=headers or {}, **kw)

    def wait_done(self, job_id, tries=60):
        for _ in range(tries):
            j = self.client.get(f"/api/jobs/{job_id}?wait=1").json()
            if j["state"] in ("done", "error", "canceled"):
                return j
        raise AssertionError("終わらない")

    def calls(self):
        if not self.log.exists():
            return []
        return [json.loads(line) for line in self.log.read_text(encoding="utf-8").splitlines()]


@pytest.fixture
def env(tmp_path, monkeypatch):
    e = Env(tmp_path, monkeypatch)
    with e.client:        # lifespan（ワーカー起動・終了）
        yield e
