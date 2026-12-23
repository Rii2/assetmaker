"""HTTP の口（FastAPI）。契約 4.1・4.2。"""

from __future__ import annotations

import io
import json
import math
from contextlib import asynccontextmanager

from fastapi import FastAPI, File, Form, Request, UploadFile
from fastapi.exceptions import RequestValidationError
from fastapi.responses import FileResponse, JSONResponse, Response
from PIL import Image
from starlette.concurrency import run_in_threadpool

from . import API_VERSION, __version__, engines
from .config import Config, ensure_loopback, load_config
from .errors import ApiError, bad_params, engine_missing, forbidden_origin, not_found, too_large
from .gpu import GpuProbe
from .gpu_yield import APP_LABEL, GpuApps
from . import autosplit as split_mod
from . import face as face_mod
from . import interpolate as interp_mod
from .inpaint import InpaintRunner, inpaint_health
from .jobs import (COMFY_PLAN, INPAINT_PLAN, INTERP_PLAN, MATTE_PLAN, SEGMENT_AUTO_PLAN, SEGMENT_SESSION_PLAN, SPLIT_PLAN, JobManager,
                   open_input, open_matte_input)
from .matte import MATTE_MODELS, MatteRunner, matte_health, matte_status
from .models import ModelStore
from . import comfy as comfy_mod
from . import voice as voice_mod
from .segment import MAX_POINTS, AUTO_MAX_RANGE, SegmentRunner, segment_health

PARAM_KEYS = {"mode", "scale", "denoise", "device", "tile", "model"}
LOCAL_HOSTS = {"127.0.0.1", "localhost", "[::1]"}
MAX_PARAMS_BYTES = 4096
MAX_JSON_BYTES = 65536


def _hostname(h: str) -> str:
    h = h.strip().lower()
    if h.startswith("["):
        return h.split("]")[0] + "]"
    return h.rsplit(":", 1)[0] if ":" in h else h


def build_health(cfg: Config, probe: GpuProbe, manager: JobManager, store: ModelStore | None = None) -> dict:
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
        "segment": segment_health(cfg, store or manager.store),
        "inpaint": inpaint_health(cfg, store or manager.store),
        "interpolate": interp_mod.rife_health(cfg),
        "comfy": comfy_mod.comfy_health(cfg),
        "autosplit": split_mod.autosplit_health(cfg),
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


def _num(v) -> float:
    if isinstance(v, bool) or not isinstance(v, (int, float)):
        raise bad_params("座標は数で指定してください")
    try:
        f = float(v)                      # 巨大な整数は OverflowError
    except OverflowError:
        raise bad_params("座標が大きすぎます") from None
    if not math.isfinite(f):
        raise bad_params("座標は数で指定してください")
    return f


def parse_prompt(body: dict, w: int, h: int) -> tuple[list[tuple[float, float, int]], tuple[float, float, float, float] | None]:
    """predict の points と box を検査して、元画像の範囲に収める。"""
    pts_raw = body.get("points") or []
    if not isinstance(pts_raw, list) or len(pts_raw) > MAX_POINTS:
        raise bad_params(f"points は {MAX_POINTS} 個までの配列です")
    pts = []
    for p in pts_raw:
        if not isinstance(p, (list, tuple)) or len(p) != 3:
            raise bad_params("points の各要素は [x, y, 1|0] です")
        lab = p[2]
        if isinstance(lab, bool) or lab not in (0, 1):
            raise bad_params("points のラベルは 1（含める）か 0（除く）です")
        pts.append((min(max(_num(p[0]), 0.0), float(w)), min(max(_num(p[1]), 0.0), float(h)), int(lab)))
    box = body.get("box")
    if box is not None:
        if not isinstance(box, (list, tuple)) or len(box) != 4:
            raise bad_params("box は [x0, y0, x1, y1] です")
        x0, y0, x1, y1 = (_num(v) for v in box)
        x0, x1 = sorted((min(max(x0, 0.0), float(w)), min(max(x1, 0.0), float(w))))
        y0, y1 = sorted((min(max(y0, 0.0), float(h)), min(max(y1, 0.0), float(h))))
        if x1 - x0 < 1 or y1 - y0 < 1:
            raise bad_params("box が小さすぎます")
        box = (x0, y0, x1, y1)
    return pts, box


async def read_json(request: Request) -> dict:
    data = await request.body()
    if len(data) > MAX_JSON_BYTES:
        raise bad_params("リクエストが長すぎます")
    try:
        body = json.loads(data or b"null")
    except (ValueError, RecursionError) as e:
        raise bad_params("リクエストが JSON ではありません") from e
    if not isinstance(body, dict):
        raise bad_params("リクエストは JSON のオブジェクトです")
    return body


