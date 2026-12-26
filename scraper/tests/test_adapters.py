"""Adapter parsing and fetch tests using mocked JSON/RSS fixtures."""

from __future__ import annotations

from datetime import UTC, datetime
from types import SimpleNamespace

import httpx

from jobot_scraper.adapters.ashby import parse_ashby
from jobot_scraper.adapters.feeds import (
    FeedAdapter,
    parse_arbeitnow,
    parse_himalayas,
    parse_jobicy,
    parse_remoteok,
    parse_remotive,
    parse_rss,
    parse_simplify,
    parse_speedyapply,
    parse_workingnomads,
)
from jobot_scraper.adapters.greenhouse import GreenhouseAdapter, parse_greenhouse
from jobot_scraper.adapters.hn import HackerNewsHiringAdapter, parse_hn_comments
from jobot_scraper.adapters.lever import parse_lever
from jobot_scraper.adapters.recruitee import parse_recruitee
from jobot_scraper.adapters.rippling import parse_rippling
from jobot_scraper.adapters.smartrecruiters import parse_smartrecruiters
from jobot_scraper.adapters.workable import parse_workable
from jobot_scraper.adapters.yc import YCombinatorAdapter, _to_yc_job
from jobot_scraper.http import DEFAULT_USER_AGENT, HttpClient
from jobot_scraper.models import NormalizedJob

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


def test_parse_workable(load_fixture) -> None:
    jobs = parse_workable(
        load_fixture("workable.json"), token="huggingface", label="Hugging Face", now=NOW
    )
    assert len(jobs) == 1
    job = jobs[0]
    assert job.source == "workable"
    assert job.company == "Hugging Face"
    assert job.external_id == "ABC123"
    assert "New York, NY, USA" in job.location
    assert "Remote" in job.location
    assert job.region == "us"
    assert {"engineering", "software", "ai", "full-time", "remote"} <= set(job.tags)
    assert job.apply_url.endswith("/apply")
    assert not job.source_url.endswith("/apply")
    assert job.posted_at.startswith("2026-12-10")


def test_parse_rippling(load_fixture) -> None:
    jobs = parse_rippling(load_fixture("rippling.json"), token="rippling", now=NOW)
    assert len(jobs) == 2
    first, second = jobs
    assert first.source == "rippling"
    assert first.company == "Rippling"
    assert first.external_id == "rp-1"
    assert first.location == "Remote - US"
    assert "engineering" in first.tags
    assert first.apply_url == first.source_url
    assert second.location == "Remote"
    assert second.tags == []


def test_parse_recruitee(load_fixture) -> None:
    jobs = parse_recruitee(load_fixture("recruitee.json"), token="personio", now=NOW)
    assert len(jobs) == 1
    job = jobs[0]
    assert job.source == "recruitee"
    assert job.company == "Personio"
    assert job.external_id == "123"
    assert job.location == "Munich, Germany (Remote)"
    assert job.region == "eu"
    assert {"engineering", "react", "typescript"} <= set(job.tags)
    assert job.apply_url.endswith("/apply")
    assert not job.source_url.endswith("/apply")
    assert job.posted_at.startswith("2026-12-05")


def test_parse_remotive(load_fixture) -> None:
    jobs = parse_remotive(load_fixture("remotive.json"), now=NOW)
    assert len(jobs) == 1
    job = jobs[0]
    assert job.source == "remotive"
    assert job.company == "Remotive Labs"
    assert job.location == "Worldwide"
    assert job.region == "global"
    assert (job.salary_min, job.salary_max, job.salary_currency) == (
        120_000,
        150_000,
        "USD",
    )
    assert {"python", "aws"} <= set(job.tags)


