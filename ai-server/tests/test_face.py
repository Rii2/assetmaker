"""顔を読む口（face.py・face_runner.py）。子は偽の係（fake_face.py）を、この試験の Python で起こす。"""

from __future__ import annotations

import contextlib
import ctypes
import http.client
import io
import re
import socket
import subprocess
import sys
import threading
import time
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from PIL import Image

from assetmaker_ai import cli
from assetmaker_ai import face as face_mod
from assetmaker_ai.app import create_app
from assetmaker_ai.config import Config, load_config
from assetmaker_ai.gpu import GpuProbe
from test_winjob import emptied, inside, windows

FAKE = Path(__file__).parent / "fake_face.py"
ORIGIN = {"Origin": "http://127.0.0.1:5180"}
JPEG_HEAD = {**ORIGIN, "Content-Type": "image/jpeg"}


def jpeg(w=64, h=48, fmt="JPEG") -> bytes:
    b = io.BytesIO()
    Image.new("RGB", (w, h), (200, 150, 120)).save(b, format=fmt)
    return b.getvalue()


class Rig:
    def __init__(self, tmp_path: Path, monkeypatch, **kw):
        self.mode_file = tmp_path / "mode"
        self.log = tmp_path / "boots"
        model = tmp_path / "model.task"
        model.write_bytes(b"x")
        monkeypatch.setenv("FAKE_FACE_MODE_FILE", str(self.mode_file))
        monkeypatch.setenv("FAKE_FACE_LOG", str(self.log))
        monkeypatch.delenv("FAKE_FACE_BOOT", raising=False)
        self.cfg = Config(work_dir=str(tmp_path / "jobs"), models_dir=str(tmp_path / "models"), oracle_check=False,
                          face_python=sys.executable, face_model=str(model))
        probe = GpuProbe(self.cfg, smi=lambda: {"present": False, "name": None, "total_mb": 0, "free_mb": 0},
                         lane=lambda: {"reachable": False, "busy": False, "holder": None})
        self.now = 0.0
        self.service = face_mod.FaceService(self.cfg, runner=FAKE, clock=lambda: self.now, **kw)
        self.client = TestClient(create_app(self.cfg, probe, face_service=self.service), base_url="http://127.0.0.1:5181")

    def mode(self, m: str):
        self.mode_file.write_text(m, encoding="ascii")

    def boots(self) -> int:
        return len(self.log.read_text(encoding="ascii").split()) if self.log.exists() else 0

    def send(self, data=None, headers=None):
        return self.client.post("/api/face/frame", content=data if data is not None else jpeg(), headers=headers or JPEG_HEAD)

    def child(self) -> subprocess.Popen:
        return self.service._child.proc


@pytest.fixture
def make(tmp_path, monkeypatch):
    made: list[Rig] = []

    def f(**kw) -> Rig:
        r = Rig(tmp_path, monkeypatch, **kw)
        r.client.__enter__()
        made.append(r)
        return r

    yield f
    for r in made:
        r.client.__exit__(None, None, None)
        assert r.service._child is None


@contextlib.contextmanager
def held(pid: int):
    """プロセスをつかんでおく（番号の使い回しに当たらない）。渡す関数は「n 秒までに終わったか」。"""
    k = ctypes.windll.kernel32
    h = k.OpenProcess(0x00100000, False, pid)                 # SYNCHRONIZE
    assert h
    try:
        yield lambda seconds: k.WaitForSingleObject(h, int(seconds * 1000)) == 0
    finally:
        k.CloseHandle(h)


def code(r) -> str:
    return r.json()["error"]["code"]


