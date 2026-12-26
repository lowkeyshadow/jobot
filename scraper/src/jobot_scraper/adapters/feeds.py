"""Open feed/API adapters: Arbeitnow, Jobicy, Remote OK, We Work Remotely, and more."""

from __future__ import annotations

import calendar
import html
import re
from datetime import UTC, datetime, timedelta
from typing import Any

import feedparser

from .. import taxonomy
from ..http import HttpClient
from ..models import ExperienceLevel, NormalizedJob
from .base import Adapter, FetchResult, fetch_payload

FEED_SOURCES = {
    "arbeitnow": "arbeitnow",
    "jobicy": "jobicy",
    "remoteok": "remoteok",
    "wwr": "wwr",
    "wwr_fullstack": "wwr",
    "wwr_backend": "wwr",
    "wwr_frontend": "wwr",
    "wwr_devops": "wwr",
    "wwr_product": "wwr",
    "remotive": "remotive",
    "himalayas": "himalayas",
    "workingnomads": "workingnomads",
    "simplify_newgrad": "simplify_newgrad",
    "simplify_internships": "simplify_internships",
    "speedyapply_newgrad": "speedyapply",
    "speedyapply_internships": "speedyapply",
    "vanshb_internships": "vanshb",
    "cryptocurrencyjobs": "cryptocurrencyjobs",
    "cryptojobslist": "cryptojobslist",
}
JSON_KINDS = frozenset(
    {
        "arbeitnow",
        "jobicy",
        "remoteok",
        "remotive",
        "himalayas",
        "workingnomads",
        "simplify_newgrad",
        "simplify_internships",
        "vanshb_internships",
    }
)

WEB3_TAGS = ("web3", "crypto")
_INTERN_TITLE_RE = re.compile(r"\bintern(?:ships?|s)?\b", re.I)
_SPONSORSHIP_RE = re.compile(r"^(?:offers?\s+sponsorship\b.*|sponsorship|yes|true)$", re.I)

_HIMALAYAS_SENIORITY_LEVELS: dict[str, ExperienceLevel] = {
    "intern": "internship",
    "internship": "internship",
    "entry-level": "entry",
    "entry level": "entry",
    "entry": "entry",
    "junior": "junior_mid",
    "mid-level": "mid",
    "mid level": "mid",
    "mid": "mid",
    "senior": "senior",
    "lead": "senior",
    "staff": "senior",
    "director": "senior",
    "executive": "senior",
}
_SENIORITY_ORDER = {
    "internship": 1,
    "entry": 2,
    "junior_mid": 3,
    "mid": 4,
    "senior": 5,
}


def _struct_time_to_iso(value: Any) -> str | None:
    try:
        return datetime.fromtimestamp(calendar.timegm(value), tz=UTC).isoformat()
    except (TypeError, ValueError, OverflowError):
        return None


def _remote_board_work_mode(title: str, location: str) -> str:
    mode = taxonomy.detect_work_mode("", title=title, location=location)
    return "remote" if mode == "unknown" else mode


def parse_arbeitnow(
    payload: dict[str, Any],
    *,
    label: str = "Arbeitnow",
    now: datetime | None = None,
) -> list[NormalizedJob]:
    jobs: list[NormalizedJob] = []
    for item in payload.get("data", []) or []:
        apply_url = item.get("url") or ""
        if not apply_url:
            continue
        title = item.get("title") or "Untitled role"
        location = item.get("location") or ("Remote" if item.get("remote") else "Remote")
        work_mode = None
        if item.get("remote") is True:
            explicit = taxonomy.detect_work_mode("", title=title, location=location)
            if explicit != "hybrid":
                work_mode = "remote"
        try:
            job = NormalizedJob.build(
                source="arbeitnow",
                title=title,
                company=item.get("company_name") or label,
                external_id=str(item.get("slug") or ""),
                location=location,
                description_html=item.get("description") or "",
                posted_at=item.get("created_at"),
                apply_url=apply_url,
                source_url=apply_url,
                tags=item.get("tags") or item.get("job_types"),
                work_mode=work_mode,
                now=now,
            )
        except ValueError:
            continue
        jobs.append(job)
    return jobs


