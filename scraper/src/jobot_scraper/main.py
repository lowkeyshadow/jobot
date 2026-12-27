"""CLI entrypoint for the Jobot scraper and delta sync."""

from __future__ import annotations

import argparse
import asyncio
import json
import os
import sys
import time
from collections.abc import Sequence
from dataclasses import dataclass, field
from datetime import datetime
from pathlib import Path
from typing import Any

import httpx

from .adapters import (
    AshbyAdapter,
    FeedAdapter,
    FetchResult,
    GreenhouseAdapter,
    HackerNewsHiringAdapter,
    JapanDevAdapter,
    LeverAdapter,
    RecruiteeAdapter,
    RipplingAdapter,
    SmartRecruitersAdapter,
    Web3CareerAdapter,
    WorkableAdapter,
    YCombinatorAdapter,
)
from .dedupe import dedupe_jobs
from .diff_sync import (
    DEFAULT_CHUNK_SIZE,
    DEFAULT_EXPIRE_DAYS,
    IngestState,
    compute_delta,
    fetch_state,
    log_progress,
    run_sync,
)
from .enrich import enrich_jobs
from .http import HttpClient, load_cache_file, save_cache_file
from .models import NormalizedJob, utcnow
from .notify import NotifySettings, filter_jobs, notify
from .r2 import R2Uploader

DEFAULT_BASE_URL = "http://127.0.0.1:8787"
DEFAULT_CACHE = Path(__file__).resolve().parents[2] / ".cache" / "etags.json"
DEFAULT_SOURCES = Path(__file__).resolve().parents[2] / "sources.json"


def _source_active_count(status: dict[str, Any], state: IngestState) -> int:
    """Active count for one board status.

    A 304 (``not_modified``) board reports ``count == 0`` and the remote
    state only knows jobs by adapter-level ``source``, not by board key.
    Never inflate a single board's count to the whole adapter-prefix total;
    report only an explicitly supplied count.
    """

    explicit = status.get("active_count")
    if explicit is not None:
        try:
            return max(0, int(explicit))
        except (TypeError, ValueError):
            pass
    try:
        return max(0, int(status.get("count") or 0))
    except (TypeError, ValueError):
        return 0


def _source_name_for_key(key: Any) -> str:
    """Map a board key to the adapter-level ``source`` used for expiry."""

    text = str(key or "")
    if text.lower().startswith("feed:"):
        # Feed boards are keyed feed:<kind> but jobs carry source=<kind>.
        return text.split(":", 1)[1].split(":", 1)[0]
    return text.split(":", 1)[0]


def _expiry_source_summary(
    statuses: Sequence[dict[str, Any]],
) -> tuple[list[str], list[str], list[str]]:
    """Return (eligible, failed, not_modified) adapter-level source names.

    A source is eligible for expiry only when every board belonging to it
    succeeded with status ``ok``; any failed or 304 board for that source
    blocks expiry for the whole source.
    """

    grouped: dict[str, list[dict[str, Any]]] = {}
    for status in statuses:
        source = _source_name_for_key(status.get("key"))
        if not source:
            continue
        grouped.setdefault(source, []).append(status)

    eligible: list[str] = []
    failed: list[str] = []
    not_modified: list[str] = []
    for source in sorted(grouped):
        rows = grouped[source]
        has_error = any(row.get("status") == "error" for row in rows)
        has_not_modified = any(
            row.get("status") == "not_modified" or row.get("not_modified") for row in rows
        )
        all_ok = bool(rows) and all(
            row.get("status") == "ok" and not row.get("not_modified") for row in rows
        )
        if has_error:
            failed.append(source)
        if has_not_modified:
            not_modified.append(source)
        if all_ok and not has_error and not has_not_modified:
            eligible.append(source)
    return eligible, failed, not_modified


def _expiry_eligible_sources(statuses: Sequence[dict[str, Any]]) -> list[str]:
    eligible, _failed, _not_modified = _expiry_source_summary(statuses)
    return eligible


