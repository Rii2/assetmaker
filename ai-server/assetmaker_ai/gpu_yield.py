"""重い AI を動かす間だけ、GPU を使っている Ollama と AivisSpeech のモデルを下ろし、終わったら元どおりに載せ直す。

契約: docs/assetmaker/autosplit-contract.md §7。

- 下ろす = 相手の API に「メモリから下ろす」を頼むだけ。プログラムは止めない（Ollama も AivisSpeech も起動したまま）。
- 載せ直すのは、下ろす前に GPU に載っていた物だけ。動いていなかった物は始めない。
- 下ろす前に、何を下ろすかをファイル（覚え書き）に書く。成功・失敗・中止・時間切れのどれでも載せ直す。
  AI サーバごと落ちたときは、別に起こした見張り（guard）が、サーバが居なくなったのを見て載せ直す。
  見張りも居なければ、次に AI サーバが起きたときに載せ直す（半日より古い・PC を再起動した後なら捨てる）。
- つなぐ先は、この PC（127.0.0.1 / localhost / ::1）の http だけ。Oracle には何も頼まない（読むだけ。gpu.py）。

標準ライブラリだけで書く（見張りは `python -m assetmaker_ai.gpu_yield guard …` で単体でも動く）。
"""

from __future__ import annotations

import datetime
import json
import os
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Callable

ROOT = Path(__file__).resolve().parent.parent
LOOPBACK = ("127.0.0.1", "localhost", "::1")
JOURNAL_MAX_AGE = 12 * 3600.0
FOREVER = 10 * 365 * 24 * 3600.0     # Ollama の「ずっと載せておく」は、遠い先の時刻で返る
APP_LABEL = {"ollama": "Ollama", "aivis": "AivisSpeech"}

# http(method, url, body, timeout) -> (status, bytes)。試験で差し替える
Http = Callable[[str, str, "dict | None", float], "tuple[int, bytes]"]


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def default_http(method: str, url: str, body: dict | None, timeout: float) -> tuple[int, bytes]:
    data = None if body is None else json.dumps(body).encode("utf-8")
    req = urllib.request.Request(url, data=data if data is not None else (b"" if method == "POST" else None), method=method,
                                 headers={"Content-Type": "application/json", "Accept": "application/json"})
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), _NoRedirect)
    try:
        with opener.open(req, timeout=timeout) as r:
            return r.status, r.read(4_000_000)
    except urllib.error.HTTPError as e:
        return e.code, e.read(64 * 1024)


def local_base(url: str) -> str | None:
    """この PC の http の口なら、末尾の / を取った形。違えば None。"""
    try:
        p = urllib.parse.urlsplit((url or "").strip())
        host = (p.hostname or "").lower()
        _ = p.port
    except ValueError:
        return None
    if p.scheme != "http" or host not in LOOPBACK or p.username or p.password or p.path not in ("", "/") or p.query or p.fragment:
        return None
    return f"http://{p.netloc}"


def _json(raw: bytes):
    try:
        return json.loads(raw.decode("utf-8"))
    except (ValueError, UnicodeDecodeError):
        return None


def _seconds_left(expires: str) -> float | None:
    """Ollama の expires_at（RFC3339・ナノ秒つき）まで何秒か。読めなければ None。"""
    s = str(expires or "").strip().replace("Z", "+00:00")
    try:
        if "." in s:                                   # Python は 6 桁までしか読まない
            head, tail = s.split(".", 1)
            i = 0
            while i < len(tail) and tail[i].isdigit():
                i += 1
            s = f"{head}.{tail[:i][:6].ljust(6, '0')}{tail[i:]}"
        d = datetime.datetime.fromisoformat(s)
        if d.tzinfo is None:
            d = d.replace(tzinfo=datetime.timezone.utc)
        return (d - datetime.datetime.now(datetime.timezone.utc)).total_seconds()
    except (ValueError, OverflowError):
        return None


def boot_stamp() -> float:
    """PC が起きた時刻のおおよそ（再起動したかを見分ける）。"""
    return time.time() - time.monotonic()


