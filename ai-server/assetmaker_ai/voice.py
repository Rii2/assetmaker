"""セリフの声と口パクの時刻（docs/assetmaker/more-contract.md §3）。

利用者の PC で動いている VOICEVOX 互換のエンジン（AivisSpeech Engine 既定 10101・VOICEVOX 50021）に
中継するだけ。モデルは持たない。つなぐ先は 127.0.0.1 / localhost / ::1 の http だけ（外へは出さない）。

- GET  {voice_url}/speakers                       → 話者と声の型の一覧
- POST {voice_url}/audio_query?text=&speaker=     → 読みと長さ（moras の consonant_length・vowel_length）
- POST {voice_url}/synthesis?speaker=  (JSON)     → WAV

音素の並び（phones）も同じ audio_query から出す（pro-contract.md §2.2）。長さを返さないエンジンでは時刻は全部 0。

口の開け閉めは audio_query の長さから出す: 母音（a i u e o）の間は open、子音・ん（N）・っ（cl）・
無声の母音（大文字）・間（pause_mora）・前後の無音は closed。短すぎる閉じ・開きはならす。
"""

from __future__ import annotations

import array
import base64
import io
import json
import re
import sys
import urllib.error
import urllib.parse
import urllib.request
import wave
from http.client import HTTPException
from typing import Callable

from .config import Config
from .errors import ApiError, bad_params, engine_missing, is_timeout

TEXT_MAX = 200
SPEED_RANGE = (0.5, 2.0)
MAX_SECONDS = 20.0                 # 動きの長さの上限（src/rig/pose-types.ts MOTION_MAX_SECONDS）と同じ
MIN_CLOSED = 0.05                  # これより短い閉じ（開きと開きの間）は開いたままにする
MIN_OPEN = 0.03                    # これより短い開きは閉じたままにする
OPEN_VOWELS = frozenset("aiueo")
MIN_MORA_SECONDS = 0.05            # モーラの長さの合計がこれより短い（AivisSpeech は全部 0 で返す）なら WAV の音量から口を出す
RMS_WINDOW = 1 / 60                # 音量の窓（秒）
RMS_OPEN_RATIO = 0.08              # 開きの基準 = WAV の最大音量のこの割合（と、静かな所の 3 倍の大きい方）
RMS_OPEN_CAP = 0.25
LOOPBACK = ("127.0.0.1", "localhost", "::1")
ENGINE_FRAME_RATE = 93.75          # VOICEVOX は音素の長さをこのコマ数にそろえて作る
PHONE_MAX = 4000
PHONE_VOWELS = frozenset(("a", "i", "u", "e", "o", "A", "I", "U", "E", "O", "N", "cl", "pau"))
_CONSONANT = re.compile(r"[A-Za-z]{1,4}\Z")
TIMEOUT = 30.0
SYNTH_TIMEOUT = 55.0               # 声を作る所は長い（初回はモデルの読み込みも入る）。画面は 60 秒待つので、その前に理由を返す

# http(method, url, body, headers) -> (status, bytes)。試験で差し替える。
Http = Callable[[str, str, bytes | None, dict], tuple[int, bytes]]


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    """転送（3xx）はたどらない（ループバックの外へ出さない）。3xx はそのまま HTTPError になる。"""

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def _default_http(method: str, url: str, body: bytes | None, headers: dict) -> tuple[int, bytes]:
    req = urllib.request.Request(url, data=body, method=method, headers=headers)
    # ループバックだけなので proxy は通さない（gpu.py の Oracle と同じ）
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), _NoRedirect)
    try:
        with opener.open(req, timeout=SYNTH_TIMEOUT if urllib.parse.urlsplit(url).path == "/synthesis" else TIMEOUT) as r:
            return r.status, r.read(64 * 1024 * 1024)
    except urllib.error.HTTPError as e:
        return e.code, e.read(64 * 1024)


