"""Unit tests for ATS API and JSON-LD job enrichment (all HTTP mocked)."""

from __future__ import annotations

import json
from typing import Any

import httpx
import pytest

from jobot_scraper.enrich import (
    AtsTarget,
    EnrichedFields,
    enrich_jobs,
    needs_enrichment,
    parse_ats_target,
    parse_jsonld_jobposting,
)
from jobot_scraper.http import HttpResult
from jobot_scraper.models import NormalizedJob

RICH_HTML = (
    "<p>"
    + "Build reliable backend services with Python, PostgreSQL, and distributed systems. " * 5
    + "</p>"
)


def make_job(
    apply_url: str = "https://careers.example.com/jobs/1",
    *,
    source: str = "simplify_newgrad",
    description_html: str = "",
    location: str = "Remote",
    experience_level: str = "entry",
    tags: list[str] | None = None,
    external_id: str = "ext-1",
    title: str = "Software Engineer",
    company: str = "Acme",
    source_url: str = "",
    **overrides: Any,
) -> NormalizedJob:
    return NormalizedJob.build(
        source=source,  # type: ignore[arg-type]
        title=title,
        company=company,
        apply_url=apply_url,
        source_url=source_url,
        external_id=external_id,
        location=location,
        description_html=description_html,
        experience_level=experience_level,  # type: ignore[arg-type]
        tags=tags if tags is not None else ["python"],
        **overrides,
    )


def status_error(status: int, url: str = "https://example.com", headers=None) -> Exception:
    request = httpx.Request("GET", url)
    response = httpx.Response(status, request=request, headers=headers or {})
    return httpx.HTTPStatusError(
        f"status {status}", request=request, response=response
    )


class FakeClient:
    def __init__(self, handler):
        self.handler = handler
        self.calls: list[str] = []

    async def get(self, url: str, **kwargs: Any) -> HttpResult:
        self.calls.append(url)
        result = self.handler(url)
        if isinstance(result, Exception):
            raise result
        if isinstance(result, HttpResult):
            return result
        if isinstance(result, tuple):
            status, text = result
            return HttpResult(status=status, text=text)
        return HttpResult(status=200, text=str(result))


def ld_page(payload: Any) -> str:
    return (
        "<!doctype html><html><head>"
        f'<script type="application/ld+json">{json.dumps(payload)}</script>'
        "</head><body></body></html>"
    )


async def test_needs_enrichment_description_and_location_rules() -> None:
    sparse = make_job(description_html="<p>Short</p>", location="Austin, TX")
    assert needs_enrichment(sparse) is True

    rich = make_job(description_html=RICH_HTML, location="Austin, TX")
    assert needs_enrichment(rich) is False

    for generic in ("", "multiple", "Multiple Locations", "unknown"):
        job = rich.model_copy(update={"location": generic})
        assert needs_enrichment(job) is True

    assert needs_enrichment(rich.model_copy(update={"location": "Remote"})) is False

    long_snippet = make_job(description_html="<p>" + "x" * 119 + "</p>", location="Remote")
    assert needs_enrichment(long_snippet) is True
    enough = make_job(description_html="<p>" + "x" * 120 + "</p>", location="Remote")
    assert needs_enrichment(enough) is False


