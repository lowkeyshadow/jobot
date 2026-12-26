"""Normalized job model, hashing, and canonical URL tests."""

from __future__ import annotations

from datetime import UTC, datetime

from jobot_scraper.models import (
    CONTENT_HASH_FIELDS,
    NormalizedJob,
    canonicalize_url,
    deterministic_id,
    parse_timestamp,
    to_iso,
)

NOW = datetime(2026, 12, 15, 20, 15, 0, tzinfo=UTC)


def _build(**overrides):
    params = {
        "source": "greenhouse",
        "title": "Senior Python Engineer",
        "company": "Acme",
        "apply_url": "https://boards.greenhouse.io/acme/jobs/1",
        "source_url": "https://boards.greenhouse.io/acme/jobs/1",
        "location": "Remote - US",
        "description_html": "<p>Python, AWS, and Postgres.</p>",
        "posted_at": "2026-12-01T00:00:00Z",
        "now": NOW,
    }
    params.update(overrides)
    return NormalizedJob.build(**params)


def test_canonicalize_url_strips_tracking_and_fragment() -> None:
    url = "HTTPS://Boards.Greenhouse.io/acme/jobs/1/?utm_source=x&b=2&a=1#apply"
    assert canonicalize_url(url) == "https://boards.greenhouse.io/acme/jobs/1?a=1&b=2"


def test_deterministic_id_is_stable_and_24_hex_chars() -> None:
    first = deterministic_id("greenhouse", "https://boards.greenhouse.io/acme/jobs/1")
    second = deterministic_id(
        "greenhouse", "https://boards.greenhouse.io/acme/jobs/1?utm_source=newsletter"
    )
    assert first == second
    assert len(first) == 24
    assert all(char in "0123456789abcdef" for char in first)
    assert first != deterministic_id("lever", "https://boards.greenhouse.io/acme/jobs/1")


def test_build_populates_taxonomy_and_sanitizes() -> None:
    job = _build()
    assert job.id == deterministic_id("greenhouse", job.apply_url)
    assert job.work_mode == "remote"
    assert job.region == "us"
    assert job.role_category == "backend"
    assert job.experience_level == "senior"
    assert {"python", "aws", "postgresql"} <= set(job.tags)
    assert "script" not in job.description_html.lower()
    assert len(job.description_snippet) <= 360
    assert job.posted_at == "2026-12-01T00:00:00Z"
    assert job.first_seen_at == "2026-12-15T20:15:00Z"
    assert job.last_seen_at == job.first_seen_at


def test_content_hash_is_deterministic_and_sensitive_to_mutable_fields() -> None:
    first = _build()
    second = _build()
    changed = _build(title="Staff Python Engineer")
    exp_changed = _build(
        title="Software Engineer",
        description_html="<p>1-2 years of experience with Python.</p>",
    )
    exp_override = _build(
        title="Software Engineer",
        description_html="<p>1-2 years of experience with Python.</p>",
        experience_level="mid",
    )
    assert "experience_level" in CONTENT_HASH_FIELDS
    assert first.content_hash == second.content_hash
    assert first.content_hash != changed.content_hash
    assert exp_changed.experience_level == "junior_mid"
    assert exp_override.experience_level == "mid"
    assert exp_changed.content_hash != exp_override.content_hash
    assert len(first.content_hash) == 64


def test_to_record_and_to_payload_include_experience_level() -> None:
    job = _build()
    record = job.to_record()
    payload = job.to_payload()
    assert record["tags_json"].startswith("[")
    assert "tags" not in record
    assert record["tags_text"]
    assert record["is_active"] == 1
    assert record["experience_level"] == "senior"
    assert payload["experience_level"] == "senior"
    assert payload["is_active"] is True
    assert payload["tags"] == job.tags
    assert payload["description_key"] == ""
    assert job.to_ingest_dict() == payload
    expected = {
        "id",
        "content_hash",
        "source",
        "external_id",
        "company",
        "company_slug",
        "title",
        "location",
        "work_mode",
        "region",
        "role_category",
        "experience_level",
        "tags_json",
        "tags_text",
        "salary_min",
        "salary_max",
        "salary_currency",
        "apply_url",
        "source_url",
        "description_snippet",
        "description_html",
        "description_key",
        "posted_at",
        "first_seen_at",
        "last_seen_at",
        "is_active",
        "canonical_key",
        "years_min",
        "years_max",
        "quality_score",
        "intelligence_json",
    }
    assert set(record) == expected
    assert "description_key" not in CONTENT_HASH_FIELDS
    with_key = job.model_copy(update={"description_key": f"jobs/{job.content_hash}.html"})
    assert with_key.compute_content_hash() == job.compute_content_hash()


def test_build_requires_a_url() -> None:
    try:
        NormalizedJob.build(
            source="greenhouse",
            title="x",
            company="y",
            apply_url="",
            source_url="",
            now=NOW,
        )
    except ValueError as exc:
        assert "apply_url" in str(exc)
    else:  # pragma: no cover
        raise AssertionError("expected ValueError")


def test_timestamp_helpers() -> None:
    assert to_iso(NOW) == "2026-12-15T20:15:00Z"
    assert parse_timestamp(1765000000).year == 2025
    assert parse_timestamp("2026-12-01").isoformat() == "2026-12-01T00:00:00+00:00"
    assert parse_timestamp(1765000000000).year == 2025


def test_canonicalize_url_rejects_relative_and_non_http_urls() -> None:
    assert canonicalize_url("jobs.html?id=1") == ""
    assert canonicalize_url("/jobs/123") == ""
    assert canonicalize_url("//boards.greenhouse.io/acme/jobs/1") == ""
    assert canonicalize_url("mailto:hr@example.com") == ""
    assert canonicalize_url("javascript:alert(1)") == ""
    assert canonicalize_url("ftp://example.com/jobs/1") == ""
    assert canonicalize_url("boards.greenhouse.io/acme/jobs/1") == ""


def test_with_updates_recomputes_content_hash_when_needed() -> None:
    job = _build()
    updated = job.with_updates(title="Staff Python Engineer")
    assert updated.content_hash == updated.compute_content_hash()
    assert updated.content_hash != job.content_hash

    with_key = job.with_updates(description_key=f"jobs/{job.content_hash}.html")
    assert with_key.content_hash == job.content_hash


def test_build_calls_compute_quality_once(monkeypatch) -> None:
    from jobot_scraper import taxonomy

    calls = 0
    original = taxonomy._compute_quality

    def counted(*args, **kwargs):
        nonlocal calls
        calls += 1
        return original(*args, **kwargs)

    monkeypatch.setattr(taxonomy, "_compute_quality", counted)
    _build()
    assert calls == 1