def voice_status(cfg: Config) -> tuple[bool, str | None]:
    """voice_url がループバックの http か。中身（エンジンが起きているか）は見ない。"""
    url = (cfg.voice_url or "").strip()
    if not url:
        return False, "voice_url が空です（AivisSpeech なら http://127.0.0.1:10101）"
    p = urllib.parse.urlsplit(url)
    if p.scheme != "http" or (p.hostname or "").lower() not in LOOPBACK or p.username or p.password:
        return False, "voice_url は http://127.0.0.1:ポート の形だけです（この PC のエンジンにだけつなぎます）"
    if p.path not in ("", "/") or p.query or p.fragment:
        return False, "voice_url にパスは付けません（http://127.0.0.1:10101 の形）"
    return True, None


def _base(cfg: Config) -> str:
    ok, reason = voice_status(cfg)
    if not ok:
        raise engine_missing(reason or "声のエンジンにつなげません")
    return cfg.voice_url.strip().rstrip("/")


def _call(cfg: Config, http: Http, method: str, path: str, query: dict | None = None,
          body: bytes | None = None, headers: dict | None = None) -> bytes:
    url = _base(cfg) + path + ("?" + urllib.parse.urlencode(query) if query else "")
    try:
        status, data = http(method, url, body, headers or {})
    except (OSError, urllib.error.URLError, TimeoutError) as e:
        if is_timeout(e):
            raise ApiError(504, "timeout", "声のエンジンから応答がありません（時間切れ）。モデルの読み込み中かもしれません。少し待ってからもう一度") from e
        raise engine_missing(f"声のエンジン（AivisSpeech か VOICEVOX）が起動していません（{_base(cfg)}）") from e
    except HTTPException as e:             # 返事の途中で切れた・HTTP の形でない（OSError ではない）
        raise ApiError(502, "engine_failed", "声のエンジンの返事が途中で切れたか、壊れています。もう一度試してください") from e
    if status == 422:
        raise bad_params("声のエンジンがこの話者か文を受け付けませんでした")
    if status != 200:
        raise ApiError(502, "engine_failed", f"声のエンジンが {status} を返しました")
    return data


def list_speakers(cfg: Config, http: Http | None = None) -> list[dict]:
    raw = _call(cfg, http or _default_http, "GET", "/speakers")
    try:
        data = json.loads(raw)
    except (ValueError, RecursionError) as e:
        raise ApiError(502, "engine_failed", "声のエンジンの話者一覧が読めません") from e
    out: list[dict] = []
    for sp in data if isinstance(data, list) else []:
        if not isinstance(sp, dict):
            continue
        styles, given = [], sp.get("styles")
        for st in given if isinstance(given, list) else []:
            if isinstance(st, dict) and isinstance(st.get("id"), int) and not isinstance(st.get("id"), bool):
                # 歌うだけの型（type: sing 等）は話せないので外す
                if st.get("type", "talk") not in ("talk", None):
                    continue
                styles.append({"id": st["id"], "name": str(st.get("name") or "")[:40]})
        if styles:
            out.append({"name": str(sp.get("name") or "")[:40], "styles": styles})
    return out


def parse_voice_params(raw: bytes) -> dict:
    try:
        p = json.loads(raw or b"{}")
    except (ValueError, RecursionError) as e:
        raise bad_params("本体が JSON ではありません") from e
    if not isinstance(p, dict) or set(p) - {"text", "speaker", "speed"}:
        raise bad_params("項目が正しくありません（text・speaker・speed）")
    text = p.get("text")
    if isinstance(text, str):
        text = text.encode("utf-8", "ignore").decode("utf-8")       # 字数の上限で半分に切れた絵文字はエンジンへ送れない
    if not isinstance(text, str) or not text.strip():
        raise bad_params("セリフを入れてください")
    text = " ".join(text.split())
    if len(text) > TEXT_MAX:
        raise bad_params(f"セリフは {TEXT_MAX} 文字までです")
    speaker = p.get("speaker")
    if isinstance(speaker, bool) or not isinstance(speaker, int) or speaker < 0:
        raise bad_params("speaker は 0 以上の整数です")
    speed = p.get("speed", 1.0)
    lo, hi = SPEED_RANGE
    if isinstance(speed, bool) or not isinstance(speed, (int, float)) or not lo <= float(speed) <= hi:
        raise bad_params(f"speed は {lo}〜{hi} です")
    return {"text": text, "speaker": speaker, "speed": float(speed)}


