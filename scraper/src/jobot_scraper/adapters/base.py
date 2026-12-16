"""Shared adapter primitives."""

from __future__ import annotations

from abc import ABC, abstractmethod
from dataclasses import dataclass, field
from datetime import datetime
from typing import Any

from ..http import CacheEntry, HttpClient, cache_get, cache_set
from ..models import NormalizedJob, WorkMode

_WORKPLACE_TYPE_MODES: dict[str, WorkMode] = {
    "remote": "remote",
    "hybrid": "hybrid",
    "onsite": "onsite",
    "on_site": "onsite",
    "on-site": "onsite",
}


def map_workplace_type(value: Any) -> WorkMode | None:
    """Map an ATS workplaceType value to a canonical work mode."""

    if not value:
        return None
    return _WORKPLACE_TYPE_MODES.get(str(value).strip().lower())


@dataclass
class FetchResult:
    jobs: list[NormalizedJob] = field(default_factory=list)
    key: str = ""
    status: str = "ok"
    not_modified: bool = False
    etag: str | None = None
    last_modified: str | None = None
    error: str | None = None

    @property
    def count(self) -> int:
        return len(self.jobs)


class Adapter(ABC):
    """Base class for a single configured source."""

    adapter: str = ""

    def __init__(self, key: str, label: str) -> None:
        self.key = key
        self.label = label

    @abstractmethod
    async def fetch(
        self,
        client: HttpClient,
        *,
        cache: dict[str, dict[str, Any]] | None = None,
        now: datetime | None = None,
    ) -> FetchResult:
        raise NotImplementedError


async def fetch_payload(
    client: HttpClient,
    url: str,
    *,
    params: dict[str, Any] | None = None,
    cache: dict[str, dict[str, Any]] | None,
    as_json: bool,
) -> tuple[Any | None, FetchResult]:
    """Fetch a URL honoring ETag/If-Modified-Since, returning (payload, meta)."""

    entry = cache_get(cache, url)
    result = await client.get(
        url, params=params, etag=entry.etag, last_modified=entry.last_modified
    )
    if result.not_modified:
        return None, FetchResult(
            status="not_modified",
            not_modified=True,
            etag=result.etag or entry.etag,
            last_modified=result.last_modified or entry.last_modified,
        )
    cache_set(cache, url, CacheEntry(etag=result.etag, last_modified=result.last_modified))
    payload: Any = result.json() if as_json else result.text
    return payload, FetchResult(
        etag=result.etag,
        last_modified=result.last_modified,
    )
