"""Delta diffing and ingest sync tests."""

from __future__ import annotations

import json
from datetime import UTC, datetime

import httpx
import pytest

from jobot_scraper import diff_sync
from jobot_scraper.diff_sync import (
    IngestState,
    RemoteJobState,
    chunked,
    compute_delta,
    parse_state,
    post_ingest,
    run_sync,
)
from jobot_scraper.models import NormalizedJob, to_iso
from jobot_scraper.r2 import R2Uploader

NOW = datetime(2026, 12, 15, 20, 15, 0, tzinfo=UTC)


def _job(
    slug: str,
    *,
    title: str = "Backend Engineer",
    token: str = "acme",
    work_mode: str | None = None,
    posted_at: str = "2026-12-01T00:00:00Z",
) -> NormalizedJob:
    return NormalizedJob.build(
        source="greenhouse",
        title=title,
        company="Acme",
        company_slug=token,
        apply_url=f"https://boards.greenhouse.io/{token}/jobs/{slug}",
        source_url=f"https://boards.greenhouse.io/{token}/jobs/{slug}",
        location="Remote",
        description_html="<p>Python and AWS.</p>",
        posted_at=posted_at,
        work_mode=work_mode,
        now=NOW,
    )


def test_parse_state_from_jobs_list() -> None:
    state = parse_state(
        {
            "jobs": [
                {
                    "id": "abc",
                    "content_hash": "hash1",
                    "last_seen_at": "2026-12-14T00:00:00Z",
                    "source": "greenhouse",
                }
            ]
        }
    )
    assert state.jobs["abc"].content_hash == "hash1"
    assert state.jobs["abc"].source == "greenhouse"


def test_parse_state_from_hashes_map() -> None:
    state = parse_state({"hashes": {"abc": "hash1"}})
    assert state.hashes == {"abc": "hash1"}


def test_parse_state_from_hashes_list() -> None:
    state = parse_state(
        {
            "generated_at": "2026-12-15T00:00:00Z",
            "count": 1,
            "hashes": [
                {
                    "id": "abc",
                    "content_hash": "hash1",
                    "last_seen_at": "2026-12-14T00:00:00Z",
                    "source": "hn",
                }
            ],
        }
    )
    assert state.jobs["abc"].content_hash == "hash1"
    assert state.jobs["abc"].source == "hn"


def test_compute_delta_classifies_new_updated_expired() -> None:
    local_new = _job("new")
    local_updated = _job("updated", title="Staff Backend Engineer")
    remote_state = IngestState(
        jobs={
            local_updated.id: RemoteJobState(
                id=local_updated.id,
                content_hash="stale-hash",
                last_seen_at="2026-12-14T00:00:00Z",
                source="greenhouse",
            ),
            "expired-job": RemoteJobState(
                id="expired-job",
                content_hash="x",
                last_seen_at="2026-11-01T00:00:00Z",
                source="greenhouse",
            ),
            "recent-job": RemoteJobState(
                id="recent-job",
                content_hash="y",
                last_seen_at="2026-12-14T00:00:00Z",
                source="greenhouse",
            ),
        }
    )
    delta = compute_delta([local_new, local_updated], remote_state, now=NOW)
    assert [job.id for job in delta.new] == [local_new.id]
    assert [job.id for job in delta.updated] == [local_updated.id]
    assert delta.expired == ["expired-job"]
    assert delta.counts == {"new": 1, "updated": 1, "expired": 1}


def test_compute_delta_respects_source_filter() -> None:
    state = IngestState(
        jobs={
            "gh": RemoteJobState(
                id="gh",
                last_seen_at="2026-11-01T00:00:00Z",
                source="greenhouse",
            ),
            "lever": RemoteJobState(
                id="lever",
                last_seen_at="2026-11-01T00:00:00Z",
                source="lever",
            ),
        }
    )
    delta = compute_delta([], state, now=NOW, sources=["greenhouse"])
    assert delta.expired == ["gh"]


