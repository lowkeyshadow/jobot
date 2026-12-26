"""Enrich sparse job postings via public ATS APIs and JSON-LD fallback."""

from __future__ import annotations

import asyncio
import html as html_lib
import json
import re
import warnings
from collections.abc import Sequence
from dataclasses import dataclass, field
from typing import Any, NamedTuple
from urllib.parse import parse_qs, quote, urlsplit

import httpx
from bs4 import BeautifulSoup, MarkupResemblesLocatorWarning

from . import sanitize
from .http import HttpClient
from .models import NormalizedJob, WorkMode

GENERIC_LOCATIONS = frozenset({"", "multiple", "multiple locations", "unknown"})
PLACEHOLDER_LOCATIONS = GENERIC_LOCATIONS | frozenset(
    {"remote", "remote anywhere", "remote - anywhere", "anywhere", "worldwide"}
)

_HTML_RE = re.compile(
    r"<\s*(?:!doctype|html|head|body|script|div|p|section|main|article)\b",
    re.IGNORECASE,
)
_LDJSON_TYPE_RE = re.compile(r"application/ld\+json", re.IGNORECASE)
_LDJSON_REMOTE_RE = re.compile(r"\btelecommute\b|\bremote\b", re.IGNORECASE)


class AtsTarget(NamedTuple):
    """A parsed ATS posting reference."""

    ats: str
    slug: str
    job_id: str

    @property
    def platform(self) -> str:
        return self.ats

    @property
    def kind(self) -> str:
        return self.ats

    @property
    def external_id(self) -> str:
        return self.job_id


@dataclass
class EnrichedFields:
    """Fields recovered from an ATS API or JSON-LD JobPosting."""

    description_html: str = ""
    location: str = ""
    work_mode: WorkMode | None = None
    salary_min: int | None = None
    salary_max: int | None = None
    salary_currency: str | None = None
    posted_at: str | None = None


class _FetchResult(NamedTuple):
    kind: str  # "ok" | "blocked" | "failed"
    text: str = ""


@dataclass
class _EnrichmentCaches:
    ashby_boards: dict[str, tuple[str, list[dict[str, Any]]]] = field(default_factory=dict)
    workable_accounts: dict[str, tuple[str, list[dict[str, Any]]]] = field(default_factory=dict)
    locks: dict[tuple[str, str], asyncio.Lock] = field(default_factory=dict)


def _plain_description_length(description_html: str) -> int:
    if not description_html:
        return 0
    return len(sanitize.strip_to_text(description_html).strip())


def _is_generic_location(location: str) -> bool:
    return (location or "").strip().casefold() in GENERIC_LOCATIONS


def needs_enrichment(job: NormalizedJob, min_plain_chars: int = 120) -> bool:
    """Return True when a job has a sparse description or generic location."""

    if _plain_description_length(job.description_html) < min_plain_chars:
        return True
    return _is_generic_location(job.location)


def parse_ats_target(url: str) -> AtsTarget | None:
    """Identify a public ATS posting target from a posting URL."""

    raw = (url or "").strip()
    if not raw:
        return None
    if "://" not in raw:
        raw = f"https://{raw}"
    parts = urlsplit(raw)
    host = (parts.hostname or "").lower()
    if not host:
        return None
    segments = [segment for segment in parts.path.split("/") if segment]
    query = parse_qs(parts.query)

    if host in {
        "boards.greenhouse.io",
        "job-boards.greenhouse.io",
        "job-boards.eu.greenhouse.io",
    }:
        gh_jid = (query.get("gh_jid") or [""])[0].strip()
        if len(segments) >= 3 and segments[1] == "jobs":
            return AtsTarget("greenhouse", segments[0], segments[2])
        if gh_jid:
            slug = ""
            if segments and segments[0] not in {"embed", "jobs", "v1"}:
                slug = segments[0]
            if not slug:
                slug = (query.get("for") or [""])[0].strip()
            if slug:
                return AtsTarget("greenhouse", slug, gh_jid)
        if len(segments) >= 2 and segments[0] == "embed" and segments[1] == "job_app":
            slug = (query.get("for") or [""])[0].strip()
            token = (query.get("token") or [""])[0].strip()
            if slug and token:
                return AtsTarget("greenhouse", slug, token)
        return None

    if host == "jobs.lever.co":
        if len(segments) >= 2:
            return AtsTarget("lever", segments[0], segments[1])
        return None

    if host == "jobs.ashbyhq.com":
        if len(segments) >= 2:
            return AtsTarget("ashby", segments[0], segments[1])
        return None

    if host == "apply.workable.com":
        if len(segments) >= 3 and segments[1] == "j":
            return AtsTarget("workable", segments[0], segments[2])
        return None

    if host == "jobs.smartrecruiters.com":
        if len(segments) >= 2:
            return AtsTarget("smartrecruiters", segments[0], segments[1])
        return None

    return None


