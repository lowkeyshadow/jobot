"""Discovery adapter tests: Hacker News 'Who is hiring' and Y Combinator startups."""

from __future__ import annotations

from datetime import UTC, datetime

import httpx

from jobot_scraper.adapters.hn import HackerNewsHiringAdapter, parse_hn_comments
from jobot_scraper.adapters.yc import YCombinatorAdapter, select_companies
from jobot_scraper.http import HttpClient
from jobot_scraper.models import NormalizedJob
from jobot_scraper.notify import build_digest

NOW = datetime(2026, 12, 15, 20, 15, 0, tzinfo=UTC)


def test_parse_hn_comments_extracts_jobs_and_ats_tokens(load_fixture) -> None:
    jobs, discovered = parse_hn_comments(
        load_fixture("hn_comments.json"), story_id="41012345", now=NOW
    )
    assert len(jobs) == 3
    assert all(job.source == "hn" for job in jobs)
    assert {job.company for job in jobs} == {"Acme Corp", "Globex", "Stash"}
    acme = next(job for job in jobs if job.company == "Acme Corp")
    assert acme.title == "Senior Backend Engineer"
    assert acme.work_mode == "remote"
    assert acme.region == "us"
    assert "hn" in acme.tags and "whoishiring" in acme.tags
    globex = next(job for job in jobs if job.company == "Globex")
    assert globex.work_mode == "onsite"
    assert globex.region == "eu"
    stash = next(job for job in jobs if job.company == "Stash")
    assert stash.region == "global"
    assert ("greenhouse", "acme") in discovered
    assert ("lever", "globex") in discovered
    assert ("ashby", "stash") in discovered


def test_parse_hn_comments_excludes_nested_replies(load_fixture) -> None:
    jobs, _ = parse_hn_comments(
        load_fixture("hn_comments.json"), story_id="41012345", now=NOW
    )
    external_ids = {job.external_id for job in jobs}
    assert "c3" not in external_ids


def test_parse_hn_comments_cleans_long_and_prose_locations() -> None:
    payload = {
        "hits": [
            {
                "objectID": "c10",
                "parent_id": "99",
                "comment_text": (
                    "<p>BetaCo | Backend Engineer | San Francisco, CA. We are building distributed "
                    "systems with Python and Rust for global customers! | https://betaco.example.com/jobs</p>"
                ),
                "created_at_i": 1797000100,
            },
            {
                "objectID": "c11",
                "parent_id": "99",
                "comment_text": (
                    "<p>GammaCo | Platform Engineer | New York, NY / San Francisco, CA / Austin, TX / "
                    "Seattle, WA / Boston, MA / Chicago, IL / Denver, CO | https://gammaco.example.com/jobs</p>"
                ),
                "created_at_i": 1797000200,
            },
        ]
    }
    jobs, _ = parse_hn_comments(payload, story_id="99", now=NOW)
    assert len(jobs) == 2
    beta = next(j for j in jobs if j.company == "BetaCo")
    gamma = next(j for j in jobs if j.company == "GammaCo")
    assert beta.location == "San Francisco, CA"
    assert beta.region == "us"
    assert len(gamma.location) <= 80
    assert gamma.region == "us"


async def test_hn_fetch_assembles_story_comments_and_discovery(load_fixture) -> None:
    story = load_fixture("hn_story.json")
    comments = load_fixture("hn_comments.json")
    greenhouse = load_fixture("greenhouse.json")
    lever = load_fixture("lever.json")
    ashby = load_fixture("ashby.json")

    def handler(request: httpx.Request) -> httpx.Response:
        url = str(request.url)
        if "search_by_date" in url:
            return httpx.Response(200, json=story, headers={"ETag": '"story"'})
        if "/search" in url:
            return httpx.Response(200, json=comments, headers={"ETag": '"comments"'})
        if "boards-api.greenhouse.io" in url:
            return httpx.Response(200, json=greenhouse)
        if "api.lever.co" in url:
            return httpx.Response(200, json=lever)
        if "api.ashbyhq.com" in url:
            return httpx.Response(200, json=ashby)
        return httpx.Response(404)

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as raw:
        client = HttpClient(client=raw)
        adapter = HackerNewsHiringAdapter("hn", "HN Who Is Hiring")
        result = await adapter.fetch(client, cache={}, now=NOW)

    assert result.status == "ok"
    assert result.count == 9
    discovered_jobs = [
        job for job in result.jobs if job.source in {"greenhouse", "lever", "ashby"}
    ]
    assert len(discovered_jobs) == 6
    assert {job.source for job in discovered_jobs} == {"greenhouse", "lever", "ashby"}
    hn_jobs = [job for job in result.jobs if job.source == "hn"]
    assert len(hn_jobs) == 3


