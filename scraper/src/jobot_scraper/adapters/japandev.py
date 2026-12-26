"""Japan Dev job board adapter (Nuxt ``__NUXT_DATA__`` payload)."""

from __future__ import annotations

import json
import re
from datetime import datetime
from typing import Any

from ..http import HttpClient
from ..models import ExperienceLevel, NormalizedJob, Region, WorkMode
from .base import Adapter, FetchResult, fetch_payload

DEFAULT_URL = "https://japan-dev.com/remote-jobs-in-japan"
_NUXT_SCRIPT_RE = re.compile(
    r'<script[^>]*\bid=["\']__NUXT_DATA__["\'][^>]*>(?P<body>.*?)</script>',
    re.I | re.S,
)

_REMOTE_LEVEL_LABELS = {
    "remote_level_full_worldwide": "Full remote (worldwide)",
    "remote_level_full_japan": "Full remote (Japan)",
    "remote_level_around_office": "Around office (hybrid)",
}
_CANDIDATE_LOCATION_LABELS = {
    "candidate_location_anywhere": "Anywhere",
    "candidate_location_japan_only": "Japan only",
}


def deref(val: Any, raw: list[Any], max_depth: int = 5) -> Any:
    """Resolve Nuxt flat-payload references without following cycles."""

    return _deref(val, raw, max_depth, frozenset())


def _deref(val: Any, raw: list[Any], depth: int, path: frozenset[int]) -> Any:
    if depth < 0:
        return None
    if isinstance(val, bool):
        return val
    if isinstance(val, int):
        if not (0 <= val < len(raw)) or val in path:
            return val
        target = raw[val]
        if isinstance(target, bool):
            return target
        if isinstance(target, (dict, list)):
            return _deref(target, raw, depth - 1, path | {val})
        return target
    if isinstance(val, dict):
        keys = set(val)
        if (
            "value" in val
            and isinstance(val.get("value"), int)
            and (len(keys) == 1 or "type" in keys or "$type" in keys)
        ):
            return _deref(val["value"], raw, depth - 1, path)
        return {str(key): _deref(item, raw, depth - 1, path) for key, item in val.items()}
    if isinstance(val, list):
        return [_deref(item, raw, depth - 1, path) for item in val]
    return val


def _text(value: Any) -> str:
    if value is None:
        return ""
    if isinstance(value, str):
        return value.strip()
    if isinstance(value, bool):
        return "true" if value else ""
    if isinstance(value, (int, float)):
        return str(value)
    if isinstance(value, dict):
        for key in ("value", "name", "title", "label", "text", "description", "url", "slug"):
            if key in value:
                resolved = _text(value[key])
                if resolved:
                    return resolved
        return ""
    if isinstance(value, (list, tuple)):
        parts = [_text(item) for item in value]
        return " ".join(part for part in parts if part)
    return str(value).strip()


def _truthy(value: Any) -> bool:
    if isinstance(value, bool):
        return value
    if isinstance(value, (int, float)):
        return value != 0
    if isinstance(value, str):
        return value.strip().lower() in {
            "1",
            "true",
            "yes",
            "y",
            "on",
            "sponsored",
            "offers sponsorship",
        }
    if isinstance(value, (list, tuple)):
        return any(_truthy(item) for item in value)
    if isinstance(value, dict):
        return _truthy(_text(value))
    return bool(value)


def _slugify(value: str) -> str:
    slug = re.sub(r"[^a-z0-9]+", "-", (value or "").strip().lower())
    return slug.strip("-")


def _int_or_none(value: Any) -> int | None:
    if value is None or isinstance(value, bool):
        return None
    if isinstance(value, (int, float)):
        return int(value)
    text = _text(value).replace(",", "")
    if not text:
        return None
    try:
        return int(float(text))
    except ValueError:
        return None


def _extract_names(value: Any) -> list[str]:
    if value is None:
        return []
    if isinstance(value, str):
        return [part.strip() for part in re.split(r",", value) if part.strip()]
    if isinstance(value, dict):
        name = _text(value)
        return [name] if name else []
    if isinstance(value, (list, tuple)):
        names: list[str] = []
        for item in value:
            names.extend(_extract_names(item))
        return names
    text = _text(value)
    return [text] if text else []


def extract_nuxt_data(html: str) -> list[Any]:
    """Return the raw ``__NUXT_DATA__`` array parsed from an HTML page."""

    if not isinstance(html, str):
        return []
    stripped = html.strip()
    if stripped.startswith("["):
        try:
            data = json.loads(stripped)
        except json.JSONDecodeError:
            return []
        return data if isinstance(data, list) else []
    match = _NUXT_SCRIPT_RE.search(html)
    if not match:
        return []
    try:
        data = json.loads(match.group("body").strip())
    except (json.JSONDecodeError, TypeError):
        return []
    return data if isinstance(data, list) else []


def _is_noise(item: dict[str, Any]) -> bool:
    return any(
        key.startswith("_")
        and ("highlight" in key.lower() or "snippet" in key.lower())
        for key in item
    )


