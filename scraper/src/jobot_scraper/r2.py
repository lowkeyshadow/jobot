"""Optional S3-compatible Cloudflare R2 HTML description uploader (AWS SigV4)."""

from __future__ import annotations

import asyncio
import hashlib
import hmac
import os
from collections.abc import Sequence
from dataclasses import dataclass, field
from datetime import UTC, datetime
from urllib.parse import quote, urlsplit

import httpx

from .models import NormalizedJob, utcnow

DEFAULT_REGION = "auto"
DEFAULT_CONCURRENCY = 8
CACHE_CONTROL_HEADER = "public, max-age=31536000, immutable"
CONTENT_DISPOSITION_HEADER = "attachment"
HTML_CONTENT_TYPE = "text/html; charset=utf-8"
RETRY_STATUSES = frozenset({429, 500, 502, 503, 504})
MAX_ATTEMPTS = 3


def job_description_key(job: NormalizedJob) -> str:
    """Return the deterministic content-addressed R2 object key for a job description."""

    return f"jobs/{job.content_hash}.html"


def _hmac_sha256(key: bytes, message: str) -> bytes:
    return hmac.new(key, message.encode("utf-8"), hashlib.sha256).digest()


def _derive_signing_key(
    secret_access_key: str,
    date_stamp: str,
    region: str,
    service: str,
) -> bytes:
    k_date = _hmac_sha256(f"AWS4{secret_access_key}".encode(), date_stamp)
    k_region = _hmac_sha256(k_date, region)
    k_service = _hmac_sha256(k_region, service)
    return _hmac_sha256(k_service, "aws4_request")


