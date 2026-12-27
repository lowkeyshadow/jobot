"""CLI parsing, adapter construction, and collection tests."""

from __future__ import annotations

import asyncio
import json
from datetime import UTC, datetime, timedelta
from email.utils import format_datetime
from pathlib import Path

import httpx
import pytest

from jobot_scraper.adapters import FeedAdapter, FetchResult, GreenhouseAdapter
from jobot_scraper.diff_sync import IngestState, RemoteJobState
from jobot_scraper.http import (
    DEFAULT_USER_AGENT,
    HttpClient,
    parse_retry_after,
    save_cache_file,
)
from jobot_scraper.main import (
    DEFAULT_BASE_URL,
    _expiry_eligible_sources,
    _expiry_source_summary,
    _fetch_one,
    _source_active_count,
    build_adapters,
    build_run_telemetry_notes,
    collect_jobs,
    load_sources,
    parse_args,
    parse_shard,
    resolve_base_url,
    resolve_max_rows_written,
)
from jobot_scraper.models import NormalizedJob

NOW = datetime(2026, 12, 15, 20, 15, 0, tzinfo=UTC)

CONFIG = {
    "greenhouse": [{"token": "stripe", "label": "Stripe"}],
    "lever": [{"token": "yelp", "label": "Yelp"}],
    "feeds": [
        {
            "key": "feed:wwr",
            "kind": "wwr",
            "url": "https://weworkremotely.com/feed.rss",
            "label": "We Work Remotely",
        }
    ],
}


def _job(slug: str) -> NormalizedJob:
    return NormalizedJob.build(
        source="greenhouse",
        title="Backend Engineer",
        company="Acme",
        apply_url=f"https://boards.greenhouse.io/acme/jobs/{slug}",
        source_url=f"https://boards.greenhouse.io/acme/jobs/{slug}",
        now=NOW,
    )


def test_parse_shard_valid_and_invalid() -> None:
    assert parse_shard(None) is None
    assert parse_shard("1/4") == (1, 4)
    for bad in ("0/4", "5/4", "abc", "1/0"):
        try:
            parse_shard(bad)
        except ValueError:
            continue
        raise AssertionError(f"expected ValueError for {bad}")


def test_build_adapters_from_config() -> None:
    adapters = build_adapters(CONFIG)
    assert len(adapters) == 3
    assert any(isinstance(adapter, GreenhouseAdapter) for adapter in adapters)
    assert any(isinstance(adapter, FeedAdapter) for adapter in adapters)


def test_build_adapters_filters_by_source() -> None:
    assert [adapter.key for adapter in build_adapters(CONFIG, sources=["stripe"])] == [
        "greenhouse:stripe"
    ]
    assert [adapter.key for adapter in build_adapters(CONFIG, sources=["wwr"])] == ["feed:wwr"]
    assert [adapter.key for adapter in build_adapters(CONFIG, sources=["feed:wwr"])] == [
        "feed:wwr"
    ]


def test_build_adapters_applies_shard() -> None:
    first = build_adapters(CONFIG, shard="1/2")
    second = build_adapters(CONFIG, shard="2/2")
    assert {adapter.key for adapter in first} | {adapter.key for adapter in second} == {
        "greenhouse:stripe",
        "lever:yelp",
        "feed:wwr",
    }
    assert not {adapter.key for adapter in first} & {adapter.key for adapter in second}


def test_collect_jobs_dedupes_limits_and_reports_errors() -> None:
    job = _job("1")
    results = [
        FetchResult(jobs=[job], key="a"),
        FetchResult(jobs=[job], key="b"),
        FetchResult(key="c", status="error", error="boom"),
        RuntimeError("network down"),
    ]
    jobs, statuses, errors = collect_jobs(results, limit=10)
    assert len(jobs) == 1
    assert len(statuses) == 4
    assert any("boom" in error for error in errors)
    assert any("network down" in error for error in errors)


def test_parse_args_defaults_and_flags() -> None:
    args = parse_args([])
    assert args.dry_run is False
    assert args.limit == 0
    assert args.concurrency == 8
    assert args.max_rows_written is None
    args = parse_args(
        [
            "--dry-run",
            "--shard",
            "1/4",
            "--source",
            "stripe,yelp",
            "--limit",
            "5",
            "--max-rows-written",
            "65000",
        ]
    )
    assert args.dry_run is True
    assert args.shard == "1/4"
    assert args.source == ["stripe,yelp"]
    assert args.limit == 5
    assert args.max_rows_written == 65000


