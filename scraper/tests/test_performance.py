"""Performance & reliability regression tests."""

from __future__ import annotations

import asyncio
from datetime import UTC, datetime
from typing import Any

import httpx
import pytest

from jobot_scraper import main as main_mod
from jobot_scraper.adapters import FetchResult
from jobot_scraper.diff_sync import IngestState, SyncResult, run_sync
from jobot_scraper.models import NormalizedJob
from jobot_scraper.r2 import R2Uploader
from jobot_scraper.taxonomy import (
    _ACRONYM_TAG_PATTERNS,
    _TAG_PATTERNS,
    IMPLIED_TAGS,
    TAG_ALIASES,
    extract_tags,
)

NOW = datetime(2026, 12, 15, 20, 15, 0, tzinfo=UTC)


def _reference_extract_tags(text: str) -> list[str]:
    if not text:
        return []
    found: set[str] = set()
    from jobot_scraper.taxonomy import _extract_go_tags

    found.update(_extract_go_tags(text))
    for pattern, tag in _TAG_PATTERNS:
        if pattern.search(text):
            found.add(tag)
    for pattern, tag in _ACRONYM_TAG_PATTERNS:
        if pattern.search(text):
            found.add(tag)
    implied: set[str] = set(found)
    for tag in found:
        for parent in IMPLIED_TAGS.get(tag, ()):
            implied.add(parent)
    return sorted(implied)


SAMPLES = [
    "",
    "plain text",
    "We use React, Postgres, Node.js, Kubernetes and Python.",
    "Modern C++ and C# services with .NET and Go.",
    "RAG pipeline SRE IAM SDK SOC2 B2B CI/CD",
    "a rag tag team sdk",
    "<p>Python and AWS</p>",
    "Django developer Flask API Spring Boot Rails Laravel Next.js React Native SwiftUI",
    "web3 blockchain ethereum evm solana defi smart contracts foundry hardhat wagmi viem zero knowledge zk rollup layer 2 crypto",
    "distributed systems platform embedded systems performance QA automation SRE",
    "visa sponsorship early stage founding engineer relocation assistance 4 day week",
]


def test_extract_tags_matches_reference_on_samples() -> None:
    for text in SAMPLES:
        assert extract_tags(text) == _reference_extract_tags(text), repr(text)


def test_extract_tags_matches_reference_for_every_alias() -> None:
    texts = list(TAG_ALIASES) + ["RAG", "SRE", "IAM", "SDK", "SOC2", "B2B", "CI/CD"]
    for alias in texts:
        assert extract_tags(alias) == _reference_extract_tags(alias), repr(alias)


def test_extract_tags_uses_precomputed_entries() -> None:
    from jobot_scraper import taxonomy

    assert len(taxonomy._TAG_ENTRIES) == len(taxonomy._TAG_PATTERNS)
    assert len(taxonomy._ACRONYM_ENTRIES) == len(taxonomy._ACRONYM_TAG_PATTERNS)
    text = "python react RAG"
    tags = set(extract_tags(text))
    for alias, _pattern, tag in taxonomy._TAG_ENTRIES:
        if alias in text.lower():
            assert tag in tags, (alias, tag)


class _FakeAdapter:
    def __init__(self, name: str | None = None) -> None:
        if name is not None:
            self.adapter = name


def test_adapter_fetch_timeout_values() -> None:
    assert main_mod._adapter_fetch_timeout(_FakeAdapter("yc")) == 60.0
    assert main_mod._adapter_fetch_timeout(_FakeAdapter("hn")) == 60.0
    assert main_mod._adapter_fetch_timeout(_FakeAdapter("greenhouse")) == 25.0
    assert main_mod._adapter_fetch_timeout(_FakeAdapter()) == 25.0


class _HangAdapter:
    adapter = "greenhouse"

    async def fetch(self, client: Any, *, cache: Any = None, now: Any = None) -> Any:
        await asyncio.sleep(30)


class _OkAdapter:
    adapter = "yc"

    async def fetch(self, client: Any, *, cache: Any = None, now: Any = None) -> FetchResult:
        return FetchResult(jobs=[], key="ok")


