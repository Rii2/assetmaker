"""隠れた所の描き足し（LaMa のアニメ・漫画向け・onnxruntime の CPU）。契約 docs/assetmaker/top3-contract.md §1。

- 重みは ModelStore の置き場にある物だけ使う（取りに行かない）。GPU は使わない（CPUExecutionProvider だけ）。
- 入力は 0..1 の RGB と 0/1 のマスク（[1,3,H,W]・[1,1,H,W]）。塗る所は先に 0 にしてから渡す（LaMa の学習と同じ。二度掛けても同じ）。
- 出力は 0..1 か 0..255 のどちらか（配布元で違う）。最大値で見分ける。
- 学習は 512 角。マスクの外接 + 余白を切り出し、長辺が LONG_MAX を超えるときだけ縮め、512 角のタイル（重なり 128）で回す。
  マスクの掛からないタイルは回さない。重なりは線形の重みで混ぜる。元の大きさに戻し、マスクの所だけ差し替える（見えている所には触れない）。
"""

from __future__ import annotations

import importlib.util
import os
import threading
import time
from typing import Callable

import numpy as np
from PIL import Image

from .config import Config
from .errors import ApiError, engine_missing, model_missing
from .models import ModelStore

INPAINT_ENGINE = "lama"
TILE = 512
OVERLAP = 128
LONG_MAX = 2048                       # 切り出した範囲の長辺の上限（超えたら縮めて回し、戻す）
MARGIN_MIN = 32                       # マスクの外接のまわりに付ける余白（画素）の最小


def inpaint_status(cfg: Config, store: ModelStore) -> tuple[bool, str | None]:
    """(使えるか, 理由の符号)。符号: onnxruntime_missing / unknown_model / model_missing。session は作らない。"""
    if importlib.util.find_spec("onnxruntime") is None:
        return False, "onnxruntime_missing"
    spec = store.get(cfg.inpaint_model)
    if spec is None or spec.purpose != "inpaint":
        return False, "unknown_model"
    if not store.installed(spec):
        return False, "model_missing"
    return True, None


def inpaint_health(cfg: Config, store: ModelStore) -> dict:
    ok, reason = inpaint_status(cfg, store)
    return {"available": ok, "engine": INPAINT_ENGINE, "device": "cpu", "model": cfg.inpaint_model, "reason": reason}


def mask_box(mask: np.ndarray) -> tuple[int, int, int, int] | None:
    """マスク（bool の [H,W]）の外接 (x0, y0, x1, y1)。空なら None。"""
    ys = np.flatnonzero(mask.any(axis=1))
    if ys.size == 0:
        return None
    xs = np.flatnonzero(mask.any(axis=0))
    return int(xs[0]), int(ys[0]), int(xs[-1]) + 1, int(ys[-1]) + 1


