"""python -m assetmaker_ai serve | doctor | setup。"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import sys
import threading
import urllib.request
import zipfile
from pathlib import Path

from . import engines
from .config import ROOT, Config, ensure_loopback, load_config

REALCUGAN_URL = "https://github.com/nihui/realcugan-ncnn-vulkan/releases/download/20220728/realcugan-ncnn-vulkan-20220728-windows.zip"
REALCUGAN_SHA256 = "c6e08d46c11704b1e3a1ada9ddd591cb5005f52f132136c8633ba25def400e01"
REALCUGAN_SIZE = 45_977_449


def _watch_parent(pid: int, manager=None, *, poll: float = 2.0, alive=engines.pid_alive,
                  exit_fn=os._exit) -> threading.Thread:
    """親（vite）が居なくなったら自分も終わる。Windows の venv 起動では親が先に消えても子が残るため。
    終わる前に走っているエンジン（子プロセス）を木ごと止め、作業フォルダも片付ける。"""
    import time

    def loop() -> None:
        while alive(pid):
            time.sleep(poll)
        try:
            if manager is not None:
                manager.shutdown()      # 全ジョブに中止を立て、子プロセスの木を止めて、フォルダを消す
        finally:
            exit_fn(0)

    t = threading.Thread(target=loop, name="parent-watch", daemon=True)
    t.start()
    return t


def make_server(app, cfg: Config):
    """uvicorn のサーバ。終わる時は、顔を読む係を先に止める: uvicorn は受けている口が返るまで待つので、
    係が固まっていると、その時間切れ（最長 20 秒）まで終わらない。"""
    import asyncio

    import uvicorn

    class Server(uvicorn.Server):
        async def shutdown(self, sockets=None) -> None:
            await asyncio.to_thread(app.state.face.shutdown)
            await super().shutdown(sockets)

    return Server(uvicorn.Config(app, host=cfg.host, port=cfg.port, log_level="info", access_log=False))


def cmd_serve(args: argparse.Namespace) -> int:
    from .app import create_app

    cfg = load_config()
    if args.port:
        cfg.port = args.port
    try:
        ensure_loopback(cfg.host)
    except ValueError as e:
        print("起動しません:", e, file=sys.stderr)
        return 2
    app = create_app(cfg)
    if args.parent_pid:
        _watch_parent(args.parent_pid, app.state.manager)
    server = make_server(app, cfg)
    try:
        server.run()
    except KeyboardInterrupt:            # uvicorn.run と同じ（終わった後に Ctrl+C が投げ直される）
        pass
    return 0 if server.started else 3


def health_json(cfg: Config) -> dict:
    from .app import build_health
    from .gpu import GpuProbe
    from .jobs import JobManager

    probe = GpuProbe(cfg)
    return build_health(cfg, probe, JobManager(cfg, probe))


def cmd_doctor(_: argparse.Namespace) -> int:
    cfg = load_config()
    h = health_json(cfg)
    print(json.dumps(h, ensure_ascii=False, indent=2))
    problems = [f"{k}: {v['reason']}" for k, v in h["engines"].items() if not v["available"]]
    if not h["gpu"]["present"]:
        print("注意: GPU が見つかりません（Real-CUGAN の CPU だけ使えます）", file=sys.stderr)
    for p in problems:
        print("不足:", p, file=sys.stderr)
    return 1 if problems else 0


def download_zip(url: str, sha256: str, size: int | None, dest: Path) -> Path:
    """zip を取得して sha256 を確かめる。合わなければ消して例外。"""
    dest.parent.mkdir(parents=True, exist_ok=True)
    h = hashlib.sha256()
    n = 0
    with urllib.request.urlopen(url, timeout=60) as r, dest.open("wb") as f:
        while chunk := r.read(1 << 20):
            f.write(chunk)
            h.update(chunk)
            n += len(chunk)
    if h.hexdigest() != sha256 or (size is not None and n != size):
        dest.unlink(missing_ok=True)
        raise RuntimeError(f"sha256 が一致しません（{h.hexdigest()}）。取得を捨てました")
    return dest


def safe_extract(zip_path: Path, out_dir: Path) -> None:
    out_dir.mkdir(parents=True, exist_ok=True)
    root = out_dir.resolve()
    with zipfile.ZipFile(zip_path) as z:
        for m in z.infolist():
            target = (root / m.filename).resolve()
            if root != target and root not in target.parents:
                raise RuntimeError(f"zip に不正なパスがあります: {m.filename}")
        z.extractall(root)


def cmd_setup(args: argparse.Namespace) -> int:
    cfg = load_config()
    missing = 0
    for name in ("realcugan", "realesrgan"):
        ok, reason = engines.engine_status(cfg, name)
        print(f"{name}: {'OK' if ok else '不足 - ' + str(reason)}")
        missing += 0 if ok else 1
    if not missing:
        return 0
    ok_cugan, _ = engines.engine_status(cfg, "realcugan")
    if args.download and not ok_cugan:
        target = Path(cfg.realcugan_models).parent
        print(f"Real-CUGAN を取得します: {REALCUGAN_URL}\n  -> {target}")
        z = download_zip(REALCUGAN_URL, REALCUGAN_SHA256, REALCUGAN_SIZE, ROOT / ".run" / "dl" / "realcugan.zip")
        safe_extract(z, target)
        z.unlink(missing_ok=True)
        ok_cugan, reason = engines.engine_status(cfg, "realcugan")
        print("realcugan:", "OK" if ok_cugan else f"まだ不足 - {reason}（config.local.toml のパスを確認）")
    elif not args.download:
        print("Real-CUGAN は `setup --download` で取得できます（sha256 を確かめます）。Real-ESRGAN は手で置いてください。")
    return 1


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(prog="assetmaker_ai")
    sub = ap.add_subparsers(dest="cmd", required=True)
    s = sub.add_parser("serve", help="AI サーバを起動")
    s.add_argument("--port", type=int, default=0, help="既定は設定の port（5181）")
    s.add_argument("--parent-pid", type=int, default=0, help="この PID が終わったら自分も終わる")
    s.set_defaults(fn=cmd_serve)
    sub.add_parser("doctor", help="設定とエンジンの点検（health を表示。不足があれば exit 1）").set_defaults(fn=cmd_doctor)
    d = sub.add_parser("setup", help="エンジンの有無を調べる")
    d.add_argument("--download", action="store_true", help="Real-CUGAN の zip を sha256 つきで取得して展開")
    d.set_defaults(fn=cmd_setup)
    args = ap.parse_args(argv)
    return int(args.fn(args) or 0)
