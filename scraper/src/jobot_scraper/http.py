"""Polite async HTTP client with timeouts, bounded concurrency, and caching."""

from __future__ import annotations

import asyncio
import contextlib
import json
import os
import random
import tempfile
from dataclasses import dataclass, field
from datetime import UTC, datetime
from email.utils import parsedate_to_datetime
from typing import Any

import httpx

DEFAULT_USER_AGENT = (
    "JobotRadar/1.0 (+https://github.com/lowkeyshadow/jobot; data@jobot.dev)"
)
DEFAULT_ACCEPT = (
    "application/json, application/rss+xml, application/atom+xml, "
    "text/xml;q=0.9, text/html;q=0.8, */*;q=0.7"
)
RETRY_STATUSES = frozenset({429, 500, 502, 503, 504})
MAX_RESPONSE_SIZE = 25 * 1024 * 1024
MAX_RESPONSE_BYTES = MAX_RESPONSE_SIZE
MAX_RETRY_AFTER_SECONDS = 60.0
RETRY_AFTER_CAP_SECONDS = MAX_RETRY_AFTER_SECONDS

_QUOTA_MARKERS = (
    "rows_written",
    "d1",
    "write limit",
    "write quota",
    "daily limit",
    "quota exceeded",
    "too many writes",
)
_STRONG_QUOTA_MARKERS = (
    "rows_written",
    "write limit",
    "write quota",
    "daily limit",
    "quota exceeded",
    "too many writes",
)


def _normalize_marker_text(text: str) -> str:
    return text.lower().replace("_", " ").replace("-", " ")


def _has_marker(text: str, markers: tuple[str, ...]) -> bool:
    normalized = _normalize_marker_text(text)
    return any(
        marker.replace("_", " ").replace("-", " ") in normalized for marker in markers
    )


def parse_retry_after(
    value: Any,
    *,
    now: datetime | None = None,
    cap: float = MAX_RETRY_AFTER_SECONDS,
) -> float | None:
    """Parse a Retry-After header value (delta-seconds or HTTP-date)."""

    if value is None:
        return None
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        return max(0.0, min(float(value), cap))
    text = str(value).strip()
    if not text:
        return None
    try:
        seconds = float(text)
    except ValueError:
        seconds = None
    if seconds is not None:
        return max(0.0, min(seconds, cap))
    try:
        parsed = parsedate_to_datetime(text)
    except (TypeError, ValueError):
        return None
    if parsed is None:
        return None
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=UTC)
    moment = now or datetime.now(UTC)
    if moment.tzinfo is None:
        moment = moment.replace(tzinfo=UTC)
    delta = (parsed - moment).total_seconds()
    return max(0.0, min(delta, cap))


_parse_retry_after = parse_retry_after


def _enforce_response_size(response: httpx.Response, max_bytes: int = MAX_RESPONSE_SIZE) -> None:
    """Raise ``ValueError`` when a response exceeds the size budget."""

    content_length = response.headers.get("content-length") if response.headers else None
    if content_length is not None:
        try:
            declared = int(content_length)
        except (TypeError, ValueError):
            declared = None
        if declared is not None and declared > max_bytes:
            raise ValueError(
                f"response too large: content-length {declared} exceeds {max_bytes} bytes"
            )
    try:
        body = response.content
    except Exception:  # noqa: BLE001 - streaming/unread bodies are checked by header above
        return
    if body is not None and len(body) > max_bytes:
        raise ValueError(
            f"response too large: {len(body)} bytes exceeds {max_bytes} bytes"
        )


@dataclass
class HttpResult:
    status: int = 200
    text: str = ""
    etag: str | None = None
    last_modified: str | None = None
    not_modified: bool = False

    def json(self) -> Any:
        return json.loads(self.text)


@dataclass
class CacheEntry:
    etag: str | None = None
    last_modified: str | None = None

    def to_dict(self) -> dict[str, Any]:
        return {"etag": self.etag, "last_modified": self.last_modified}

    @classmethod
    def from_dict(cls, data: dict[str, Any] | None) -> CacheEntry:
        data = data or {}
        return cls(etag=data.get("etag"), last_modified=data.get("last_modified"))


def cache_get(cache: dict[str, dict[str, Any]] | None, url: str) -> CacheEntry:
    if not cache:
        return CacheEntry()
    return CacheEntry.from_dict(cache.get(url))


def cache_set(cache: dict[str, dict[str, Any]] | None, url: str, entry: CacheEntry) -> None:
    if cache is not None:
        cache[url] = entry.to_dict()