def _looks_like_job(item: dict[str, Any]) -> bool:
    if _is_noise(item):
        return False
    return bool(
        _text(item.get("slug"))
        and _text(item.get("company_name"))
        and _text(item.get("title"))
    )


def _richness(item: dict[str, Any]) -> float:
    score = 0.0
    for key, value in item.items():
        if key.startswith("_") or value in (None, "", [], {}):
            continue
        score += 1.0
        if isinstance(value, str):
            score += min(len(value), 500) / 500.0
        elif isinstance(value, (list, tuple, dict)):
            score += min(len(value), 20) * 0.1
    return score


def _collect_job_dicts(raw: list[Any]) -> list[dict[str, Any]]:
    candidates: list[dict[str, Any]] = []

    def visit(value: Any, depth: int) -> None:
        if depth > 16:
            return
        if isinstance(value, dict):
            if _is_noise(value):
                return
            if _looks_like_job(value):
                candidates.append(value)
                return
            for child in value.values():
                visit(child, depth + 1)
        elif isinstance(value, (list, tuple)):
            for child in value:
                visit(child, depth + 1)

    for item in raw:
        if isinstance(item, (dict, list)):
            visit(deref(item, raw, max_depth=16), 0)
    return candidates


def _dedupe_jobs(candidates: list[dict[str, Any]]) -> list[dict[str, Any]]:
    ordered: list[dict[str, Any]] = []
    scores: list[float] = []
    index: dict[tuple[str, str], int] = {}
    for candidate in candidates:
        keys: list[tuple[str, str]] = []
        job_id = _text(candidate.get("id"))
        slug = _text(candidate.get("slug"))
        if job_id:
            keys.append(("id", job_id))
        if slug:
            keys.append(("slug", slug))
        existing = next((index[key] for key in keys if key in index), None)
        score = _richness(candidate)
        if existing is not None:
            if score > scores[existing]:
                ordered[existing] = candidate
                scores[existing] = score
            position = existing
        else:
            ordered.append(candidate)
            scores.append(score)
            position = len(ordered) - 1
        for key in keys:
            index.setdefault(key, position)
    return ordered


def _japanese_required(job: dict[str, Any]) -> bool:
    if _truthy(job.get("is_japanese_only")):
        return True
    level = _text(job.get("japanese_level"))
    normalized = level.lower().strip()
    if normalized in {"", "not required", "not_required", "none", "no", "n/a"}:
        return False
    return not ("not required" in normalized or normalized.startswith("no "))


def _job_location(
    remote_level: str,
    candidate_location: str,
) -> str:
    if remote_level == "remote_level_full_worldwide":
        location = "Remote (Worldwide)"
    elif remote_level == "remote_level_around_office":
        location = "Hybrid (Japan)"
    elif remote_level == "remote_level_full_japan":
        location = "Remote (Japan)"
    else:
        location = "Remote (Japan)"
    if candidate_location == "candidate_location_anywhere" and remote_level != "remote_level_full_worldwide":
        location = f"{location} - Apply from anywhere"
    return location


