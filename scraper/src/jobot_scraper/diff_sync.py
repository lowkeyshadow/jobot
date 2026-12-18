"""Delta sync against the Worker ``/api/ingest`` endpoints."""

from __future__ import annotations

import asyncio
import sys
import time
from collections.abc import Iterable, Iterator, Sequence
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from typing import Any

import httpx

from .models import NormalizedJob, parse_timestamp, to_iso, utcnow
from .r2 import R2Uploader

STATE_PATH = "/api/ingest/state"
INGEST_PATH = "/api/ingest"
DEFAULT_EXPIRE_DAYS = 14
DEFAULT_PRUNE_DAYS = 30
DEFAULT_CHUNK_SIZE = 100
SOURCE_STATS_CHUNK = 200
CONSERVATIVE_ROWS_PER_JOB = 14
RETRY_STATUSES = frozenset({429, 500, 502, 503, 504})
MAX_ATTEMPTS = 3
BISECT_MIN_JOBS = 10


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
        # Existing rows (updates) must be pushed before new rows so changed
        # D1 rows are synced before the much larger new-row insert.
        return [*self.updated, *self.new]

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
    rows_written: int = 0
    jobs_pruned: int = 0
    budget_exhausted: bool = False
    deferred_jobs: int = 0
    dry_run: bool = False
    payloads: list[dict[str, Any]] = field(default_factory=list)

    def to_dict(self) -> dict[str, Any]:
        return {
            "inserted": self.inserted,
            "updated": self.updated,
            "expired": self.expired,
            "batches": self.batches,
            "rows_written": self.rows_written,
            "jobs_pruned": self.jobs_pruned,
            "budget_exhausted": self.budget_exhausted,
            "deferred_jobs": self.deferred_jobs,
            "dry_run": self.dry_run,
        }


def _auth_headers(secret: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {secret}", "Accept": "application/json"}


def log_progress(message: str) -> None:
    """Emit a concise progress line to stderr."""

    print(message, file=sys.stderr, flush=True)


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
    delta.new.sort(key=_delta_new_priority)
    delta.updated.sort(key=_sync_order)
    return delta


def _sync_order(job: NormalizedJob) -> tuple[int, float]:
    if job.work_mode == "remote":
        mode_rank = 0
    elif job.work_mode == "hybrid":
        mode_rank = 1
    else:
        mode_rank = 2
    posted = parse_timestamp(job.posted_at).timestamp()
    return (mode_rank, -posted)


def _delta_new_priority(job: NormalizedJob) -> tuple[int, int, int, int, float]:
    """Priority sort key for new rows: engineering roles, remote, regional
    (india/global), then higher quality and newer postings first."""

    role_rank = 0 if job.role_category != "other" else 1
    mode_rank = 0 if job.work_mode == "remote" else 1
    region_rank = 0 if job.region in ("india", "global") else 1
    posted = parse_timestamp(job.posted_at).timestamp()
    return (role_rank, mode_rank, region_rank, -job.quality_score, -posted)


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
    prune_before: str | None = None,
    run: dict[str, Any] | None = None,
) -> dict[str, Any]:
    payload: dict[str, Any] = {"jobs": [job.to_payload() for job in jobs]}
    if expired_ids:
        payload["expire_ids"] = list(expired_ids)
    if source_stats:
        payload["source_stats"] = list(source_stats)
    if prune_before:
        payload["prune_before"] = prune_before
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
    for attempt in range(MAX_ATTEMPTS):
        try:
            response = await client.post(url, json=payload, headers=_auth_headers(secret))
        except httpx.TransportError:
            if attempt >= MAX_ATTEMPTS - 1:
                raise
            await asyncio.sleep(0.5 * (2**attempt))
            continue
        if response.status_code in RETRY_STATUSES and attempt < MAX_ATTEMPTS - 1:
            await asyncio.sleep(0.5 * (2**attempt))
            continue
        if response.status_code >= 400:
            body = response.text[:400]
            raise httpx.HTTPStatusError(
                f"ingest failed with {response.status_code}: {body}",
                request=response.request,
                response=response,
            )
        if not response.content:
            return {}
        try:
            data = response.json()
        except ValueError:
            return {}
        return data if isinstance(data, dict) else {}
    raise RuntimeError("post_ingest exhausted attempts without a response")  # pragma: no cover