class HttpClient:
    """Shared client enforcing UA, 15s timeout, retries, and concurrency caps."""

    def __init__(
        self,
        *,
        concurrency: int = 8,
        timeout: float = 15.0,
        user_agent: str = DEFAULT_USER_AGENT,
        client: httpx.AsyncClient | None = None,
        max_retries: int = 2,
        backoff_base: float = 0.5,
        max_response_size: int = MAX_RESPONSE_SIZE,
    ) -> None:
        self._semaphore = asyncio.Semaphore(max(1, concurrency))
        self._owns_client = client is None
        self._client = client or httpx.AsyncClient(
            headers={"User-Agent": user_agent, "Accept": DEFAULT_ACCEPT},
            timeout=timeout,
            follow_redirects=True,
            limits=httpx.Limits(
                max_connections=max(64, concurrency * 2),
                max_keepalive_connections=max(32, concurrency),
            ),
        )
        self.max_retries = max_retries
        self.backoff_base = backoff_base
        self.max_response_size = max_response_size

    async def __aenter__(self) -> HttpClient:
        return self

    async def __aexit__(self, *exc_info: object) -> None:
        await self.aclose()

    async def aclose(self) -> None:
        if self._owns_client:
            await self._client.aclose()

    async def get(
        self,
        url: str,
        *,
        params: dict[str, Any] | None = None,
        etag: str | None = None,
        last_modified: str | None = None,
        headers: dict[str, str] | None = None,
    ) -> HttpResult:
        request_headers = dict(headers or {})
        if etag:
            request_headers["If-None-Match"] = etag
        if last_modified:
            request_headers["If-Modified-Since"] = last_modified

        last_error: Exception | None = None
        for attempt in range(self.max_retries + 1):
            try:
                async with self._semaphore:
                    response = await self._client.get(
                        url, params=params, headers=request_headers
                    )
            except httpx.HTTPError as exc:  # transient transport failure
                last_error = exc
                if attempt >= self.max_retries:
                    raise
                await self._sleep(attempt)
                continue

            if response.status_code == 304:
                return HttpResult(
                    status=304,
                    etag=response.headers.get("etag") or etag,
                    last_modified=response.headers.get("last-modified") or last_modified,
                    not_modified=True,
                )
            if response.status_code in RETRY_STATUSES and attempt < self.max_retries:
                last_error = httpx.HTTPStatusError(
                    f"retryable status {response.status_code}",
                    request=response.request,
                    response=response,
                )
                await self._sleep(
                    attempt,
                    parse_retry_after(response.headers.get("retry-after")),
                )
                continue

            response.raise_for_status()
            _enforce_response_size(response, self.max_response_size)
            return HttpResult(
                status=response.status_code,
                text=response.text,
                etag=response.headers.get("etag"),
                last_modified=response.headers.get("last-modified"),
            )

        if last_error is not None:
            raise last_error
        raise RuntimeError(f"request to {url} failed without a response")

    async def post_json(
        self,
        url: str,
        payload: Any,
        *,
        headers: dict[str, str] | None = None,
        retries: int | None = None,
    ) -> HttpResult:
        """POST JSON with bounded retries (never retries 4xx or quota errors)."""

        max_retries = self.max_retries if retries is None else max(0, retries)
        last_error: Exception | None = None
        for attempt in range(max_retries + 1):
            try:
                async with self._semaphore:
                    response = await self._client.post(
                        url, json=payload, headers=headers or {}
                    )
            except httpx.HTTPError as exc:
                last_error = exc
                if attempt >= max_retries:
                    raise
                await self._sleep(attempt)
                continue

            body_text = ""
            try:
                body_text = response.text or ""
            except Exception:  # noqa: BLE001 - body unavailable; status handling below applies
                body_text = ""
            is_quota = _has_marker(body_text, _STRONG_QUOTA_MARKERS) and response.status_code in {
                429,
                500,
            }
            if response.status_code >= 400:
                if is_quota or response.status_code not in RETRY_STATUSES:
                    response.raise_for_status()
                if attempt >= max_retries:
                    response.raise_for_status()
                await self._sleep(
                    attempt,
                    parse_retry_after(response.headers.get("retry-after")),
                )
                continue

            _enforce_response_size(response, self.max_response_size)
            return HttpResult(
                status=response.status_code,
                text=response.text,
                etag=response.headers.get("etag"),
                last_modified=response.headers.get("last-modified"),
            )

        if last_error is not None:
            raise last_error
        raise RuntimeError(f"request to {url} failed without a response")  # pragma: no cover

    async def _sleep(self, attempt: int, retry_after: float | None = None) -> None:
        base = self.backoff_base * (2**attempt)
        delay = base
        if retry_after is not None:
            delay = max(delay, min(float(retry_after), MAX_RETRY_AFTER_SECONDS))
        jitter = random.uniform(0, min(0.5, delay * 0.1)) if delay > 0 else 0.0
        total = delay + jitter
        if retry_after is not None:
            total = min(total, MAX_RETRY_AFTER_SECONDS)
        await asyncio.sleep(total)


def load_cache_file(path: str | os.PathLike[str]) -> dict[str, dict[str, Any]]:
    try:
        with open(path, encoding="utf-8") as handle:
            data = json.load(handle)
    except (FileNotFoundError, json.JSONDecodeError):
        return {}
    return data if isinstance(data, dict) else {}


def save_cache_file(path: str | os.PathLike[str], cache: dict[str, dict[str, Any]]) -> None:
    path_str = os.fspath(path)
    directory = os.path.dirname(path_str)
    if directory:
        os.makedirs(directory, exist_ok=True)
    tmp_path: str | None = None
    try:
        with tempfile.NamedTemporaryFile(
            "w",
            encoding="utf-8",
            dir=directory or ".",
            prefix=".etags-",
            suffix=".tmp",
            delete=False,
        ) as handle:
            tmp_path = handle.name
            json.dump(cache, handle, indent=2, sort_keys=True)
            handle.flush()
            with contextlib.suppress(OSError):
                os.fsync(handle.fileno())
        os.replace(tmp_path, path_str)
        tmp_path = None
    finally:
        if tmp_path is not None:
            with contextlib.suppress(OSError):
                os.unlink(tmp_path)


@dataclass
class FetchContext:
    """Carries per-run cache and batching state through adapter fetches."""

    cache: dict[str, dict[str, Any]] = field(default_factory=dict)