def _has_cf_mitigated(headers: Any) -> bool:
    if not headers:
        return False
    try:
        keys = headers.keys()
    except AttributeError:
        return False
    return any(str(key).lower() == "cf-mitigated" for key in keys)


def _is_blocked_status(status: int) -> bool:
    return status in {403, 429} or 500 <= status <= 599


def _is_challenge_page(text: str, headers: Any = None) -> bool:
    if _has_cf_mitigated(headers):
        return True
    lowered = (text or "").lower()
    return (
        "just a moment" in lowered
        or "challenges.cloudflare.com" in lowered
    )


def _looks_like_html(text: str) -> bool:
    stripped = (text or "").lstrip()
    if not stripped:
        return False
    if stripped.startswith("<"):
        return True
    return bool(_HTML_RE.search(stripped))


async def _fetch_text(client: HttpClient, url: str, timeout: float) -> _FetchResult:
    try:
        result = await asyncio.wait_for(client.get(url), timeout=timeout)
    except TimeoutError:
        return _FetchResult("failed")
    except httpx.HTTPStatusError as exc:
        status = exc.response.status_code if exc.response is not None else 0
        headers = exc.response.headers if exc.response is not None else None
        if _is_blocked_status(status) or _has_cf_mitigated(headers):
            return _FetchResult("blocked")
        return _FetchResult("failed")
    except Exception:
        return _FetchResult("failed")

    status = int(getattr(result, "status", 200) or 200)
    text = getattr(result, "text", "") or ""
    headers = getattr(result, "headers", None)
    if _is_blocked_status(status) or _has_cf_mitigated(headers):
        return _FetchResult("blocked")
    if status >= 400:
        return _FetchResult("failed")
    if _is_challenge_page(text, headers):
        return _FetchResult("blocked")
    return _FetchResult("ok", text)


async def _fetch_json(client: HttpClient, url: str, timeout: float) -> tuple[str, Any]:
    fetched = await _fetch_text(client, url, timeout)
    if fetched.kind != "ok":
        return fetched.kind, None
    try:
        data = json.loads(fetched.text)
    except (TypeError, ValueError):
        return "failed", None
    return "ok", data


def _parse_money(value: Any) -> int | None:
    if value is None or isinstance(value, bool):
        return None
    if isinstance(value, (int, float)):
        return int(value) if value >= 0 else None
    if isinstance(value, str):
        cleaned = value.strip().replace(",", "")
        match = re.search(r"\d+(?:\.\d+)?", cleaned)
        if match:
            return int(float(match.group(0)))
    return None


def _clean_currency(value: Any) -> str | None:
    if value is None:
        return None
    text = str(value).strip().upper()
    return text[:8] or None


def _normalize_work_mode(value: Any) -> WorkMode | None:
    if value is None or isinstance(value, bool):
        return None
    text = str(value).strip().lower()
    if not text:
        return None
    if text in {"unspecified", "none", "n/a"}:
        return None
    if "hybrid" in text:
        return "hybrid"
    if "remote" in text or "telecommut" in text:
        return "remote"
    if text in {"onsite", "on-site", "on site", "in-office", "in office", "office"}:
        return "onsite"
    return None


def _clean_timestamp(value: Any) -> str | None:
    if value is None:
        return None
    if isinstance(value, str):
        text = value.strip()
        return text or None
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        return str(value)
    return None


def _location_text(parts: list[Any]) -> str:
    segments: list[str] = []
    for part in parts:
        if part is None:
            continue
        text = (
            (part.get("name") or part.get("value") or "")
            if isinstance(part, dict)
            else str(part)
        )
        cleaned = text.strip()
        if cleaned and cleaned not in segments:
            segments.append(cleaned)
    return ", ".join(segments)


