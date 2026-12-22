"""モデルの登録簿と置き場、取り込み（契約 p67 §4.1）。

- 取りに行く URL は、ここの登録簿に書いた物だけ（リクエストから URL を受け取らない）。https だけ。リダイレクト先は許すホストだけ。
- パスは「置き場 / モデルの id / ファイル名」を登録簿から組み立てるだけ。リクエストの文字列はパスに使わない。
- 受け取る大きさは登録簿のバイト数まで。一時ファイル（同じフォルダの .part）へ書き、大きさと sha256 が合ってから置き換える。
- 取得の関数（Fetcher）と許すホスト（FetchPolicy）は差し替えられる（試験は偽の取得元で行う）。
"""

from __future__ import annotations

import errno
import hashlib
import http.client
import os
import re
import shutil
import urllib.request
from dataclasses import dataclass
from pathlib import Path
from typing import Callable, Protocol
from urllib.parse import urljoin, urlsplit

from .config import Config
from .engines import owner_alive
from .errors import ApiError

ALLOWED_HOSTS = ("huggingface.co", "*.huggingface.co", "*.hf.co")
CHUNK = 1 << 20
DISK_MARGIN = 64 * 1024 * 1024          # 空きは「これから取る分 + 64MB」以上あること
CHUNK_READ = 64 * 1024                   # 1 回に読む大きさ（遅い回線でも中止が早く効く）
PROGRESS_STEP = 1 << 20                  # 進み具合の通知の間引き
_HOST_OK = re.compile(r"^[a-z0-9.-]+$")
_SAFE_NAME = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]*$")


def download_failed(msg: str) -> ApiError:
    return ApiError(502, "download_failed", msg)


@dataclass(frozen=True)
class ModelFile:
    name: str            # 置き場の中のファイル名（フラット）
    bytes: int
    sha256: str
    url: str


@dataclass(frozen=True)
class ModelSpec:
    id: str
    title: str
    purpose: str
    license: str
    source: str
    files: tuple[ModelFile, ...]

    def __post_init__(self) -> None:
        for n in (self.id, *(f.name for f in self.files)):
            if not _SAFE_NAME.match(n) or ".." in n:
                raise ValueError(f"登録簿の名前が安全ではありません: {n!r}")

    @property
    def bytes(self) -> int:
        return sum(f.bytes for f in self.files)


def _hf(repo: str, rev: str, files: tuple[tuple[str, int, str], ...], sub: str = "onnx/") -> tuple[ModelFile, ...]:
    return tuple(ModelFile(n, b, h, f"https://huggingface.co/{repo}/resolve/{rev}/{sub}{n}") for n, b, h in files)


# 値は 2026-12-18 に Hugging Face の tree API で確かめた物（revision を固定。main は使わない）。docs/assetmaker/p6-models.md
REGISTRY: dict[str, ModelSpec] = {
    "sam2.1-hiera-small": ModelSpec(
        "sam2.1-hiera-small", "SAM 2.1 Small", "segment", "Apache-2.0",
        "https://huggingface.co/onnx-community/sam2.1-hiera-small-ONNX",
        _hf("onnx-community/sam2.1-hiera-small-ONNX", "e0218acf80c8609ba2c7e53ef9666927653193fa", (
            ("vision_encoder.onnx", 467_440, "aacf1f7137bb6fffcf6bf166abcfabe28f57a76059254f3fb611c4a64a208119"),
            ("vision_encoder.onnx_data", 162_476_288, "260fd1f0a34e72a3dc79a739e563b4facc0ba75504818b433a1f808e66637456"),
            ("prompt_encoder_mask_decoder.onnx", 213_114, "079c59b261f723ff5c6a125e69b0170a957b21c58738c28d2b0394ecd0587d7f"),
            ("prompt_encoder_mask_decoder.onnx_data", 20_958_208,
             "f9e59a584ab8ced21fa812c211bc01084204db1c9e92a5ef4fb3a49972b4e864"),
        ))),
    "sam2.1-hiera-tiny": ModelSpec(
        "sam2.1-hiera-tiny", "SAM 2.1 Tiny", "segment", "Apache-2.0",
        "https://huggingface.co/onnx-community/sam2.1-hiera-tiny-ONNX",
        _hf("onnx-community/sam2.1-hiera-tiny-ONNX", "b9034919d2d898944252ac8984061e0efa48ed21", (
            ("vision_encoder.onnx", 354_238, "4f30aacd3aaefbca81a0b7fe4c1fc96345570ea0a6f80ced599493d1b3be2e8c"),
            ("vision_encoder.onnx_data", 134_084_864, "e83df9866a5afe68ea7f0f721f18f65137fc3acbf0da1c74e946d363e09c69cc"),
            ("prompt_encoder_mask_decoder.onnx", 213_114, "874414704c5d686db7d206a35f6e15d26563d50c8c4468fccc6739bd7e491dcf"),
            ("prompt_encoder_mask_decoder.onnx_data", 20_958_208,
             "e9874d900dd4134ed60eab1e97910327c2419e0b2954485d8fd6e7f1a1470f47"),
        ))),
    # 隠れた所の描き足し。重みは dreMaz/AnimeMangaInpainting（MIT・big-lama を漫画とアニメの絵 30 万枚で追加学習）を
    # mayocream が ONNX にした物（Apache-2.0）。値は 2026-12-21 に Hugging Face の LFS の指し示し（raw）で確かめた。docs/assetmaker/top3-contract.md §1
    "lama-manga": ModelSpec(
        "lama-manga", "LaMa（アニメ・漫画向け）", "inpaint", "Apache-2.0（重み MIT）",
        "https://huggingface.co/mayocream/lama-manga-onnx",
        _hf("mayocream/lama-manga-onnx", "d306b6b639576677fef3239261a4a145c21efecf", (
            ("lama-manga.onnx", 207_482_644, "4512adab295ee5a5e02ccd1bdf8d45dccbac88309d9cff1532ffd5de876f02a4"),
        ), sub="")),
}

