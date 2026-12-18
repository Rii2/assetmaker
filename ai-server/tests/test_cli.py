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
