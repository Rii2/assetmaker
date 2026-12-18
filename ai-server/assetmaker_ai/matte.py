"""AI の切り抜き（背景の除去）。ISNet（isnet-anime）を onnxruntime の CPU で動かす。

前処理・後処理は rembg の isnet-anime のセッション（rembg/sessions/dis_anime.py と base.py の normalize）に合わせる:
1024×1024 に Lanczos で縮める → 255 で割る → 平均 (0.485, 0.456, 0.406)・標準偏差 (1,1,1) → 出力の 1 枚目を最小最大で 0..1
→ 8bit にして元の大きさへ Lanczos。違い: rembg は「縮めた画像の最大値」で割る（暗い絵が明るく補正される）。ここは 255 で割る。
重みは設定のパスにある物だけ使う（取りに行かない）。GPU は使わない（CPUExecutionProvider だけ）。
"""

from __future__ import annotations

import importlib.util
import os
import threading
import time
from pathlib import Path
from typing import Callable

import numpy as np
from PIL import Image

from .config import Config
from .errors import ApiError, engine_missing

MATTE_ENGINE = "isnet-anime"
MATTE_MODELS = (MATTE_ENGINE,)
MATTE_SIZE = 1024
MEAN = np.array((0.485, 0.456, 0.406), dtype=np.float32)
STD = np.array((1.0, 1.0, 1.0), dtype=np.float32)


def matte_status(cfg: Config) -> tuple[bool, str | None]:
    """(使えるか, 使えない理由)。session は作らない（health から呼ばれる）。"""
    if importlib.util.find_spec("onnxruntime") is None:
        return False, "onnxruntime が入っていません（uv sync）"
    if not cfg.matte_model or not Path(cfg.matte_model).is_file():
        return False, "isnet-anime の重み（matte_model）が見つかりません"
    return True, None


def matte_health(cfg: Config) -> dict:
    ok, reason = matte_status(cfg)
    return {"available": ok, "engine": MATTE_ENGINE, "device": "cpu", "reason": reason}


def has_alpha(im: Image.Image) -> bool:
    return im.mode in ("RGBA", "LA", "PA") or (im.mode == "P" and "transparency" in im.info) or "A" in im.getbands()


def preprocess(rgb: Image.Image) -> np.ndarray:
    small = rgb.convert("RGB").resize((MATTE_SIZE, MATTE_SIZE), Image.Resampling.LANCZOS)
    x = (np.asarray(small, dtype=np.float32) / 255.0 - MEAN) / STD
    return np.ascontiguousarray(x.transpose(2, 0, 1)[None], dtype=np.float32)


def postprocess(out: np.ndarray, size: tuple[int, int]) -> Image.Image:
    pred = np.asarray(out)[:, 0, :, :]
    mi, ma = float(pred.min()), float(pred.max())
    pred = (pred - mi) / (ma - mi) if ma > mi else np.zeros_like(pred)
    pred = np.squeeze(pred)
    mask = Image.fromarray((pred * 255).astype("uint8"), mode="L")
    return mask.resize(size, Image.Resampling.LANCZOS)


def flatten_on_white(im: Image.Image) -> tuple[Image.Image, np.ndarray | None]:
    """アルファがあれば白地に重ねた RGB と、元のアルファ（uint8）を返す。無ければ (RGB, None)。"""
    if not has_alpha(im):
        return im.convert("RGB"), None
    rgba = im.convert("RGBA")
    alpha = np.asarray(rgba.getchannel("A"))
    base = Image.new("RGBA", rgba.size, (255, 255, 255, 255))
    base.alpha_composite(rgba)
    return base.convert("RGB"), alpha


class MatteRunner:
    """セッションを 1 回だけ作って使い回す（遅延）。推論は同時 1 本（ジョブの列が保証するが、鍵も持つ）。"""

    def __init__(self, cfg: Config, session_factory: Callable[[], object] | None = None):
        self.cfg = cfg
        self._factory = session_factory or self._create_session
        self._session = None
        self._input_name = "input"
        self._lock = threading.Lock()
        self.load_ms: float | None = None

    def threads(self) -> int:
        n = self.cfg.matte_threads
        return n if n > 0 else max(1, (os.cpu_count() or 2) // 2)

    def _create_session(self):
        import onnxruntime as ort

        opts = ort.SessionOptions()
        opts.intra_op_num_threads = self.threads()
        opts.inter_op_num_threads = 1
        opts.log_severity_level = 3
        return ort.InferenceSession(str(self.cfg.matte_model), sess_options=opts, providers=["CPUExecutionProvider"])

    def session(self):
        with self._lock:
            if self._session is None:
                ok, reason = matte_status(self.cfg)
                if not ok:
                    raise engine_missing(reason or "AI の切り抜きは使えません")
                t0 = time.monotonic()
                try:
                    s = self._factory()
                except ApiError:
                    raise
                except Exception as e:  # noqa: BLE001 - 壊れた重みなど
                    raise ApiError(500, "engine_failed", f"切り抜きのモデルを読めませんでした（{type(e).__name__}）") from e
                self._input_name = s.get_inputs()[0].name
                self._session = s
                self.load_ms = (time.monotonic() - t0) * 1000
            return self._session

    def predict(self, im: Image.Image, canceled: Callable[[], bool] = lambda: False) -> Image.Image | None:
        """入力と同じ大きさの 'L' のマスク（255 = 被写体）。中止されたら None。"""
        rgb, alpha = flatten_on_white(im)
        sess = self.session()
        if canceled():
            return None
        x = preprocess(rgb)
        try:
            out = sess.run(None, {self._input_name: x})[0]
        except Exception as e:  # noqa: BLE001
            raise ApiError(500, "engine_failed", f"切り抜きの推論に失敗しました（{type(e).__name__}）") from e
        if canceled():
            return None
        mask = postprocess(out, rgb.size)
        if alpha is not None:
            m = np.asarray(mask).astype(np.uint16) * alpha.astype(np.uint16)
            mask = Image.fromarray(((m + 127) // 255).astype("uint8"), mode="L")
        return mask