def parse_greenhouse_job(data: dict[str, Any]) -> EnrichedFields:
    if not isinstance(data, dict):
        return EnrichedFields()
    location = data.get("location")
    if isinstance(location, dict):
        location_name = str(location.get("name") or "").strip()
    else:
        location_name = str(location or "").strip()
    description = str(data.get("content") or data.get("description") or "")
    posted_at = _clean_timestamp(data.get("updated_at") or data.get("first_published"))
    return EnrichedFields(
        description_html=description,
        location=location_name,
        posted_at=posted_at,
    )


def parse_lever_job(data: dict[str, Any]) -> EnrichedFields:
    if not isinstance(data, dict):
        return EnrichedFields()
    parts: list[str] = []
    description = data.get("description")
    if isinstance(description, str) and description.strip():
        parts.append(description)
    for item in data.get("lists") or []:
        if not isinstance(item, dict):
            continue
        heading = str(item.get("text") or "").strip()
        content = str(item.get("content") or "").strip()
        if heading:
            parts.append(f"<h3>{html_lib.escape(heading)}</h3>")
        if content:
            if content.lstrip().startswith("<"):
                parts.append(content)
            else:
                parts.append(f"<p>{html_lib.escape(content)}</p>")
    additional = data.get("additional")
    if isinstance(additional, str) and additional.strip():
        parts.append(additional)

    categories = data.get("categories")
    if not isinstance(categories, dict):
        categories = {}
    location = str(categories.get("location") or "").strip()
    work_mode = _normalize_work_mode(data.get("workplaceType"))

    salary_min = salary_max = None
    salary_currency = None
    salary_range = data.get("salaryRange")
    if isinstance(salary_range, dict):
        salary_min = _parse_money(salary_range.get("min"))
        salary_max = _parse_money(salary_range.get("max"))
        salary_currency = _clean_currency(salary_range.get("currency"))

    return EnrichedFields(
        description_html="\n".join(parts),
        location=location,
        work_mode=work_mode,
        salary_min=salary_min,
        salary_max=salary_max,
        salary_currency=salary_currency,
        posted_at=_clean_timestamp(data.get("createdAt")),
    )


def _ashby_secondary_locations(raw: Any) -> list[str]:
    locations: list[str] = []
    if not isinstance(raw, list):
        return locations
    for item in raw:
        text = ""
        if isinstance(item, str):
            text = item.strip()
        elif isinstance(item, dict):
            direct = item.get("location") or item.get("name")
            if isinstance(direct, str):
                text = direct.strip()
            elif isinstance(direct, dict):
                text = _location_text(
                    [
                        direct.get("addressLocality") or direct.get("city"),
                        direct.get("addressRegion") or direct.get("region"),
                        direct.get("addressCountry") or direct.get("country"),
                    ]
                )
            else:
                address = item.get("address")
                if isinstance(address, dict):
                    text = _location_text(
                        [
                            address.get("addressLocality") or address.get("city"),
                            address.get("addressRegion") or address.get("region"),
                            address.get("addressCountry") or address.get("country"),
                        ]
                    )
        if text and text not in locations:
            locations.append(text)
    return locations


def _ashby_compensation(compensation: Any) -> tuple[int | None, int | None, str | None]:
    if not isinstance(compensation, dict):
        return None, None, None
    tiers = compensation.get("compensationTiers")
    components: list[dict[str, Any]] = []
    if isinstance(tiers, list):
        for tier in tiers:
            if isinstance(tier, dict):
                tier_components = tier.get("components")
                if isinstance(tier_components, list):
                    components.extend(c for c in tier_components if isinstance(c, dict))
    for component in components:
        kind = str(component.get("compensationType") or "").lower()
        if "salary" not in kind:
            continue
        min_value = _parse_money(component.get("minValue"))
        max_value = _parse_money(component.get("maxValue"))
        single = _parse_money(component.get("value"))
        if min_value is None:
            min_value = single
        if max_value is None:
            max_value = single
        currency = _clean_currency(
            component.get("currencyCode") or component.get("currency")
        )
        if min_value is not None or max_value is not None or currency:
            return min_value, max_value, currency
    for component in components:
        min_value = _parse_money(component.get("minValue"))
        max_value = _parse_money(component.get("maxValue"))
        if min_value is not None or max_value is not None:
            return min_value, max_value, _clean_currency(
                component.get("currencyCode") or component.get("currency")
            )
    return None, None, None