@pytest.mark.parametrize(
    ("url", "expected"),
    [
        (
            "https://boards.greenhouse.io/acme/jobs/123",
            AtsTarget("greenhouse", "acme", "123"),
        ),
        (
            "https://job-boards.greenhouse.io/acme/jobs/456?gh_src=abc",
            AtsTarget("greenhouse", "acme", "456"),
        ),
        (
            "https://job-boards.eu.greenhouse.io/acme/jobs/789",
            AtsTarget("greenhouse", "acme", "789"),
        ),
        (
            "https://boards.greenhouse.io/acme?gh_jid=999",
            AtsTarget("greenhouse", "acme", "999"),
        ),
        (
            "https://boards.greenhouse.io/embed/job_app?for=acme&gh_jid=321",
            AtsTarget("greenhouse", "acme", "321"),
        ),
        (
            "https://jobs.lever.co/globex/abc-def",
            AtsTarget("lever", "globex", "abc-def"),
        ),
        (
            "https://jobs.ashbyhq.com/initech/ashby-id-1",
            AtsTarget("ashby", "initech", "ashby-id-1"),
        ),
        (
            "https://apply.workable.com/workco/j/81B46579FE/",
            AtsTarget("workable", "workco", "81B46579FE"),
        ),
        (
            "https://jobs.smartrecruiters.com/SmartCo/744000012345678",
            AtsTarget("smartrecruiters", "SmartCo", "744000012345678"),
        ),
    ],
)
def test_parse_ats_target_variants(url: str, expected: AtsTarget) -> None:
    target = parse_ats_target(url)
    assert target == expected
    assert isinstance(target, AtsTarget)
    assert tuple(target) == tuple(expected)
    assert target.platform == expected.ats


def test_parse_ats_target_rejects_non_ats_and_incomplete_urls() -> None:
    assert parse_ats_target("") is None
    assert parse_ats_target("https://careers.example.com/jobs/123") is None
    assert parse_ats_target("https://boards.greenhouse.io/acme") is None
    assert parse_ats_target("https://jobs.lever.co/globex") is None
    assert parse_ats_target("https://jobs.ashbyhq.com/initech") is None
    assert parse_ats_target("https://apply.workable.com/workco/jobs/abc") is None
    assert parse_ats_target("https://jobs.smartrecruiters.com/SmartCo") is None


async def test_greenhouse_enrichment_extracts_fields_and_preserves_identity() -> None:
    job = make_job(
        "https://job-boards.greenhouse.io/acme/jobs/123",
        source="simplify_internships",
        experience_level="internship",
        location="Unknown",
        tags=["python", "internship"],
        external_id="gh-ext-1",
    )
    payload = {
        "id": 123,
        "content": RICH_HTML + "<p>Greenhouse body</p>",
        "location": {"name": "Austin, TX, United States"},
        "updated_at": "2026-02-01T10:00:00-05:00",
    }
    client = FakeClient(
        lambda url: HttpResult(status=200, text=json.dumps(payload))
    )

    updated, stats = await enrich_jobs([job], client)  # type: ignore[arg-type]

    assert client.calls == [
        "https://boards-api.greenhouse.io/v1/boards/acme/jobs/123"
    ]
    enriched = updated[0]
    assert "Greenhouse body" in enriched.description_html
    assert enriched.location == "Austin, TX, United States"
    assert enriched.posted_at == "2026-02-01T15:00:00Z"
    assert enriched.source == "simplify_internships"
    assert enriched.experience_level == "internship"
    assert enriched.apply_url == job.apply_url
    assert enriched.source_url == job.source_url
    assert enriched.external_id == "gh-ext-1"
    assert set(job.tags).issubset(enriched.tags)
    assert stats == {
        "attempted": 1,
        "enriched": 1,
        "ats_enriched": 1,
        "jsonld_enriched": 0,
        "skipped_blocked": 0,
        "failed": 0,
    }