def parse_remoteok(
    payload: Any,
    *,
    label: str = "Remote OK",
    now: datetime | None = None,
) -> list[NormalizedJob]:
    items = payload if isinstance(payload, list) else payload.get("jobs", [])
    jobs: list[NormalizedJob] = []
    for item in items or []:
        if not isinstance(item, dict):
            continue
        apply_url = item.get("apply_url") or item.get("url") or ""
        if not apply_url or not item.get("position"):
            continue
        title = item.get("position") or "Untitled role"
        location = item.get("location") or "Remote"
        try:
            job = NormalizedJob.build(
                source="remoteok",
                title=title,
                company=item.get("company") or label,
                external_id=str(item.get("id") or ""),
                location=location,
                description_html=item.get("description") or "",
                posted_at=item.get("date") or item.get("epoch"),
                apply_url=apply_url,
                source_url=item.get("url") or "https://remoteok.com",
                tags=item.get("tags"),
                salary_min=item.get("salary_min"),
                salary_max=item.get("salary_max"),
                salary_currency="USD"
                if item.get("salary_min") is not None or item.get("salary_max") is not None
                else None,
                work_mode=_remote_board_work_mode(title, location),
                now=now,
            )
        except ValueError:
            continue
        jobs.append(job)
    return jobs


def parse_jobicy(
    payload: dict[str, Any],
    *,
    label: str = "Jobicy",
    now: datetime | None = None,
) -> list[NormalizedJob]:
    jobs: list[NormalizedJob] = []
    for item in payload.get("jobs", []) or []:
        if not isinstance(item, dict):
            continue
        apply_url = item.get("url") or ""
        if not apply_url:
            continue
        tags = item.get("jobIndustry") or item.get("jobTags") or item.get("tags")
        salary_min = _int_or_none(item.get("annualSalaryMin"))
        salary_max = _int_or_none(item.get("annualSalaryMax"))
        try:
            job = NormalizedJob.build(
                source="jobicy",
                title=item.get("jobTitle") or "Untitled role",
                company=item.get("companyName") or label,
                external_id=str(item.get("id") or ""),
                location=item.get("jobGeo") or "Remote",
                description_html=item.get("jobDescription") or "",
                posted_at=item.get("pubDate"),
                apply_url=apply_url,
                source_url=apply_url,
                tags=tags,
                salary_min=salary_min,
                salary_max=salary_max,
                salary_currency=item.get("salaryCurrency")
                or ("USD" if salary_min is not None or salary_max is not None else None),
                now=now,
            )
        except ValueError:
            continue
        jobs.append(job)
    return jobs


def parse_remotive(
    payload: dict[str, Any],
    *,
    label: str = "Remotive",
    now: datetime | None = None,
) -> list[NormalizedJob]:
    jobs: list[NormalizedJob] = []
    for item in payload.get("jobs", []) or []:
        apply_url = item.get("url") or ""
        if not apply_url:
            continue
        salary_text = str(item.get("salary") or "").strip()
        description = item.get("description") or ""
        if salary_text:
            description = f"{description} {salary_text}".strip()
        tags = _to_tag_list(item.get("category"))
        tags.extend(_to_tag_list(item.get("tags")))
        title = item.get("title") or "Untitled role"
        location = item.get("candidate_required_location") or "Remote"
        try:
            job = NormalizedJob.build(
                source="remotive",
                title=title,
                company=item.get("company_name") or label,
                external_id=str(item.get("id") or ""),
                location=location,
                description_html=description,
                posted_at=item.get("publication_date"),
                apply_url=apply_url,
                source_url=apply_url,
                tags=tags,
                work_mode=_remote_board_work_mode(title, location),
                now=now,
            )
        except ValueError:
            continue
        jobs.append(job)
    return jobs


def _himalayas_seniority_level(value: Any) -> ExperienceLevel | None:
    best: ExperienceLevel | None = None
    for token in _to_tag_list(value):
        level = _HIMALAYAS_SENIORITY_LEVELS.get(token.strip().lower())
        if level and (best is None or _SENIORITY_ORDER[level] > _SENIORITY_ORDER[best]):
            best = level
    return best


