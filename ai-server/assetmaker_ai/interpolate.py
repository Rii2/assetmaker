"""手描きのコマの中割り（rife-ncnn-vulkan を子プロセスで呼ぶ）。契約 docs/assetmaker/top3-contract.md §3。

- 隣り合う 2 枚のあいだに between 枚を作る。時刻は j / (between + 1)（j = 1..between）。1 回の呼び出しで 1 枚（-0 -1 -s）。
- RIFE はアルファを見ない。透明な所があるコマは、白地と黒地に重ねた 2 本を作って中割りし、2 本の差からアルファと色を戻す
  （白地 W・黒地 B: α = 1 − (W − B)、色 = B / α）。どちらも同じ動きを推定するので、線の位置はそろう。
- 結果は全部のコマ（元のコマを含む）を格子に並べた 1 枚の PNG（列の数 = 横幅が 8192 に収まる数・情報の cols）。
引数は白リストの値と設定の値だけから組み立てる（クライアントの文字列はコマンドに入らない）。
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from pathlib import Path

import numpy as np
from PIL import Image

from .config import Config

RIFE_ENGINE = "rife"
BETWEEN_RANGE = (1, 7)
FRAMES_RANGE = (2, 24)
MAX_OUT_FRAMES = 120
_SAFE_MODEL = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]*$")


def rife_status(cfg: Config) -> tuple[bool, str | None]:
    """(使えるか, 使えない理由)"""
    if not cfg.rife_exe or not Path(cfg.rife_exe).is_file():
        return False, "RIFE（rife-ncnn-vulkan）の実行ファイルが見つかりません"
    if not _SAFE_MODEL.match(cfg.rife_model or "") or ".." in cfg.rife_model:
        return False, "rife_model の名前が正しくありません"
    d = model_dir(cfg)
    if not (d / "flownet.param").is_file() or not (d / "flownet.bin").is_file():
        return False, f"RIFE のモデル（{cfg.rife_model}）が見つかりません"
    return True, None


def rife_health(cfg: Config) -> dict:
    ok, reason = rife_status(cfg)
    return {"available": ok, "engine": RIFE_ENGINE, "model": cfg.rife_model, "devices": ["gpu", "cpu"],
            "between": list(BETWEEN_RANGE), "frames": list(FRAMES_RANGE), "max_out_frames": MAX_OUT_FRAMES, "reason": reason}


def model_dir(cfg: Config) -> Path:
    base = Path(cfg.rife_models) if cfg.rife_models else Path(cfg.rife_exe).parent
    return base / cfg.rife_model


def timesteps(between: int) -> list[float]:
    return [j / (between + 1) for j in range(1, between + 1)]


def out_count(frames: int, between: int) -> int:
    return (frames - 1) * (between + 1) + 1


def build_command(cfg: Config, a: Path, b: Path, out: Path, t: float, device: str) -> list[str]:
    """1 組・1 時刻の呼び出し。t は 0 < t < 1。"""
    t = float(t)
    if not 0.0 < t < 1.0:
        raise ValueError("t は 0 と 1 のあいだです")
    gpu = "-1" if device == "cpu" else str(int(cfg.gpu_id))
    # 出力の形式は out の拡張子（.png）で決まる（-f は連番のときの名前の型なので渡さない）
    args = ["-0", str(a), "-1", str(b), "-o", str(out), "-s", f"{t:.6f}", "-m", str(model_dir(cfg)), "-g", gpu]
    return [*cfg.launch_prefix, str(Path(cfg.rife_exe)), *args]


def has_alpha(frames: list[Image.Image]) -> bool:
    for im in frames:
        if im.mode == "RGBA" and np.asarray(im.getchannel("A")).min() < 255:
            return True
    return False


def on_background(im: Image.Image, value: int) -> Image.Image:
    """RGBA を value（0 か 255）の灰色の地に重ねた RGB。"""
    base = Image.new("RGBA", im.size, (value, value, value, 255))
    base.alpha_composite(im.convert("RGBA"))
    return base.convert("RGB")


def recover_alpha(white: Image.Image, black: Image.Image) -> Image.Image:
    """白地と黒地の 2 枚からアルファと色を戻す（α = 1 − (W − B)・色 = B / α）。"""
    W = np.asarray(white.convert("RGB"), dtype=np.float32) / 255.0
    B = np.asarray(black.convert("RGB"), dtype=np.float32) / 255.0
    alpha = np.clip(1.0 - (W - B).mean(axis=2), 0.0, 1.0)
    safe = np.maximum(alpha, 1e-3)[..., None]
    rgb = np.clip(B / safe, 0.0, 1.0)
    rgb[alpha < 1.0 / 255.0] = 0.0
    out = np.dstack([np.rint(rgb * 255), np.rint(alpha * 255)]).astype(np.uint8)
    return Image.fromarray(out, mode="RGBA")


GRID_MAX_SIDE = 8192


def grid_cols(n: int, w: int) -> int:
    """格子の列の数（横幅が GRID_MAX_SIDE に収まる範囲で多く・最低 1）。"""
    return max(1, min(n, GRID_MAX_SIDE // max(1, w)))


def grid(frames: list[Image.Image], cols: int | None = None) -> Image.Image:
    """左上から右へ、行を折り返して並べた 1 枚（コマ k は (k % cols, k // cols)）。"""
    w, h = frames[0].size
    cols = cols or grid_cols(len(frames), w)
    rows = -(-len(frames) // cols)
    out = Image.new("RGBA", (w * cols, h * rows), (0, 0, 0, 0))
    for i, f in enumerate(frames):
        out.paste(f.convert("RGBA"), ((i % cols) * w, (i // cols) * h))
    return out


@dataclass(frozen=True)
class InterpParams:
    between: int
    frames: int
    alpha: bool
    width: int
    height: int

    @property
    def calls(self) -> int:
        return (self.frames - 1) * self.between * (2 if self.alpha else 1)