def test_parse_himalayas(load_fixture) -> None:
    jobs = parse_himalayas(load_fixture("himalayas.json"), now=NOW)
    assert len(jobs) == 1
    job = jobs[0]
    assert job.source == "himalayas"
    assert job.company == "Himalaya Web3"
    assert job.company_slug == "himalaya-web3"
    assert job.location == "Worldwide, Europe"
    assert (job.salary_min, job.salary_max, job.salary_currency) == (
        100_000,
        140_000,
        "USD",
    )
    assert {"engineering", "blockchain", "senior", "solidity", "ethereum"} <= set(job.tags)


def test_parse_simplify_filters_sorts_and_maps(load_fixture) -> None:
    jobs = parse_simplify(load_fixture("simplify_newgrad.json"), now=NOW)
    assert len(jobs) == 3
    assert [job.external_id for job in jobs] == ["1", "5", "4"]
    first = jobs[0]
    assert first.source == "simplify_newgrad"
    assert first.company == "Acme"
    assert first.location == "New York, NY; Remote"
    assert first.apply_url == "https://example.com/acme/1"
    assert first.source_url == "https://example.com/acme"
    assert first.experience_level == "entry"
    assert {"new-grad", "entry-level", "sponsorship"} <= set(first.tags)
    assert "computer science" in first.tags
    assert jobs[1].location == "Remote"
    assert jobs[1].experience_level == "internship"
    assert jobs[1].company == "Intern Co"
    assert jobs[2].experience_level == "senior"
    assert "sponsorship" not in jobs[2].tags


def test_parse_simplify_limit_and_internships_kind(load_fixture) -> None:
    payload = load_fixture("simplify_newgrad.json")
    limited = parse_simplify(payload, limit=1, now=NOW)
    assert len(limited) == 1
    assert limited[0].external_id == "1"

    jobs = parse_simplify(payload, kind="simplify_internships", label="Simplify Internships", now=NOW)
    assert jobs[0].source == "simplify_internships"
    assert all(job.experience_level == "internship" for job in jobs)
    assert all("internship" in job.tags for job in jobs)
    assert all("new-grad" not in job.tags for job in jobs)


def test_parse_speedyapply_markdown_rows(load_fixture) -> None:
    jobs = parse_speedyapply(
        load_fixture("speedyapply.md"),
        kind="speedyapply_newgrad",
        label="SpeedyApply New Grad USA",
        source_url="https://raw.githubusercontent.com/speedyapply/2026-SWE-College-Jobs/main/NEW_GRAD_USA.md",
        now=NOW,
    )
    assert len(jobs) == 5
    assert [job.company for job in jobs] == [
        "Acme",
        "Initech",
        "Intern Co",
        "Umbrella",
        "Globex",
    ]
    first = jobs[0]
    assert first.source == "speedyapply"
    assert first.experience_level == "fresher"
    assert {"new-grad", "early-career"} <= set(first.tags)
    assert first.apply_url == "https://jobs.example.com/acme/1"
    assert first.posted_at == "2026-12-15T20:15:00Z"
    initech = jobs[1]
    assert (initech.salary_min, initech.salary_max, initech.salary_currency) == (
        120_000,
        150_000,
        "USD",
    )
    assert "$120,000 - $150,000" in initech.description_snippet
    intern = jobs[2]
    assert intern.experience_level == "internship"
    assert "internship" in intern.tags
    assert "new-grad" not in intern.tags
    umbrella = jobs[3]
    assert (umbrella.salary_min, umbrella.salary_max, umbrella.salary_currency) == (
        60_000,
        80_000,
        "EUR",
    )
    senior = jobs[4]
    assert senior.experience_level == "senior"
    assert "utm_source" not in senior.apply_url
    assert senior.posted_at == "2026-12-01T20:15:00Z"