def crop_box(box: tuple[int, int, int, int], w: int, h: int) -> tuple[int, int, int, int]:
    """外接のまわりに余白（外接の長辺の半分・最低 MARGIN_MIN）を付けて、絵の中に収める。"""
    x0, y0, x1, y1 = box
    m = max(MARGIN_MIN, max(x1 - x0, y1 - y0) // 2)
    return max(0, x0 - m), max(0, y0 - m), min(w, x1 + m), min(h, y1 + m)


def tile_starts(n: int, tile: int = TILE, overlap: int = OVERLAP) -> list[int]:
    """長さ n を tile の窓で覆う始まりの位置（最後の窓は端にそろえる）。n <= tile なら [0]。"""
    if n <= tile:
        return [0]
    step = tile - overlap
    starts = list(range(0, n - tile, step))
    starts.append(n - tile)
    return sorted(set(starts))


def _ramp(n: int, overlap: int) -> np.ndarray:
    """窓の重み（端 overlap 画素は 0 に近い所から 1 へ上がる）。端の窓でも 0 にはしない（最低 1/overlap）。"""
    r = np.ones(n, dtype=np.float32)
    k = min(overlap, n // 2)
    if k > 0:
        up = (np.arange(k, dtype=np.float32) + 1.0) / (k + 1.0)
        r[:k] = up
        r[n - k:] = up[::-1]
    return r


def _pad_to(a: np.ndarray, th: int, tw: int) -> np.ndarray:
    """[C,H,W] を [C,th,tw] へ。足りない分は端を折り返して埋める（小さすぎて折り返せない分は端の値）。"""
    _, h, w = a.shape
    if h == th and w == tw:
        return a
    mode = "reflect" if h > th - h and w > tw - w and h > 1 and w > 1 else "edge"
    return np.pad(a, ((0, 0), (0, th - h), (0, tw - w)), mode=mode)


class InpaintRunner:
    """セッションを 1 回だけ作って使い回す（遅延）。推論は同時 1 本（ジョブの列が保証するが、鍵も持つ）。"""

    def __init__(self, cfg: Config, store: ModelStore, session_factory: Callable[[str], object] | None = None):
        self.cfg, self.store = cfg, store
        self._factory = session_factory or self._create_session
        self._session = None
        self._stamp: tuple | None = None
        self._names = ("image", "mask")
        self._fixed: tuple[int, int] | None = None
        self._lock = threading.Lock()
        self.load_ms: float | None = None

    def threads(self) -> int:
        n = self.cfg.inpaint_threads
        return n if n > 0 else max(1, (os.cpu_count() or 2) // 2)

    def _create_session(self, path: str):
        import onnxruntime as ort

        opts = ort.SessionOptions()
        opts.intra_op_num_threads = self.threads()
        opts.inter_op_num_threads = 1
        opts.log_severity_level = 3
        return ort.InferenceSession(path, sess_options=opts, providers=["CPUExecutionProvider"])

    def require(self) -> None:
        ok, reason = inpaint_status(self.cfg, self.store)
        if ok:
            return
        if reason == "model_missing":
            raise model_missing("描き足しのモデル（lama-manga）が入っていません。AI のモデルから入れてください")
        raise engine_missing("onnxruntime が入っていません（uv sync）" if reason == "onnxruntime_missing"
                             else f"描き足しのモデル {self.cfg.inpaint_model!r} は登録簿にありません")

    def session(self):
        with self._lock:
            self.require()
            spec = self.store.get(self.cfg.inpaint_model)
            assert spec is not None
            path = self.store.file_path(spec, spec.files[0])
            stamp = (spec.id, path.stat().st_mtime_ns)
            if self._session is None or self._stamp != stamp:
                t0 = time.monotonic()
                try:
                    s = self._factory(str(path))
                except ApiError:
                    raise
                except Exception as e:  # noqa: BLE001 - 壊れた重みなど
                    raise ApiError(500, "engine_failed", f"描き足しのモデルを読めませんでした（{type(e).__name__}）") from e
                self._resolve(s)
                self._session, self._stamp = s, stamp
                self.load_ms = (time.monotonic() - t0) * 1000
            return self._session

    def _resolve(self, s) -> None:
        """入力の名前（image・mask）と、固定の大きさかを読む。名前が違っても 3 ch と 1 ch で見分ける。"""
        ins = s.get_inputs()
        if len(ins) < 2:
            raise ApiError(500, "engine_failed", "描き足しのモデルの入力が 2 つではありません")
        by = {a.name: a for a in ins}
        img = by.get("image")
        msk = by.get("mask")
        if img is None or msk is None:
            ch = {a.name: (a.shape[1] if getattr(a, "shape", None) and len(a.shape) == 4 else None) for a in ins}
            img = next((a for a in ins if ch[a.name] == 3), ins[0])
            msk = next((a for a in ins if ch[a.name] == 1 and a is not img), ins[1] if ins[1] is not img else ins[0])
        self._names = (img.name, msk.name)
        shape = getattr(img, "shape", None) or []
        if len(shape) == 4 and isinstance(shape[2], int) and isinstance(shape[3], int) and shape[2] > 0 and shape[3] > 0:
            self._fixed = (int(shape[2]), int(shape[3]))
        else:
            self._fixed = None

    def _run_tile(self, sess, img: np.ndarray, msk: np.ndarray) -> np.ndarray:
        """img [3,h,w] 0..1・msk [1,h,w] 0/1 → [3,h,w] 0..1。"""
        _, h, w = img.shape
        th, tw = self._fixed or (TILE, TILE)
        th, tw = max(th, h), max(tw, w)
        x = _pad_to(img * (1.0 - msk), th, tw)[None].astype(np.float32)
        m = _pad_to(msk, th, tw)[None].astype(np.float32)
        try:
            out = sess.run(None, {self._names[0]: np.ascontiguousarray(x), self._names[1]: np.ascontiguousarray(m)})[0]
        except Exception as e:  # noqa: BLE001
            raise ApiError(500, "engine_failed", f"描き足しの推論に失敗しました（{type(e).__name__}）") from e
        out = np.asarray(out, dtype=np.float32)
        if out.ndim == 4:
            out = out[0]
        if out.ndim != 3 or out.shape[0] != 3:
            raise ApiError(500, "engine_failed", f"描き足しの出力の形が想定と違います（{tuple(out.shape)}）")
        if float(np.nanmax(out)) > 2.0:     # 0..255 で返す配布元もある
            out = out / 255.0
        return np.clip(np.nan_to_num(out[:, :h, :w]), 0.0, 1.0)

    def inpaint(self, im: Image.Image, mask: Image.Image, canceled: Callable[[], bool] = lambda: False,
                progress: Callable[[float], None] = lambda f: None) -> Image.Image | None:
        """im（RGB か RGBA）の mask（L・0 以外 = 塗る）の所だけを描き足した RGBA を返す。中止なら None。
        アルファ: マスクの所は 255・ほかは元のまま。RGB: マスクの外は元のまま（透明な所は白地に重ねた色で推論するが、返す値は元の色）。"""
        if mask.size != im.size:
            raise ApiError(400, "bad_params", "マスクの大きさが画像と違います")
        rgba = im.convert("RGBA")
        src = np.asarray(rgba, dtype=np.uint8)
        a = src[..., 3:4].astype(np.float32) / 255.0
        flat = src[..., :3].astype(np.float32) / 255.0 * a + (1.0 - a)        # 白地に重ねる
        m = np.asarray(mask.convert("L"), dtype=np.uint8) > 0
        box = mask_box(m)
        if box is None:
            return rgba
        sess = self.session()
        if canceled():
            return None
        w, h = rgba.size
        cx0, cy0, cx1, cy1 = crop_box(box, w, h)
        cw, ch = cx1 - cx0, cy1 - cy0
        s = min(1.0, LONG_MAX / max(cw, ch))
        sw, sh = max(1, round(cw * s)), max(1, round(ch * s))
        crop = flat[cy0:cy1, cx0:cx1]
        cm = m[cy0:cy1, cx0:cx1]
        if s < 1.0:
            crop = np.asarray(Image.fromarray(np.rint(crop * 255).astype(np.uint8)).resize((sw, sh), Image.Resampling.LANCZOS),
                              dtype=np.float32) / 255.0
            # 縮めたマスクは 1 画素でも掛かれば塗る（縁を取りこぼさない）
            cm = np.asarray(Image.fromarray(cm.astype(np.uint8) * 255).resize((sw, sh), Image.Resampling.BOX), dtype=np.uint8) > 0
        img = crop.transpose(2, 0, 1)
        msk = cm.astype(np.float32)[None]
        tile_h, tile_w = self._fixed or (TILE, TILE)
        ys, xs = tile_starts(sh, tile_h), tile_starts(sw, tile_w)
        todo = [(y, x) for y in ys for x in xs if cm[y:y + tile_h, x:x + tile_w].any()]
        acc = np.zeros((3, sh, sw), dtype=np.float32)
        wsum = np.zeros((sh, sw), dtype=np.float32)
        for k, (y, x) in enumerate(todo):
            if canceled():
                return None
            ty, tx = min(tile_h, sh - y), min(tile_w, sw - x)
            out = self._run_tile(sess, img[:, y:y + ty, x:x + tx], msk[:, y:y + ty, x:x + tx])
            wt = np.outer(_ramp(ty, OVERLAP if ty == tile_h and len(ys) > 1 else 0),
                          _ramp(tx, OVERLAP if tx == tile_w and len(xs) > 1 else 0))
            acc[:, y:y + ty, x:x + tx] += out * wt
            wsum[y:y + ty, x:x + tx] += wt
            progress((k + 1) / len(todo))
        filled = acc / np.maximum(wsum, 1e-6)
        rgb = np.rint(filled.transpose(1, 2, 0) * 255).astype(np.uint8)
        if s < 1.0:
            rgb = np.asarray(Image.fromarray(rgb).resize((cw, ch), Image.Resampling.LANCZOS), dtype=np.uint8)
        out = src.copy()
        region = out[cy0:cy1, cx0:cx1]
        mm = m[cy0:cy1, cx0:cx1]
        region[mm, :3] = rgb[mm]
        region[mm, 3] = 255
        return Image.fromarray(out, mode="RGBA")
