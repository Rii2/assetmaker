"""設定: config.default.toml → config.local.toml → 環境変数 ASSETMAKER_AI_*。"""

from __future__ import annotations

import os
import tomllib
from dataclasses import dataclass, field, fields
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent          # ai-server/
DEFAULT_ORIGINS = (
    "http://127.0.0.1:5180", "http://localhost:5180",
    "http://127.0.0.1:5173", "http://localhost:5173",
)
ENV_PREFIX = "ASSETMAKER_AI_"
LOOPBACK_BINDS = ("127.0.0.1", "::1", "localhost")


def ensure_loopback(host: str) -> None:
    """bind 先はループバックだけ。0.0.0.0 などは設定や環境変数でも通さない。"""
    if str(host).strip().lower() not in LOOPBACK_BINDS:
        raise ValueError(f"host は {' / '.join(LOOPBACK_BINDS)} のどれかだけです（{host!r} では起動しません）")


@dataclass
class Config:
    host: str = "127.0.0.1"
    port: int = 5181
    extra_origins: list[str] = field(default_factory=list)
    realcugan_exe: str = ""
    realcugan_models: str = ""
    realesrgan_exe: str = ""
    realesrgan_models: str = ""
    matte_model: str = ""               # isnet-anime.onnx の場所（AI の切り抜き。取りに行かない）
    matte_threads: int = 0              # 0 = 機械のコア数の半分
    models_dir: str = ""                # 取り込んだモデル（SAM 2.1 など）の置き場。空なら ai-server/.run/models
    segment_model: str = "sam2.1-hiera-small"   # 切り出しに使うモデルの id（models.py の登録簿）
    segment_threads: int = 0            # 0 = 機械のコア数の半分
    inpaint_model: str = "lama-manga"   # 隠れた所の描き足しに使うモデルの id（models.py の登録簿）
    inpaint_threads: int = 0            # 0 = 機械のコア数の半分
    rife_exe: str = ""                  # 中割り（rife-ncnn-vulkan）の実行ファイル
    rife_models: str = ""               # rife-v4.6 などのモデルのフォルダの親
    rife_model: str = "rife-v4.6"       # 使うモデルのフォルダ名（時刻 -s を使えるのは v4 系だけ）
    voice_url: str = "http://127.0.0.1:10101"   # 声のエンジン（AivisSpeech 10101 / VOICEVOX 50021）。ループバックだけ
    face_python: str = ""               # 顔を読む別の Python（MediaPipe の入った python.exe）。空なら顔は読めない
    face_model: str = ""                # face_landmarker の .task の場所（取りに行かない）
    comfy_url: str = "http://127.0.0.1:8188"    # ComfyUI（ToonCrafter などを GPU で動かす所）。ループバックだけ
    comfy_workflows: str = ""           # ComfyUI に流してよいワークフローの置き場。空なら ai-server/comfy-workflows
    seethrough_dir: str = ""            # 1 枚絵の自動パーツ分け（See-through）の置き場。tools/setup-see-through.ps1 が入れる
    seethrough_python: str = ""         # See-through 用の Python。空なら <seethrough_dir>/.venv の物
    seethrough_models: str = ""         # See-through のモデルの置き場（HF_HOME の形）
    autosplit_timeout: float = 3600.0   # 自動パーツ分けだけの上限（秒）。ほかの仕事は job_timeout のまま
    autosplit_need_mb: int = 9000       # これより GPU の空きが少なければ始めない
    autosplit_free_gpu: bool = True     # 空きが足りないとき、分ける間だけ Ollama と AivisSpeech のモデルを GPU から下ろす
    autosplit_guard: bool = True        # AI サーバが急に落ちても元に戻す見張りを付ける（試験では切る）
    ollama_url: str = "http://127.0.0.1:11434"
    gpu_id: int = 0
    nvidia_smi: str = "nvidia-smi"
    oracle_url: str = "http://127.0.0.1:8789"
    oracle_timeout: float = 0.5
    oracle_check: bool = True
    max_input_px: int = 16_000_000
    max_output_px: int = 36_000_000
    max_engine_px: int = 64_000_000     # エンジンが中で作る画素数の上限（x4plus 系は 2/3 倍でも中は 4 倍）
    max_upload_mb: int = 64
    queue_max: int = 8
    job_timeout: float = 600.0
    result_ttl: float = 600.0
    result_keep: int = 8
    work_dir: str = ""
    # 試験用: エンジンの前に付ける起動コマンド（例: [python, fake_engine.py]）。通常は空。
    launch_prefix: list[str] = field(default_factory=list)

    @property
    def origins(self) -> set[str]:
        return set(DEFAULT_ORIGINS) | {o.rstrip("/") for o in self.extra_origins}

    @property
    def models_path(self) -> Path:
        return Path(self.models_dir) if self.models_dir else ROOT / ".run" / "models"

    @property
    def work_path(self) -> Path:
        # エンジンは自分のフォルダを cwd にして動くので、必ず絶対パスにする（相対なら ai-server から）
        return ROOT / self.work_dir if self.work_dir else ROOT / ".run" / "jobs"


def _coerce(name: str, current, raw):
    """環境変数の文字列を、既定値の型に合わせる。"""
    if not isinstance(raw, str):
        return raw
    if isinstance(current, bool):
        return raw.strip().lower() in ("1", "true", "yes", "on")
    if isinstance(current, int):
        return int(raw)
    if isinstance(current, float):
        return float(raw)
    if isinstance(current, list):
        return [s.strip() for s in raw.split(",") if s.strip()]
    return raw


def load_config(root: Path | None = None, env: dict | None = None) -> Config:
    root = root or ROOT
    env = os.environ if env is None else env
    cfg = Config()
    known = {f.name for f in fields(Config)}
    for fname in ("config.default.toml", "config.local.toml"):
        p = root / fname
        if p.is_file():
            data = tomllib.loads(p.read_text(encoding="utf-8-sig"))     # PowerShell 5 や古いメモ帳は BOM を付ける
            for k, v in data.items():
                if k in known:
                    setattr(cfg, k, _coerce(k, getattr(cfg, k), v))
    for k in known:
        raw = env.get(ENV_PREFIX + k.upper())
        if raw is not None and raw != "":
            setattr(cfg, k, _coerce(k, getattr(cfg, k), raw))
    return cfg
