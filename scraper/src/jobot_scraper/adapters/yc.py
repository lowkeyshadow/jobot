"""Y Combinator hiring startup discovery adapter."""

from __future__ import annotations

import asyncio
import re
from datetime import datetime
from typing import Any
from urllib.parse import quote

from ..http import HttpClient
from ..models import NormalizedJob, utcnow
from ..taxonomy import analyze
from .ashby import parse_ashby
from .base import Adapter, FetchResult, fetch_payload
from .greenhouse import parse_greenhouse
from .lever import parse_lever
from .recruitee import parse_recruitee
from .rippling import parse_rippling

HIRING_URL = "https://yc-oss.github.io/api/companies/hiring.json"
BOARD_PRIORITY: tuple[str, ...] = (
    "greenhouse",
    "lever",
    "ashby",
    "rippling",
    "recruitee",
)
BOARD_URLS: dict[str, str] = {
    "greenhouse": "https://boards-api.greenhouse.io/v1/boards/{slug}/jobs",
    "lever": "https://api.lever.co/v0/postings/{slug}?mode=json",
    "ashby": "https://api.ashbyhq.com/posting-api/job-board/{slug}",
    "rippling": "https://api.rippling.com/platform/api/ats/v1/board/{slug}/jobs",
    "recruitee": "https://{slug}.recruitee.com/api/offers/",
}
MAX_COMPANIES = 150
PROBE_TIMEOUT = 8.0

_BATCH_RE = re.compile(
    r"\A(?:([SW])(\d{2})|(winter|spring|summer|fall)\s+(\d{4}))\Z",
    re.I,
)
_FULL_SEASON_ORDER = {"winter": 1, "spring": 2, "summer": 3, "fall": 4}


def _batch_key(batch: str) -> tuple[int, int]:
    match = _BATCH_RE.match(str(batch or ""))
    if not match:
        return (0, 0)
    short_season, short_year, full_season, full_year = match.groups()
    if short_season:
        season = short_season.upper()
        return (2000 + int(short_year), 2 if season == "S" else 1)
    return (int(full_year), _FULL_SEASON_ORDER[full_season.lower()])


def _is_remote_friendly(company: dict[str, Any]) -> bool:
    regions = [str(region).lower() for region in (company.get("regions") or [])]
    locations = [str(location).lower() for location in (company.get("all_locations") or [])]
    combined = " ".join(regions + locations)
    return "remote" in combined or "worldwide" in combined


def select_companies(
    payload: Any,
    *,
    now: datetime | None = None,
    max_companies: int = MAX_COMPANIES,
) -> list[dict[str, Any]]:
    """Filter active hiring startups, prioritizing remote-friendly recent batches."""

    if isinstance(payload, dict):
        companies = payload.get("companies") or payload.get("items") or []
    elif isinstance(payload, list):
        companies = payload
    else:
        companies = []
    moment = now or utcnow()

    def sort_key(company: dict[str, Any]) -> tuple[bool, int, int, str]:
        batch_year, batch_half = _batch_key(company.get("batch", ""))
        return (
            not _is_remote_friendly(company),
            -batch_year,
            -batch_half,
            str(company.get("name", "")).lower(),
        )

    eligible = [
        company
        for company in companies
        if isinstance(company, dict) and bool(company.get("isHiring"))
    ]
    eligible.sort(key=sort_key)
    if not eligible:
        return []
    if max_companies >= len(eligible):
        return eligible
    offset = moment.date().toordinal() % len(eligible)
    rotated = eligible[offset:] + eligible[:offset]
    return rotated[:max_companies]


def _board_parser(source: str):
    return {
        "greenhouse": parse_greenhouse,
        "lever": parse_lever,
        "ashby": parse_ashby,
        "rippling": parse_rippling,
        "recruitee": parse_recruitee,
    }[source]


def _board_jobs(
    payload: Any, source: str, slug: str, label: str = ""
) -> list[NormalizedJob]:
    parsed = _board_parser(source)(payload, token=slug, label=label)
    return parsed


def _with_updated_hash(job: NormalizedJob, **updates: Any) -> NormalizedJob:
    """Return ``job`` with ``updates`` applied and a recomputed content hash."""

    updated = job.model_copy(update=updates)
    return updated.model_copy(update={"content_hash": updated.compute_content_hash()})


