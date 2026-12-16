"""Tests for weekly ATS discovery and discovered-source merging."""

from __future__ import annotations

import json
from pathlib import Path

import httpx

from jobot_scraper.discover import (
    discover_sources,
    extract_ats_tokens_from_text,
)
from jobot_scraper.main import load_sources


def test_extract_ats_tokens_from_text() -> None:
    text = (
        "We use https://job-boards.greenhouse.io/acme and "
        "https://boards.greenhouse.io/globex/ plus https://jobs.lever.co/initech. "
        "Also https://jobs.ashbyhq.com/stash, https://apply.workable.com/workco/jobs/1, "
        "https://apply.workable.com/j/81B46579FE, https://ats.rippling.com/ripplingco, "
        "https://ats.rippling.com/api/jobs, and https://acme.recruitee.com/o/engineer."
    )
    tokens = extract_ats_tokens_from_text(text)
    assert ("greenhouse", "acme") in tokens
    assert ("greenhouse", "globex") in tokens
    assert ("lever", "initech") in tokens
    assert ("ashby", "stash") in tokens
    assert ("workable", "workco") in tokens
    assert ("workable", "j") not in tokens
    assert ("rippling", "ripplingco") in tokens
    assert ("rippling", "api") not in tokens
    assert ("recruitee", "acme") in tokens


def test_extract_ats_tokens_ignores_reserved_and_empty() -> None:
    text = "https://boards.greenhouse.io/embed https://boards.greenhouse.io/ https://recruitee.com"
    assert extract_ats_tokens_from_text(text) == []
    assert extract_ats_tokens_from_text("") == []


async def test_discover_sources_merges_and_prunes(load_fixture, tmp_path: Path) -> None:
    sources = tmp_path / "sources.json"
    sources.write_text(
        json.dumps({"greenhouse": [{"token": "acme", "label": "Acme"}]}),
        encoding="utf-8",
    )
    discovered = tmp_path / "discovered_sources.json"
    discovered.write_text(
        json.dumps(
            {
                "greenhouse": [
                    {"token": "deadco", "label": "Dead Co"},
                    {"token": "liveco", "label": "Live Co"},
                ],
                "lever": [{"token": "globex", "label": "Globex"}],
                "ashby": [{"token": "emptyco", "label": "Empty Co"}],
            }
        ),
        encoding="utf-8",
    )

    greenhouse = load_fixture("greenhouse.json")
    lever = load_fixture("lever.json")
    ashby = load_fixture("ashby.json")
    hiring = load_fixture("yc_hiring.json")
    simplify = [
        {
            "title": "Software Engineer",
            "company_name": "Simplify Co",
            "url": "https://boards.greenhouse.io/simplifyco/jobs/1",
            "active": True,
        },
        {
            "title": "Inactive",
            "company_name": "Inactive Co",
            "url": "https://boards.greenhouse.io/inactiveco",
            "active": False,
        },
        {
            "title": "Hidden",
            "company_name": "Hidden Co",
            "url": "https://boards.greenhouse.io/hiddenco",
            "active": True,
            "is_visible": False,
        },
    ]
    story = {"hits": [{"objectID": "41012345"}]}
    comments = {
        "hits": [
            {
                "objectID": "c1",
                "parent_id": None,
                "comment_text": "<p>HN Co | Dev | Remote | https://jobs.lever.co/hnco</p>",
            },
            {
                "objectID": "c2",
                "parent_id": "c1",
                "comment_text": "https://boards.greenhouse.io/nestedco",
            },
        ]
    }

    def handler(request: httpx.Request) -> httpx.Response:
        url = str(request.url)
        if "yc-oss.github.io" in url:
            return httpx.Response(200, json=hiring)
        if "search_by_date" in url:
            return httpx.Response(200, json=story)
        if "/search" in url:
            return httpx.Response(200, json=comments)
        if "raw.githubusercontent.com" in url:
            return httpx.Response(200, json=simplify)
        if "boards-api.greenhouse.io" in url:
            if "/deadco" in url:
                return httpx.Response(404)
            if "/simplifyco" in url or "/liveco" in url:
                return httpx.Response(200, json=greenhouse)
            return httpx.Response(404)
        if "api.lever.co" in url:
            if "/globex" in url or "/hnco" in url:
                return httpx.Response(200, json=lever)
            return httpx.Response(404)
        if "api.ashbyhq.com" in url:
            if "/stash" in url:
                return httpx.Response(200, json=ashby)
            if "/emptyco" in url:
                return httpx.Response(200, json={"jobs": []})
            return httpx.Response(404)
        return httpx.Response(404)

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as raw:
        result = await discover_sources(
            sources_path=sources,
            discovered_path=discovered,
            yc_limit=10,
            client=raw,
        )

    greenhouse_tokens = {entry["token"] for entry in result.get("greenhouse", [])}
    assert "simplifyco" in greenhouse_tokens
    assert "liveco" in greenhouse_tokens
    assert "acme" not in greenhouse_tokens  # curated
    assert "deadco" not in greenhouse_tokens  # 404
    assert "nestedco" not in greenhouse_tokens  # nested comment
    assert "inactiveco" not in greenhouse_tokens
    assert "hiddenco" not in greenhouse_tokens

    lever_tokens = {entry["token"] for entry in result.get("lever", [])}
    assert "globex" in lever_tokens  # previously discovered, still live
    assert "hnco" in lever_tokens

    ashby_tokens = {entry["token"] for entry in result.get("ashby", [])}
    assert "stash" in ashby_tokens
    assert "emptyco" not in ashby_tokens  # empty board pruned

    for entries in result.values():
        assert [entry["token"] for entry in entries] == sorted(
            entry["token"] for entry in entries
        )


def test_load_sources_merges_sibling_discovered(tmp_path: Path) -> None:
    sources = tmp_path / "sources.json"
    sources.write_text(
        json.dumps(
            {
                "greenhouse": [{"token": "stripe", "label": "Stripe"}],
                "lever": [{"token": "yelp", "label": "Yelp"}],
            }
        ),
        encoding="utf-8",
    )
    (tmp_path / "discovered_sources.json").write_text(
        json.dumps(
            {
                "greenhouse": [
                    {"token": "Stripe", "label": "Stripe"},
                    {"token": "newco", "label": "New Co"},
                ],
                "lever": [
                    {"token": "yelp", "label": "Yelp"},
                    {"token": "newlever", "label": "New Lever"},
                ],
                "ashby": [{"token": "newashby", "label": "New Ashby"}],
                "unknown": [{"token": "ignored"}],
            }
        ),
        encoding="utf-8",
    )

    config = load_sources(sources)
    greenhouse = [entry["token"].lower() for entry in config["greenhouse"]]
    lever = [entry["token"].lower() for entry in config["lever"]]
    assert greenhouse.count("stripe") == 1
    assert "newco" in greenhouse
    assert lever.count("yelp") == 1
    assert "newlever" in lever
    assert config["ashby"] == [{"token": "newashby", "label": "New Ashby"}]
    assert "unknown" not in config
