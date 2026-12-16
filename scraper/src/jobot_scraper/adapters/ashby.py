"""Ashby public job board adapter."""

from __future__ import annotations

from datetime import datetime
from typing import Any

from ..http import HttpClient
from ..models import NormalizedJob
from .base import Adapter, FetchResult, fetch_payload, map_workplace_type

BOARD_URL = "https://api.ashbyhq.com/posting-api/job-board/{token}"


def parse_ashby(
    payload: dict[str, Any],
    *,
    token: str,
    label: str = "",
    now: datetime | None = None,
) -> list[NormalizedJob]:
    jobs: list[NormalizedJob] = []
    for item in payload.get("jobs", []) or []:
        apply_url = item.get("jobUrl") or item.get("applyUrl") or item.get("jobPostingUrl") or ""
        if not apply_url:
            continue
        location = item.get("location") or ("Remote" if item.get("isRemote") else "Remote")
        work_mode = map_workplace_type(item.get("workplaceType"))
        if work_mode is None and item.get("isRemote") is True:
            work_mode = "remote"
        try:
            job = NormalizedJob.build(
                source="ashby",
                title=item.get("title") or "Untitled role",
                company=item.get("organizationName") or label or token.title(),
                company_slug=token,
                external_id=str(item.get("id", "")),
                location=location,
                description_html=item.get("descriptionHtml")
                or item.get("descriptionPlain")
                or "",
                description_plain=item.get("descriptionPlain"),
                posted_at=item.get("publishedAt") or item.get("updatedAt"),
                apply_url=apply_url,
                source_url=apply_url,
                work_mode=work_mode,
                now=now,
            )
        except ValueError:
            continue
        jobs.append(job)
    return jobs


class AshbyAdapter(Adapter):
    adapter = "ashby"

    def __init__(self, token: str, label: str | None = None) -> None:
        self.token = token
        super().__init__(key=f"ashby:{token}", label=label or token.title())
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
        meta.jobs = parse_ashby(payload, token=self.token, label=self.label, now=now)
        return meta
