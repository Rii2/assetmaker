"""セリフの声と口パク（voice.py）。エンジンは偽物の http で差し替える（fastapi なしで走る）。"""

from __future__ import annotations

import base64
import io
import json
import wave

import pytest

from assetmaker_ai import voice
from assetmaker_ai.config import Config
from assetmaker_ai.errors import ApiError


def make_wav(seconds: float, rate: int = 24000) -> bytes:
    buf = io.BytesIO()
    with wave.open(buf, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(rate)
        w.writeframes(b"\0\0" * int(round(seconds * rate)))
    return buf.getvalue()


def mora(text, consonant, c_len, vowel, v_len):
    return {"text": text, "consonant": consonant, "consonant_length": c_len, "vowel": vowel, "vowel_length": v_len,
            "pitch": 5.0}


QUERY = {
    "accent_phrases": [
        {"moras": [mora("コ", "k", 0.05, "o", 0.10), mora("ン", None, None, "N", 0.08)],
         "pause_mora": {"text": "、", "consonant": None, "consonant_length": None, "vowel": "pau", "vowel_length": 0.2}},
        {"moras": [mora("ニ", "n", 0.04, "i", 0.12), mora("チ", "ch", 0.06, "I", 0.05),
                   mora("ワ", "w", 0.03, "a", 0.15)], "pause_mora": None},
    ],
    "speedScale": 1.0, "prePhonemeLength": 0.1, "postPhonemeLength": 0.1, "pauseLengthScale": 1.0,
}


class FakeEngine:
    def __init__(self, query=QUERY, wav_seconds=None, fail=None):
        self.query, self.wav_seconds, self.fail = query, wav_seconds, fail
        self.calls: list[tuple[str, str, bytes | None]] = []

    def __call__(self, method, url, body, headers):
        self.calls.append((method, url, body))
        if self.fail == "down":
            raise ConnectionRefusedError("down")
        if url.endswith("/speakers"):
            return 200, json.dumps([
                {"name": "まお", "styles": [{"id": 888753760, "name": "ノーマル"}, {"id": 5, "name": "歌", "type": "sing"}]},
                {"name": "空", "styles": []},
            ]).encode()
        if "/audio_query?" in url:
            if self.fail == "422":
                return 422, b"{}"
            return 200, json.dumps(self.query).encode()
        if "/synthesis?" in url:
            q = json.loads(body)
            secs = self.wav_seconds if self.wav_seconds is not None else voice.segments(q)[-1][1]
            return 200, make_wav(secs)
        return 404, b""


def cfg(**kw):
    c = Config()
    for k, v in kw.items():
        setattr(c, k, v)
    return c


def test_status_only_loopback_http():
    assert voice.voice_status(cfg())[0]
    assert voice.voice_status(cfg(voice_url="http://localhost:50021"))[0]
    assert voice.voice_status(cfg(voice_url="http://[::1]:50021/"))[0]
    for bad in ("", "https://127.0.0.1:10101", "http://192.168.0.2:10101", "http://example.com",
                "http://user:pw@127.0.0.1:10101", "http://127.0.0.1:10101/api", "http://127.0.0.1.example.com"):
        assert not voice.voice_status(cfg(voice_url=bad))[0], bad


def test_bad_url_never_calls():
    eng = FakeEngine()
    with pytest.raises(ApiError) as e:
        voice.list_speakers(cfg(voice_url="http://10.0.0.1:10101"), eng)
    assert e.value.code == "engine_missing" and eng.calls == []


def test_speakers_drop_sing_and_empty():
    sp = voice.list_speakers(cfg(), FakeEngine())
    assert sp == [{"name": "まお", "styles": [{"id": 888753760, "name": "ノーマル"}]}]


def test_engine_down_is_engine_missing():
    with pytest.raises(ApiError) as e:
        voice.list_speakers(cfg(), FakeEngine(fail="down"))
    assert e.value.code == "engine_missing" and "起動" in e.value.message


@pytest.mark.parametrize("body", [
    b"", b"[]", b'{"text":"","speaker":1}', b'{"text":"a","speaker":-1}', b'{"text":"a","speaker":true}',
    b'{"text":"a","speaker":1,"speed":3}', b'{"text":"a","speaker":1,"x":1}', ("a" * 201).join([b'{"text":"'.decode(), '","speaker":1}']).encode(),
])
def test_params_rejected(body):
    with pytest.raises(ApiError) as e:
        voice.parse_voice_params(body)
    assert e.value.code == "bad_params"


def test_params_ok_and_trimmed():
    p = voice.parse_voice_params('{"text":"  こんにちは\\n  世界 ","speaker":3,"speed":1.2}'.encode())
    assert p == {"text": "こんにちは 世界", "speaker": 3, "speed": 1.2}


def test_segments_follow_moras():
    segs = voice.segments(QUERY)
    # 前の無音 0.1 → k 0.05 → o 0.10 (開) → N 0.08 → 間 0.2 → n → i (開) → ch → I(無声) → w → a (開) → 後 0.1
    opens = [(round(a, 3), round(b, 3)) for a, b, o in segs if o]
    assert opens == [(0.15, 0.25), (0.57, 0.69), (0.83, 0.98)]
    assert round(segs[-1][1], 3) == 1.08


def test_speed_divides_lengths():
    q = dict(QUERY, speedScale=2.0)
    assert round(voice.segments(q)[-1][1], 3) == 0.54


def test_mouth_tags_merge_and_smooth():
    tags = voice.mouth_tags(voice.segments(QUERY))
    assert tags[0] == {"t": 0.0, "tag": "closed"}
    assert [t["tag"] for t in tags] == ["closed", "open", "closed", "open", "closed", "open", "closed"]
    # 開きと開きの間の短い閉じ（0.04 秒）は開いたまま
    short = voice.mouth_tags([(0, 0.1, True), (0.1, 0.14, False), (0.14, 0.3, True), (0.3, 0.4, False)])
    assert [t["tag"] for t in short] == ["open", "closed"] and short[1]["t"] == 0.3
    # 短すぎる開き（0.02 秒）は閉じ
    tiny = voice.mouth_tags([(0, 0.1, False), (0.1, 0.12, True), (0.12, 0.3, False)])
    assert tiny == [{"t": 0.0, "tag": "closed"}]


def test_synthesize_returns_wav_and_tags():
    eng = FakeEngine()
    out = voice.synthesize(cfg(), {"text": "こんにちは", "speaker": 1, "speed": 1.0}, eng)
    assert abs(out["duration"] - 1.08) < 0.01
    wav = base64.b64decode(out["wav"])
    assert wav[:4] == b"RIFF" and voice.wav_seconds(wav) == pytest.approx(1.08, abs=0.01)
    assert out["mouth"][0] == {"t": 0.0, "tag": "closed"} and out["mouth"][1]["tag"] == "open"
    sent = json.loads(eng.calls[-1][2])
    assert sent["speedScale"] == 1.0 and eng.calls[-1][1].startswith("http://127.0.0.1:10101/synthesis?speaker=1")
    assert "text=%E3%81%93" in eng.calls[0][1]           # 文は URL に符号化して渡す


def test_synthesize_scales_to_wav_length():
    out = voice.synthesize(cfg(), {"text": "a", "speaker": 1, "speed": 1.0}, FakeEngine(wav_seconds=1.62))
    first_open = next(t for t in out["mouth"] if t["tag"] == "open")
    assert first_open["t"] == pytest.approx(0.225, abs=0.002)    # 0.15 × 1.5


def test_synthesize_too_long_or_rejected():
    long_q = dict(QUERY, prePhonemeLength=25.0)
    with pytest.raises(ApiError) as e:
        voice.synthesize(cfg(), {"text": "a", "speaker": 1, "speed": 1.0}, FakeEngine(query=long_q))
    assert e.value.code == "bad_params" and "20" in e.value.message
    with pytest.raises(ApiError) as e:
        voice.synthesize(cfg(), {"text": "a", "speaker": 1, "speed": 1.0}, FakeEngine(fail="422"))
    assert e.value.code == "bad_params"


def tone_wav(parts, rate=24000):
    """parts = [(秒, 振幅 0〜1)] をつないだ 440Hz の WAV（振幅 0 は無音）。"""
    import math
    frames = bytearray()
    n0 = 0
    for secs, amp in parts:
        for i in range(int(round(secs * rate))):
            v = int(amp * 20000 * math.sin(2 * math.pi * 440 * (n0 + i) / rate))
            frames += int(v).to_bytes(2, "little", signed=True)
        n0 += int(round(secs * rate))
    buf = io.BytesIO()
    with wave.open(buf, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(rate)
        w.writeframes(bytes(frames))
    return buf.getvalue()


ZERO_QUERY = {
    "accent_phrases": [{"moras": [mora("コ", "k", 0.0, "o", 0.0), mora("ン", None, 0.0, "N", 0.0)], "pause_mora": None}],
    "speedScale": 1.0, "prePhonemeLength": 0.1, "postPhonemeLength": 0.1, "pauseLengthScale": 1.0,
}


def test_pause_length_override_counts():
    q = dict(QUERY, pauseLength=0.5)
    base = voice.segments(QUERY)[-1][1]
    assert round(voice.segments(q)[-1][1] - base, 3) == 0.3      # 間 0.2 → 0.5
    assert round(voice.segments(dict(q, speedScale=2.0))[-1][1], 3) == round(voice.segments(q)[-1][1] / 2, 3)


def test_wav_segments_find_voice_and_silence():
    wav = tone_wav([(0.3, 0.0), (0.4, 0.5), (0.2, 0.0), (0.3, 0.9), (0.3, 0.0)])
    tags = voice.mouth_tags(voice.wav_segments(wav))
    got = [(t["tag"], round(t["t"], 1)) for t in tags]
    assert got == [("closed", 0.0), ("open", 0.3), ("closed", 0.7), ("open", 0.9), ("closed", 1.2)]


def test_synthesize_zero_lengths_uses_wav_volume():
    wav = tone_wav([(0.2, 0.0), (0.5, 0.6), (0.3, 0.0)])
    eng = FakeEngine(query=ZERO_QUERY, wav_seconds=1.0)
    eng2 = lambda m, u, b, h: (200, wav) if "/synthesis?" in u else eng(m, u, b, h)   # noqa: E731
    r = voice.synthesize(cfg(), {"text": "こん", "speaker": 1, "speed": 1.0}, eng2)
    assert r["duration"] == 1.0
    assert [(t["tag"], round(t["t"], 1)) for t in r["mouth"]] == [("closed", 0.0), ("open", 0.2), ("closed", 0.7)]


def test_synthesize_keeps_mora_timing_when_lengths_exist():
    r = voice.synthesize(cfg(), {"text": "こんにちは", "speaker": 1, "speed": 1.0}, FakeEngine())
    assert [t["tag"] for t in r["mouth"]][:3] == ["closed", "open", "closed"] and abs(r["mouth"][1]["t"] - 0.15) < 0.01


def test_silent_wav_is_closed_only():
    assert voice.mouth_tags(voice.wav_segments(tone_wav([(0.5, 0.0)]))) == [{"t": 0.0, "tag": "closed"}]


def test_default_http_does_not_follow_redirect():
    import threading
    from http.server import BaseHTTPRequestHandler, HTTPServer
    hits = []

    class H(BaseHTTPRequestHandler):
        def do_GET(self):
            hits.append(self.path)
            if self.path == "/a":
                self.send_response(302)
                self.send_header("Location", "/b")
                self.end_headers()
            else:
                self.send_response(200)
                self.end_headers()
                self.wfile.write(b"ok")

        def log_message(self, *a):
            pass

    srv = HTTPServer(("127.0.0.1", 0), H)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    try:
        from assetmaker_ai import comfy
        for http in (voice._default_http, comfy._default_http):
            status, _ = http("GET", f"http://127.0.0.1:{srv.server_port}/a", None, {})
            assert status == 302
        assert "/b" not in hits
    finally:
        srv.shutdown()


def test_mouth_tags_joined_opens_are_one():
    """短い閉じをつないだ後の開きは 1 つとして長さを見る（声が続く所で口を閉じない）。"""
    tags = voice.mouth_tags([(0, 0.1, True), (0.1, 0.12, False), (0.12, 0.145, True), (0.145, 0.165, False),
                             (0.165, 0.265, True), (0.265, 0.4, False)])
    assert tags == [{"t": 0.0, "tag": "open"}, {"t": 0.265, "tag": "closed"}]
    # 音量が 1 窓ごとに揺れる声（1/60 秒の窓）
    w = 1 / 60
    flicker = [(i * w, (i + 1) * w, c == "o") for i, c in enumerate("ooooococococooo")]
    assert voice.mouth_tags(flicker) == [{"t": 0.0, "tag": "open"}]


def test_timeout_is_not_reported_as_not_running():
    import urllib.error
    for err in (TimeoutError("timed out"), urllib.error.URLError(TimeoutError("timed out"))):
        def slow(method, url, body, headers, err=err):
            raise err
        with pytest.raises(ApiError) as e:
            voice.list_speakers(cfg(), slow)
        assert e.value.code == "timeout" and "起動していません" not in e.value.message


def test_synthesis_waits_longer(monkeypatch):
    import urllib.error
    seen = {}

    class Opener:
        def open(self, req, timeout):
            seen[req.full_url.rsplit("/", 1)[1].split("?")[0]] = timeout
            raise urllib.error.HTTPError(req.full_url, 422, "", {}, io.BytesIO(b""))
    monkeypatch.setattr(voice.urllib.request, "build_opener", lambda *_a: Opener())
    for path in ("speakers", "synthesis?speaker=1"):
        assert voice._default_http("GET", f"http://127.0.0.1:1/{path}", None, {})[0] == 422
    assert seen == {"speakers": voice.TIMEOUT, "synthesis": voice.SYNTH_TIMEOUT}


def test_phones_with_lengths_are_frame_aligned():
    r = voice.synthesize(cfg(), {"text": "こんにちは", "speaker": 1, "speed": 1.0}, FakeEngine())
    assert r["timed"] is True
    ps = r["phones"]
    assert [p["p"] for p in ps] == ["pau", "k", "o", "N", "pau", "n", "i", "ch", "I", "w", "a", "pau"]
    rate = 93.75
    frames = [round(s * rate) for s in (0.1, 0.05, 0.10, 0.08, 0.2, 0.04, 0.12, 0.06, 0.05, 0.03, 0.15, 0.1)]
    assert [round(p["d"] * rate, 6) for p in ps] == frames
    assert [round(p["t"] * rate, 6) for p in ps] == [sum(frames[:i]) for i in range(len(frames))]


def test_phones_follow_the_real_length():
    """声の長さが計算と違う時は、口の印と同じように音素の時刻も伸び縮みする（音とずれない）。"""
    base = voice.synthesize(cfg(), {"text": "a", "speaker": 1, "speed": 1.0}, FakeEngine())["phones"]
    end = base[-1]["t"] + base[-1]["d"]
    for seconds in (1.62, 0.8):
        r = voice.synthesize(cfg(), {"text": "a", "speaker": 1, "speed": 1.0}, FakeEngine(wav_seconds=seconds))
        ps, k = r["phones"], seconds / end
        assert r["timed"] is True and [p["p"] for p in ps] == [p["p"] for p in base]
        assert ps[-1]["t"] + ps[-1]["d"] == pytest.approx(r["duration"], abs=1e-4)
        for p, q in zip(ps, base):
            assert p["t"] == pytest.approx(q["t"] * k, abs=1e-4) and p["d"] == pytest.approx(q["d"] * k, abs=1e-4)
    # 長さがまるで違う（この声の並びではない）時は触らない → 画面側は時刻を使わず、並びだけを使う
    far = voice.synthesize(cfg(), {"text": "a", "speaker": 1, "speed": 1.0}, FakeEngine(wav_seconds=5.0))
    assert far["phones"] == base
    assert voice.fit_phones([], 1.0) == [] and voice.fit_phones([{"p": "a", "t": 0.0, "d": 0.0}], 1.0)[0]["d"] == 0.0


def test_phones_divide_by_speed():
    ps = voice.phones(dict(QUERY, speedScale=2.0, pauseLength=0.5), True)
    assert ps[0] == {"p": "pau", "t": 0.0, "d": round(0.05 * 93.75) / 93.75}
    assert ps[4]["p"] == "pau" and ps[4]["d"] == round(0.25 * 93.75) / 93.75


def test_phones_without_lengths_are_untimed():
    wav = tone_wav([(0.2, 0.0), (0.5, 0.6), (0.3, 0.0)])
    eng = FakeEngine(query=ZERO_QUERY, wav_seconds=1.0)
    eng2 = lambda m, u, b, h: (200, wav) if "/synthesis?" in u else eng(m, u, b, h)   # noqa: E731
    r = voice.synthesize(cfg(), {"text": "こん", "speaker": 1, "speed": 1.0}, eng2)
    assert r["timed"] is False and r["phones"] == [{"p": p, "t": 0.0, "d": 0.0} for p in ("k", "o", "N")]


def test_phones_drop_unknown_names():
    q = {"accent_phrases": [{"moras": [{"consonant": "<b>", "consonant_length": 0.1, "vowel": "zz", "vowel_length": 0.1},
                                       {"consonant": None, "vowel": "cl", "vowel_length": 0.1}], "pause_mora": None}, 5]}
    assert [p["p"] for p in voice.phones(q, True)] == ["cl"]


BIG = 10 ** 400                                      # float にできない長さ


@pytest.mark.parametrize("query", [
    {"accent_phrases": 5}, {"accent_phrases": True}, {"accent_phrases": [{"moras": 5}]},
    {"accent_phrases": [{"moras": [mora("ア", None, 0.0, "a", BIG)], "pause_mora": None}]},
    {"accent_phrases": [], "prePhonemeLength": BIG},
    {"accent_phrases": [{"moras": [{"vowel": ["a"], "vowel_length": 0.1}], "pause_mora": None}]},
    [], 5,
])
def test_broken_audio_query_is_engine_failed(query):
    """エンジンの読みの並びや長さが壊れていても、500 にせず「声のエンジンの読みが読めません」と返す。"""
    raw = json.dumps(query).encode()
    eng = lambda m, u, b, h: (200, raw)                               # noqa: E731
    for run in (lambda: voice.synthesize(cfg(), {"text": "a", "speaker": 1, "speed": 1.0}, eng),
                lambda: voice.read_reading(cfg(), {"text": "a", "speaker": 1}, eng)):
        with pytest.raises(ApiError) as e:
            run()
        assert (e.value.status, e.value.code) == (502, "engine_failed") and "読み" in e.value.message


def test_deeply_nested_engine_reply_is_engine_failed():
    deep = lambda m, u, b, h: (200, b"[" * 100_000)                   # noqa: E731
    for run in (lambda: voice.list_speakers(cfg(), deep), lambda: voice.read_reading(cfg(), {"text": "a", "speaker": 1}, deep)):
        with pytest.raises(ApiError) as e:
            run()
        assert (e.value.status, e.value.code) == (502, "engine_failed")


def test_speakers_with_broken_styles_are_skipped():
    raw = json.dumps([{"name": "壊れた", "styles": 5}, {"name": "普通", "styles": [{"name": "ノーマル", "id": 3}]}]).encode()
    out = voice.list_speakers(cfg(), lambda m, u, b, h: (200, raw))
    assert [st["id"] for sp in out for st in sp["styles"]] == [3]


@pytest.mark.parametrize("reply", [
    b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n40\r\n{\"accent",   # 途中で切れた
    b"hello\r\n\r\n",                                                        # HTTP でない
])
def test_cut_or_non_http_reply_is_engine_failed(reply):
    """本物のソケットで: http.client.HTTPException（OSError ではない）も 502 にする。"""
    import socket
    import threading
    with socket.create_server(("127.0.0.1", 0)) as srv:
        def answer():
            conn, _ = srv.accept()
            with conn:
                conn.recv(65536)
                conn.sendall(reply)
        t = threading.Thread(target=answer, daemon=True)
        t.start()
        with pytest.raises(ApiError) as e:
            voice.read_reading(cfg(voice_url=f"http://127.0.0.1:{srv.getsockname()[1]}"), {"text": "a", "speaker": 1})
        t.join(5)
    assert (e.value.status, e.value.code) == (502, "engine_failed")


def test_half_emoji_is_dropped_before_sending():
    """画面の字数の上限で絵文字が半分に切れると、片方だけのサロゲートが届く。落としてから送る（全部がそれなら空）。"""
    for parse in (voice.parse_voice_params, voice.parse_reading_params):
        assert parse(b'{"text":"a\\ud83d","speaker":1}')["text"] == "a"
        with pytest.raises(ApiError) as e:
            parse(b'{"text":"\\ud83d","speaker":1}')
        assert e.value.code == "bad_params"
    assert voice.parse_reading_params('{"text":"\U0001F600","speaker":1}'.encode())["text"] == "\U0001F600"


def test_reading_only_calls_audio_query():
    eng = FakeEngine()
    r = voice.read_reading(cfg(), {"text": "こんにちは", "speaker": 7}, eng)
    assert r["timed"] is False and all(p["t"] == 0 and p["d"] == 0 for p in r["phones"])
    assert [p["p"] for p in r["phones"]] == ["k", "o", "N", "pau", "n", "i", "ch", "I", "w", "a"]
    assert len(eng.calls) == 1 and "/audio_query?" in eng.calls[0][1] and "speaker=7" in eng.calls[0][1]


def test_reading_without_speaker_uses_first():
    eng = FakeEngine()
    voice.read_reading(cfg(), {"text": "a", "speaker": None}, eng)
    assert [u.split("?")[0].rsplit("/", 1)[1] for _, u, _ in eng.calls] == ["speakers", "audio_query"]
    assert "speaker=888753760" in eng.calls[1][1]


@pytest.mark.parametrize("body", [
    b"", b"[]", b'{"text":""}', b'{"text":"a","speaker":-1}', b'{"text":"a","speaker":true}', b'{"text":"a","speed":1}',
    ('{"text":"' + "a" * 201 + '"}').encode(),
])
def test_reading_params_rejected(body):
    with pytest.raises(ApiError) as e:
        voice.parse_reading_params(body)
    assert e.value.code == "bad_params"


def test_reading_params_ok():
    assert voice.parse_reading_params('{"text":" あ  い "}'.encode()) == {"text": "あ い", "speaker": None}
    assert voice.parse_reading_params(b'{"text":"a","speaker":0}') == {"text": "a", "speaker": 0}
