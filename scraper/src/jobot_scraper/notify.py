"""Digest notifications for newly inserted matching jobs."""

from __future__ import annotations

import asyncio
import os
import re
from collections.abc import Iterable, Sequence
from dataclasses import dataclass, field
from urllib.parse import quote

import httpx

from .models import NormalizedJob

DEFAULT_LIMIT = 10
DISCORD_LIMIT = 1_900
TELEGRAM_LIMIT = 4_000

_TELEGRAM_BOT_RE = re.compile(r"(bot)[^/\s'\"]+", re.IGNORECASE)
_DISCORD_WEBHOOK_RE = re.compile(
    r"(https?://(?:discord(?:app)?\.com)/api/webhooks/\d+/)[^/\s'\"]+",
    re.IGNORECASE,
)
def _secret_values(secrets: Iterable[str] | str | None) -> list[str]:
    if secrets is None:
        return []
    values = [secrets] if isinstance(secrets, str) else [str(value) for value in secrets]
    cleaned: list[str] = []
    for value in values:
        text = value.strip()
        if not text:
            continue
        cleaned.append(text)
        # A Discord webhook URL embeds its token as the final path segment;
        # redact that segment even when only fragments of the URL appear.
        if "/api/webhooks/" in text:
            segment = text.rstrip("/").rsplit("/", 1)[-1]
            if segment and segment not in cleaned:
                cleaned.append(segment)
        quoted = quote(text, safe="")
        if quoted != text and quoted not in cleaned:
            cleaned.append(quoted)
    # Longest first so full URLs are replaced before their segments.
    return sorted(cleaned, key=len, reverse=True)


def _redact_error(exc: BaseException | str, secrets: Iterable[str] | str | None = ()) -> str:
    """Return ``str(exc)`` with every secret removed.

    Telegram bot tokens and Discord webhook URLs routinely appear inside
    httpx error strings (they are part of the request URL), so they must
    never reach ``result.errors`` or stdout.
    """

    text = str(exc)
    for secret in _secret_values(secrets):
        if secret:
            text = text.replace(secret, "***")
    text = _DISCORD_WEBHOOK_RE.sub(r"\1***", text)
    text = _TELEGRAM_BOT_RE.sub(r"\1***", text)
    return text


def _redact_secrets(text: str, secrets: Iterable[str] | str | None = ()) -> str:
    return _redact_error(text, secrets)


redact_error = _redact_error


@dataclass
class NotifySettings:
    telegram_bot_token: str | None = None
    telegram_chat_id: str | None = None
    discord_webhook_url: str | None = None
    ntfy_topic: str | None = None
    ntfy_base_url: str = "https://ntfy.sh"

    @classmethod
    def from_env(cls) -> NotifySettings:
        return cls(
            telegram_bot_token=os.environ.get("TELEGRAM_BOT_TOKEN"),
            telegram_chat_id=os.environ.get("TELEGRAM_CHAT_ID"),
            discord_webhook_url=os.environ.get("DISCORD_WEBHOOK_URL"),
            ntfy_topic=os.environ.get("NTFY_TOPIC"),
            ntfy_base_url=os.environ.get("NTFY_BASE_URL", "https://ntfy.sh"),
        )

    @property
    def channels(self) -> list[str]:
        enabled = []
        if self.telegram_bot_token and self.telegram_chat_id:
            enabled.append("telegram")
        if self.discord_webhook_url:
            enabled.append("discord")
        if self.ntfy_topic:
            enabled.append("ntfy")
        return enabled

    @property
    def enabled(self) -> bool:
        return bool(self.channels)


@dataclass
class NotifyResult:
    sent: list[str] = field(default_factory=list)
    errors: dict[str, str] = field(default_factory=dict)
    skipped: bool = False

    def to_dict(self) -> dict[str, object]:
        return {"sent": self.sent, "errors": self.errors, "skipped": self.skipped}


def _format_salary(job: NormalizedJob) -> str:
    if job.salary_min is None and job.salary_max is None:
        return ""
    currency = job.salary_currency or ""
    if job.salary_min is not None and job.salary_max is not None and job.salary_min != job.salary_max:
        return f" · {currency}{job.salary_min:,}-{currency}{job.salary_max:,}"
    value = job.salary_min if job.salary_min is not None else job.salary_max
    return f" · {currency}{value:,}"