async def test_hn_fetch_not_modified_short_circuits(load_fixture) -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        assert request.headers["If-None-Match"] == '"story"'
        return httpx.Response(304)

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as raw:
        client = HttpClient(client=raw)
        adapter = HackerNewsHiringAdapter("hn", "HN Who Is Hiring")
        cache = {"https://hn.algolia.com/api/v1/search_by_date": {"etag": '"story"', "last_modified": None}}
        result = await adapter.fetch(client, cache=cache, now=NOW)

    assert result.not_modified is True
    assert result.jobs == []


def test_select_companies_filters_and_prioritizes(load_fixture) -> None:
    companies = select_companies(load_fixture("yc_hiring.json"), now=NOW)
    assert len(companies) == 4
    assert all(bool(company.get("isHiring")) for company in companies)
    names = [company["name"] for company in companies]
    assert "Not Hiring" not in names
    assert names.index("Acme Corp") < names.index("Globex")
    assert names.index("Stash") < names.index("Globex")
    remote_first = [c for c in companies if _is_remote(c)]
    assert [c["name"] for c in remote_first] == ["Acme Corp", "Stash", "OldCo"]


def _is_remote(company: dict) -> bool:
    combined = " ".join(
        str(part).lower()
        for part in [*company.get("regions", []), *company.get("all_locations", [])]
    )
    return "remote" in combined or "worldwide" in combined


async def test_yc_fetch_probes_boards_and_tags_yc(load_fixture) -> None:
    hiring = load_fixture("yc_hiring.json")
    greenhouse = load_fixture("greenhouse.json")
    lever = load_fixture("lever.json")
    ashby = load_fixture("ashby.json")

    def handler(request: httpx.Request) -> httpx.Response:
        url = str(request.url)
        if "yc-oss.github.io" in url:
            return httpx.Response(200, json=hiring)
        if "boards-api.greenhouse.io" in url and "/acme" in url:
            return httpx.Response(200, json=greenhouse)
        if "api.lever.co" in url and "/globex" in url:
            return httpx.Response(200, json=lever)
        if "api.ashbyhq.com" in url and "/stash" in url:
            return httpx.Response(200, json=ashby)
        return httpx.Response(404)

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as raw:
        client = HttpClient(client=raw)
        adapter = YCombinatorAdapter("yc", "YC Hiring", probe_client=client)
        result = await adapter.fetch(client, cache={}, now=NOW)

    assert result.status == "ok"
    assert all(job.source == "yc" for job in result.jobs)
    companies = {job.company for job in result.jobs}
    assert {"Acme Corp", "Globex", "Stash"} <= companies
    assert "OldCo" not in companies
    assert "Not Hiring" not in companies
    assert any("s25" in job.tags for job in result.jobs)
    acme_jobs = [job for job in result.jobs if job.company == "Acme Corp"]
    assert acme_jobs and acme_jobs[0].work_mode == "remote"


def test_build_digest_sorts_remote_first() -> None:
    remote_a = NormalizedJob.build(
        source="greenhouse",
        title="Remote A",
        company="A",
        apply_url="https://boards.greenhouse.io/a/1",
        source_url="https://boards.greenhouse.io/a/1",
        location="Remote",
        work_mode="remote",
        now=NOW,
    )
    onsite = NormalizedJob.build(
        source="greenhouse",
        title="Onsite B",
        company="B",
        apply_url="https://boards.greenhouse.io/b/1",
        source_url="https://boards.greenhouse.io/b/1",
        location="Berlin",
        work_mode="onsite",
        now=NOW,
    )
    remote_c = NormalizedJob.build(
        source="greenhouse",
        title="Remote C",
        company="C",
        apply_url="https://boards.greenhouse.io/c/1",
        source_url="https://boards.greenhouse.io/c/1",
        location="Remote",
        work_mode="remote",
        now=NOW,
    )
    digest = build_digest([onsite, remote_a, remote_c], limit=10)
    lines = digest.splitlines()
    remote_lines = [line for line in lines if line.startswith("- ")]
    assert remote_lines[0].startswith("- Remote A")
    assert remote_lines[1].startswith("- Remote C")
    assert remote_lines[2].startswith("- Onsite B")


