"""Recruitee public offers adapter."""

from __future__ import annotations

from datetime import datetime
from typing import Any

from ..http import HttpClient
from ..models import NormalizedJob
from .base import Adapter, FetchResult, fetch_payload

BOARD_URL = "https://{token}.recruitee.com/api/offers/"


def _location(item: dict[str, Any]) -> str:
    parts: list[str] = []
    location = item.get("location")
    if isinstance(location, str) and location.strip():
        parts.append(location.strip())
    for key in ("city", "country"):
        value = item.get(key)
        if value and str(value).strip() and str(value).strip() not in parts:
            parts.append(str(value).strip())
    resolved = ", ".join(parts)
    lowered = resolved.lower()
    if item.get("remote") and "remote" not in lowered:
        resolved = f"{resolved} (Remote)" if resolved else "Remote"
    elif item.get("hybrid") and "hybrid" not in lowered:
        resolved = f"{resolved} (Hybrid)" if resolved else "Hybrid"
    return resolved or "Remote"


def _tags(item: dict[str, Any]) -> list[str]:
    tags: list[str] = []
    department = item.get("department")
    if department:
        tags.append(str(department))
    raw_tags = item.get("tags") or []
    if isinstance(raw_tags, str):
        raw_tags = [part.strip() for part in raw_tags.split(",")]
    tags.extend(str(tag).strip() for tag in raw_tags if str(tag).strip())
    return tags


def parse_recruitee(
    payload: dict[str, Any],
    *,
    token: str,
    label: str = "",
    now: datetime | None = None,
) -> list[NormalizedJob]:
    jobs: list[NormalizedJob] = []
    for item in payload.get("offers", []) or []:
        apply_url = item.get("careers_apply_url") or item.get("careers_url") or ""
        source_url = item.get("careers_url") or item.get("careers_apply_url") or ""
        if not apply_url and not source_url:
            continue
        try:
            job = NormalizedJob.build(
                source="recruitee",
                title=item.get("title") or "Untitled role",
                company=item.get("company_name") or label or token,
                company_slug=token,
                external_id=str(item.get("id") or ""),
                location=_location(item),
                description_html=item.get("description") or item.get("requirements") or "",
                posted_at=item.get("published_at") or item.get("created_at"),
                apply_url=apply_url,
                source_url=source_url,
                tags=_tags(item),
                now=now,
            )
        except ValueError:
            continue
        jobs.append(job)
    return jobs


class RecruiteeAdapter(Adapter):
    adapter = "recruitee"

    def __init__(self, token: str, label: str | None = None) -> None:
        self.token = token
        super().__init__(key=f"recruitee:{token}", label=label or token.title())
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
        except Exception as exc:  # noqa: BLE001
            return FetchResult(key=self.key, status="error", error=str(exc))
        meta.key = self.key
        if payload is None:
            return meta
        meta.jobs = parse_recruitee(payload, token=self.token, label=self.label, now=now)
        return meta