expiry_eligible_sources = _expiry_eligible_sources


def build_run_telemetry_notes(
    statuses: Sequence[dict[str, Any]],
    duplicate_count: int,
    *,
    budget_exhausted: bool = False,
    deferred_jobs: int = 0,
) -> str:
    successful = sum(1 for status in statuses if status.get("status") == "ok")
    not_modified = sum(1 for status in statuses if status.get("status") == "not_modified")
    failed = [status for status in statuses if status.get("status") == "error"]
    details = [
        {
            "key": str(status.get("key") or "unknown")[:128],
            "adapter": str(status.get("key") or "unknown").split(":", 1)[0][:64],
            "error": str(status.get("error") or "")[:2000],
        }
        for status in failed[:25]
    ]
    payload = {
        "successful_sources": successful,
        "not_modified_sources": not_modified,
        "failed_sources": len(failed),
        "total_sources": len(statuses),
        "duplicate_count": duplicate_count,
        "failed_source_details": details,
        "failed_source_details_truncated": len(failed) > 25,
        "budget_exhausted": budget_exhausted,
        "deferred_jobs": deferred_jobs,
    }
    return json.dumps(payload, separators=(",", ":"), sort_keys=True)


_build_run_telemetry_notes = build_run_telemetry_notes


def _facet_value_counts(values: Sequence[str]) -> list[dict[str, Any]]:
    counts: dict[str, int] = {}
    for value in values:
        counts[value] = counts.get(value, 0) + 1
    return [
        {"value": value, "count": count}
        for value, count in sorted(counts.items(), key=lambda entry: (-entry[1], entry[0]))
    ]


def compute_facet_snapshot(jobs: Sequence[NormalizedJob]) -> dict[str, Any]:
    """Compute the exact JobFacets shape consumed by web/app/db/queries.ts."""

    active = [job for job in jobs if job.is_active is True]
    tag_counts: dict[str, int] = {}
    for job in active:
        for tag in job.tags:
            normalized = str(tag).strip().lower()
            if normalized:
                tag_counts[normalized] = tag_counts.get(normalized, 0) + 1
    sorted_tags = sorted(tag_counts.items(), key=lambda entry: (-entry[1], entry[0]))
    top_tags = [tag for tag, _count in sorted_tags[:100]]
    top_tag_counts = {tag: count for tag, count in sorted_tags[:1000]}
    return {
        "totalActive": len(active),
        "workModes": _facet_value_counts([str(job.work_mode) for job in active]),
        "roleCategories": _facet_value_counts(
            [str(job.role_category) for job in active]
        ),
        "regions": _facet_value_counts([str(job.region) for job in active]),
        "experienceLevels": _facet_value_counts(
            [str(job.experience_level) for job in active]
        ),
        "sources": _facet_value_counts([str(job.source) for job in active]),
        "topTags": top_tags,
        "tagCounts": top_tag_counts,
    }


def resolve_base_url() -> str:
    return (os.environ.get("JOBOT_BASE_URL") or "").strip() or DEFAULT_BASE_URL


def resolve_max_rows_written(cli_value: int | None = None) -> int | None:
    """Resolve D1 write budget from CLI flag or ``JOBOT_MAX_ROWS_WRITTEN`` env var."""

    if cli_value is not None:
        if cli_value < 0:
            raise ValueError("--max-rows-written must be non-negative")
        return cli_value
    raw = (os.environ.get("JOBOT_MAX_ROWS_WRITTEN") or "").strip()
    if not raw:
        return None
    try:
        parsed = int(raw)
    except ValueError as exc:
        raise ValueError(
            f"invalid JOBOT_MAX_ROWS_WRITTEN={raw!r}; expected an integer"
        ) from exc
    if parsed < 0:
        raise ValueError("JOBOT_MAX_ROWS_WRITTEN must be non-negative")
    return parsed