async def test_lever_enrichment_extracts_description_lists_salary_and_work_mode() -> None:
    job = make_job(
        "https://jobs.lever.co/globex/lever-1",
        source="speedyapply",
        experience_level="fresher",
        location="Multiple",
    )
    payload = {
        "text": "Backend Engineer",
        "description": "<p>Build APIs in Python.</p>",
        "lists": [
            {"text": "Requirements", "content": "<li>3+ years Python</li>"},
            {"text": "Nice to have", "content": "Kubernetes"},
        ],
        "additional": "<p>Benefits include health insurance.</p>",
        "categories": {"location": "New York, NY"},
        "workplaceType": "hybrid",
        "salaryRange": {"min": 120000, "max": 150000, "currency": "usd"},
        "createdAt": 1770000000000,
    }
    client = FakeClient(lambda url: HttpResult(status=200, text=json.dumps(payload)))

    updated, stats = await enrich_jobs([job], client)  # type: ignore[arg-type]

    assert client.calls == ["https://api.lever.co/v0/postings/globex/lever-1"]
    enriched = updated[0]
    assert "Build APIs in Python" in enriched.description_html
    assert "Requirements" in enriched.description_html
    assert "3+ years Python" in enriched.description_html
    assert "Kubernetes" in enriched.description_html
    assert "health insurance" in enriched.description_html
    assert enriched.location == "New York, NY"
    assert enriched.work_mode == "hybrid"
    assert enriched.salary_min == 120000
    assert enriched.salary_max == 150000
    assert enriched.salary_currency == "USD"
    assert enriched.posted_at.startswith("2026-")
    assert enriched.source == "speedyapply"
    assert enriched.experience_level == "fresher"
    assert stats["ats_enriched"] == 1


async def test_ashby_board_is_cached_per_slug_and_matches_by_id_or_job_url() -> None:
    first = make_job(
        "https://jobs.ashbyhq.com/ashco/ashby-one",
        source="vanshb",
        location="Unknown",
    )
    second = make_job(
        "https://jobs.ashbyhq.com/ashco/ashby-two",
        source="vanshb",
        location="Unknown",
    )
    board = {
        "jobs": [
            {
                "id": "ashby-one",
                "jobUrl": "https://jobs.ashbyhq.com/ashco/ashby-one",
                "descriptionHtml": "<p>Role one description that is rich enough.</p>",
                "location": "Berlin",
                "secondaryLocations": [{"location": "London, UK"}],
                "isRemote": False,
                "workplaceType": "Hybrid",
                "compensation": {
                    "compensationTiers": [
                        {
                            "components": [
                                {
                                    "compensationType": "Salary",
                                    "currencyCode": "EUR",
                                    "minValue": 80000,
                                    "maxValue": 100000,
                                }
                            ]
                        }
                    ]
                },
                "publishedAt": "2026-03-01T09:30:00Z",
            },
            {
                "id": "internal-two",
                "jobUrl": "https://jobs.ashbyhq.com/ashco/ashby-two",
                "descriptionHtml": "<p>Role two description that is rich enough.</p>",
                "location": "Paris",
                "isRemote": False,
                "workplaceType": "Onsite",
            },
        ]
    }
    client = FakeClient(lambda url: HttpResult(status=200, text=json.dumps(board)))

    updated, stats = await enrich_jobs([first, second], client)  # type: ignore[arg-type]

    board_calls = [url for url in client.calls if "api.ashbyhq.com" in url]
    assert board_calls == [
        "https://api.ashbyhq.com/posting-api/job-board/ashco"
    ]
    assert len(client.calls) == 1
    assert updated[0].location == "Berlin; London, UK"
    assert updated[0].work_mode == "hybrid"
    assert updated[0].salary_min == 80000
    assert updated[0].salary_max == 100000
    assert updated[0].salary_currency == "EUR"
    assert updated[1].location == "Paris"
    assert updated[1].work_mode == "onsite"
    assert "Role two" in updated[1].description_html
    assert updated[0].posted_at == "2026-03-01T09:30:00Z"
    assert stats["ats_enriched"] == 2
    assert stats["enriched"] == 2


