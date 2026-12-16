"""Workable public widget adapter."""

from __future__ import annotations

from datetime import datetime
from typing import Any

from ..http import HttpClient
from ..models import NormalizedJob
from .base import Adapter, FetchResult, fetch_payload

BOARD_URL = "https://apply.workable.com/api/v1/widget/accounts/{token}"


def _location(item: dict[str, Any]) -> str:
    locations = item.get("locations") or []
    parts: list[str] = []
    if locations:
        first = locations[0]
        if isinstance(first, dict):
            for key in ("city", "region", "state", "country"):
                value = first.get(key)
                if value and str(value) not in parts:
                    parts.append(str(value))
        else:
            parts.append(str(first))
    if not parts:
        for key in ("city", "state", "country"):
            value = item.get(key)
            if value and str(value) not in parts:
                parts.append(str(value))
    location = ", ".join(parts)
    if item.get("telecommuting") and "remote" not in location.lower():
        location = f"{location} (Remote)" if location else "Remote"
    return location or "Remote"


def _tags(item: dict[str, Any]) -> list[str]:
    tags: list[str] = []
    for key in ("department", "function", "industry", "employment_type"):
        value = item.get(key)
        if isinstance(value, str) and value.strip():
            tags.append(value.strip())
        elif isinstance(value, list):
            tags.extend(str(part).strip() for part in value if str(part).strip())
    if item.get("telecommuting"):
        tags.append("remote")
    return tags


def parse_workable(
    payload: dict[str, Any],
    *,
    token: str,
    label: str = "",
    now: datetime | None = None,
) -> list[NormalizedJob]:
    company = payload.get("name") or label or token
    jobs: list[NormalizedJob] = []
    for item in payload.get("jobs", []) or []:
        apply_url = item.get("application_url") or item.get("url") or ""
        source_url = item.get("url") or item.get("application_url") or ""
        if not apply_url and not source_url:
            continue
        try:
            job = NormalizedJob.build(
                source="workable",
                title=item.get("title") or "Untitled role",
                company=company,
                company_slug=token,
                external_id=str(item.get("shortcode") or ""),
                location=_location(item),
                description_html=item.get("description") or "",
                posted_at=item.get("published_on") or item.get("created_at"),
                apply_url=apply_url,
                source_url=source_url,
                tags=_tags(item),
                now=now,
            )
        except ValueError:
            continue
        jobs.append(job)
    return jobs


class WorkableAdapter(Adapter):
    adapter = "workable"

    def __init__(self, token: str, label: str | None = None) -> None:
        self.token = token
        super().__init__(key=f"workable:{token}", label=label or token.title())
        self.url = BOARD_URL.format(token=token)

    async def fetch(
        self,
        client: HttpClient,
        *,
        cache: dict[str, dict[str, Any]] | None = None,
        now: datetime | None = None,
    ) -> FetchResult:
        try:
            payload, meta = await fetch_payload(client, self.url, cache=cache, as_json=True)
        except Exception as exc:  # noqa: BLE001 - surfaced as source status
            return FetchResult(key=self.key, status="error", error=str(exc))
        meta.key = self.key
        if payload is None:
            return meta
        meta.jobs = parse_workable(payload, token=self.token, label=self.label, now=now)
        return meta
