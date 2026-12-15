"""Delta diffing and ingest sync tests."""

from __future__ import annotations

import json
from datetime import UTC, datetime

import httpx

from jobot_scraper.diff_sync import (
    IngestState,
    RemoteJobState,
    chunked,
    compute_delta,
    parse_state,
    run_sync,
)
from jobot_scraper.models import NormalizedJob

NOW = datetime(2026, 12, 15, 20, 15, 0, tzinfo=UTC)


def _job(slug: str, *, title: str = "Backend Engineer", token: str = "acme") -> NormalizedJob:
    return NormalizedJob.build(
        source="greenhouse",
        title=title,
        company="Acme",
        company_slug=token,
        apply_url=f"https://boards.greenhouse.io/{token}/jobs/{slug}",
        source_url=f"https://boards.greenhouse.io/{token}/jobs/{slug}",
        location="Remote",
        description_html="<p>Python and AWS.</p>",
        posted_at="2026-12-01T00:00:00Z",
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