def _extract_non_negative_int(data: dict[str, Any], key: str) -> int | None:
    value = data.get(key)
    if isinstance(value, bool) or not isinstance(value, int):
        return None
    return value if value >= 0 else None


_WRITE_BUDGET_STATUSES = frozenset({429, 500})
_WRITE_BUDGET_MARKERS = ("quota", "rows_written", "exceeded")


def _is_write_budget_error(exc: httpx.HTTPStatusError) -> bool:
    """Return True for D1 daily write quota / 429 / 500 responses whose
    message mentions quota/rows_written/exceeded."""

    response = exc.response
    status = response.status_code if response is not None else 0
    message = (str(exc) or "").lower()
    if status not in _WRITE_BUDGET_STATUSES and not any(
        marker in message for marker in _WRITE_BUDGET_MARKERS
    ):
        return False
    return any(marker in message for marker in _WRITE_BUDGET_MARKERS)


def _finalize_run_summary(
    run_summary: dict[str, Any] | None,
    result: SyncResult,
) -> dict[str, Any] | None:
    if run_summary is None:
        return None
    summary = dict(run_summary)
    if result.budget_exhausted:
        if summary.get("status", "ok") == "ok":
            summary["status"] = "partial"
        if "inserted_count" in summary:
            summary["inserted_count"] = result.inserted
        if "updated_count" in summary:
            summary["updated_count"] = result.updated
        summary["budget_exhausted"] = True
        summary["deferred_jobs"] = result.deferred_jobs
        note = (
            f"write budget exhausted ({result.rows_written} rows written); "
            f"deferred {result.deferred_jobs} jobs"
        )
        existing_notes = str(summary.get("notes") or "").strip()
        summary["notes"] = (f"{existing_notes}; {note}" if existing_notes else note)[:2000]
    return summary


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
    max_rows_written: int | None = None,
    prune_days: int | None = DEFAULT_PRUNE_DAYS,
    r2_uploader: R2Uploader | None = None,
    max_sync_seconds: float | None = None,
) -> SyncResult:
    """Diff local jobs against remote state and push chunked batches."""

    sync_start = time.monotonic()
    moment = now or utcnow()
    if state is None:
        state = await fetch_state(client, base_url=base_url, secret=secret)
        log_progress(f"state fetched: jobs={len(state.jobs)}")
    source_list = list(sources) if sources is not None else None
    delta = compute_delta(
        local_jobs, state, now=moment, expire_days=expire_days, sources=source_list
    )
    log_progress(
        f"delta computed: new={len(delta.new)} "
        f"updated={len(delta.updated)} expired={len(delta.expired)}"
    )
    result = SyncResult(
        inserted=len(delta.new),
        updated=len(delta.updated),
        expired=len(delta.expired),
        dry_run=dry_run,
    )

    source_arg = source_list[0] if source_list and len(source_list) == 1 else None
    prune_before = (
        to_iso(moment - timedelta(days=prune_days)) if prune_days is not None else None
    )

    async def deliver(
        jobs: Sequence[NormalizedJob],
        expired_ids: Sequence[str],
        stats_chunk: Sequence[dict[str, Any]],
        run: dict[str, Any] | None,
        batch_prune_before: str | None,
    ) -> None:
        payload = build_payload(
            jobs,
            expired_ids,
            source=source_arg,
            shard=shard,
            source_stats=stats_chunk,
            prune_before=batch_prune_before,
            run=run,
        )
        if dry_run:
            result.payloads.append(payload)
            return
        try:
            response_data = await post_ingest(
                client, base_url=base_url, secret=secret, payload=payload
            )
        except httpx.HTTPStatusError as exc:
            status = exc.response.status_code if exc.response is not None else 0
            if (status == 413 or status >= 500) and len(jobs) > BISECT_MIN_JOBS:
                middle = len(jobs) // 2
                await deliver(jobs[:middle], expired_ids, [], None, None)
                await deliver(jobs[middle:], [], stats_chunk, run, batch_prune_before)
                return
            raise
        written = _extract_non_negative_int(response_data, "rows_written")
        if written is None:
            written = len(jobs) * CONSERVATIVE_ROWS_PER_JOB
        result.rows_written += written
        pruned = _extract_non_negative_int(response_data, "jobs_pruned")
        if pruned is not None:
            result.jobs_pruned += pruned
        result.payloads.append(payload)
        result.batches += 1
        if result.batches % 10 == 0:
            log_progress(f"ingest batches: {result.batches}")

    stats_chunks = [
        list(source_stats[start : start + SOURCE_STATS_CHUNK])
        for start in range(0, len(source_stats), SOURCE_STATS_CHUNK)
    ]

    if not delta.changed and not delta.expired:
        if dry_run or (not source_stats and run_summary is None):
            return result
        if not stats_chunks:
            stats_chunks = [[]]
        last_stats = len(stats_chunks) - 1
        for index, chunk in enumerate(stats_chunks):
            is_last = index == last_stats
            await deliver(
                [],
                [],
                chunk,
                run_summary if is_last else None,
                prune_before if is_last else None,
            )
        return result

    batches = list(chunked(delta.changed, chunk_size)) or [[]]
    last_index = len(batches) - 1
    sent_jobs_count = 0
    expired_sent = False

    if not dry_run and max_rows_written is not None and max_rows_written <= 0 and delta.changed:
        result.budget_exhausted = True
        result.deferred_jobs = len(delta.changed)
    else:
        for index, batch in enumerate(batches):
            if r2_uploader is not None and r2_uploader.enabled and not dry_run and batch:
                batch = await r2_uploader.upload_jobs(client, batch)
            expired_for_batch = list(delta.expired) if index == 0 else []
            if expired_for_batch:
                expired_sent = True
            is_last = index == last_index
            attach_final = is_last and len(stats_chunks) <= 1
            batch_stats = stats_chunks[0] if is_last and stats_chunks else []
            run = run_summary if attach_final else None
            batch_prune = prune_before if attach_final else None
            try:
                await deliver(batch, expired_for_batch, batch_stats, run, batch_prune)
            except httpx.HTTPStatusError as exc:
                if not _is_write_budget_error(exc):
                    raise
                remaining = sum(len(item) for item in batches[index:])
                result.budget_exhausted = True
                result.deferred_jobs = remaining
                log_progress(
                    f"write budget exhausted: rows_written={result.rows_written} "
                    f"deferred={remaining}"
                )
                break
            if not dry_run:
                sent_jobs_count += len(batch)
            remaining = sum(len(item) for item in batches[index + 1 :])
            if (
                max_sync_seconds is not None
                and time.monotonic() - sync_start >= max_sync_seconds
                and remaining > 0
            ):
                result.budget_exhausted = True
                result.deferred_jobs = remaining
                log_progress(
                    f"sync time budget exhausted: elapsed={time.monotonic() - sync_start:.2f}s "
                    f"max={max_sync_seconds}s deferred={remaining}"
                )
                break
            if not dry_run and (
                max_rows_written is not None
                and result.rows_written >= max_rows_written
                and remaining > 0
            ):
                result.budget_exhausted = True
                result.deferred_jobs = remaining
                log_progress(
                    f"sync budget exhausted: rows_written={result.rows_written} "
                    f"max={max_rows_written} deferred={remaining}"
                )
                break

    if not dry_run and delta.changed:
        result.inserted = min(sent_jobs_count, len(delta.new))
        result.updated = max(0, sent_jobs_count - len(delta.new))

    if result.budget_exhausted:
        final_run = _finalize_run_summary(run_summary, result)
        pending_expired = [] if expired_sent else list(delta.expired)
        if stats_chunks:
            last_chunk = len(stats_chunks) - 1
            for index, chunk in enumerate(stats_chunks):
                is_last = index == last_chunk
                await deliver(
                    [],
                    pending_expired if index == 0 else [],
                    chunk,
                    final_run if is_last else None,
                    prune_before if is_last else None,
                )
        elif final_run is not None or prune_before is not None or pending_expired:
            await deliver([], pending_expired, [], final_run, prune_before)
        return result

    followups = stats_chunks[1:]
    last_followup = len(followups) - 1
    for index, chunk in enumerate(followups):
        is_last = index == last_followup
        await deliver(
            [],
            [],
            chunk,
            run_summary if is_last else None,
            prune_before if is_last else None,
        )
    return result