def parse_ashby_job(data: dict[str, Any]) -> EnrichedFields:
    if not isinstance(data, dict):
        return EnrichedFields()
    primary = str(data.get("location") or "").strip()
    secondary = _ashby_secondary_locations(data.get("secondaryLocations"))
    locations = [primary] if primary else []
    locations.extend(loc for loc in secondary if loc not in locations)
    is_remote = data.get("isRemote")
    if not locations and is_remote:
        locations.append("Remote")
    work_mode = _normalize_work_mode(data.get("workplaceType"))
    if work_mode is None and is_remote is True:
        work_mode = "remote"
    salary_min, salary_max, salary_currency = _ashby_compensation(data.get("compensation"))
    return EnrichedFields(
        description_html=str(data.get("descriptionHtml") or data.get("description") or ""),
        location="; ".join(locations),
        work_mode=work_mode,
        salary_min=salary_min,
        salary_max=salary_max,
        salary_currency=salary_currency,
        posted_at=_clean_timestamp(data.get("publishedAt") or data.get("updatedAt")),
    )


def _workable_location(raw: Any) -> str:
    if isinstance(raw, str):
        return raw.strip()
    if not isinstance(raw, dict):
        return ""
    return _location_text(
        [
            raw.get("city"),
            raw.get("region") or raw.get("state"),
            raw.get("country"),
        ]
    )


def parse_workable_job(data: dict[str, Any]) -> EnrichedFields:
    if not isinstance(data, dict):
        return EnrichedFields()
    locations: list[str] = []
    raw_locations = data.get("locations")
    if isinstance(raw_locations, list):
        for item in raw_locations:
            text = _workable_location(item)
            if text and text not in locations:
                locations.append(text)
    if not locations:
        single = _workable_location(data.get("location"))
        if single:
            locations.append(single)

    work_mode: WorkMode | None = None
    if data.get("telecommuting") is True:
        work_mode = "remote"
    if work_mode is None:
        work_mode = _normalize_work_mode(data.get("workplace") or data.get("workMode"))

    description = str(
        data.get("description") or data.get("descriptionHtml") or data.get("descriptionPlain") or ""
    )
    return EnrichedFields(
        description_html=description,
        location="; ".join(locations),
        work_mode=work_mode,
        posted_at=_clean_timestamp(
            data.get("published")
            or data.get("publishedAt")
            or data.get("createdAt")
        ),
    )


def parse_smartrecruiters_job(data: dict[str, Any]) -> EnrichedFields:
    if not isinstance(data, dict):
        return EnrichedFields()
    job_ad = data.get("jobAd")
    sections = job_ad.get("sections") if isinstance(job_ad, dict) else None
    parts: list[str] = []
    if isinstance(sections, dict):
        ordered_keys = [
            "companyDescription",
            "jobDescription",
            "qualifications",
            "additionalInformation",
        ]
        keys = ordered_keys + [key for key in sections if key not in ordered_keys]
        for key in keys:
            section = sections.get(key)
            if isinstance(section, str):
                text = section.strip()
                if text:
                    parts.append(text)
            elif isinstance(section, dict):
                text = str(section.get("text") or section.get("content") or "").strip()
                title = str(section.get("title") or "").strip()
                if title and text:
                    parts.append(f"<h3>{html_lib.escape(title)}</h3>\n{text}")
                elif text:
                    parts.append(text)
                elif title:
                    parts.append(html_lib.escape(title))

    location_raw = data.get("location")
    location = ""
    work_mode: WorkMode | None = None
    if isinstance(location_raw, dict):
        location = _location_text(
            [
                location_raw.get("city"),
                location_raw.get("region"),
                location_raw.get("country"),
            ]
        )
        if location_raw.get("hybrid") is True:
            work_mode = "hybrid"
        elif location_raw.get("remote") is True:
            work_mode = "remote"
    elif isinstance(location_raw, str):
        location = location_raw.strip()

    return EnrichedFields(
        description_html="\n".join(parts),
        location=location,
        work_mode=work_mode,
        posted_at=_clean_timestamp(data.get("releasedDate")),
    )


def _jsonld_type_matches(value: Any) -> bool:
    if isinstance(value, str):
        return value.strip().lower() == "jobposting"
    if isinstance(value, list):
        return any(_jsonld_type_matches(item) for item in value)
    return False


def _iter_jsonld_nodes(value: Any):
    if isinstance(value, list):
        for item in value:
            yield from _iter_jsonld_nodes(item)
        return
    if not isinstance(value, dict):
        return
    graph = value.get("@graph")
    if isinstance(graph, (list, dict)):
        yield from _iter_jsonld_nodes(graph)
    yield value


