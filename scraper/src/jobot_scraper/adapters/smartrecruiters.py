"""SmartRecruiters public postings adapter."""

from __future__ import annotations

from datetime import datetime
from typing import Any

from ..http import HttpClient
from ..models import NormalizedJob
from .base import Adapter, FetchResult, fetch_payload

POSTINGS_URL = "https://api.smartrecruiters.com/v1/companies/{token}/postings?limit=100"
PUBLIC_URL = "https://jobs.smartrecruiters.com/{token}/{posting_id}"


def _location(item: dict[str, Any]) -> str:
    location = item.get("location") or {}
    if not isinstance(location, dict):
        return "Remote"
    if location.get("remote"):
        return "Remote"
    parts = [
        location.get("city"),
        location.get("region"),
        location.get("country"),
    ]
    rendered = ", ".join(str(part) for part in parts if part)
    return rendered or "Remote"


def parse_smartrecruiters(
    payload: dict[str, Any],
    *,
    token: str,
    label: str = "",
    now: datetime | None = None,
) -> list[NormalizedJob]:
    items = payload.get("content") or payload.get("postings") or []
    jobs: list[NormalizedJob] = []
    for item in items:
        posting_id = item.get("id") or ""
        apply_url = item.get("applyUrl") or item.get("url") or PUBLIC_URL.format(
            token=token, posting_id=posting_id
        )
        if not apply_url:
            continue
        company = (item.get("company") or {}).get("name") or label or token.title()
        description = item.get("jobAd") or item.get("description") or ""
        if isinstance(description, dict):
            description = description.get("sections", {}).get("jobDescription", {}).get("text", "")
        try:
            job = NormalizedJob.build(
                source="smartrecruiters",
                title=item.get("name") or "Untitled role",
                company=company,
                company_slug=token,
                external_id=str(posting_id),
                location=_location(item),
                description_html=description if isinstance(description, str) else "",
                posted_at=item.get("releasedDate") or item.get("createdOn"),
                apply_url=apply_url,
                source_url=apply_url,
                now=now,
            )
        except ValueError:
            continue
        jobs.append(job)
    return jobs


class SmartRecruitersAdapter(Adapter):
    adapter = "smartrecruiters"

    def __init__(self, token: str, label: str | None = None) -> None:
        self.token = token
        super().__init__(key=f"smartrecruiters:{token}", label=label or token.title())
        self.url = POSTINGS_URL.format(token=token)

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
        meta.jobs = parse_smartrecruiters(payload, token=self.token, label=self.label, now=now)
        return meta
