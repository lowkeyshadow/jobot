"""Digest notification tests."""

from __future__ import annotations

import json
from datetime import UTC, datetime

import httpx

from jobot_scraper.models import NormalizedJob
from jobot_scraper.notify import (
    NotifySettings,
    _redact_error,
    build_digest,
    filter_jobs,
    notify,
)

NOW = datetime(2026, 12, 15, 20, 15, 0, tzinfo=UTC)


def _job(
    slug: str,
    *,
    title: str = "Backend Engineer",
    tags=("python",),
    description: str = "<p>Python and AWS.</p>",
) -> NormalizedJob:
    return NormalizedJob.build(
        source="greenhouse",
        title=title,
        company="Acme",
        apply_url=f"https://boards.greenhouse.io/acme/jobs/{slug}",
        source_url=f"https://boards.greenhouse.io/acme/jobs/{slug}",
        location="Remote",
        description_html=description,
        posted_at="2026-12-01T00:00:00Z",
        tags=list(tags),
        now=NOW,
    )


def test_build_digest_respects_limit_and_reports_overflow() -> None:
    jobs = [_job(str(index)) for index in range(5)]
    digest = build_digest(jobs, limit=2)
    assert "5 new matching job(s)" in digest
    assert digest.count("\n- ") == 2
    assert "...and 3 more" in digest


def test_filter_jobs_by_tags_roles_and_modes() -> None:
    python_backend = _job("1")
    frontend = _job(
        "2",
        title="Frontend Engineer",
        tags=["react"],
        description="<p>React and TypeScript.</p>",
    )
    assert filter_jobs([python_backend, frontend], tags=["python"]) == [python_backend]
    assert filter_jobs([python_backend, frontend], roles=["frontend"]) == [frontend]
    assert filter_jobs([python_backend, frontend], modes=["remote"]) == [
        python_backend,
        frontend,
    ]


async def test_notify_fans_out_to_enabled_channels() -> None:
    seen: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request.url.host)
        assert request.method == "POST"
        return httpx.Response(200, json={"ok": True})

    settings = NotifySettings(
        telegram_bot_token="token",
        telegram_chat_id="chat",
        discord_webhook_url="https://discord.com/api/webhooks/1/abc",
        ntfy_topic="jobot-test",
    )
    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        result = await notify(client, [_job("1")], settings)

    assert set(result.sent) == {"telegram", "discord", "ntfy"}
    assert result.errors == {}
    assert sorted(seen) == sorted(
        ["api.telegram.org", "discord.com", "ntfy.sh"]
    )


def test_redact_error_removes_telegram_and_discord_secrets() -> None:
    token = "123456:SECRETTOKEN"
    webhook = "https://discord.com/api/webhooks/123456789/SECRETWEBHOOK"
    exc = RuntimeError(
        f"failed for https://api.telegram.org/bot{token}/sendMessage "
        f"and webhook {webhook} segment SECRETWEBHOOK"
    )
    redacted = _redact_error(exc, [token, webhook])
    assert "SECRETTOKEN" not in redacted
    assert "SECRETWEBHOOK" not in redacted
    assert token not in redacted
    assert webhook not in redacted
    # A bare string secret (rather than a list) is also accepted.
    assert "s3cret" not in _redact_error(RuntimeError("leak s3cret here"), "s3cret")


async def test_notify_redacts_secrets_in_result_errors() -> None:
    settings = NotifySettings(
        telegram_bot_token="123456:SECRETTOKEN",
        telegram_chat_id="chat-999",
        discord_webhook_url="https://discord.com/api/webhooks/123456789/SECRETWEBHOOK",
    )

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(401, text="unauthorized")

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        result = await notify(client, [_job("1")], settings)
    assert set(result.errors) == {"telegram", "discord"}
    combined = str(result.errors)
    assert "SECRETTOKEN" not in combined
    assert "SECRETWEBHOOK" not in combined


async def test_notify_discord_payload_disables_mentions() -> None:
    captured: dict = {}

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.host == "discord.com":
            captured.update(json.loads(request.content))
        return httpx.Response(200, json={"ok": True})

    settings = NotifySettings(
        discord_webhook_url="https://discord.com/api/webhooks/1/abc",
    )
    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        result = await notify(client, [_job("1")], settings)
    assert result.sent == ["discord"]
    assert captured["allowed_mentions"] == {"parse": []}


async def test_notify_skips_without_jobs_or_channels() -> None:
    async with httpx.AsyncClient(transport=httpx.MockTransport(lambda request: httpx.Response(200))) as client:
        no_channels = await notify(client, [_job("1")], NotifySettings())
        no_jobs = await notify(
            client,
            [],
            NotifySettings(discord_webhook_url="https://discord.com/api/webhooks/1/abc"),
        )
    assert no_channels.skipped is True
    assert no_jobs.skipped is True