def test_chunked_splits_and_validates() -> None:
    jobs = [_job(str(index)) for index in range(5)]
    assert [len(batch) for batch in chunked(jobs, 2)] == [2, 2, 1]
    try:
        list(chunked(jobs, 0))
    except ValueError:
        pass
    else:  # pragma: no cover
        raise AssertionError("expected ValueError for chunk size 0")


async def test_run_sync_posts_chunked_batches_with_auth() -> None:
    jobs = [_job("1"), _job("2"), _job("3")]
    payloads: list[dict] = []
    auth_headers: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        assert request.url.path == "/api/ingest"
        auth_headers.append(request.headers["Authorization"])
        payloads.append(json.loads(request.content))
        return httpx.Response(200, json={"ok": True, "inserted": 2})

    state = IngestState(
        jobs={
            "old": RemoteJobState(
                id="old",
                last_seen_at="2026-11-01T00:00:00Z",
                source="greenhouse",
            )
        }
    )
    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        result = await run_sync(
            client,
            base_url="https://jobot.example",
            secret="s3cret",
            local_jobs=jobs,
            state=state,
            now=NOW,
            chunk_size=2,
        )

    assert result.inserted == 3
    assert result.updated == 0
    assert result.expired == 1
    assert result.batches == 2
    assert all(header == "Bearer s3cret" for header in auth_headers)
    assert [len(payload["jobs"]) for payload in payloads] == [2, 1]
    assert payloads[0]["expire_ids"] == ["old"]
    assert "expire_ids" not in payloads[1]


async def test_run_sync_dry_run_makes_no_requests() -> None:
    def handler(request: httpx.Request) -> httpx.Response:  # pragma: no cover
        raise AssertionError("no network calls expected in dry-run")

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        result = await run_sync(
            client,
            base_url="https://jobot.example",
            secret="s3cret",
            local_jobs=[_job("1"), _job("2")],
            state=IngestState(),
            now=NOW,
            chunk_size=50,
            dry_run=True,
        )

    assert result.dry_run is True
    assert result.batches == 0
    assert result.inserted == 2
    assert len(result.payloads) == 1


def test_compute_delta_orders_remote_and_newest_first() -> None:
    onsite_old = _job("onsite-old", work_mode="onsite", posted_at="2026-12-01T00:00:00Z")
    remote_old = _job("remote-old", work_mode="remote", posted_at="2026-12-01T00:00:00Z")
    remote_new = _job("remote-new", work_mode="remote", posted_at="2026-12-10T00:00:00Z")
    hybrid_mid = _job("hybrid-mid", work_mode="hybrid", posted_at="2026-12-05T00:00:00Z")
    delta = compute_delta(
        [onsite_old, remote_old, remote_new, hybrid_mid], IngestState(), now=NOW
    )
    assert [job.id for job in delta.new] == [
        remote_new.id,
        remote_old.id,
        hybrid_mid.id,
        onsite_old.id,
    ]


async def test_post_ingest_retries_transient_then_succeeds(monkeypatch) -> None:
    sleeps: list[float] = []

    async def fake_sleep(delay: float) -> None:
        sleeps.append(delay)

    monkeypatch.setattr(diff_sync.asyncio, "sleep", fake_sleep)
    calls: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(request)
        if len(calls) < 3:
            return httpx.Response(503, text="busy")
        return httpx.Response(200, json={"ok": True})

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        result = await post_ingest(
            client, base_url="https://jobot.example", secret="s", payload={"jobs": []}
        )

    assert result == {"ok": True}
    assert len(calls) == 3
    assert sleeps == [0.5, 1.0]


