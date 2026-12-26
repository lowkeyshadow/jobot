"""Normalized job model matching the canonical D1 ``jobs`` schema."""

from __future__ import annotations

import hashlib
import json
import re
from datetime import UTC, datetime
from typing import Any, Literal
from urllib.parse import parse_qsl, quote, urlencode, urlsplit, urlunsplit

from pydantic import BaseModel, ConfigDict, Field, field_validator

from . import sanitize, taxonomy

Source = Literal[
    "greenhouse",
    "lever",
    "ashby",
    "smartrecruiters",
    "workable",
    "rippling",
    "recruitee",
    "arbeitnow",
    "jobicy",
    "remoteok",
    "wwr",
    "remotive",
    "himalayas",
    "workingnomads",
    "simplify_newgrad",
    "simplify_internships",
    "speedyapply",
    "vanshb",
    "cryptocurrencyjobs",
    "cryptojobslist",
    "yc",
    "hn",
    "japandev",
    "web3career",
]
WorkMode = Literal["remote", "hybrid", "onsite", "unknown"]
Region = Literal["global", "us", "eu", "india", "apac", "latam", "other"]
RoleCategory = Literal[
    "backend",
    "frontend",
    "fullstack",
    "mobile",
    "devops",
    "ai_ml",
    "security",
    "data",
    "product",
    "swe",
    "other",
    "uncertain",
]
ExperienceLevel = Literal[
    "internship",
    "fresher",
    "entry",
    "junior_mid",
    "mid",
    "senior",
    "unspecified",
]

TRACKING_PARAMS = frozenset(
    {
        "utm_source",
        "utm_medium",
        "utm_campaign",
        "utm_term",
        "utm_content",
        "utm_id",
        "gh_src",
        "lever-source",
        "source",
        "ref",
        "referrer",
    }
)

CONTENT_HASH_FIELDS = (
    "title",
    "company",
    "location",
    "work_mode",
    "region",
    "role_category",
    "experience_level",
    "tags",
    "salary_min",
    "salary_max",
    "salary_currency",
    "apply_url",
    "source_url",
    "description_snippet",
    "description_html",
    "canonical_key",
    "years_min",
    "years_max",
    "quality_score",
    "intelligence_json",
)


def utcnow() -> datetime:
    return datetime.now(UTC)


def to_iso(value: datetime) -> str:
    """Render a datetime as a second-precision ISO-8601 UTC string."""

    if value.tzinfo is None:
        value = value.replace(tzinfo=UTC)
    return value.astimezone(UTC).replace(microsecond=0).isoformat().replace("+00:00", "Z")


def parse_timestamp(value: Any, default: datetime | None = None) -> datetime:
    """Coerce ints/strings/datetimes into an aware UTC datetime."""

    if isinstance(value, datetime):
        return value if value.tzinfo else value.replace(tzinfo=UTC)
    if isinstance(value, bool):
        value = None
    if isinstance(value, (int, float)):
        number = float(value)
        if number > 1e12:  # milliseconds
            number /= 1000.0
        return datetime.fromtimestamp(number, tz=UTC)
    if isinstance(value, str):
        text = value.strip()
        if text:
            if re.fullmatch(r"\d{10,13}", text):
                return parse_timestamp(int(text))
            try:
                parsed = datetime.fromisoformat(text.replace("Z", "+00:00"))
            except ValueError:
                parsed = None
            if parsed is not None:
                return parsed if parsed.tzinfo else parsed.replace(tzinfo=UTC)
            for fmt in ("%a, %d %b %Y %H:%M:%S %z", "%Y-%m-%d %H:%M:%S", "%Y-%m-%d"):
                try:
                    parsed = datetime.strptime(text, fmt)
                except ValueError:
                    continue
                return parsed if parsed.tzinfo else parsed.replace(tzinfo=UTC)
    if default is not None:
        return default
    return utcnow()


