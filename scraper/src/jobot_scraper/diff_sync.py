"""Delta sync against the Worker ``/api/ingest`` endpoints."""

from __future__ import annotations

from collections.abc import Iterable, Iterator, Sequence
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from typing import Any

import httpx

from .models import NormalizedJob, parse_timestamp, utcnow

STATE_PATH = "/api/ingest/state"
INGEST_PATH = "/api/ingest"
DEFAULT_EXPIRE_DAYS = 14
DEFAULT_CHUNK_SIZE = 50


@dataclass
class RemoteJobState:
    id: str
    content_hash: str = ""
    last_seen_at: str | None = None
    source: str | None = None


@dataclass
class IngestState:
    jobs: dict[str, RemoteJobState] = field(default_factory=dict)
    etags: dict[str, str] = field(default_factory=dict)

    @property
    def hashes(self) -> dict[str, str]:
        return {job_id: state.content_hash for job_id, state in self.jobs.items()}


@dataclass
class Delta:
    new: list[NormalizedJob] = field(default_factory=list)
    updated: list[NormalizedJob] = field(default_factory=list)
    expired: list[str] = field(default_factory=list)

    @property
    def changed(self) -> list[NormalizedJob]:
        return [*self.new, *self.updated]

    @property
    def counts(self) -> dict[str, int]:
        return {
            "new": len(self.new),
            "updated": len(self.updated),
            "expired": len(self.expired),
        }


@dataclass
class SyncResult:
    inserted: int = 0
    updated: int = 0
    expired: int = 0
    batches: int = 0
    dry_run: bool = False
    payloads: list[dict[str, Any]] = field(default_factory=list)

    def to_dict(self) -> dict[str, Any]:
        return {
            "inserted": self.inserted,
            "updated": self.updated,
            "expired": self.expired,
            "batches": self.batches,
            "dry_run": self.dry_run,
        }