class GpuApps:
    """Ollama と AivisSpeech に、載せている物を聞く・下ろす・載せる。"""

    def __init__(self, ollama_url: str, voice_url: str, http: Http | None = None, *, poll: float = 0.5):
        self.ollama, self.aivis = local_base(ollama_url), local_base(voice_url)
        self.http = http or default_http
        self.poll = poll

    def _call(self, method: str, url: str, body: dict | None = None, timeout: float = 5.0) -> tuple[int, object]:
        try:
            st, raw = self.http(method, url, body, timeout)
            return st, _json(raw)
        except (OSError, urllib.error.URLError, TimeoutError, ValueError):
            return 0, None

    # ---- 聞く ----
    def _ollama_loaded(self, timeout: float = 3.0) -> list[dict]:
        if not self.ollama:
            return []
        st, j = self._call("GET", f"{self.ollama}/api/ps", None, timeout)
        out = []
        for m in (j.get("models") or []) if st == 200 and isinstance(j, dict) else []:
            name = m.get("name") or m.get("model") if isinstance(m, dict) else None
            vram = m.get("size_vram") if isinstance(m, dict) else 0
            if not isinstance(name, str) or not name or not isinstance(vram, (int, float)) or vram <= 0:
                continue                                                  # CPU だけに載っている物は GPU を空けないので触らない
            left = _seconds_left(m.get("expires_at"))
            keep = -1 if left is not None and left > FOREVER else (max(60, int(left)) if left is not None else None)
            ctx = m.get("context_length")
            out.append({"app": "ollama", "base": self.ollama, "id": name, "name": name, "mb": int(vram // 1_000_000), "keep": keep,
                        "ctx": ctx if isinstance(ctx, int) and ctx > 0 else None})
        return out

    def _aivis_loaded(self, timeout: float = 3.0) -> list[dict]:
        if not self.aivis:
            return []
        st, j = self._call("GET", f"{self.aivis}/aivm_models", None, timeout)      # VOICEVOX にはこの口が無い（404）
        out = []
        for uid, info in (j.items() if st == 200 and isinstance(j, dict) else []):
            if not isinstance(info, dict) or info.get("is_loaded") is not True or not _plain_id(uid):
                continue
            man = info.get("manifest")
            name = man.get("name") if isinstance(man, dict) else None
            out.append({"app": "aivis", "base": self.aivis, "id": uid, "name": name if isinstance(name, str) and name else "声のモデル", "mb": None})
        return out

    def loaded(self) -> list[dict]:
        return self._ollama_loaded() + self._aivis_loaded()

    def _is_loaded(self, it: dict) -> bool:
        cur = self._ollama_loaded() if it["app"] == "ollama" else self._aivis_loaded()
        return any(c["id"] == it["id"] for c in cur)

    # ---- 下ろす・載せる ----
    def unload(self, it: dict, wait: float = 30.0) -> bool:
        if it["app"] == "ollama":
            st, _ = self._call("POST", f"{self.ollama}/api/generate", {"model": it["id"], "keep_alive": 0, "stream": False}, 30.0)
            if st == 400:      # 文章の埋め込み用のモデルは generate を受けない
                self._call("POST", f"{self.ollama}/api/embed", {"model": it["id"], "input": [], "keep_alive": 0}, 30.0)
        else:
            self._call("POST", f"{self.aivis}/aivm_models/{it['id']}/unload", None, 30.0)
        end = time.monotonic() + wait
        while self._is_loaded(it):               # 答えている途中のモデルは、答え終わってから下りる
            if time.monotonic() >= end:
                return False
            time.sleep(self.poll)
        return True

    def load(self, it: dict, timeout: float = 300.0) -> bool:
        if self._is_loaded(it):                  # もう誰かが載せた
            return True
        if it["app"] == "ollama":
            body: dict = {"model": it["id"], "stream": False}
            if it.get("keep") is not None:
                body["keep_alive"] = it["keep"]
            gen = {**body, **({"options": {"num_ctx": it["ctx"]}} if it.get("ctx") else {})}
            st, _ = self._call("POST", f"{self.ollama}/api/generate", gen, timeout)
            if st == 400:
                st, _ = self._call("POST", f"{self.ollama}/api/embed", {**body, "input": []}, timeout)
            return st == 200
        st, _ = self._call("POST", f"{self.aivis}/aivm_models/{it['id']}/load", None, timeout)
        return 200 <= st < 300

    def reachable(self, it: dict) -> bool:
        path = "/api/version" if it["app"] == "ollama" else "/version"
        return self._call("GET", f"{self.ollama if it['app'] == 'ollama' else self.aivis}{path}", None, 3.0)[0] != 0


def _plain_id(s: object) -> bool:
    return isinstance(s, str) and 0 < len(s) <= 64 and all(c.isalnum() or c in "-_" for c in s)


def _public(it: dict, state: str) -> dict:
    return {"app": APP_LABEL.get(it["app"], it["app"]), "name": it["name"], "mb": it.get("mb"), "state": state}


class GpuYield:
    """下ろす・載せ直すの 1 組。phase: idle → freeing → paused → restoring → restored（載せられない物があれば restore_failed）。"""

    def __init__(self, apps: GpuApps, journal: Path, *, retry_wait: float = 3.0, retries: int = 3,
                 settle: float = 1.0, log: Callable[[str], None] | None = None):
        self.apps, self.journal = apps, journal
        self.retry_wait, self.retries, self.settle = retry_wait, retries, settle
        self.log = log or (lambda s: print(s, file=sys.stderr, flush=True))
        self._lock = threading.RLock()
        self._status: dict = {"phase": "idle", "items": [], "before_mb": None, "after_mb": None}
        self._items: list[dict] = []
        self.on_change: Callable[[], None] = lambda: None

    # ---- 画面に出す状態 ----
    def status(self) -> dict:
        with self._lock:
            return json.loads(json.dumps(self._status))

    def _set(self, **kw) -> None:
        with self._lock:
            self._status.update(kw)
        self.on_change()

    def _mark(self, it: dict, state: str) -> None:
        with self._lock:
            for p in self._status["items"]:
                if p["app"] == APP_LABEL.get(it["app"]) and p["name"] == it["name"]:
                    p["state"] = state
        self.on_change()

    # ---- 覚え書き ----
    def _write(self, path: Path, items: list[dict], child: int | None = None) -> None:
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp = path.with_name(f"{path.name}.{os.getpid()}.tmp")
        tmp.write_text(json.dumps({"version": 1, "pid": os.getpid(), "child": child, "at": time.time(), "boot": boot_stamp(), "items": items},
                                  ensure_ascii=False), encoding="utf-8")
        os.replace(tmp, path)

    def note_child(self, pid: int) -> None:
        """重い AI のプロセスの番号も書く（見張りは、これが終わるのを待ってから載せ直す）。"""
        with self._lock:
            if self._items:
                self._write(self.journal, self._items, pid)

    @staticmethod
    def read_journal(path: Path) -> dict | None:
        """読める・新しい・PC を再起動していない覚え書き。捨ててよい物は None。"""
        try:
            j = json.loads(path.read_text(encoding="utf-8"))
            items = [i for i in j["items"] if isinstance(i, dict) and i.get("app") in APP_LABEL and local_base(i.get("base", ""))
                     and isinstance(i.get("id"), str) and isinstance(i.get("name"), str) and (i["app"] == "ollama" or _plain_id(i["id"]))]
            at, boot = float(j["at"]), float(j["boot"])
        except (OSError, ValueError, KeyError, TypeError):
            return None
        if not items or not 0 <= time.time() - at < JOURNAL_MAX_AGE or abs(boot - boot_stamp()) > 180:
            return None
        return {"items": items, "pid": int(j.get("pid") or 0), "child": int(j.get("child") or 0)}

    def leftovers(self, alive: Callable[[int], bool]) -> list[Path]:
        """持ち主が居なくなった覚え書き（載せ直す途中で落ちた物も）。"""
        out = []
        for p in sorted(self.journal.parent.glob(f"{self.journal.stem}*.json")) if self.journal.parent.is_dir() else []:
            j = self.read_journal(p)
            if j is None:
                p.unlink(missing_ok=True)
            elif j["pid"] == os.getpid() or not alive(j["pid"]):
                out.append(p)
        return out

    # ---- 下ろす ----
    def free(self, free_mb: Callable[[], int], canceled: Callable[[], bool]) -> list[dict]:
        """GPU に載っている物を全部下ろす。覚え書きを先に書く。返り値 = 下ろした（下ろそうとした）物。"""
        before = free_mb()
        items = self.apps.loaded()
        old = self.read_journal(self.journal)             # 前に落ちて、まだ載せ直していない物があれば引き継ぐ
        for o in (old["items"] if old else []):
            if not any(i["app"] == o["app"] and i["id"] == o["id"] for i in items):
                items.append(o)
        with self._lock:
            self._items = items
            self._status = {"phase": "freeing", "items": [_public(i, "stopping") for i in items], "before_mb": before, "after_mb": None}
            if items:
                self._write(self.journal, items)
        self.on_change()
        for it in items:
            if canceled():
                return items
            ok = self.apps.unload(it)
            self._mark(it, "paused" if ok else "stop_failed")
        if items:
            time.sleep(self.settle)                       # ドライバーが空きを返すまで少し待つ
        self._set(phase="paused", after_mb=free_mb())
        return items

    def keep_free(self) -> None:
        """分けている間に載ってきた物を下ろす（載せ直す一覧には足さない: 使う人が次に呼べば勝手に載る）。"""
        for it in self.apps.loaded():
            self.apps.unload(it, wait=5.0)

    # ---- 載せ直す ----
    def restore(self) -> bool:
        """覚え書きにある物を載せ直す。何度呼んでもよい。全部載ったら True。"""
        claim = self.journal.with_name(f"{self.journal.stem}.restoring-{os.getpid()}.json")
        try:
            os.replace(self.journal, claim)               # 2 つの物が同時に載せ直さないように、先に名前を替えて自分の物にする
        except FileNotFoundError:
            return True
        except OSError as e:
            self.log(f"GPU を元に戻す覚え書きを開けません: {e}")
            return False
        return self.restore_file(claim)

    def restore_file(self, path: Path) -> bool:
        j = self.read_journal(path)
        if j is None:
            path.unlink(missing_ok=True)
            return True
        items = j["items"]
        with self._lock:
            keep = self._status if self._status["items"] else {"before_mb": None, "after_mb": None}
            self._status = {**keep, "phase": "restoring", "items": [_public(i, "restoring") for i in items]}
        self.on_change()
        left = list(items)
        for n in range(self.retries):
            for it in list(left):
                if self.apps.load(it):
                    left.remove(it)
                    self._mark(it, "restored")
                    if left:
                        self._write(path, left)           # ここで落ちても、残りだけ載せ直せる
                elif not self.apps.reachable(it):         # アプリごと閉じられていた。起こしはしない
                    left.remove(it)
                    self._mark(it, "closed")
            if not left:
                break
            time.sleep(self.retry_wait * (n + 1))
        for it in left:
            self._mark(it, "restore_failed")
            self.log(f"{APP_LABEL[it['app']]} の {it['name']} を載せ直せませんでした（次に使うときに自動で載ります）")
        path.unlink(missing_ok=True)
        with self._lock:
            self._items = []
        self._set(phase="restore_failed" if left else "restored")
        return not left

    def restore_leftovers(self, alive: Callable[[int], bool]) -> None:
        for p in self.leftovers(alive):
            self.log("前回、GPU を空けたまま終わっていました。元に戻します")
            if p == self.journal:
                self.restore()
            else:
                self.restore_file(p)


# ---- 見張り ---------------------------------------------------------------------------------------

def start_guard(journal: Path, ollama_url: str, voice_url: str, pid: int | None = None) -> bool:
    """AI サーバが急に落ちたときの備え。サーバの子にすると一緒に止められるので、間に 1 つ挟んで親子を切る。"""
    cmd = [sys.executable, "-m", "assetmaker_ai.gpu_yield", "spawn", "--journal", str(journal), "--pid", str(pid or os.getpid()),
           "--ollama", ollama_url, "--voice", voice_url]
    flags = 0x08000000 if sys.platform == "win32" else 0            # CREATE_NO_WINDOW
    try:
        r = subprocess.run(cmd, cwd=ROOT, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                           creationflags=flags, timeout=20)
        return r.returncode == 0
    except (OSError, subprocess.SubprocessError):
        return False


def _spawn(argv: list[str]) -> int:
    cmd = [sys.executable, "-m", "assetmaker_ai.gpu_yield", "guard", *argv]
    kw: dict = {"start_new_session": True} if sys.platform != "win32" else {"creationflags": 0x08000000 | 0x00000200}
    subprocess.Popen(cmd, cwd=ROOT, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, close_fds=True, **kw)
    return 0


def guard(journal: Path, pid: int, y: GpuYield, *, alive: Callable[[int], bool], poll: float = 1.0, child_wait: float = 60.0) -> str:
    """サーバが居る間は待つ。覚え書きが無くなったら終わり。サーバが先に居なくなったら、重い AI が終わるのを待って載せ直す。"""
    mine = journal.with_name(f"{journal.stem}.restoring-{pid}.json")
    while alive(pid):
        if not journal.exists() and not mine.exists():
            return "done"
        time.sleep(poll)
    j = GpuYield.read_journal(journal)
    end = time.monotonic() + child_wait
    while j and j["child"] and alive(j["child"]) and time.monotonic() < end:
        time.sleep(poll)
    if mine.exists():                       # 載せ直す途中で落ちた
        try:
            claim = journal.with_name(f"{journal.stem}.restoring-{os.getpid()}.json")
            os.replace(mine, claim)
            y.restore_file(claim)
        except OSError:
            pass
    y.restore()
    return "restored"


def main(argv: list[str] | None = None) -> int:
    import argparse

    from .engines import pid_alive

    ap = argparse.ArgumentParser(prog="assetmaker_ai.gpu_yield")
    ap.add_argument("cmd", choices=("spawn", "guard"))
    ap.add_argument("--journal", required=True)
    ap.add_argument("--pid", type=int, required=True)
    ap.add_argument("--ollama", default="")
    ap.add_argument("--voice", default="")
    a = ap.parse_args(argv)
    if a.cmd == "spawn":
        return _spawn(["--journal", a.journal, "--pid", str(a.pid), "--ollama", a.ollama, "--voice", a.voice])
    y = GpuYield(GpuApps(a.ollama, a.voice), Path(a.journal), log=lambda _s: None)
    guard(Path(a.journal), a.pid, y, alive=pid_alive)
    return 0


if __name__ == "__main__":
    sys.exit(main())