def test_start_on_first_frame_and_reuse(make):
    rig = make()
    assert rig.client.get("/api/face/status", headers=ORIGIN).json() == {"available": True, "running": False, "reason": ""}
    assert rig.boots() == 0                                   # 状態を聞いただけでは起こさない
    r = rig.send()
    assert r.status_code == 200, r.text
    assert r.json()["face"]["shapes"]["jawOpen"] == 0.5 and len(r.json()["face"]["matrix"]) == 16
    assert len(r.json()["face"]["box"]) == 4 and r.json()["ms"] >= 0
    rig.mode("noface")
    assert rig.send().json()["face"] is None
    assert rig.boots() == 1
    assert rig.client.get("/api/face/status", headers=ORIGIN).json()["running"] is True


def test_stdout_noise_does_not_break_replies(make):
    rig = make()
    rig.mode("print")
    for _ in range(2):
        assert rig.send().json()["face"]["shapes"]["jawOpen"] == 0.5


def test_stop(make):
    rig = make()
    assert rig.client.post("/api/face/stop", headers=ORIGIN).json() == {"stopped": False}
    rig.send()
    proc = rig.child()
    assert rig.client.post("/api/face/stop", headers=ORIGIN).json() == {"stopped": True}
    assert proc.poll() is not None
    assert rig.client.get("/api/face/status", headers=ORIGIN).json()["running"] is False
    assert rig.send().status_code == 200 and rig.boots() == 2


@windows
@pytest.mark.parametrize("mode", ["hang", "freeze"])
def test_stuck_child_delays_nobody(make, monkeypatch, mode):
    """固まった係（freeze はネイティブの中で止まった時）は、上限の時間ですぐ止まる。実体の Python も残らず、次の 1 枚は普通に読める。"""
    called: list = []
    monkeypatch.setattr(subprocess, "run", lambda *a, **k: called.append(a))      # taskkill は、混んだ PC で 10 秒以上返らないことがある
    rig = make(frame_timeout=0.5)
    rig.send()
    job = rig.service._child.job
    assert inside(job) >= 1
    rig.mode(mode)
    t = time.perf_counter()
    assert code(rig.send()) == "face_failed"
    took = time.perf_counter() - t
    assert took < 3 and emptied(job) and not called, (took, inside(job), called)
    rig.mode("ok")
    assert rig.send().status_code == 200
    job = rig.service._child.job
    assert rig.client.post("/api/face/stop", headers=ORIGIN).json() == {"stopped": True}
    assert emptied(job) and not called


@windows
def test_stop_without_the_box(make, monkeypatch):
    """ジョブに入れられない時も止まる（起動役を止めると、実体も終わる）。"""
    monkeypatch.setattr(face_mod.KillJob, "add", lambda self, proc: False)
    rig = make()
    rig.send()
    with held(int(rig.log.read_text(encoding="ascii").split()[0])) as gone:
        assert not gone(0)
        assert rig.client.post("/api/face/stop", headers=ORIGIN).json() == {"stopped": True}
        assert gone(10)
    assert rig.send().status_code == 200


@windows
@pytest.mark.parametrize("who", ["child", "server"])
def test_native_crash_makes_no_report(make, monkeypatch, who):
    """ネイティブで落ちても、記憶の写し（読みかけの絵を含みうる）を Windows のエラー報告に作らせない。係も、AI サーバも。"""
    rig = make()
    rig.mode("errmode")
    if who == "child":
        monkeypatch.setattr(face_mod, "no_crash_report", lambda: None)     # この印は子へ写るので、親の分は外して確かめる
    k = ctypes.windll.kernel32
    old = k.SetErrorMode(0)                                   # Git Bash から起こすと初めから付いているので、まっさらにする
    try:
        m = re.search(r"errmode=(\d+)", rig.send().json()["error"]["message"])
        mine = k.GetErrorMode()
    finally:
        k.SetErrorMode(old)
    assert m and int(m[1]) & 0x0002                           # SEM_NOGPFAULTERRORBOX
    assert bool(mine & 0x0002) == (who == "server")