def _extract_jsonld_location(raw: Any) -> str:
    if isinstance(raw, list):
        locations: list[str] = []
        for item in raw:
            text = _extract_jsonld_location(item)
            if text and text not in locations:
                locations.append(text)
        return "; ".join(locations)
    if isinstance(raw, str):
        return raw.strip()
    if not isinstance(raw, dict):
        return ""
    if "address" in raw and raw.get("address") is not None:
        return _extract_jsonld_location(raw.get("address"))
    country = raw.get("addressCountry")
    if isinstance(country, dict):
        country = country.get("name") or country.get("@id") or ""
    locality = raw.get("addressLocality")
    region = raw.get("addressRegion")
    text = _location_text([locality, region, country])
    if text:
        return text
    return str(raw.get("name") or "").strip()


def _extract_jsonld_salary(raw: Any) -> tuple[int | None, int | None, str | None]:
    if raw is None:
        return None, None, None
    if not isinstance(raw, dict):
        amount = _parse_money(raw)
        return (amount, amount, None) if amount is not None else (None, None, None)

    currency = _clean_currency(raw.get("currency"))
    value = raw.get("value")
    min_value = max_value = None
    description_text = raw.get("description")

    if isinstance(value, dict):
        currency = _clean_currency(value.get("currency")) or currency
        min_value = _parse_money(value.get("minValue"))
        max_value = _parse_money(value.get("maxValue"))
        amount = _parse_money(
            value.get("value") if "value" in value else value.get("amount")
        )
        if amount is not None:
            if min_value is None:
                min_value = amount
            if max_value is None:
                max_value = amount
        if description_text is None:
            description_text = value.get("description")
    elif value is not None:
        amount = _parse_money(value)
        if amount is not None:
            min_value = max_value = amount
    else:
        min_value = _parse_money(raw.get("minValue"))
        max_value = _parse_money(raw.get("maxValue"))
        amount = _parse_money(raw.get("amount"))
        if amount is not None:
            if min_value is None:
                min_value = amount
            if max_value is None:
                max_value = amount

    if min_value is None and max_value is None and isinstance(description_text, str):
        numbers = [
            int(float(token.replace(",", "")))
            for token in re.findall(r"\d[\d,]*(?:\.\d+)?", description_text)
        ]
        if len(numbers) >= 2:
            min_value, max_value = numbers[0], numbers[-1]
        elif len(numbers) == 1:
            min_value = max_value = numbers[0]

    if min_value is not None and max_value is not None and min_value > max_value:
        min_value, max_value = max_value, min_value
    return min_value, max_value, currency


def parse_jsonld_jobposting(html: str) -> EnrichedFields | None:
    """Parse a schema.org JobPosting from JSON-LD script blocks on a page."""

    if not html or not isinstance(html, str):
        return None
    with warnings.catch_warnings():
        warnings.simplefilter("ignore", MarkupResemblesLocatorWarning)
        soup = BeautifulSoup(html, "html.parser")

    first_empty: EnrichedFields | None = None
    for script in soup.find_all("script"):
        script_type = script.get("type") or ""
        if isinstance(script_type, list):
            script_type = " ".join(str(part) for part in script_type)
        if not _LDJSON_TYPE_RE.search(str(script_type)):
            continue
        raw_payload = script.string
        if raw_payload is None:
            raw_payload = script.get_text()
        payload = (raw_payload or "").strip()
        if not payload:
            continue
        try:
            data = json.loads(payload)
        except (TypeError, ValueError):
            continue
        for node in _iter_jsonld_nodes(data):
            if not _jsonld_type_matches(node.get("@type")):
                continue
            description = node.get("description")
            if isinstance(description, list):
                description = "\n".join(str(item) for item in description if item)
            description_html = str(description or "").strip()

            work_mode: WorkMode | None = None
            raw_location_type = node.get("jobLocationType")
            if isinstance(raw_location_type, list):
                location_types = " ".join(str(item) for item in raw_location_type)
            else:
                location_types = str(raw_location_type or "")
            if _LDJSON_REMOTE_RE.search(location_types):
                work_mode = "remote"

            location = _extract_jsonld_location(node.get("jobLocation"))
            salary_min, salary_max, salary_currency = _extract_jsonld_salary(
                node.get("baseSalary")
            )
            fields = EnrichedFields(
                description_html=description_html,
                location=location,
                work_mode=work_mode,
                salary_min=salary_min,
                salary_max=salary_max,
                salary_currency=salary_currency,
                posted_at=_clean_timestamp(node.get("datePosted")),
            )
            if any(
                (
                    fields.description_html,
                    fields.location,
                    fields.work_mode,
                    fields.salary_min is not None,
                    fields.salary_max is not None,
                    fields.posted_at,
                )
            ):
                return fields
            if first_empty is None:
                first_empty = fields
    return first_empty


