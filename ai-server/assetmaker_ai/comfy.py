"""ComfyUI への橋渡し（docs/assetmaker/more-contract.md §4）。

利用者の PC（GPU のある所）で動いている ComfyUI に、利用者が置いたワークフローだけを流す。
ToonCrafter（中割りの生成）・ControlNet・IC-Light など、24GB 級の GPU や PyTorch の要る物はこちらで動かさず、
ComfyUI 側で動かす。ai-server はモデルを持たない。

- ワークフロー = comfy_workflows のフォルダの `<id>.json`（ComfyUI の「API 形式で保存」した物）だけ。
  文字列の値がちょうど "{{image}}"・"{{image2}}"・"{{prompt}}"・"{{negative}}"・"{{seed}}"・"{{checkpoint}}"・"{{denoise}}" の所を差し替える。
  先頭の "_assetmaker": {"name", "note", "includes_ends", "mask"} は説明（ComfyUI へは送らない）。mask = 2 枚目が「塗り直す所」の印（白）。
- 目と口の差分（docs/assetmaker/face-contract.md §9）だけは、ComfyUI に初めから入っているノードで組んだ手順 FACE_GRAPH を持つ。
  モデルは利用者の ComfyUI にある物から選ぶ。
- つなぐ先は comfy_url のループバックの http だけ（外へは出さない）。既定のままなら、デスクトップ版の 8000 番も試す。
- 流れ: POST /upload/image → POST /prompt → GET /history/{id} を待つ → GET /view で出力の画像を全部受け取る。
"""

from __future__ import annotations

import io
import json
import re
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
from pathlib import Path
from typing import Callable

from PIL import Image

from .config import ROOT, Config
from .errors import ApiError, bad_params, engine_missing, is_timeout, not_found

COMFY_ENGINE = "comfyui"
LOOPBACK = ("127.0.0.1", "localhost", "::1")
ID_RE = re.compile(r"^[a-z0-9][a-z0-9_-]{0,40}$")
IMAGE_SLOTS = ("image", "image2")
TEXT_SLOTS = ("prompt", "negative")
SLOTS = IMAGE_SLOTS + TEXT_SLOTS + ("seed", "checkpoint", "denoise")
PLACEHOLDER_RE = re.compile(r"^\{\{(image|image2|prompt|negative|seed|checkpoint|denoise)\}\}$")
MAX_WORKFLOW_BYTES = 512 * 1024
MAX_OUTPUTS = 120
TEXT_MAX = 2000
POLL = 1.0
POLL_MISSES = 3                    # 進み具合の問い合わせが続けてこの回数駄目ならあきらめる
META_KEY = "_assetmaker"
DEFAULT_URL = "http://127.0.0.1:8188"
DESKTOP_URL = "http://127.0.0.1:8000"     # ComfyUI のデスクトップ版の既定
CHECKPOINT_MAX = 300
MAX_CHECKPOINTS = 500

# 目と口の差分: 塗った所だけを描き直す（どれも ComfyUI に初めから入っているノード）
FACE_ID = "assetmaker-face"
FACE_GRAPH: dict = {
    "1": {"class_type": "CheckpointLoaderSimple", "inputs": {"ckpt_name": "{{checkpoint}}"}},
    "2": {"class_type": "CLIPTextEncode", "inputs": {"text": "{{prompt}}", "clip": ["1", 1]}},
    "3": {"class_type": "CLIPTextEncode", "inputs": {"text": "{{negative}}", "clip": ["1", 1]}},
    "4": {"class_type": "LoadImage", "inputs": {"image": "{{image}}"}},
    "5": {"class_type": "LoadImage", "inputs": {"image": "{{image2}}"}},
    "6": {"class_type": "ImageToMask", "inputs": {"image": ["5", 0], "channel": "red"}},
    "7": {"class_type": "VAEEncode", "inputs": {"pixels": ["4", 0], "vae": ["1", 2]}},
    "8": {"class_type": "SetLatentNoiseMask", "inputs": {"samples": ["7", 0], "mask": ["6", 0]}},
    "9": {"class_type": "KSampler", "inputs": {
        "seed": "{{seed}}", "steps": 28, "cfg": 6.0, "sampler_name": "euler_ancestral", "scheduler": "normal", "denoise": "{{denoise}}",
        "model": ["1", 0], "positive": ["2", 0], "negative": ["3", 0], "latent_image": ["8", 0]}},
    "10": {"class_type": "VAEDecode", "inputs": {"samples": ["9", 0], "vae": ["1", 2]}},
    "11": {"class_type": "SaveImage", "inputs": {"images": ["10", 0], "filename_prefix": "assetmaker-face"}},
}