def _num(x, default: float = 0.0) -> float:
    return float(x) if isinstance(x, (int, float)) and not isinstance(x, bool) and x >= 0 else default


def segments(query: dict) -> list[tuple[float, float, bool]]:
    """audio_query → [(始め, 終わり, 開き)]（秒・速さを割った後）。"""
    speed = _num(query.get("speedScale"), 1.0) or 1.0
    pause_scale = _num(query.get("pauseLengthScale"), 1.0)
    pause_fixed = query.get("pauseLength")          # 句読点の無音の上書き（null なら使わない）
    pause_fixed = float(pause_fixed) if isinstance(pause_fixed, (int, float)) and not isinstance(pause_fixed, bool) and pause_fixed >= 0 else None
    segs: list[tuple[float, float, bool]] = []
    t = 0.0

    def push(dur: float, is_open: bool) -> None:
        nonlocal t
        if dur <= 0:
            return
        segs.append((t, t + dur, is_open))
        t += dur

    push(_num(query.get("prePhonemeLength")) / speed, False)
    for ap in query.get("accent_phrases") or []:
        if not isinstance(ap, dict):
            continue
        for m in ap.get("moras") or []:
            if not isinstance(m, dict):
                continue
            push(_num(m.get("consonant_length")) / speed, False)
            push(_num(m.get("vowel_length")) / speed, m.get("vowel") in OPEN_VOWELS)
        pm = ap.get("pause_mora")
        if isinstance(pm, dict):
            plen = pause_fixed if pause_fixed is not None else _num(pm.get("vowel_length")) * pause_scale
            push(plen / speed, False)
    push(_num(query.get("postPhonemeLength")) / speed, False)
    return segs


def mora_seconds(query: dict) -> float:
    """モーラ（と句読点の間）の長さの合計。前後の無音は含めない。"""
    pre = _num(query.get("prePhonemeLength")) / (_num(query.get("speedScale"), 1.0) or 1.0)
    post = _num(query.get("postPhonemeLength")) / (_num(query.get("speedScale"), 1.0) or 1.0)
    segs = segments(query)
    total = segs[-1][1] if segs else 0.0
    return max(0.0, total - pre - post)


def phones(query: dict, timed: bool) -> list[dict]:
    """audio_query → 音素の並び [{p, t, d}]。timed でなければ t・d は 0（並びだけ）。

    timed の時刻は、音素ごとに 秒 / speed をエンジンのコマ（93.75/秒）へ丸めて足し合わせる。前後の無音は 'pau'。
    """
    speed = _num(query.get("speedScale"), 1.0) or 1.0
    pause_scale = _num(query.get("pauseLengthScale"), 1.0)
    fixed = query.get("pauseLength")
    fixed = float(fixed) if isinstance(fixed, (int, float)) and not isinstance(fixed, bool) and fixed >= 0 else None
    out: list[dict] = []
    frames = 0

    def push(p: str, seconds: float) -> None:
        nonlocal frames
        if len(out) >= PHONE_MAX:
            return
        n = round(seconds / speed * ENGINE_FRAME_RATE) if timed else 0
        out.append({"p": p, "t": frames / ENGINE_FRAME_RATE, "d": n / ENGINE_FRAME_RATE})
        frames += n

    def silence(seconds: float) -> None:
        if timed and round(seconds / speed * ENGINE_FRAME_RATE) > 0:
            push("pau", seconds)

    silence(_num(query.get("prePhonemeLength")))
    for ap in query.get("accent_phrases") or []:
        if not isinstance(ap, dict):
            continue
        for m in ap.get("moras") or []:
            if not isinstance(m, dict):
                continue
            c, v = m.get("consonant"), m.get("vowel")
            if isinstance(c, str) and _CONSONANT.match(c):
                push(c, _num(m.get("consonant_length")))
            if isinstance(v, str) and v in PHONE_VOWELS:
                push(v, _num(m.get("vowel_length")))
        pm = ap.get("pause_mora")
        if isinstance(pm, dict):
            push("pau", fixed if fixed is not None else _num(pm.get("vowel_length")) * pause_scale)
    silence(_num(query.get("postPhonemeLength")))
    return out


