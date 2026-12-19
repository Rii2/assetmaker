"""パーツの切り出し（SAM 2.1・onnxruntime の CPU）。契約 p67 §4.2。

エンコーダ（vision_encoder）は画像ごとに 1 回。結果（3 つのテンソル・約 17MB）をセッションとして 2 件まで・最後に使ってから 20 分覚える。
デコーダ（prompt_encoder_mask_decoder）は点・箱を替えるたびに回す（0.1 秒級）。
重みは ModelStore の置き場にある物だけ使う（取りに行かない）。GPU は使わない（CPUExecutionProvider だけ）。

入出力の名前・次元は IO_TABLE の 1 か所にまとめ、読み込んだセッションの get_inputs()・get_outputs() に合わせて解く。
下書き（p6-models.md §3.2）は Tiny のカードからの類推を含むので、名前が違っていたらこの表だけ直す。
"""

from __future__ import annotations

import importlib.util
import math
import os
import secrets
import threading
import time
from collections import OrderedDict
from dataclasses import dataclass, field
from pathlib import Path
from typing import Callable

import numpy as np
from PIL import Image

from .config import Config
from .errors import ApiError, bad_params, engine_missing, model_missing, session_expired
from .matte import flatten_on_white
from .models import ModelSpec, ModelStore

SEGMENT_ENGINE = "sam2.1"
ENCODER_FILE = "vision_encoder.onnx"
DECODER_FILE = "prompt_encoder_mask_decoder.onnx"
SIZE = 1024                          # エンコーダの入力（縦横比を保たず 1024×1024 に引き伸ばす）
MEAN = (0.485, 0.456, 0.406)
STD = (0.229, 0.224, 0.225)
MAX_SESSIONS = 2
SESSION_TTL = 20 * 60.0
MAX_POINTS = 64
AUTO_GRID = 12                       # 長辺に置く格子の点の数
AUTO_MIN_SCORE = 0.7
AUTO_DUP_IOU = 0.8
MIN_CHOICE_SCORE = 0.25      # 狭く／広くで選べる候補の最低の自信（予測 IoU）。未満は候補から外す（自信が最大の候補は必ず残す）
AUTO_MIN_AREA = 0.005                # 被写体に対する割合
AUTO_MAX_RANGE = (2, 24)
AUTO_MIN_VISIBLE = 0.05              # 重ねて塗った後、元の面積の 5% 未満しか見えない候補は落とす（他の候補に取って代わられた物）
BOX_ONLY_PAD_LABEL = -1              # 箱だけのとき、点の欄を埋める「点ではない」印（SAM の定石）

# ==== 入出力の対応表（ここだけ直す）===================================================
# 各項目は「名前の候補」。読み込んだセッションにある最初の名前を使う。埋め込み 3 つは エンコーダ出力の位置 = デコーダ入力の位置。
IO_TABLE = {
    "encoder_image": ("pixel_values", "image"),
    "encoder_embeds": (("image_embeddings.0", "high_res_feats_0"),
                       ("image_embeddings.1", "high_res_feats_1"),
                       ("image_embeddings.2", "image_embed")),
    "decoder_embeds": (("image_embeddings.0", "high_res_feats_0"),
                       ("image_embeddings.1", "high_res_feats_1"),
                       ("image_embeddings.2", "image_embed")),
    "decoder_points": ("input_points", "point_coords"),       # 1024 座標の (x, y)
    "decoder_labels": ("input_labels", "point_labels"),       # 1 = 含める・0 = 除く
    "decoder_boxes": ("input_boxes",),                        # (x0, y0, x1, y1)・無くてもよい（角 2 点のラベル 2・3 で代用）
    "decoder_masks": ("pred_masks", "masks"),                 # ロジット [.., K, h, w]（> 0 が選択）
    "decoder_iou": ("iou_scores", "iou_predictions"),         # [.., K]
}
# ==================================================================================

_DTYPES = {"tensor(float)": np.float32, "tensor(float16)": np.float16, "tensor(double)": np.float64,
           "tensor(int64)": np.int64, "tensor(int32)": np.int32}


