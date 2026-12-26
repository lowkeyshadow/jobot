"""S3-compatible Cloudflare R2 HTML description uploader tests."""

from __future__ import annotations

import asyncio
import hashlib
import hmac
from datetime import UTC, datetime

import httpx

from jobot_scraper import r2
from jobot_scraper.models import NormalizedJob
from jobot_scraper.r2 import (
    CACHE_CONTROL_HEADER,
    CONTENT_DISPOSITION_HEADER,
    HTML_CONTENT_TYPE,
    R2Uploader,
)

NOW = datetime(2026, 12, 16, 10, 30, 0, tzinfo=UTC)


def _job(slug: str, *, html: str = "<p>Python and Cloudflare Workers.</p>") -> NormalizedJob:
    return NormalizedJob.build(
        source="greenhouse",
        title="Backend Engineer",
        company="Acme",
        apply_url=f"https://boards.greenhouse.io/acme/jobs/{slug}",
        source_url=f"https://boards.greenhouse.io/acme/jobs/{slug}",
        description_html=html,
        posted_at="2026-12-15T00:00:00Z",
        now=NOW,
    )


def _uploader(**overrides) -> R2Uploader:
    params = {
        "endpoint": "https://acct123.r2.cloudflarestorage.com",
        "bucket": "jobot-descriptions",
        "access_key_id": "AKIAEXAMPLEKEY",
        "secret_access_key": "secret-access-key-value",
        "concurrency": 4,
    }
    params.update(overrides)
    return R2Uploader(**params)


def test_r2_uploader_from_env_requires_all_four_vars(monkeypatch) -> None:
    for var in ("R2_ENDPOINT", "R2_BUCKET", "R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY"):
        monkeypatch.delenv(var, raising=False)
    assert R2Uploader.from_env().enabled is False

    monkeypatch.setenv("R2_ENDPOINT", "https://acct.r2.cloudflarestorage.com")
    monkeypatch.setenv("R2_BUCKET", "bucket")
    monkeypatch.setenv("R2_ACCESS_KEY_ID", "key")
    monkeypatch.setenv("R2_SECRET_ACCESS_KEY", "")
    assert R2Uploader.from_env().enabled is False

    monkeypatch.setenv("R2_SECRET_ACCESS_KEY", "secret")
    uploader = R2Uploader.from_env()
    assert uploader.enabled is True
    assert uploader.region == "auto"


async def test_disabled_uploader_returns_jobs_unchanged_without_requests() -> None:
    def handler(request: httpx.Request) -> httpx.Response:  # pragma: no cover
        raise AssertionError("no HTTP calls expected when R2 is disabled")

    job = _job("1")
    uploader = R2Uploader()
    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        result = await uploader.upload_jobs(client, [job])

    assert result == [job]
    assert result[0].description_html == job.description_html
    assert result[0].description_key == ""


def test_sigv4_signing_is_deterministic_and_matches_spec() -> None:
    uploader = _uploader(endpoint="https://acct123.r2.cloudflarestorage.com/")
    body = b"<p>Hello</p>"
    headers = uploader.sign_headers(
        "PUT",
        "jobs/abc.html",
        body=body,
        extra_headers={
            "Content-Type": HTML_CONTENT_TYPE,
            "Content-Disposition": CONTENT_DISPOSITION_HEADER,
            "Cache-Control": CACHE_CONTROL_HEADER,
        },
        now=NOW,
    )

    payload_hash = hashlib.sha256(body).hexdigest()
    assert headers["x-amz-date"] == "20261216T103000Z"
    assert headers["x-amz-content-sha256"] == payload_hash
    assert headers["Content-Type"] == HTML_CONTENT_TYPE
    assert headers["Content-Disposition"] == CONTENT_DISPOSITION_HEADER
    assert headers["Cache-Control"] == CACHE_CONTROL_HEADER

    canonical_headers = (
        f"cache-control:{CACHE_CONTROL_HEADER}\n"
        f"content-disposition:{CONTENT_DISPOSITION_HEADER}\n"
        f"content-type:{HTML_CONTENT_TYPE}\n"
        "host:acct123.r2.cloudflarestorage.com\n"
        f"x-amz-content-sha256:{payload_hash}\n"
        "x-amz-date:20261216T103000Z\n"
    )
    signed_headers = (
        "cache-control;content-disposition;content-type;host;x-amz-content-sha256;x-amz-date"
    )
    canonical_request = "\n".join(
        (
            "PUT",
            "/jobot-descriptions/jobs/abc.html",
            "",
            canonical_headers,
            signed_headers,
            payload_hash,
        )
    )
    scope = "20261216/auto/s3/aws4_request"
    string_to_sign = "\n".join(
        (
            "AWS4-HMAC-SHA256",
            "20261216T103000Z",
            scope,
            hashlib.sha256(canonical_request.encode()).hexdigest(),
        )
    )
    k_date = hmac.new(b"AWS4secret-access-key-value", b"20261216", hashlib.sha256).digest()
    k_region = hmac.new(k_date, b"auto", hashlib.sha256).digest()
    k_service = hmac.new(k_region, b"s3", hashlib.sha256).digest()
    k_signing = hmac.new(k_service, b"aws4_request", hashlib.sha256).digest()
    expected_sig = hmac.new(k_signing, string_to_sign.encode(), hashlib.sha256).hexdigest()

    assert headers["Authorization"] == (
        f"AWS4-HMAC-SHA256 Credential=AKIAEXAMPLEKEY/{scope}, "
        f"SignedHeaders={signed_headers}, Signature={expected_sig}"
    )