def test_parse_speedyapply_limit_and_international_internships(load_fixture) -> None:
    limited = parse_speedyapply(
        load_fixture("speedyapply.md"),
        kind="speedyapply_newgrad",
        label="SpeedyApply New Grad USA",
        source_url="https://raw.githubusercontent.com/speedyapply/2026-SWE-College-Jobs/main/NEW_GRAD_USA.md",
        limit=2,
        now=NOW,
    )
    assert [job.company for job in limited] == ["Acme", "Initech"]

    jobs = parse_speedyapply(
        load_fixture("speedyapply.md"),
        kind="speedyapply_internships",
        label="SpeedyApply Internships Intl",
        source_url="https://raw.githubusercontent.com/speedyapply/2026-SWE-College-Jobs/main/INTERN_INTL.md",
        now=NOW,
    )
    assert all(job.experience_level == "internship" for job in jobs)
    assert all("internship" in job.tags for job in jobs)
    assert all("international" in job.tags for job in jobs)
    assert all("new-grad" not in job.tags for job in jobs)


def test_parse_vanshb_internships_via_simplify(load_fixture) -> None:
    jobs = parse_simplify(
        load_fixture("simplify_newgrad.json"),
        kind="vanshb_internships",
        label="VanshB03 Internships",
        now=NOW,
    )
    assert len(jobs) == 3
    assert all(job.source == "vanshb" for job in jobs)
    assert [job.external_id for job in jobs] == ["1", "5", "4"]


def test_parse_himalayas_seniority_mapping() -> None:
    seniority_levels = {
        "intern": "internship",
        "Internship": "internship",
        "entry-level": "entry",
        "entry level": "entry",
        "junior": "junior_mid",
        "mid-level": "mid",
        "mid level": "mid",
        "senior": "senior",
        "lead": "senior",
        "staff": "senior",
        "director": "senior",
        "executive": "senior",
    }
    payload = {
        "jobs": [
            {
                "guid": f"https://himalayas.app/jobs/{index}",
                "title": "Blockchain Engineer",
                "companyName": "Acme",
                "seniority": [value],
            }
            for index, value in enumerate(seniority_levels)
        ]
    }
    jobs = parse_himalayas(payload, now=NOW)
    assert len(jobs) == len(seniority_levels)
    for job, expected in zip(jobs, seniority_levels.values(), strict=True):
        assert job.experience_level == expected

    unknown = parse_himalayas(
        {
            "jobs": [
                {
                    "guid": "https://himalayas.app/jobs/unknown",
                    "title": "Blockchain Engineer",
                    "companyName": "Acme",
                    "seniority": ["Unknown"],
                }
            ]
        },
        now=NOW,
    )
    assert unknown[0].experience_level == "unspecified"


def test_parse_workingnomads(load_fixture) -> None:
    jobs = parse_workingnomads(load_fixture("workingnomads.json"), now=NOW)
    assert len(jobs) == 1
    job = jobs[0]
    assert job.source == "workingnomads"
    assert job.company == "Nomad Cloud"
    assert job.location == "Remote - Europe"
    assert job.region == "eu"
    assert {"devops", "kubernetes", "terraform"} <= set(job.tags)


def test_parse_rss_cryptocurrencyjobs(load_fixture) -> None:
    jobs = parse_rss(
        load_fixture("cryptocurrencyjobs.rss"),
        source="cryptocurrencyjobs",
        label="Cryptocurrency Jobs",
        now=NOW,
    )
    assert len(jobs) == 1
    job = jobs[0]
    assert job.company == "Acme Protocol"
    assert job.title == "Smart Contract Engineer"
    assert {"web3", "crypto", "solidity", "ethereum", "defi"} <= set(job.tags)


def test_parse_rss_cryptojobslist(load_fixture) -> None:
    jobs = parse_rss(
        load_fixture("cryptojobslist.rss"),
        source="cryptojobslist",
        label="CryptoJobsList",
        now=NOW,
    )
    assert len(jobs) == 1
    job = jobs[0]
    assert job.company == "Web3 Labs"
    assert job.location == "Remote - Worldwide"
    assert "ref=" not in job.source_url
    assert {"web3", "crypto", "rust", "solana", "zero-knowledge"} <= set(job.tags)


