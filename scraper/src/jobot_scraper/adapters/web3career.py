"""Web3.career token-gated API adapter."""

from __future__ import annotations

import os
import re
from datetime import datetime
from typing import Any
from urllib.parse import quote

from ..http import HttpClient
from ..models import NormalizedJob
from .base import Adapter, FetchResult, fetch_payload

API_URL = "https://web3.career/api/v1"

_TOKEN_RE = re.compile(r"(token=)[^&\s'\"]+", re.IGNORECASE)


def _redact_token(text: str, token: str | None = None) -> str:
    """Remove the API token (raw or URL-quoted) from ``text``."""

    redacted = text or ""
    if token:
        redacted = redacted.replace(token, "***")
        quoted = quote(token, safe="")
        if quoted != token:
            redacted = redacted.replace(quoted, "***")
    return _TOKEN_RE.sub(r"\1***", redacted)


# Public alias for callers/tests that prefer a non-underscored helper.
redact_token = _redact_token


def _text(value: Any) -> str:
    if value is None:
        return ""
    if isinstance(value, str):
        return value.strip()
    if isinstance(value, dict):
        for key in ("name", "title", "value", "label", "url"):
            if key in value:
                resolved = _text(value[key])
                if resolved:
                    return resolved
        return ""
    return str(value).strip()


def _tags(value: Any) -> list[str]:
    if not value:
        return []
    if isinstance(value, str):
        return [part.strip() for part in value.split(",") if part.strip()]
    if isinstance(value, dict):
        text = _text(value)
        return [text] if text else []
    if isinstance(value, (list, tuple)):
        tags: list[str] = []
        for item in value:
            tags.extend(_tags(item))
        return tags
    text = _text(value)
    return [text] if text else []


def parse_web3career(
    payload: Any,
    *,
    label: str = "Web3.career",
    now: datetime | None = None,
) -> list[NormalizedJob]:
    if isinstance(payload, list):
        items = payload
    elif isinstance(payload, dict):
        items = payload.get("jobs") or payload.get("data") or []
    else:
        items = []
    jobs: list[NormalizedJob] = []
    for item in items:
        if not isinstance(item, dict):
            continue
        title = _text(item.get("title"))
        raw_url = _text(item.get("url"))
        apply_url = _text(item.get("apply_url")) or raw_url
        if not title or not apply_url:
            continue
        source_url = raw_url or apply_url
        posted = item.get("date")
        if posted in (None, ""):
            posted = item.get("date_epoch")
        description = _text(
            item.get("description") or item.get("description_html") or ""
        )
        location = _text(item.get("location")) or "Remote"
        company = _text(item.get("company")) or label
        tags = ["web3", *_tags(item.get("tags"))]
        try:
            job = NormalizedJob.build(
                source="web3career",
                title=title,
                company=company,
                external_id=_text(item.get("id") or item.get("slug")) or source_url,
                location=location,
                description_html=description,
                posted_at=posted,
                apply_url=apply_url,
                source_url=source_url,
                tags=tags,
                work_mode="remote",
                now=now,
            )
        except ValueError:
            continue
        jobs.append(job)
    return jobs


class Web3CareerAdapter(Adapter):
    adapter = "web3career"

    def __init__(
        self,
        token: str = "remote",
        label: str | None = None,
    ) -> None:
        self.token = token or "remote"
        super().__init__(key=f"web3career:{self.token}", label=label or "Web3.career")
        # The URL itself never carries the API token: the token is sent via
        # request params, so it cannot leak into the ETag cache key, logs,
        # or persisted error strings.
        self.url = API_URL

    def api_token(self) -> str:
        return os.environ.get("WEB3_CAREER_TOKEN", "").strip()

    async def fetch(
        self,
        client: HttpClient,
        *,
        cache: dict[str, dict[str, Any]] | None = None,
        now: datetime | None = None,
    ) -> FetchResult:
        api_token = self.api_token()
        if not api_token:
            return FetchResult(
                key=self.key, status="not_modified", not_modified=True
            )
        self.url = API_URL
        try:
            payload, meta = await fetch_payload(
                client,
                self.url,
                params={"token": api_token, "remote": "true", "limit": "100"},
                cache=cache,
                as_json=True,
            )
        except Exception as exc:  # noqa: BLE001 - surfaced as source status
            return FetchResult(
                key=self.key, status="error", error=_redact_token(str(exc), api_token)
            )
        meta.key = self.key
        if payload is None:
            return meta
        meta.jobs = parse_web3career(payload, label=self.label, now=now)
        return meta