async def test_head_200_skips_put_and_404_triggers_put() -> None:
    existing = _job("existing", html="<p>Existing description</p>")
    missing = _job("missing", html="<p>New description</p>")
    empty = _job("empty", html="")

    requests: list[tuple[str, str, dict[str, str], bytes]] = []
    existing_key = f"jobs/{existing.content_hash}.html"
    missing_key = f"jobs/{missing.content_hash}.html"

    def handler(request: httpx.Request) -> httpx.Response:
        requests.append(
            (
                request.method,
                request.url.path,
                dict(request.headers),
                request.content,
            )
        )
        assert request.headers["authorization"].startswith("AWS4-HMAC-SHA256 ")
        if request.method == "HEAD" and request.url.path.endswith(existing_key):
            return httpx.Response(200)
        if request.method == "HEAD" and request.url.path.endswith(missing_key):
            return httpx.Response(404)
        if request.method == "PUT" and request.url.path.endswith(missing_key):
            return httpx.Response(200)
        raise AssertionError(f"unexpected request {request.method} {request.url}")

    uploader = _uploader()
    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        updated = await uploader.upload_jobs(client, [existing, missing, empty])

    assert [(method, path) for method, path, _, _ in requests] == [
        ("HEAD", f"/jobot-descriptions/{existing_key}"),
        ("HEAD", f"/jobot-descriptions/{missing_key}"),
        ("PUT", f"/jobot-descriptions/{missing_key}"),
    ]
    put_headers = requests[2][2]
    assert put_headers["content-type"] == HTML_CONTENT_TYPE
    assert put_headers["content-disposition"] == CONTENT_DISPOSITION_HEADER
    assert put_headers["cache-control"] == CACHE_CONTROL_HEADER
    assert requests[2][3] == missing.description_html.encode("utf-8")

    assert updated[0].description_key == existing_key
    assert updated[0].description_html == ""
    assert updated[0].content_hash == existing.content_hash

    assert updated[1].description_key == missing_key
    assert updated[1].description_html == ""
    assert updated[1].content_hash == missing.content_hash

    assert updated[2].description_key == ""
    assert updated[2].description_html == ""


async def test_upload_jobs_deduplicates_and_bounds_concurrency() -> None:
    jobs = [_job(str(idx), html=f"<p>Unique role {idx}</p>") for idx in range(6)]
    jobs.append(jobs[0].model_copy(update={"id": "x" * 24}))

    active = 0
    max_active = 0
    puts = 0

    async def handler(request: httpx.Request) -> httpx.Response:
        nonlocal active, max_active, puts
        active += 1
        max_active = max(max_active, active)
        await asyncio.sleep(0.01)
        active -= 1
        if request.method == "HEAD":
            return httpx.Response(404)
        puts += 1
        return httpx.Response(200)

    uploader = _uploader(concurrency=2)
    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        updated = await uploader.upload_jobs(client, jobs)

    assert max_active <= 2
    assert puts == 6
    assert updated[0].description_key == updated[-1].description_key
    assert all(job.description_html == "" and job.description_key for job in updated)


async def test_upload_failure_preserves_inline_html(monkeypatch) -> None:
    async def fake_sleep(_delay: float) -> None:
        return None

    monkeypatch.setattr(r2.asyncio, "sleep", fake_sleep)
    job = _job("fail", html="<p>Keep me inline on failure</p>")

    def handler(request: httpx.Request) -> httpx.Response:
        if request.method == "HEAD":
            return httpx.Response(404)
        return httpx.Response(500, text="R2 unavailable")

    uploader = _uploader()
    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        updated = await uploader.upload_jobs(client, [job])

    assert updated == [job]
    assert updated[0].description_html == job.description_html
    assert updated[0].description_key == ""