# 用途ごとに「使う」モデルを決める設定の名前（listing の active に使う）
ACTIVE_SETTING = {"segment": "segment_model", "inpaint": "inpaint_model"}


# ---- 取得先の検査と取得 ----------------------------------------------------------------
class FetchPolicy:
    """URL を取りに行ってよいか。最初の URL にもリダイレクト先にも同じ検査をする。"""

    def __init__(self, hosts: tuple[str, ...] = ALLOWED_HOSTS, https_only: bool = True):
        self.hosts = tuple(h.lower() for h in hosts)
        self.https_only = https_only

    def host_ok(self, host: str) -> bool:
        host = host.lower()
        if not _HOST_OK.match(host):
            return False
        for h in self.hosts:
            if h.startswith("*."):
                if host.endswith(h[1:]) and len(host) > len(h) - 1:
                    return True
            elif host == h:
                return True
        return False

    def check(self, url: str) -> str:
        try:
            parts = urlsplit(url)
            port = parts.port
        except ValueError as e:
            raise download_failed("取得先の URL が正しくありません") from e
        if parts.scheme not in ("https", "http") or (self.https_only and parts.scheme != "https"):
            raise download_failed("https 以外の取得先は使えません")
        if parts.username or parts.password or "@" in parts.netloc:
            raise download_failed("取得先の URL が正しくありません")
        if self.https_only and port not in (None, 443):
            raise download_failed("取得先のポートが許されていません")
        if not parts.hostname or not _HOST_OK.match(parts.hostname.lower()) or not self.host_ok(parts.hostname):
            raise download_failed(f"許されていない取得先です（{parts.hostname}）")
        return url


class Response(Protocol):
    headers: object

    def read(self, n: int = -1) -> bytes: ...
    def close(self) -> None: ...


class Fetcher(Protocol):
    def open(self, url: str) -> Response: ...


class _PolicyRedirect(urllib.request.HTTPRedirectHandler):
    max_redirections = 5

    def __init__(self, policy: FetchPolicy):
        self.policy = policy

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        self.policy.check(urljoin(req.full_url, newurl))     # 許されない先なら ApiError（download_failed）で止まる
        return super().redirect_request(req, fp, code, msg, headers, newurl)


class UrllibFetcher:
    """標準ライブラリだけで取る。リダイレクトのたびに policy で検査する。"""

    def __init__(self, policy: FetchPolicy, timeout: float = 30.0):
        self.policy, self.timeout = policy, timeout

    def open(self, url: str) -> Response:
        self.policy.check(url)
        opener = urllib.request.build_opener(_PolicyRedirect(self.policy))
        req = urllib.request.Request(url, headers={"User-Agent": "assetmaker-ai"})
        return opener.open(req, timeout=self.timeout)


# ---- 置き場と取り込み ----------------------------------------------------------------
PART_TAG_RE = re.compile(r"\.([0-9a-f]{16})\.part$")     # job ごとの名前（engines.new_job_id の先頭 16 桁）