def build_digest(
    jobs: Sequence[NormalizedJob],
    *,
    limit: int = DEFAULT_LIMIT,
    header: str = "Jobot digest",
) -> str:
    shown = sorted(jobs, key=lambda job: job.work_mode != "remote")[: max(0, limit)]
    lines = [f"{header}: {len(jobs)} new matching job(s)"]
    for job in shown:
        lines.append(
            f"- {job.title} @ {job.company} [{job.work_mode}/{job.region}]"
            f"{_format_salary(job)} {job.apply_url}"
        )
    if len(jobs) > len(shown):
        lines.append(f"...and {len(jobs) - len(shown)} more")
    return "\n".join(lines)


def filter_jobs(
    jobs: Iterable[NormalizedJob],
    *,
    tags: Iterable[str] = (),
    roles: Iterable[str] = (),
    modes: Iterable[str] = (),
) -> list[NormalizedJob]:
    tag_filter = {tag.lower() for tag in tags}
    role_filter = {role.lower() for role in roles}
    mode_filter = {mode.lower() for mode in modes}
    selected: list[NormalizedJob] = []
    for job in jobs:
        if tag_filter and not tag_filter.intersection(job.tags):
            continue
        if role_filter and job.role_category not in role_filter:
            continue
        if mode_filter and job.work_mode not in mode_filter:
            continue
        selected.append(job)
    return selected


async def _send_telegram(
    client: httpx.AsyncClient, token: str, chat_id: str, text: str
) -> None:
    url = f"https://api.telegram.org/bot{token}/sendMessage"
    response = await client.post(
        url,
        json={
            "chat_id": chat_id,
            "text": text[:TELEGRAM_LIMIT],
            "disable_web_page_preview": True,
        },
    )
    response.raise_for_status()


async def _send_discord(client: httpx.AsyncClient, webhook: str, text: str) -> None:
    response = await client.post(
        webhook,
        json={
            "content": text[:DISCORD_LIMIT],
            "allowed_mentions": {"parse": []},
        },
    )
    response.raise_for_status()


async def _send_ntfy(client: httpx.AsyncClient, base_url: str, topic: str, text: str) -> None:
    url = f"{base_url.rstrip('/')}/{topic}"
    response = await client.post(
        url,
        content=text.encode("utf-8"),
        headers={"Title": "Jobot digest", "Tags": "briefcase"},
    )
    response.raise_for_status()


async def notify(
    client: httpx.AsyncClient,
    jobs: Sequence[NormalizedJob],
    settings: NotifySettings,
    *,
    limit: int = DEFAULT_LIMIT,
    header: str = "Jobot digest",
) -> NotifyResult:
    result = NotifyResult()
    if not jobs or not settings.enabled:
        result.skipped = True
        return result

    text = build_digest(jobs, limit=limit, header=header)
    tasks: dict[str, asyncio.Task[None]] = {}
    if settings.telegram_bot_token and settings.telegram_chat_id:
        tasks["telegram"] = asyncio.create_task(
            _send_telegram(
                client, settings.telegram_bot_token, settings.telegram_chat_id, text
            )
        )
    if settings.discord_webhook_url:
        tasks["discord"] = asyncio.create_task(
            _send_discord(client, settings.discord_webhook_url, text)
        )
    if settings.ntfy_topic:
        tasks["ntfy"] = asyncio.create_task(
            _send_ntfy(client, settings.ntfy_base_url, settings.ntfy_topic, text)
        )

    secrets: list[str] = []
    for value in (
        settings.telegram_bot_token,
        settings.discord_webhook_url,
        settings.telegram_chat_id,
    ):
        if value:
            secrets.append(str(value))

    results = await asyncio.gather(*tasks.values(), return_exceptions=True)
    for channel, outcome in zip(tasks, results, strict=True):
        if isinstance(outcome, BaseException):
            result.errors[channel] = _redact_error(outcome, secrets)
        else:
            result.sent.append(channel)
    return result
