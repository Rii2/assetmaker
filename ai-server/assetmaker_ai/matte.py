"""AI の切り抜き（背景の除去）。ISNet（isnet-anime）を onnxruntime の CPU で動かす。

前処理・後処理は重みの配布元（SkyTNT/anime-segmentation）の inference.py の get_mask と、HF Space skytnt/anime-remove-background の app.py に合わせる:
255 で割るだけ（平均は引かない）→ 縦横比を保って長辺を 1024 に縮め、余りを 0 で埋める（letterbox）→ 出力（sigmoid 済みの 0..1）をそのままマスクに
→ 絵の部分を切り出して元の大きさへ。rembg の isnet-anime は「つぶして 1024×1024 に縮める・平均を引く・出力を最小最大で引き伸ばす」で、
被写体の無い絵で小さな点が 220 超に伸び、暗い絵では輪郭だけの幽霊のマスクになる（rembg 本物は最大値で割って持ち直す）。縦横比のゆがみの差は比較では見えなかった。
比較の数字は docs/assetmaker/p5-models.md。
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


def to_8bit(im: Image.Image) -> Image.Image:
    """16bit・32bit グレー（I;16 系・I・F）を 8bit の L に落とす。そのまま RGB にすると 255 で頭打ちになり全部白になる。
    それ以外のモードはそのまま返す（16bit の RGB／RGBA の PNG は Pillow が 8bit の RGB／RGBA として開く）。"""
    if im.mode.startswith("I;16"):
        a = np.asarray(im).astype(np.float64) / 257.0
    elif im.mode in ("I", "F"):
        a = np.asarray(im).astype(np.float64)
        hi = float(a.max()) if a.size else 0.0
        if im.mode == "F" and hi <= 1.0:
            a = a * 255.0                       # 0..1 の浮動小数
        elif hi > 255.0:
            a = a * (255.0 / 65535.0) if hi <= 65535.0 else a * (255.0 / hi)
    else:
        return im
    return Image.fromarray(np.clip(np.rint(a), 0, 255).astype("uint8"), mode="L")


def preprocess(rgb: Image.Image) -> tuple[np.ndarray, tuple[int, int, int, int]]:
    """配布元（SkyTNT）の get_mask と同じ: 255 で割るだけ（平均は引かない）・縦横比を保って長辺を 1024 に・余りは 0 で埋める（中央寄せ）。
    返す箱 (上, 左, 高さ, 幅) は、1024 の中で絵が占める所。"""
    s = MATTE_SIZE
    w0, h0 = rgb.size
    h, w = (s, max(1, int(s * w0 / h0))) if h0 > w0 else (max(1, int(s * h0 / w0)), s)
    ph, pw = s - h, s - w
    small = np.asarray(rgb.convert("RGB").resize((w, h), Image.Resampling.BILINEAR), dtype=np.float32) / 255.0
    x = np.zeros((s, s, 3), dtype=np.float32)
    x[ph // 2:ph // 2 + h, pw // 2:pw // 2 + w] = small
    return np.ascontiguousarray(x.transpose(2, 0, 1)[None]), (ph // 2, pw // 2, h, w)


def postprocess(out: np.ndarray, size: tuple[int, int], box: tuple[int, int, int, int]) -> Image.Image:
    """出力は sigmoid 済みの 0..1。そのまま使う（最小最大で引き伸ばさない）。絵の部分だけ切り出して元の大きさへ。0..1 を外れたら切り詰める。"""
    top, left, h, w = box
    pred = np.clip(np.asarray(out, dtype=np.float32)[0, 0, top:top + h, left:left + w], 0.0, 1.0)
    big = Image.fromarray(pred, mode="F").resize(size, Image.Resampling.BILINEAR)
    return Image.fromarray(np.rint(np.clip(np.asarray(big), 0.0, 1.0) * 255).astype("uint8"), mode="L")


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
        x, box = preprocess(rgb)
        try:
            out = sess.run(None, {self._input_name: x})[0]
        except Exception as e:  # noqa: BLE001
            raise ApiError(500, "engine_failed", f"切り抜きの推論に失敗しました（{type(e).__name__}）") from e
        if canceled():
            return None
        mask = postprocess(out, rgb.size, box)
        if alpha is not None:
            m = np.asarray(mask).astype(np.uint16) * alpha.astype(np.uint16)
            mask = Image.fromarray(((m + 127) // 255).astype("uint8"), mode="L")
        return mask