@dataclass
class RunStats:
    dry_run: bool = False
    adapter_count: int = 0
    fetched_count: int = 0
    unique_count: int = 0
    inserted: int = 0
    updated: int = 0
    expired: int = 0
    batches: int = 0
    rows_written: int = 0
    jobs_pruned: int = 0
    budget_exhausted: bool = False
    deferred_jobs: int = 0
    adapters: list[dict[str, Any]] = field(default_factory=list)
    notify: dict[str, Any] = field(default_factory=dict)
    errors: list[str] = field(default_factory=list)

    def to_dict(self) -> dict[str, Any]:
        return {
            "dry_run": self.dry_run,
            "adapter_count": self.adapter_count,
            "fetched_count": self.fetched_count,
            "unique_count": self.unique_count,
            "inserted": self.inserted,
            "updated": self.updated,
            "expired": self.expired,
            "batches": self.batches,
            "rows_written": self.rows_written,
            "jobs_pruned": self.jobs_pruned,
            "budget_exhausted": self.budget_exhausted,
            "deferred_jobs": self.deferred_jobs,
            "adapters": self.adapters,
            "notify": self.notify,
            "errors": self.errors,
        }


def parse_shard(spec: str | None) -> tuple[int, int] | None:
    """Parse a 1-indexed ``i/N`` shard specification."""

    if not spec:
        return None
    try:
        left, right = spec.split("/", 1)
        index = int(left)
        total = int(right)
    except (ValueError, AttributeError) as exc:
        raise ValueError(f"invalid shard {spec!r}; expected i/N") from exc
    if total <= 0 or index <= 0 or index > total:
        raise ValueError(f"invalid shard {spec!r}; expected 1 <= i <= N")
    return index, total


DISCOVERED_KEYS = (
    "greenhouse",
    "lever",
    "ashby",
    "smartrecruiters",
    "workable",
    "rippling",
    "recruitee",
)


def _entry_token(entry: Any) -> str:
    if isinstance(entry, str):
        return entry.strip()
    if isinstance(entry, dict):
        return str(entry.get("token") or "").strip()
    return ""


def _merge_discovered(
    config: dict[str, Any], discovered: dict[str, Any]
) -> dict[str, Any]:
    for adapter in DISCOVERED_KEYS:
        extra = discovered.get(adapter)
        if not isinstance(extra, list) or not extra:
            continue
        existing = config.get(adapter)
        if not isinstance(existing, list):
            existing = []
            config[adapter] = existing
        seen = {
            token.lower()
            for token in (_entry_token(entry) for entry in existing)
            if token
        }
        for entry in extra:
            token = _entry_token(entry)
            if not token or token.lower() in seen:
                continue
            seen.add(token.lower())
            existing.append(dict(entry) if isinstance(entry, dict) else {"token": entry})
    return config


def load_sources(
    path: str | os.PathLike[str] | None = None,
    discovered_path: str | os.PathLike[str] | None = None,
) -> dict[str, Any]:
    source_path = Path(path) if path else DEFAULT_SOURCES
    with source_path.open(encoding="utf-8") as handle:
        data = json.load(handle)
    if not isinstance(data, dict):
        raise ValueError("sources.json must contain a JSON object")
    sibling = (
        Path(discovered_path)
        if discovered_path
        else source_path.with_name("discovered_sources.json")
    )
    if sibling.exists():
        try:
            with sibling.open(encoding="utf-8") as handle:
                discovered = json.load(handle)
        except (OSError, json.JSONDecodeError) as exc:
            message = f"corrupt discovered_sources.json at {sibling}: {exc}"
            log_progress(message)
            raise ValueError(message) from exc
        if not isinstance(discovered, dict):
            message = (
                f"corrupt discovered_sources.json at {sibling}: "
                "expected a JSON object"
            )
            log_progress(message)
            raise ValueError(message)
        _merge_discovered(data, discovered)
    return data


