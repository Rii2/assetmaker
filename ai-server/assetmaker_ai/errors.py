"""API のエラー（契約 4.2: {"error":{"code","message"}}）。"""

from __future__ import annotations


def is_timeout(e: BaseException) -> bool:
    """つながったのに返事が時間内に来なかったのか（起動していないのとは別に伝える）。urllib は接続中の時間切れを URLError に包む。"""
    return isinstance(e, TimeoutError) or isinstance(getattr(e, "reason", None), TimeoutError)


class ApiError(Exception):
    def __init__(self, status: int, code: str, message: str):
        super().__init__(message)
        self.status = status
        self.code = code
        self.message = message

    def body(self) -> dict:
        return {"error": {"code": self.code, "message": self.message}}


def bad_params(msg: str) -> ApiError:
    return ApiError(400, "bad_params", msg)


def unsupported(msg: str) -> ApiError:
    return ApiError(400, "unsupported", msg)


def too_large(msg: str) -> ApiError:
    return ApiError(413, "too_large", msg)


def engine_missing(msg: str) -> ApiError:
    return ApiError(503, "engine_missing", msg)


def gpu_busy(msg: str) -> ApiError:
    return ApiError(409, "gpu_busy", msg)


def forbidden_origin(msg: str = "この Origin からは使えません") -> ApiError:
    return ApiError(403, "forbidden_origin", msg)


def queue_full(msg: str = "待ちが一杯です。少し待ってからもう一度") -> ApiError:
    return ApiError(429, "queue_full", msg)


def not_found(msg: str = "そのジョブはありません") -> ApiError:
    return ApiError(404, "not_found", msg)


def model_missing(msg: str = "切り出しのモデルが入っていません") -> ApiError:
    return ApiError(503, "model_missing", msg)


def session_expired(msg: str = "切り出しの準備が切れました。もう一度開き直してください") -> ApiError:
    return ApiError(404, "session_expired", msg)