def _has_enriched_content(fields: EnrichedFields) -> bool:
    return any(
        (
            (fields.description_html or "").strip(),
            (fields.location or "").strip(),
            fields.work_mode is not None,
            fields.salary_min is not None,
            fields.salary_max is not None,
            fields.posted_at,
        )
    )


def _extract_board_jobs(data: Any) -> list[dict[str, Any]] | None:
    if isinstance(data, list):
        return [item for item in data if isinstance(item, dict)]
    if isinstance(data, dict):
        jobs = data.get("jobs")
        if isinstance(jobs, list):
            return [item for item in jobs if isinstance(item, dict)]
    return None


async def _load_board(
    client: HttpClient,
    caches: _EnrichmentCaches,
    *,
    platform: str,
    slug: str,
    url: str,
    timeout: float,
) -> tuple[str, list[dict[str, Any]]]:
    cache = caches.ashby_boards if platform == "ashby" else caches.workable_accounts
    key = (platform, slug)
    lock = caches.locks.get(key)
    if lock is None:
        lock = asyncio.Lock()
        caches.locks[key] = lock
    async with lock:
        if slug in cache:
            return cache[slug]
        kind, data = await _fetch_json(client, url, timeout)
        jobs: list[dict[str, Any]] = []
        if kind == "ok":
            extracted = _extract_board_jobs(data)
            if extracted is None:
                kind = "failed"
            else:
                jobs = extracted
        value = (kind, jobs)
        cache[slug] = value
        return value


def _url_matches_job_id(url: str, job_id: str) -> bool:
    if not url or not job_id:
        return False
    path = urlsplit(url).path.rstrip("/")
    segments = [segment for segment in path.split("/") if segment]
    if not segments:
        return False
    if segments[-1].casefold() == job_id.casefold():
        return True
    if "j" in segments:
        index = segments.index("j")
        if index + 1 < len(segments) and segments[index + 1].casefold() == job_id.casefold():
            return True
    return False


def _find_ashby_job(
    jobs: list[dict[str, Any]], target: AtsTarget
) -> dict[str, Any] | None:
    for job in jobs:
        if str(job.get("id") or "") == target.job_id:
            return job
        job_url = job.get("jobUrl") or job.get("applyUrl") or ""
        if isinstance(job_url, str) and _url_matches_job_id(job_url, target.job_id):
            return job
    return None


def _find_workable_job(
    jobs: list[dict[str, Any]], target: AtsTarget
) -> dict[str, Any] | None:
    for job in jobs:
        shortcode = str(job.get("shortcode") or "")
        if shortcode and shortcode.casefold() == target.job_id.casefold():
            return job
        job_url = job.get("url") or job.get("applicationUrl") or job.get("shortlink") or ""
        if isinstance(job_url, str) and _url_matches_job_id(job_url, target.job_id):
            return job
    return None