def canonicalize_url(url: str) -> str:
    """Normalize an HTTP(S) URL so identical postings hash to the same id."""

    if not url:
        return ""
    candidate = url.strip()
    if not re.match(r"^https?://", candidate, re.IGNORECASE):
        return ""
    parts = urlsplit(candidate)
    scheme = parts.scheme.lower()
    if scheme not in {"http", "https"}:
        return ""
    host = (parts.hostname or "").lower()
    if not host or "." not in host or any(ch.isspace() for ch in host):
        return ""
    netloc = host
    if parts.port and parts.port not in (80, 443):
        netloc = f"{host}:{parts.port}"
    raw_path = re.sub(r"/+", "/", parts.path).rstrip("/") or "/"
    path = quote(raw_path, safe="/:@!$&'()*+,;=-._~%")
    query_pairs = [
        (key, value)
        for key, value in parse_qsl(parts.query, keep_blank_values=True)
        if key.lower() not in TRACKING_PARAMS
    ]
    query = urlencode(sorted(query_pairs))
    return urlunsplit((scheme, netloc, path, query, ""))


def deterministic_id(source: str, url: str) -> str:
    canonical = canonicalize_url(url)
    digest = hashlib.sha256(f"{source}:{canonical}".encode()).hexdigest()
    return digest[:24]


_COMPANY_SUFFIXES = frozenset(
    {"inc", "llc", "ltd", "pvt", "technologies", "labs", "corp", "careers", "jobs", "hiring", "team", "co", "gmbh", "sa", "plc", "limited"}
)


def _normalize_company_name(company: str) -> str:
    tokens = [token.rstrip(".") for token in (company or "").split()]
    tokens = [token for token in tokens if token]
    while len(tokens) > 1 and tokens[-1].lower() in _COMPANY_SUFFIXES:
        tokens.pop()
    return " ".join(tokens)


def _strip_title_brackets(title: str) -> str:
    cleaned = re.sub(r"\[[^\]]*\]", " ", title or "")
    cleaned = re.sub(r"\s+", " ", cleaned).strip(" ()")
    return cleaned


_TITLE_LOCATION_SUFFIX_RE = re.compile(
    r"\s*[-|]\s*(?:remote|us|usa|u\.s\.?|india|eu|europe|apac|latam|global|worldwide|anywhere)\b"
    r"|\s*\((?:remote|us|usa|india|eu|europe|apac|latam)\)",
    re.I,
)


def _strip_title_location_suffixes(title: str) -> str:
    cleaned = title or ""
    previous = None
    while previous != cleaned:
        previous = cleaned
        cleaned = _TITLE_LOCATION_SUFFIX_RE.sub(" ", cleaned)
    cleaned = _strip_title_brackets(cleaned)
    cleaned = re.sub(r"\s+", " ", cleaned).strip(" ()-")
    return " ".join(cleaned.split())


def _bucket_token(value: str) -> str:
    cleaned = re.sub(r"[^a-z0-9]+", " ", (value or "").strip().lower())
    return " ".join(cleaned.split())


def _location_bucket(location: str, region: str) -> str:
    if location:
        detected = taxonomy.detect_region(location)
        if detected and detected != "global":
            return detected
    location_key = _bucket_token(location)
    if location_key:
        return location_key
    return _bucket_token(region) or "global"


def compute_canonical_key(
    company: str,
    title: str,
    location: str,
    work_mode: str,
    region: str,
    apply_url: str = "",
    external_id: str = "",
) -> str:
    """Build a stable cross-source key from company, title, and location buckets."""

    company_key = _normalize_company_name(company).lower()
    title_key = _strip_title_location_suffixes(title).lower()
    location_key = _location_bucket(location or "", region or "")
    region_key = _bucket_token(region) or "global"
    mode_key = _bucket_token(work_mode) or "unknown"
    parts = [
        part
        for part in (company_key, title_key, location_key, region_key, mode_key)
        if part
    ]
    if external_id:
        parts.append(str(external_id)[:256])
    key = "|".join(parts) if parts else "unknown"
    return key[:512]


def _normalize_tags(tags: Any) -> list[str]:
    if not tags:
        return []
    if isinstance(tags, str):
        tags = re.split(r"[,\s]+", tags)
    cleaned = {
        str(tag).strip().lower()
        for tag in tags
        if str(tag).strip() and re.fullmatch(r"[\w+#.\-/ ]{1,40}", str(tag).strip())
    }
    return sorted(cleaned)