# http(method, url, body, headers) -> (status, bytes)。試験で差し替える。
Http = Callable[[str, str, bytes | None, dict], tuple[int, bytes]]


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    """転送（3xx）はたどらない（ループバックの外へ出さない）。3xx はそのまま HTTPError になる。"""

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def _default_http(method: str, url: str, body: bytes | None, headers: dict) -> tuple[int, bytes]:
    req = urllib.request.Request(url, data=body, method=method, headers=headers)
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), _NoRedirect)   # ループバックだけ・proxy は通さない
    try:
        with opener.open(req, timeout=30) as r:
            return r.status, r.read(256 * 1024 * 1024)
    except urllib.error.HTTPError as e:
        return e.code, e.read(256 * 1024)


def workflows_dir(cfg: Config) -> Path:
    return Path(cfg.comfy_workflows) if cfg.comfy_workflows else ROOT / "comfy-workflows"


def comfy_url_status(cfg: Config) -> tuple[bool, str | None]:
    url = (cfg.comfy_url or "").strip()
    if not url:
        return False, "comfy_url が空です（ComfyUI の既定は http://127.0.0.1:8188）"
    p = urllib.parse.urlsplit(url)
    if p.scheme != "http" or (p.hostname or "").lower() not in LOOPBACK or p.username or p.password:
        return False, "comfy_url は http://127.0.0.1:ポート の形だけです（この PC の ComfyUI にだけつなぎます）"
    if p.path not in ("", "/") or p.query or p.fragment:
        return False, "comfy_url にパスは付けません（http://127.0.0.1:8188 の形）"
    return True, None


def _placeholders(graph: dict) -> set[str]:
    found: set[str] = set()

    def walk(v) -> None:
        if isinstance(v, str):
            m = PLACEHOLDER_RE.match(v)
            if m:
                found.add(m.group(1))
        elif isinstance(v, dict):
            for x in v.values():
                walk(x)
        elif isinstance(v, list):
            for x in v:
                walk(x)

    walk(graph)
    return found


def load_workflow(cfg: Config, wf_id: str) -> tuple[dict, dict]:
    """(送るグラフ, 説明)。id は決まった形だけ・フォルダの中の物だけ。"""
    if not isinstance(wf_id, str) or not ID_RE.match(wf_id):
        raise not_found("そのワークフローはありません")
    d = workflows_dir(cfg)
    path = d / f"{wf_id}.json"
    if wf_id == FACE_ID and not path.is_file():
        return json.loads(json.dumps(FACE_GRAPH)), {"name": "目と口の差分", "mask": True}
    try:
        if path.resolve().parent != d.resolve() or not path.is_file():
            raise not_found("そのワークフローはありません")
        raw = path.read_bytes()
    except OSError as e:
        raise not_found("そのワークフローはありません") from e
    if len(raw) > MAX_WORKFLOW_BYTES:
        raise bad_params(f"ワークフロー {wf_id} が大きすぎます")
    try:
        data = json.loads(raw)
    except (ValueError, RecursionError) as e:
        raise bad_params(f"ワークフロー {wf_id} が JSON ではありません") from e
    if not isinstance(data, dict):
        raise bad_params(f"ワークフロー {wf_id} の形が正しくありません")
    meta = data.pop(META_KEY, None)
    meta = meta if isinstance(meta, dict) else {}
    if "nodes" in data and "links" in data:
        raise bad_params(f"ワークフロー {wf_id} は画面用の形です。ComfyUI の「API 形式で保存」で書き出した物を置いてください")
    if not data or not all(isinstance(v, dict) and "class_type" in v for v in data.values()):
        raise bad_params(f"ワークフロー {wf_id} の形が正しくありません（API 形式の JSON が要ります）")
    return data, meta


def list_workflows(cfg: Config) -> list[dict]:
    d = workflows_dir(cfg)
    out: list[dict] = []
    try:
        names = sorted(p.stem for p in d.glob("*.json") if p.is_file())
    except OSError:
        return []
    for wf_id in names:
        if not ID_RE.match(wf_id):
            continue
        try:
            graph, meta = load_workflow(cfg, wf_id)
        except ApiError:
            continue
        inputs = sorted(_placeholders(graph), key=SLOTS.index)
        if not any(s in inputs for s in IMAGE_SLOTS):
            continue                    # 絵を入れない物は扱わない
        item = {
            "id": wf_id,
            "name": str(meta.get("name") or wf_id)[:60],
            "note": str(meta.get("note") or "")[:200],
            "inputs": inputs,
            "includes_ends": bool(meta.get("includes_ends", True)),
        }
        if meta.get("mask") is True:
            item["mask"] = True         # 2 枚目は「塗り直す所」。中割りには出さない
        out.append(item)
    return out


