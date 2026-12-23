"""偽の Ollama と AivisSpeech Engine（この PC の中だけの HTTP）。載っている物・頼まれた事を覚える。"""
import json
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

FAR = "2318-05-01T00:00:00.123456789+09:00"


class FakeApps:
    def __init__(self, ollama=None, voices=None, base_mb=11000):
        """ollama = {名前: {"mb","expires","ctx","embed"}}・voices = {uuid: 載っているか}。"""
        self.known = dict(ollama or {})
        self.loaded = {k: dict(v) for k, v in self.known.items() if v.get("on", True)}
        self.voices = dict(voices or {})
        self.calls: list[tuple] = []
        self.base_mb, self.stubborn, self.fail_load = base_mb, set(), 0
        self.lock = threading.Lock()
        apps = self

        class H(BaseHTTPRequestHandler):
            def log_message(self, *_a):
                pass

            def _send(self, code, obj=None):
                raw = b"" if obj is None else json.dumps(obj).encode()
                self.send_response(code)
                self.send_header("Content-Length", str(len(raw)))
                self.end_headers()
                self.wfile.write(raw)

            def do_GET(self):
                with apps.lock:
                    if self.path == "/api/ps":
                        return self._send(200, {"models": [{"name": k, "model": k, "size": v["mb"] * 1_000_000, "size_vram": v.get("vram", v["mb"]) * 1_000_000,
                                                            "expires_at": v.get("expires", FAR), "context_length": v.get("ctx", 4096)} for k, v in apps.loaded.items()]})
                    if self.path in ("/api/version", "/version"):
                        return self._send(200, {"version": "1"})
                    if self.path == "/aivm_models":
                        return self._send(200, {k: {"is_loaded": v, "manifest": {"name": f"声 {k}"}} for k, v in apps.voices.items()})
                self._send(404, {})

            def do_POST(self):
                n = int(self.headers.get("Content-Length") or 0)
                body = json.loads(self.rfile.read(n) or b"null")
                with apps.lock:
                    apps.calls.append((self.path, body))
                    if self.path in ("/api/generate", "/api/embed"):
                        name = body["model"]
                        spec = apps.known.get(name)
                        if spec is None:
                            return self._send(404, {"error": "model not found"})
                        if self.path == "/api/generate" and spec.get("embed"):
                            return self._send(400, {"error": "does not support generate"})
                        if body.get("keep_alive") == 0:
                            if name not in apps.stubborn:
                                apps.loaded.pop(name, None)
                        elif apps.fail_load > 0:
                            apps.fail_load -= 1
                            return self._send(500, {"error": "out of memory"})
                        else:
                            apps.loaded[name] = {**spec, "body": body}
                        return self._send(200, {"done": True})
                    p = self.path.split("/")
                    if len(p) == 4 and p[1] == "aivm_models" and p[2] in apps.voices:
                        apps.voices[p[2]] = p[3] == "load"
                        return self._send(204)
                self._send(404, {})

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), H)
        self.server.daemon_threads = True
        self.url = f"http://127.0.0.1:{self.server.server_address[1]}"
        threading.Thread(target=self.server.serve_forever, args=(0.05,), daemon=True).start()

    def free_mb(self) -> int:
        with self.lock:
            return self.base_mb - sum(v["mb"] for v in self.loaded.values()) - 700 * sum(self.voices.values())

    def close(self):
        self.server.shutdown()
        self.server.server_close()


if __name__ == "__main__":
    pass