def parse_himalayas(
    payload: dict[str, Any],
    *,
    label: str = "Himalayas",
    now: datetime | None = None,
) -> list[NormalizedJob]:
    jobs: list[NormalizedJob] = []
    for item in payload.get("jobs", []) or []:
        guid = item.get("guid") or item.get("url") or ""
        apply_url = item.get("applicationLink") or guid
        if not apply_url:
            continue
        restrictions = item.get("locationRestrictions") or []
        if isinstance(restrictions, str):
            location = restrictions
        else:
            location = ", ".join(str(part) for part in restrictions if part) or "Remote"
        tags = _to_tag_list(item.get("parentCategories"))
        tags.extend(_to_tag_list(item.get("categories")))
        tags.extend(_to_tag_list(item.get("seniority")))
        annual = str(item.get("salaryPeriod") or "").lower() == "annual"
        experience_level = _himalayas_seniority_level(item.get("seniority"))
        title = item.get("title") or "Untitled role"
        try:
            job = NormalizedJob.build(
                source="himalayas",
                title=title,
                company=item.get("companyName") or label,
                company_slug=str(item.get("companySlug") or ""),
                external_id=str(item.get("guid") or ""),
                location=location,
                description_html=item.get("description") or item.get("excerpt") or "",
                posted_at=item.get("pubDate"),
                apply_url=apply_url,
                source_url=guid or apply_url,
                tags=tags,
                salary_min=_int_or_none(item.get("minSalary")) if annual else None,
                salary_max=_int_or_none(item.get("maxSalary")) if annual else None,
                salary_currency=(item.get("currency") or None) if annual else None,
                experience_level=experience_level,
                work_mode=_remote_board_work_mode(title, location),
                now=now,
            )
        except ValueError:
            continue
        jobs.append(job)
    return jobs


def parse_simplify(
    payload: list[dict[str, Any]],
    *,
    kind: str = "simplify_newgrad",
    label: str = "Simplify New Grad",
    limit: int = 350,
    now: datetime | None = None,
) -> list[NormalizedJob]:
    items = [
        item
        for item in (payload or [])
        if isinstance(item, dict)
        and item.get("active") is True
        and item.get("is_visible", True) is not False
        and item.get("url")
        and item.get("title")
    ]
    items.sort(
        key=lambda item: item.get("date_posted") or item.get("date_updated") or 0,
        reverse=True,
    )
    jobs: list[NormalizedJob] = []
    for item in items[:limit]:
        title = str(item.get("title") or "").strip()
        apply_url = str(item.get("url") or "")
        locations = item.get("locations")
        if isinstance(locations, list):
            location = (
                "; ".join(str(part).strip() for part in locations if str(part).strip())
                or "Remote"
            )
        elif isinstance(locations, str) and locations.strip():
            location = locations.strip()
        else:
            location = "Remote"
        tags: list[str] = []
        for key in ("category", "degrees", "terms"):
            tags.extend(_to_tag_list(item.get(key)))
        sponsorship = str(item.get("sponsorship") or "").strip()
        if sponsorship and _SPONSORSHIP_RE.search(sponsorship):
            tags.append("sponsorship")
        if kind == "simplify_internships":
            tags.append("internship")
            experience_level: ExperienceLevel = "internship"
        else:
            tags.extend(["new-grad", "entry-level"])
            if _INTERN_TITLE_RE.search(title):
                experience_level = "internship"
            else:
                detected = taxonomy.detect_experience_level(title)
                experience_level = (
                    detected if detected in ("internship", "senior") else "entry"
                )
        try:
            job = NormalizedJob.build(
                source=FEED_SOURCES[kind],
                title=title,
                company=item.get("company_name") or label,
                external_id=str(item.get("id") or ""),
                location=location,
                description_html=item.get("description") or "",
                posted_at=item.get("date_posted") or item.get("date_updated"),
                apply_url=apply_url,
                source_url=item.get("company_url") or apply_url,
                tags=tags,
                experience_level=experience_level,
                now=now,
            )
        except ValueError:
            continue
        jobs.append(job)
    return jobs


def _strip_html(value: str) -> str:
    return html.unescape(re.sub(r"<[^>]+>", "", value)).strip()