async def test_workable_account_is_cached_per_slug_and_matches_shortcode_or_url() -> None:
    first = make_job(
        "https://apply.workable.com/workco/j/ABC123",
        location="Multiple",
    )
    second = make_job(
        "https://apply.workable.com/workco/j/DEF456",
        location="Multiple",
    )
    board = {
        "jobs": [
            {
                "shortcode": "ABC123",
                "title": "Engineer One",
                "description": "<p>Workable description one.</p>",
                "locations": [
                    {"city": "London", "region": "England", "country": "United Kingdom"}
                ],
                "telecommuting": True,
                "published": "2026-01-10T08:00:00Z",
            },
            {
                "title": "Engineer Two",
                "url": "https://apply.workable.com/workco/j/DEF456/",
                "description": "<p>Workable description two.</p>",
                "location": {
                    "city": "Toronto",
                    "region": "Ontario",
                    "country": "Canada",
                },
                "telecommuting": False,
                "workplace": "hybrid",
                "published": "2026-01-11T08:00:00Z",
            },
        ]
    }
    client = FakeClient(lambda url: HttpResult(status=200, text=json.dumps(board)))

    updated, stats = await enrich_jobs([first, second], client)  # type: ignore[arg-type]

    assert client.calls == [
        "https://apply.workable.com/api/v1/widget/accounts/workco"
    ]
    assert updated[0].location == "London, England, United Kingdom"
    assert updated[0].work_mode == "remote"
    assert "Workable description one" in updated[0].description_html
    assert updated[1].location == "Toronto, Ontario, Canada"
    assert updated[1].work_mode == "hybrid"
    assert "Workable description two" in updated[1].description_html
    assert updated[0].posted_at == "2026-01-10T08:00:00Z"
    assert stats["ats_enriched"] == 2


async def test_smartrecruiters_extracts_sections_location_and_hybrid() -> None:
    job = make_job(
        "https://jobs.smartrecruiters.com/SmartCo/744000012345678",
        location="unknown",
    )
    payload = {
        "id": "744000012345678",
        "name": "Platform Engineer",
        "releasedDate": "2026-04-02T12:00:00Z",
        "location": {
            "city": "Paris",
            "region": "Ile-de-France",
            "country": "France",
            "remote": False,
            "hybrid": True,
        },
        "jobAd": {
            "sections": {
                "companyDescription": {
                    "title": "About Acme",
                    "text": "<p>Acme builds tools.</p>",
                },
                "jobDescription": {
                    "title": "The Role",
                    "text": "<p>Own the platform.</p>",
                },
                "qualifications": {
                    "title": "Requirements",
                    "text": "<ul><li>Python</li></ul>",
                },
                "additionalInformation": {
                    "title": "Perks",
                    "text": "<p>Remote-friendly team.</p>",
                },
            }
        },
    }
    client = FakeClient(lambda url: HttpResult(status=200, text=json.dumps(payload)))

    updated, stats = await enrich_jobs([job], client)  # type: ignore[arg-type]

    assert client.calls == [
        "https://api.smartrecruiters.com/v1/companies/SmartCo/postings/744000012345678"
    ]
    enriched = updated[0]
    assert "Acme builds tools" in enriched.description_html
    assert "Own the platform" in enriched.description_html
    assert "Python" in enriched.description_html
    assert "Remote-friendly team" in enriched.description_html
    assert enriched.location == "Paris, Ile-de-France, France"
    assert enriched.work_mode == "hybrid"
    assert enriched.posted_at == "2026-04-02T12:00:00Z"
    assert stats["ats_enriched"] == 1