def fit_phones(ps: list[dict], seconds: float) -> list[dict]:
    """時刻つきの音素を、声の本当の長さに同じ比で合わせる（口の印と同じ扱い）。

    1 コマまでのずれは丸めの内なので触らない。比が 0.5〜2 の外は、この声の並びではないと見て触らない。
    """
    end = ps[-1]["t"] + ps[-1]["d"] if ps else 0.0
    if end <= 0 or abs(seconds - end) <= 1 / ENGINE_FRAME_RATE or not 0.5 < seconds / end < 2.0:
        return ps
    k = seconds / end
    return [{"p": x["p"], "t": x["t"] * k, "d": x["d"] * k} for x in ps]


def parse_reading_params(raw: bytes) -> dict:
    try:
        p = json.loads(raw or b"{}")
    except (ValueError, RecursionError) as e:
        raise bad_params("本体が JSON ではありません") from e
    if not isinstance(p, dict) or set(p) - {"text", "speaker"}:
        raise bad_params("項目が正しくありません（text・speaker）")
    speaker = p.get("speaker")
    # 文と話者の検査は /api/voice と同じ（話者を省いた時は 0 を仮に入れて通し、後で先頭の話者にする）
    checked = parse_voice_params(json.dumps({"text": p.get("text"), "speaker": 0 if speaker is None else speaker}).encode())
    return {"text": checked["text"], "speaker": None if speaker is None else checked["speaker"]}


def _audio_query(cfg: Config, http: Http, text: str, speaker: int) -> dict:
    raw = _call(cfg, http, "POST", "/audio_query", {"text": text, "speaker": speaker})
    try:
        query = json.loads(raw)
        if isinstance(query, dict):
            segments(query)              # 一度たどって、並びと長さが読める形か確かめる（壊れた返事を 500 にしない）
    except (ValueError, TypeError, OverflowError, RecursionError) as e:
        raise ApiError(502, "engine_failed", "声のエンジンの読みが読めません") from e
    if not isinstance(query, dict):
        raise ApiError(502, "engine_failed", "声のエンジンの読みが読めません")
    return query


def read_reading(cfg: Config, params: dict, http: Http | None = None) -> dict:
    """声は作らず、読み（音素の並び）だけ。"""
    http = http or _default_http
    speaker = params["speaker"]
    if speaker is None:
        speakers = list_speakers(cfg, http)
        if not speakers:
            raise ApiError(502, "engine_failed", "声のエンジンに話せる話者がありません。エンジンに声を入れてください")
        speaker = speakers[0]["styles"][0]["id"]
    return {"phones": phones(_audio_query(cfg, http, params["text"], speaker), False), "timed": False}


