"""Japan Dev and Web3.career adapter parsing tests."""

from __future__ import annotations

import json
from datetime import UTC, datetime
from typing import Any

import httpx

from jobot_scraper.adapters import build_adapter
from jobot_scraper.adapters.japandev import (
    JapanDevAdapter,
    deref,
    parse_japandev,
)
from jobot_scraper.adapters.web3career import Web3CareerAdapter, parse_web3career
from jobot_scraper.http import HttpClient

NOW = datetime(2026, 12, 15, 20, 15, 0, tzinfo=UTC)


def _nuxt_payload(value: Any) -> list[Any]:
    raw: list[Any] = []

    def encode(item: Any) -> int:
        index = len(raw)
        raw.append(None)
        if isinstance(item, dict):
            raw[index] = {key: encode(child) for key, child in item.items()}
        elif isinstance(item, list):
            raw[index] = [encode(child) for child in item]
        else:
            raw[index] = item
        return index

    encode(value)
    return raw


def _nuxt_html(payload: Any) -> str:
    raw = _nuxt_payload(payload)
    return (
        "<html><body>"
        '<script id="__NUXT_DATA__" type="application/json">'
        f"{json.dumps(raw)}"
        "</script></body></html>"
    )


def _sample_payload() -> dict[str, Any]:
    rich_worldwide = {
        "id": "job-worldwide",
        "slug": "senior-python-engineer",
        "title": "Senior Python Engineer",
        "company_name": "Acme KK",
        "company": {"slug": "acme-kk", "name": "Acme KK"},
        "remote_level": "remote_level_full_worldwide",
        "candidate_location": "candidate_location_anywhere",
        "sponsors_visas": True,
        "is_japanese_only": False,
        "japanese_level": "Not Required",
        "english_level": "Fluent",
        "is_internship": False,
        "salary_min": 8_000_000,
        "salary_max": 12_000_000,
        "skill_names": ["Python", "Django"],
        "company_tag_names": ["Fintech"],
        "intro": "Build things",
        "requirements": "<p>Experienced Python</p>",
        "benefits": "Great benefits",
        "details": "Tokyo office",
        "application_url": "https://apply.example.com/worldwide?utm_source=x",
    }
    thin_worldwide = {
        "id": "job-worldwide",
        "slug": "senior-python-engineer",
        "title": "Senior Python Engineer",
        "company_name": "Acme KK",
        "remote_level": "remote_level_full_worldwide",
    }
    japan_only = {
        "id": "job-japan",
        "slug": "backend-engineer",
        "title": "Backend Engineer",
        "company_name": "Sakura Tech",
        "company": {"slug": "sakura-tech"},
        "remote_level": "remote_level_full_japan",
        "candidate_location": "candidate_location_japan_only",
        "sponsors_visas": False,
        "is_japanese_only": True,
        "japanese_level": "Business Level",
        "english_level": "Conversational",
        "is_internship": False,
        "salary_min": "6000000",
        "salary_max": "9000000",
        "skill_names": [{"name": "Go"}],
    }
    apply_anywhere = {
        "id": "job-anywhere",
        "slug": "frontend-engineer",
        "title": "Frontend Engineer",
        "company_name": "Global KK",
        "company": {"slug": "global-kk"},
        "remote_level": "remote_level_full_japan",
        "candidate_location": "candidate_location_anywhere",
        "sponsors_visas": True,
        "japanese_level": "Not Required",
        "is_internship": False,
    }
    internship = {
        "id": "job-intern",
        "slug": "engineering-intern",
        "title": "Engineering Intern",
        "company_name": "Intern KK",
        "company": {"name": "Intern KK"},
        "remote_level": "remote_level_around_office",
        "candidate_location": "candidate_location_japan_only",
        "is_internship": True,
        "japanese_level": "N3",
        "salary_min": 3_000_000,
        "salary_max": 3_500_000,
    }
    noise = {
        "slug": "noise-job",
        "company_name": "Noise",
        "title": "Noise Engineer",
        "_highlightResult": {"title": {"value": "Noise Engineer"}},
        "_snippetResult": {"title": {"value": "Noise"}},
    }
    return {
        "data": [
            thin_worldwide,
            rich_worldwide,
            noise,
            japan_only,
            apply_anywhere,
            internship,
        ]
    }


def test_deref_handles_value_wrappers_and_cycles() -> None:
    raw: list[Any] = [{"self": 0}, "ok"]
    assert deref({"value": 1}, raw) == "ok"
    resolved = deref(raw[0], raw)
    assert isinstance(resolved, dict)
    assert "self" in resolved


