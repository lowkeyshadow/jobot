"""Open feed/API adapters: Arbeitnow, Jobicy, Remote OK, We Work Remotely."""

from __future__ import annotations

import calendar
from datetime import UTC, datetime
from typing import Any

import feedparser

from ..http import HttpClient
from ..models import NormalizedJob
from .base import Adapter, FetchResult, fetch_payload

FEED_SOURCES = {
    "arbeitnow": "arbeitnow",
    "jobicy": "jobicy",
    "remoteok": "remoteok",
    "wwr": "wwr",
}
JSON_KINDS = frozenset({"arbeitnow", "jobicy", "remoteok"})


def _struct_time_to_iso(value: Any) -> str | None:
    try:
        return datetime.fromtimestamp(calendar.timegm(value), tz=UTC).isoformat()
    except (TypeError, ValueError, OverflowError):
        return None


def parse_arbeitnow(
    payload: dict[str, Any],
    *,
    label: str = "Arbeitnow",
    now: datetime | None = None,
) -> list[NormalizedJob]:
    jobs: list[NormalizedJob] = []
    for item in payload.get("data", []) or []:
        apply_url = item.get("url") or ""
        if not apply_url:
            continue
        try:
            job = NormalizedJob.build(
                source="arbeitnow",
                title=item.get("title") or "Untitled role",
                company=item.get("company_name") or label,
                external_id=str(item.get("slug") or ""),
                location=item.get("location") or ("Remote" if item.get("remote") else "Remote"),
                description_html=item.get("description") or "",
                posted_at=item.get("created_at"),
                apply_url=apply_url,
                source_url=apply_url,
                tags=item.get("tags") or item.get("job_types"),
                now=now,
            )
        except ValueError:
            continue
        jobs.append(job)
    return jobs


def parse_remoteok(
    payload: Any,
    *,
    label: str = "Remote OK",
    now: datetime | None = None,
) -> list[NormalizedJob]:
    items = payload if isinstance(payload, list) else payload.get("jobs", [])
    jobs: list[NormalizedJob] = []
    for item in items or []:
        if not isinstance(item, dict):
            continue
        apply_url = item.get("apply_url") or item.get("url") or ""
        if not apply_url or not item.get("position"):
            continue
        try:
            job = NormalizedJob.build(
                source="remoteok",
                title=item.get("position") or "Untitled role",
                company=item.get("company") or label,
                external_id=str(item.get("id") or ""),
                location=item.get("location") or "Remote",
                description_html=item.get("description") or "",
                posted_at=item.get("date") or item.get("epoch"),
                apply_url=apply_url,
                source_url=item.get("url") or "https://remoteok.com",
                tags=item.get("tags"),
                salary_min=item.get("salary_min"),
                salary_max=item.get("salary_max"),
                salary_currency="USD" if item.get("salary_min") else None,
                now=now,
            )
        except ValueError:
            continue
        jobs.append(job)
    return jobs


def parse_jobicy(
    payload: dict[str, Any],
    *,
    label: str = "Jobicy",
    now: datetime | None = None,
) -> list[NormalizedJob]:
    jobs: list[NormalizedJob] = []
    for item in payload.get("jobs", []) or []:
        apply_url = item.get("url") or ""
        if not apply_url:
            continue
        tags = item.get("jobIndustry") or item.get("jobTags") or item.get("tags")
        try:
            job = NormalizedJob.build(
                source="jobicy",
                title=item.get("jobTitle") or "Untitled role",
                company=item.get("companyName") or label,
                external_id=str(item.get("id") or ""),
                location=item.get("jobGeo") or "Remote",
                description_html=item.get("jobDescription") or "",
                posted_at=item.get("pubDate"),
                apply_url=apply_url,
                source_url=apply_url,
                tags=tags,
                salary_min=_int_or_none(item.get("annualSalaryMin")),
                salary_max=_int_or_none(item.get("annualSalaryMax")),
                salary_currency=item.get("salaryCurrency") or "USD",
                now=now,
            )
        except ValueError:
            continue
        jobs.append(job)
    return jobs


def parse_rss(
    text: str,
    *,
    source: str,
    label: str,
    now: datetime | None = None,
) -> list[NormalizedJob]:
    parsed = feedparser.parse(text)
    jobs: list[NormalizedJob] = []
    for entry in parsed.entries:
        link = entry.get("link") or ""
        if not link:
            continue
        raw_title = entry.get("title") or "Untitled role"
        company, title = _split_company_title(raw_title, fallback=label)
        description = entry.get("summary") or ""
        if not description:
            content = entry.get("content") or []
            if content and isinstance(content, list):
                description = content[0].get("value", "")
        tags = [tag.get("term") for tag in entry.get("tags", []) if tag.get("term")]
        posted = _struct_time_to_iso(
            entry.get("published_parsed") or entry.get("updated_parsed")
        )
        try:
            job = NormalizedJob.build(
                source=source,  # type: ignore[arg-type]
                title=title,
                company=company,
                external_id=entry.get("id") or link,
                location=entry.get("location") or "Remote",
                description_html=description,
                posted_at=posted,
                apply_url=link,
                source_url=link,
                tags=tags,
                now=now,
            )
        except ValueError:
            continue
        jobs.append(job)
    return jobs


def _split_company_title(raw_title: str, *, fallback: str) -> tuple[str, str]:
    if ":" in raw_title:
        company, title = raw_title.split(":", 1)
        company = company.strip()
        title = title.strip()
        if company and title and len(company) <= 60:
            return company, title
    return fallback, raw_title.strip()


def _int_or_none(value: Any) -> int | None:
    try:
        return int(value) if value not in (None, "") else None
    except (TypeError, ValueError):
        return None


class FeedAdapter(Adapter):
    adapter = "feed"

    def __init__(self, key: str, kind: str, url: str, label: str) -> None:
        if kind not in FEED_SOURCES:
            raise ValueError(f"unknown feed kind: {kind}")
        super().__init__(key=key, label=label)
        self.kind = kind
        self.url = url

    async def fetch(
        self,
        client: HttpClient,
        *,
        cache: dict[str, dict[str, Any]] | None = None,
        now: datetime | None = None,
    ) -> FetchResult:
        as_json = self.kind in JSON_KINDS
        try:
            payload, meta = await fetch_payload(
                client, self.url, cache=cache, as_json=as_json
            )
        except Exception as exc:  # noqa: BLE001
            return FetchResult(key=self.key, status="error", error=str(exc))
        meta.key = self.key
        if payload is None:
            return meta
        if self.kind == "arbeitnow":
            meta.jobs = parse_arbeitnow(payload, label=self.label, now=now)
        elif self.kind == "remoteok":
            meta.jobs = parse_remoteok(payload, label=self.label, now=now)
        elif self.kind == "jobicy":
            meta.jobs = parse_jobicy(payload, label=self.label, now=now)
        else:
            meta.jobs = parse_rss(
                payload,
                source=FEED_SOURCES[self.kind],
                label=self.label,
                now=now,
            )
        return meta