def build_adapters(
    config: dict[str, Any],
    *,
    sources: Sequence[str] | None = None,
    shard: str | None = None,
) -> list[Any]:
    adapters: list[Any] = []
    known_tokens: dict[str, set[str]] = {}
    for adapter_name in (
        "greenhouse",
        "lever",
        "ashby",
        "workable",
        "rippling",
        "recruitee",
    ):
        tokens = known_tokens.setdefault(adapter_name, set())
        for entry in config.get(adapter_name, []) or []:
            token = _entry_token(entry)
            if token:
                tokens.add(token.lower())

    factories = {
        "greenhouse": GreenhouseAdapter,
        "lever": LeverAdapter,
        "workable": WorkableAdapter,
        "rippling": RipplingAdapter,
        "recruitee": RecruiteeAdapter,
        "ashby": AshbyAdapter,
        "smartrecruiters": SmartRecruitersAdapter,
        "hn": HackerNewsHiringAdapter,
        "yc": YCombinatorAdapter,
        "japandev": JapanDevAdapter,
        "web3career": Web3CareerAdapter,
    }
    for adapter_name, factory in factories.items():
        for entry in config.get(adapter_name, []) or []:
            if isinstance(entry, str):
                entry = {"token": entry}
            token = entry.get("token")
            if not token:
                continue
            if adapter_name in {"hn", "yc"}:
                adapters.append(
                    factory(token, entry.get("label"), known_tokens=known_tokens)
                )
            else:
                adapters.append(factory(token, entry.get("label")))
    for entry in config.get("feeds", []) or []:
        if isinstance(entry, str):
            continue
        key = entry.get("key") or f"feed:{entry.get('kind')}"
        adapters.append(
            FeedAdapter(
                key=key,
                kind=entry.get("kind", ""),
                url=entry.get("url", ""),
                label=entry.get("label") or key,
            )
        )

    if sources:
        tokens = {token.strip().lower() for token in sources if token.strip()}
        adapters = [adapter for adapter in adapters if _matches_source(adapter, tokens)]

    shard_spec = parse_shard(shard)
    if shard_spec:
        index, total = shard_spec
        adapters = adapters[index - 1 :: total]
    return adapters


def _matches_source(adapter: Any, tokens: set[str]) -> bool:
    candidates = {adapter.key.lower(), adapter.adapter.lower()}
    if ":" in adapter.key:
        candidates.add(adapter.key.split(":", 1)[1].lower())
    if isinstance(adapter, FeedAdapter):
        candidates.add(adapter.kind.lower())
    return bool(candidates & tokens)


def _flatten_sources(values: Sequence[str] | None) -> list[str]:
    if not values:
        return []
    flattened: list[str] = []
    for value in values:
        flattened.extend(part.strip() for part in value.split(",") if part.strip())
    return flattened


def collect_jobs(
    results: Sequence[FetchResult | BaseException],
    *,
    limit: int = 0,
) -> tuple[list[NormalizedJob], list[dict[str, Any]], list[str]]:
    by_id: dict[str, NormalizedJob] = {}
    statuses: list[dict[str, Any]] = []
    errors: list[str] = []
    for result in results:
        if isinstance(result, BaseException):
            message = str(result) or type(result).__name__
            errors.append(message)
            key = (
                getattr(result, "key", None)
                or getattr(result, "adapter_key", None)
                or "unknown"
            )
            statuses.append({"key": str(key), "status": "error", "error": message})
            continue
        statuses.append(
            {
                "key": result.key,
                "status": result.status,
                "count": result.count,
                "not_modified": result.not_modified,
                "error": result.error,
            }
        )
        if result.error:
            errors.append(f"{result.key}: {result.error}")
        for job in result.jobs:
            by_id.setdefault(job.id, job)
    jobs = dedupe_jobs(list(by_id.values()))
    if limit and limit > 0:
        jobs = jobs[:limit]
    return jobs, statuses, errors


def _adapter_fetch_timeout(adapter: Any) -> float:
    adapter_name = getattr(adapter, "adapter", "")
    if adapter_name in {"yc", "hn"}:
        return 60.0
    return 25.0