async def test_jsonld_graph_fallback_enriches_and_preserves_source_fields() -> None:
    job = make_job(
        "https://careers.example.com/jobs/123",
        source="simplify_newgrad",
        experience_level="fresher",
        external_id="keep-ext-9",
        tags=["python", "backend"],
        location="Unknown",
    )
    page = ld_page(
        {
            "@context": "https://schema.org",
            "@graph": [
                {"@type": "Organization", "name": "Acme"},
                {
                    "@type": "JobPosting",
                    "title": "Backend Engineer",
                    "description": RICH_HTML,
                    "datePosted": "2026-01-15T12:00:00Z",
                    "jobLocationType": "TELECOMMUTE",
                    "jobLocation": {
                        "@type": "Place",
                        "address": {
                            "@type": "PostalAddress",
                            "addressLocality": "Toronto",
                            "addressRegion": "ON",
                            "addressCountry": {"@type": "Country", "name": "Canada"},
                        },
                    },
                    "baseSalary": {
                        "@type": "MonetaryAmount",
                        "currency": "CAD",
                        "value": {
                            "@type": "QuantitativeValue",
                            "minValue": 90000,
                            "maxValue": 120000,
                            "unitText": "YEAR",
                        },
                    },
                },
            ],
        }
    )
    client = FakeClient(lambda url: HttpResult(status=200, text=page))

    updated, stats = await enrich_jobs([job], client)  # type: ignore[arg-type]

    assert client.calls == ["https://careers.example.com/jobs/123"]
    enriched = updated[0]
    assert "Build reliable backend services" in enriched.description_html
    assert enriched.location == "Toronto, ON, Canada"
    assert enriched.work_mode == "remote"
    assert enriched.salary_min == 90000
    assert enriched.salary_max == 120000
    assert enriched.salary_currency == "CAD"
    assert enriched.posted_at == "2026-01-15T12:00:00Z"
    assert enriched.source == "simplify_newgrad"
    assert enriched.apply_url == job.apply_url
    assert enriched.source_url == job.source_url
    assert enriched.external_id == "keep-ext-9"
    assert enriched.experience_level == "fresher"
    assert set(job.tags).issubset(enriched.tags)
    assert stats == {
        "attempted": 1,
        "enriched": 1,
        "ats_enriched": 0,
        "jsonld_enriched": 1,
        "skipped_blocked": 0,
        "failed": 0,
    }


def test_parse_jsonld_handles_arrays_and_missing_or_invalid_blocks() -> None:
    payload = [
        {"@type": "WebSite", "name": "Acme"},
        {
            "@type": ["JobPosting"],
            "description": "<p>List based posting.</p>",
            "jobLocation": "Remote",
        },
    ]
    fields = parse_jsonld_jobposting(ld_page(payload))
    assert isinstance(fields, EnrichedFields)
    assert fields.description_html == "<p>List based posting.</p>"
    assert fields.location == "Remote"

    assert parse_jsonld_jobposting("<html><body>No JSON-LD</body></html>") is None
    broken = (
        "<html><head>"
        '<script type="application/ld+json">{not valid json</script>'
        "</head></html>"
    )
    assert parse_jsonld_jobposting(broken) is None
    other_type = ld_page({"@type": "Organization", "name": "Acme"})
    assert parse_jsonld_jobposting(other_type) is None


async def test_cloudflare_challenge_and_blocked_statuses_are_skipped_without_retry() -> None:
    challenge_html = (
        "<html><head><title>Just a moment...</title></head>"
        "<body><script src='https://challenges.cloudflare.com/turnstile'></script></body></html>"
    )
    challenge_job = make_job("https://careers.example.com/jobs/challenge")
    client = FakeClient(lambda url: HttpResult(status=200, text=challenge_html))
    updated, stats = await enrich_jobs([challenge_job], client)  # type: ignore[arg-type]
    assert updated[0] == challenge_job
    assert client.calls == ["https://careers.example.com/jobs/challenge"]
    assert stats["skipped_blocked"] == 1
    assert stats["enriched"] == 0
    assert stats["failed"] == 0

    cf_job = make_job("https://careers.example.com/jobs/cf-header")
    normal_html = HttpResult(status=200, text="<html><body>Normal page</body></html>")
    normal_html.headers = {"cf-mitigated": "challenge"}  # type: ignore[attr-defined]
    client = FakeClient(lambda url: normal_html)
    _, stats = await enrich_jobs([cf_job], client)  # type: ignore[arg-type]
    assert stats["skipped_blocked"] == 1
    assert len(client.calls) == 1