async def _fetch_ats(
    client: HttpClient,
    target: AtsTarget,
    caches: _EnrichmentCaches,
    timeout: float,
) -> tuple[str, EnrichedFields | None]:
    slug = quote(target.slug, safe="")
    job_id = quote(target.job_id, safe="")

    if target.ats == "greenhouse":
        url = f"https://boards-api.greenhouse.io/v1/boards/{slug}/jobs/{job_id}"
        kind, data = await _fetch_json(client, url, timeout)
        fields = parse_greenhouse_job(data) if kind == "ok" and isinstance(data, dict) else None
    elif target.ats == "lever":
        url = f"https://api.lever.co/v0/postings/{slug}/{job_id}"
        kind, data = await _fetch_json(client, url, timeout)
        fields = parse_lever_job(data) if kind == "ok" and isinstance(data, dict) else None
    elif target.ats == "ashby":
        board_url = f"https://api.ashbyhq.com/posting-api/job-board/{slug}"
        kind, jobs = await _load_board(
            client,
            caches,
            platform="ashby",
            slug=target.slug,
            url=board_url,
            timeout=timeout,
        )
        fields = None
        if kind == "ok":
            match = _find_ashby_job(jobs, target)
            if match is not None:
                fields = parse_ashby_job(match)
            else:
                kind = "failed"
    elif target.ats == "workable":
        board_url = f"https://apply.workable.com/api/v1/widget/accounts/{slug}"
        kind, jobs = await _load_board(
            client,
            caches,
            platform="workable",
            slug=target.slug,
            url=board_url,
            timeout=timeout,
        )
        fields = None
        if kind == "ok":
            match = _find_workable_job(jobs, target)
            if match is not None:
                fields = parse_workable_job(match)
            else:
                kind = "failed"
    elif target.ats == "smartrecruiters":
        url = (
            f"https://api.smartrecruiters.com/v1/companies/{slug}/postings/{job_id}"
        )
        kind, data = await _fetch_json(client, url, timeout)
        fields = (
            parse_smartrecruiters_job(data)
            if kind == "ok" and isinstance(data, dict)
            else None
        )
    else:
        return "failed", None

    if kind != "ok":
        return kind, None
    if fields is None or not _has_enriched_content(fields):
        return "failed", None
    return "ok", fields


async def _fetch_jsonld(
    client: HttpClient, job: NormalizedJob, timeout: float
) -> tuple[str, EnrichedFields | None]:
    url = (job.apply_url or job.source_url or "").strip()
    if not url:
        return "failed", None
    fetched = await _fetch_text(client, url, timeout)
    if fetched.kind != "ok":
        return fetched.kind, None
    if not _looks_like_html(fetched.text):
        return "failed", None
    fields = parse_jsonld_jobposting(fetched.text)
    if fields is None or not _has_enriched_content(fields):
        return "failed", None
    return "ok", fields


def _merge_location(existing: str, candidate: str) -> str:
    current = (existing or "").strip()
    incoming = (candidate or "").strip()
    if not incoming:
        return current
    current_key = current.casefold()
    incoming_key = incoming.casefold()
    if not current:
        return incoming
    if current_key in PLACEHOLDER_LOCATIONS:
        if incoming_key not in PLACEHOLDER_LOCATIONS:
            return incoming
        return current if current_key else incoming
    if incoming_key in PLACEHOLDER_LOCATIONS:
        return current
    if current_key == incoming_key:
        return current
    if incoming_key in current_key:
        return current
    if current_key in incoming_key:
        return incoming
    current_parts = [part.strip() for part in current.split(",") if part.strip()]
    incoming_parts = [part.strip() for part in incoming.split(",") if part.strip()]
    current_score = (len(current_parts), len(current))
    incoming_score = (len(incoming_parts), len(incoming))
    if incoming_score > current_score:
        return incoming
    return current


def _apply_enrichment(
    job: NormalizedJob, fields: EnrichedFields
) -> tuple[NormalizedJob, bool]:
    existing_plain = sanitize.strip_to_text(job.description_html).strip()
    candidate_plain = sanitize.strip_to_text(fields.description_html).strip()
    if candidate_plain and len(candidate_plain) > len(existing_plain):
        description_html = fields.description_html
    else:
        description_html = job.description_html

    location = _merge_location(job.location, fields.location)

    work_mode = job.work_mode
    if work_mode == "unknown" and fields.work_mode:
        work_mode = fields.work_mode

    salary_min = job.salary_min if job.salary_min is not None else fields.salary_min
    salary_max = job.salary_max if job.salary_max is not None else fields.salary_max
    salary_currency = job.salary_currency or fields.salary_currency
    posted_at = fields.posted_at or job.posted_at

    changed = any(
        (
            description_html != job.description_html,
            location != job.location,
            work_mode != job.work_mode,
            salary_min != job.salary_min,
            salary_max != job.salary_max,
            salary_currency != job.salary_currency,
            posted_at != job.posted_at,
        )
    )
    if not changed:
        return job, False

    rebuilt = NormalizedJob.build(
        source=job.source,
        title=job.title,
        company=job.company,
        company_slug=job.company_slug,
        apply_url=job.apply_url,
        source_url=job.source_url,
        external_id=job.external_id,
        location=location,
        description_html=description_html,
        posted_at=posted_at,
        tags=list(job.tags),
        salary_min=salary_min,
        salary_max=salary_max,
        salary_currency=salary_currency,
        work_mode=work_mode,
        region=None if job.region in {"global", "unknown"} else job.region,
        role_category=(
            None if job.role_category in {"uncertain", "unknown"} else job.role_category
        ),
        experience_level=(
            None
            if job.experience_level in {"unspecified", "unknown"}
            else job.experience_level
        ),
    )
    return rebuilt, True