def _auth_headers(secret: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {secret}", "Accept": "application/json"}


def parse_state(payload: Any) -> IngestState:
    """Parse the flexible ``/api/ingest/state`` response shape."""

    if isinstance(payload, dict) and isinstance(payload.get("hashes"), dict) and not any(
        key in payload for key in ("jobs", "active", "items")
    ):
        jobs = {
            str(job_id): RemoteJobState(
                id=str(job_id),
                content_hash=str(content_hash or ""),
            )
            for job_id, content_hash in payload["hashes"].items()
        }
        return IngestState(jobs=jobs, etags=dict(payload.get("etags") or {}))

    items: Sequence[Any]
    if isinstance(payload, list):
        items = payload
    elif isinstance(payload, dict):
        items = (
            payload.get("jobs")
            or payload.get("hashes")
            or payload.get("active")
            or payload.get("items")
            or []
        )
        if isinstance(items, dict):
            items = [
                {"id": key, **(value if isinstance(value, dict) else {"content_hash": value})}
                for key, value in items.items()
            ]
    else:
        items = []

    jobs: dict[str, RemoteJobState] = {}
    for item in items:
        if isinstance(item, str):
            jobs[item] = RemoteJobState(id=item)
            continue
        if not isinstance(item, dict):
            continue
        job_id = item.get("id") or item.get("job_id")
        if not job_id:
            continue
        jobs[str(job_id)] = RemoteJobState(
            id=str(job_id),
            content_hash=str(item.get("content_hash") or item.get("hash") or ""),
            last_seen_at=item.get("last_seen_at") or item.get("lastSeenAt"),
            source=item.get("source"),
        )
    etags = payload.get("etags") if isinstance(payload, dict) else None
    return IngestState(jobs=jobs, etags=dict(etags or {}))


def compute_delta(
    local_jobs: Iterable[NormalizedJob],
    state: IngestState,
    *,
    now: datetime | None = None,
    expire_days: int = DEFAULT_EXPIRE_DAYS,
    sources: Iterable[str] | None = None,
) -> Delta:
    """Classify local jobs as new/updated and remote jobs as expired."""

    moment = now or utcnow()
    cutoff = moment - timedelta(days=expire_days)
    source_filter = set(sources) if sources else None
    delta = Delta()

    seen: set[str] = set()
    for job in local_jobs:
        seen.add(job.id)
        remote = state.jobs.get(job.id)
        if remote is None:
            delta.new.append(job)
        elif remote.content_hash != job.content_hash:
            delta.updated.append(job)

    for job_id, remote in state.jobs.items():
        if job_id in seen:
            continue
        if source_filter and remote.source and remote.source not in source_filter:
            continue
        if not remote.last_seen_at:
            continue
        last_seen = parse_timestamp(remote.last_seen_at, default=moment)
        if last_seen < cutoff:
            delta.expired.append(job_id)
    delta.expired.sort()
    return delta


def chunked(items: Sequence[NormalizedJob], size: int = DEFAULT_CHUNK_SIZE) -> Iterator[list[NormalizedJob]]:
    if size <= 0:
        raise ValueError("chunk size must be positive")
    for start in range(0, len(items), size):
        yield list(items[start : start + size])


def build_payload(
    jobs: Sequence[NormalizedJob],
    expired_ids: Sequence[str] = (),
    *,
    source: str | None = None,
    shard: str | None = None,
    notes: str | None = None,
    source_stats: Sequence[dict[str, Any]] = (),
    run: dict[str, Any] | None = None,
) -> dict[str, Any]:
    payload: dict[str, Any] = {"jobs": [job.to_payload() for job in jobs]}
    if expired_ids:
        payload["expire_ids"] = list(expired_ids)
    if source_stats:
        payload["source_stats"] = list(source_stats)
    if run is not None:
        payload["run"] = run
    if source:
        payload["source"] = source
    if shard:
        payload["shard"] = shard
    if notes:
        payload["notes"] = notes
    return payload


async def fetch_state(
    client: httpx.AsyncClient,
    *,
    base_url: str,
    secret: str,
) -> IngestState:
    url = f"{base_url.rstrip('/')}{STATE_PATH}"
    response = await client.get(url, headers=_auth_headers(secret))
    response.raise_for_status()
    return parse_state(response.json())


async def post_ingest(
    client: httpx.AsyncClient,
    *,
    base_url: str,
    secret: str,
    payload: dict[str, Any],
) -> dict[str, Any]:
    url = f"{base_url.rstrip('/')}{INGEST_PATH}"
    response = await client.post(url, json=payload, headers=_auth_headers(secret))
    response.raise_for_status()
    if not response.content:
        return {}
    try:
        data = response.json()
    except ValueError:
        return {}
    return data if isinstance(data, dict) else {}


async def run_sync(
    client: httpx.AsyncClient,
    *,
    base_url: str,
    secret: str,
    local_jobs: Sequence[NormalizedJob],
    state: IngestState | None = None,
    now: datetime | None = None,
    expire_days: int = DEFAULT_EXPIRE_DAYS,
    chunk_size: int = DEFAULT_CHUNK_SIZE,
    dry_run: bool = False,
    sources: Iterable[str] | None = None,
    shard: str | None = None,
    source_stats: Sequence[dict[str, Any]] = (),
    run_summary: dict[str, Any] | None = None,
) -> SyncResult:
    """Diff local jobs against remote state and push chunked batches."""

    moment = now or utcnow()
    if state is None:
        state = await fetch_state(client, base_url=base_url, secret=secret)
    source_list = list(sources) if sources is not None else None
    delta = compute_delta(
        local_jobs, state, now=moment, expire_days=expire_days, sources=source_list
    )
    result = SyncResult(
        inserted=len(delta.new),
        updated=len(delta.updated),
        expired=len(delta.expired),
        dry_run=dry_run,
    )

    if not delta.changed and not delta.expired:
        if not dry_run and (source_stats or run_summary is not None):
            payload = build_payload(
                [],
                [],
                source_stats=source_stats[:200],
                run=run_summary,
            )
            await post_ingest(client, base_url=base_url, secret=secret, payload=payload)
            result.payloads.append(payload)
            result.batches += 1
        return result

    batches = list(chunked(delta.changed, chunk_size)) or [[]]
    last_index = len(batches) - 1
    for index, batch in enumerate(batches):
        expired_for_batch = list(delta.expired) if index == 0 else []
        is_last = index == last_index
        if not batch and not expired_for_batch and not is_last:
            continue
        payload = build_payload(
            batch,
            expired_for_batch,
            source=source_list[0] if source_list and len(source_list) == 1 else None,
            shard=shard,
            source_stats=source_stats[:200] if is_last else (),
            run=run_summary if is_last else None,
        )
        if dry_run:
            result.payloads.append(payload)
            continue
        await post_ingest(client, base_url=base_url, secret=secret, payload=payload)
        result.payloads.append(payload)
        result.batches += 1
    return result