def test_parse_ashby_is_remote_overrides_city_location() -> None:
    payload = {
        "jobs": [
            {
                "id": "a1",
                "title": "Backend Engineer",
                "location": "San Francisco, CA",
                "isRemote": True,
                "jobUrl": "https://jobs.ashbyhq.com/acme/a1",
                "descriptionPlain": "Hybrid cloud experience a plus. Annual on-site retreat.",
            }
        ]
    }
    jobs = parse_ashby(payload, token="acme", now=NOW)
    assert jobs[0].work_mode == "remote"


def test_parse_ashby_workplace_type_mapping() -> None:
    mapping = {
        "remote": "remote",
        "hybrid": "hybrid",
        "onsite": "onsite",
        "on_site": "onsite",
        "on-site": "onsite",
    }
    for workplace_type, expected in mapping.items():
        payload = {
            "jobs": [
                {
                    "id": f"a-{workplace_type}",
                    "title": "Engineer",
                    "location": "San Francisco, CA",
                    "workplaceType": workplace_type,
                    "jobUrl": f"https://jobs.ashbyhq.com/acme/{workplace_type}",
                    "descriptionPlain": "Hybrid cloud experience a plus.",
                }
            ]
        }
        jobs = parse_ashby(payload, token="acme", now=NOW)
        assert jobs[0].work_mode == expected


def test_parse_lever_workplace_type_overrides_city_location() -> None:
    payload = [
        {
            "id": "l1",
            "text": "Backend Engineer",
            "hostedUrl": "https://jobs.lever.co/acme/l1",
            "categories": {"location": "San Francisco, CA"},
            "workplaceType": "remote",
            "descriptionPlain": "Hybrid cloud and annual on-site retreat.",
        }
    ]
    jobs = parse_lever(payload, token="acme", now=NOW)
    assert jobs[0].work_mode == "remote"


def test_parse_arbeitnow_remote_flag_overrides_city_location() -> None:
    payload = {
        "data": [
            {
                "slug": "remote-engineer",
                "title": "Backend Engineer",
                "company_name": "Acme",
                "description": "Hybrid cloud experience. Annual on-site retreat.",
                "remote": True,
                "location": "San Francisco, CA",
                "url": "https://www.arbeitnow.com/jobs/remote-engineer",
            }
        ]
    }
    jobs = parse_arbeitnow(payload, now=NOW)
    assert jobs[0].work_mode == "remote"


def test_parse_remoteok_stays_remote_despite_description_noise() -> None:
    payload = [
        {
            "id": "remoteok-noise",
            "position": "Backend Engineer",
            "company": "Acme",
            "location": "San Francisco, CA",
            "description": "Hybrid cloud experience. Annual on-site retreat.",
            "url": "https://remoteok.com/remote-jobs/remoteok-noise",
            "apply_url": "https://remoteok.com/remote-jobs/remoteok-noise",
        }
    ]
    jobs = parse_remoteok(payload, now=NOW)
    assert jobs[0].work_mode == "remote"


def test_parse_rss_wwr_stays_remote_despite_description_noise() -> None:
    rss = """<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0"><channel><title>WWR</title>
<item>
  <title>Acme: Backend Engineer</title>
  <link>https://weworkremotely.com/remote-jobs/acme-backend</link>
  <guid>https://weworkremotely.com/remote-jobs/acme-backend</guid>
  <description><![CDATA[<p>Hybrid cloud experience. Annual on-site retreat.</p>]]></description>
</item>
</channel></rss>"""
    jobs = parse_rss(rss, source="wwr", label="We Work Remotely", now=NOW)
    assert jobs[0].work_mode == "remote"


def test_greenhouse_url_requests_content() -> None:
    adapter = GreenhouseAdapter("stripe", "Stripe")
    assert "?content=true" in adapter.url