async def test_post_ingest_final_error_includes_status_and_truncated_body(monkeypatch) -> None:
    async def fake_sleep(delay: float) -> None:
        return None

    monkeypatch.setattr(diff_sync.asyncio, "sleep", fake_sleep)
    body = "D1_ERROR: constraint failed " + ("x" * 500)
    calls: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(request)
        return httpx.Response(500, text=body)

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        with pytest.raises(httpx.HTTPStatusError) as exc_info:
            await post_ingest(
                client, base_url="https://jobot.example", secret="s", payload={"jobs": []}
            )

    message = str(exc_info.value)
    assert len(calls) == 3
    assert "500" in message
    assert body[:400] in message
    assert body[:401] not in message


async def test_run_sync_bisects_large_batch_on_5xx(monkeypatch) -> None:
    async def fake_sleep(delay: float) -> None:
        return None

    monkeypatch.setattr(diff_sync.asyncio, "sleep", fake_sleep)
    jobs = [_job(str(index)) for index in range(20)]
    payload_sizes: list[int] = []

    def handler(request: httpx.Request) -> httpx.Response:
        payload = json.loads(request.content)
        size = len(payload["jobs"])
        payload_sizes.append(size)
        if size > 10:
            return httpx.Response(500, text="too big")
        return httpx.Response(200, json={"ok": True})

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        result = await run_sync(
            client,
            base_url="https://jobot.example",
            secret="s3cret",
            local_jobs=jobs,
            state=IngestState(),
            now=NOW,
            chunk_size=50,
        )

    assert result.inserted == 20
    assert payload_sizes[:3] == [20, 20, 20]
    assert payload_sizes[3:] == [10, 10]
    assert result.batches == 2


async def test_run_sync_chunks_source_stats_over_200() -> None:
    stats = [{"key": f"src-{index}"} for index in range(250)]
    payloads: list[dict] = []

    def handler(request: httpx.Request) -> httpx.Response:
        payloads.append(json.loads(request.content))
        return httpx.Response(200, json={"ok": True})

    run_summary = {"duration_ms": 1}
    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        result = await run_sync(
            client,
            base_url="https://jobot.example",
            secret="s3cret",
            local_jobs=[],
            state=IngestState(),
            now=NOW,
            source_stats=stats,
            run_summary=run_summary,
        )

    assert [len(payload["source_stats"]) for payload in payloads] == [200, 50]
    assert payloads[0].get("run") is None
    assert payloads[1]["run"] == run_summary
    assert result.batches == 2


async def test_run_sync_posts_remaining_source_stats_as_followups() -> None:
    stats = [{"key": f"src-{index}"} for index in range(250)]
    payloads: list[dict] = []

    def handler(request: httpx.Request) -> httpx.Response:
        payloads.append(json.loads(request.content))
        return httpx.Response(200, json={"ok": True})

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        result = await run_sync(
            client,
            base_url="https://jobot.example",
            secret="s3cret",
            local_jobs=[_job("1")],
            state=IngestState(),
            now=NOW,
            source_stats=stats,
            run_summary={"duration_ms": 2},
        )

    assert len(payloads) == 2
    assert len(payloads[0]["jobs"]) == 1
    assert len(payloads[0]["source_stats"]) == 200
    assert payloads[0].get("run") is None
    assert payloads[1]["jobs"] == []
    assert len(payloads[1]["source_stats"]) == 50
    assert payloads[1]["run"] == {"duration_ms": 2}
    assert result.batches == 2


async def test_run_sync_tracks_rows_written_pruned_and_conservative_estimate() -> None:
    jobs = [_job("1"), _job("2"), _job("3")]
    payloads: list[dict] = []
    call_idx = 0

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal call_idx
        payloads.append(json.loads(request.content))
        call_idx += 1
        if call_idx == 1:
            return httpx.Response(200, json={"ok": True, "rows_written": 25})
        # Second batch omits rows_written -> falls back to len(jobs) * 14 = 14
        return httpx.Response(200, json={"ok": True, "jobs_pruned": 7})

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        result = await run_sync(
            client,
            base_url="https://jobot.example",
            secret="s3cret",
            local_jobs=jobs,
            state=IngestState(),
            now=NOW,
            chunk_size=2,
            prune_days=30,
        )

    assert result.rows_written == 25 + 14
    assert result.jobs_pruned == 7
    assert result.budget_exhausted is False
    assert result.deferred_jobs == 0
    assert "prune_before" not in payloads[0]
    assert payloads[1]["prune_before"] == to_iso(NOW - diff_sync.timedelta(days=30))
    assert result.to_dict()["rows_written"] == 39
    assert result.to_dict()["jobs_pruned"] == 7