def wav_segments(data: bytes) -> list[tuple[float, float, bool]]:
    """WAV の音量（1/60 秒ごとの RMS）から [(始め, 終わり, 開き)]。無音の基準は WAV の中から決める。"""
    try:
        with wave.open(io.BytesIO(data), "rb") as w:
            rate, ch, width, n = w.getframerate(), w.getnchannels(), w.getsampwidth(), w.getnframes()
            raw = w.readframes(n)
    except (wave.Error, EOFError):
        return []
    if rate <= 0 or ch <= 0 or width not in (1, 2, 4) or n <= 0:
        return []
    if width == 1:
        samples = [b - 128 for b in raw]
    else:
        arr = array.array("h" if width == 2 else "i")
        arr.frombytes(raw[: len(raw) // width * width])
        if sys.byteorder == "big":
            arr.byteswap()
        samples = arr
    win = max(1, int(round(rate * RMS_WINDOW)))
    step = win * ch
    rms: list[float] = []
    for i in range(0, len(samples), step):
        chunk = samples[i:i + step]
        if chunk:
            rms.append((sum(x * x for x in chunk) / len(chunk)) ** 0.5)
    if not rms:
        return []
    peak = max(rms)
    if peak <= 0:
        return [(0.0, n / rate, False)]
    low = sorted(rms)[: max(1, len(rms) // 10)]
    floor = sum(low) / len(low)
    thr = min(max(floor * 3, peak * RMS_OPEN_RATIO), peak * RMS_OPEN_CAP)
    dt = win / rate
    return [(i * dt, min((i + 1) * dt, n / rate), r > thr) for i, r in enumerate(rms)]


def _merge(segs: list[list]) -> list[list]:
    """隣り合う同じ向きの区間をまとめる。"""
    out: list[list] = []
    for a, b, o in segs:
        if out and out[-1][2] == o:
            out[-1][1] = b
        else:
            out.append([a, b, o])
    return out


def mouth_tags(segs: list[tuple[float, float, bool]], scale: float = 1.0) -> list[dict]:
    """区間 → 口のバリエーションの印 [{t, tag: 'open'|'closed'}]（変わる所だけ・最初は 0 秒）。"""
    merged = _merge([[a * scale, b * scale, o] for a, b, o in segs])
    # 開きと開きの間の短い閉じは開きにする（ぱくぱくしすぎない）
    for i in range(1, len(merged) - 1):
        a = merged[i]
        if not a[2] and a[1] - a[0] < MIN_CLOSED and merged[i - 1][2] and merged[i + 1][2]:
            a[2] = True
    merged = _merge(merged)      # つないだ開きは 1 つとして長さを見る（細切れのまま見ると、声の続く所で口が閉じる）
    # 短すぎる開きは閉じにする
    for a in merged:
        if a[2] and a[1] - a[0] < MIN_OPEN:
            a[2] = False
    tags: list[dict] = []
    for a, _b, o in merged:
        tag = "open" if o else "closed"
        if tags and tags[-1]["tag"] == tag:
            continue
        tags.append({"t": round(max(0.0, a), 4), "tag": tag})
    if not tags or tags[0]["t"] > 0:
        tags.insert(0, {"t": 0.0, "tag": "closed"})
    return tags


def wav_seconds(data: bytes) -> float:
    try:
        with wave.open(io.BytesIO(data), "rb") as w:
            rate = w.getframerate()
            return w.getnframes() / rate if rate > 0 else 0.0
    except (wave.Error, EOFError):
        return 0.0


def synthesize(cfg: Config, params: dict, http: Http | None = None) -> dict:
    http = http or _default_http
    query = _audio_query(cfg, http, params["text"], params["speaker"])
    query["speedScale"] = params["speed"]
    segs = segments(query)
    est = segs[-1][1] if segs else 0.0
    if est > MAX_SECONDS + 1:
        raise bad_params(f"声が {MAX_SECONDS:.0f} 秒を超えます（約 {est:.1f} 秒）。セリフを分けてください")
    wav = _call(cfg, http, "POST", "/synthesis", {"speaker": params["speaker"]},
                json.dumps(query).encode("utf-8"), {"Content-Type": "application/json"})
    dur = wav_seconds(wav)
    if dur <= 0:
        raise ApiError(502, "engine_failed", "声のエンジンの WAV が読めません")
    if dur > MAX_SECONDS + 0.05:
        raise bad_params(f"声が {MAX_SECONDS:.0f} 秒を超えます（{dur:.1f} 秒）。セリフを分けてください")
    timed = mora_seconds(query) >= MIN_MORA_SECONDS
    if not timed:
        # AivisSpeech などは長さを全部 0 で返す。声の長さが分からないので、合成した WAV の音量から口を出す
        wsegs = wav_segments(wav)
        return {
            "duration": round(dur, 4),
            "mouth": [t for t in mouth_tags(wsegs) if t["t"] <= dur],
            "wav": base64.b64encode(wav).decode("ascii"),
            "phones": phones(query, False),
            "timed": False,
        }
    # 計算の長さと WAV の長さのずれ（丸め・前後の無音の扱い）は全体を同じ比で伸び縮みさせて合わせる
    scale = dur / est if est > 0 and 0.5 < dur / est < 2.0 else 1.0
    return {
        "duration": round(dur, 4),
        "mouth": [t for t in mouth_tags(segs, scale) if t["t"] <= dur],
        "wav": base64.b64encode(wav).decode("ascii"),
        "phones": fit_phones(phones(query, True), dur),
        "timed": True,
    }