def parse_speedyapply(
    text: str,
    *,
    kind: str,
    label: str,
    source_url: str,
    limit: int = 350,
    now: datetime | None = None,
) -> list[NormalizedJob]:
    rows: list[dict[str, Any]] = []
    for raw_line in (text or "").splitlines():
        line = raw_line.strip()
        if not line.startswith("| <a"):
            continue
        cells = [cell.strip() for cell in line.strip("|").split("|")]
        if len(cells) < 5:
            continue
        company = _strip_html(cells[0])
        title = _strip_html(cells[1])
        location = _strip_html(cells[2]) or "Remote"
        posting_index = next(
            (index for index in range(3, len(cells)) if "href" in cells[index]),
            None,
        )
        if posting_index is None:
            continue
        posting_cell = cells[posting_index]
        link_match = re.search(r"href\s*=\s*[\"']([^\"']+)[\"']", posting_cell)
        if not link_match:
            continue
        apply_url = link_match.group(1)
        salary_cell = ""
        for cell in cells[3:posting_index]:
            if cell[:1] in ("$", "€", "£"):
                salary_cell = _strip_html(cell)
                break
        age_match = re.search(r"(\d+)\s*d\b", cells[-1], re.I)
        age_days = int(age_match.group(1)) if age_match else 0
        if not title or not apply_url:
            continue
        rows.append(
            {
                "company": company or label,
                "title": title,
                "location": location,
                "salary": salary_cell,
                "apply_url": apply_url,
                "age_days": age_days,
            }
        )
    rows.sort(key=lambda row: row["age_days"])
    base = now or datetime.now(UTC)
    international = "INTL" in source_url
    jobs: list[NormalizedJob] = []
    for row in rows[:limit]:
        title = row["title"]
        is_intern = kind == "speedyapply_internships" or bool(_INTERN_TITLE_RE.search(title))
        if is_intern:
            experience_level: ExperienceLevel = "internship"
            tags = ["internship"]
        else:
            detected = taxonomy.detect_experience_level(title, row["salary"] or "")
            if detected == "unspecified":
                experience_level = "unspecified"
                tags = []
            else:
                experience_level = detected
                tags = ["new-grad", "early-career"] if detected in {"entry", "senior", "fresher"} else []
        if international:
            tags.append("international")
        try:
            job = NormalizedJob.build(
                source="speedyapply",
                title=title,
                company=row["company"],
                location=row["location"],
                description_html=row["salary"],
                description_plain=row["salary"],
                posted_at=base - timedelta(days=row["age_days"]),
                apply_url=row["apply_url"],
                source_url=source_url,
                tags=tags,
                experience_level=experience_level,
                now=now,
            )
        except ValueError:
            continue
        jobs.append(job)
    return jobs


def parse_workingnomads(
    payload: Any,
    *,
    label: str = "Working Nomads",
    now: datetime | None = None,
) -> list[NormalizedJob]:
    items = payload if isinstance(payload, list) else payload.get("jobs", [])
    jobs: list[NormalizedJob] = []
    for item in items or []:
        if not isinstance(item, dict):
            continue
        apply_url = item.get("url") or ""
        if not apply_url:
            continue
        tags = _to_tag_list(item.get("category_name"))
        tags.extend(_to_tag_list(item.get("tags")))
        title = item.get("title") or "Untitled role"
        location = item.get("location") or "Remote"
        try:
            job = NormalizedJob.build(
                source="workingnomads",
                title=title,
                company=item.get("company_name") or label,
                external_id=str(item.get("id") or ""),
                location=location,
                description_html=item.get("description") or "",
                posted_at=item.get("pub_date"),
                apply_url=apply_url,
                source_url=apply_url,
                tags=tags,
                work_mode=_remote_board_work_mode(title, location),
                now=now,
            )
        except ValueError:
            continue
        jobs.append(job)
    return jobs


def parse_rss(
    text: str,
    *,
    source: str,
    label: str,
    now: datetime | None = None,
) -> list[NormalizedJob]:
    parsed = feedparser.parse(text)
    jobs: list[NormalizedJob] = []
    for entry in parsed.entries:
        link = entry.get("link") or ""
        if source == "cryptojobslist":
            link = entry.get("media_canonical") or link
        if not link:
            continue
        raw_title = entry.get("title") or "Untitled role"
        company, title = _split_company_title(raw_title, fallback=label)
        if source == "cryptocurrencyjobs" and ":" not in raw_title:
            company, title = _split_at_title(raw_title, fallback=label)
        if source == "cryptojobslist":
            fallback_company = entry.get("author")
            if fallback_company:
                company = str(fallback_company).strip()
        description = entry.get("summary") or ""
        if not description:
            content = entry.get("content") or []
            if content and isinstance(content, list):
                description = content[0].get("value", "")
        tags = [tag.get("term") for tag in entry.get("tags", []) if tag.get("term")]
        if source in {"cryptocurrencyjobs", "cryptojobslist"}:
            tags.extend(WEB3_TAGS)
        location = entry.get("location") or "Remote"
        if source == "cryptojobslist":
            location = entry.get("media_location") or location
        posted = _struct_time_to_iso(
            entry.get("published_parsed") or entry.get("updated_parsed")
        )
        work_mode = _remote_board_work_mode(title, location) if source == "wwr" else None
        try:
            job = NormalizedJob.build(
                source=source,  # type: ignore[arg-type]
                title=title,
                company=company,
                external_id=entry.get("id") or link,
                location=location,
                description_html=description,
                posted_at=posted,
                apply_url=link,
                source_url=link,
                tags=tags,
                work_mode=work_mode,
                now=now,
            )
        except ValueError:
            continue
        jobs.append(job)
    return jobs


