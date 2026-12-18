"""Cross-source deduplication by canonical key."""

from __future__ import annotations

import json
from collections.abc import Sequence
from typing import Any

from . import taxonomy
from .models import NormalizedJob


def _source_reliability(job: NormalizedJob) -> int:
    data: Any = {}
    if job.intelligence_json:
        try:
            data = json.loads(job.intelligence_json)
        except json.JSONDecodeError:
            data = {}
    if isinstance(data, dict):
        value = data.get("sourceReliability")
        if isinstance(value, int) and not isinstance(value, bool):
            return value
    return taxonomy.source_reliability(job.source)


def _rank(job: NormalizedJob) -> tuple[int, int, int, str]:
    return (
        _source_reliability(job),
        job.quality_score,
        len(job.description_html),
        job.posted_at,
    )


def _merge_duplicate_sources(job: NormalizedJob, sources: list[str]) -> NormalizedJob:
    data: Any = {}
    if job.intelligence_json:
        try:
            data = json.loads(job.intelligence_json)
        except json.JSONDecodeError:
            data = {}
    if not isinstance(data, dict):
        data = {}
    data["dupSources"] = sorted({str(source) for source in sources if source})
    updated = json.dumps(data, separators=(",", ":"))
    return job.model_copy(update={"intelligence_json": updated})


class DedupeResult(list[NormalizedJob]):
    """Deduplicated job list that also exposes ``duplicate_count``."""

    duplicate_count: int

    def __init__(self, items: list[NormalizedJob], duplicate_count: int = 0) -> None:
        super().__init__(items)
        self.duplicate_count = duplicate_count


def dedupe_jobs(jobs: Sequence[NormalizedJob]) -> DedupeResult:
    """Collapse jobs sharing a non-empty canonical_key, keeping the best-ranked."""

    groups: dict[str, list[NormalizedJob]] = {}
    for job in jobs:
        key = job.canonical_key
        if not key:
            continue
        groups.setdefault(key, []).append(job)
    winners: dict[str, NormalizedJob] = {}
    duplicate_count = 0
    for key, members in groups.items():
        if len(members) > 1:
            duplicate_count += len(members) - 1
            winners[key] = max(members, key=_rank)
    result: list[NormalizedJob] = []
    seen: set[str] = set()
    for job in jobs:
        key = job.canonical_key
        if key:
            if key in seen:
                continue
            seen.add(key)
            if key in winners:
                job = _merge_duplicate_sources(
                    job, [member.source for member in groups[key]]
                )
        result.append(job)
    return DedupeResult(result, duplicate_count)