async def test_fetch_all_applies_per_adapter_timeout(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(main_mod, "_adapter_fetch_timeout", lambda adapter: 0.05)
    results = await main_mod._fetch_all(
        [_HangAdapter(), _OkAdapter()], cache={}, now=NOW, concurrency=1
    )
    assert len(results) == 2
    # Timeouts are surfaced as keyed error FetchResults by _fetch_one,
    # never propagated as raw exceptions (which would lose the board key).
    assert isinstance(results[0], FetchResult)
    assert results[0].key == "greenhouse"
    assert results[0].status == "error"
    assert "timeout" in (results[0].error or "").lower()
    assert isinstance(results[1], FetchResult)


async def test_fetch_all_returns_ok_results_without_timeout(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(main_mod, "_adapter_fetch_timeout", lambda adapter: 5.0)
    results = await main_mod._fetch_all([_OkAdapter()], cache={}, now=NOW, concurrency=1)
    assert results == [FetchResult(jobs=[], key="ok")]


async def test_fetch_all_does_not_starve_queued_adapters(monkeypatch: pytest.MonkeyPatch) -> None:
    class _SlowOkAdapter:
        adapter = "greenhouse"

        def __init__(self, key: str) -> None:
            self.key = key

        async def fetch(self, client: Any, *, cache: Any = None, now: Any = None) -> FetchResult:
            await asyncio.sleep(0.03)
            return FetchResult(jobs=[], key=self.key)

    monkeypatch.setattr(main_mod, "_adapter_fetch_timeout", lambda adapter: 0.06)
    adapters = [_SlowOkAdapter(f"g:{i}") for i in range(4)]
    results = await main_mod._fetch_all(adapters, cache={}, now=NOW, concurrency=1)
    assert [res.key for res in results if isinstance(res, FetchResult)] == [
        "g:0",
        "g:1",
        "g:2",
        "g:3",
    ]


def _job(slug: str, *, html: str = "<p>Python and AWS.</p>") -> NormalizedJob:
    return NormalizedJob.build(
        source="greenhouse",
        title="Backend Engineer",
        company="Acme",
        apply_url=f"https://boards.greenhouse.io/acme/jobs/{slug}",
        source_url=f"https://boards.greenhouse.io/acme/jobs/{slug}",
        description_html=html,
        posted_at="2026-12-01T00:00:00Z",
        now=NOW,
    )


def _uploader(**overrides: Any) -> R2Uploader:
    params = {
        "endpoint": "https://acct123.r2.cloudflarestorage.com",
        "bucket": "jobot-descriptions",
        "access_key_id": "AKIAEXAMPLEKEY",
        "secret_access_key": "secret-access-key-value",
        "concurrency": 4,
    }
    params.update(overrides)
    return R2Uploader(**params)


async def test_r2_uploader_skips_duplicate_head_on_second_call() -> None:
    job = _job("1", html="<p>Same description</p>")
    dup = job.model_copy(update={"id": "x" * 24})
    calls: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(request.method)
        if request.method == "HEAD":
            return httpx.Response(404)
        return httpx.Response(200)

    uploader = _uploader()
    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        first = await uploader.upload_jobs(client, [job])
        second = await uploader.upload_jobs(client, [dup])

    assert calls == ["HEAD", "PUT"]
    assert second[0].description_key == f"jobs/{job.content_hash}.html"
    assert second[0].description_html == ""
    assert first[0].description_html == ""


def test_parse_args_max_sync_seconds() -> None:
    args = main_mod.parse_args([])
    assert args.max_sync_seconds is None
    args = main_mod.parse_args(["--max-sync-seconds", "900"])
    assert args.max_sync_seconds == 900.0


def test_run_passes_max_sync_seconds(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(main_mod, "load_sources", lambda *a, **k: {})
    monkeypatch.setattr(main_mod, "build_adapters", lambda config, **k: [])
    captured: dict[str, Any] = {}

    async def fake_run_sync(client: Any, **kwargs: Any) -> SyncResult:
        captured.update(kwargs)
        return SyncResult()

    monkeypatch.setattr(main_mod, "run_sync", fake_run_sync)
    args = main_mod.parse_args(["--dry-run", "--max-sync-seconds", "900"])
    stats = asyncio.run(main_mod.run(args))
    assert captured["max_sync_seconds"] == 900.0
    assert stats is not None


async def test_run_caps_r2_uploader_concurrency(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(main_mod, "load_sources", lambda *a, **k: {})
    monkeypatch.setattr(main_mod, "build_adapters", lambda config, **k: [])
    captured: dict[str, int] = {}

    class _FakeR2:
        @classmethod
        def from_env(cls, *, concurrency: int) -> _FakeR2:
            captured["concurrency"] = concurrency
            return cls()

    monkeypatch.setattr(main_mod, "R2Uploader", _FakeR2)
    args = main_mod.parse_args(["--dry-run", "--concurrency", "32"])
    await main_mod.run(args)
    assert captured["concurrency"] == 24


async def test_run_sync_max_sync_seconds_cutoff_defers_remaining() -> None:
    jobs = [_job(str(index)) for index in range(3)]
    source_stats = [
        {
            "key": "greenhouse:acme",
            "adapter": "greenhouse",
            "label": "Acme",
            "enabled": True,
            "last_run_at": "2026-12-15T20:15:00Z",
            "last_status": "ok",
            "last_error": None,
            "active_count": 1,
        }
    ]
    run_summary = {
        "started_at": "2026-12-15T20:15:00Z",
        "finished_at": "2026-12-15T20:15:00Z",
        "status": "ok",
        "fetched_count": 0,
        "inserted_count": 0,
        "updated_count": 0,
        "expired_count": 0,
        "duration_ms": 0,
    }

    def handler(request: httpx.Request) -> httpx.Response:
        assert request.url.path == "/api/ingest"
        return httpx.Response(200, json={"ok": True, "inserted": 1})

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        result = await run_sync(
            client,
            base_url="https://jobot.example",
            secret="s3cret",
            local_jobs=jobs,
            state=IngestState(jobs={}),
            now=NOW,
            chunk_size=1,
            max_sync_seconds=0.0,
            source_stats=source_stats,
            run_summary=run_summary,
        )

    assert result.budget_exhausted is True
    assert result.deferred_jobs == 2
    assert result.inserted == 1
    assert len(result.payloads) == 2
    final_payload = result.payloads[-1]
    assert final_payload["jobs"] == []
    assert final_payload["source_stats"] == source_stats
    assert final_payload["run"]["status"] == "partial"
    assert final_payload["run"]["inserted_count"] == 1
    assert len(result.payloads[0]["jobs"]) == 1