def comfy_health(cfg: Config) -> dict:
    ok, reason = comfy_url_status(cfg)
    return {"available": ok, "reason": reason, "workflows": len(list_workflows(cfg)) if ok else 0}


def parse_comfy_params(raw: str) -> dict:
    try:
        p = json.loads(raw or "{}")
    except (ValueError, TypeError, RecursionError) as e:
        raise bad_params("params が JSON ではありません") from e
    if not isinstance(p, dict) or set(p) - {"workflow", "prompt", "negative", "seed", "checkpoint", "denoise"}:
        raise bad_params("params の項目が正しくありません（workflow・prompt・negative・seed・checkpoint・denoise）")
    wf = p.get("workflow")
    if not isinstance(wf, str) or not ID_RE.match(wf):
        raise bad_params("workflow が正しくありません")
    out: dict = {"workflow": wf}
    for k in TEXT_SLOTS:
        v = p.get(k, "")
        if not isinstance(v, str) or len(v) > TEXT_MAX:
            raise bad_params(f"{k} は {TEXT_MAX} 文字までの文字列です")
        out[k] = v
    seed = p.get("seed", 0)
    if isinstance(seed, bool) or not isinstance(seed, int) or not 0 <= seed < 2**53:
        raise bad_params("seed は 0 以上の整数です")
    out["seed"] = seed
    if "checkpoint" in p:
        ck = p["checkpoint"]
        if not isinstance(ck, str) or not ck or len(ck) > CHECKPOINT_MAX or any(ord(c) < 32 for c in ck):
            raise bad_params("checkpoint が正しくありません")
        out["checkpoint"] = ck
    if "denoise" in p:
        dn = p["denoise"]
        if isinstance(dn, bool) or not isinstance(dn, (int, float)) or not 0.05 <= dn <= 1:
            raise bad_params("denoise は 0.05〜1 の数です")
        out["denoise"] = float(dn)
    return out


def fill(graph: dict, values: dict) -> dict:
    """{{…}} を値に差し替えた写し。seed と denoise は数・ほかは文字列。"""
    def sub(v):
        if isinstance(v, str):
            m = PLACEHOLDER_RE.match(v)
            if m and m.group(1) in values:
                return values[m.group(1)]
            return v
        if isinstance(v, dict):
            return {k: sub(x) for k, x in v.items()}
        if isinstance(v, list):
            return [sub(x) for x in v]
        return v
    return sub(graph)


def _multipart(fields: dict[str, str], file_field: str, filename: str, data: bytes) -> tuple[bytes, str]:
    boundary = "----assetmaker" + uuid.uuid4().hex
    parts: list[bytes] = []
    for k, v in fields.items():
        parts.append(f'--{boundary}\r\nContent-Disposition: form-data; name="{k}"\r\n\r\n{v}\r\n'.encode())
    parts.append(f'--{boundary}\r\nContent-Disposition: form-data; name="{file_field}"; filename="{filename}"\r\n'
                 f"Content-Type: image/png\r\n\r\n".encode() + data + b"\r\n")
    parts.append(f"--{boundary}--\r\n".encode())
    return b"".join(parts), f"multipart/form-data; boundary={boundary}"


def _checkpoint_names(info) -> list[str]:
    """/object_info/CheckpointLoaderSimple の返事から名前を取り出す。ComfyUI でない相手の返事なら engine_failed。"""
    try:
        spec = info["CheckpointLoaderSimple"]["input"]["required"]["ckpt_name"]
        names = spec[0] if isinstance(spec[0], list) else spec[1]["options"]
        return [n for n in names if isinstance(n, str) and 0 < len(n) <= CHECKPOINT_MAX][:MAX_CHECKPOINTS]
    except (KeyError, IndexError, TypeError) as e:
        raise ApiError(502, "engine_failed", "ComfyUI のモデルの一覧が読めません") from e


def face_status(cfg: Config, client: "ComfyClient") -> dict:
    """目と口の差分を作れるか。state: ready ／ no_model ／ not_running ／ bad_url。"""
    ok, reason = comfy_url_status(cfg)
    if not ok:
        return {"state": "bad_url", "reason": reason, "checkpoints": [], "workflows": []}
    try:
        names = client.checkpoints()
    except ApiError as e:
        return {"state": "not_running", "reason": e.message, "checkpoints": [], "workflows": []}
    own = [w for w in list_workflows(cfg) if w.get("mask") and w["id"] != FACE_ID and set(IMAGE_SLOTS) <= set(w["inputs"])]
    return {"state": "ready" if names or own else "no_model", "reason": None, "checkpoints": names, "workflows": own}


