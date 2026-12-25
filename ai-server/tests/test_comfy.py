"""ComfyUI への橋渡し（comfy.py）。ComfyUI は偽物の http で差し替える（fastapi なしで走る）。"""

from __future__ import annotations

import io
import json
import urllib.parse

import pytest
from PIL import Image

from assetmaker_ai import comfy
from assetmaker_ai.config import Config
from assetmaker_ai.errors import ApiError

TOON = {
    "_assetmaker": {"name": "ToonCrafter 中割り", "note": "16 コマ", "includes_ends": True},
    "1": {"class_type": "LoadImage", "inputs": {"image": "{{image}}"}},
    "2": {"class_type": "LoadImage", "inputs": {"image": "{{image2}}"}},
    "3": {"class_type": "ToonCrafterSampler", "inputs": {"seed": "{{seed}}", "prompt": "{{prompt}}", "a": ["1", 0], "b": ["2", 0]}},
    "9": {"class_type": "SaveImage", "inputs": {"images": ["3", 0], "filename_prefix": "am"}},
}
TEXT_ONLY = {"1": {"class_type": "CLIPTextEncode", "inputs": {"text": "{{prompt}}"}}}
UI_FORMAT = {"nodes": [], "links": []}


def png(color=(255, 0, 0, 255), size=(4, 3)) -> bytes:
    b = io.BytesIO()
    Image.new("RGBA", size, color).save(b, format="PNG")
    return b.getvalue()


def make_cfg(tmp_path, **kw) -> Config:
    c = Config()
    c.comfy_workflows = str(tmp_path / "wf")
    (tmp_path / "wf").mkdir(exist_ok=True)
    c.job_timeout = 30
    for k, v in kw.items():
        setattr(c, k, v)
    return c


def put(cfg, name, data):
    (comfy.workflows_dir(cfg) / f"{name}.json").write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")


class FakeComfy:
    def __init__(self, frames=3, history_after=2, fail=None, models=("anime.safetensors",), only_port=None, combo=False):
        self.frames, self.history_after, self.fail = frames, history_after, fail
        self.models, self.only_port, self.combo = list(models), only_port, combo
        self.ports: list[int | None] = []
        self.calls: list[tuple[str, str]] = []
        self.prompt: dict | None = None
        self.polls = 0
        self.uploads: list[bytes] = []

    def __call__(self, method, url, body, headers):
        path = urllib.parse.urlsplit(url).path
        self.calls.append((method, path))
        port = urllib.parse.urlsplit(url).port
        self.ports.append(port)
        if self.fail == "down" or (self.only_port and port != self.only_port):
            raise ConnectionRefusedError()
        if path == "/object_info/CheckpointLoaderSimple":
            spec = ["COMBO", {"options": self.models}] if self.combo else [self.models, {"tooltip": "x"}]
            return 200, json.dumps({"CheckpointLoaderSimple": {"input": {"required": {"ckpt_name": spec}}}}).encode()
        if path == "/upload/image":
            self.uploads.append(body)
            name = "assetmaker-x-image2.png" if b"image2.png" in body else "assetmaker-x-image.png"
            return 200, json.dumps({"name": name, "subfolder": "", "type": "input"}).encode()
        if path == "/prompt":
            self.prompt = json.loads(body)
            if self.fail == "400":
                return 400, json.dumps({"error": {"message": "Prompt outputs failed validation"},
                                        "node_errors": {"3": {"errors": [{"message": "Value not in list", "details": "ckpt"}]}}}).encode()
            return 200, json.dumps({"prompt_id": "p1", "number": 1}).encode()
        if path == "/history/p1":
            self.polls += 1
            if self.polls < self.history_after:
                return 200, b"{}"
            if self.fail == "error":
                return 200, json.dumps({"p1": {"status": {"status_str": "error", "completed": False}, "outputs": {}}}).encode()
            imgs = [{"filename": f"am_{i:05d}.png", "subfolder": "", "type": "output"} for i in range(self.frames)]
            imgs.append({"filename": "preview.png", "subfolder": "", "type": "temp"})
            return 200, json.dumps({"p1": {"status": {"status_str": "success", "completed": True},
                                           "outputs": {"9": {"images": imgs}}}}).encode()
        if path == "/view":
            q = urllib.parse.parse_qs(urllib.parse.urlsplit(url).query)
            i = int(q["filename"][0][3:8])
            return 200, png((i * 40, 0, 0, 255))
        if path in ("/queue", "/interrupt"):
            return 200, b"{}"
        return 404, b""


def client(cfg, fake):
    return comfy.ComfyClient(cfg, fake, sleep=lambda _s: None)