def test_parse_japandev_worldwide_visa_and_dedupe() -> None:
    jobs = parse_japandev(_nuxt_html(_sample_payload()), now=NOW)
    assert len(jobs) == 4
    worldwide = next(job for job in jobs if job.external_id == "job-worldwide")
    assert worldwide.source == "japandev"
    assert worldwide.title == "Senior Python Engineer"
    assert worldwide.company == "Acme KK"
    assert worldwide.company_slug == "acme-kk"
    assert worldwide.work_mode == "remote"
    assert worldwide.region == "global"
    assert worldwide.apply_url == "https://apply.example.com/worldwide"
    assert "utm_source" not in worldwide.apply_url
    assert (
        worldwide.source_url
        == "https://japan-dev.com/jobs/acme-kk/senior-python-engineer"
    )
    assert {"worldwide-remote", "visa-sponsorship", "python", "django", "fintech"} <= set(
        worldwide.tags
    )
    assert "japanese-required" not in worldwide.tags
    assert (worldwide.salary_min, worldwide.salary_max, worldwide.salary_currency) == (
        8_000_000,
        12_000_000,
        "JPY",
    )
    assert "Remote level:" in worldwide.description_html
    assert "Candidate location:" in worldwide.description_html
    assert "Visa sponsorship: Yes" in worldwide.description_html
    assert "Experienced Python" in worldwide.description_html
    assert "Build things" in worldwide.description_html


def test_parse_japandev_japan_only_internship_and_japanese_required() -> None:
    jobs = parse_japandev(_nuxt_html(_sample_payload()), now=NOW)
    japan = next(job for job in jobs if job.external_id == "job-japan")
    assert japan.work_mode == "remote"
    assert japan.region == "apac"
    assert "japanese-required" in japan.tags
    assert "visa-sponsorship" not in japan.tags
    assert (japan.salary_min, japan.salary_max, japan.salary_currency) == (
        6_000_000,
        9_000_000,
        "JPY",
    )
    assert "go" in japan.tags
    assert "Business Level" in japan.description_html
    assert "Visa sponsorship: No" in japan.description_html

    intern = next(job for job in jobs if job.external_id == "job-intern")
    assert intern.work_mode == "hybrid"
    assert intern.region == "apac"
    assert intern.experience_level == "internship"
    assert {"internship", "japanese-required"} <= set(intern.tags)
    assert intern.company_slug == "intern-kk"


def test_parse_japandev_apply_from_anywhere() -> None:
    jobs = parse_japandev(_nuxt_html(_sample_payload()), now=NOW)
    anywhere = next(job for job in jobs if job.external_id == "job-anywhere")
    assert anywhere.work_mode == "remote"
    assert anywhere.region == "global"
    assert "apply-from-anywhere" in anywhere.tags
    assert "Apply from anywhere" in anywhere.location
    assert "Apply from anywhere" in anywhere.description_html
    assert anywhere.company_slug == "global-kk"
    assert (
        anywhere.source_url
        == "https://japan-dev.com/jobs/global-kk/frontend-engineer"
    )
    assert anywhere.apply_url == anywhere.source_url


async def test_japandev_adapter_fetch_parses_html() -> None:
    html = _nuxt_html(_sample_payload())

    def handler(request: httpx.Request) -> httpx.Response:
        assert str(request.url) == "https://japan-dev.com/remote-jobs-in-japan"
        return httpx.Response(200, text=html, headers={"ETag": '"jd"'})

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as raw:
        client = HttpClient(client=raw)
        adapter = JapanDevAdapter("remote", "Japan Dev (Remote)")
        cache: dict[str, dict[str, Any]] = {}
        result = await adapter.fetch(client, cache=cache, now=NOW)

    assert result.key == "japandev:remote"
    assert result.status == "ok"
    assert result.count == 4
    assert cache[adapter.url]["etag"] == '"jd"'


def test_japandev_token_url_and_slug_honored() -> None:
    assert JapanDevAdapter("remote").url == "https://japan-dev.com/remote-jobs-in-japan"
    assert (
        JapanDevAdapter("https://japan-dev.com/jobs-in-osaka").url
        == "https://japan-dev.com/jobs-in-osaka"
    )
    assert (
        JapanDevAdapter("jobs-in-osaka").url == "https://japan-dev.com/jobs-in-osaka"
    )
    assert JapanDevAdapter("/jobs-in-kyoto").url == "https://japan-dev.com/jobs-in-kyoto"
    # An explicit url still wins over the token-derived URL.
    assert (
        JapanDevAdapter("jobs-in-osaka", url="https://example.com/listings").url
        == "https://example.com/listings"
    )


async def test_web3career_token_unset_skips_cleanly(monkeypatch) -> None:
    monkeypatch.delenv("WEB3_CAREER_TOKEN", raising=False)

    def handler(request: httpx.Request) -> httpx.Response:
        raise AssertionError("no request expected without token")

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as raw:
        client = HttpClient(client=raw)
        adapter = Web3CareerAdapter("remote", "Web3.career (Remote)")
        result = await adapter.fetch(client, cache={}, now=NOW)
        assert result.key == "web3career:remote"
        assert result.status == "not_modified"
        assert result.not_modified is True
        assert result.count == 0
        assert result.jobs == []
        assert result.error is None

    monkeypatch.setenv("WEB3_CAREER_TOKEN", "   ")
    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as raw:
        client = HttpClient(client=raw)
        adapter = Web3CareerAdapter("remote", "Web3.career (Remote)")
        result = await adapter.fetch(client, cache={}, now=NOW)
    assert result.status == "not_modified"
    assert result.count == 0