def _threads(cfg: Config) -> int:
    n = cfg.segment_threads
    return n if n > 0 else max(1, (os.cpu_count() or 2) // 2)


def segment_status(cfg: Config, store: ModelStore) -> tuple[bool, str | None]:
    """(使えるか, 理由の符号)。符号: onnxruntime_missing / unknown_model / model_missing。session は作らない。"""
    if importlib.util.find_spec("onnxruntime") is None:
        return False, "onnxruntime_missing"
    spec = store.get(cfg.segment_model)
    if spec is None:
        return False, "unknown_model"
    if not store.installed(spec):
        return False, "model_missing"
    return True, None


def segment_health(cfg: Config, store: ModelStore) -> dict:
    ok, reason = segment_status(cfg, store)
    return {"available": ok, "engine": SEGMENT_ENGINE, "device": "cpu", "model": cfg.segment_model, "reason": reason}


def preprocess(rgb: Image.Image) -> np.ndarray:
    """縦横比を保たず 1024×1024（bilinear）→ /255 → 平均・標準偏差で正規化 → [1,3,1024,1024] float32。"""
    small = rgb.convert("RGB").resize((SIZE, SIZE), Image.Resampling.BILINEAR)
    x = np.asarray(small, dtype=np.float32) / 255.0
    x = (x - np.array(MEAN, dtype=np.float32)) / np.array(STD, dtype=np.float32)
    return np.ascontiguousarray(x.transpose(2, 0, 1)[None], dtype=np.float32)


def _pick(names: list[str], aliases: tuple[str, ...], what: str, kind: str) -> str:
    for a in aliases:
        if a in names:
            return a
    raise ApiError(500, "engine_failed", f"切り出しのモデルの{kind}「{what}」が見つかりません"
                   f"（対応表 {list(aliases)}・実際 {names}）。segment.py の IO_TABLE を直してください")


@dataclass
class _Arg:
    name: str
    dtype: type
    rank: int | None


@dataclass
class Loaded:
    """読み込んだモデル 1 組（エンコーダとデコーダ）と、解いた入出力の名前。"""
    stamp: tuple
    enc: object
    dec: object
    enc_in: str
    enc_out: list[str]
    dec_embeds: list[str]
    points: _Arg
    labels: _Arg
    boxes: _Arg | None
    masks_out: str
    iou_out: str


def _args(sess, kind: str) -> dict[str, _Arg]:
    out = {}
    for a in (sess.get_inputs() if kind == "in" else sess.get_outputs()):
        shape = getattr(a, "shape", None)
        out[a.name] = _Arg(a.name, _DTYPES.get(getattr(a, "type", ""), np.float32),
                           len(shape) if shape is not None else None)
    return out


def bind(enc, dec, stamp: tuple) -> Loaded:
    """セッションの get_inputs()・get_outputs() を読んで、IO_TABLE と突き合わせる。"""
    ei, eo = _args(enc, "in"), _args(enc, "out")
    di = _args(dec, "in")
    do = _args(dec, "out")
    enc_out = [_pick(list(eo), al, f"embed{i}", "出力") for i, al in enumerate(IO_TABLE["encoder_embeds"])]
    dec_embeds = [_pick(list(di), al, f"embed{i}", "入力") for i, al in enumerate(IO_TABLE["decoder_embeds"])]
    boxes_name = next((n for n in IO_TABLE["decoder_boxes"] if n in di), None)
    return Loaded(
        stamp, enc, dec,
        _pick(list(ei), IO_TABLE["encoder_image"], "image", "入力"), enc_out, dec_embeds,
        di[_pick(list(di), IO_TABLE["decoder_points"], "points", "入力")],
        di[_pick(list(di), IO_TABLE["decoder_labels"], "labels", "入力")],
        di[boxes_name] if boxes_name else None,
        _pick(list(do), IO_TABLE["decoder_masks"], "masks", "出力"),
        _pick(list(do), IO_TABLE["decoder_iou"], "iou", "出力"))


def _fit(arr: np.ndarray, rank: int | None) -> np.ndarray:
    """モデルの次元数に合わせて、先頭の長さ 1 の軸を足す・外す（例: [1,1,N,2] と [1,N,2]）。"""
    if rank is None:
        return arr
    while arr.ndim < rank:
        arr = arr[None]
    while arr.ndim > rank and arr.shape[0] == 1:
        arr = arr[0]
    return arr


@dataclass
class Entry:
    id: str
    model_id: str
    loaded: Loaded
    embeds: list[np.ndarray]
    width: int
    height: int
    alpha: np.ndarray | None             # 元のアルファ（無い・全面不透明なら None）
    last_used: float
    lock: threading.Lock = field(default_factory=threading.Lock)

    def nbytes(self) -> int:
        return sum(e.nbytes for e in self.embeds) + (self.alpha.nbytes if self.alpha is not None else 0)


class SegmentRunner:
    def __init__(self, cfg: Config, store: ModelStore,
                 session_factory: Callable[[Path, int], object] | None = None,
                 clock: Callable[[], float] = time.monotonic,
                 max_sessions: int = MAX_SESSIONS, ttl: float = SESSION_TTL):
        self.cfg, self.store = cfg, store
        self._factory = session_factory or self._create_session
        self.clock = clock
        self.max_sessions, self.ttl = max_sessions, ttl
        self._lock = threading.Lock()
        self._predict_gate = threading.Lock()      # predict は全体（拡大・PNG 前まで）を同時に 1 本。待つ側は順番待ち
        self._sessions: OrderedDict[str, Entry] = OrderedDict()
        self._loaded: dict[str, Loaded] = {}
        self.load_ms: float | None = None

    # ---- 状態 ----------------------------------------------------------------------
    def status(self) -> tuple[bool, str | None]:
        return segment_status(self.cfg, self.store)

    def health(self) -> dict:
        return segment_health(self.cfg, self.store)

    def require(self) -> ModelSpec:
        ok, reason = self.status()
        if not ok:
            if reason == "onnxruntime_missing":
                raise engine_missing("onnxruntime が入っていません（uv sync）")
            raise model_missing("切り出しのモデルが入っていません（AI のモデルを入れてください）" if reason == "model_missing"
                                else "切り出しのモデルの設定が正しくありません（segment_model）")
        return self.store.get(self.cfg.segment_model)  # type: ignore[return-value]

    def session_count(self) -> int:
        with self._lock:
            self._purge_locked()
            return len(self._sessions)

    # ---- モデルの読み込み（遅延・入れ替わったら読み直す）------------------------------------
    @staticmethod
    def _create_session(path: Path, threads: int):
        import onnxruntime as ort

        opts = ort.SessionOptions()
        opts.intra_op_num_threads = threads
        opts.inter_op_num_threads = 1
        opts.log_severity_level = 3
        return ort.InferenceSession(str(path), sess_options=opts, providers=["CPUExecutionProvider"])

    def _load(self, spec: ModelSpec) -> Loaded:
        d = self.store.model_dir(spec)
        try:
            stamp = tuple((f.name, (d / f.name).stat().st_size, (d / f.name).stat().st_mtime_ns) for f in spec.files)
        except OSError as e:
            raise model_missing() from e
        with self._lock:
            cur = self._loaded.get(spec.id)
        if cur is not None and cur.stamp == stamp:
            return cur
        t0 = time.monotonic()
        try:
            n = _threads(self.cfg)
            loaded = bind(self._factory(d / ENCODER_FILE, n), self._factory(d / DECODER_FILE, n), stamp)
        except ApiError:
            raise
        except Exception as e:  # noqa: BLE001 - 壊れた重みなど
            raise ApiError(500, "engine_failed", f"切り出しのモデルを読めませんでした（{type(e).__name__}）") from e
        self.load_ms = (time.monotonic() - t0) * 1000
        with self._lock:
            self._loaded[spec.id] = loaded
        return loaded

    # ---- セッション（2 件まで・20 分）---------------------------------------------------
    def _purge_locked(self) -> None:
        now = self.clock()
        for k in [k for k, e in self._sessions.items() if now - e.last_used > self.ttl]:
            del self._sessions[k]

    def get_entry(self, session_id: str) -> Entry:
        with self._lock:
            self._purge_locked()
            e = self._sessions.get(session_id)
            if e is None:
                raise session_expired()
            e.last_used = self.clock()
            self._sessions.move_to_end(session_id)
            return e

    def _add(self, e: Entry) -> None:
        with self._lock:
            self._purge_locked()
            while len(self._sessions) >= self.max_sessions:
                self._sessions.popitem(last=False)
            self._sessions[e.id] = e

    def create_session(self, im: Image.Image, canceled: Callable[[], bool] = lambda: False) -> dict | None:
        """エンコーダを 1 回回して覚える。中止されたら None。"""
        t0 = time.monotonic()
        spec = self.require()
        w, h = im.size
        if w * h > self.cfg.max_input_px:
            raise ApiError(413, "too_large", f"入力画像が大きすぎます（{w}×{h}）")
        loaded = self._load(spec)
        rgb, alpha = flatten_on_white(im)
        if alpha is not None and int(alpha.min()) == 255:
            alpha = None
        x = preprocess(rgb)
        del rgb
        if canceled():
            return None
        try:
            outs = loaded.enc.run(loaded.enc_out, {loaded.enc_in: x})
        except Exception as e:  # noqa: BLE001
            raise ApiError(500, "engine_failed", f"切り出しの準備に失敗しました（{type(e).__name__}）") from e
        if canceled():
            return None
        embeds = [np.ascontiguousarray(o) for o in outs]
        entry = Entry(secrets.token_hex(16), spec.id, loaded, embeds, w, h, alpha, self.clock())
        self._add(entry)
        return {"session": entry.id, "width": w, "height": h, "engine": SEGMENT_ENGINE, "model": spec.id,
                "device": "cpu", "ms": int(round((time.monotonic() - t0) * 1000))}

    # ---- デコーダ ------------------------------------------------------------------
    def _decode(self, e: Entry, pts: list[tuple[float, float, int]],
                box: tuple[float, float, float, float] | None) -> tuple[np.ndarray, np.ndarray]:
        """点（元画像の画素・ラベル）と箱から (ロジット [K,h,w], 自信 [K])。"""
        ld = e.loaded
        sx, sy = SIZE / e.width, SIZE / e.height
        p = [(x * sx, y * sy, lab) for x, y, lab in pts]
        feed = dict(zip(ld.dec_embeds, e.embeds))
        boxes = None
        if box is not None:
            b = (box[0] * sx, box[1] * sy, box[2] * sx, box[3] * sy)
            if ld.boxes is not None:
                boxes = np.array([[b]], dtype=np.float32)
            else:                                                     # 箱の入口が無いモデルは、角 2 点（ラベル 2・3）で
                p = [(b[0], b[1], 2), (b[2], b[3], 3)] + p
        elif ld.boxes is not None:
            boxes = np.zeros((1, 0, 4), dtype=np.float32)
        if not p and ld.boxes is None:
            p = [(0.0, 0.0, BOX_ONLY_PAD_LABEL)]                       # 箱の入口が無く点も無いときだけ、点の欄を「点ではない」で埋める
        # 箱だけのときは点 0 個（[1,1,0,2]）。実機では −1 の 1 点で埋めると箱の効きが落ちた（p6-models.md の実測）
        coords = np.array([[[(x, y) for x, y, _ in p]]], dtype=np.float32).reshape(1, 1, len(p), 2)
        labels = np.array([[[lab for _, _, lab in p]]], dtype=np.int64).reshape(1, 1, len(p))
        feed[ld.points.name] = _fit(coords, ld.points.rank).astype(ld.points.dtype, copy=False)
        feed[ld.labels.name] = _fit(labels, ld.labels.rank).astype(ld.labels.dtype, copy=False)
        if ld.boxes is not None and boxes is not None:
            feed[ld.boxes.name] = _fit(boxes, ld.boxes.rank).astype(ld.boxes.dtype, copy=False)
        with e.lock:                                                   # 同じセッションへの同時の呼び出しは順番に
            try:
                masks, iou = ld.dec.run([ld.masks_out, ld.iou_out], feed)
            except Exception as ex:  # noqa: BLE001
                raise ApiError(500, "engine_failed", f"切り出しの推論に失敗しました（{type(ex).__name__}）") from ex
        masks = np.asarray(masks, dtype=np.float32)
        if masks.ndim < 3:
            raise ApiError(500, "engine_failed", f"切り出しの出力の形が想定と違います（{masks.shape}）")
        mh, mw = masks.shape[-2:]
        masks = masks.reshape(-1, mh, mw)
        iou = np.asarray(iou, dtype=np.float32).reshape(-1)
        k = min(masks.shape[0], iou.shape[0])
        return masks[:k], iou[:k]

    @staticmethod
    def choose(n_points: int, has_box: bool, iou: np.ndarray) -> int:
        """自信（iou）が一番高い候補。実機（SAM 2.1 Small ONNX）では 0 番目は「1 つだけ返す」用の枝で、箱では自信 0.36・
        顔の点が入らなかった。1 番目が 0.81〜0.86 で頭全体。点が複数・箱でも自信の最大を採るのが一番外れなかった。"""
        return int(np.argmax(iou))

    @staticmethod
    def area_order(logits: np.ndarray) -> list[int]:
        """候補の番号を、面積（ロジット > 0 の画素数）の小さい順に並べた物。同じ面積は元の並びのまま。"""
        areas = (logits > 0).reshape(logits.shape[0], -1).sum(axis=1)
        return [int(i) for i in np.argsort(areas, kind="stable")]

    def predict(self, session_id: str, points: list[tuple[float, float, int]],
                box: tuple[float, float, float, float] | None, png: bool = False,
                choice: int | None = None) -> tuple[Image.Image | bytes, dict]:
        """元画像と同じ大きさの 'L'（255 = 選んだ所）と info。png=True なら PNG のバイト列（保存まで同じ 1 本の中で行う）。
        候補は予測 IoU が MIN_CHOICE_SCORE 未満の物を外し（自信が最大の候補は残す）、残りを面積の小さい順に 0..choices-1 と番号を振る。choice が None なら自信が最大の候補を採り、その番号を info["choice"] に返す。
        choice が範囲の外なら 422。"""
        t0 = time.monotonic()
        self.require()
        e = self.get_entry(session_id)
        if not points and box is None:
            raise bad_params("点か箱が必要です")
        with self._predict_gate:
            logits, iou = self._decode(e, points, box)
            best = self.choose(len(points), box is not None, iou)
            order = [j for j in self.area_order(logits)                    # 自信が低すぎる候補は外す（最大の候補は必ず残す）
                     if j == best or float(iou[j]) >= MIN_CHOICE_SCORE]
            if choice is None:
                i = best
                rank = order.index(i)
            elif 0 <= choice < len(order):
                rank = choice
                i = order[rank]
            else:
                raise ApiError(422, "bad_params", f"choice は 0〜{len(order) - 1} の整数です")
            mask = self._to_mask(logits[i], e)
            if png:
                import io
                buf = io.BytesIO()
                mask.save(buf, format="PNG", compress_level=1)
                mask = buf.getvalue()
                del buf
        info = {"engine": SEGMENT_ENGINE, "device": "cpu", "ms": int(round((time.monotonic() - t0) * 1000)),
                "score": round(float(iou[i]), 4), "choices": len(order), "choice": rank}
        return mask, info

    @staticmethod
    def _upsample(logit: np.ndarray, e: Entry) -> np.ndarray:
        big = Image.fromarray(np.ascontiguousarray(logit, dtype=np.float32), mode="F").resize(
            (e.width, e.height), Image.Resampling.BILINEAR)
        return np.asarray(big)

    def _to_mask(self, logit: np.ndarray, e: Entry) -> Image.Image:
        big = np.clip(self._upsample(logit, e), -30.0, 30.0)
        m = np.rint(255.0 / (1.0 + np.exp(-big))).astype(np.uint8)       # sigmoid × 255（縁をなめらかに残す）
        if e.alpha is not None:
            m[e.alpha == 0] = 0
        return Image.fromarray(m, mode="L")

    # ---- 自動の候補 ----------------------------------------------------------------
    def auto(self, session_id: str, max_n: int, canceled: Callable[[], bool] = lambda: False,
             progress: Callable[[float], None] = lambda p: None) -> tuple[Image.Image, int] | None:
        """番号の絵（'L'・0 = なし・1..N = 面積の大きい順）と個数。中止されたら None。"""
        self.require()
        e = self.get_entry(session_id)
        w, h = e.width, e.height
        step = max(w, h) / AUTO_GRID
        xs = [(i + 0.5) * step for i in range(max(1, math.ceil(w / step - 1e-9))) if (i + 0.5) * step < w]
        ys = [(i + 0.5) * step for i in range(max(1, math.ceil(h / step - 1e-9))) if (i + 0.5) * step < h]
        grid = [(x, y) for y in ys for x in xs]
        if e.alpha is not None:
            grid = [(x, y) for x, y in grid if e.alpha[min(h - 1, int(y)), min(w - 1, int(x))] > 0]
        subject = self._subject256(e)
        cands: list[tuple[float, np.ndarray]] = []
        for n, (x, y) in enumerate(grid):
            if canceled():
                return None
            logits, iou = self._decode(e, [(x, y, 1)], None)
            i = self.choose(1, False, iou)
            if float(iou[i]) >= AUTO_MIN_SCORE:
                cands.append((float(iou[i]), logits[i]))
            progress(0.85 * (n + 1) / max(1, len(grid)))
        picked = self._select(cands, subject, max_n)
        sels = []
        for lg in picked:
            if canceled():
                return None
            sel = self._upsample(lg, e) > 0
            if e.alpha is not None:
                sel &= e.alpha > 0
            sels.append(sel)
        sels = self._drop_hidden(sels)                                   # 大きい物から塗る（小さい物が上に残る）→ ほぼ隠れた物は落とす
        label = np.zeros((h, w), dtype=np.uint8)
        for rank, sel in enumerate(sels, start=1):
            label[sel] = rank
            progress(0.85 + 0.15 * rank / max(1, len(sels)))
        return Image.fromarray(label, mode="L"), len(sels)

    @staticmethod
    def _drop_hidden(sels: list[np.ndarray]) -> list[np.ndarray]:
        """番号順（後ほど上）に塗ったとき、元の面積に対して見える面積が AUTO_MIN_VISIBLE 未満の候補を落とす。残りは詰めて返す。"""
        if not sels:
            return sels
        top = np.full(sels[0].shape, -1, dtype=np.int16)
        for i, sel in enumerate(sels):
            top[sel] = i
        return [sel for i, sel in enumerate(sels)
                if int(sel.sum()) > 0 and int((top == i).sum()) >= AUTO_MIN_VISIBLE * int(sel.sum())]

    @staticmethod
    def _subject256(e: Entry) -> np.ndarray:
        if e.alpha is None:
            return np.ones((256, 256), dtype=bool)
        a = Image.fromarray(((e.alpha > 0) * 255).astype(np.uint8), mode="L").resize((256, 256), Image.Resampling.BOX)
        return np.asarray(a) >= 128

    @staticmethod
    def _select(cands: list[tuple[float, np.ndarray]], subject: np.ndarray, max_n: int) -> list[np.ndarray]:
        """重なり（IoU > 0.8）は自信の高い方を残す → 被写体の 0.5% 未満を捨てる → 面積の大きい順に max_n 個。"""
        if not cands:
            return []
        cands = sorted(cands, key=lambda c: -c[0])
        m = np.stack([(c[1] > 0) & subject for c in cands]).reshape(len(cands), -1).astype(np.float32)
        area = m.sum(axis=1)
        inter = m @ m.T
        subj = float(subject.sum())
        kept: list[int] = []
        for i in range(len(cands)):
            if area[i] <= 0 or area[i] < AUTO_MIN_AREA * subj:
                continue
            if any(inter[i, j] / (area[i] + area[j] - inter[i, j]) > AUTO_DUP_IOU for j in kept):
                continue
            kept.append(i)
        kept.sort(key=lambda i: -area[i])
        return [cands[i][1] for i in kept[:max_n]]
