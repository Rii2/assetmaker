"""1 枚の絵の自動パーツ分け: 偽の See-through・偽の Ollama / AivisSpeech で、成功・GPU 不足・中止・時間切れ・載せ直しを確かめる。"""
import json
import os
import shutil
import signal
import subprocess
import sys
import time
from pathlib import Path

import pytest
from PIL import Image

from assetmaker_ai import autosplit as split_mod
from assetmaker_ai import gpu_yield as gy
from assetmaker_ai.config import Config
from assetmaker_ai.engines import pid_alive
from assetmaker_ai.errors import ApiError
from assetmaker_ai.gpu import GpuProbe
from assetmaker_ai.jobs import SPLIT_PLAN, JobManager

sys.path.insert(0, str(Path(__file__).parent))
from fake_gpu_apps import FakeApps  # noqa: E402
from test_engines import stopping, tree_command  # noqa: E402
from test_winjob import windows  # noqa: E402

FAKE_REPO = Path(__file__).parent / "fake_see_through"
AI_ROOT = Path(__file__).resolve().parent.parent


def put_models(root: Path) -> None:
    for repo in split_mod.MODELS:
        (root / "hub" / ("models--" + repo.replace("/", "--")) / "snapshots" / "abc" / "unet").mkdir(parents=True)


class Rig:
    def __init__(self, tmp: Path, monkeypatch, apps: FakeApps, lane=None, **kw):
        put_models(tmp / "hf")
        self.log = tmp / "st.log"
        monkeypatch.setenv("FAKE_ST_LOG", str(self.log))
        monkeypatch.delenv("FAKE_ST", raising=False)
        kw = {"autosplit_guard": False, "autosplit_timeout": 60, **kw}
        self.cfg = Config(seethrough_dir=str(FAKE_REPO), seethrough_python=sys.executable, seethrough_models=str(tmp / "hf"),
                          work_dir=str(tmp / "work"), models_dir=str(tmp / "m"), oracle_check=False, ollama_url=apps.url, voice_url=apps.url, **kw)
        self.apps = apps
        probe = GpuProbe(self.cfg, smi=lambda: {"present": True, "name": "T", "total_mb": 12000, "free_mb": apps.free_mb()},
                         lane=lambda: lane or {"reachable": True, "busy": False, "holder": None})
        self.m = JobManager(self.cfg, probe, gpu_apps=gy.GpuApps(apps.url, apps.url, poll=0.02))
        self.m.gpu_yield.settle = 0
        self.m.gpu_yield.retry_wait = 0.02
        self.m.start()

    def submit(self, **p):
        im = Image.new("RGBA", (30, 50), (200, 10, 10, 255))
        return self.m.submit(SPLIT_PLAN, "gpu", 0, None, {"resolution": 768, "steps": 8, "free_gpu": True, **p}, im.size, extra={"autosplit-input": im})

    def wait(self, job, pred, seconds=25.0):
        end = time.monotonic() + seconds
        while time.monotonic() < end:
            if pred(job):
                return
            time.sleep(0.01)
        raise AssertionError(f"待っても変わらない: {job.to_json()} {self.m.gpu_yield.status()}")

    def finish(self, job):
        self.wait(job, lambda j: j.state in ("done", "error", "canceled"))
        self.wait(job, lambda _j: self.m.running is None)
        return job

    def calls(self):
        return [json.loads(s) for s in self.log.read_text(encoding="utf-8").splitlines()] if self.log.exists() else []


@pytest.fixture
def make(tmp_path, monkeypatch):
    made = []

    def f(apps: FakeApps, **kw) -> Rig:
        r = Rig(tmp_path, monkeypatch, apps, **kw)
        made.append(r)
        return r

    yield f
    for r in made:
        r.m.shutdown()
        r.apps.close()


BUSY = {"gemma:12b": {"mb": 7600, "ctx": 8192}, "bge": {"mb": 900, "embed": True, "expires": "2020-01-01T00:00:00Z"}, "idle": {"mb": 5000, "on": False}}


def busy_apps() -> FakeApps:
    return FakeApps(BUSY, {"u-1": True, "u-2": False})