async def test_run_sync_stops_cleanly_when_write_budget_exhausted() -> None:
    new_jobs = [
        _job("new-1", work_mode="remote", posted_at="2026-12-10T00:00:00Z"),
        _job("new-2", work_mode="remote", posted_at="2026-12-09T00:00:00Z"),
        _job("new-3", work_mode="remote", posted_at="2026-12-08T00:00:00Z"),
    ]
    updated_job = _job("upd-1", title="Staff Engineer", work_mode="onsite")
    state = IngestState(
        jobs={
            updated_job.id: RemoteJobState(
                id=updated_job.id,
                content_hash="stale-hash",
                last_seen_at="2026-12-14T00:00:00Z",
                source="greenhouse",
            )
        }
    )

    payloads: list[dict] = []

    def handler(request: httpx.Request) -> httpx.Response:
        payload = json.loads(request.content)
        payloads.append(payload)
        if payload["jobs"]:
            return httpx.Response(200, json={"ok": True, "rows_written": 60})
        return httpx.Response(200, json={"ok": True, "rows_written": 5, "jobs_pruned": 3})

    run_summary = {
        "started_at": "2026-12-15T20:15:00Z",
        "status": "ok",
        "fetched_count": 4,
        "inserted_count": 3,
        "updated_count": 1,
        "expired_count": 0,
        "duration_ms": 123,
    }
    stats = [{"key": "greenhouse:acme", "adapter": "greenhouse", "label": "Acme"}]

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        result = await run_sync(
            client,
            base_url="https://jobot.example",
            secret="s3cret",
            local_jobs=[updated_job, *new_jobs],
            state=state,
            now=NOW,
            chunk_size=2,
            max_rows_written=50,
            prune_days=14,
            source_stats=stats,
            run_summary=run_summary,
        )

    assert len(payloads) == 2
    assert len(payloads[0]["jobs"]) == 2
    # updated jobs must be synced before new jobs
    assert [job["id"] for job in payloads[0]["jobs"]] == [
        updated_job.id,
        new_jobs[0].id,
    ]
    assert payloads[1]["jobs"] == []
    assert payloads[1]["source_stats"] == stats
    assert payloads[1]["prune_before"] == to_iso(NOW - diff_sync.timedelta(days=14))
    assert payloads[1]["run"]["status"] == "partial"
    assert "deferred 2 jobs" in payloads[1]["run"]["notes"]
    assert payloads[1]["run"]["inserted_count"] == 2
    assert payloads[1]["run"]["updated_count"] == 0
    # Caller's original dict is not mutated
    assert run_summary["status"] == "ok"

    assert result.budget_exhausted is True
    assert result.deferred_jobs == 2
    assert result.inserted == 2
    assert result.updated == 0
    assert result.rows_written == 65
    assert result.jobs_pruned == 3
    assert result.batches == 2


