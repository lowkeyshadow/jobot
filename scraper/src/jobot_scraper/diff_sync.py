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

from .http import parse_retry_after as _parse_retry_after_header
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
EXPIRE_CHUNK_SIZE = 1000
MAX_EXPIRE_IDS_PER_BATCH = EXPIRE_CHUNK_SIZE
MASS_EXPIRY_MIN_JOBS = 5
MASS_EXPIRY_MAX_FRACTION = 0.20
RETRY_AFTER_CAP_SECONDS = 60.0


def _parse_retry_after(value: Any) -> float | None:
    return _parse_retry_after_header(value, cap=RETRY_AFTER_CAP_SECONDS)


parse_retry_after = _parse_retry_after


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


def _normalize_source_name(value: Any) -> str | None:
    if value is None:
        return None
    text = str(value).strip()
    if not text:
        return None
    # Feed boards are keyed ``feed:<kind>`` but remote ``source`` is ``<kind>``.
    if text.lower().startswith("feed:"):
        text = text.split(":", 1)[1]
    return text.split(":", 1)[0].strip().lower() or None


def compute_delta(
    local_jobs: Iterable[NormalizedJob],
    state: IngestState,
    *,
    now: datetime | None = None,
    expire_days: int = DEFAULT_EXPIRE_DAYS,
    sources: Iterable[str] | None = None,
    shard: str | None = None,
    succeeded_sources: Iterable[str] | None = None,
    failed_sources: Iterable[str] | None = None,
    not_modified_sources: Iterable[str] | None = None,
    expiry_sources: Iterable[str] | None = None,
    max_updates: int | None = None,
) -> Delta:
    """Classify local jobs as new/updated and remote jobs as expired.

    Expiry is deliberately conservative: it never fires for an empty local
    job list or a sharded run, only for sources in ``sources`` (strict
    membership, including ``None`` sources), only for sources that fully
    succeeded, and never for a source where a mass-expiry would occur.
    """

    moment = now or utcnow()
    cutoff = moment - timedelta(days=expire_days)
    source_filter = set(sources) if sources is not None else None
    if expiry_sources is not None:
        # ``expiry_sources`` is an alias for the fully-succeeded whitelist.
        succeeded_sources = [*list(succeeded_sources or []), *list(expiry_sources)]
    succeeded_filter: set[str] | None = None
    if succeeded_sources is not None:
        succeeded_filter = {
            normalized
            for value in succeeded_sources
            if (normalized := _normalize_source_name(value)) is not None
        }
    blocked_sources: set[str] = set()
    for values in (failed_sources, not_modified_sources):
        if values is None:
            continue
        for value in values:
            normalized = _normalize_source_name(value)
            if normalized is not None:
                blocked_sources.add(normalized)
    delta = Delta()

    local_list = list(local_jobs)
    seen: set[str] = set()
    for job in local_list:
        seen.add(job.id)
        remote = state.jobs.get(job.id)
        if remote is None:
            delta.new.append(job)
        elif remote.content_hash != job.content_hash:
            delta.updated.append(job)

    # Mass-expiry hazard guards: no local evidence, or only a shard of the
    # corpus, must never expire the whole remote corpus.
    may_expire = bool(local_list) and not shard
    if may_expire:
        candidates: list[str] = []
        for job_id, remote in state.jobs.items():
            if job_id in seen:
                continue
            if source_filter is not None and remote.source not in source_filter:
                continue
            remote_source = _normalize_source_name(remote.source)
            if succeeded_filter is not None and remote_source not in succeeded_filter:
                continue
            if remote_source is not None and remote_source in blocked_sources:
                continue
            if not remote.last_seen_at:
                continue
            last_seen = parse_timestamp(remote.last_seen_at, default=moment)
            if last_seen < cutoff:
                candidates.append(job_id)

        # Circuit breaker: skip expiry for any source where >20% of its
        # active jobs (and at least 5 jobs) would expire in one run.
        active_by_source: dict[str | None, int] = {}
        for remote in state.jobs.values():
            key = _normalize_source_name(remote.source)
            active_by_source[key] = active_by_source.get(key, 0) + 1
        candidates_by_source: dict[str | None, list[str]] = {}
        for job_id in candidates:
            key = _normalize_source_name(state.jobs[job_id].source)
            candidates_by_source.setdefault(key, []).append(job_id)
        blocked_by_circuit: set[str | None] = set()
        for source_key, source_candidates in candidates_by_source.items():
            active = active_by_source.get(source_key, 0)
            if (
                active > 0
                and len(source_candidates) >= MASS_EXPIRY_MIN_JOBS
                and len(source_candidates) / active > MASS_EXPIRY_MAX_FRACTION
            ):
                blocked_by_circuit.add(source_key)
        delta.expired = [
            job_id
            for job_id in candidates
            if _normalize_source_name(state.jobs[job_id].source) not in blocked_by_circuit
        ]
    delta.expired.sort()
    delta.new.sort(key=_delta_new_priority)
    delta.updated.sort(key=_sync_order)
    if max_updates is not None and len(delta.updated) > max_updates:
        deferred = len(delta.updated) - max(0, max_updates)
        delta.updated = delta.updated[: max(0, max_updates)]
        log_progress(f"max updates cap: deferred_updates={deferred}")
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
    facet_snapshot: dict[str, Any] | None = None,
) -> dict[str, Any]:
    payload: dict[str, Any] = {"jobs": [job.to_payload() for job in jobs]}
    if expired_ids:
        payload["expire_ids"] = list(expired_ids)
    if source_stats:
        payload["source_stats"] = list(source_stats)
    if prune_before:
        payload["prune_before"] = prune_before
    if run is not None:
        run_payload = run
        if "finished_at" in run:
            run_payload = dict(run)
            run_payload["finished_at"] = (
                utcnow().replace(microsecond=0).isoformat().replace("+00:00", "Z")
            )
        payload["run"] = run_payload
        if facet_snapshot is not None:
            payload["facet_snapshot"] = facet_snapshot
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

        if response.status_code >= 400:
            # Quota errors will not heal on a short retry: trip immediately
            # so callers can mark the write budget exhausted instead of
            # burning attempts (and any downstream bisect retries).
            if _is_strong_write_budget_response(response):
                raise _ingest_status_error(response)
            if _is_worker_resource_limit_response(response):
                raise _ingest_status_error(response)
            if response.status_code in RETRY_STATUSES and attempt < MAX_ATTEMPTS - 1:
                retry_after = _parse_retry_after(response.headers.get("retry-after"))
                delay = max(0.5 * (2**attempt), retry_after or 0.0)
                await asyncio.sleep(delay)
                continue
            raise _ingest_status_error(response)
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
_WRITE_BUDGET_MARKERS = (
    "rows_written",
    "d1",
    "write limit",
    "write quota",
    "daily limit",
    "quota exceeded",
    "too many writes",
)
# Strong markers describe an exhausted write budget specifically (as opposed
# to any D1 error); ``post_ingest`` uses these to short-circuit retries.
_STRONG_WRITE_BUDGET_MARKERS = (
    "rows_written",
    "write limit",
    "write quota",
    "daily limit",
    "quota exceeded",
    "too many writes",
)