def test_busy_and_stop_while_reading(make):
    rig = make()
    rig.send()
    rig.mode("hang")
    out: list = []
    t = threading.Thread(target=lambda: out.append(rig.send()))
    t.start()
    for _ in range(200):
        if rig.service._busy.locked():
            break
        time.sleep(0.01)
    r = rig.send()
    assert r.status_code == 429 and code(r) == "face_busy"
    assert rig.client.post("/api/face/stop", headers=ORIGIN).json() == {"stopped": True}
    t.join(10)
    assert out and out[0].status_code == 409 and code(out[0]) == "face_stopped"
    assert not rig.service._fails                             # 止めた物は落ちた数に入れない


def test_busy_and_stop_while_booting(make, monkeypatch):
    rig = make()
    monkeypatch.setenv("FAKE_FACE_BOOT", "noready")
    out: list = []
    t = threading.Thread(target=lambda: out.append(rig.send()))
    t.start()
    for _ in range(1000):
        if rig.boots():
            break
        time.sleep(0.01)
    proc = rig.child()
    assert code(rig.send()) == "face_busy" and rig.boots() == 1     # 起動の途中に来ても、2 つ目は起こさない
    assert rig.client.post("/api/face/stop", headers=ORIGIN).json() == {"stopped": True}
    t.join(15)
    assert out[0].status_code == 409 and code(out[0]) == "face_stopped"
    assert proc.poll() is not None and not rig.service._fails
    monkeypatch.setenv("FAKE_FACE_BOOT", "")
    assert rig.send().status_code == 200


def test_frame_received_before_stop_does_not_restart_child(make, monkeypatch):
    """止める前に届いていた 1 枚（絵の検査の途中）が、止めた後から係を起こし直さない。"""
    rig = make()
    rig.send()
    seen, go, check = threading.Event(), threading.Event(), face_mod.check_jpeg

    def slow(data):
        seen.set()
        go.wait(10)
        check(data)

    monkeypatch.setattr(face_mod, "check_jpeg", slow)
    out: list = []
    t = threading.Thread(target=lambda: out.append(rig.send()))
    t.start()
    assert seen.wait(10)
    assert rig.client.post("/api/face/stop", headers=ORIGIN).json() == {"stopped": True}
    go.set()
    t.join(15)
    assert out[0].status_code == 409 and code(out[0]) == "face_stopped"
    assert rig.boots() == 1 and rig.service._child is None
    assert rig.send().status_code == 200 and rig.boots() == 2       # 止めた後に来た 1 枚は、いつもどおり


@pytest.mark.parametrize("boot", ["", "noready"])
def test_server_end_does_not_wait_for_stuck_child(tmp_path, monkeypatch, boot):
    """サーバを行儀よく終わらせる時（Ctrl+C）、固まった係の時間切れ（ここでは 60 秒）を待たない。"""
    rig = Rig(tmp_path, monkeypatch, start_timeout=60, frame_timeout=60)
    monkeypatch.setenv("FAKE_FACE_BOOT", boot)
    rig.mode("hang")
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        rig.cfg.port = s.getsockname()[1]
    server = cli.make_server(rig.client.app, rig.cfg)
    out: list = []

    def send():
        c = http.client.HTTPConnection("127.0.0.1", rig.cfg.port, timeout=90)
        c.request("POST", "/api/face/frame", jpeg(), JPEG_HEAD)
        out.append(c.getresponse().status)
        c.close()

    run, one = threading.Thread(target=server.run, daemon=True), threading.Thread(target=send, daemon=True)
    try:
        run.start()
        for _ in range(1000):
            if server.started:
                break
            time.sleep(0.01)
        one.start()
        for _ in range(1000):
            if rig.boots():
                break
            time.sleep(0.01)
        proc = rig.child()
        server.should_exit = True                                   # Ctrl+C と同じ
        run.join(30)
        assert not run.is_alive() and proc.poll() is not None
        one.join(5)
        assert out == [409]
    finally:
        server.should_exit = server.force_exit = True
        rig.service.shutdown()
        run.join(10)