async def test_yc_skips_companies_in_known_tokens() -> None:
    requests: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        requests.append(request)
        return httpx.Response(200, json={})

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as raw:
        probe = HttpClient(client=raw)
        adapter = YCombinatorAdapter(known_tokens={"greenhouse": {"acme"}})
        jobs = await adapter._probe_companies(
            probe,
            [{"slug": "Acme", "name": "Acme", "batch": "W25", "isHiring": True}],
            now=NOW,
        )

    assert jobs == []
    assert requests == []


async def test_hn_skips_discovered_boards_in_known_tokens() -> None:
    story = {"hits": [{"objectID": 12345}]}
    comments = {
        "hits": [
            {
                "objectID": 999,
                "parent_id": 12345,
                "created_at_i": 1765836000,
                "comment_text": (
                    "Acme | Backend Engineer | Remote | https://boards.greenhouse.io/acme"
                ),
            }
        ]
    }
    requested: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        requested.append(str(request.url))
        if request.url.host == "hn.algolia.com" and request.url.path.endswith(
            "/search_by_date"
        ):
            return httpx.Response(200, json=story)
        if request.url.host == "hn.algolia.com":
            return httpx.Response(200, json=comments)
        raise AssertionError(f"unexpected request {request.url}")

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as raw:
        client = HttpClient(client=raw)
        adapter = HackerNewsHiringAdapter(known_tokens={"greenhouse": {"acme"}})
        result = await adapter.fetch(client, cache={}, now=NOW)

    assert result.status == "ok"
    assert result.count == 1
    assert all("boards-api.greenhouse.io" not in url for url in requested)


def _hn_payload(comment_text: str, object_id: int = 1) -> dict:
    return {
        "hits": [
            {
                "objectID": object_id,
                "parent_id": 99,
                "created_at_i": 1765836000,
                "comment_text": comment_text,
            }
        ]
    }


def test_parse_hn_comments_preserves_br_and_p_line_breaks() -> None:
    payload = _hn_payload(
        "Acme | Backend Engineer | Remote"
        "<br>Globex | Product Designer | Hybrid - Berlin"
        "<p>Initech | Data Engineer | Remote (EU)</p>"
    )
    jobs, _ = parse_hn_comments(payload, story_id=99, now=NOW)
    assert [job.company for job in jobs] == ["Acme", "Globex", "Initech"]
    assert all(job.content_hash == job.compute_content_hash() for job in jobs)


def test_parse_hn_comments_strips_trailing_url_punctuation() -> None:
    payload = _hn_payload(
        "Acme | Backend Engineer | Remote | https://example.com/jobs/1."
    )
    jobs, _ = parse_hn_comments(payload, story_id=99, now=NOW)
    assert len(jobs) == 1
    assert jobs[0].apply_url == "https://example.com/jobs/1"


def test_parse_hn_comments_discovers_job_boards_and_dotted_tokens() -> None:
    payload = _hn_payload(
        "See https://job-boards.greenhouse.io/my.company/jobs/1 and "
        "https://jobs.lever.co/my.company or https://boards.greenhouse.io/acme."
    )
    _, discovered = parse_hn_comments(payload, story_id=99, now=NOW)
    assert ("greenhouse", "my.company") in discovered
    assert ("lever", "my.company") in discovered
    assert ("greenhouse", "acme") in discovered


def test_yc_job_recomputes_content_hash() -> None:
    board_job = NormalizedJob.build(
        source="greenhouse",
        title="Backend Engineer",
        company="Acme",
        company_slug="acme",
        apply_url="https://boards.greenhouse.io/acme/jobs/1",
        source_url="https://boards.greenhouse.io/acme/jobs/1",
        location="Remote",
        description_html="<p>Python backend role</p>",
        posted_at="2026-12-01T00:00:00Z",
        now=NOW,
    )
    job = _to_yc_job(
        board_job,
        {"name": "Acme", "tags": ["fintech"], "one_liner": "Build things"},
        "acme",
        "W25",
        now=NOW,
    )
    assert job.source == "yc"
    assert job.content_hash == job.compute_content_hash()
    assert {"yc", "w25", "fintech"} <= set(job.tags)