@pytest.mark.parametrize("status", [403, 429, 500, 502, 503])
async def test_blocked_http_statuses_skip_immediately(status: int) -> None:
    job = make_job("https://careers.example.com/jobs/blocked")
    client = FakeClient(lambda url: status_error(status, url))
    updated, stats = await enrich_jobs([job], client)  # type: ignore[arg-type]
    assert updated[0] == job
    assert client.calls == ["https://careers.example.com/jobs/blocked"]
    assert stats["skipped_blocked"] == 1
    assert stats["failed"] == 0
    assert stats["attempted"] == 1


async def test_blocked_ats_does_not_attempt_jsonld_fallback() -> None:
    job = make_job("https://boards.greenhouse.io/acme/jobs/123")
    client = FakeClient(lambda url: status_error(429, url))
    updated, stats = await enrich_jobs([job], client)  # type: ignore[arg-type]
    assert updated[0] == job
    assert client.calls == [
        "https://boards-api.greenhouse.io/v1/boards/acme/jobs/123"
    ]
    assert stats["skipped_blocked"] == 1
    assert stats["failed"] == 0


async def test_non_html_jsonld_response_counts_as_failed() -> None:
    job = make_job("https://careers.example.com/jobs/plain")
    client = FakeClient(lambda url: HttpResult(status=200, text='{"not":"html"}'))
    updated, stats = await enrich_jobs([job], client)  # type: ignore[arg-type]
    assert updated[0] == job
    assert client.calls == ["https://careers.example.com/jobs/plain"]
    assert stats["failed"] == 1
    assert stats["skipped_blocked"] == 0


async def test_rich_description_is_not_overwritten_and_specific_location_is_preserved() -> None:
    original = make_job(
        "https://boards.greenhouse.io/acme/jobs/1",
        description_html=RICH_HTML,
        location="Multiple",
    )
    payload = {
        "content": "<p>tiny</p>",
        "location": {"name": "Austin, TX"},
    }
    client = FakeClient(lambda url: HttpResult(status=200, text=json.dumps(payload)))
    updated, stats = await enrich_jobs([original], client)  # type: ignore[arg-type]
    assert updated[0].description_html == original.description_html
    assert updated[0].location == "Austin, TX"
    assert stats["ats_enriched"] == 1

    specific = make_job(
        "https://boards.greenhouse.io/acme/jobs/2",
        description_html="",
        location="San Francisco, CA, United States",
    )
    remote_payload = {
        "content": RICH_HTML,
        "location": {"name": "Remote"},
    }
    client = FakeClient(
        lambda url: HttpResult(status=200, text=json.dumps(remote_payload))
    )
    updated, _ = await enrich_jobs([specific], client)  # type: ignore[arg-type]
    assert updated[0].location == "San Francisco, CA, United States"
    assert "Build reliable backend services" in updated[0].description_html

    generic_remote = make_job(
        "https://boards.greenhouse.io/acme/jobs/3",
        description_html="",
        location="Remote",
    )
    detailed_payload = {
        "content": RICH_HTML,
        "location": {"name": "New York, NY"},
    }
    client = FakeClient(
        lambda url: HttpResult(status=200, text=json.dumps(detailed_payload))
    )
    updated, _ = await enrich_jobs([generic_remote], client)  # type: ignore[arg-type]
    assert updated[0].location == "New York, NY"


async def test_specific_location_merging_prefers_richer_location() -> None:
    broader = make_job(
        "https://boards.greenhouse.io/acme/jobs/10",
        description_html="",
        location="United States",
    )
    payload = {"content": RICH_HTML, "location": {"name": "Austin, TX, United States"}}
    client = FakeClient(lambda url: HttpResult(status=200, text=json.dumps(payload)))
    updated, _ = await enrich_jobs([broader], client)  # type: ignore[arg-type]
    assert updated[0].location == "Austin, TX, United States"

    precise = make_job(
        "https://boards.greenhouse.io/acme/jobs/11",
        description_html="",
        location="Austin, TX, United States",
    )
    shorter_payload = {"content": RICH_HTML, "location": {"name": "Austin, TX"}}
    client = FakeClient(
        lambda url: HttpResult(status=200, text=json.dumps(shorter_payload))
    )
    updated, _ = await enrich_jobs([precise], client)  # type: ignore[arg-type]
    assert updated[0].location == "Austin, TX, United States"