def assert_back(a: FakeApps) -> None:
    """動いていた物だけが、元の設定で戻っている。"""
    assert set(a.loaded) == {"gemma:12b", "bge"} and a.voices == {"u-1": True, "u-2": False}
    if "body" in a.loaded["gemma:12b"]:
        assert a.loaded["gemma:12b"]["body"]["keep_alive"] == -1 and a.loaded["gemma:12b"]["body"]["options"] == {"num_ctx": 8192}


# ---- 小さな部品 ----

def test_params():
    assert split_mod.parse_params("{}") == {"resolution": 1280, "steps": 30, "free_gpu": True}
    for bad in ("[]", '{"x":1}', '{"resolution":900}', '{"steps":true}', '{"steps":99}', '{"free_gpu":1}', "{", '{"resolution":true}'):
        with pytest.raises(ApiError):
            split_mod.parse_params(bad)


def test_status_says_what_is_missing(tmp_path):
    cfg = Config(seethrough_dir=str(tmp_path / "none"))
    assert "See-through が入っていません" in split_mod.autosplit_status(cfg)[1]
    cfg = Config(seethrough_dir=str(FAKE_REPO), seethrough_python=str(tmp_path / "py"))
    assert "Python" in split_mod.autosplit_status(cfg)[1]
    cfg = Config(seethrough_dir=str(FAKE_REPO), seethrough_python=sys.executable, seethrough_models=str(tmp_path))
    assert "モデル" in split_mod.autosplit_status(cfg)[1]
    put_models(tmp_path)
    assert split_mod.autosplit_status(cfg) == (True, None)
    blobs = tmp_path / "hub" / ("models--" + split_mod.MODELS[0].replace("/", "--")) / "blobs"
    blobs.mkdir()
    (blobs / "x.incomplete").write_bytes(b"")
    assert split_mod.autosplit_status(cfg)[0] is False


def test_progress_from_real_wording():
    p = split_mod.Progress(30)
    seen = []
    for line in ("Building LayerDiff3D pipeline...", "Loading pipeline components...:  60%|#| 3/5 [00:01<00:01]", "Running LayerDiff3D (body + head)...",
                 " 50%|#| 15/30 [00:10<00:10]", "100%|#| 30/30 [00:20<00:00]", "  0%| | 0/30 [00:00<?]", " 50%|#| 15/30 [00:10<00:10]",
                 "Building Marigold depth pipeline...", "Running Marigold depth...", " 25%|#| 1/4 [00:01<00:03]", "Running PSD assembly..."):
        p.feed(line)
        seen.append((round(p.value, 3), p.text))
    vals = [v for v, _ in seen]
    assert vals == sorted(vals) and vals[-1] == 0.93
    assert seen[3][1] == "体を分けています 15/30" and seen[6][1] == "顔を分けています 15/30" and seen[6][0] > seen[4][0]
    assert seen[1][0] == seen[0][0]


@pytest.mark.parametrize("tail,code,word", [
    ("torch.OutOfMemoryError: CUDA out of memory.", "gpu_memory", "GPU のメモリ"), ("OSError: The paging file is too small (os error 1455)", "ram_memory", "PC のメモリ"),
    ("ModuleNotFoundError: No module named 'psd_tools'", "engine_failed", "psd_tools"), ("LocalEntryNotFoundError: x", "engine_missing", "モデル"), ("AssertionError: hoge", "engine_failed", "hoge")])
def test_failure_words(tail, code, word):
    e = split_mod.explain_failure(1, tail)
    assert e.code == code and word in e.message


def test_only_this_pc():
    for u in ("https://127.0.0.1:1", "http://example.com:11434", "http://127.0.0.1:1/x", "http://a@127.0.0.1:1", "http://127.0.0.1:x", ""):
        assert gy.local_base(u) is None
    assert gy.local_base("http://127.0.0.1:11434/") == "http://127.0.0.1:11434"
    assert gy.GpuApps("http://example.com", "").loaded() == []


def test_expires():
    assert gy._seconds_left("2318-05-01T00:00:00.123456789+09:00") > gy.FOREVER
    assert gy._seconds_left("2020-01-01T00:00:00Z") < 0 and gy._seconds_left("x") is None


# ---- 仕事としての流れ ----