def parse_interp_params(raw: str) -> dict:
    """中割りの params（JSON）: between（1〜7）と device（auto / gpu / cpu）。"""
    if len(raw.encode("utf-8", "replace")) > MAX_PARAMS_BYTES:
        raise bad_params("params が長すぎます")
    try:
        p = json.loads(raw)
    except (ValueError, TypeError, RecursionError) as e:
        raise bad_params("params が JSON ではありません") from e
    if not isinstance(p, dict) or set(p) - {"between", "device"}:
        raise bad_params("params の項目が正しくありません")
    lo, hi = interp_mod.BETWEEN_RANGE
    between = p.get("between", 1)
    if isinstance(between, bool) or not isinstance(between, int) or not lo <= between <= hi:
        raise bad_params(f"between は {lo}〜{hi} の整数です")
    device = p.get("device", "auto")
    if not isinstance(device, str) or device not in ("auto", "gpu", "cpu"):
        raise bad_params("device は auto / gpu / cpu のどれかです")
    return {"between": between, "device": device}


def create_app(cfg: Config | None = None, probe: GpuProbe | None = None,
               matte_runner: MatteRunner | None = None, segment_runner: SegmentRunner | None = None,
               model_store: ModelStore | None = None, inpaint_runner: InpaintRunner | None = None,
               voice_http: voice_mod.Http | None = None, comfy_client: comfy_mod.ComfyClient | None = None,
               gpu_apps: GpuApps | None = None, face_service: face_mod.FaceService | None = None) -> FastAPI:
    cfg = cfg or load_config()
    ensure_loopback(cfg.host)
    probe = probe or GpuProbe(cfg)
    manager = JobManager(cfg, probe, matte_runner, segment_runner, model_store, inpaint_runner, comfy_client, gpu_apps)
    segment = manager.segment
    store = manager.store
    face = face_service or face_mod.FaceService(cfg)

    @asynccontextmanager
    async def lifespan(_: FastAPI):
        manager.start()
        yield
        face.shutdown()
        manager.shutdown()

    app = FastAPI(title="assetmaker-ai", version=__version__, lifespan=lifespan,
                  docs_url=None, redoc_url=None, openapi_url=None)
    app.state.cfg, app.state.probe, app.state.manager, app.state.face = cfg, probe, manager, face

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

    # ---- モデルの置き場と取り込み（契約 p67 §4.1）-------------------------------------
    @app.get("/api/models")
    def models_list():
        return {"models": store.listing()}

    @app.post("/api/models/{model_id}/install", status_code=202)
    def models_install(model_id: str):
        spec = store.get(model_id)                  # id は登録簿の引き当てだけに使う（パスにも URL にも使わない）
        if spec is None:
            raise not_found("そのモデルはありません")
        job = manager.submit_install(spec)
        return {"job_id": job.id, "state": job.state}

    # ---- 切り出し（契約 p67 §4.2）-----------------------------------------------------
    @app.post("/api/segment/session", status_code=202)
    def segment_session(image: UploadFile = File(...)):
        segment.require()
        data = image.file.read(cfg.max_upload_mb * 1024 * 1024 + 1)
        if len(data) > cfg.max_upload_mb * 1024 * 1024:
            raise too_large(f"アップロードが大きすぎます（上限 {cfg.max_upload_mb}MB）")
        img = open_matte_input(cfg, data)
        job = manager.submit(SEGMENT_SESSION_PLAN, "cpu", 0, img)
        return {"job_id": job.id, "state": job.state}

    @app.post("/api/segment/predict")
    async def segment_predict(request: Request):
        body = await read_json(request)
        sid = body.get("session")
        if not isinstance(sid, str) or not sid or len(sid) > 64:
            raise bad_params("session が必要です")
        segment.require()
        entry = segment.get_entry(sid)
        pts, box = parse_prompt(body, entry.width, entry.height)
        if not pts and box is None:
            raise bad_params("点か箱が必要です")
        choice = body.get("choice")
        if choice is not None and (isinstance(choice, bool) or not isinstance(choice, int)):
            raise ApiError(422, "bad_params", "choice は整数か null です")
        data, info = await run_in_threadpool(segment.predict, sid, pts, box, True, choice)
        return Response(data, media_type="image/png",
                        headers={"Cache-Control": "no-store", "X-Assetmaker-Info": json.dumps(info)})

    @app.post("/api/segment/auto", status_code=202)
    async def segment_auto(request: Request):
        body = await read_json(request)
        sid = body.get("session")
        mx = body.get("max", 12)
        if not isinstance(sid, str) or not sid or len(sid) > 64:
            raise bad_params("session が必要です")
        lo, hi = AUTO_MAX_RANGE
        if isinstance(mx, bool) or not isinstance(mx, int) or not lo <= mx <= hi:
            raise bad_params(f"max は {lo}〜{hi} の整数です")
        segment.require()
        entry = segment.get_entry(sid)
        job = await run_in_threadpool(manager.submit, SEGMENT_AUTO_PLAN, "cpu", 0, None,
                                      {"session": sid, "max": mx}, (entry.width, entry.height))
        return {"job_id": job.id, "state": job.state}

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

    def read_upload(f: UploadFile) -> bytes:
        data = f.file.read(cfg.max_upload_mb * 1024 * 1024 + 1)
        if len(data) > cfg.max_upload_mb * 1024 * 1024:
            raise too_large(f"アップロードが大きすぎます（上限 {cfg.max_upload_mb}MB）")
        return data

    @app.post("/api/inpaint", status_code=202)
    def inpaint(image: UploadFile = File(...), mask: UploadFile = File(...)):
        # 結果 = 入力と同じ大きさの RGBA の PNG（マスクの所だけ描き足し・アルファ 255。ほかは元のまま）。CPU だけ・復元と同じ列
        manager.inpaint.require()
        img = open_matte_input(cfg, read_upload(image))
        mk = open_matte_input(cfg, read_upload(mask))
        if mk.size != img.size:
            raise bad_params("mask は image と同じ大きさにしてください")
        if mk.mode == "RGBA":                     # 透明な所は 0（塗らない）として読む
            mk = Image.composite(mk.convert("L"), Image.new("L", mk.size, 0), mk.getchannel("A"))
        mk = mk.convert("L")
        job = manager.submit(INPAINT_PLAN, "cpu", 0, img, extra={"mask": mk})
        return {"job_id": job.id, "state": job.state}

    @app.post("/api/interpolate", status_code=202)
    def interpolate(frames: list[UploadFile] = File(...), params: str = Form("{}")):
        # 結果 = 全部のコマ（元のコマを含む）を格子に並べた RGBA の PNG。X-Assetmaker-Info の frames・w・h・cols で切る
        p = parse_interp_params(params)
        ok, reason = interp_mod.rife_status(cfg)
        if not ok:
            raise engine_missing(reason or "中割りは使えません")
        lo, hi = interp_mod.FRAMES_RANGE
        if not lo <= len(frames) <= hi:
            raise bad_params(f"コマは {lo}〜{hi} 枚です")
        imgs = [open_matte_input(cfg, read_upload(f)) for f in frames]
        w, h = imgs[0].size
        if any(im.size != (w, h) for im in imgs):
            raise bad_params("コマはどれも同じ大きさにしてください")
        count = interp_mod.out_count(len(imgs), p["between"])
        if count > interp_mod.MAX_OUT_FRAMES:
            raise too_large(f"できるコマが多すぎます（{count} 枚。上限 {interp_mod.MAX_OUT_FRAMES} 枚）")
        if w * h * count > cfg.max_output_px:
            raise too_large(f"出力が大きすぎます（{w}×{h} を {count} 枚。上限 {cfg.max_output_px // 1_000_000} 百万画素）")
        extra = {f"frame-{i:02d}": im for i, im in enumerate(imgs)}
        job = manager.submit(INTERP_PLAN, p["device"], 0, None, {"frames": len(imgs), "between": p["between"]},
                             (w, h), extra=extra)
        return {"job_id": job.id, "state": job.state}

    # ---- 1 枚の絵の自動パーツ分け（契約 autosplit-contract.md §6）--------------------------------
    @app.post("/api/autosplit", status_code=202)
    def autosplit(image: UploadFile = File(...), params: str = Form("{}")):
        # 結果 = レイヤー分けの PSD（?part=depth で、同じ並びの奥行きの PSD）。GPU だけ・復元と同じ列
        p = split_mod.parse_params(params)
        ok, reason = split_mod.autosplit_status(cfg)
        if not ok:
            raise engine_missing(reason or "自動のパーツ分けは使えません")
        img = open_matte_input(cfg, read_upload(image)).convert("RGBA")
        job = manager.submit(SPLIT_PLAN, "gpu", 0, None, p, img.size, extra={"autosplit-input": img})
        return {"job_id": job.id, "state": job.state}

    @app.get("/api/autosplit/gpu")
    def autosplit_gpu():
        # 始める前に「何を下ろすことになるか」を見せる・終わった後に「元に戻ったか」を見せる（読むだけ）
        s = probe.smi()
        apps = manager.gpu_yield.apps.loaded() if cfg.autosplit_free_gpu else []
        return {"present": bool(s.get("present")), "free_mb": int(s.get("free_mb") or 0), "need_mb": cfg.autosplit_need_mb,
                "free_gpu": cfg.autosplit_free_gpu, "oracle_busy": bool(probe.lane().get("busy")),
                "loaded": [{"app": APP_LABEL[i["app"]], "name": i["name"], "mb": i["mb"]} for i in apps],
                "yield": manager.gpu_yield.status()}

    # ---- セリフの声と口パク（契約 more-contract.md §3）。利用者の PC の VOICEVOX 互換エンジンへ中継するだけ ----
    @app.get("/api/voice/speakers")
    def voice_speakers():
        return {"speakers": voice_mod.list_speakers(cfg, voice_http)}

    @app.post("/api/voice")
    async def voice(request: Request):
        # 本体 = JSON {text, speaker, speed}。結果 = {duration, mouth: [{t, tag}], wav: base64}（すぐ返す・ジョブにしない）
        raw = await request.body()
        if len(raw) > 8192:
            raise too_large("セリフが長すぎます")
        p = voice_mod.parse_voice_params(raw)
        return await run_in_threadpool(voice_mod.synthesize, cfg, p, voice_http)

    @app.post("/api/voice/reading")
    async def voice_reading(request: Request):
        # 本体 = JSON {text, speaker?}。声は作らず、読みの音素の並びだけを返す（時刻は分からないので 0）
        raw = await request.body()
        if len(raw) > 8192:
            raise too_large("セリフが長すぎます")
        p = voice_mod.parse_reading_params(raw)
        return await run_in_threadpool(voice_mod.read_reading, cfg, p, voice_http)

    # ---- 顔を読む（契約 pro-contract.md §2.2）。中身は face.py ----
    face_mod.add_routes(app, face)

    # ---- ComfyUI への橋渡し（契約 more-contract.md §4）。置いたワークフローだけを利用者の ComfyUI に流す ----
    @app.get("/api/comfy/workflows")
    def comfy_workflows():
        ok, reason = comfy_mod.comfy_url_status(cfg)
        return {"available": ok, "reason": reason, "workflows": comfy_mod.list_workflows(cfg) if ok else []}

    @app.get("/api/comfy/face")
    def comfy_face():
        # 目と口の差分（face-contract.md §9）: ComfyUI が動いているか・使えるモデル
        return comfy_mod.face_status(cfg, manager.comfy)

    @app.post("/api/comfy/run", status_code=202)
    def comfy_run(image: UploadFile = File(...), image2: UploadFile | None = File(None), params: str = Form("{}")):
        # 結果 = 出てきた絵を全部格子に並べた RGBA の PNG。X-Assetmaker-Info の frames・w・h・cols で切る
        p = comfy_mod.parse_comfy_params(params)
        ok, reason = comfy_mod.comfy_url_status(cfg)
        if not ok:
            raise engine_missing(reason or "ComfyUI につなげません")
        comfy_mod.load_workflow(cfg, p["workflow"])          # 無い・壊れたワークフローは投入の前に断る
        extra = {"comfy-image": open_matte_input(cfg, read_upload(image))}
        if image2 is not None:
            extra["comfy-image2"] = open_matte_input(cfg, read_upload(image2))
        job = manager.submit(COMFY_PLAN, "auto", 0, None, p, extra["comfy-image"].size, extra=extra)
        return {"job_id": job.id, "state": job.state}

    @app.get("/api/jobs/{job_id}")
    def job_status(job_id: str, wait: float = 0.0):
        if wait > 0:
            return manager.wait(job_id, wait).to_json()
        return manager.get(job_id).to_json()

    @app.get("/api/jobs/{job_id}/result")
    def job_result(job_id: str, part: str = ""):
        job = manager.get(job_id)
        if job.state == "done" and job.files is not None:              # 画像でない結果（自動パーツ分けの PSD）
            f = job.files.get(part or next(iter(job.files)))
            if f is None or not f.is_file():
                raise not_found("その結果はありません")
            return FileResponse(f, media_type="image/vnd.adobe.photoshop",
                                headers={"Cache-Control": "no-store", "X-Assetmaker-Info": json.dumps(job.info or {})})
        if job.state != "done" or (job.result_json is None and not job.result_path.is_file()):
            return err(ApiError(409, "not_ready", "まだ結果がありません"))
        headers = {"Cache-Control": "no-store"}
        if job.result_json is not None:
            return JSONResponse(job.result_json, headers=headers)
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