async def test_ats_failed_falls_back_to_jsonld() -> None:
    job = make_job("https://boards.greenhouse.io/acme/jobs/missing")
    page = ld_page(
        {
            "@type": "JobPosting",
            "description": RICH_HTML,
            "jobLocation": {
                "@type": "Place",
                "address": {
                    "addressLocality": "Boston",
                    "addressRegion": "MA",
                    "addressCountry": "US",
                },
            },
            "baseSalary": {"currency": "USD", "value": 140000},
        }
    )

    def handler(url: str):
        if "boards-api.greenhouse.io" in url:
            return status_error(404, url)
        return HttpResult(status=200, text=page)

    client = FakeClient(handler)
    updated, stats = await enrich_jobs([job], client)  # type: ignore[arg-type]

    assert client.calls == [
        "https://boards-api.greenhouse.io/v1/boards/acme/jobs/missing",
        "https://boards.greenhouse.io/acme/jobs/missing",
    ]
    assert updated[0].location == "Boston, MA, US"
    assert updated[0].salary_min == 140000
    assert stats == {
        "attempted": 1,
        "enriched": 1,
        "ats_enriched": 0,
        "jsonld_enriched": 1,
        "skipped_blocked": 0,
        "failed": 0,
    }


async def test_limits_and_ats_prioritization() -> None:
    ats_one = make_job("https://boards.greenhouse.io/acme/jobs/1")
    ats_two = make_job("https://boards.greenhouse.io/acme/jobs/2")
    html_one = make_job("https://careers.example.com/jobs/html-1")
    html_two = make_job("https://careers.example.com/jobs/html-2")
    gh_payload = {"content": RICH_HTML, "location": {"name": "Denver, CO"}}
    page = ld_page({"@type": "JobPosting", "description": RICH_HTML})

    def handler(url: str):
        if "boards-api.greenhouse.io" in url:
            return HttpResult(status=200, text=json.dumps(gh_payload))
        return HttpResult(status=200, text=page)

    client = FakeClient(handler)
    updated, stats = await enrich_jobs(
        [html_one, ats_one, html_two, ats_two],
        client,  # type: ignore[arg-type]
        max_ats=1,
        max_jsonld=1,
    )

    assert client.calls[0].startswith("https://boards-api.greenhouse.io/")
    assert len(client.calls) == 2
    assert client.calls[1] == "https://careers.example.com/jobs/html-1"
    assert stats["attempted"] == 2
    assert stats["ats_enriched"] == 1
    assert stats["jsonld_enriched"] == 1
    assert updated[0].description_html != ""
    assert updated[1].description_html != ""
    assert updated[2] == html_two
    assert updated[3] == ats_two


async def test_enrichment_recomputes_unknown_region_role_and_experience() -> None:
    job = make_job(
        "https://boards.greenhouse.io/acme/jobs/recompute",
        title="Member of Technical Staff",
        location="Remote",
        description_html="<p>Short</p>",
        experience_level="unspecified",  # type: ignore[arg-type]
        region="global",
        role_category="uncertain",
        tags=[],
    )
    payload = {
        "content": (
            "<p>Candidates must be located in the US. Requires 6+ years of experience "
            "building Python and PostgreSQL backend services at scale.</p>"
        ),
        "location": {"name": "Remote"},
    }
    client = FakeClient(lambda url: HttpResult(status=200, text=json.dumps(payload)))

    updated, stats = await enrich_jobs([job], client)  # type: ignore[arg-type]

    assert stats["ats_enriched"] == 1
    enriched = updated[0]
    assert enriched.region == "us"
    assert enriched.experience_level == "senior"
    assert enriched.role_category == "backend"
    assert enriched.content_hash == enriched.compute_content_hash()