class NormalizedJob(BaseModel):
    """A single job row, schema-compatible with ``db_schema.sql``."""

    model_config = ConfigDict(extra="forbid")

    id: str = Field(min_length=24, max_length=24)
    content_hash: str = Field(min_length=64, max_length=64)
    source: Source
    external_id: str = ""
    company: str
    company_slug: str = ""
    title: str
    location: str = "Remote"
    work_mode: WorkMode = "unknown"
    region: Region = "global"
    role_category: RoleCategory = "other"
    experience_level: ExperienceLevel = "unspecified"
    tags: list[str] = Field(default_factory=list)
    salary_min: int | None = None
    salary_max: int | None = None
    salary_currency: str | None = None
    apply_url: str
    source_url: str = ""
    description_snippet: str = ""
    description_html: str = ""
    description_key: str = ""
    posted_at: str
    first_seen_at: str
    last_seen_at: str
    is_active: bool = True
    canonical_key: str = ""
    years_min: int | None = None
    years_max: int | None = None
    quality_score: int = 70
    intelligence_json: str = "{}"

    @field_validator("tags", mode="before")
    @classmethod
    def _validate_tags(cls, value: Any) -> list[str]:
        return _normalize_tags(value)

    @field_validator("years_min", "years_max")
    @classmethod
    def _validate_years(cls, value: int | None) -> int | None:
        if value is None:
            return None
        parsed = int(value)
        return max(0, min(25, parsed))

    @field_validator("quality_score")
    @classmethod
    def _validate_quality(cls, value: int) -> int:
        return max(0, min(100, int(value)))

    @field_validator("description_snippet")
    @classmethod
    def _validate_snippet(cls, value: str) -> str:
        return sanitize.truncate_text(value, 360)

    @field_validator("salary_min", "salary_max")
    @classmethod
    def _validate_salary(cls, value: int | None) -> int | None:
        if value is None:
            return None
        parsed = int(value)
        if parsed < 0 or parsed > 100_000_000:
            return None
        return parsed

    @field_validator("salary_currency")
    @classmethod
    def _validate_currency(cls, value: str | None) -> str | None:
        return value.upper() if value else None

    @property
    def tags_json(self) -> str:
        return json.dumps(self.tags, separators=(",", ":"), ensure_ascii=False)

    @property
    def tags_text(self) -> str:
        return " ".join(self.tags)

    def content_hash_inputs(self) -> dict[str, Any]:
        return {field: getattr(self, field) for field in CONTENT_HASH_FIELDS}

    def compute_content_hash(self) -> str:
        blob = json.dumps(
            self.content_hash_inputs(),
            sort_keys=True,
            separators=(",", ":"),
            ensure_ascii=False,
        )
        return hashlib.sha256(blob.encode()).hexdigest()

    def with_updates(self, **kwargs: Any) -> NormalizedJob:
        """Return a copy with ``kwargs`` applied, recomputing ``content_hash`` when needed."""

        updated = self.model_copy(update=kwargs)
        if any(key in CONTENT_HASH_FIELDS for key in kwargs):
            new_hash = updated.compute_content_hash()
            if new_hash != updated.content_hash:
                updated = updated.model_copy(update={"content_hash": new_hash})
        return updated

    def to_record(self) -> dict[str, Any]:
        """Serialize to a row dict matching the D1 schema (ints for booleans)."""

        record = self.model_dump()
        record["tags_json"] = self.tags_json
        record["tags_text"] = self.tags_text
        record["is_active"] = 1 if self.is_active else 0
        record.pop("tags", None)
        return record

    def to_payload(self) -> dict[str, Any]:
        """Serialize for the ``/api/ingest`` JSON contract."""

        payload = self.to_record()
        payload["tags"] = self.tags[:64]
        payload["is_active"] = bool(self.is_active)
        return payload

    def to_ingest_dict(self) -> dict[str, Any]:
        """Alias for :meth:`to_payload` for ingest serialization callers."""

        return self.to_payload()

    @classmethod
    def build(
        cls,
        *,
        source: Source,
        title: str,
        company: str,
        apply_url: str | None = None,
        source_url: str = "",
        external_id: str = "",
        company_slug: str = "",
        location: str = "Remote",
        description_html: str = "",
        description_plain: str | None = None,
        posted_at: Any = None,
        tags: Any = None,
        salary_min: int | None = None,
        salary_max: int | None = None,
        salary_currency: str | None = None,
        work_mode: WorkMode | None = None,
        region: Region | None = None,
        role_category: RoleCategory | None = None,
        experience_level: ExperienceLevel | None = None,
        now: datetime | None = None,
    ) -> NormalizedJob:
        """Construct a normalized job with sanitization, taxonomy, and hashing."""

        timestamp = now or utcnow()
        if description_plain is not None:
            cleaned_html = sanitize.sanitize_html(description_html)[:19_500]
            plain = description_plain
            snippet = sanitize.plain_snippet(plain, 360)
        else:
            cleaned_html, snippet, plain = sanitize.sanitize_html_snippet_and_text(
                description_html, max_chars=360
            )
            cleaned_html = cleaned_html[:19_500]
            plain = plain[:12_000]
        text = " ".join(part for part in (title, plain, source) if part)

        analysis = taxonomy.analyze(
            title=title,
            location=location,
            description=text,
            base_tags=tags,
            source=source,
            include_quality=False,
        )

        resolved_source_url = canonicalize_url(source_url)
        resolved_apply = canonicalize_url(apply_url or "") or resolved_source_url
        if not resolved_apply:
            raise ValueError("a non-empty apply_url or source_url is required")
        if not resolved_source_url:
            resolved_source_url = resolved_apply

        resolved_salary_min = salary_min if salary_min is not None else analysis.salary_min
        resolved_salary_max = salary_max if salary_max is not None else analysis.salary_max
        if (
            resolved_salary_min is not None
            and resolved_salary_max is not None
            and resolved_salary_min > resolved_salary_max
        ):
            resolved_salary_min, resolved_salary_max = resolved_salary_max, resolved_salary_min

        posted = parse_timestamp(posted_at, default=timestamp)
        iso_now = to_iso(timestamp)
        resolved_currency = (salary_currency or analysis.salary_currency)
        if resolved_currency:
            resolved_currency = resolved_currency[:8]

        resolved_work_mode = work_mode or analysis.work_mode
        resolved_region = region or analysis.region
        canonical_key = compute_canonical_key(
            company=company,
            title=title,
            location=location,
            work_mode=resolved_work_mode,
            region=resolved_region,
            apply_url=resolved_apply,
            external_id=str(external_id)[:256],
        )
        merged_tags = _normalize_tags([*analysis.tags, *(tags or [])])[:64]
        quality_salary_status = analysis.salary_status
        if quality_salary_status != "listed" and resolved_salary_min is not None:
            quality_salary_status = "listed"
        quality_score, quality_flags = taxonomy._compute_quality(
            text,
            title,
            tags=merged_tags,
            salary_status=quality_salary_status,
            apply_url=resolved_apply,
            company=company,
            location=location or "Remote",
        )
        intelligence = {
            "classifierVersion": "2.0",
            "reqSkills": analysis.required_skills,
            "optSkills": analysis.optional_skills,
            "edu": analysis.education_req,
            "salaryStatus": analysis.salary_status,
            "sourceReliability": analysis.source_reliability,
            "flags": quality_flags,
            "functionalArea": analysis.functional_area,
            "roleConfidence": analysis.role_confidence,
            "roleSource": analysis.role_source,
            "roleReason": analysis.role_reason,
            "geoScope": analysis.geo_scope,
            "eligibleCountries": analysis.eligible_countries,
            "geoConfidence": analysis.geo_confidence,
            "geoReason": analysis.geo_reason,
            "excludedCountries": analysis.excluded_countries,
            "expConfidence": analysis.exp_confidence,
            "expSource": analysis.exp_source,
        }
        intelligence_json = json.dumps(intelligence, separators=(",", ":"))

        draft = cls(
            id=deterministic_id(source, resolved_apply),
            content_hash="0" * 64,
            source=source,
            external_id=str(external_id)[:256],
            company=(company.strip() or company_slug or source)[:250],
            company_slug=company_slug[:250],
            title=(title.strip() or "Untitled role")[:500],
            location=((location or "Remote").strip())[:250],
            work_mode=resolved_work_mode,
            region=resolved_region,
            role_category=role_category or analysis.role_category,
            experience_level=experience_level or analysis.experience_level,
            tags=merged_tags,
            salary_min=resolved_salary_min,
            salary_max=resolved_salary_max,
            salary_currency=resolved_currency,
            apply_url=resolved_apply[:2048],
            source_url=resolved_source_url[:2048],
            description_snippet=snippet,
            description_html=cleaned_html,
            posted_at=to_iso(posted),
            first_seen_at=iso_now,
            last_seen_at=iso_now,
            is_active=True,
            canonical_key=canonical_key,
            years_min=analysis.years_min,
            years_max=analysis.years_max,
            quality_score=quality_score,
            intelligence_json=intelligence_json,
        )
        return draft.model_copy(update={"content_hash": draft.compute_content_hash()})