@dataclass
class R2Uploader:
    """Async S3-compatible R2 uploader signed with stdlib AWS SigV4."""

    endpoint: str = ""
    bucket: str = ""
    access_key_id: str = ""
    secret_access_key: str = ""
    region: str = DEFAULT_REGION
    concurrency: int = DEFAULT_CONCURRENCY
    uploaded_keys: set[str] = field(default_factory=set)

    @classmethod
    def from_env(cls, *, concurrency: int = DEFAULT_CONCURRENCY) -> R2Uploader:
        """Build an uploader from ``R2_*`` environment variables."""

        return cls(
            endpoint=(os.environ.get("R2_ENDPOINT") or "").strip(),
            bucket=(os.environ.get("R2_BUCKET") or "").strip(),
            access_key_id=(os.environ.get("R2_ACCESS_KEY_ID") or "").strip(),
            secret_access_key=(os.environ.get("R2_SECRET_ACCESS_KEY") or "").strip(),
            region=(os.environ.get("R2_REGION") or "").strip() or DEFAULT_REGION,
            concurrency=max(1, concurrency),
        )

    @property
    def enabled(self) -> bool:
        """Return True only when all four R2 configuration values are non-empty."""

        return bool(
            self.endpoint.strip()
            and self.bucket.strip()
            and self.access_key_id.strip()
            and self.secret_access_key.strip()
        )

    def _endpoint_parts(self) -> tuple[str, str, str]:
        parsed = urlsplit(self.endpoint.strip().rstrip("/"))
        if not parsed.scheme or not parsed.netloc:
            raise ValueError(f"invalid R2_ENDPOINT {self.endpoint!r}")
        return parsed.scheme, parsed.netloc, parsed.path.rstrip("/")

    def canonical_uri(self, key: str) -> str:
        _, _, base_path = self._endpoint_parts()
        bucket = self.bucket.strip("/")
        cleaned_key = key.lstrip("/")
        raw_path = f"{base_path}/{bucket}/{cleaned_key}"
        if not raw_path.startswith("/"):
            raw_path = f"/{raw_path}"
        return quote(raw_path, safe="/-_.~")

    def object_url(self, key: str) -> str:
        scheme, netloc, _ = self._endpoint_parts()
        return f"{scheme}://{netloc}{self.canonical_uri(key)}"

    def sign_headers(
        self,
        method: str,
        key: str,
        *,
        body: bytes = b"",
        extra_headers: dict[str, str] | None = None,
        now: datetime | None = None,
    ) -> dict[str, str]:
        """Return AWS SigV4 Authorization and ``x-amz-*`` headers for an S3 request."""

        if not self.enabled:
            raise RuntimeError("R2Uploader is not configured")

        _, netloc, _ = self._endpoint_parts()
        timestamp = (now or utcnow()).astimezone(UTC)
        amz_date = timestamp.strftime("%Y%m%dT%H%M%SZ")
        date_stamp = amz_date[:8]
        payload_hash = hashlib.sha256(body).hexdigest()

        canonical_map: dict[str, str] = {
            "host": netloc,
            "x-amz-content-sha256": payload_hash,
            "x-amz-date": amz_date,
        }
        outgoing_extra: dict[str, str] = {}
        if extra_headers:
            for name, value in extra_headers.items():
                normalized = " ".join(str(value).strip().split())
                canonical_map[name.lower()] = normalized
                outgoing_extra[name] = normalized

        sorted_headers = sorted(canonical_map.items())
        canonical_headers = "".join(f"{name}:{val}\n" for name, val in sorted_headers)
        signed_headers = ";".join(name for name, _ in sorted_headers)

        canonical_request = "\n".join(
            (
                method.upper(),
                self.canonical_uri(key),
                "",
                canonical_headers,
                signed_headers,
                payload_hash,
            )
        )
        credential_scope = f"{date_stamp}/{self.region}/s3/aws4_request"
        string_to_sign = "\n".join(
            (
                "AWS4-HMAC-SHA256",
                amz_date,
                credential_scope,
                hashlib.sha256(canonical_request.encode("utf-8")).hexdigest(),
            )
        )
        signing_key = _derive_signing_key(
            self.secret_access_key.strip(),
            date_stamp,
            self.region,
            "s3",
        )
        signature = hmac.new(
            signing_key,
            string_to_sign.encode("utf-8"),
            hashlib.sha256,
        ).hexdigest()

        headers: dict[str, str] = {
            "Authorization": (
                f"AWS4-HMAC-SHA256 Credential={self.access_key_id.strip()}/{credential_scope}, "
                f"SignedHeaders={signed_headers}, Signature={signature}"
            ),
            "x-amz-content-sha256": payload_hash,
            "x-amz-date": amz_date,
        }
        headers.update(outgoing_extra)
        return headers

    async def _request_with_retry(
        self,
        client: httpx.AsyncClient,
        method: str,
        key: str,
        *,
        body: bytes = b"",
        extra_headers: dict[str, str] | None = None,
    ) -> httpx.Response | None:
        url = self.object_url(key)
        for attempt in range(MAX_ATTEMPTS):
            headers = self.sign_headers(
                method,
                key,
                body=body,
                extra_headers=extra_headers,
            )
            try:
                if method == "HEAD":
                    response = await client.head(url, headers=headers)
                else:
                    response = await client.put(url, content=body, headers=headers)
            except httpx.TransportError:
                if attempt >= MAX_ATTEMPTS - 1:
                    return None
                await asyncio.sleep(0.25 * (2**attempt))
                continue
            if response.status_code in RETRY_STATUSES and attempt < MAX_ATTEMPTS - 1:
                await asyncio.sleep(0.25 * (2**attempt))
                continue
            return response
        return None  # pragma: no cover

    async def _ensure_uploaded(
        self,
        client: httpx.AsyncClient,
        semaphore: asyncio.Semaphore,
        key: str,
        body: bytes,
    ) -> bool:
        async with semaphore:
            if key in self.uploaded_keys:
                return True
            head_response = await self._request_with_retry(client, "HEAD", key)
            if head_response is None:
                return False
            if 200 <= head_response.status_code < 300:
                self.uploaded_keys.add(key)
                return True
            if head_response.status_code != 404:
                return False

            put_response = await self._request_with_retry(
                client,
                "PUT",
                key,
                body=body,
                extra_headers={
                    "Content-Type": HTML_CONTENT_TYPE,
                    "Content-Disposition": CONTENT_DISPOSITION_HEADER,
                    "Cache-Control": CACHE_CONTROL_HEADER,
                },
            )
            ok = put_response is not None and 200 <= put_response.status_code < 300
            if ok:
                self.uploaded_keys.add(key)
            return ok

    async def upload_jobs(
        self,
        client: httpx.AsyncClient,
        jobs: Sequence[NormalizedJob],
    ) -> list[NormalizedJob]:
        """Upload non-empty job HTML to R2 and replace inline HTML with ``description_key``."""

        if not self.enabled or not jobs:
            return list(jobs)

        pending_bodies: dict[str, bytes] = {}
        for job in jobs:
            if not job.description_html:
                continue
            key = job_description_key(job)
            pending_bodies.setdefault(key, job.description_html.encode("utf-8"))

        if not pending_bodies:
            return list(jobs)

        semaphore = asyncio.Semaphore(max(1, self.concurrency))
        keys = list(pending_bodies)
        to_upload = [key for key in keys if key not in self.uploaded_keys]
        await asyncio.gather(
            *(
                self._ensure_uploaded(client, semaphore, key, pending_bodies[key])
                for key in to_upload
            )
        )
        uploaded = set(self.uploaded_keys)
        if not uploaded:
            return list(jobs)

        updated_jobs: list[NormalizedJob] = []
        for job in jobs:
            if not job.description_html:
                updated_jobs.append(job)
                continue
            key = job_description_key(job)
            if key in uploaded:
                updated_jobs.append(
                    job.model_copy(update={"description_key": key, "description_html": ""})
                )
            else:
                updated_jobs.append(job)
        return updated_jobs
