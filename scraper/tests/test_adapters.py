"""Adapter parsing and fetch tests using mocked JSON/RSS fixtures."""

from __future__ import annotations

from datetime import UTC, datetime

import httpx

from jobot_scraper.adapters.ashby import parse_ashby
from jobot_scraper.adapters.feeds import (
    FeedAdapter,
    parse_arbeitnow,
    parse_jobicy,
    parse_remoteok,
    parse_rss,
)
from jobot_scraper.adapters.greenhouse import GreenhouseAdapter, parse_greenhouse
from jobot_scraper.adapters.lever import parse_lever
from jobot_scraper.adapters.smartrecruiters import parse_smartrecruiters
from jobot_scraper.http import DEFAULT_USER_AGENT, HttpClient

NOW = datetime(2026, 12, 15, 20, 15, 0, tzinfo=UTC)


def test_parse_greenhouse(load_fixture) -> None:
    jobs = parse_greenhouse(load_fixture("greenhouse.json"), token="stripe", label="Stripe", now=NOW)
    assert len(jobs) == 2
    first = jobs[0]
    assert first.title == "Senior Backend Engineer"
    assert first.company == "Stripe"
    assert first.work_mode == "remote"
    assert first.region == "us"
    assert first.salary_min == 150_000
    assert (first.salary_max, first.salary_currency) == (190_000, "USD")
    assert "alert" not in first.description_html
    assert "utm_source" not in jobs[1].apply_url


def test_parse_lever(load_fixture) -> None:
    jobs = parse_lever(load_fixture("lever.json"), token="acme", label="Acme", now=NOW)
    assert len(jobs) == 2
    assert jobs[0].role_category == "data"
    assert jobs[0].salary_min == 120_000
    assert jobs[1].work_mode == "unknown"
    assert jobs[1].region == "eu"
    assert jobs[0].external_id == "lever-1"


def test_parse_ashby(load_fixture) -> None:
    jobs = parse_ashby(load_fixture("ashby.json"), token="openai", label="OpenAI", now=NOW)
    assert len(jobs) == 2
    assert jobs[0].role_category == "ai_ml"
    assert jobs[0].region == "us"
    assert jobs[1].role_category == "product"
    assert jobs[1].work_mode == "remote"


def test_parse_smartrecruiters(load_fixture) -> None:
    jobs = parse_smartrecruiters(
        load_fixture("smartrecruiters.json"), token="visa", label="Visa", now=NOW
    )
    assert len(jobs) == 1
    assert jobs[0].role_category == "security"
    assert jobs[0].region == "india"
    assert jobs[0].location == "Bengaluru, Karnataka, India"
    assert jobs[0].apply_url.endswith("/visa/sr-123") or "sr-123" in jobs[0].apply_url


def test_parse_arbeitnow(load_fixture) -> None:
    jobs = parse_arbeitnow(load_fixture("arbeitnow.json"), now=NOW)
    assert len(jobs) == 1
    assert jobs[0].work_mode == "hybrid"
    assert jobs[0].region == "eu"
    assert {"python", "django", "docker"} <= set(jobs[0].tags)


def test_parse_remoteok_skips_legal_notice(load_fixture) -> None:
    jobs = parse_remoteok(load_fixture("remoteok.json"), now=NOW)
    assert len(jobs) == 1
    assert jobs[0].company == "Acme Remote"
    assert jobs[0].role_category == "fullstack"
    assert (jobs[0].salary_min, jobs[0].salary_max) == (90_000, 130_000)
    assert jobs[0].source_url.startswith("https://remoteok.com")


def test_parse_jobicy(load_fixture) -> None:
    jobs = parse_jobicy(load_fixture("jobicy.json"), now=NOW)
    assert len(jobs) == 1
    assert jobs[0].role_category == "devops"
    assert jobs[0].region == "eu"
    assert jobs[0].salary_currency == "EUR"


def test_parse_rss_wwr(load_fixture) -> None:
    jobs = parse_rss(
        load_fixture("wwr.rss"), source="wwr", label="We Work Remotely", now=NOW
    )
    assert len(jobs) == 1
    assert jobs[0].company == "Acme Corp"
    assert jobs[0].title == "Senior Frontend Engineer"
    assert jobs[0].work_mode == "remote"
    assert jobs[0].region == "global"
    assert {"react", "typescript", "tailwind"} <= set(jobs[0].tags)


async def test_greenhouse_fetch_records_etag(load_fixture) -> None:
    payload = load_fixture("greenhouse.json")
    requests: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        requests.append(request)
        return httpx.Response(200, json=payload, headers={"ETag": 'W/"abc"'})

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as raw:
        client = HttpClient(client=raw)
        adapter = GreenhouseAdapter("stripe", "Stripe")
        cache: dict[str, dict[str, str | None]] = {}
        result = await adapter.fetch(client, cache=cache, now=NOW)

    assert result.count == 2
    assert result.status == "ok"
    assert cache[adapter.url]["etag"] == 'W/"abc"'
    assert len(requests) == 1


async def test_etag_not_modified_short_circuits(load_fixture) -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        assert request.headers["If-None-Match"] == '"abc"'
        return httpx.Response(304)

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as raw:
        client = HttpClient(client=raw)
        adapter = GreenhouseAdapter("stripe", "Stripe")
        cache = {adapter.url: {"etag": '"abc"', "last_modified": None}}
        result = await adapter.fetch(client, cache=cache, now=NOW)

    assert result.not_modified is True
    assert result.status == "not_modified"
    assert result.jobs == []


async def test_feed_adapter_rss_fetch(load_fixture) -> None:
    rss = load_fixture("wwr.rss")

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, text=rss, headers={"ETag": '"rss"'})

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as raw:
        client = HttpClient(client=raw)
        adapter = FeedAdapter(
            key="feed:wwr",
            kind="wwr",
            url="https://weworkremotely.com/feed.rss",
            label="We Work Remotely",
        )
        result = await adapter.fetch(client, cache={}, now=NOW)

    assert result.count == 1
    assert result.key == "feed:wwr"


def test_default_user_agent_is_explicit() -> None:
    assert "JobotRadar/1.0" in DEFAULT_USER_AGENT