async def _fetch_one(
    adapter: Any,
    client: Any = None,
    *,
    cache: dict[str, dict[str, Any]] | None = None,
    now: datetime | None = None,
    semaphore: asyncio.Semaphore | None = None,
    timeout: float | None = None,
) -> FetchResult:
    """Fetch one adapter, converting any failure to a keyed error result."""

    key = (
        getattr(adapter, "key", None)
        or getattr(adapter, "adapter", None)
        or type(adapter).__name__
    )
    timeout_value = timeout if timeout is not None else _adapter_fetch_timeout(adapter)
    if client is None:
        async with HttpClient(max_retries=1) as owned_client:
            return await _fetch_one(
                adapter,
                owned_client,
                cache=cache,
                now=now,
                semaphore=semaphore,
                timeout=timeout_value,
            )

    async def _run() -> Any:
        if semaphore is None:
            return await asyncio.wait_for(
                adapter.fetch(client, cache=cache, now=now),
                timeout=timeout_value,
            )
        async with semaphore:
            return await asyncio.wait_for(
                adapter.fetch(client, cache=cache, now=now),
                timeout=timeout_value,
            )

    try:
        result = await _run()
    except TimeoutError as exc:
        detail = str(exc)
        message = (
            f"timeout after {timeout_value:g}s: {detail}"
            if detail
            else f"timeout after {timeout_value:g}s"
        )
        return FetchResult(key=str(key), status="error", error=message)
    except Exception as exc:  # noqa: BLE001 - surfaced as a per-board status
        return FetchResult(
            key=str(key),
            status="error",
            error=str(exc) or type(exc).__name__,
        )
    if isinstance(result, FetchResult) and not result.key:
        result.key = str(key)
    return result


async def _fetch_all(
    adapters: Sequence[Any],
    *,
    cache: dict[str, dict[str, Any]],
    now: datetime,
    concurrency: int,
) -> list[FetchResult | BaseException]:
    outer_semaphore = asyncio.Semaphore(max(1, concurrency))
    async with HttpClient(
        concurrency=max(concurrency * 2, 32), max_retries=1
    ) as client:
        return await asyncio.gather(
            *(
                _fetch_one(
                    adapter, client, cache=cache, now=now, semaphore=outer_semaphore
                )
                for adapter in adapters
            ),
            return_exceptions=True,
        )