def _normalize_budget_text(text: str) -> str:
    return text.lower().replace("_", " ").replace("-", " ")


def _has_budget_marker(text: str, markers: tuple[str, ...]) -> bool:
    normalized = _normalize_budget_text(text)
    return any(
        marker.replace("_", " ").replace("-", " ") in normalized for marker in markers
    )


def _response_body_text(response: Any) -> str:
    try:
        return str(getattr(response, "text", "") or "")
    except Exception:  # noqa: BLE001 - unread bodies fall back to the exception text
        return ""


def _ingest_status_error(response: httpx.Response) -> httpx.HTTPStatusError:
    body = _response_body_text(response)
    return httpx.HTTPStatusError(
        f"ingest failed with {response.status_code}: {body[:400]}",
        request=response.request,
        response=response,
    )


_WORKER_RESOURCE_LIMIT_STATUS = 503
_WORKER_RESOURCE_LIMIT_MARKERS = (
    "1102",
    "worker_exceeded_resource_limits",
    "worker exceeded resource limits",
)


def _has_worker_resource_limit_marker(text: str) -> bool:
    normalized = _normalize_budget_text(text)
    return any(
        marker.replace("_", " ").replace("-", " ") in normalized
        for marker in _WORKER_RESOURCE_LIMIT_MARKERS
    )


def _is_worker_resource_limit_response(response: httpx.Response) -> bool:
    if response.status_code != _WORKER_RESOURCE_LIMIT_STATUS:
        return False
    return _has_worker_resource_limit_marker(_response_body_text(response))


def _is_worker_resource_limit_error(exc: httpx.HTTPStatusError) -> bool:
    response = getattr(exc, "response", None)
    status = getattr(response, "status_code", None)
    if status != _WORKER_RESOURCE_LIMIT_STATUS:
        return False
    parts = [str(exc or "")]
    if response is not None:
        parts.append(_response_body_text(response))
    return _has_worker_resource_limit_marker(" ".join(parts))


def _is_strong_write_budget_response(response: httpx.Response) -> bool:
    if response.status_code not in _WRITE_BUDGET_STATUSES:
        return False
    return _has_budget_marker(_response_body_text(response), _STRONG_WRITE_BUDGET_MARKERS)