def _split_company_title(raw_title: str, *, fallback: str) -> tuple[str, str]:
    if ":" in raw_title:
        company, title = raw_title.split(":", 1)
        company = company.strip()
        title = title.strip()
        if company and title and len(company) <= 60:
            return company, title
    return fallback, raw_title.strip()


def _split_at_title(raw_title: str, *, fallback: str) -> tuple[str, str]:
    lowered = raw_title.lower()
    index = lowered.rfind(" at ")
    if index > 0:
        title = raw_title[:index].strip()
        company = raw_title[index + 4 :].strip()
        if company and title and len(company) <= 60:
            return company, title
    return fallback, raw_title.strip()


def _to_tag_list(value: Any) -> list[str]:
    if not value:
        return []
    if isinstance(value, str):
        return [part.strip() for part in value.split(",") if part.strip()]
    if isinstance(value, list):
        tags: list[str] = []
        for item in value:
            tags.extend(_to_tag_list(item))
        return tags
    return [str(value).strip()]


def _int_or_none(value: Any) -> int | None:
    try:
        return int(value) if value not in (None, "") else None
    except (TypeError, ValueError):
        return None


class FeedAdapter(Adapter):
    adapter = "feed"

    def __init__(self, key: str, kind: str, url: str, label: str) -> None:
        if kind not in FEED_SOURCES:
            raise ValueError(f"unknown feed kind: {kind}")
        super().__init__(key=key, label=label)
        self.kind = kind
        self.url = url

    async def fetch(
        self,
        client: HttpClient,
        *,
        cache: dict[str, dict[str, Any]] | None = None,
        now: datetime | None = None,
    ) -> FetchResult:
        as_json = self.kind in JSON_KINDS
        try:
            payload, meta = await fetch_payload(
                client, self.url, cache=cache, as_json=as_json
            )
        except Exception as exc:  # noqa: BLE001
            return FetchResult(key=self.key, status="error", error=str(exc))
        meta.key = self.key
        if payload is None:
            return meta
        if self.kind == "arbeitnow":
            meta.jobs = parse_arbeitnow(payload, label=self.label, now=now)
        elif self.kind == "remoteok":
            meta.jobs = parse_remoteok(payload, label=self.label, now=now)
        elif self.kind == "jobicy":
            meta.jobs = parse_jobicy(payload, label=self.label, now=now)
        elif self.kind == "remotive":
            meta.jobs = parse_remotive(payload, label=self.label, now=now)
        elif self.kind == "himalayas":
            meta.jobs = parse_himalayas(payload, label=self.label, now=now)
        elif self.kind == "simplify_newgrad":
            meta.jobs = parse_simplify(
                payload, kind="simplify_newgrad", label=self.label, limit=800, now=now
            )
        elif self.kind == "simplify_internships":
            meta.jobs = parse_simplify(
                payload,
                kind="simplify_internships",
                label=self.label,
                limit=500,
                now=now,
            )
        elif self.kind == "vanshb_internships":
            meta.jobs = parse_simplify(
                payload,
                kind="vanshb_internships",
                label=self.label,
                limit=300,
                now=now,
            )
        elif self.kind in ("speedyapply_newgrad", "speedyapply_internships"):
            meta.jobs = parse_speedyapply(
                payload,
                kind=self.kind,
                label=self.label,
                source_url=self.url,
                now=now,
            )
        elif self.kind == "workingnomads":
            meta.jobs = parse_workingnomads(payload, label=self.label, now=now)
        else:
            meta.jobs = parse_rss(
                payload,
                source=FEED_SOURCES[self.kind],
                label=self.label,
                now=now,
            )
        return meta