def test_resolve_max_rows_written_cli_and_env(monkeypatch) -> None:
    monkeypatch.delenv("JOBOT_MAX_ROWS_WRITTEN", raising=False)
    assert resolve_max_rows_written(None) is None

    monkeypatch.setenv("JOBOT_MAX_ROWS_WRITTEN", "50000")
    assert resolve_max_rows_written(None) == 50000
    assert resolve_max_rows_written(12000) == 12000

    monkeypatch.setenv("JOBOT_MAX_ROWS_WRITTEN", "not-an-int")
    try:
        resolve_max_rows_written(None)
    except ValueError as exc:
        assert "JOBOT_MAX_ROWS_WRITTEN" in str(exc)
    else:  # pragma: no cover
        raise AssertionError("expected ValueError")


def test_resolve_base_url_empty_falls_back(monkeypatch) -> None:
    monkeypatch.setenv("JOBOT_BASE_URL", "")
    assert resolve_base_url() == DEFAULT_BASE_URL


def test_load_sources_reads_default_file() -> None:
    config = load_sources()
    assert "greenhouse" in config
    assert config["feeds"]


def test_build_adapters_registers_new_ats() -> None:
    config = {
        "workable": [{"token": "huggingface", "label": "Hugging Face"}],
        "rippling": [{"token": "rippling", "label": "Rippling"}],
        "recruitee": [{"token": "personio", "label": "Personio"}],
    }
    adapters = build_adapters(config)
    assert [adapter.key for adapter in adapters] == [
        "workable:huggingface",
        "rippling:rippling",
        "recruitee:personio",
    ]


def test_build_adapters_passes_known_tokens_to_yc_and_hn() -> None:
    config = {
        "greenhouse": [{"token": "Acme", "label": "Acme"}],
        "lever": [{"token": "leverco"}],
        "workable": [{"token": "workco"}],
        "rippling": [{"token": "rippleco"}],
        "recruitee": [{"token": "recruitco"}],
        "ashby": [{"token": "ashbyco"}],
        "yc": [{"token": "yc"}],
        "hn": [{"token": "hn"}],
    }
    adapters = {adapter.key: adapter for adapter in build_adapters(config)}
    for key in ("yc", "hn"):
        known = adapters[key].known_tokens
        assert known["greenhouse"] == {"acme"}
        assert known["lever"] == {"leverco"}
        assert known["workable"] == {"workco"}
        assert known["rippling"] == {"rippleco"}
        assert known["recruitee"] == {"recruitco"}
        assert known["ashby"] == {"ashbyco"}


class _RaisingAdapter:
    adapter = "greenhouse"

    def __init__(self, key: str, exc: BaseException) -> None:
        self.key = key
        self._exc = exc

    async def fetch(self, client, *, cache=None, now=None):  # type: ignore[no-untyped-def]
        raise self._exc


class _SlowAdapter:
    adapter = "lever"
    key = "lever:slow"

    async def fetch(self, client, *, cache=None, now=None):  # type: ignore[no-untyped-def]
        await asyncio.sleep(5)
        raise AssertionError("must time out before returning")  # pragma: no cover


async def test_fetch_one_preserves_key_on_timeout_error() -> None:
    adapter = _RaisingAdapter("greenhouse:acme", TimeoutError("slow boom"))
    result = await _fetch_one(adapter, object(), cache={}, now=NOW)
    assert result.key == "greenhouse:acme"
    assert result.status == "error"
    assert "slow boom" in (result.error or "")
    assert "timeout" in (result.error or "").lower()

    slow = await _fetch_one(_SlowAdapter(), object(), cache={}, now=NOW, timeout=0.01)
    assert slow.key == "lever:slow"
    assert slow.status == "error"
    assert "timeout" in (slow.error or "").lower()


async def test_fetch_one_preserves_key_on_generic_exception() -> None:
    adapter = _RaisingAdapter("ashby:acme", RuntimeError("network down"))
    result = await _fetch_one(adapter, object(), cache={}, now=NOW)
    assert result.key == "ashby:acme"
    assert result.key != "unknown"
    assert result.error == "network down"


def test_expiry_eligible_sources_blocked_by_failed_or_304_boards() -> None:
    statuses = [
        {"key": "greenhouse:a", "status": "ok"},
        {"key": "greenhouse:b", "status": "error", "error": "boom"},
        {"key": "lever:a", "status": "ok"},
        {"key": "lever:b", "status": "ok"},
        {"key": "ashby:a", "status": "not_modified", "not_modified": True},
        {"key": "feed:wwr", "status": "ok"},
    ]
    assert _expiry_eligible_sources(statuses) == ["lever", "wwr"]
    eligible, failed, not_modified = _expiry_source_summary(statuses)
    assert eligible == ["lever", "wwr"]
    assert failed == ["greenhouse"]
    assert not_modified == ["ashby"]


