"""Polite async HTTP client with timeouts, bounded concurrency, and caching."""

from __future__ import annotations

import asyncio
import json
from dataclasses import dataclass, field
from typing import Any

import httpx

DEFAULT_USER_AGENT = (
    "JobotRadar/1.0 (+https://github.com/jobot/jobot; data@jobot.dev)"
)
DEFAULT_ACCEPT = (
    "application/json, application/rss+xml, application/atom+xml, "
    "text/xml;q=0.9, text/html;q=0.8, */*;q=0.7"
)
RETRY_STATUSES = frozenset({429, 500, 502, 503, 504})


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
                await self._sleep(attempt)
                continue

            response.raise_for_status()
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
    ) -> HttpResult:
        async with self._semaphore:
            response = await self._client.post(url, json=payload, headers=headers or {})
        response.raise_for_status()
        return HttpResult(
            status=response.status_code,
            text=response.text,
            etag=response.headers.get("etag"),
            last_modified=response.headers.get("last-modified"),
        )

    async def _sleep(self, attempt: int) -> None:
        await asyncio.sleep(self.backoff_base * (2**attempt))


def load_cache_file(path: str) -> dict[str, dict[str, Any]]:
    try:
        with open(path, encoding="utf-8") as handle:
            data = json.load(handle)
    except (FileNotFoundError, json.JSONDecodeError):
        return {}
    return data if isinstance(data, dict) else {}


def save_cache_file(path: str, cache: dict[str, dict[str, Any]]) -> None:
    import os

    directory = os.path.dirname(path)
    if directory:
        os.makedirs(directory, exist_ok=True)
    with open(path, "w", encoding="utf-8") as handle:
        json.dump(cache, handle, indent=2, sort_keys=True)


@dataclass
class FetchContext:
    """Carries per-run cache and batching state through adapter fetches."""

    cache: dict[str, dict[str, Any]] = field(default_factory=dict)
