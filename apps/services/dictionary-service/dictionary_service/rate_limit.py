from __future__ import annotations

import time
from collections import defaultdict, deque
from collections.abc import Iterable
from dataclasses import dataclass
from math import ceil

from fastapi import Request
from starlette.middleware.base import BaseHTTPMiddleware
from starlette.responses import JSONResponse, Response
from starlette.types import ASGIApp


@dataclass(frozen=True)
class RateLimitDecision:
    allowed: bool
    limit: int
    remaining: int
    reset_after_seconds: int


class SlidingWindowRateLimiter:
    def __init__(self, *, limit: int, window_seconds: float) -> None:
        self.limit = max(int(limit), 0)
        self.window_seconds = max(float(window_seconds), 0.001)
        self._requests: dict[str, deque[float]] = defaultdict(deque)

    def check(self, key: str, *, now: float | None = None) -> RateLimitDecision:
        now = time.monotonic() if now is None else now
        bucket = self._requests[key]
        cutoff = now - self.window_seconds
        while bucket and bucket[0] <= cutoff:
            bucket.popleft()

        if self.limit <= 0:
            return RateLimitDecision(
                allowed=True,
                limit=0,
                remaining=0,
                reset_after_seconds=0,
            )

        if len(bucket) >= self.limit:
            reset_after = max(self.window_seconds - (now - bucket[0]), 0.001)
            return RateLimitDecision(
                allowed=False,
                limit=self.limit,
                remaining=0,
                reset_after_seconds=ceil(reset_after),
            )

        bucket.append(now)
        reset_after = self.window_seconds
        return RateLimitDecision(
            allowed=True,
            limit=self.limit,
            remaining=max(self.limit - len(bucket), 0),
            reset_after_seconds=ceil(reset_after),
        )


class DictionaryRateLimitMiddleware(BaseHTTPMiddleware):
    def __init__(
        self,
        app: ASGIApp,
        *,
        limiter: SlidingWindowRateLimiter,
        excluded_paths: Iterable[str] = (),
        trust_proxy_headers: bool = False,
    ) -> None:
        super().__init__(app)
        self.limiter = limiter
        self.excluded_paths = {path.rstrip("/") or "/" for path in excluded_paths}
        self.trust_proxy_headers = trust_proxy_headers

    async def dispatch(self, request: Request, call_next) -> Response:
        path = request.url.path.rstrip("/") or "/"
        if path in self.excluded_paths:
            return await call_next(request)

        decision = self.limiter.check(_client_key(request, self.trust_proxy_headers))
        if not decision.allowed:
            return JSONResponse(
                status_code=429,
                content={"detail": "Dictionary service rate limit exceeded"},
                headers=_rate_limit_headers(decision),
            )

        response = await call_next(request)
        for name, value in _rate_limit_headers(decision).items():
            response.headers.setdefault(name, value)
        return response


def _client_key(request: Request, trust_proxy_headers: bool) -> str:
    if trust_proxy_headers:
        forwarded_for = request.headers.get("x-forwarded-for", "")
        if forwarded_for.strip():
            return forwarded_for.split(",", 1)[0].strip()
        real_ip = request.headers.get("x-real-ip", "")
        if real_ip.strip():
            return real_ip.strip()

    if request.client and request.client.host:
        return request.client.host
    return "unknown"


def _rate_limit_headers(decision: RateLimitDecision) -> dict[str, str]:
    return {
        "X-RateLimit-Limit": str(decision.limit),
        "X-RateLimit-Remaining": str(decision.remaining),
        "X-RateLimit-Reset": str(decision.reset_after_seconds),
        "Retry-After": str(decision.reset_after_seconds),
    }
