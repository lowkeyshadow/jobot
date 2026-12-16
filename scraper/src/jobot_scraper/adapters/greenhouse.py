"""Greenhouse public job board adapter."""

from __future__ import annotations

from datetime import datetime
from typing import Any

from ..http import HttpClient
from ..models import NormalizedJob
from .base import Adapter, FetchResult, fetch_payload

BOARD_URL = "https://boards-api.greenhouse.io/v1/boards/{token}/jobs?content=true"


def parse_greenhouse(
    payload: dict[str, Any],
    *,
    token: str,
    label: str = "",
    now: datetime | None = None,
) -> list[NormalizedJob]:
    jobs: list[NormalizedJob] = []
    for item in payload.get("jobs", []) or []:
        title = item.get("title") or ""
        location = (item.get("location") or {}).get("name") or "Remote"
        company = item.get("company_name") or label or token
        content = item.get("content") or ""
        apply_url = item.get("absolute_url") or item.get("url") or ""
        if not apply_url:
            continue
        posted = item.get("updated_at") or item.get("first_published") or item.get("created_at")
        try:
            job = NormalizedJob.build(
                source="greenhouse",
                title=title,
                company=company,
                company_slug=token,
                external_id=str(item.get("id", "")),
                location=location,
                description_html=content,
                posted_at=posted,
                apply_url=apply_url,
                source_url=apply_url,
                now=now,
            )
        except ValueError:
            continue
        jobs.append(job)
    return jobs


class GreenhouseAdapter(Adapter):
    adapter = "greenhouse"

    def __init__(self, token: str, label: str | None = None) -> None:
        self.token = token
        super().__init__(key=f"greenhouse:{token}", label=label or token.title())
        self.url = BOARD_URL.format(token=token)

    async def fetch(
        self,
        client: HttpClient,
        *,
        cache: dict[str, dict[str, Any]] | None = None,
        now: datetime | None = None,
    ) -> FetchResult:
        try:
            payload, meta = await fetch_payload(
                client, self.url, cache=cache, as_json=True
            )
        except Exception as exc:  # noqa: BLE001 - surfaced as source status
            return FetchResult(key=self.key, status="error", error=str(exc))
        meta.key = self.key
        if payload is None:
            return meta
        meta.jobs = parse_greenhouse(payload, token=self.token, label=self.label, now=now)
        return meta
