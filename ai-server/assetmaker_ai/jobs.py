"""ジョブ（同時 1 本・待ち 8 本・結果は 10 分か 8 件で捨てる）と入力画像の下ごしらえ。"""

from __future__ import annotations

import io
import os
import re
import shutil
import threading
import time
from collections import deque
from dataclasses import dataclass, field
from pathlib import Path

from PIL import Image, UnidentifiedImageError

from . import autosplit as split_mod
from . import comfy as comfy_mod
from . import engines
from . import inpaint as inpaint_mod
from . import interpolate as interp_mod
from . import matte as matte_mod
from . import segment as segment_mod
from .config import Config
from .engines import EnginePlan
from .errors import ApiError, bad_params, gpu_busy, not_found, queue_full, too_large
from .gpu import Decision, GpuProbe, decide
from .gpu_yield import GpuApps, GpuYield, start_guard
from .inpaint import InpaintRunner
from .matte import MatteRunner
from .models import ModelSpec, ModelStore
from .segment import SegmentRunner

STATES_DONE = ("done", "error", "canceled")
ALLOWED_FORMATS = ("PNG", "JPEG", "MPO", "WEBP")


def open_input(cfg: Config, data: bytes, scale: int, native_scale: int | None = None) -> Image.Image:
    """PNG/JPEG/WebP を RGB にして返す。壊れていれば bad_params、大きすぎれば too_large。"""
    try:
        im = Image.open(io.BytesIO(data))
    except (UnidentifiedImageError, OSError, ValueError, Image.DecompressionBombError) as e:
        raise bad_params("画像を読めませんでした（PNG / JPEG / WebP のみ）") from e
    if im.format not in ALLOWED_FORMATS:
        raise bad_params("画像は PNG / JPEG / WebP のみ使えます")
    w, h = im.size
    if w < 1 or h < 1:
        raise bad_params("画像の大きさが正しくありません")
    if w * h > cfg.max_input_px:
        raise too_large(f"入力画像が大きすぎます（{w}×{h}。上限 {cfg.max_input_px // 1_000_000} 百万画素）")
    if w * h * scale * scale > cfg.max_output_px:
        raise too_large(f"出力が大きすぎます（{w * scale}×{h * scale}。上限 {cfg.max_output_px // 1_000_000} 百万画素）")
    native = native_scale or scale
    if w * h * native * native > cfg.max_engine_px:
        if native > scale:
            raise too_large(
                f"この AI は中で {native} 倍に拡大してから縮めるため、この大きさの画像には使えません"
                f"（{w}×{h} → 内部 {w * native}×{h * native}。上限 {cfg.max_engine_px // 1_000_000} 百万画素）。"
                "イラスト用の AI か、小さい画像でお試しください")
        raise too_large(f"処理が大きすぎます（内部 {w * native}×{h * native}。上限 {cfg.max_engine_px // 1_000_000} 百万画素）。"
                        "小さい画像でお試しください")
    try:
        im.load()
        return matte_mod.to_8bit(im).convert("RGB")   # 16bit グレーは先に 8bit へ（そのまま RGB にすると全面 255）。アルファは捨てる（画面側が別に扱う）
    except (OSError, ValueError, SyntaxError) as e:
        raise bad_params("画像が壊れています") from e


def open_matte_input(cfg: Config, data: bytes) -> Image.Image:
    """AI の切り抜き用。PNG/JPEG/WebP を読む。アルファは残す（推論の前に白地へ重ね、結果に掛ける）。"""
    try:
        im = Image.open(io.BytesIO(data))
    except (UnidentifiedImageError, OSError, ValueError, Image.DecompressionBombError) as e:
        raise bad_params("画像を読めませんでした（PNG / JPEG / WebP のみ）") from e
    if im.format not in ALLOWED_FORMATS:
        raise bad_params("画像は PNG / JPEG / WebP のみ使えます")
    w, h = im.size
    if w < 1 or h < 1:
        raise bad_params("画像の大きさが正しくありません")
    if w * h > cfg.max_input_px:
        raise too_large(f"入力画像が大きすぎます（{w}×{h}。上限 {cfg.max_input_px // 1_000_000} 百万画素）")
    try:
        im.load()
        im = matte_mod.to_8bit(im)
        return im.convert("RGBA") if matte_mod.has_alpha(im) else im.convert("RGB")
    except (OSError, ValueError, SyntaxError) as e:
        raise bad_params("画像が壊れています") from e


MATTE_PLAN = EnginePlan(engine=matte_mod.MATTE_ENGINE, mode="matte", model=matte_mod.MATTE_ENGINE,
                        model_label=matte_mod.MATTE_ENGINE, scale=1, denoise="none", tile_key="", native_scale=1)


def _segment_plan(mode: str) -> EnginePlan:
    return EnginePlan(engine=segment_mod.SEGMENT_ENGINE, mode=mode, model=segment_mod.SEGMENT_ENGINE,
                      model_label=segment_mod.SEGMENT_ENGINE, scale=1, denoise="none", tile_key="", native_scale=1)


SEGMENT_SESSION_PLAN = _segment_plan("segment-session")
SEGMENT_AUTO_PLAN = _segment_plan("segment-auto")
INPAINT_PLAN = EnginePlan(engine=inpaint_mod.INPAINT_ENGINE, mode="inpaint", model=inpaint_mod.INPAINT_ENGINE,
                          model_label=inpaint_mod.INPAINT_ENGINE, scale=1, denoise="none", tile_key="", native_scale=1)