def test_success_frees_and_restores(make):
    a = busy_apps()
    r = make(a)
    before = a.free_mb()
    j = r.finish(r.submit())
    assert j.state == "done", j.error
    assert j.files["layers"].read_bytes()[:4] == b"8BPS" and j.files["depth"].read_bytes().endswith(b"_depth")
    c = r.calls()[0]
    assert c["common"] and c["offline"] == "1" and c["cuda"] == "0" and Path(c["cwd"]) == FAKE_REPO and c["src"] and not c["errors"]
    assert c["argv"][c["argv"].index("--resolution") + 1] == "768"
    s = r.m.gpu_yield.status()
    assert s["phase"] == "restored" and s["before_mb"] == before and s["after_mb"] == 11000
    assert {(i["app"], i["state"]) for i in s["items"]} == {("Ollama", "restored"), ("AivisSpeech", "restored")}
    assert_back(a)
    assert j.to_json()["gpu"]["phase"] == "restored"
    assert not list(r.cfg.work_path.glob("gpu-yield*"))
    assert not any(b.get("model") == "idle" for p, b in a.calls if b)          # 動いていなかった物は触らない


def test_enough_room_touches_nothing(make):
    a = FakeApps({"small": {"mb": 500}}, {"u-1": True})
    r = make(a)
    j = r.finish(r.submit())
    assert j.state == "done" and a.calls == [] and r.m.gpu_yield.status()["phase"] == "idle"


def test_short_of_gpu_does_not_start_and_restores(make):
    a = busy_apps()
    a.base_mb = 8500                    # ほかのアプリが使っていて、下ろしても 9GB 空かない
    r = make(a)
    j = r.finish(r.submit())
    assert j.state == "error" and j.error["code"] == "gpu_busy" and "8.5GB" in j.error["message"] and "9.0GB" in j.error["message"]
    assert r.calls() == []
    assert_back(a)


def test_without_permission_to_free(make):
    a = busy_apps()
    r = make(a)
    j = r.finish(r.submit(free_gpu=False))
    assert j.state == "error" and j.error["code"] == "gpu_busy" and a.calls == [] and r.calls() == []


def test_oracle_first(make):
    a = busy_apps()
    r = make(a, lane={"reachable": True, "busy": True, "holder": "render"})
    j = r.finish(r.submit())
    assert j.state == "error" and "render" in j.error["message"] and a.calls == []


@pytest.mark.parametrize("mode,code", [("oom", "gpu_memory"), ("ram", "ram_memory"), ("nomodule", "engine_failed"), ("noresult", "engine_failed")])
def test_failures_restore(make, monkeypatch, mode, code):
    a = busy_apps()
    r = make(a)
    monkeypatch.setenv("FAKE_ST", mode)
    j = r.finish(r.submit())
    assert j.state == "error" and j.error["code"] == code
    assert_back(a)


def test_depth_is_optional(make, monkeypatch):
    r = make(FakeApps())
    monkeypatch.setenv("FAKE_ST", "nodepth")
    j = r.finish(r.submit())
    assert j.state == "done" and list(j.files) == ["layers"]


def test_cancel_stops_child_and_restores(make, monkeypatch):
    a = busy_apps()
    r = make(a)
    monkeypatch.setenv("FAKE_ST", "slow")
    j = r.submit()
    r.wait(j, lambda x: bool(r.calls()) and x.progress > 0.1)
    assert a.loaded == {} and not a.voices["u-1"]
    assert r.m.gpu_yield.status()["phase"] == "paused"
    pid = r.calls()[0]["pid"]
    r.m.cancel(j.id)
    assert j.state == "canceled"
    r.finish(j)
    assert not pid_alive(pid)
    assert_back(a)


@windows
@pytest.mark.parametrize("how", ["cancel", "timeout"])
@pytest.mark.parametrize("boxed", [True, False], ids=["box", "taskkill"])
def test_stop_takes_the_whole_tree(tmp_path, monkeypatch, how, boxed):
    cmd, files = tree_command(tmp_path)
    with stopping(monkeypatch, split_mod, files, how, boxed) as cancel:
        res = split_mod.run_split(cmd, str(tmp_path), dict(os.environ), 8, 600, lambda _v, _t: None, cancel)
    assert (res.canceled, res.timed_out) == (how == "cancel", how == "timeout")
    assert res.returncode == 1 and res.tail == ""