def test_crash_restarts_up_to_three_times_a_minute(make):
    rig = make()
    rig.mode("crash")
    for _ in range(4):                                        # 最初の 1 回 + 起こし直し 3 回
        r = rig.send()
        assert r.status_code == 503 and code(r) == "face_failed" and "起こし直します" in r.json()["error"]["message"]
    assert rig.boots() == 4
    r = rig.send()
    assert r.status_code == 503 and "何度も" in r.json()["error"]["message"] and rig.boots() == 4
    s = rig.client.get("/api/face/status", headers=ORIGIN).json()
    assert s["available"] is False and "何度も" in s["reason"]
    rig.now = 61.0
    rig.mode("ok")
    assert rig.send().status_code == 200 and rig.boots() == 5


def test_crash_then_next_frame_recovers(make):
    rig = make()
    rig.mode("crash")
    assert rig.send().status_code == 503
    rig.mode("ok")
    assert rig.send().status_code == 200


def test_timeout_and_broken_reply_and_child_error(make):
    rig = make(frame_timeout=0.5)
    rig.send()
    proc = rig.child()
    rig.mode("hang")
    assert code(rig.send()) == "face_failed"
    assert proc.poll() is not None and "秒待っても返事がありません" in rig.service._last_error
    rig.mode("garbage")
    assert code(rig.send()) == "face_failed"
    rig.mode("error")
    r = rig.send()
    assert code(r) == "face_failed" and "RuntimeError" in r.json()["error"]["message"]
    rig.mode("ok")
    assert rig.send().status_code == 200                      # 読めなかっただけなら子はそのまま


@pytest.mark.parametrize("mode", ["huge", "empty"])
def test_broken_replies_are_failures_not_500(make, mode):
    rig = make()
    rig.mode(mode)
    r = rig.send()
    assert r.status_code == 503 and code(r) == "face_failed" and rig.service._child is None
    rig.mode("ok")
    assert rig.send().status_code == 200


def test_idle_child_exits_and_is_restarted_without_counting(make):
    rig = make(idle=0.3)
    rig.send()
    proc = rig.child()
    proc.wait(10)
    assert proc.returncode == 0
    assert rig.client.get("/api/face/status", headers=ORIGIN).json()["running"] is False
    assert rig.send().status_code == 200 and rig.boots() == 2 and not rig.service._fails


@pytest.mark.parametrize("boot,word", [("loadfail", "mediapipe"), ("noready", "1 秒待っても準備ができません")])
def test_boot_failures_give_reason(make, monkeypatch, boot, word):
    rig = make(start_timeout=1.0)
    monkeypatch.setenv("FAKE_FACE_BOOT", boot)
    r = rig.send()
    assert r.status_code == 503 and code(r) == "face_failed" and word in r.json()["error"]["message"]
    assert rig.service._child is None


def test_child_exits_when_stdin_closes(make):
    rig = make()
    rig.send()
    proc = rig.child()
    proc.stdin.close()
    proc.wait(10)
    assert proc.returncode == 0


@windows
@pytest.mark.parametrize("boot", ["", "noready", "freeze"])
def test_child_dies_when_server_process_is_killed(tmp_path, monkeypatch, boot):
    """AI サーバが急に落ちても、係は残らない。読み込みの途中（noready）でも、ネイティブの中で固まっていても（freeze）。"""
    model = tmp_path / "model.task"
    model.write_bytes(b"x")
    log = tmp_path / "boots"
    monkeypatch.setenv("FAKE_FACE_LOG", str(log))
    monkeypatch.setenv("FAKE_FACE_BOOT", boot)
    wait = f"while not (os.path.exists({str(log)!r}) and os.path.getsize({str(log)!r})): time.sleep(0.01)\n" if boot else "t.join()\n"
    code_ = ("import io,os,sys,threading,time\nfrom PIL import Image\nfrom assetmaker_ai.face import FaceService\n"
             "from assetmaker_ai.config import Config\n"
             f"s=FaceService(Config(face_python=sys.executable, face_model={str(model)!r}), runner={str(FAKE)!r})\n"
             "b=io.BytesIO(); Image.new('RGB',(8,8)).save(b,'JPEG')\n"
             "t=threading.Thread(target=s.frame, args=(b.getvalue(),), daemon=True); t.start()\n"
             + wait + "time.sleep(0.3); print('ok', flush=True); time.sleep(60)\n")
    parent = subprocess.Popen([sys.executable, "-c", code_], cwd=str(Path(__file__).parent.parent), stdout=subprocess.PIPE)
    try:
        assert parent.stdout.readline().strip() == b"ok"
        with held(int(log.read_text(encoding="ascii").split()[0])) as gone:
            assert not gone(0)                                # まだ動いている
            parent.kill()                                     # 親だけを落とす
            parent.wait(10)
            assert gone(10)
    finally:
        if parent.poll() is None:
            parent.kill()
        parent.stdout.close()