def _is_write_budget_error(exc: httpx.HTTPStatusError) -> bool:
    """Return True for D1 daily write-budget errors.

    Bare ``exceeded`` (or a bare ``quota``) is not enough: the message or
    response body must mention a concrete write-budget marker such as
    ``rows_written``, ``d1``, ``write limit``, ``write quota``,
    ``daily limit``, ``quota exceeded``, or ``too many writes``.
    """

    response = getattr(exc, "response", None)
    parts = [str(exc or "")]
    if response is not None:
        parts.append(_response_body_text(response))
    return _has_budget_marker(" ".join(parts), _WRITE_BUDGET_MARKERS)


def _finalize_run_summary(
    run_summary: dict[str, Any] | None,
    result: SyncResult,
) -> dict[str, Any] | None:
    if run_summary is None:
        return None
    summary = dict(run_summary)
    if "finished_at" in summary:
        summary["finished_at"] = (
            utcnow().replace(microsecond=0).isoformat().replace("+00:00", "Z")
        )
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
    succeeded_sources: Iterable[str] | None = None,
    failed_sources: Iterable[str] | None = None,
    not_modified_sources: Iterable[str] | None = None,
    expiry_sources: Iterable[str] | None = None,
    source_stats: Sequence[dict[str, Any]] = (),
    run_summary: dict[str, Any] | None = None,
    max_rows_written: int | None = None,
    prune_days: int | None = DEFAULT_PRUNE_DAYS,
    r2_uploader: R2Uploader | None = None,
    max_sync_seconds: float | None = None,
    max_updates: int | None = None,
    facet_snapshot: dict[str, Any] | None = None,
) -> SyncResult:
    """Diff local jobs against remote state and push chunked batches."""

    sync_start = time.monotonic()
    moment = now or utcnow()
    if state is None:
        state = await fetch_state(client, base_url=base_url, secret=secret)
        log_progress(f"state fetched: jobs={len(state.jobs)}")
    source_list = list(sources) if sources is not None else None
    # When callers do not pass explicit succeeded/failed source lists, derive
    # blocked sources from the per-board statuses in ``source_stats`` (the
    # current run's board outcomes) so a failed/304 board blocks expiry for
    # its whole source.
    effective_failed_sources = failed_sources
    effective_not_modified_sources = not_modified_sources
    if effective_failed_sources is None or effective_not_modified_sources is None:
        derived_failed: set[str] = set()
        derived_not_modified: set[str] = set()
        saw_status = False
        for entry in source_stats:
            if not isinstance(entry, dict):
                continue
            entry_status = entry.get("last_status") or entry.get("status")
            if entry_status is None:
                continue
            saw_status = True
            entry_source = _normalize_source_name(
                entry.get("key") or entry.get("adapter")
            )
            if entry_source is None:
                continue
            if entry_status == "error":
                derived_failed.add(entry_source)
            elif entry_status == "not_modified":
                derived_not_modified.add(entry_source)
        if saw_status:
            if effective_failed_sources is None:
                effective_failed_sources = derived_failed
            if effective_not_modified_sources is None:
                effective_not_modified_sources = derived_not_modified
    delta = compute_delta(
        local_jobs,
        state,
        now=moment,
        expire_days=expire_days,
        sources=source_list,
        shard=shard,
        succeeded_sources=succeeded_sources,
        failed_sources=effective_failed_sources,
        not_modified_sources=effective_not_modified_sources,
        expiry_sources=expiry_sources,
        max_updates=max_updates,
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
        payload_facet_snapshot: dict[str, Any] | None = None,
    ) -> None:
        payload = build_payload(
            jobs,
            expired_ids,
            source=source_arg,
            shard=shard,
            source_stats=stats_chunk,
            prune_before=batch_prune_before,
            run=run,
            facet_snapshot=payload_facet_snapshot,
        )
        if dry_run:
            result.payloads.append(payload)
            return
        try:
            response_data = await post_ingest(
                client, base_url=base_url, secret=secret, payload=payload
            )
        except httpx.HTTPStatusError as exc:
            # Quota errors must trip the write budget immediately; bisecting
            # them would only burn the remaining budget on smaller retries.
            if _is_write_budget_error(exc):
                raise
            status = exc.response.status_code if exc.response is not None else 0
            if _is_worker_resource_limit_error(exc):
                if len(jobs) > BISECT_MIN_JOBS:
                    log_progress(
                        f"worker resource limit (Error 1102) on batch of {len(jobs)}; "
                        "bisecting batch"
                    )
                    middle = len(jobs) // 2
                    await deliver(jobs[:middle], expired_ids, [], None, None, None)
                    await deliver(
                        jobs[middle:],
                        [],
                        stats_chunk,
                        run,
                        batch_prune_before,
                        payload_facet_snapshot,
                    )
                    return
                log_progress(
                    f"worker resource limit (Error 1102) on small batch of {len(jobs)}; "
                    "failing fast without retry"
                )
                raise
            if (status == 413 or status >= 500) and len(jobs) > BISECT_MIN_JOBS:
                middle = len(jobs) // 2
                await deliver(jobs[:middle], expired_ids, [], None, None, None)
                await deliver(
                    jobs[middle:],
                    [],
                    stats_chunk,
                    run,
                    batch_prune_before,
                    payload_facet_snapshot,
                )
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
                facet_snapshot if is_last else None,
            )
        return result

    expire_chunks = [
        list(delta.expired[start : start + EXPIRE_CHUNK_SIZE])
        for start in range(0, len(delta.expired), EXPIRE_CHUNK_SIZE)
    ]
    batches = list(chunked(delta.changed, chunk_size)) or [[]]
    work_batches = list(batches)
    while len(work_batches) < len(expire_chunks):
        work_batches.append([])
    last_index = len(work_batches) - 1
    sent_jobs_count = 0
    next_expire_index = 0
    expired_sent = False

    def _remaining_budget_tiny(batch_len: int) -> bool:
        if dry_run or max_rows_written is None or batch_len <= 0:
            return False
        remaining_budget = max_rows_written - result.rows_written
        if remaining_budget <= 0:
            return True
        estimated = batch_len * CONSERVATIVE_ROWS_PER_JOB
        return remaining_budget < estimated

    if not dry_run and max_rows_written is not None and max_rows_written <= 0 and delta.changed:
        result.budget_exhausted = True
        result.deferred_jobs = len(delta.changed)
    else:
        for index, batch in enumerate(work_batches):
            expired_for_batch = (
                list(expire_chunks[index]) if index < len(expire_chunks) else []
            )
            # Stop before doing any work (including R2 uploads) when the
            # remaining row-write budget cannot cover this batch.
            if batch and _remaining_budget_tiny(len(batch)):
                remaining = sum(len(item) for item in work_batches[index:])
                result.budget_exhausted = True
                result.deferred_jobs = remaining
                log_progress(
                    f"write budget exhausted before batch: rows_written={result.rows_written} "
                    f"max={max_rows_written} deferred={remaining}"
                )
                break
            if r2_uploader is not None and r2_uploader.enabled and not dry_run and batch:
                batch = await r2_uploader.upload_jobs(client, batch)
            is_last = index == last_index
            attach_final = is_last and len(stats_chunks) <= 1
            batch_stats = stats_chunks[0] if is_last and stats_chunks else []
            run = run_summary if attach_final else None
            batch_prune = prune_before if attach_final else None
            batch_facet = facet_snapshot if attach_final else None
            try:
                await deliver(
                    batch, expired_for_batch, batch_stats, run, batch_prune, batch_facet
                )
            except httpx.HTTPStatusError as exc:
                if not _is_write_budget_error(exc):
                    raise
                remaining = sum(len(item) for item in work_batches[index:])
                result.budget_exhausted = True
                result.deferred_jobs = remaining
                log_progress(
                    f"write budget exhausted: rows_written={result.rows_written} "
                    f"deferred={remaining}"
                )
                break
            # Only mark expiry as sent after deliver() has succeeded; a
            # failed batch leaves its expire chunk pending for the final
            # budget flush below.
            if expired_for_batch and index == next_expire_index:
                next_expire_index += 1
                if next_expire_index >= len(expire_chunks):
                    expired_sent = True
            if not dry_run:
                sent_jobs_count += len(batch)
            remaining = sum(len(item) for item in work_batches[index + 1 :])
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
        # ``expired_sent`` is only set after a successful delivery, so any
        # chunk at/after ``next_expire_index`` is still pending. When every
        # chunk was sent, next_expire_index == len(expire_chunks).
        pending_chunks = [] if expired_sent else expire_chunks[next_expire_index:]
        flush_steps: list[tuple[list[str], list[dict[str, Any]]]] = []
        for chunk_index, chunk_ids in enumerate(pending_chunks):
            step_stats = (
                list(stats_chunks[chunk_index]) if chunk_index < len(stats_chunks) else []
            )
            flush_steps.append((list(chunk_ids), step_stats))
        for stats_chunk in stats_chunks[len(pending_chunks) :]:
            flush_steps.append(([], list(stats_chunk)))
        if not flush_steps and (final_run is not None or prune_before is not None):
            flush_steps = [([], [])]
        last_step = len(flush_steps) - 1
        for step_index, (chunk_ids, step_stats) in enumerate(flush_steps):
            is_last = step_index == last_step
            await deliver(
                [],
                chunk_ids,
                step_stats,
                final_run if is_last else None,
                prune_before if is_last else None,
                facet_snapshot if is_last else None,
            )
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
            facet_snapshot if is_last else None,
        )
    return result