def test_url_only_loopback(tmp_path):
    assert comfy.comfy_url_status(make_cfg(tmp_path))[0]
    for bad in ("", "https://127.0.0.1:8188", "http://192.168.0.9:8188", "http://127.0.0.1:8188/x", "http://a@127.0.0.1:8188"):
        assert not comfy.comfy_url_status(make_cfg(tmp_path, comfy_url=bad))[0], bad


def test_list_only_api_format_with_images(tmp_path):
    cfg = make_cfg(tmp_path)
    put(cfg, "toon", TOON)
    put(cfg, "text", TEXT_ONLY)
    put(cfg, "ui", UI_FORMAT)
    put(cfg, "Bad Name", TOON)
    (comfy.workflows_dir(cfg) / "broken.json").write_text("{", encoding="utf-8")
    wfs = comfy.list_workflows(cfg)
    assert [w["id"] for w in wfs] == ["toon"]
    assert wfs[0] == {"id": "toon", "name": "ToonCrafter 中割り", "note": "16 コマ",
                      "inputs": ["image", "image2", "prompt", "seed"], "includes_ends": True}
    assert comfy.comfy_health(cfg) == {"available": True, "reason": None, "workflows": 1}


def test_load_rejects_paths_and_ui_format(tmp_path):
    cfg = make_cfg(tmp_path)
    put(cfg, "ui", UI_FORMAT)
    (tmp_path / "secret.json").write_text(json.dumps(TOON), encoding="utf-8")
    for bad in ("../secret", "nope", "", "a/b"):
        with pytest.raises(ApiError) as e:
            comfy.load_workflow(cfg, bad)
        assert e.value.code == "not_found"
    with pytest.raises(ApiError) as e:
        comfy.load_workflow(cfg, "ui")
    assert e.value.code == "bad_params" and "API 形式" in e.value.message


def test_params():
    assert comfy.parse_comfy_params('{"workflow":"toon","prompt":"run","seed":7}') == \
        {"workflow": "toon", "prompt": "run", "negative": "", "seed": 7}
    for bad in ('{"workflow":"../x"}', '{"workflow":"t","seed":-1}', '{"workflow":"t","seed":true}',
                '{"workflow":"t","other":1}', '[]', '{"workflow":"t","prompt":5}'):
        with pytest.raises(ApiError):
            comfy.parse_comfy_params(bad)


def test_fill_replaces_only_whole_placeholders():
    g = comfy.fill({"a": {"inputs": {"s": "{{seed}}", "t": "x {{prompt}}", "p": "{{prompt}}", "l": ["{{image}}", 1]}}},
                   {"seed": 9, "prompt": "hi", "image": "in.png"})
    assert g == {"a": {"inputs": {"s": 9, "t": "x {{prompt}}", "p": "hi", "l": ["in.png", 1]}}}


def test_run_uploads_queues_waits_and_fetches(tmp_path):
    cfg = make_cfg(tmp_path)
    put(cfg, "toon", TOON)
    fake = FakeComfy(frames=3)
    seen: list[float] = []
    a, b = Image.new("RGBA", (4, 3), (0, 0, 255, 255)), Image.new("RGBA", (4, 3), (0, 255, 0, 255))
    outs = client(cfg, fake).run("toon", {"image": a, "image2": b}, {"prompt": "walk", "seed": 3},
                                 lambda: False, seen.append)
    assert len(outs) == 3 and outs[2].getpixel((0, 0)) == (80, 0, 0, 255)   # temp の絵は取らない
    sent = fake.prompt["prompt"]
    assert "_assetmaker" not in sent
    assert sent["1"]["inputs"]["image"] == "assetmaker-x-image.png" and sent["2"]["inputs"]["image"] == "assetmaker-x-image2.png"
    assert sent["3"]["inputs"]["seed"] == 3 and sent["3"]["inputs"]["prompt"] == "walk"
    assert len(fake.uploads) == 2 and seen and max(seen) <= 0.85


def test_run_needs_both_images(tmp_path):
    cfg = make_cfg(tmp_path)
    put(cfg, "toon", TOON)
    with pytest.raises(ApiError) as e:
        client(cfg, FakeComfy()).run("toon", {"image": Image.new("RGBA", (2, 2))}, {}, lambda: False, lambda _f: None)
    assert e.value.code == "bad_params"


