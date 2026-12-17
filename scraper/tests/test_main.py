"""CLI parsing, adapter construction, and collection tests."""

from __future__ import annotations

from datetime import UTC, datetime

from jobot_scraper.adapters import FeedAdapter, FetchResult, GreenhouseAdapter
from jobot_scraper.main import (
    DEFAULT_BASE_URL,
    build_adapters,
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
