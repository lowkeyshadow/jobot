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


def _description_text(value: Any) -> str:
    """Extract description text, tolerating non-dict nested structures."""

    if isinstance(value, str):
        return value
    if not isinstance(value, dict):
        return ""
    sections = value.get("sections")
    if not isinstance(sections, dict):
        return ""
    job_description = sections.get("jobDescription")
    if not isinstance(job_description, dict):
        return ""
    text = job_description.get("text")
    return text if isinstance(text, str) else ""


def _company_name(item: dict[str, Any], label: str, token: str) -> str:
    company = item.get("company")
    if isinstance(company, dict):
        name = company.get("name")
        if isinstance(name, str) and name.strip():
            return name
    if isinstance(company, str) and company.strip():
        return company
    return label or token.title()


def parse_smartrecruiters(
    payload: dict[str, Any],
    *,
    token: str,
    label: str = "",
    now: datetime | None = None,
) -> list[NormalizedJob]:
    if not isinstance(payload, dict):
        return []
    items = payload.get("content") or payload.get("postings") or []
    if not isinstance(items, (list, tuple)):
        return []
    jobs: list[NormalizedJob] = []
    for item in items:
        if not isinstance(item, dict):
            continue
        posting_id = str(item.get("id") or "").strip()
        if not posting_id:
            continue
        apply_url = item.get("applyUrl") or item.get("url") or PUBLIC_URL.format(
            token=token, posting_id=posting_id
        )
        if not apply_url:
            continue
        company = _company_name(item, label, token)
        description_raw = item.get("jobAd") or item.get("description") or ""
        description = _description_text(description_raw)
        try:
            job = NormalizedJob.build(
                source="smartrecruiters",
                title=item.get("name") or "Untitled role",
                company=company,
                company_slug=token,
                external_id=posting_id,
                location=_location(item),
                description_html=description,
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