def test_yc_batch_key_parses_short_and_full_batches() -> None:
    from jobot_scraper.adapters.yc import _batch_key

    assert _batch_key("W24") == (2024, 1)
    assert _batch_key("S25") == (2025, 2)
    assert _batch_key("Winter 2026") == (2026, 1)
    assert _batch_key("Spring 2025") == (2025, 2)
    assert _batch_key("Summer 2026") == (2026, 3)
    assert _batch_key("Fall 2025") == (2025, 4)
    assert _batch_key("bogus") == (0, 0)


def test_select_companies_orders_full_batches() -> None:
    payload = [
        {"name": "WinterCo", "slug": "winterco", "batch": "Winter 2026", "isHiring": True,
         "regions": ["Remote"], "all_locations": ["Remote"]},
        {"name": "SummerCo", "slug": "summerco", "batch": "Summer 2026", "isHiring": True,
         "regions": ["Remote"], "all_locations": ["Remote"]},
        {"name": "FallCo", "slug": "fallco", "batch": "Fall 2025", "isHiring": True,
         "regions": ["Remote"], "all_locations": ["Remote"]},
        {"name": "SpringCo", "slug": "springco", "batch": "Spring 2025", "isHiring": True,
         "regions": ["Remote"], "all_locations": ["Remote"]},
    ]
    names = [company["name"] for company in select_companies(payload, now=NOW)]
    assert names == ["SummerCo", "WinterCo", "FallCo", "SpringCo"]


async def test_yc_probes_rippling_and_recruitee(load_fixture) -> None:
    hiring = [
        {"name": "RipplingCo", "slug": "ripplingco", "batch": "S25", "isHiring": True,
         "regions": ["Remote"], "all_locations": ["Remote"]},
        {"name": "RecruiteeCo", "slug": "recruiteeco", "batch": "S25", "isHiring": True,
         "regions": ["Remote"], "all_locations": ["Remote"]},
    ]
    rippling = load_fixture("rippling.json")
    recruitee = load_fixture("recruitee.json")

    def handler(request: httpx.Request) -> httpx.Response:
        url = str(request.url)
        if "yc-oss.github.io" in url:
            return httpx.Response(200, json=hiring)
        if "api.rippling.com" in url and "/ripplingco" in url:
            return httpx.Response(200, json=rippling)
        if "recruiteeco.recruitee.com" in url:
            return httpx.Response(200, json=recruitee)
        return httpx.Response(404)

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as raw:
        client = HttpClient(client=raw)
        adapter = YCombinatorAdapter("yc", "YC Hiring", probe_client=client)
        result = await adapter.fetch(client, cache={}, now=NOW)

    assert result.status == "ok"
    assert {job.company for job in result.jobs} == {"RipplingCo", "RecruiteeCo"}
    assert all(job.source == "yc" for job in result.jobs)


def test_parse_hn_comments_discovers_new_ats() -> None:
    payload = {
        "hits": [
            {
                "objectID": "c20",
                "parent_id": "77",
                "comment_text": (
                    "<p>WorkCo | Backend Engineer | Remote | "
                    "https://apply.workable.com/workco/jobs/1 and "
                    "https://apply.workable.com/j/81B46579FE and "
                    "https://ats.rippling.com/ripplingco and "
                    "https://acme.recruitee.com/o/engineer</p>"
                ),
                "created_at_i": 1797000300,
            }
        ]
    }
    _, discovered = parse_hn_comments(payload, story_id="77", now=NOW)
    assert ("workable", "workco") in discovered
    assert ("workable", "j") not in discovered
    assert ("rippling", "ripplingco") in discovered
    assert ("recruitee", "acme") in discovered