class ModelStore:
    def __init__(self, cfg: Config, registry: dict[str, ModelSpec] | None = None,
                 fetcher: Fetcher | None = None, policy: FetchPolicy | None = None,
                 disk_free: Callable[[Path], int] | None = None):
        self.cfg = cfg
        self.registry = registry if registry is not None else REGISTRY
        self.policy = policy or FetchPolicy()
        self.fetcher = fetcher or UrllibFetcher(self.policy)
        self._disk_free = disk_free or (lambda p: shutil.disk_usage(p).free)

    def get(self, model_id: str) -> ModelSpec | None:
        return self.registry.get(model_id)

    def model_dir(self, spec: ModelSpec) -> Path:
        return self.cfg.models_path / spec.id

    def file_path(self, spec: ModelSpec, f: ModelFile) -> Path:
        return self.model_dir(spec) / f.name

    def file_present(self, spec: ModelSpec, f: ModelFile) -> bool:
        p = self.file_path(spec, f)
        try:
            return p.is_file() and p.stat().st_size == f.bytes
        except OSError:
            return False

    def installed(self, spec: ModelSpec) -> bool:
        return all(self.file_present(spec, f) for f in spec.files)

    def listing(self) -> list[dict]:
        return [{
            "id": s.id, "title": s.title, "purpose": s.purpose, "license": s.license, "source": s.source,
            "bytes": s.bytes, "installed": self.installed(s), "active": s.id == getattr(self.cfg, ACTIVE_SETTING.get(s.purpose, ""), None),
            "files": [{"name": f.name, "bytes": f.bytes, "present": self.file_present(s, f)} for f in s.files],
        } for s in self.registry.values()]

    def _file_ok(self, spec: ModelSpec, f: ModelFile) -> bool:
        """置いてある物の大きさと sha256 が合うか（取り込みの『既にある』判定）。"""
        if not self.file_present(spec, f):
            return False
        h = hashlib.sha256()
        with self.file_path(spec, f).open("rb") as fp:
            while chunk := fp.read(CHUNK):
                h.update(chunk)
        return h.hexdigest() == f.sha256

    def sweep_parts(self, spec: ModelSpec) -> int:
        """置き場に残った古い .part を消す（モデルのフォルダの直下で、登録簿のファイル名で始まり .part で終わる物だけ）。"""
        d = self.model_dir(spec)
        n = 0
        if not d.is_dir():
            return 0
        for p in d.iterdir():
            if p.is_file() and p.name.endswith(".part") and any(p.name.startswith(f.name) for f in spec.files):
                tag = PART_TAG_RE.search(p.name)
                if tag and int(tag[1][:8], 16) != os.getpid() and owner_alive(tag[1]):
                    continue                    # 別の AI サーバが今取り込んでいる物
                try:
                    p.unlink()
                    n += 1
                except OSError:
                    pass
        return n

    def install(self, spec: ModelSpec, cancelled: Callable[[], bool],
                progress: Callable[[int, int], None], tag: str = "") -> bool:
        """全ファイルをそろえる。中止されたら False。失敗は ApiError（download_failed / checksum_mismatch / disk_full）。"""
        total = spec.bytes
        d = self.model_dir(spec)
        try:
            d.mkdir(parents=True, exist_ok=True)
        except OSError as e:
            raise ApiError(500, "download_failed", "モデルの置き場を作れませんでした") from e
        todo = []
        done = 0
        for f in spec.files:
            if cancelled():
                return False
            if self._file_ok(spec, f):
                done += f.bytes
            else:
                todo.append(f)
        progress(done, total)
        if not todo:
            return True
        need = sum(f.bytes for f in todo) + DISK_MARGIN
        try:
            free = self._disk_free(d)
        except OSError:
            free = need
        if free < need:
            raise ApiError(507, "disk_full", f"空きが足りません（あと {need // 1_000_000} MB 必要です）")
        for f in todo:
            if not self._download(spec, f, done, total, cancelled, progress, tag):
                return False
            done += f.bytes
            progress(done, total)
        return True

    def _download(self, spec: ModelSpec, f: ModelFile, base: int, total: int,
                  cancelled: Callable[[], bool], progress: Callable[[int, int], None], tag: str = "") -> bool:
        dest = self.file_path(spec, f)
        part = dest.with_name(f"{dest.name}.{tag}.part" if tag else dest.name + ".part")   # job ごとの名前（古いスレッドと衝突しない）
        self.policy.check(f.url)
        ok = False
        resp = None
        try:
            try:
                resp = self.fetcher.open(f.url)
                clen = resp.headers.get("Content-Length") if resp.headers is not None else None
                if clen is not None and str(clen).isdigit() and int(clen) > f.bytes:
                    raise download_failed("取得先のファイルが想定より大きいので止めました")
                h = hashlib.sha256()
                got = 0
                last = 0
                with part.open("wb") as out:
                    while True:
                        if cancelled():
                            return False
                        chunk = resp.read(CHUNK_READ)
                        if not chunk:
                            break
                        got += len(chunk)
                        if got > f.bytes:
                            raise download_failed("想定より大きく届いたので止めました")
                        h.update(chunk)
                        out.write(chunk)
                        if got - last >= PROGRESS_STEP:
                            last = got
                            progress(base + got, total)
            except ApiError:
                raise
            except OSError as e:           # URLError・タイムアウト・接続切れ・書き込み失敗を含む
                if e.errno == errno.ENOSPC:
                    raise ApiError(507, "disk_full", "空きが足りません") from e
                raise download_failed("途中で切れました。もう一度試してください") from e
            except http.client.HTTPException as e:
                raise download_failed("途中で切れました。もう一度試してください") from e
            if got != f.bytes:
                raise download_failed("途中で切れました。もう一度試してください")
            if h.hexdigest() != f.sha256:
                raise ApiError(502, "checksum_mismatch", "ファイルが壊れています（照合が合いません）")
            os.replace(part, dest)
            ok = True
            return True
        finally:
            if resp is not None:
                try:
                    resp.close()
                except Exception:   # noqa: BLE001
                    pass
            if not ok:
                part.unlink(missing_ok=True)