async def test_run_sync_uploads_only_synced_batches_to_r2() -> None:
    jobs = [_job("1"), _job("2"), _job("3")]
    r2_puts: list[str] = []
    ingest_payloads: list[dict] = []

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.host == "acct.r2.cloudflarestorage.com":
            if request.method == "HEAD":
                return httpx.Response(404)
            r2_puts.append(request.url.path)
            return httpx.Response(200)
        payload = json.loads(request.content)
        ingest_payloads.append(payload)
        return httpx.Response(200, json={"ok": True, "rows_written": 100})

    uploader = R2Uploader(
        endpoint="https://acct.r2.cloudflarestorage.com",
        bucket="jobot-html",
        access_key_id="key",
        secret_access_key="secret",
    )

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        result = await run_sync(
            client,
            base_url="https://jobot.example",
            secret="s3cret",
            local_jobs=jobs,
            state=IngestState(),
            now=NOW,
            chunk_size=2,
            max_rows_written=50,
            prune_days=None,
            r2_uploader=uploader,
        )

    # Batch 0 (2 jobs) hits budget cutoff; batch 1 (1 job) is deferred and not uploaded to R2.
    assert len(r2_puts) == 2
    assert len(ingest_payloads) == 1
    for synced_job in ingest_payloads[0]["jobs"]:
        assert synced_job["description_key"] == f"jobs/{synced_job['content_hash']}.html"
        assert synced_job["description_html"] == ""
    assert "prune_before" not in ingest_payloads[0]
    assert result.budget_exhausted is True
    assert result.deferred_jobs == 1


def test_delta_updated_synced_before_new() -> None:
    updated_job = _job("upd-1", title="Staff Engineer")
    new_job = _job("new-1")
    state = IngestState(
        jobs={
            updated_job.id: RemoteJobState(
                id=updated_job.id,
                content_hash="stale-hash",
                last_seen_at="2026-12-14T00:00:00Z",
                source="greenhouse",
            )
        }
    )
    delta = compute_delta([updated_job, new_job], state, now=NOW)
    assert [job.id for job in delta.changed] == [updated_job.id, new_job.id]


def test_delta_new_sorted_by_priority() -> None:
    other_job = _job("other-1", title="Policy Analyst")
    eng_job = _job("eng-1", title="Backend Engineer")
    delta = compute_delta([other_job, eng_job], IngestState(), now=NOW)
    assert [job.id for job in delta.new] == [eng_job.id, other_job.id]


async def test_run_sync_handles_d1_write_quota_error_gracefully(
    monkeypatch,
) -> None:
    async def fake_sleep(delay: float) -> None:
        return None

    monkeypatch.setattr(diff_sync.asyncio, "sleep", fake_sleep)
    jobs = [_job("1"), _job("2"), _job("3")]
    payloads: list[dict] = []

    def handler(request: httpx.Request) -> httpx.Response:
        payload = json.loads(request.content)
        payloads.append(payload)
        if not payload["jobs"]:
            return httpx.Response(200, json={"ok": True, "rows_written": 0})
        if len(payload["jobs"]) == 1:
            return httpx.Response(
                500, text="D1_ERROR: daily write quota exceeded (rows_written=100 exceeded)"
            )
        return httpx.Response(200, json={"ok": True, "rows_written": 2})

    stats = [{"key": "greenhouse:acme", "adapter": "greenhouse", "label": "Acme"}]
    run_summary = {
        "started_at": "2026-12-15T20:15:00Z",
        "status": "ok",
        "fetched_count": 3,
        "inserted_count": 3,
        "updated_count": 0,
        "expired_count": 0,
        "duration_ms": 123,
    }

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        result = await run_sync(
            client,
            base_url="https://jobot.example",
            secret="s3cret",
            local_jobs=jobs,
            state=IngestState(),
            now=NOW,
            chunk_size=2,
            source_stats=stats,
            run_summary=run_summary,
        )

    assert result.budget_exhausted is True
    assert result.deferred_jobs == 1
    assert result.inserted == 2
    # Batch 0 (2 jobs) succeeded; the 1-job batch failed (3 attempts due to
    # retries); a 0-job summary batch with source_stats and run is flushed.
    assert len(payloads) == 5
    assert len(payloads[0]["jobs"]) == 2
    assert all(len(payload["jobs"]) == 1 for payload in payloads[1:4])
    assert payloads[4]["jobs"] == []
    assert payloads[4]["source_stats"] == stats
    assert payloads[4]["run"]["budget_exhausted"] is True
    assert payloads[4]["run"]["deferred_jobs"] == 1