INTERP_PLAN = EnginePlan(engine=interp_mod.RIFE_ENGINE, mode="interpolate", model=interp_mod.RIFE_ENGINE,
                         model_label=interp_mod.RIFE_ENGINE, scale=1, denoise="none", tile_key="rife", native_scale=1)
COMFY_PLAN = EnginePlan(engine=comfy_mod.COMFY_ENGINE, mode="comfy", model=comfy_mod.COMFY_ENGINE,
                        model_label=comfy_mod.COMFY_ENGINE, scale=1, denoise="none", tile_key="", native_scale=1)
SPLIT_PLAN = EnginePlan(engine=split_mod.ENGINE, mode="autosplit", model=split_mod.ENGINE,
                        model_label=split_mod.ENGINE, scale=1, denoise="none", tile_key="", native_scale=1)
CPU_ONLY_PLANS = (MATTE_PLAN, SEGMENT_SESSION_PLAN, SEGMENT_AUTO_PLAN, INPAINT_PLAN)
# GPU の空きを見ずに受ける物（CPU だけの物と、GPU を ComfyUI 側が自分で持つ物）
NO_GPU_DECIDE = CPU_ONLY_PLANS + (COMFY_PLAN, SPLIT_PLAN)     # 自動パーツ分けは自分で空きを作ってから見る
# 走り終えたら消す一時ファイル（結果は result.png）
TEMP_NAMES = ("input.png", "engine_out.png", "mask.png")
TEMP_PREFIXES = ("frame-", "rife-", "comfy-", "autosplit-")
JOB_DIR_RE = re.compile(r"^[0-9a-f]{32}$")


def install_plan(model_id: str) -> EnginePlan:
    return EnginePlan(engine="download", mode="install", model=model_id, model_label=model_id,
                      scale=1, denoise="none", tile_key="", native_scale=1)


@dataclass
class Job:
    id: str
    plan: EnginePlan
    req_device: str
    req_tile: int
    size_in: tuple[int, int]
    dir: Path
    state: str = "queued"
    stage: str = "queued"
    progress: float = 0.0
    device: str | None = None
    device_reason: str | None = None
    tile: int | None = None
    seconds: float | None = None
    error: dict | None = None
    info: dict | None = None        # 結果の X-Assetmaker-Info（matte・segment/auto のとき）
    result_json: dict | None = None  # 結果が JSON の job（segment/session・install）
    files: dict[str, Path] | None = None   # 結果が画像でない job（autosplit: layers・depth の PSD）
    text: str | None = None         # 進み具合の文（install: 「120 / 184 MB」）
    gpu: dict | None = None         # GPU を空けている様子（autosplit。gpu_yield.GpuYield.status）
    params: dict | None = None      # 画像のほかに渡す物（segment/auto の session と max）
    created: float = field(default_factory=time.monotonic)
    finished_at: float | None = None
    rev: int = 0
    cancel: threading.Event = field(default_factory=threading.Event)

    @property
    def size_out(self) -> tuple[int, int]:
        return self.size_in[0] * self.plan.scale, self.size_in[1] * self.plan.scale

    @property
    def result_path(self) -> Path:
        return self.dir / "result.png"

    def to_json(self) -> dict:
        return {
            "job_id": self.id, "state": self.state, "progress": round(self.progress, 3), "stage": self.stage,
            "engine": self.plan.engine, "model": self.plan.model_label, "device": self.device,
            "device_reason": self.device_reason, "tile": self.tile, "seconds": self.seconds,
            "input": {"w": self.size_in[0], "h": self.size_in[1]},
            "output": {"w": self.size_out[0], "h": self.size_out[1]}, "error": self.error,
            **({"text": self.text} if self.text is not None else {}),
            **({"gpu": self.gpu} if self.gpu is not None else {}),
        }