def _parse_job(
    job: dict[str, Any],
    *,
    label: str,
    now: datetime | None,
) -> NormalizedJob | None:
    slug = _text(job.get("slug"))
    company_obj = job.get("company")
    company_name = _text(job.get("company_name"))
    if not company_name and isinstance(company_obj, dict):
        company_name = _text(company_obj.get("name") or company_obj.get("title"))
    company_name = company_name or label
    company_slug = ""
    if isinstance(company_obj, dict):
        company_slug = _slugify(
            _text(company_obj.get("slug") or company_obj.get("name"))
        )
    if not company_slug:
        company_slug = _slugify(company_name)
    source_url = f"https://japan-dev.com/jobs/{company_slug}/{slug}"
    apply_url = _text(job.get("application_url")) or source_url

    remote_level = _text(job.get("remote_level"))
    candidate_location = _text(job.get("candidate_location"))
    japanese_level = _text(job.get("japanese_level"))
    english_level = _text(job.get("english_level"))
    sponsors_visas = _truthy(job.get("sponsors_visas"))
    is_internship = _truthy(job.get("is_internship"))

    work_mode: WorkMode | None = None
    region: Region | None = None
    tags: list[str] = []
    if remote_level == "remote_level_full_worldwide":
        work_mode = "remote"
        region = "global"
        tags.append("worldwide-remote")
    elif remote_level == "remote_level_full_japan":
        work_mode = "remote"
        region = "global" if candidate_location == "candidate_location_anywhere" else "apac"
        if candidate_location == "candidate_location_anywhere":
            tags.append("apply-from-anywhere")
    elif remote_level == "remote_level_around_office":
        work_mode = "hybrid"
        region = "apac"
    else:
        region = "apac"

    location = _job_location(remote_level, candidate_location)
    if sponsors_visas:
        tags.append("visa-sponsorship")
    if _japanese_required(job):
        tags.append("japanese-required")
    experience_level: ExperienceLevel | None = None
    if is_internship:
        experience_level = "internship"
        tags.append("internship")
    tags.extend(_extract_names(job.get("skill_names")))
    tags.extend(_extract_names(job.get("company_tag_names")))

    salary_min = _int_or_none(job.get("salary_min"))
    salary_max = _int_or_none(job.get("salary_max"))
    salary_currency = "JPY" if salary_min is not None or salary_max is not None else None

    remote_label = _REMOTE_LEVEL_LABELS.get(remote_level, remote_level or "Not specified")
    candidate_label = _CANDIDATE_LOCATION_LABELS.get(
        candidate_location, candidate_location or "Not specified"
    )
    if (
        remote_level == "remote_level_full_japan"
        and candidate_location == "candidate_location_anywhere"
    ):
        candidate_label = f"{candidate_label} - Apply from anywhere"
    metadata = [
        f"Remote level: {remote_label}",
        f"Candidate location: {candidate_label}",
        f"Japanese level: {japanese_level or 'Not specified'}",
        f"English level: {english_level or 'Not specified'}",
        f"Visa sponsorship: {'Yes' if sponsors_visas else 'No'}",
    ]
    description_parts = [
        _text(job.get("intro")),
        _text(job.get("requirements")),
        _text(job.get("benefits")),
        _text(job.get("details")),
    ]
    summary = "<p>" + " | ".join(metadata) + "</p>"
    body = "".join(f"<div>{part}</div>" for part in description_parts if part)
    description_html = f"{summary}{body}"

    posted = (
        job.get("published_at")
        or job.get("created_at")
        or job.get("posted_at")
        or job.get("date")
    )
    try:
        built = NormalizedJob.build(
            source="japandev",
            title=_text(job.get("title")),
            company=company_name,
            company_slug=company_slug,
            external_id=_text(job.get("id")) or slug,
            location=location,
            description_html=description_html,
            posted_at=posted,
            apply_url=apply_url,
            source_url=source_url,
            tags=tags,
            salary_min=salary_min,
            salary_max=salary_max,
            salary_currency=salary_currency,
            work_mode=work_mode,
            region=region,
            experience_level=experience_level,
            now=now,
        )
    except ValueError:
        return None
    if not sponsors_visas and "visa-sponsorship" in built.tags:
        built = built.model_copy(
            update={
                "tags": [tag for tag in built.tags if tag != "visa-sponsorship"]
            }
        )
        built = built.model_copy(update={"content_hash": built.compute_content_hash()})
    return built


def parse_japandev(
    payload: str | list[Any] | dict[str, Any],
    *,
    label: str = "Japan Dev",
    now: datetime | None = None,
) -> list[NormalizedJob]:
    """Parse a Japan Dev HTML page or raw ``__NUXT_DATA__`` array."""

    if isinstance(payload, str):
        raw = extract_nuxt_data(payload)
    elif isinstance(payload, dict):
        raw = payload.get("__NUXT_DATA__") or payload.get("data") or []
        if not isinstance(raw, list):
            raw = []
    else:
        raw = list(payload or [])
    jobs: list[NormalizedJob] = []
    for item in _dedupe_jobs(_collect_job_dicts(raw)):
        job = _parse_job(item, label=label, now=now)
        if job is not None:
            jobs.append(job)
    return jobs


parse_japandev_html = parse_japandev


def _url_for_token(token: str, url: str | None = None) -> str:
    """Resolve the listing URL for an adapter token.

    An explicit ``url`` wins. Otherwise a token that is itself a URL is
    used verbatim, the ``remote`` sentinel maps to the default remote-jobs
    listing, and any other token is treated as a path/slug under
    ``https://japan-dev.com``.
    """

    if url:
        return url
    cleaned = (token or "").strip()
    if not cleaned or cleaned == "remote":
        return DEFAULT_URL
    if cleaned.lower().startswith(("http://", "https://")):
        return cleaned
    if cleaned.startswith("/"):
        return f"https://japan-dev.com{cleaned}"
    return f"https://japan-dev.com/{cleaned}"


class JapanDevAdapter(Adapter):
    adapter = "japandev"

    def __init__(
        self,
        token: str = "remote",
        label: str | None = None,
        url: str | None = None,
    ) -> None:
        self.token = (token or "remote").strip() or "remote"
        super().__init__(key=f"japandev:{self.token}", label=label or "Japan Dev")
        self.url = _url_for_token(self.token, url)

    async def fetch(
        self,
        client: HttpClient,
        *,
        cache: dict[str, dict[str, Any]] | None = None,
        now: datetime | None = None,
    ) -> FetchResult:
        try:
            payload, meta = await fetch_payload(
                client, self.url, cache=cache, as_json=False
            )
        except Exception as exc:  # noqa: BLE001 - surfaced as source status
            return FetchResult(key=self.key, status="error", error=str(exc))
        meta.key = self.key
        if payload is None:
            return meta
        meta.jobs = parse_japandev(payload, label=self.label, now=now)
        return meta