def test_source_active_count_does_not_inflate_304_board() -> None:
    state = IngestState(
        jobs={
            f"job-{index}": RemoteJobState(
                id=f"job-{index}", source="greenhouse"
            )
            for index in range(5)
        }
    )
    not_modified = {
        "key": "greenhouse:stripe",
        "status": "not_modified",
        "count": 0,
        "not_modified": True,
    }
    assert _source_active_count(not_modified, state) == 0
    ok = {"key": "greenhouse:stripe", "status": "ok", "count": 3}
    assert _source_active_count(ok, state) == 3


def test_load_sources_corrupt_discovered_raises(tmp_path: Path) -> None:
    sources_path = tmp_path / "sources.json"
    sources_path.write_text(json.dumps({"greenhouse": [{"token": "acme"}]}))
    (tmp_path / "discovered_sources.json").write_text("{not json")
    with pytest.raises(ValueError, match="corrupt discovered_sources.json"):
        load_sources(sources_path)


def test_build_run_telemetry_failed_details_truncated_flag() -> None:
    many = [
        {"key": f"greenhouse:{index}", "status": "error", "error": "boom"}
        for index in range(26)
    ]
    payload = json.loads(build_run_telemetry_notes(many, 0))
    assert payload["failed_sources"] == 26
    assert len(payload["failed_source_details"]) == 25
    assert payload["failed_source_details_truncated"] is True

    few = [{"key": "greenhouse:1", "status": "error", "error": "boom"}]
    payload = json.loads(build_run_telemetry_notes(few, 0))
    assert payload["failed_source_details_truncated"] is False


def test_parse_retry_after_seconds_date_and_cap() -> None:
    assert parse_retry_after("2") == 2.0
    assert parse_retry_after("120") == 60.0
    assert parse_retry_after("not-a-date") is None
    future = NOW + timedelta(seconds=30)
    assert parse_retry_after(format_datetime(future), now=NOW) == 30.0


def test_save_cache_file_is_atomic(tmp_path: Path) -> None:
    cache_path = tmp_path / "nested" / "etags.json"
    save_cache_file(str(cache_path), {"https://example.com": {"etag": '"x"'}})
    assert json.loads(cache_path.read_text()) == {
        "https://example.com": {"etag": '"x"'}
    }
    leftovers = [p for p in cache_path.parent.iterdir() if p.name != "etags.json"]
    assert leftovers == []


async def test_http_client_rejects_oversized_response() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, text="x" * 100)

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as raw:
        client = HttpClient(client=raw, max_retries=0, max_response_size=10)
        with pytest.raises(ValueError, match="response too large"):
            await client.get("https://example.com/jobs")


def test_default_user_agent_uses_repo_url() -> None:
    assert "https://github.com/lowkeyshadow/jobot" in DEFAULT_USER_AGENT


def test_parse_args_max_updates_default_and_flag() -> None:
    assert parse_args([]).max_updates == 0
    assert parse_args(["--max-updates", "3500"]).max_updates == 3500


def test_compute_facet_snapshot_shape_active_filter_and_top_1000_cap() -> None:
    from jobot_scraper.main import compute_facet_snapshot

    many_tags = [f"tag{index:04d}" for index in range(1005)]
    active = NormalizedJob.build(
        source="greenhouse",
        title="Backend Engineer",
        company="Acme",
        apply_url="https://boards.greenhouse.io/acme/jobs/1",
        work_mode="remote",
        region="india",
        role_category="backend",
        experience_level="senior",
        tags=many_tags,
        now=NOW,
    ).model_copy(update={"tags": many_tags})
    inactive = NormalizedJob.build(
        source="lever",
        title="Policy Analyst",
        company="Acme",
        apply_url="https://jobs.lever.co/acme/2",
        work_mode="onsite",
        region="us",
        role_category="other",
        tags=["inactive-only-tag"],
        now=NOW,
    ).model_copy(update={"is_active": False, "tags": ["inactive-only-tag"]})

    facets = compute_facet_snapshot([active, inactive])
    assert facets["totalActive"] == 1
    assert facets["workModes"] == [{"value": "remote", "count": 1}]
    assert facets["roleCategories"] == [{"value": "backend", "count": 1}]
    assert facets["regions"] == [{"value": "india", "count": 1}]
    assert facets["experienceLevels"] == [{"value": "senior", "count": 1}]
    assert facets["sources"] == [{"value": "greenhouse", "count": 1}]
    assert len(facets["topTags"]) == 100
    assert len(facets["tagCounts"]) == 1000
    assert "inactive-only-tag" not in facets["tagCounts"]
    assert all(tag in facets["tagCounts"] for tag in facets["topTags"])
    assert facets["tagCounts"]["tag0000"] == 1