def test_run_errors(tmp_path):
    cfg = make_cfg(tmp_path)
    put(cfg, "toon", TOON)
    imgs = {"image": Image.new("RGBA", (2, 2)), "image2": Image.new("RGBA", (2, 2))}
    with pytest.raises(ApiError) as e:
        client(cfg, FakeComfy(fail="down")).run("toon", imgs, {}, lambda: False, lambda _f: None)
    assert e.value.code == "engine_missing"
    with pytest.raises(ApiError) as e:
        client(cfg, FakeComfy(fail="400")).run("toon", imgs, {}, lambda: False, lambda _f: None)
    assert e.value.code == "bad_params" and "ノード 3" in e.value.message
    with pytest.raises(ApiError) as e:
        client(cfg, FakeComfy(fail="error")).run("toon", imgs, {}, lambda: False, lambda _f: None)
    assert e.value.code == "engine_failed"
    with pytest.raises(ApiError) as e:
        client(cfg, FakeComfy(frames=0)).run("toon", imgs, {}, lambda: False, lambda _f: None)
    assert e.value.code == "engine_failed" and "画像を保存" in e.value.message


def test_cancel_sends_delete_and_interrupt(tmp_path):
    cfg = make_cfg(tmp_path)
    put(cfg, "toon", TOON)
    fake = FakeComfy(history_after=99)
    n = {"k": 0}

    def cancelled():
        n["k"] += 1
        return n["k"] > 4
    imgs = {"image": Image.new("RGBA", (2, 2)), "image2": Image.new("RGBA", (2, 2))}
    assert client(cfg, fake).run("toon", imgs, {}, cancelled, lambda _f: None) == []
    assert ("POST", "/queue") in fake.calls and ("POST", "/interrupt") in fake.calls


def test_timeout(tmp_path):
    cfg = make_cfg(tmp_path, job_timeout=5)
    put(cfg, "toon", TOON)
    t = {"now": 0.0}

    def clock():
        t["now"] += 2
        return t["now"]
    c = comfy.ComfyClient(cfg, FakeComfy(history_after=99), sleep=lambda _s: None, clock=clock)
    imgs = {"image": Image.new("RGBA", (2, 2)), "image2": Image.new("RGBA", (2, 2))}
    with pytest.raises(ApiError) as e:
        c.run("toon", imgs, {}, lambda: False, lambda _f: None)
    assert e.value.code == "timeout_job"


def test_job_grid_and_cleanup(tmp_path):
    import time

    from assetmaker_ai.gpu import GpuProbe
    from assetmaker_ai.jobs import COMFY_PLAN, JobManager

    cfg = make_cfg(tmp_path)
    cfg.work_dir = str(tmp_path / "jobs")
    cfg.models_dir = str(tmp_path / "models")
    put(cfg, "toon", TOON)
    # VRAM の空きが少なくても受ける（ComfyUI が自分の GPU を持つ）。Oracle の lane が busy の時は断る（test_api_comfy.py）
    probe = GpuProbe(cfg, smi=lambda: {"present": True, "name": "t", "total_mb": 12000, "free_mb": 10},
                     lane=lambda: {"reachable": True, "busy": False, "holder": None})
    m = JobManager(cfg, probe, comfy_client=client(cfg, FakeComfy(frames=4)))
    m.start()
    try:
        extra = {"comfy-image": Image.new("RGBA", (4, 3)), "comfy-image2": Image.new("RGBA", (4, 3))}
        job = m.submit(COMFY_PLAN, "auto", 0, None, {"workflow": "toon", "prompt": "", "negative": "", "seed": 1},
                       (4, 3), extra=extra)
        for _ in range(300):
            if job.state in ("done", "error", "canceled"):
                break
            time.sleep(0.05)
        assert job.state == "done", job.error
        assert job.info["frames"] == 4 and job.info["w"] == 4 and job.info["cols"] == 4 and job.info["workflow"] == "toon"
        assert Image.open(job.result_path).size == (16, 3)
        with m.cond:        # 一時ファイルは、完了の印の後で消える（running が空になるのは、消し終わった後）
            assert m.cond.wait_for(lambda: m.running is None, 15)
        assert not any(p.name.startswith("comfy-") for p in job.dir.iterdir())
    finally:
        m.shutdown()


class Flaky(FakeComfy):
    """進み具合の問い合わせだけ、最初の n 回が時間切れになる。"""
    def __init__(self, n, **kw):
        super().__init__(**kw)
        self.n = n

    def __call__(self, method, url, body, headers):
        if "/history/" in url and self.n > 0:
            self.n -= 1
            self.calls.append((method, "/history/p1"))
            raise TimeoutError("timed out")
        return super().__call__(method, url, body, headers)


def test_slow_poll_is_tolerated_then_cancelled(tmp_path):
    cfg = make_cfg(tmp_path, job_timeout=300)
    put(cfg, "toon", TOON)
    imgs = {"image": Image.new("RGBA", (2, 2)), "image2": Image.new("RGBA", (2, 2))}
    ok = Flaky(comfy.POLL_MISSES - 1)
    assert len(client(cfg, ok).run("toon", imgs, {}, lambda: False, lambda _f: None)) == 3
    assert ("POST", "/interrupt") not in ok.calls
    hung = Flaky(99)
    with pytest.raises(ApiError) as e:
        client(cfg, hung).run("toon", imgs, {}, lambda: False, lambda _f: None)
    assert e.value.code == "timeout_job" and "起動していません" not in e.value.message
    assert ("POST", "/queue") in hung.calls and ("POST", "/interrupt") in hung.calls   # 流した物を残さない