def test_bad_pictures(make):
    rig = make()
    png = jpeg(fmt="PNG")
    for data, headers in ((png, JPEG_HEAD), (b"not a picture", JPEG_HEAD), (jpeg()[:200], JPEG_HEAD),
                          (jpeg(1281, 10), JPEG_HEAD), (jpeg(10, 1281), JPEG_HEAD), (b"", JPEG_HEAD),
                          (jpeg(), {**ORIGIN, "Content-Type": "image/png"}), (jpeg(), ORIGIN)):
        r = rig.send(data, headers)
        assert r.status_code == 400 and code(r) == "bad_image", (len(data), r.text)
    assert rig.boots() == 0
    assert rig.send(jpeg(1280, 720)).status_code == 200


def test_guards_apply_to_new_routes(make):
    rig = make()
    big = b"\xff\xd8\xff" + b"0" * (2 * 1024 * 1024)
    r = rig.send(big)
    assert r.status_code == 413 and code(r) == "too_large"
    for path in ("/api/face/frame", "/api/face/stop", "/api/voice/reading"):
        r = rig.client.post(path, content=jpeg(), headers={"Origin": "http://evil.example", "Content-Type": "image/jpeg"})
        assert r.status_code == 403 and code(r) == "forbidden_origin", path
        r = rig.client.post(path, content=jpeg(), headers={**JPEG_HEAD, "Host": "evil.example:5181"})
        assert r.status_code == 403, path
        r = rig.client.post(path, content=iter([jpeg()]), headers=JPEG_HEAD)      # 長さの分からない本体
        assert r.status_code == 411, path
    assert rig.client.get("/api/face/status", headers={"Origin": "http://evil.example"}).status_code == 403
    assert rig.boots() == 0
    r = rig.client.options("/api/face/frame", headers={**ORIGIN, "Access-Control-Request-Headers": "content-type"})
    assert r.status_code == 204 and r.headers["access-control-allow-origin"] == ORIGIN["Origin"]


def test_unavailable_reasons(tmp_path):
    f = tmp_path / "there"
    f.write_bytes(b"x")
    cases = [({}, "face_python"), ({"face_python": str(tmp_path / "no.exe")}, "ありません"),
             ({"face_python": str(f)}, "face_model"), ({"face_python": str(f), "face_model": str(tmp_path / "no.task")}, "ありません")]
    for kw, word in cases:
        s = face_mod.FaceService(Config(**kw))
        st = s.status()
        assert st["available"] is False and word in st["reason"], (kw, st)
        with pytest.raises(face_mod.ApiError) as e:
            s.frame(jpeg())
        assert e.value.status == 503 and e.value.code == "face_unavailable"


def test_config_keys_from_env(tmp_path):
    c = load_config(tmp_path, {"ASSETMAKER_AI_FACE_PYTHON": "py.exe", "ASSETMAKER_AI_FACE_MODEL": "m.task"})
    assert c.face_python == "py.exe" and c.face_model == "m.task"
    assert Config().face_python == "" and Config().face_model == ""