async def run(args: argparse.Namespace) -> RunStats:
    start_time = time.monotonic()
    now = utcnow()
    config = load_sources(args.sources_file)
    sources = _flatten_sources(args.source)
    adapters = build_adapters(config, sources=sources, shard=args.shard)

    cache_path = Path(args.cache_file) if args.cache_file else Path(
        os.environ.get("JOBOT_ETAG_CACHE", str(DEFAULT_CACHE))
    )
    cache = load_cache_file(str(cache_path))
    fetch_start = time.monotonic()
    results = await _fetch_all(
        adapters, cache=cache, now=now, concurrency=args.concurrency
    )

    jobs, statuses, errors = collect_jobs(results, limit=args.limit)
    duplicate_count = int(getattr(jobs, "duplicate_count", 0))
    log_progress(
        f"fetch complete: adapters={len(adapters)} jobs={len(jobs)} "
        f"elapsed={time.monotonic() - fetch_start:.2f}s"
    )
    if not getattr(args, "no_enrich", False) and jobs:
        enrich_start = time.monotonic()
        max_ats = max(0, int(getattr(args, "enrich_max_ats", 350)))
        max_jsonld = max(0, int(getattr(args, "enrich_max_jsonld", 60)))
        if max_ats > 0 or max_jsonld > 0:
            async with HttpClient(
                concurrency=min(max(args.concurrency, 1), 12), max_retries=0
            ) as enrich_client:
                jobs, enrich_stats = await enrich_jobs(
                    jobs,
                    enrich_client,
                    max_ats=max_ats,
                    max_jsonld=max_jsonld,
                    concurrency=min(max(args.concurrency, 1), 12),
                )
            log_progress(
                f"enrich complete: attempted={enrich_stats['attempted']} "
                f"enriched={enrich_stats['enriched']} "
                f"ats={enrich_stats['ats_enriched']} "
                f"jsonld={enrich_stats['jsonld_enriched']} "
                f"blocked={enrich_stats['skipped_blocked']} "
                f"elapsed={time.monotonic() - enrich_start:.2f}s"
            )
    stats = RunStats(
        dry_run=args.dry_run,
        adapter_count=len(adapters),
        fetched_count=sum(status.get("count", 0) for status in statuses),
        unique_count=len(jobs),
        adapters=statuses,
        errors=errors,
    )

    base_url = resolve_base_url()
    max_rows_written = resolve_max_rows_written(args.max_rows_written)
    r2_uploader = R2Uploader.from_env(concurrency=min(max(args.concurrency, 1), 24))
    secret = os.environ.get("INGEST_SECRET", "")
    if not args.dry_run and not secret:
        raise RuntimeError("INGEST_SECRET is required unless --dry-run is set")

    timeout = httpx.Timeout(30.0)
    async with httpx.AsyncClient(
        timeout=timeout,
        follow_redirects=True,
        limits=httpx.Limits(max_connections=64, max_keepalive_connections=32),
    ) as client:
        state = IngestState()
        if not args.dry_run:
            state = await fetch_state(client, base_url=base_url, secret=secret)
            log_progress(f"state fetched: jobs={len(state.jobs)}")
        # Only sources whose every board succeeded may expire remote jobs;
        # a failed or 304 board anywhere in the source blocks its expiry.
        eligible_sources, failed_sources, not_modified_sources = _expiry_source_summary(
            statuses
        )
        max_updates_arg = int(getattr(args, "max_updates", 0) or 0)
        max_updates = max_updates_arg if max_updates_arg > 0 else None
        facet_snapshot = (
            compute_facet_snapshot(jobs)
            if not args.shard and not args.source and len(jobs) > 0
            else None
        )
        delta = compute_delta(
            jobs,
            state,
            now=now,
            expire_days=args.expire_days,
            sources=eligible_sources,
            shard=args.shard,
            succeeded_sources=eligible_sources,
            failed_sources=failed_sources,
            not_modified_sources=not_modified_sources,
            max_updates=max_updates,
        )
        iso_now = now.replace(microsecond=0).isoformat().replace("+00:00", "Z")
        source_stats_payload = [
            {
                "key": status["key"][:128],
                "adapter": str(status["key"]).split(":", 1)[0][:64],
                "label": status["key"][:256],
                "enabled": True,
                "last_run_at": iso_now,
                "last_status": (
                    status["status"]
                    if status.get("status") in {"ok", "not_modified", "error", "pending"}
                    else "ok"
                ),
                "last_error": (str(status["error"])[:2000] if status.get("error") else None),
                "active_count": _source_active_count(status, state),
            }
            for status in statuses
            if status.get("key")
        ]
        run_summary_payload = {
            "started_at": iso_now,
            "finished_at": utcnow().replace(microsecond=0).isoformat().replace("+00:00", "Z"),
            "status": "partial" if errors else "ok",
            "fetched_count": stats.fetched_count,
            "inserted_count": len(delta.new),
            "updated_count": len(delta.updated),
            "expired_count": len(delta.expired),
            "duration_ms": int((time.monotonic() - start_time) * 1000),
            "notes": build_run_telemetry_notes(statuses, duplicate_count),
        }
        sync = await run_sync(
            client,
            base_url=base_url,
            secret=secret,
            local_jobs=jobs,
            state=state,
            now=now,
            expire_days=args.expire_days,
            chunk_size=args.chunk_size,
            dry_run=args.dry_run,
            sources=eligible_sources,
            shard=args.shard,
            succeeded_sources=eligible_sources,
            failed_sources=failed_sources,
            not_modified_sources=not_modified_sources,
            source_stats=source_stats_payload,
            run_summary=run_summary_payload,
            max_rows_written=max_rows_written,
            max_sync_seconds=args.max_sync_seconds,
            r2_uploader=r2_uploader,
            max_updates=max_updates,
            facet_snapshot=facet_snapshot,
        )
        if not args.dry_run:
            save_cache_file(str(cache_path), cache)
        stats.inserted = sync.inserted
        stats.updated = sync.updated
        stats.expired = sync.expired
        stats.batches = sync.batches
        stats.rows_written = sync.rows_written
        stats.jobs_pruned = sync.jobs_pruned
        stats.budget_exhausted = sync.budget_exhausted
        stats.deferred_jobs = sync.deferred_jobs

        if args.notify:
            settings = NotifySettings.from_env()
            selected = filter_jobs(
                delta.new,
                tags=_split_env(args.notify_tags, "JOBOT_NOTIFY_TAGS"),
                roles=_split_env(args.notify_roles, "JOBOT_NOTIFY_ROLES"),
                modes=_split_env(args.notify_modes, "JOBOT_NOTIFY_MODES"),
            )
            outcome = await notify(client, selected, settings, limit=args.notify_limit)
            stats.notify = outcome.to_dict()
    return stats


