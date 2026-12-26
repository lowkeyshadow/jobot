"""Cross-source deduplication by canonical key."""

from __future__ import annotations

import difflib
import json
import re
from collections.abc import Sequence
from typing import Any

from . import taxonomy
from .models import (
    NormalizedJob,
    _bucket_token,
    _normalize_company_name,
    _strip_title_location_suffixes,
    canonicalize_url,
)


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


def _merge_duplicate_sources(
    job: NormalizedJob,
    sources: list[str],
    confidence: float = 1.0,
) -> NormalizedJob:
    data: Any = {}
    if job.intelligence_json:
        try:
            data = json.loads(job.intelligence_json)
        except json.JSONDecodeError:
            data = {}
    if not isinstance(data, dict):
        data = {}
    data["dupSources"] = sorted({str(source) for source in sources if source})
    data["dupConfidence"] = float(confidence)
    updated = json.dumps(data, separators=(",", ":"))
    return job.with_updates(intelligence_json=updated)


def _group_mergeable(members: Sequence[NormalizedJob]) -> bool:
    """Two vacancies are mergeable only if they do not conflict."""

    external_ids = {member.external_id for member in members if member.external_id}
    if len(external_ids) > 1:
        return False
    geo_keys = {(member.region, _bucket_token(member.location)) for member in members}
    return len(geo_keys) <= 1


def _same_apply_url(first: NormalizedJob, second: NormalizedJob) -> bool:
    first_url = canonicalize_url(first.apply_url)
    second_url = canonicalize_url(second.apply_url)
    return bool(first_url and first_url == second_url)


_FUZZY_NUMERAL_QUALIFIERS = frozenset({"i", "ii", "iii", "iv", "v"})
_FUZZY_STACK_QUALIFIERS = frozenset(
    {"backend", "frontend", "fullstack", "mobile", "ios", "android"}
)
_FUZZY_DOMAIN_QUALIFIERS = frozenset(
    {"platform", "payments", "infra", "data", "ml", "security"}
)
_FUZZY_QUALIFIER_GROUPS = (
    _FUZZY_NUMERAL_QUALIFIERS,
    _FUZZY_STACK_QUALIFIERS,
    _FUZZY_DOMAIN_QUALIFIERS,
)
_FUZZY_TOKEN_RE = re.compile(r"[a-z0-9]+")
_FUZZY_COMPOUND_RES: tuple[tuple[re.Pattern[str], str], ...] = (
    (re.compile(r"\bback[- ]end\b"), "backend"),
    (re.compile(r"\bfront[- ]end\b"), "frontend"),
    (re.compile(r"\bfull[- ]stack\b"), "fullstack"),
    (re.compile(r"\binfrastructure\b"), "infra"),
)


def _normalize_fuzzy_title(title: str) -> str:
    normalized = _strip_title_location_suffixes(title).lower()
    for pattern, replacement in _FUZZY_COMPOUND_RES:
        normalized = pattern.sub(replacement, normalized)
    return normalized


def _role_qualifiers(title: str) -> tuple[frozenset[str], ...]:
    tokens = set(_FUZZY_TOKEN_RE.findall(title))
    return tuple(frozenset(tokens & group) for group in _FUZZY_QUALIFIER_GROUPS)


def _fuzzy_title_similarity(first: str, second: str) -> float:
    return difflib.SequenceMatcher(None, first, second).ratio()


def _is_fuzzy_duplicate(first: NormalizedJob, second: NormalizedJob) -> bool:
    if (
        _normalize_company_name(first.company).lower()
        != _normalize_company_name(second.company).lower()
    ):
        return False
    if first.region != second.region:
        return False
    if _bucket_token(first.location) != _bucket_token(second.location):
        return False
    if first.role_category != second.role_category:
        return False
    first_title = _normalize_fuzzy_title(first.title)
    second_title = _normalize_fuzzy_title(second.title)
    if _role_qualifiers(first_title) != _role_qualifiers(second_title):
        return False
    return _fuzzy_title_similarity(first_title, second_title) >= 0.8


class DedupeResult(list[NormalizedJob]):
    """Deduplicated job list that also exposes ``duplicate_count``."""

    duplicate_count: int

    def __init__(self, items: list[NormalizedJob], duplicate_count: int = 0) -> None:
        super().__init__(items)
        self.duplicate_count = duplicate_count


def dedupe_jobs(jobs: Sequence[NormalizedJob]) -> DedupeResult:
    """Collapse jobs sharing a canonical key, with fallback matching."""

    jobs = list(jobs)
    dup_of: dict[int, int] = {}
    sources_by_winner: dict[int, set[str]] = {}
    confidence_by_winner: dict[int, float] = {}

    def _register(members: list[NormalizedJob], confidence: float) -> None:
        if len(members) < 2 or not _group_mergeable(members):
            return
        winner = max(members, key=_rank)
        for member in members:
            if member is not winner:
                dup_of[id(member)] = id(winner)
        sources_by_winner.setdefault(id(winner), set()).update(
            member.source for member in members if member.source
        )
        current = confidence_by_winner.get(id(winner))
        if current is None or confidence > current:
            confidence_by_winner[id(winner)] = confidence

    # 1. Canonical key groups.
    groups: dict[str, list[NormalizedJob]] = {}
    for job in jobs:
        key = job.canonical_key
        if not key:
            continue
        groups.setdefault(key, []).append(job)
    for members in groups.values():
        _register(members, 1.0)

    # 2. Fallback: identical normalized apply_url.
    by_url: dict[str, list[NormalizedJob]] = {}
    for job in jobs:
        if id(job) in dup_of:
            continue
        url = canonicalize_url(job.apply_url)
        if url:
            by_url.setdefault(url, []).append(job)
    for members in by_url.values():
        _register(members, 1.0)

    # 3. Fallback: bucket by (normalized_company, region, location) so fuzzy
    #    title comparison stays O(N) across 50k+ jobs.
    by_bucket: dict[tuple[str, str, str], list[NormalizedJob]] = {}
    for job in jobs:
        if id(job) in dup_of:
            continue
        bucket = (
            _normalize_company_name(job.company).lower(),
            job.region,
            _bucket_token(job.location),
        )
        by_bucket.setdefault(bucket, []).append(job)

    for bucket_jobs in by_bucket.values():
        if len(bucket_jobs) < 2:
            continue
        for i in range(len(bucket_jobs)):
            first = bucket_jobs[i]
            if id(first) in dup_of:
                continue
            for j in range(i + 1, len(bucket_jobs)):
                second = bucket_jobs[j]
                if id(second) in dup_of:
                    continue
                if not _group_mergeable([first, second]):
                    continue
                if _is_fuzzy_duplicate(first, second):
                    _register([first, second], 0.8)

    result: list[NormalizedJob] = []
    for job in jobs:
        if id(job) in dup_of:
            continue
        if id(job) in sources_by_winner:
            job = _merge_duplicate_sources(
                job,
                sorted(sources_by_winner[id(job)]),
                confidence_by_winner.get(id(job), 1.0),
            )
        result.append(job)
    return DedupeResult(result, len(dup_of))
