"""Lever public postings adapter."""

from __future__ import annotations

from datetime import datetime
from typing import Any

from ..http import HttpClient
from ..models import NormalizedJob
from .base import Adapter, FetchResult, fetch_payload, map_workplace_type

POSTINGS_URL = "https://api.lever.co/v0/postings/{token}?mode=json"


def _salary(item: dict[str, Any]) -> tuple[int | None, int | None, str | None]:
    salary = item.get("salaryRange") or {}
    if not isinstance(salary, dict):
        return None, None, None
    return salary.get("min"), salary.get("max"), salary.get("currency")


def parse_lever(
    payload: Any,
    *,
    token: str,
    label: str = "",
    now: datetime | None = None,
) -> list[NormalizedJob]:
    items = payload if isinstance(payload, list) else payload.get("data", [])
    jobs: list[NormalizedJob] = []
    for item in items or []:
        categories = item.get("categories") or {}
        apply_url = item.get("hostedUrl") or item.get("applyUrl") or ""
        if not apply_url:
            continue
        salary_min, salary_max, salary_currency = _salary(item)
        work_mode = map_workplace_type(item.get("workplaceType"))
        try:
            job = NormalizedJob.build(
                source="lever",
                title=item.get("text") or "Untitled role",
                company=label or token.title(),
                company_slug=token,
                external_id=str(item.get("id", "")),
                location=categories.get("location") or "Remote",
                description_html=item.get("description") or item.get("descriptionPlain") or "",
                description_plain=item.get("descriptionPlain"),
                posted_at=item.get("createdAt") or item.get("updatedAt"),
                apply_url=apply_url,
                source_url=apply_url,
                salary_min=salary_min,
                salary_max=salary_max,
                salary_currency=salary_currency,
                work_mode=work_mode,
                now=now,
            )
        except ValueError:
            continue
        jobs.append(job)
    return jobs


class LeverAdapter(Adapter):
    adapter = "lever"

    def __init__(self, token: str, label: str | None = None) -> None:
        self.token = token
        super().__init__(key=f"lever:{token}", label=label or token.title())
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
        meta.jobs = parse_lever(payload, token=self.token, label=self.label, now=now)
        return meta