@windows
def test_grandchild_of_an_ended_engine(tmp_path, monkeypatch):
    cmd, files = tree_command(tmp_path, stay=0)
    with stopping(monkeypatch, split_mod, files, "end", True) as cancel:
        res = split_mod.run_split(cmd, str(tmp_path), dict(os.environ), 8, 600, lambda _v, _t: None, cancel)
    assert (res.returncode, res.canceled, res.timed_out) == (0, False, False)


def test_timeout_is_only_for_this_job(make, monkeypatch):
    a = busy_apps()
    r = make(a, autosplit_timeout=1.5, job_timeout=0.01)
    monkeypatch.setenv("FAKE_ST", "slow")
    j = r.finish(r.submit())
    assert j.state == "error" and j.error["code"] == "timeout"
    assert_back(a)
    monkeypatch.setenv("FAKE_ST", "ok")
    r.cfg.autosplit_timeout = 60
    assert r.finish(r.submit()).state == "done"          # 短い job_timeout には縛られない


def test_server_shutdown_restores(make, monkeypatch):
    a = busy_apps()
    r = make(a)
    monkeypatch.setenv("FAKE_ST", "slow")
    j = r.submit()
    r.wait(j, lambda x: bool(r.calls()))
    r.m.shutdown()
    assert not pid_alive(r.calls()[0]["pid"])
    assert_back(a)


# ---- 下ろす・載せ直す ----

def yielder(a: FakeApps, tmp: Path) -> gy.GpuYield:
    return gy.GpuYield(gy.GpuApps(a.url, a.url, poll=0.02), tmp / "gpu-yield.json", retry_wait=0.02, settle=0, log=lambda _s: None)


def test_retry_then_give_up(tmp_path):
    a = busy_apps()
    y = yielder(a, tmp_path)
    y.free(a.free_mb, lambda: False)
    a.fail_load = 1
    assert y.restore() and y.status()["phase"] == "restored"
    assert_back(a)
    y.free(a.free_mb, lambda: False)
    a.fail_load = 99
    assert not y.restore() and y.status()["phase"] == "restore_failed"
    assert not list(tmp_path.glob("gpu-yield*.json"))
    a.close()


def test_app_closed_meanwhile(tmp_path):
    a = busy_apps()
    y = yielder(a, tmp_path)
    y.free(a.free_mb, lambda: False)
    a.close()
    assert y.restore() and {i["state"] for i in y.status()["items"]} == {"closed"}      # アプリごと閉じられたら、起こさない


def test_newcomer_is_put_down_but_not_remembered(tmp_path):
    a = busy_apps()
    y = yielder(a, tmp_path)
    y.free(a.free_mb, lambda: False)
    a.loaded["idle"] = {"mb": 5000}
    y.keep_free()
    assert a.loaded == {}
    y.restore()
    assert_back(a)
    a.close()


def test_cpu_only_model_is_left_alone(tmp_path):
    a = FakeApps({"cpu": {"mb": 4000, "vram": 0}})
    y = yielder(a, tmp_path)
    assert y.free(a.free_mb, lambda: False) == [] and a.calls == [] and not (tmp_path / "gpu-yield.json").exists()
    a.close()


def test_leftover_journal_at_next_start(tmp_path):
    a = busy_apps()
    y = yielder(a, tmp_path)
    y.free(a.free_mb, lambda: False)
    j = json.loads((tmp_path / "gpu-yield.json").read_text(encoding="utf-8"))
    p = subprocess.Popen([sys.executable, "-c", ""])
    p.wait()
    (tmp_path / "gpu-yield.json").write_text(json.dumps({**j, "pid": p.pid}), encoding="utf-8")
    yielder(a, tmp_path).restore_leftovers(pid_alive)
    assert_back(a)
    for old in ({**j, "at": j["at"] - gy.JOURNAL_MAX_AGE - 1}, {**j, "boot": j["boot"] - 9999}, {"x": 1},
                {**j, "items": [{**j["items"][0], "base": "http://example.com"}]}):      # 古い・再起動した・壊れた・外を向いた物は捨てる
        (tmp_path / "gpu-yield.json").write_text(json.dumps(old), encoding="utf-8")
        n = len(a.calls)
        yielder(a, tmp_path).restore_leftovers(pid_alive)
        assert len(a.calls) == n and not (tmp_path / "gpu-yield.json").exists()
    a.close()