async def test_yc_probe_board_url_encodes_slug() -> None:
    urls: list[str] = []

    class _FakeProbe:
        async def get(self, url: str):  # type: ignore[no-untyped-def]
            urls.append(url)
            return SimpleNamespace(status=404, text="")

    adapter = YCombinatorAdapter()
    result = await adapter._probe_board(_FakeProbe(), "greenhouse", "a/b c")  # type: ignore[arg-type]
    assert result is None
    assert urls == ["https://boards-api.greenhouse.io/v1/boards/a%2Fb%20c/jobs"]


def test_parse_smartrecruiters_skips_empty_posting_id() -> None:
    payload = {
        "content": [
            {
                "id": "",
                "name": "Ghost Engineer",
                "applyUrl": "https://example.com/ghost",
            },
            {
                "id": "sr-1",
                "name": "Backend Engineer",
                "company": {"name": "Visa"},
                "jobAd": {
                    "sections": {"jobDescription": {"text": "<p>Real desc</p>"}}
                },
            },
        ]
    }
    jobs = parse_smartrecruiters(payload, token="visa", label="Visa", now=NOW)
    assert [job.external_id for job in jobs] == ["sr-1"]
    assert "Real desc" in jobs[0].description_html


def test_parse_smartrecruiters_tolerates_non_dict_nested_description() -> None:
    payload = {
        "content": [
            "not-a-dict",
            {"id": "sr-1", "name": "One", "jobAd": {"sections": "oops"}},
            {
                "id": "sr-2",
                "name": "Two",
                "jobAd": {"sections": {"jobDescription": "oops"}},
            },
            {
                "id": "sr-3",
                "name": "Three",
                "jobAd": {"sections": {"jobDescription": {"text": 123}}},
            },
            {"id": "sr-4", "name": "Four", "description": {"sections": None}},
        ]
    }
    jobs = parse_smartrecruiters(payload, token="visa", label="Visa", now=NOW)
    assert [job.external_id for job in jobs] == ["sr-1", "sr-2", "sr-3", "sr-4"]
    assert all(job.description_snippet == "" for job in jobs)


def test_parse_remoteok_salary_currency_with_max_only() -> None:
    payload = [
        {
            "id": "ro-1",
            "position": "Backend Engineer",
            "company": "Acme",
            "location": "Remote",
            "description": "Build things.",
            "url": "https://remoteok.com/remote-jobs/ro-1",
            "salary_max": 130_000,
        },
        {
            "id": "ro-2",
            "position": "Frontend Engineer",
            "company": "Globex",
            "location": "Remote",
            "description": "Build interfaces.",
            "url": "https://remoteok.com/remote-jobs/ro-2",
        },
    ]
    jobs = parse_remoteok(payload, now=NOW)
    assert (jobs[0].salary_min, jobs[0].salary_max) == (None, 130_000)
    assert jobs[0].salary_currency == "USD"
    assert jobs[1].salary_currency is None


def test_parse_jobicy_salary_currency_only_when_salary_present() -> None:
    payload = {
        "jobs": [
            {
                "id": "jb-1",
                "jobTitle": "Backend Engineer",
                "companyName": "Acme",
                "jobGeo": "Remote",
                "jobDescription": "Build things.",
                "url": "https://jobicy.example/jobs/1",
            },
            {
                "id": "jb-2",
                "jobTitle": "Frontend Engineer",
                "companyName": "Globex",
                "jobGeo": "Remote",
                "jobDescription": "Build interfaces.",
                "url": "https://jobicy.example/jobs/2",
                "annualSalaryMax": 90_000,
            },
        ]
    }
    jobs = parse_jobicy(payload, now=NOW)
    assert jobs[0].salary_min is None and jobs[0].salary_max is None
    assert jobs[0].salary_currency is None
    assert jobs[1].salary_currency == "USD"

