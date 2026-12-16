"""Rippling public ATS board adapter."""

from __future__ import annotations

from datetime import datetime
from typing import Any

from ..http import HttpClient
from ..models import NormalizedJob
from .base import Adapter, FetchResult, fetch_payload

BOARD_URL = "https://api.rippling.com/platform/api/ats/v1/board/{token}/jobs"


def parse_rippling(
    payload: Any,
    *,
    token: str,
    label: str = "",
    now: datetime | None = None,
) -> list[NormalizedJob]:
    items = payload if isinstance(payload, list) else payload.get("jobs", [])
    company = label or token.title()
    jobs: list[NormalizedJob] = []
    for item in items or []:
        if not isinstance(item, dict):
            continue
        url = item.get("url") or ""
        if not url:
            continue
        department = item.get("department") or {}
        department_label = department.get("label") if isinstance(department, dict) else department
        tags = [department_label] if department_label else []
        try:
            job = NormalizedJob.build(
                source="rippling",
                title=item.get("name") or "Untitled role",
                company=company,
                company_slug=token,
                external_id=str(item.get("uuid") or ""),
                location=(item.get("workLocation") or {}).get("label") or "Remote",
                apply_url=url,
                source_url=url,
                tags=tags,
                now=now,
            )
        except ValueError:
            continue
        jobs.append(job)
    return jobs


class RipplingAdapter(Adapter):
    adapter = "rippling"

    def __init__(self, token: str, label: str | None = None) -> None:
        self.token = token
        super().__init__(key=f"rippling:{token}", label=label or token.title())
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
        meta.jobs = parse_rippling(payload, token=self.token, label=self.label, now=now)
        return meta