def test_another_live_server_keeps_its_journal(tmp_path):
    a = busy_apps()
    y = yielder(a, tmp_path)
    y.free(a.free_mb, lambda: False)
    f = tmp_path / "gpu-yield.json"
    j = json.loads(f.read_text(encoding="utf-8"))
    p = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(30)"])
    try:
        f.write_text(json.dumps({**j, "pid": p.pid}), encoding="utf-8")
        yielder(a, tmp_path).restore_leftovers(pid_alive)
        assert f.exists() and a.loaded == {}
    finally:
        p.kill()
        a.close()


SERVER = """
import os, sys, time
from pathlib import Path
from assetmaker_ai import autosplit, gpu_yield as gy
import threading
tmp, url, repo = Path(sys.argv[1]), sys.argv[2], sys.argv[3]
y = gy.GpuYield(gy.GpuApps(url, url, poll=0.02), tmp / "gpu-yield.json", settle=0)
y.free(lambda: 0, lambda: False)
assert gy.start_guard(y.journal, url, url)
cmd = [sys.executable, "-u", str(autosplit.RUNNER), repo, "--srcp", str(tmp / "a.png"), "--save_dir", str(tmp / "o"), "--resolution", "768", "--num_inference_steps", "8"]
def said(v, t):
    if v > 0.1: (tmp / "ready").write_text("1")
autosplit.run_split(cmd, repo, dict(os.environ), 8, 60, said, threading.Event(), y.note_child)
"""


def test_guard_restores_after_server_is_killed(tmp_path, monkeypatch):
    """AI サーバを木ごと強制終了しても、See-through は残らず、Ollama と声の AI は元に戻る。"""
    a = busy_apps()
    log = tmp_path / "st.log"
    env = {**os.environ, "FAKE_ST": "slow", "FAKE_ST_LOG": str(log), "PYTHONPATH": str(AI_ROOT)}
    p = subprocess.Popen([sys.executable, "-c", SERVER, str(tmp_path), a.url, str(FAKE_REPO)], env=env, cwd=AI_ROOT)
    try:
        end = time.monotonic() + 40
        while not (tmp_path / "ready").exists():
            assert p.poll() is None and time.monotonic() < end
            time.sleep(0.05)
        assert a.loaded == {}
        child = json.loads(log.read_text(encoding="utf-8").splitlines()[0])["pid"]
        if sys.platform == "win32":
            subprocess.run(["taskkill", "/T", "/F", "/PID", str(p.pid)], capture_output=True)
        else:
            os.kill(p.pid, signal.SIGKILL)
        p.wait(timeout=10)
        end = time.monotonic() + 40
        while time.monotonic() < end and not (len(a.loaded) == 2 and a.voices["u-1"]):
            time.sleep(0.1)
        assert_back(a)
        assert not pid_alive(child)
        while time.monotonic() < end and list(tmp_path.glob("gpu-yield*.json")):
            time.sleep(0.1)
        assert not list(tmp_path.glob("gpu-yield*.json"))
    finally:
        if p.poll() is None:
            p.kill()
        a.close()


def test_setup_script_parses_in_windows_powershell():
    """入れ方の台本: 古い PowerShell は BOM が無いと日本語を読み違える。文法も確かめる（動かしはしない）。"""
    f = AI_ROOT / "tools" / "setup-see-through.ps1"
    raw = f.read_bytes()
    assert raw.startswith(b"\xef\xbb\xbf")
    for repo in split_mod.MODELS:
        assert repo.encode() in raw
    ps = shutil.which("powershell") or shutil.which("pwsh")
    if ps is None:
        pytest.skip("PowerShell がない")
    code = f"$e=$null; [void][System.Management.Automation.Language.Parser]::ParseFile('{f}',[ref]$null,[ref]$e); $e | ForEach-Object {{ $_.ToString() }}; exit $e.Count"
    r = subprocess.run([ps, "-NoProfile", "-Command", code], capture_output=True, text=True, encoding="utf-8", errors="replace")
    assert r.returncode == 0, r.stdout + r.stderr