def _to_yc_job(
    board_job: NormalizedJob,
    company: dict[str, Any],
    slug: str,
    batch: str,
    now: datetime | None = None,
) -> NormalizedJob:
    base_tags = ["yc", str(batch).lower()]
    company_tags = [
        str(tag).strip().lower() for tag in (company.get("tags") or []) if str(tag).strip()
    ]
    location = board_job.location or " ".join(company.get("all_locations") or []) or "Remote"
    description = " ".join(
        part for part in (company.get("one_liner") or "", board_job.description_html or "") if part
    )
    analysis = analyze(
        title=board_job.title,
        location=location,
        description=description,
        base_tags=[*base_tags, *company_tags],
    )
    built = NormalizedJob.build(
        source="yc",
        title=board_job.title or "Untitled role",
        company=company.get("name") or board_job.company or slug.title(),
        company_slug=slug,
        external_id=board_job.external_id or "",
        location=location,
        description_html=board_job.description_html or "",
        posted_at=board_job.posted_at,
        apply_url=board_job.apply_url,
        source_url=board_job.source_url or board_job.apply_url,
        tags=[*base_tags, *company_tags],
        salary_min=board_job.salary_min,
        salary_max=board_job.salary_max,
        salary_currency=board_job.salary_currency,
        now=now,
    )
    return _with_updated_hash(
        built,
        tags=sorted({*analysis.tags, "yc", str(batch).lower(), *company_tags}),
        work_mode=analysis.work_mode,
        region=analysis.region,
        role_category=analysis.role_category,
    )


class YCombinatorAdapter(Adapter):
    """Discovers YC startup jobs by probing candidate ATS boards."""

    adapter = "yc"

    def __init__(
        self,
        key: str = "yc",
        label: str | None = None,
        probe_client: HttpClient | None = None,
        max_companies: int = MAX_COMPANIES,
        known_tokens: dict[str, set[str]] | None = None,
    ) -> None:
        super().__init__(key=key or "yc", label=label or "Y Combinator Hiring")
        self._probe_client = probe_client
        self.max_companies = max_companies
        self.known_tokens = known_tokens or {}

    async def fetch(
        self,
        client: HttpClient,
        *,
        cache: dict[str, dict[str, Any]] | None = None,
        now: datetime | None = None,
    ) -> FetchResult:
        try:
            payload, meta = await fetch_payload(client, HIRING_URL, cache=cache, as_json=True)
        except Exception as exc:  # noqa: BLE001 - surfaced as source status
            return FetchResult(key=self.key, status="error", error=str(exc))
        meta.key = self.key
        if payload is None:
            return meta
        companies = select_companies(payload, now=now, max_companies=self.max_companies)
        probe = self._probe_client or HttpClient(
            concurrency=24, timeout=PROBE_TIMEOUT, max_retries=0
        )
        own_probe = self._probe_client is None
        try:
            jobs = await self._probe_companies(probe, companies, now=now)
        finally:
            if own_probe:
                await probe.aclose()
        meta.jobs = jobs
        return meta

    async def _probe_companies(
        self, probe: HttpClient, companies: list[dict[str, Any]], *, now: datetime | None
    ) -> list[NormalizedJob]:
        def _known(slug: str) -> bool:
            lowered = slug.lower()
            return any(lowered in tokens for tokens in self.known_tokens.values())

        async def probe_company(company: dict[str, Any]) -> list[NormalizedJob]:
            slug = str(company.get("slug") or "").strip()
            if not slug or _known(slug):
                return []
            results = await asyncio.gather(
                *(self._probe_board(probe, source, slug) for source in BOARD_PRIORITY),
                return_exceptions=True,
            )
            for source, payload in zip(BOARD_PRIORITY, results, strict=True):
                if isinstance(payload, BaseException) or payload is None:
                    continue
                board_jobs = _board_jobs(payload, source, slug)
                if board_jobs:
                    return [
                        _to_yc_job(job, company, slug, company.get("batch", ""), now=now)
                        for job in board_jobs
                    ]
            return []

        outcomes = await asyncio.gather(
            *(probe_company(company) for company in companies), return_exceptions=True
        )
        jobs: list[NormalizedJob] = []
        for outcome in outcomes:
            if isinstance(outcome, BaseException):
                continue
            jobs.extend(outcome)
        return jobs

    async def _probe_board(
        self, probe: HttpClient, source: str, slug: str
    ) -> dict[str, Any] | None:
        url = BOARD_URLS[source].format(slug=quote(slug, safe=""))
        try:
            result = await probe.get(url)
        except Exception:  # noqa: BLE001 - a missing board is not an error
            return None
        if result.status != 200 or not result.text:
            return None
        try:
            return result.json()
        except ValueError:
            return None