def _split_env(values: Sequence[str] | None, env_name: str) -> list[str]:
    raw = list(values or [])
    if not raw:
        raw = [os.environ.get(env_name, "")]
    return _flatten_sources(raw)


def parse_args(argv: Sequence[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Jobot ATS scraper + delta sync")
    parser.add_argument("--dry-run", action="store_true", help="Diff only; do not POST ingest")
    parser.add_argument("--shard", help="Process only shard i/N (1-indexed), e.g. 1/4")
    parser.add_argument(
        "--source",
        action="append",
        help="Only run matching source/key (repeatable, comma-separated)",
    )
    parser.add_argument("--limit", type=int, default=0, help="Max jobs to keep (0 = all)")
    parser.add_argument("--notify", action="store_true", help="Send digest for new jobs")
    parser.add_argument("--notify-limit", type=int, default=10, help="Max jobs in digest")
    parser.add_argument("--notify-tags", action="append", help="Filter digest by tags")
    parser.add_argument("--notify-roles", action="append", help="Filter digest by role category")
    parser.add_argument("--notify-modes", action="append", help="Filter digest by work mode")
    parser.add_argument("--sources-file", help="Path to sources.json")
    parser.add_argument("--cache-file", help="Path to ETag cache JSON")
    parser.add_argument("--concurrency", type=int, default=8, help="Max concurrent requests")
    parser.add_argument("--expire-days", type=int, default=DEFAULT_EXPIRE_DAYS)
    parser.add_argument("--chunk-size", type=int, default=DEFAULT_CHUNK_SIZE)
    parser.add_argument(
        "--max-rows-written",
        type=int,
        default=None,
        help="Max cumulative D1 rows_written before deferring remaining job batches",
    )
    parser.add_argument(
        "--max-sync-seconds",
        type=float,
        default=None,
        help="Max wall-clock seconds for the delta sync phase before deferring remaining jobs",
    )
    parser.add_argument(
        "--max-updates",
        type=int,
        default=0,
        help="Max updated jobs to sync per run (0 = unlimited); extra updates are deferred",
    )
    parser.add_argument(
        "--no-enrich",
        action="store_true",
        help="Skip ATS/JSON-LD description enrichment for sparse postings",
    )
    parser.add_argument(
        "--enrich-max-ats",
        type=int,
        default=350,
        help="Max sparse postings enriched via public ATS APIs per run",
    )
    parser.add_argument(
        "--enrich-max-jsonld",
        type=int,
        default=60,
        help="Max sparse postings enriched via JSON-LD JobPosting fallback per run",
    )
    return parser.parse_args(argv)


def main(argv: Sequence[str] | None = None) -> int:
    args = parse_args(argv)
    try:
        stats = asyncio.run(run(args))
    except (RuntimeError, ValueError, httpx.HTTPError) as exc:
        print(json.dumps({"status": "error", "error": str(exc)}), file=sys.stderr)
        return 1
    print(json.dumps({"status": "ok", **stats.to_dict()}, sort_keys=True))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