async def enrich_jobs(
    jobs: Sequence[NormalizedJob],
    client: HttpClient,
    *,
    max_ats: int = 350,
    max_jsonld: int = 60,
    concurrency: int = 10,
    timeout: float = 8.0,
    min_plain_chars: int = 120,
) -> tuple[list[NormalizedJob], dict[str, int]]:
    """Enrich sparse jobs using ATS APIs first, then JSON-LD fallback."""

    jobs_list = list(jobs)
    updated = list(jobs_list)
    stats = {
        "attempted": 0,
        "enriched": 0,
        "ats_enriched": 0,
        "jsonld_enriched": 0,
        "skipped_blocked": 0,
        "failed": 0,
    }
    attempted_indices: set[int] = set()
    caches = _EnrichmentCaches()
    semaphore = asyncio.Semaphore(max(1, concurrency))

    ats_candidates: list[tuple[int, NormalizedJob, AtsTarget]] = []
    jsonld_candidates: list[tuple[int, NormalizedJob]] = []
    jsonld_budget = max(0, max_jsonld)

    for index, job in enumerate(jobs_list):
        if not needs_enrichment(job, min_plain_chars):
            continue
        target = None
        for url in (job.apply_url, job.source_url):
            target = parse_ats_target(url)
            if target is not None:
                break
        if target is not None:
            if len(ats_candidates) < max(0, max_ats):
                ats_candidates.append((index, job, target))
        elif len(jsonld_candidates) < jsonld_budget:
            jsonld_candidates.append((index, job))

    async def run_ats(
        index: int, job: NormalizedJob, target: AtsTarget
    ) -> tuple[int, NormalizedJob, str, EnrichedFields | None]:
        async with semaphore:
            kind, fields = await _fetch_ats(client, target, caches, timeout)
        return index, job, kind, fields

    ats_results = await asyncio.gather(
        *(run_ats(index, job, target) for index, job, target in ats_candidates)
    )

    outcomes: dict[int, str] = {}
    fallback_candidates: list[tuple[int, NormalizedJob]] = []
    for index, job, kind, fields in ats_results:
        attempted_indices.add(index)
        if kind == "blocked":
            outcomes[index] = "blocked"
            continue
        if kind == "ok" and fields is not None:
            rebuilt, changed = _apply_enrichment(job, fields)
            if changed:
                updated[index] = rebuilt
                outcomes[index] = "ats"
                stats["ats_enriched"] += 1
                stats["enriched"] += 1
            else:
                outcomes[index] = "failed"
            continue
        fallback_candidates.append((index, job))

    remaining_jsonld = jsonld_budget - len(jsonld_candidates)
    if remaining_jsonld > 0 and fallback_candidates:
        jsonld_candidates.extend(fallback_candidates[:remaining_jsonld])

    async def run_jsonld(
        index: int, job: NormalizedJob
    ) -> tuple[int, NormalizedJob, str, EnrichedFields | None]:
        async with semaphore:
            kind, fields = await _fetch_jsonld(client, job, timeout)
        return index, job, kind, fields

    jsonld_results = await asyncio.gather(
        *(run_jsonld(index, job) for index, job in jsonld_candidates)
    )

    for index, job, kind, fields in jsonld_results:
        attempted_indices.add(index)
        if kind == "blocked":
            outcomes[index] = "blocked"
            continue
        if kind == "ok" and fields is not None:
            rebuilt, changed = _apply_enrichment(job, fields)
            if changed:
                updated[index] = rebuilt
                outcomes[index] = "jsonld"
                stats["jsonld_enriched"] += 1
                stats["enriched"] += 1
            else:
                outcomes[index] = "failed"
            continue
        outcomes[index] = "failed"

    for index in attempted_indices:
        outcome = outcomes.get(index, "failed")
        if outcome == "blocked":
            stats["skipped_blocked"] += 1
        elif outcome == "failed":
            stats["failed"] += 1

    stats["attempted"] = len(attempted_indices)
    return updated, stats
