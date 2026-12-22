import hashlib
import zipfile

import pytest

from assetmaker_ai import cli
from assetmaker_ai.config import load_config


def test_config_layers(tmp_path):
    (tmp_path / "config.default.toml").write_text('port = 5181\nmax_upload_mb = 64\noracle_check = true\n', encoding="utf-8")
    (tmp_path / "config.local.toml").write_text('port = 6000\n', encoding="utf-8")
    cfg = load_config(tmp_path, env={"ASSETMAKER_AI_MAX_UPLOAD_MB": "8", "ASSETMAKER_AI_ORACLE_CHECK": "0",
                                     "ASSETMAKER_AI_EXTRA_ORIGINS": "http://a:1, http://b:2"})
    assert cfg.port == 6000 and cfg.max_upload_mb == 8 and cfg.oracle_check is False
    assert cfg.extra_origins == ["http://a:1", "http://b:2"]
    assert load_config(tmp_path, env={"ASSETMAKER_AI_PORT": "5199"}).port == 5199


def test_default_toml_is_valid():
    cfg = load_config(env={})
    assert cfg.port == 5181 and cfg.realcugan_exe.endswith("realcugan-ncnn-vulkan.exe")


def test_download_sha_mismatch_is_discarded(tmp_path):
    z = tmp_path / "a.zip"
    with zipfile.ZipFile(z, "w") as f:
        f.writestr("x.txt", "hi")
    good = hashlib.sha256(z.read_bytes()).hexdigest()
    out = cli.download_zip(z.as_uri(), good, None, tmp_path / "dl" / "ok.zip")
    assert out.is_file()
    with pytest.raises(RuntimeError):
        cli.download_zip(z.as_uri(), "0" * 64, None, tmp_path / "dl" / "bad.zip")
    assert not (tmp_path / "dl" / "bad.zip").exists()


def test_zip_slip_rejected(tmp_path):
    z = tmp_path / "evil.zip"
    with zipfile.ZipFile(z, "w") as f:
        f.writestr("../escape.txt", "x")
    with pytest.raises(RuntimeError):
        cli.safe_extract(z, tmp_path / "out")
    assert not (tmp_path / "escape.txt").exists()


def test_loopback_only_bind(tmp_path):
    from assetmaker_ai.app import create_app
    from assetmaker_ai.config import Config, ensure_loopback
    for h in ("127.0.0.1", "::1", "localhost", "LOCALHOST"):
        ensure_loopback(h)
    for h in ("0.0.0.0", "::", "192.168.0.5", "", "example.com"):
        with pytest.raises(ValueError):
            ensure_loopback(h)
    with pytest.raises(ValueError):
        create_app(Config(host="0.0.0.0", work_dir=str(tmp_path / "w")))
    # 環境変数でも 0.0.0.0 にはできない
    cfg = load_config(tmp_path, env={"ASSETMAKER_AI_HOST": "0.0.0.0"})
    assert cfg.host == "0.0.0.0"
    with pytest.raises(ValueError):
        ensure_loopback(cfg.host)


def test_serve_refuses_non_loopback(monkeypatch, capsys):
    monkeypatch.setenv("ASSETMAKER_AI_HOST", "0.0.0.0")
    assert cli.main(["serve", "--port", "5999"]) == 2
    assert "起動しません" in capsys.readouterr().err


def test_max_engine_px_default():
    assert load_config(env={}).max_engine_px == 64_000_000


def test_parent_watch_stops_running_engine_then_exits(env, monkeypatch):
    import threading
    import time

    from assetmaker_ai.engines import pid_alive
    from conftest import png_bytes

    monkeypatch.setenv("FAKE_MODE", "slow")
    jid = env.post(data=png_bytes()).json()["job_id"]
    for _ in range(100):
        if env.calls():
            break
        time.sleep(0.1)
    pid = env.calls()[0]["pid"]
    assert pid_alive(pid)
    alive = {"v": True}
    exited = threading.Event()
    codes = []
    t = cli._watch_parent(12345, env.app.state.manager, poll=0.05, alive=lambda _: alive["v"],
                          exit_fn=lambda c: (codes.append(c), exited.set()))
    time.sleep(0.2)
    assert pid_alive(pid) and not exited.is_set()          # 親が居る間は何もしない
    alive["v"] = False                                     # 親が死んだ
    assert exited.wait(20) and codes == [0]
    assert not pid_alive(pid)                              # 子（エンジン）が止まっている
    assert not (env.cfg.work_path / jid).exists()          # 作業フォルダも片付いた
    t.join(2)


def test_local_config_with_bom(tmp_path):
    (tmp_path / "config.local.toml").write_text('port = 6000\n', encoding="utf-8-sig")
    assert load_config(tmp_path, env={}).port == 6000


def test_work_path_is_absolute(tmp_path):
    from assetmaker_ai.config import ROOT, Config
    assert Config(work_dir="jobs2").work_path == ROOT / "jobs2" and ROOT.is_absolute()
    assert Config(work_dir=str(tmp_path)).work_path == tmp_path
