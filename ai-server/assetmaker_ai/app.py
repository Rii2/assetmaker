"""HTTP の口（FastAPI）。契約 4.1・4.2。"""

from __future__ import annotations

import json
from contextlib import asynccontextmanager

from fastapi import FastAPI, File, Form, Request, UploadFile
from fastapi.exceptions import RequestValidationError
from fastapi.responses import FileResponse, JSONResponse, Response

from . import API_VERSION, __version__, engines
from .config import Config, ensure_loopback, load_config
from .errors import ApiError, bad_params, engine_missing, forbidden_origin, not_found, too_large
from .gpu import GpuProbe
from .jobs import MATTE_PLAN, JobManager, open_input, open_matte_input
from .matte import MATTE_MODELS, MatteRunner, matte_health, matte_status

PARAM_KEYS = {"mode", "scale", "denoise", "device", "tile", "model"}
LOCAL_HOSTS = {"127.0.0.1", "localhost", "[::1]"}
MAX_PARAMS_BYTES = 4096


def _hostname(h: str) -> str:
    h = h.strip().lower()
    if h.startswith("["):
        return h.split("]")[0] + "]"
    return h.rsplit(":", 1)[0] if ":" in h else h


def build_health(cfg: Config, probe: GpuProbe, manager: JobManager) -> dict:
    engs = {}
    for name in ("realcugan", "realesrgan"):
        ok, reason = engines.engine_status(cfg, name)
        engs[name] = {"available": ok, "cpu": name == "realcugan", "gpu": True, "reason": reason}
    modes = {m: engines.mode_info(cfg, m) for m in engines.MODE_NAMES}
    snap = probe.snapshot()
    return {
        "ok": True, "name": "assetmaker-ai", "version": __version__, "api": API_VERSION,
        "engines": engs, "modes": modes,
        "gpu": {"present": snap["present"], "name": snap["name"], "total_mb": snap["total_mb"],
                "free_mb": snap["free_mb"], "lane": snap["lane"]},
        "limits": {"max_input_px": cfg.max_input_px, "max_output_px": cfg.max_output_px,
                   "max_upload_mb": cfg.max_upload_mb, "max_engine_px": cfg.max_engine_px},
        "queue": manager.counts(),
        "matte": matte_health(cfg),
    }


def parse_params(raw: str) -> dict:
    if len(raw.encode("utf-8", "replace")) > MAX_PARAMS_BYTES:
        raise bad_params("params が長すぎます")
    try:
        p = json.loads(raw)
    except (ValueError, TypeError, RecursionError) as e:
        raise bad_params("params が JSON ではありません") from e
    if not isinstance(p, dict) or set(p) - PARAM_KEYS:
        raise bad_params("params の項目が正しくありません")
    mode = p.get("mode")
    if not isinstance(mode, str) or mode not in engines.MODES:
        raise bad_params("mode は illustration / anime / general のどれかです")
    scale = p.get("scale")
    if isinstance(scale, bool) or not isinstance(scale, int) or scale not in engines.SCALES:
        raise bad_params("scale は 2・3・4 のどれかです")
    denoise = p.get("denoise", "conservative" if mode == "illustration" else "none")
    if not isinstance(denoise, str):
        raise bad_params("denoise が正しくありません")
    device = p.get("device", "auto")
    if not isinstance(device, str) or device not in ("auto", "gpu", "cpu"):
        raise bad_params("device は auto / gpu / cpu のどれかです")
    tile = p.get("tile", 0)
    if isinstance(tile, bool) or not isinstance(tile, int) or (tile != 0 and not 32 <= tile <= 2048):
        raise bad_params("tile は 0（自動）か 32〜2048 です")
    model = p.get("model")
    if model is not None and not isinstance(model, str):
        raise bad_params("model が正しくありません")
    return {"mode": mode, "scale": scale, "denoise": denoise, "device": device, "tile": tile, "model": model}