class ComfyClient:
    def __init__(self, cfg: Config, http: Http | None = None, sleep: Callable[[float], None] = time.sleep,
                 clock: Callable[[], float] = time.monotonic):
        self.cfg, self.http, self.sleep, self.clock = cfg, http or _default_http, sleep, clock
        self._found: str | None = None          # 返事のあったデスクトップ版の場所

    def _base(self) -> str:
        ok, reason = comfy_url_status(self.cfg)
        if not ok:
            raise engine_missing(reason or "ComfyUI につなげません")
        return self._found or self.cfg.comfy_url.strip().rstrip("/")

    def checkpoints(self) -> list[str]:
        """ComfyUI にあるモデルの名前。起動していなければ engine_missing。設定が既定のままなら、デスクトップ版の番号も試す。"""
        ok, reason = comfy_url_status(self.cfg)
        if not ok:
            raise engine_missing(reason or "ComfyUI につなげません")
        own = self.cfg.comfy_url.strip().rstrip("/")
        last: ApiError | None = None
        for base in [own] + ([DESKTOP_URL] if own == DEFAULT_URL else []):
            self._found = None if base == own else base
            try:
                _, data = self._call("GET", "/object_info/CheckpointLoaderSimple")
                return _checkpoint_names(self._json(data, "モデルの一覧"))
            except ApiError as e:
                last = last or e
        self._found = None
        raise last or engine_missing("ComfyUI につなげません")

    def _call(self, method: str, path: str, body: bytes | None = None, headers: dict | None = None,
              ok=(200,)) -> tuple[int, bytes]:
        url = self._base() + path
        try:
            status, data = self.http(method, url, body, headers or {})
        except (OSError, urllib.error.URLError, TimeoutError) as e:
            if is_timeout(e):
                raise ApiError(504, "timeout_job", "ComfyUI から応答がありません（時間切れ）") from e
            raise engine_missing(f"ComfyUI が起動していません（{self._base()}）") from e
        if status not in ok:
            raise ApiError(502, "engine_failed", f"ComfyUI が {status} を返しました")
        return status, data

    def _json(self, data: bytes, what: str):
        try:
            return json.loads(data)
        except ValueError as e:
            raise ApiError(502, "engine_failed", f"ComfyUI の{what}が読めません") from e

    def upload(self, im: Image.Image, name: str) -> str:
        buf = io.BytesIO()
        im.save(buf, format="PNG", compress_level=1)
        body, ctype = _multipart({"overwrite": "true", "type": "input"}, "image", name, buf.getvalue())
        _, data = self._call("POST", "/upload/image", body, {"Content-Type": ctype})
        r = self._json(data, "返事")
        fn, sub = (r or {}).get("name"), (r or {}).get("subfolder") or ""
        if not isinstance(fn, str) or not fn:
            raise ApiError(502, "engine_failed", "ComfyUI に絵を渡せませんでした")
        return f"{sub}/{fn}" if sub else fn

    def queue(self, graph: dict, client_id: str) -> str:
        body = json.dumps({"prompt": graph, "client_id": client_id}).encode("utf-8")
        status, data = self._call("POST", "/prompt", body, {"Content-Type": "application/json"}, ok=(200, 400))
        r = self._json(data, "返事")
        if status == 400:
            err = (r or {}).get("error") or {}
            msg = err.get("message") if isinstance(err, dict) else None
            nodes = (r or {}).get("node_errors") or {}
            first = ""
            for nid, ne in (nodes.items() if isinstance(nodes, dict) else []):
                errs = (ne or {}).get("errors") or []
                if errs and isinstance(errs[0], dict):
                    first = f"（ノード {nid}: {errs[0].get('message', '')} {errs[0].get('details', '')}".rstrip() + "）"
                    break
            raise bad_params(f"ComfyUI がワークフローを受け付けませんでした: {msg or '形が合いません'}{first}"[:300])
        pid = (r or {}).get("prompt_id")
        if not isinstance(pid, str) or not pid:
            raise ApiError(502, "engine_failed", "ComfyUI の返事が読めません")
        return pid

    def cancel(self, pid: str) -> None:
        # 待ちから外す・走っていればその prompt だけ止める（古い ComfyUI は prompt_id を見ずに今の物を止める）
        for path, body in (("/queue", {"delete": [pid]}), ("/interrupt", {"prompt_id": pid})):
            try:
                self.http("POST", self._base() + path, json.dumps(body).encode(), {"Content-Type": "application/json"})
            except (OSError, urllib.error.URLError, TimeoutError, ApiError):
                pass

    def wait(self, pid: str, cancelled: Callable[[], bool], progress: Callable[[float], None]) -> dict | None:
        deadline = self.clock() + self.cfg.job_timeout
        n = misses = 0
        while True:
            if cancelled():
                self.cancel(pid)
                return None
            try:
                _, data = self._call("GET", f"/history/{urllib.parse.quote(pid)}")
            except ApiError as e:
                # 重い計算の間は返事が遅れることがある。続けて駄目なときだけあきらめ、流した物も止める
                misses += 1
                if e.code == "engine_failed" or misses >= POLL_MISSES or self.clock() > deadline:
                    self.cancel(pid)
                    raise
                self.sleep(POLL)
                continue
            misses = 0
            h = self._json(data, "記録")
            item = h.get(pid) if isinstance(h, dict) else None
            if isinstance(item, dict):
                st = item.get("status") or {}
                if isinstance(st, dict) and st.get("status_str") == "error":
                    raise ApiError(502, "engine_failed", "ComfyUI の中で失敗しました（ComfyUI の画面で理由が見られます）")
                if isinstance(st, dict) and st.get("completed") is False:
                    raise ApiError(502, "engine_failed", "ComfyUI の中で止まりました")
                return item.get("outputs") or {}
            if self.clock() > deadline:
                self.cancel(pid)
                raise ApiError(504, "timeout_job", "ComfyUI が時間内に終わりませんでした")
            n += 1
            progress(min(0.85, 0.1 + 0.02 * n))
            self.sleep(POLL)

    def fetch_images(self, outputs: dict) -> list[Image.Image]:
        refs: list[dict] = []
        for nid in sorted(outputs, key=lambda k: (len(str(k)), str(k))):
            node = outputs[nid]
            for im in (node or {}).get("images") or []:
                if isinstance(im, dict) and im.get("type") == "output" and isinstance(im.get("filename"), str):
                    refs.append(im)
        if not refs:
            raise ApiError(502, "engine_failed", "ComfyUI の出力に絵がありません（「画像を保存」のノードが要ります）")
        if len(refs) > MAX_OUTPUTS:
            raise ApiError(413, "too_large", f"ComfyUI の出力が多すぎます（{len(refs)} 枚。上限 {MAX_OUTPUTS} 枚）")
        out: list[Image.Image] = []
        for r in refs:
            q = urllib.parse.urlencode({"filename": r["filename"], "subfolder": r.get("subfolder") or "", "type": "output"})
            _, data = self._call("GET", f"/view?{q}")
            try:
                with Image.open(io.BytesIO(data)) as im:
                    im.load()
                    out.append(im.convert("RGBA"))
            except (OSError, ValueError) as e:
                raise ApiError(502, "engine_failed", "ComfyUI の出力の絵が読めません") from e
        return out

    def run(self, wf_id: str, images: dict[str, Image.Image], params: dict,
            cancelled: Callable[[], bool], progress: Callable[[float], None]) -> list[Image.Image]:
        graph, _meta = load_workflow(self.cfg, wf_id)
        need = _placeholders(graph)
        missing = [s for s in IMAGE_SLOTS if s in need and s not in images]
        if missing:
            raise bad_params(f"このワークフローには絵が {len([s for s in IMAGE_SLOTS if s in need])} 枚要ります")
        if "checkpoint" in need:
            names = self.checkpoints()          # 相手が ComfyUI で、そのモデルがあることを確かめてから絵を渡す
            if params.get("checkpoint") not in names:
                raise bad_params("選んだモデルが ComfyUI にありません。「もう一度調べる」で選び直してください")
        tag = uuid.uuid4().hex[:12]
        values: dict = {"prompt": params.get("prompt", ""), "negative": params.get("negative", ""),
                        "seed": int(params.get("seed", 0)), "denoise": float(params.get("denoise", 0.7)),
                        "checkpoint": params.get("checkpoint", "")}
        for slot in IMAGE_SLOTS:
            if slot in need:
                values[slot] = self.upload(images[slot], f"assetmaker-{tag}-{slot}.png")
                if cancelled():
                    return []
        progress(0.1)
        pid = self.queue(fill(graph, values), "assetmaker-" + tag)
        outputs = self.wait(pid, cancelled, progress)
        if outputs is None or cancelled():
            return []
        return self.fetch_images(outputs)