class JobManager:
    def __init__(self, cfg: Config, probe: GpuProbe, matte_runner: MatteRunner | None = None,
                 segment_runner: SegmentRunner | None = None, store: ModelStore | None = None,
                 inpaint_runner: InpaintRunner | None = None, comfy_client: comfy_mod.ComfyClient | None = None,
                 gpu_apps: GpuApps | None = None):
        self.cfg, self.probe = cfg, probe
        self.comfy = comfy_client or comfy_mod.ComfyClient(cfg)
        self.matte = matte_runner or MatteRunner(cfg)
        self.store = store or (segment_runner.store if segment_runner else ModelStore(cfg))
        self.segment = segment_runner or SegmentRunner(cfg, self.store)
        self.inpaint = inpaint_runner or InpaintRunner(cfg, self.store)
        self.gpu_yield = GpuYield(gpu_apps or GpuApps(cfg.ollama_url, cfg.voice_url), cfg.work_path / "gpu-yield.json")
        self.gpu_yield.on_change = self._bump_running
        self._guarded = False          # サーバが急に落ちたときに元へ戻す見張りが居るか
        self.cond = threading.Condition()
        self.jobs: dict[str, Job] = {}
        self.queue: deque[Job] = deque()
        self.running: Job | None = None
        self._stop = False
        self._install_threads: dict[str, threading.Thread] = {}
        self._thread: threading.Thread | None = None
        cfg.work_path.mkdir(parents=True, exist_ok=True)

    # ---- 起動と終了 --------------------------------------------------------------
    def start(self) -> None:
        self.sweep_work_dir()
        for spec in self.store.registry.values():       # 落ちたときに残った古い .part
            self.store.sweep_parts(spec)
        threading.Thread(target=self.gpu_yield.restore_leftovers, args=(engines.pid_alive,), name="gpu-restore", daemon=True).start()
        self._thread = threading.Thread(target=self._loop, name="assetmaker-worker", daemon=True)
        self._thread.start()

    def sweep_work_dir(self) -> None:
        """前回の取り残し（落ちたときの一時フォルダ）を消す。
        消すのは job の名前（32 桁の 16 進）で、持ち主のプロセスがもう居ない物だけ。work_dir に利用者のフォルダがあっても、
        同じ置き場を使う別の AI サーバ（2 つ目の vite・ポートが使用中で起きられない serve）が動いていても、触らない。"""
        root = self.cfg.work_path
        if root.is_dir():
            for p in root.iterdir():
                if JOB_DIR_RE.match(p.name) and p.is_dir() and not engines.owner_alive(p.name):
                    shutil.rmtree(p, ignore_errors=True)

    def shutdown(self) -> None:
        with self.cond:
            self._stop = True
            for j in list(self.jobs.values()):
                j.cancel.set()
            self.cond.notify_all()
        if self._thread:
            # 見張りが居れば、GPU の載せ直しは任せて閉じる。居なければ、戻し終わるまで待つ
            self._thread.join(timeout=15 if self._guarded or not self.gpu_yield.journal.exists() else 120)
        with self.cond:
            for j in list(self.jobs.values()):
                shutil.rmtree(j.dir, ignore_errors=True)
            self.jobs.clear()
            self.queue.clear()

    # ---- 状態の読み出し ----------------------------------------------------------
    def counts(self) -> dict:
        with self.cond:
            return {"running": 1 if self.running else 0, "queued": len(self.queue)}

    def get(self, job_id: str) -> Job:
        with self.cond:
            self._prune_locked()
            job = self.jobs.get(job_id)
            if not job:
                raise not_found()
            return job

    def wait(self, job_id: str, seconds: float) -> Job:
        """状態か進捗が変わる（または終わっている）まで最大 seconds 秒待つ。"""
        seconds = max(0.0, min(10.0, seconds))
        job = self.get(job_id)
        with self.cond:
            rev0 = job.rev
            if job.state not in STATES_DONE and seconds > 0:
                self.cond.wait_for(lambda: job.rev != rev0 or job.state in STATES_DONE or self._stop, timeout=seconds)
            return job

    # ---- 投入・取り消し ----------------------------------------------------------
    def submit(self, plan: EnginePlan, device: str, tile: int, image: Image.Image | None,
               params: dict | None = None, size: tuple[int, int] | None = None,
               extra: dict[str, Image.Image] | None = None) -> Job:
        # 早い段階の失敗（gpu_busy / unsupported）は POST の応答で返す（切り抜き・切り出しは CPU だけなので GPU の判定は無い）
        # image が None の job（segment/auto）は、覚えているセッションだけで走る（size = 絵の大きさ）
        # extra = input.png のほかに置く絵（描き足しの mask・中割りの frame-NN）。名前は呼び出し側の決まった物だけ
        if not any(plan is p for p in NO_GPU_DECIDE):
            decide(plan, device, tile, self.probe.smi(), self.probe.lane())
        elif plan is COMFY_PLAN:
            # ComfyUI は自分で GPU を持つ。Oracle が GPU を使っている間は流さない（届かない時は今どおり流す）
            lane = self.probe.lane()
            if lane.get("reachable") and lane.get("busy"):
                who = lane.get("holder")
                raise gpu_busy("Oracle が GPU を使っているので ComfyUI に流しません" + (f"（{who}）" if who else "") + "。少し待ってからもう一度")
        with self.cond:               # 満杯なら保存の前に断る
            self._prune_locked()
            if len(self.queue) >= self.cfg.queue_max:
                raise queue_full()
        # 重い PNG 保存はロックの外（ロックの中は登録だけ）
        job_id = engines.new_job_id()
        d = self.cfg.work_path / job_id
        try:
            d.mkdir(parents=True, exist_ok=True)
            if image is not None:
                image.save(d / "input.png", format="PNG", compress_level=1)
            for name, im in (extra or {}).items():
                im.save(d / f"{name}.png", format="PNG", compress_level=1)
        except OSError as e:
            shutil.rmtree(d, ignore_errors=True)
            raise ApiError(500, "internal", "一時ファイルを書けませんでした") from e
        size_in = image.size if image is not None else (size or (0, 0))
        job = Job(job_id, plan, device, tile, size_in, d, params=params)
        with self.cond:
            if self._stop or len(self.queue) >= self.cfg.queue_max:   # 保存中に埋まった
                shutil.rmtree(d, ignore_errors=True)
                raise queue_full()
            self.jobs[job_id] = job
            self.queue.append(job)
            self.cond.notify_all()
        return job

    def submit_install(self, spec: ModelSpec) -> Job:
        """モデルの取り込み。列には並ばず（復元などを止めない）、自分の線で走る。同時に 1 件（同じモデルなら今の job を返す）。"""
        with self.cond:
            self._prune_locked()
            for j in self.jobs.values():
                if j.plan.mode == "install" and j.state == "running":
                    if j.plan.model == spec.id:
                        return j
                    raise ApiError(409, "install_busy", "別のモデルを入れている最中です。終わってからもう一度")
            # 中止した古いスレッドが本当に終わるまでは、新しい取り込みを始めない（job の state ではなくスレッドの生死）
            self._install_threads = {k: t for k, t in self._install_threads.items() if t.is_alive()}
            if self._install_threads:
                raise ApiError(409, "install_busy", "前の取り込みを止めている最中です。少し待ってからもう一度")
            job_id = engines.new_job_id()
            d = self.cfg.work_path / job_id
            try:
                d.mkdir(parents=True, exist_ok=True)
            except OSError as e:
                raise ApiError(500, "internal", "一時フォルダを作れませんでした") from e
            job = Job(job_id, install_plan(spec.id), "cpu", 0, (0, 0), d, state="running", stage="downloading",
                      device="cpu", text=f"0 / {spec.bytes // 1_000_000} MB")
            self.jobs[job_id] = job
            self._bump(job)
            th = threading.Thread(target=self._run_install, args=(job, spec), name="assetmaker-install", daemon=True)
            self._install_threads[job_id] = th
            th.start()
        return job

    def cancel(self, job_id: str) -> None:
        """走っていれば子プロセスごと止める。終わっていれば捨てる。"""
        with self.cond:
            job = self.jobs.get(job_id)
            if not job:
                raise not_found()
            if job.state in ("queued", "running"):
                job.cancel.set()
                if job in self.queue:
                    self.queue.remove(job)
                    shutil.rmtree(job.dir, ignore_errors=True)
                self._finish_locked(job, "canceled")
            else:
                self.jobs.pop(job_id, None)
                if job is not self.running:
                    shutil.rmtree(job.dir, ignore_errors=True)

    # ---- 内部 --------------------------------------------------------------------
    def _bump(self, job: Job) -> None:
        job.rev += 1
        self.cond.notify_all()

    def _finish_locked(self, job: Job, state: str, error: dict | None = None) -> None:
        job.state = state
        job.error = error
        job.finished_at = time.monotonic()
        self._bump(job)

    def _prune_locked(self) -> None:
        now = time.monotonic()
        finished = [j for j in self.jobs.values() if j.state in STATES_DONE and j is not self.running]
        for j in finished:
            if j.finished_at is not None and now - j.finished_at > self.cfg.result_ttl:
                self._drop_locked(j)
        done = sorted((j for j in self.jobs.values() if j.state == "done"), key=lambda j: j.finished_at or 0)
        for j in done[: max(0, len(done) - self.cfg.result_keep)]:
            self._drop_locked(j)

    def _drop_locked(self, job: Job) -> None:
        self.jobs.pop(job.id, None)
        shutil.rmtree(job.dir, ignore_errors=True)

    def _loop(self) -> None:
        while True:
            with self.cond:
                self.cond.wait_for(lambda: self.queue or self._stop)
                if self._stop:
                    return
                job = self.queue.popleft()
                self.running = job
                job.state, job.stage = "running", "loading"
                self._bump(job)
            try:
                self._run(job)
            except ApiError as e:
                self._fail(job, e.code, e.message)
            except Exception as e:  # noqa: BLE001 - 常駐のワーカーは落とさない
                self._fail(job, "internal", f"内部エラー: {type(e).__name__}")
            finally:
                with self.cond:
                    self.running = None
                    self._drop_temps(job)
                    if job.id not in self.jobs:      # 走っている間に DELETE された
                        shutil.rmtree(job.dir, ignore_errors=True)
                    elif job.state in ("error", "canceled"):
                        shutil.rmtree(job.dir, ignore_errors=True)
                    self.cond.notify_all()

    @staticmethod
    def _drop_temps(job: Job) -> None:
        """一時ファイルを消す。Windows では誰か（ウイルス対策・止めきれないエンジン）が掴んでいると消せないが、ワーカーは落とさない
        （残りはフォルダごと後で消える）。"""
        try:
            for f in list(job.dir.glob("*.png")):
                if f.name in TEMP_NAMES or f.name.startswith(TEMP_PREFIXES):
                    try:
                        f.unlink(missing_ok=True)
                    except OSError:
                        pass
        except OSError:
            pass

    def _fail(self, job: Job, code: str, message: str) -> None:
        with self.cond:
            if job.state == "running":
                self._finish_locked(job, "error", {"code": code, "message": message})

    def _progress(self, job: Job, p: float) -> None:
        with self.cond:
            if job.state == "running" and p - job.progress >= 0.005:
                job.progress = p
                self._bump(job)

    def _run(self, job: Job) -> None:
        cfg, plan = self.cfg, job.plan
        t0 = time.monotonic()
        if plan is MATTE_PLAN:
            return self._run_matte(job, t0)
        if plan is SEGMENT_SESSION_PLAN:
            return self._run_segment_session(job, t0)
        if plan is SEGMENT_AUTO_PLAN:
            return self._run_segment_auto(job, t0)
        if plan is INPAINT_PLAN:
            return self._run_inpaint(job, t0)
        if plan is INTERP_PLAN:
            return self._run_interpolate(job, t0)
        if plan is COMFY_PLAN:
            return self._run_comfy(job, t0)
        if plan is SPLIT_PLAN:
            return self._run_autosplit(job, t0)
        # キューで待つ間に空きが変わるので、始める直前に測り直す
        self.probe._smi.clear()
        self.probe._lane.clear()
        dec: Decision = decide(plan, job.req_device, job.req_tile, self.probe.smi(), self.probe.lane())
        with self.cond:
            if job.cancel.is_set():
                return
            job.device, job.device_reason, job.tile = dec.device, dec.reason, dec.tile
            job.stage = "processing"
            self._bump(job)
        out = job.dir / "engine_out.png"
        cwd = str(engines.exe_path(cfg, plan.engine).parent)

        def run(device: str, tile: int) -> engines.RunResult:
            cmd = engines.build_command(cfg, plan, job.dir / "input.png", out, device, tile)
            return engines.run_process(cmd, cwd, cfg.job_timeout, lambda p: self._progress(job, p), job.cancel)

        res = run(dec.device, dec.tile)
        if res.canceled or job.cancel.is_set():
            return
        if res.timed_out:
            raise ApiError(500, "timeout", f"{int(cfg.job_timeout)} 秒以内に終わらず止めました")
        failed = res.returncode != 0 or not out.is_file()
        gpu_hint = ""
        if failed and dec.device == "gpu":
            if plan.supports_cpu and job.req_device == "auto":
                # 測った後に GPU の空きが減ったなど。CPU で 1 回だけやり直す
                out.unlink(missing_ok=True)
                with self.cond:
                    job.device, job.tile = "cpu", job.req_tile
                    job.device_reason = "GPU で失敗したため CPU でやり直し"
                    job.progress = 0.0
                    self._bump(job)
                res = run("cpu", job.req_tile)
                if res.canceled or job.cancel.is_set():
                    return
                if res.timed_out:
                    raise ApiError(500, "timeout", f"{int(cfg.job_timeout)} 秒以内に終わらず止めました")
                failed = res.returncode != 0 or not out.is_file()
                gpu_hint = "（GPU でも CPU でも失敗しました）"
            else:
                gpu_hint = "。GPU の空きが足りない可能性があります。少し待ってからもう一度お試しください"
        if failed:
            last = (res.stderr_tail.splitlines() or [""])[-1][:120]
            raise ApiError(500, "engine_failed",
                           f"AI の実行に失敗しました（終了コード {res.returncode}）{last}{gpu_hint}")
        with self.cond:
            job.stage = "saving"
            self._bump(job)
        self._finalize_output(job, out)
        with self.cond:
            if job.cancel.is_set():
                return
            job.seconds = round(time.monotonic() - t0, 2)
            job.progress = 1.0
            self._finish_locked(job, "done")

    def _run_matte(self, job: Job, t0: float) -> None:
        with self.cond:
            if job.cancel.is_set():
                return
            job.device, job.device_reason = "cpu", None
            job.stage = "processing"
            self._bump(job)
        try:
            with Image.open(job.dir / "input.png") as im:
                im.load()
                src = im.copy()
        except (OSError, ValueError) as e:
            raise ApiError(500, "internal", "一時ファイルを読めませんでした") from e
        mask = self.matte.predict(src, job.cancel.is_set)
        if mask is None or job.cancel.is_set():
            return
        with self.cond:
            job.stage = "saving"
            job.progress = 0.9
            self._bump(job)
        try:
            mask.save(job.result_path, format="PNG", compress_level=3)
        except OSError as e:
            raise ApiError(500, "internal", "結果を書けませんでした") from e
        ms = int(round((time.monotonic() - t0) * 1000))
        with self.cond:
            if job.cancel.is_set():
                return
            job.info = {"engine": matte_mod.MATTE_ENGINE, "device": "cpu", "ms": ms}
            job.seconds = round(ms / 1000, 2)
            job.progress = 1.0
            self._finish_locked(job, "done")

    def _run_segment_session(self, job: Job, t0: float) -> None:
        with self.cond:
            if job.cancel.is_set():
                return
            job.device, job.device_reason = "cpu", None
            job.stage = "processing"
            self._bump(job)
        try:
            with Image.open(job.dir / "input.png") as im:
                im.load()
                src = im.copy()
        except (OSError, ValueError) as e:
            raise ApiError(500, "internal", "一時ファイルを読めませんでした") from e
        res = self.segment.create_session(src, job.cancel.is_set)
        if res is None or job.cancel.is_set():
            return
        with self.cond:
            if job.cancel.is_set():
                return
            job.result_json = res
            job.seconds = round(time.monotonic() - t0, 2)
            job.progress = 1.0
            self._finish_locked(job, "done")

    def _run_segment_auto(self, job: Job, t0: float) -> None:
        with self.cond:
            if job.cancel.is_set():
                return
            job.device, job.device_reason = "cpu", None
            job.stage = "processing"
            self._bump(job)
        p = job.params or {}
        res = self.segment.auto(p["session"], p["max"], job.cancel.is_set, lambda f: self._progress(job, f))
        if res is None or job.cancel.is_set():
            return
        label, count = res
        with self.cond:
            job.stage = "saving"
            self._bump(job)
        try:
            label.save(job.result_path, format="PNG", compress_level=3)
        except OSError as e:
            raise ApiError(500, "internal", "結果を書けませんでした") from e
        ms = int(round((time.monotonic() - t0) * 1000))
        with self.cond:
            if job.cancel.is_set():
                return
            job.info = {"count": count, "ms": ms}
            job.seconds = round(ms / 1000, 2)
            job.progress = 1.0
            self._finish_locked(job, "done")

    def _run_install(self, job: Job, spec: ModelSpec) -> None:
        total = spec.bytes
        t0 = time.monotonic()

        def prog(done: int, tot: int) -> None:
            with self.cond:
                if job.state == "running" and (done - job.progress * tot >= tot * 0.005 or done >= tot):
                    job.progress = done / tot if tot else 1.0
                    job.text = f"{done // 1_000_000} / {tot // 1_000_000} MB"
                    self._bump(job)

        try:
            self.store.sweep_parts(spec)      # 古いスレッドは居ない（submit_install が確かめた）
            finished = self.store.install(spec, job.cancel.is_set, prog, tag=job.id[:16])
        except ApiError as e:
            self._fail(job, e.code, e.message)
            return
        except Exception as e:  # noqa: BLE001
            self._fail(job, "internal", f"内部エラー: {type(e).__name__}")
            return
        with self.cond:
            if not finished or job.cancel.is_set() or job.state != "running":
                return
            job.result_json = {"id": spec.id, "installed": True}
            job.text = f"{total // 1_000_000} / {total // 1_000_000} MB"
            job.seconds = round(time.monotonic() - t0, 2)
            job.progress = 1.0
            self._finish_locked(job, "done")

    def _run_inpaint(self, job: Job, t0: float) -> None:
        with self.cond:
            if job.cancel.is_set():
                return
            job.device, job.device_reason = "cpu", None
            job.stage = "processing"
            self._bump(job)
        try:
            with Image.open(job.dir / "input.png") as im, Image.open(job.dir / "mask.png") as mk:
                im.load()
                mk.load()
                src, mask = im.copy(), mk.copy()
        except (OSError, ValueError) as e:
            raise ApiError(500, "internal", "一時ファイルを読めませんでした") from e
        out = self.inpaint.inpaint(src, mask, job.cancel.is_set, lambda f: self._progress(job, 0.9 * f))
        if out is None or job.cancel.is_set():
            return
        with self.cond:
            job.stage = "saving"
            self._bump(job)
        try:
            out.save(job.result_path, format="PNG", compress_level=3)
        except OSError as e:
            raise ApiError(500, "internal", "結果を書けませんでした") from e
        ms = int(round((time.monotonic() - t0) * 1000))
        with self.cond:
            if job.cancel.is_set():
                return
            job.info = {"engine": inpaint_mod.INPAINT_ENGINE, "device": "cpu", "ms": ms, "model": self.cfg.inpaint_model}
            job.seconds = round(ms / 1000, 2)
            job.progress = 1.0
            self._finish_locked(job, "done")

    def _run_comfy(self, job: Job, t0: float) -> None:
        """利用者の ComfyUI にワークフローを流し、出てきた絵を全部格子に並べる（1 枚なら 1 枚のまま）。"""
        p = job.params or {}
        with self.cond:
            if job.cancel.is_set():
                return
            job.device, job.device_reason = comfy_mod.COMFY_ENGINE, None
            job.stage = "processing"
            self._bump(job)
        images: dict[str, Image.Image] = {}
        for slot in comfy_mod.IMAGE_SLOTS:
            f = job.dir / f"comfy-{slot}.png"
            if f.is_file():
                try:
                    with Image.open(f) as im:
                        im.load()
                        images[slot] = im.copy()
                except (OSError, ValueError) as e:
                    raise ApiError(500, "internal", "一時ファイルを読めませんでした") from e
        outs = self.comfy.run(p["workflow"], images, p, job.cancel.is_set, lambda f: self._progress(job, f))
        if not outs or job.cancel.is_set():
            return
        w, h = outs[0].size
        if w * h * len(outs) > self.cfg.max_output_px:
            raise too_large(f"ComfyUI の出力が大きすぎます（{w}×{h} を {len(outs)} 枚）")
        resized = any(o.size != (w, h) for o in outs)
        outs = [o if o.size == (w, h) else o.resize((w, h), Image.Resampling.LANCZOS) for o in outs]
        with self.cond:
            job.stage = "saving"
            self._bump(job)
        cols = interp_mod.grid_cols(len(outs), w)
        try:
            interp_mod.grid(outs, cols).save(job.result_path, format="PNG", compress_level=3)
        except OSError as e:
            raise ApiError(500, "internal", "結果を書けませんでした") from e
        ms = int(round((time.monotonic() - t0) * 1000))
        with self.cond:
            if job.cancel.is_set():
                return
            job.info = {"engine": comfy_mod.COMFY_ENGINE, "device": comfy_mod.COMFY_ENGINE, "ms": ms, "frames": len(outs),
                        "w": w, "h": h, "cols": cols, "workflow": p["workflow"], "resized": resized}
            job.seconds = round(ms / 1000, 2)
            job.progress = 1.0
            self._finish_locked(job, "done")

    def _run_interpolate(self, job: Job, t0: float) -> None:
        """隣り合う 2 枚ごと・時刻ごとに rife を 1 回呼ぶ。透明があれば白地と黒地で 2 回呼んでアルファを戻す。"""
        cfg = self.cfg
        p = job.params or {}
        n, between = int(p["frames"]), int(p["between"])
        self.probe._smi.clear()
        self.probe._lane.clear()
        dec: Decision = decide(job.plan, job.req_device, 0, self.probe.smi(), self.probe.lane())
        with self.cond:
            if job.cancel.is_set():
                return
            job.device, job.device_reason, job.tile = dec.device, dec.reason, None
            job.stage = "processing"
            self._bump(job)
        try:
            frames = []
            for i in range(n):
                with Image.open(job.dir / f"frame-{i:02d}.png") as im:
                    im.load()
                    frames.append(im.convert("RGBA"))
        except (OSError, ValueError) as e:
            raise ApiError(500, "internal", "一時ファイルを読めませんでした") from e
        alpha = interp_mod.has_alpha(frames)
        grounds = (255, 0) if alpha else (255,)
        # 地ごとの入力を置く（rife-<地>-in-NN.png）
        for g in grounds:
            for i, f in enumerate(frames):
                interp_mod.on_background(f, g).save(job.dir / f"rife-{g}-in-{i:02d}.png", format="PNG", compress_level=1)
        steps = interp_mod.timesteps(between)
        total = (n - 1) * len(steps) * len(grounds)
        done = 0
        device = dec.device
        cwd = str(engines.exe_path(cfg, "rife").parent)
        deadline = time.monotonic() + cfg.job_timeout
        for i in range(n - 1):
            for j, t in enumerate(steps):
                for g in grounds:
                    if job.cancel.is_set():
                        return
                    left = deadline - time.monotonic()
                    if left <= 0:
                        raise ApiError(500, "timeout", f"{int(cfg.job_timeout)} 秒以内に終わらず止めました")
                    a = job.dir / f"rife-{g}-in-{i:02d}.png"
                    b = job.dir / f"rife-{g}-in-{i + 1:02d}.png"
                    out = job.dir / f"rife-{g}-out-{i:02d}-{j:02d}.png"
                    cmd = interp_mod.build_command(cfg, a, b, out, t, device)
                    res = engines.run_process(cmd, cwd, left, lambda _p: None, job.cancel)
                    if res.canceled or job.cancel.is_set():
                        return
                    if res.timed_out:
                        raise ApiError(500, "timeout", f"{int(cfg.job_timeout)} 秒以内に終わらず止めました")
                    if res.returncode != 0 or not out.is_file():
                        last = (res.stderr_tail.splitlines() or [""])[-1][:120]
                        hint = "。GPU の空きが足りない可能性があります。少し待ってからもう一度お試しください" if device == "gpu" else ""
                        raise ApiError(500, "engine_failed", f"中割りの実行に失敗しました（終了コード {res.returncode}）{last}{hint}")
                    done += 1
                    self._progress(job, 0.95 * done / total)
        with self.cond:
            job.stage = "saving"
            self._bump(job)
        w, h = frames[0].size
        seq: list[Image.Image] = []
        try:
            for i in range(n):
                seq.append(frames[i])
                if i == n - 1:
                    break
                for j in range(len(steps)):
                    outs = []
                    for g in grounds:
                        with Image.open(job.dir / f"rife-{g}-out-{i:02d}-{j:02d}.png") as im:
                            im.load()
                            if im.size != (w, h):
                                raise ApiError(500, "engine_failed",
                                               f"中割りの出力の大きさが想定と違います（{im.size[0]}×{im.size[1]}。期待 {w}×{h}）")
                            outs.append(im.convert("RGB"))
                    seq.append(interp_mod.recover_alpha(outs[0], outs[1]) if alpha else outs[0].convert("RGBA"))
            cols = interp_mod.grid_cols(len(seq), w)
            interp_mod.grid(seq, cols).save(job.result_path, format="PNG", compress_level=3)
        except (OSError, ValueError) as e:
            raise ApiError(500, "engine_failed", "中割りの出力を読めませんでした") from e
        ms = int(round((time.monotonic() - t0) * 1000))
        with self.cond:
            if job.cancel.is_set():
                return
            job.info = {"engine": interp_mod.RIFE_ENGINE, "device": device, "ms": ms, "frames": len(seq),
                        "w": w, "h": h, "cols": cols, "alpha": alpha, "model": cfg.rife_model}
            job.seconds = round(ms / 1000, 2)
            job.progress = 1.0
            self._finish_locked(job, "done")

    # ---- 1 枚の絵の自動パーツ分け（docs/assetmaker/autosplit-contract.md §6・§7）----
    def _bump_running(self) -> None:
        with self.cond:
            j = self.running
            if j is not None and j.plan is SPLIT_PLAN:
                j.gpu = self.gpu_yield.status()
                self._bump(j)

    def _say(self, job: Job, text: str, p: float | None = None, stage: str | None = None) -> None:
        with self.cond:
            if job.state != "running":
                return
            job.text = text
            job.stage = stage or job.stage
            if p is not None:
                job.progress = max(job.progress, p)
            self._bump(job)

    def _free_mb(self) -> int:
        self.probe._smi.clear()
        s = self.probe.smi()
        return int(s.get("free_mb") or 0) if s.get("present") else 0

    def _run_autosplit(self, job: Job, t0: float) -> None:
        """空きを確かめる → 足りなければ Ollama・声の AI を下ろす → See-through → 結果を返す → 下ろした物を載せ直す。
        載せ直しは、成功・失敗・中止・時間切れのどれでも必ず通る（サーバごと落ちたときは見張りがやる）。"""
        cfg, p = self.cfg, job.params or {}
        self.probe._lane.clear()
        self.probe._smi.clear()
        lane = self.probe.lane()
        if lane.get("busy"):
            who = lane.get("holder")
            raise gpu_busy("Oracle が GPU を使っているので始めません" + (f"（{who}）" if who else "") + "。終わってからもう一度")
        if not self.probe.smi().get("present"):
            raise gpu_busy("GPU が見つかりません。自動のパーツ分けには NVIDIA の GPU が要ります")
        with self.cond:
            if job.cancel.is_set():
                return
            job.device, job.stage, job.text = "gpu", "preparing", "GPU の空きを確かめています"
            self._bump(job)
        need, free = cfg.autosplit_need_mb, self._free_mb()
        freed = False
        try:
            if free < need and p.get("free_gpu", True) and cfg.autosplit_free_gpu:
                self._say(job, "GPU を空けています（Ollama・声の AI）")
                freed = True
                items = self.gpu_yield.free(self._free_mb, job.cancel.is_set)
                self._guarded = bool(items) and cfg.autosplit_guard and start_guard(self.gpu_yield.journal, cfg.ollama_url, cfg.voice_url)
                if items and cfg.autosplit_guard and not self._guarded:
                    self.gpu_yield.log("GPU を元に戻す見張りを起こせませんでした（サーバが急に落ちたときは、次の起動で戻します）")
                free = self._free_mb()
            if job.cancel.is_set():
                return
            if free < need:
                raise gpu_busy(f"GPU の空きが足りないので始めませんでした（空き {free / 1000:.1f}GB・必要 {need / 1000:.1f}GB）。"
                               + ("Ollama と声の AI を下ろしても足りません。" if freed else "")
                               + "ほかに GPU を使っているアプリ（ゲーム・動画編集・ComfyUI など）を閉じてからもう一度")
            self._split_and_store(job, p, t0, keep_free=freed)
        finally:
            if freed:
                self._put_back(job)
                self._guarded = False

    def _split_and_store(self, job: Job, p: dict, t0: float, keep_free: bool) -> None:
        cfg = self.cfg
        out_dir = job.dir / "split"
        src = job.dir / "autosplit-input.png"            # この名前が結果の名前になる
        cmd = split_mod.build_command(cfg, src, out_dir, p["resolution"], p["steps"])
        stop = threading.Event()

        def keeper() -> None:
            while not stop.wait(10.0):                    # 途中で呼ばれて載ってきたモデルを下ろす
                try:
                    self.gpu_yield.keep_free()
                except Exception:  # noqa: BLE001 - 見回りの失敗で本体を止めない
                    pass

        self._say(job, "AI を読み込んでいます", 0.02, "processing")
        if keep_free:
            threading.Thread(target=keeper, name="gpu-keeper", daemon=True).start()
        try:
            res = split_mod.run_split(cmd, str(Path(cfg.seethrough_dir)), split_mod.child_env(cfg), p["steps"], cfg.autosplit_timeout,
                                      lambda v, text: self._say(job, text, v), job.cancel, self.gpu_yield.note_child)
        finally:
            stop.set()
        if res.canceled or job.cancel.is_set():
            return
        if res.timed_out:
            raise ApiError(500, "timeout", f"{int(cfg.autosplit_timeout // 60)} 分以内に終わらず止めました")
        layers, depth = out_dir / "autosplit-input.psd", out_dir / "autosplit-input_depth.psd"
        if res.returncode != 0:
            raise split_mod.explain_failure(res.returncode, res.tail)
        if not split_mod.looks_like_psd(layers):
            raise ApiError(500, "engine_failed", "パーツ分けの結果（PSD）が見つかりません")
        shutil.rmtree(out_dir / "autosplit-input", ignore_errors=True)      # 途中の絵（何百 MB にもなる）
        ms = int(round((time.monotonic() - t0) * 1000))
        with self.cond:
            if job.cancel.is_set():
                return
            job.files = {"layers": layers, **({"depth": depth} if split_mod.looks_like_psd(depth) else {})}
            job.info = {"engine": split_mod.ENGINE, "device": "gpu", "ms": ms, "resolution": p["resolution"], "parts": list(job.files)}
            job.seconds = round(ms / 1000, 2)
            job.progress, job.text = 1.0, None
            self._finish_locked(job, "done")

    def _put_back(self, job: Job) -> None:
        """下ろした物を載せ直す。サーバを閉じるところなら、見張りに任せる（載せ直しは何十秒もかかるため）。"""
        if self._stop and self._guarded:
            return
        self._say(job, "Ollama と声の AI を元に戻しています")
        try:
            self.gpu_yield.restore()
        except Exception as e:  # noqa: BLE001 - 結果は出来ているので、載せ直しの失敗で消さない
            self.gpu_yield.log(f"GPU を元に戻せませんでした: {type(e).__name__}")

    def _finalize_output(self, job: Job, out: Path) -> None:
        """出力が 入力×倍率 か確かめる。x4plus 系で 2/3 倍を頼まれたときは縮める。"""
        want = job.size_out
        native = (job.size_in[0] * job.plan.native_scale, job.size_in[1] * job.plan.native_scale)
        try:
            with Image.open(out) as im:
                im.load()
                got = im.size
                if got == want:
                    final = im.convert("RGB") if im.mode != "RGB" else im
                elif got == native:
                    final = im.convert("RGB").resize(want, Image.Resampling.LANCZOS)
                else:
                    raise ApiError(500, "engine_failed",
                                   f"出力の大きさが想定と違います（{got[0]}×{got[1]}。期待 {want[0]}×{want[1]}）")
                final.save(job.result_path, format="PNG", compress_level=3)
        except (OSError, ValueError) as e:
            raise ApiError(500, "engine_failed", "AI の出力画像を読めませんでした") from e