# ---- 目と口の差分（face-contract.md §9）----

def test_face_status(tmp_path):
    cfg = make_cfg(tmp_path)
    assert comfy.face_status(cfg, client(cfg, FakeComfy()))["state"] == "ready"
    assert comfy.face_status(cfg, client(cfg, FakeComfy(combo=True)))["checkpoints"] == ["anime.safetensors"]
    assert comfy.face_status(cfg, client(cfg, FakeComfy(models=())))["state"] == "no_model"
    down = comfy.face_status(cfg, client(cfg, FakeComfy(fail="down")))
    assert down["state"] == "not_running" and "起動していません" in down["reason"]
    assert comfy.face_status(make_cfg(tmp_path, comfy_url="http://10.0.0.1:1"), client(cfg, FakeComfy()))["state"] == "bad_url"
    # 自分の手順は、2 枚目が印（mask）の物だけ
    put(cfg, "toon", TOON)
    put(cfg, "mine", {**TOON, "_assetmaker": {"name": "自分の描き直し", "mask": True}})
    assert [w["id"] for w in comfy.face_status(cfg, client(cfg, FakeComfy(models=())))["workflows"]] == ["mine"]


def test_face_not_comfy_is_not_running(tmp_path):
    cfg = make_cfg(tmp_path)
    other = comfy.ComfyClient(cfg, lambda *_a: (200, b'{"hello": 1}'), sleep=lambda _s: None)
    assert comfy.face_status(cfg, other)["state"] == "not_running"


def test_desktop_port_is_tried_only_for_default_url(tmp_path):
    cfg = make_cfg(tmp_path)
    fake = FakeComfy(only_port=8000, frames=1)
    c = client(cfg, fake)
    assert comfy.face_status(cfg, c)["state"] == "ready" and fake.ports == [8188, 8000]
    im = Image.new("RGB", (4, 3))
    outs = c.run(comfy.FACE_ID, {"image": im, "image2": im}, {"checkpoint": "anime.safetensors"}, lambda: False, lambda _f: None)
    assert len(outs) == 1
    own = make_cfg(tmp_path, comfy_url="http://127.0.0.1:9999")
    assert comfy.face_status(own, client(own, FakeComfy(only_port=8000)))["state"] == "not_running"


def test_face_run_fills_mask_model_and_strength(tmp_path):
    cfg = make_cfg(tmp_path)
    fake = FakeComfy(frames=1)
    im = Image.new("RGB", (4, 3))
    params = comfy.parse_comfy_params(json.dumps({"workflow": comfy.FACE_ID, "prompt": "closed eyes", "seed": 5,
                                                  "checkpoint": "anime.safetensors", "denoise": 0.75}))
    client(cfg, fake).run(comfy.FACE_ID, {"image": im, "image2": im}, params, lambda: False, lambda _f: None)
    g = fake.prompt["prompt"]
    assert g["1"]["inputs"]["ckpt_name"] == "anime.safetensors" and g["9"]["inputs"]["denoise"] == 0.75
    assert g["9"]["inputs"]["seed"] == 5 and g["2"]["inputs"]["text"] == "closed eyes"
    assert g["4"]["inputs"]["image"] == "assetmaker-x-image.png" and g["5"]["inputs"]["image"] == "assetmaker-x-image2.png"
    assert "{{" not in json.dumps(g) and comfy.FACE_GRAPH["1"]["inputs"]["ckpt_name"] == "{{checkpoint}}"
    # 組み込みの手順は、中割りの一覧には出ない
    assert comfy.list_workflows(cfg) == []


def test_face_run_refuses_unknown_model_before_upload(tmp_path):
    cfg = make_cfg(tmp_path)
    fake = FakeComfy()
    im = Image.new("RGB", (4, 3))
    with pytest.raises(ApiError) as e:
        client(cfg, fake).run(comfy.FACE_ID, {"image": im, "image2": im}, {"checkpoint": "nope"}, lambda: False, lambda _f: None)
    assert e.value.code == "bad_params" and fake.uploads == []
    for bad in ('{"workflow":"t","denoise":0}', '{"workflow":"t","denoise":true}', '{"workflow":"t","checkpoint":""}', '{"workflow":"t","checkpoint":"a\\nb"}'):
        with pytest.raises(ApiError):
            comfy.parse_comfy_params(bad)