async def test_web3career_token_set_fetches_and_parses(monkeypatch) -> None:
    monkeypatch.setenv("WEB3_CAREER_TOKEN", "tok123")
    payload = [
        {"metadata": "ignored"},
        "not-a-dict",
        {"title": "Metadata only", "count": 3},
        {
            "title": "Solidity Engineer",
            "company": "Chain Labs",
            "location": "Remote",
            "url": "https://web3.career/solidity-engineer",
            "apply_url": "https://apply.chainlabs.io/1",
            "description": "<p>Build Solidity contracts</p>",
            "tags": ["solidity", "rust"],
            "date": "2025-02-03",
        },
        {
            "title": "Rust Engineer",
            "company": "ZK Co",
            "location": "Worldwide",
            "url": "https://web3.career/rust-engineer",
            "description": "Rust ZK work",
            "tags": "rust, zk",
            "date_epoch": 1765836000,
        },
    ]
    requests: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        requests.append(request)
        return httpx.Response(200, json=payload, headers={"ETag": '"w3"'})

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as raw:
        client = HttpClient(client=raw)
        adapter = Web3CareerAdapter("remote", "Web3.career (Remote)")
        result = await adapter.fetch(client, cache={}, now=NOW)

    assert len(requests) == 1
    request = requests[0]
    assert request.url.host == "web3.career"
    assert request.url.path == "/api/v1"
    assert request.url.params["token"] == "tok123"
    assert request.url.params["remote"] == "true"
    assert request.url.params["limit"] == "100"
    assert result.status == "ok"
    assert result.count == 2
    first, second = result.jobs
    assert first.source == "web3career"
    assert first.title == "Solidity Engineer"
    assert first.company == "Chain Labs"
    assert first.location == "Remote"
    assert first.apply_url == "https://apply.chainlabs.io/1"
    assert first.source_url == "https://web3.career/solidity-engineer"
    assert {"web3", "solidity", "rust"} <= set(first.tags)
    assert "Solidity contracts" in first.description_html
    assert first.posted_at.startswith("2025-02-03")
    assert second.apply_url == "https://web3.career/rust-engineer"
    assert second.source_url == "https://web3.career/rust-engineer"
    assert {"web3", "rust", "zk"} <= set(second.tags)
    assert second.posted_at == "2025-12-15T22:00:00Z"


def test_parse_web3career_skips_incomplete_items() -> None:
    jobs = parse_web3career(
        [
            {"title": "No URL"},
            {"apply_url": "https://example.com/no-title"},
            {"title": "Valid", "url": "https://example.com/valid"},
        ],
        now=NOW,
    )
    assert len(jobs) == 1
    assert jobs[0].title == "Valid"


async def test_web3career_token_sent_via_params_not_cache_key(monkeypatch) -> None:
    monkeypatch.setenv("WEB3_CAREER_TOKEN", "tok123SECRET")
    requests: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        requests.append(request)
        return httpx.Response(
            200,
            json=[{"title": "Rust Engineer", "url": "https://example.com/rust"}],
            headers={"ETag": '"w3"'},
        )

    cache: dict[str, dict[str, Any]] = {}
    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as raw:
        client = HttpClient(client=raw)
        adapter = Web3CareerAdapter("remote", "Web3.career (Remote)")
        result = await adapter.fetch(client, cache=cache, now=NOW)

    assert result.status == "ok"
    assert requests[0].url.params["token"] == "tok123SECRET"
    assert "tok123SECRET" not in adapter.url
    assert cache
    assert all("tok123SECRET" not in key for key in cache)
    assert all("tok123SECRET" not in str(value) for value in cache.values())


async def test_web3career_error_redacts_token(monkeypatch) -> None:
    monkeypatch.setenv("WEB3_CAREER_TOKEN", "tok123SECRET")

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(401, text="bad token=tok123SECRET")

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as raw:
        client = HttpClient(client=raw, max_retries=0)
        adapter = Web3CareerAdapter("remote", "Web3.career (Remote)")
        cache: dict[str, dict[str, Any]] = {}
        result = await adapter.fetch(client, cache=cache, now=NOW)

    assert result.status == "error"
    assert "tok123SECRET" not in (result.error or "")
    assert "tok123SECRET" not in str(cache)


def test_new_adapters_registered() -> None:
    assert build_adapter("japandev", "remote").key == "japandev:remote"
    assert build_adapter("web3career", "remote").key == "web3career:remote"
