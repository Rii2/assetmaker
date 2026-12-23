"""顔を読む係を止める所: 待たせない・残さない（face.py の _Child・winjob.py・cli.py の終わり方）。部品は test_face.py の物を使う。"""

from __future__ import annotations

import contextlib
import ctypes
import http.client
import re
import socket
import subprocess
import sys
import threading
import time
from pathlib import Path

import pytest

from assetmaker_ai import cli
from assetmaker_ai import face as face_mod
from test_face import FAKE, JPEG_HEAD, ORIGIN, Rig, code, jpeg, make  # noqa: F401  make は fixture
from test_winjob import emptied, inside, windows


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