def create_app(cfg: Config | None = None, probe: GpuProbe | None = None,
               matte_runner: MatteRunner | None = None) -> FastAPI:
    cfg = cfg or load_config()
    ensure_loopback(cfg.host)
    probe = probe or GpuProbe(cfg)
    manager = JobManager(cfg, probe, matte_runner)

    @asynccontextmanager
    async def lifespan(_: FastAPI):
        manager.start()
        yield
        manager.shutdown()

    app = FastAPI(title="assetmaker-ai", version=__version__, lifespan=lifespan,
                  docs_url=None, redoc_url=None, openapi_url=None)
    app.state.cfg, app.state.probe, app.state.manager = cfg, probe, manager

    def err(e: ApiError) -> JSONResponse:
        return JSONResponse(e.body(), status_code=e.status)

    @app.exception_handler(ApiError)
    async def _api_error(_: Request, e: ApiError):
        return err(e)

    @app.exception_handler(RequestValidationError)
    async def _validation(_: Request, __: RequestValidationError):
        return err(bad_params("リクエストの形が正しくありません（image と params が必要です）"))

    @app.middleware("http")
    async def guard(request: Request, call_next):
        # DNS リバインディング避け: Host は自分のループバックだけ
        host = _hostname(request.headers.get("host") or "")
        if host not in LOCAL_HOSTS:
            return err(forbidden_origin("この Host では使えません"))
        origin = request.headers.get("origin")
        if origin is not None and origin.rstrip("/") not in cfg.origins:
            return err(forbidden_origin())
        if request.method == "OPTIONS" and origin is not None:
            resp: Response = Response(status_code=204)
        else:
            clen = request.headers.get("content-length")
            if request.method == "POST" and (clen is None or not clen.isdigit()
                                             or "transfer-encoding" in request.headers):
                # chunked などの長さ不明の本体は受けない（ブラウザの FormData は長さを付ける）
                resp = err(ApiError(411, "bad_params", "リクエストに Content-Length が必要です"))
            elif clen and clen.isdigit() and int(clen) > cfg.max_upload_mb * 1024 * 1024 + 4096:
                resp = err(too_large(f"アップロードが大きすぎます（上限 {cfg.max_upload_mb}MB）"))
            else:
                resp = await call_next(request)
        if origin is not None:
            resp.headers["Access-Control-Allow-Origin"] = origin.rstrip("/")
            resp.headers["Vary"] = "Origin"
            resp.headers["Access-Control-Allow-Methods"] = "GET, POST, DELETE, OPTIONS"
            resp.headers["Access-Control-Allow-Headers"] = request.headers.get(
                "access-control-request-headers", "content-type")
            resp.headers["Access-Control-Max-Age"] = "600"
            resp.headers["Access-Control-Expose-Headers"] = "X-Assetmaker-Info"
        return resp

    @app.get("/api/health")
    def health():
        return build_health(cfg, probe, manager)

    @app.post("/api/restore", status_code=202)
    def restore(image: UploadFile = File(...), params: str = Form(...)):
        # 同期関数（スレッドプール）。画像の展開・nvidia-smi・PNG 保存でイベントループを止めない
        p = parse_params(params)
        data = image.file.read(cfg.max_upload_mb * 1024 * 1024 + 1)
        if len(data) > cfg.max_upload_mb * 1024 * 1024:
            raise too_large(f"アップロードが大きすぎます（上限 {cfg.max_upload_mb}MB）")
        plan = engines.plan_job(cfg, p["mode"], p["scale"], p["denoise"], p["model"])
        img = open_input(cfg, data, p["scale"], plan.native_scale)
        job = manager.submit(plan, p["device"], p["tile"], img)
        return {"job_id": job.id, "state": job.state}

    @app.post("/api/matte", status_code=202)
    def matte(image: UploadFile = File(...), model: str = Form(MATTE_MODELS[0])):
        # 結果 = 入力と同じ大きさの 8bit グレー PNG（255 = 被写体）。CPU だけ・復元と同じ列
        if model not in MATTE_MODELS:
            raise bad_params("model は isnet-anime だけです")
        ok, reason = matte_status(cfg)
        if not ok:
            raise engine_missing(reason or "AI の切り抜きは使えません")
        data = image.file.read(cfg.max_upload_mb * 1024 * 1024 + 1)
        if len(data) > cfg.max_upload_mb * 1024 * 1024:
            raise too_large(f"アップロードが大きすぎます（上限 {cfg.max_upload_mb}MB）")
        img = open_matte_input(cfg, data)
        job = manager.submit(MATTE_PLAN, "cpu", 0, img)
        return {"job_id": job.id, "state": job.state}

    @app.get("/api/jobs/{job_id}")
    def job_status(job_id: str, wait: float = 0.0):
        if wait > 0:
            return manager.wait(job_id, wait).to_json()
        return manager.get(job_id).to_json()

    @app.get("/api/jobs/{job_id}/result")
    def job_result(job_id: str):
        job = manager.get(job_id)
        if job.state != "done" or not job.result_path.is_file():
            return err(ApiError(409, "not_ready", "まだ結果がありません"))
        headers = {"Cache-Control": "no-store"}
        if job.info:
            headers["X-Assetmaker-Info"] = json.dumps(job.info)     # ASCII だけ（ensure_ascii 既定）
        return FileResponse(job.result_path, media_type="image/png", headers=headers)

    @app.delete("/api/jobs/{job_id}")
    def job_delete(job_id: str):
        manager.cancel(job_id)
        return {"ok": True}

    @app.api_route("/{path:path}", methods=["GET", "POST", "DELETE"], include_in_schema=False)
    async def _unknown(path: str):
        return err(not_found("その口はありません"))

    return app
