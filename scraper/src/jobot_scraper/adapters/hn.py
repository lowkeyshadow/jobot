"""Hacker News 'Ask HN: Who is hiring?' discovery adapter."""

from __future__ import annotations

import asyncio
import html
import re
from datetime import datetime
from typing import Any

from ..http import HttpClient
from ..models import NormalizedJob
from ..taxonomy import analyze
from .ashby import AshbyAdapter
from .base import Adapter, FetchResult, fetch_payload
from .greenhouse import GreenhouseAdapter
from .lever import LeverAdapter
from .recruitee import RecruiteeAdapter
from .rippling import RipplingAdapter
from .workable import WorkableAdapter

STORIES_URL = "https://hn.algolia.com/api/v1/search_by_date"
COMMENTS_URL = "https://hn.algolia.com/api/v1/search"
HN_ITEM_URL = "https://news.ycombinator.com/item?id={}"

_ATS_PATTERNS: tuple[tuple[re.Pattern[str], str], ...] = (
    (
        re.compile(r"https?://(?:boards|job-boards)\.greenhouse\.io/([A-Za-z0-9_.-]+)", re.I),
        "greenhouse",
    ),
    (re.compile(r"https?://jobs\.lever\.co/([A-Za-z0-9_.-]+)", re.I), "lever"),
    (re.compile(r"https?://jobs\.ashbyhq\.com/([A-Za-z0-9_.-]+)", re.I), "ashby"),
    (
        re.compile(r"https?://apply\.workable\.com/(?!j/|api/)([A-Za-z0-9_.-]+)", re.I),
        "workable",
    ),
    (
        re.compile(r"https?://ats\.rippling\.com/(?!api/)([A-Za-z0-9_.-]+)", re.I),
        "rippling",
    ),
    (re.compile(r"https?://([A-Za-z0-9_.-]+)\.recruitee\.com", re.I), "recruitee"),
)

_URL_RE = re.compile(r"https?://[^\s<>()\"']+", re.I)
_URL_TRAILING_PUNCTUATION = ".,;:!?"
_HN_BREAK_RE = re.compile(r"<\s*/?\s*(?:br|p)\b[^>]*>", re.I)
_TAG_RE = re.compile(r"<[^>]+>")


def _clean_url(url: str) -> str:
    """Strip trailing sentence punctuation accidentally captured with a URL."""

    return (url or "").strip().rstrip(_URL_TRAILING_PUNCTUATION)


def _hn_comment_text(raw_html: Any) -> str:
    """Convert HN comment HTML to text, preserving <br>/<p> line breaks.

    This is intentionally self-contained (rather than relying on
    ``strip_to_text`` preserving newlines): block tags become ``"\\n"``
    before the remaining tags are stripped, so ``text.splitlines()``
    still yields one posting per line.
    """

    if raw_html is None:
        return ""
    text = raw_html if isinstance(raw_html, str) else str(raw_html)
    if not text:
        return ""
    if "&lt;" in text and "<" not in text:
        text = html.unescape(text)
    text = _HN_BREAK_RE.sub("\n", text)
    text = _TAG_RE.sub("", text)
    text = html.unescape(text)
    cleaned_lines: list[str] = []
    for line in text.splitlines():
        cleaned = re.sub(r"\s+", " ", line).strip()
        if not cleaned:
            if cleaned_lines and cleaned_lines[-1]:
                cleaned_lines.append("")
            continue
        cleaned_lines.append(cleaned)
    while cleaned_lines and not cleaned_lines[-1]:
        cleaned_lines.pop()
    return "\n".join(cleaned_lines)


def _with_updated_hash(job: NormalizedJob, **updates: Any) -> NormalizedJob:
    """Return ``job`` with ``updates`` applied and a recomputed content hash."""

    updated = job.model_copy(update=updates)
    return updated.model_copy(update={"content_hash": updated.compute_content_hash()})
_SALARY_RE = re.compile(r"[\$€£₹¥]\s*\d|\b\d{2,4}(?:\.\d{3})*\s*k\b|\b\d{kK}\b", re.I)
_PIPE_RE = re.compile(r"\s*\|\s*")
_MAX_HN_LOCATION_LEN = 80
_HN_PROSE_DASH_RE = re.compile(
    r"\s+[–—-]\s+(?:we\s+are|we're|our\s+|the\s+|looking\s+for|hiring\b|join\s+|"
    r"apply\b|full[- ]?time\b|part[- ]?time\b|contract\b|competitive\b|salary\b)",
    re.I,
)
_HN_SENTENCE_BREAK_RE = re.compile(
    r"(?<![A-Z]\.[A-Z])(?<!\b[A-Z])(?<!\bSt)(?<!\bMt)\.\s+"
)
_HN_PURE_SALARY_RE = re.compile(r"^[\s$€£₹¥\d,.\-–—kKmM/+()to]+$")


def _clean_hn_location(raw: str) -> str:
    loc = " ".join((raw or "").split())
    if not loc:
        return ""
    lowered = loc.lower()
    if lowered.startswith(("http://", "https://")) or _HN_PURE_SALARY_RE.fullmatch(loc):
        return ""
    loc = re.sub(r"\s+https?://\S+$", "", loc, flags=re.I).strip()
    loc = _HN_SENTENCE_BREAK_RE.split(loc, maxsplit=1)[0]
    loc = re.split(r"[!?]\s+", loc, maxsplit=1)[0]
    loc = _HN_PROSE_DASH_RE.split(loc, maxsplit=1)[0]
    loc = re.split(
        r";\s+(?:we\b|our\b|the\b|looking\b|hiring\b|join\b|apply\b|salary\b|full[- ]?time\b|part[- ]?time\b)",
        loc,
        maxsplit=1,
        flags=re.I,
    )[0]
    loc = loc.strip(" ,;:-–—")
    if loc.endswith(".") and not re.search(r"\bU\.S\.(?:A\.)?$", loc, re.I):
        loc = loc.rstrip(".").strip()
    if len(loc) > _MAX_HN_LOCATION_LEN:
        cut = loc[:_MAX_HN_LOCATION_LEN]
        for sep in (",", "/", "|", " "):
            idx = cut.rfind(sep)
            if idx >= 20:
                cut = cut[:idx]
                break
        loc = cut.strip(" ,;:-–—/")
    return loc


def _board_adapter(source: str, token: str, label: str) -> Adapter:
    factories = {
        "greenhouse": GreenhouseAdapter,
        "lever": LeverAdapter,
        "ashby": AshbyAdapter,
        "workable": WorkableAdapter,
        "rippling": RipplingAdapter,
        "recruitee": RecruiteeAdapter,
    }
    factory = factories[source]
    return factory(token, label)


def _parse_line(line: str) -> dict[str, str]:
    parts = [part.strip() for part in _PIPE_RE.split(line) if part.strip()]
    if len(parts) < 2:
        return {}
    fields: dict[str, str] = {"company": parts[0], "role": parts[1]}
    if len(parts) >= 3:
        cleaned_loc = _clean_hn_location(parts[2])
        if cleaned_loc:
            fields["location"] = cleaned_loc
    url = ""
    salary = ""
    for token in parts[2:]:
        if not url and token.lower().startswith("http"):
            url_match = _URL_RE.match(token.strip())
            url = _clean_url(url_match.group(0) if url_match else token)
        elif not salary and _SALARY_RE.search(token):
            salary = token
    for match in _URL_RE.findall(line):
        if not url:
            url = _clean_url(match)
    if salary:
        fields["salary"] = salary
    if url:
        fields["url"] = url
    return fields


def parse_hn_comments(
    payload: dict[str, Any],
    *,
    story_id: str | int,
    now: datetime | None = None,
) -> tuple[list[NormalizedJob], list[tuple[str, str]]]:
    """Parse top-level who-is-hiring comments into jobs plus discovered ATS tokens."""

    hits = payload.get("hits") or []
    story_id_str = str(story_id)
    jobs: list[NormalizedJob] = []
    discovered: list[tuple[str, str]] = []
    seen_ids: set[str] = set()

    for hit in hits:
        if not isinstance(hit, dict):
            continue
        parent = hit.get("parent_id")
        if parent is not None and str(parent) != story_id_str:
            continue
        object_id = hit.get("objectID")
        if object_id is None or str(object_id) in seen_ids:
            continue
        seen_ids.add(str(object_id))

        raw_html = hit.get("comment_text") or ""
        if not isinstance(raw_html, str):
            raw_html = str(raw_html)
        text = _hn_comment_text(raw_html)
        if not text:
            continue

        for line in text.splitlines():
            line = line.strip()
            if not line:
                continue
            fields = _parse_line(line)
            if not fields or not fields.get("company") or not fields.get("role"):
                continue
            if "|" not in line and "url" not in fields:
                continue
            apply_url = fields.get("url", "") or HN_ITEM_URL.format(object_id)
            blob = " ".join(
                part
                for part in (fields.get("role", ""), fields.get("location", ""), fields.get("salary", ""), text)
                if part
            )
            base_tags = ["hn", "whoishiring"]
            analysis = analyze(
                title=fields.get("role", ""),
                location=fields.get("location", ""),
                description=blob,
                base_tags=base_tags,
            )
            try:
                job = NormalizedJob.build(
                    source="hn",
                    title=fields.get("role") or "Untitled role",
                    company=fields["company"],
                    external_id=str(object_id),
                    location=fields.get("location") or "Remote",
                    description_html=raw_html,
                    posted_at=hit.get("created_at_i"),
                    apply_url=apply_url,
                    source_url=apply_url,
                    tags=base_tags,
                    now=now,
                )
            except ValueError:
                continue
            job = _with_updated_hash(
                job,
                tags=sorted({*analysis.tags, *job.tags, "hn", "whoishiring"}),
                work_mode=analysis.work_mode,
                region=analysis.region,
                role_category=analysis.role_category,
                experience_level=analysis.experience_level,
            )
            jobs.append(job)

        for pattern, source in _ATS_PATTERNS:
            for match in pattern.finditer(raw_html):
                token = match.group(1).rstrip(_URL_TRAILING_PUNCTUATION)
                if token and (source, token) not in discovered:
                    discovered.append((source, token))

    return jobs, discovered


class HackerNewsHiringAdapter(Adapter):
    """Discovers postings from the latest 'Ask HN: Who is hiring?' story."""

    adapter = "hn"

    def __init__(
        self,
        key: str = "hn",
        label: str | None = None,
        max_discovered_boards: int = 25,
        known_tokens: dict[str, set[str]] | None = None,
    ) -> None:
        super().__init__(key=key or "hn", label=label or "Hacker News Who Is Hiring")
        self.max_discovered_boards = max_discovered_boards
        self.known_tokens = known_tokens or {}

    async def fetch(
        self,
        client: HttpClient,
        *,
        cache: dict[str, dict[str, Any]] | None = None,
        now: datetime | None = None,
    ) -> FetchResult:
        try:
            payload, meta = await fetch_payload(
                client,
                STORIES_URL,
                params={"tags": "author_whoishiring,story", "hitsPerPage": 5},
                cache=cache,
                as_json=True,
            )
        except Exception as exc:  # noqa: BLE001 - surfaced as source status
            return FetchResult(key=self.key, status="error", error=str(exc))
        meta.key = self.key
        if payload is None:
            return meta
        hits = payload.get("hits") or []
        if not hits:
            return meta
        story = hits[0]
        story_id = story.get("objectID")
        if not story_id:
            return meta
        try:
            comments, _ = await fetch_payload(
                client,
                f"{COMMENTS_URL}?tags=comment,story_{story_id}&hitsPerPage=250",
                cache=cache,
                as_json=True,
            )
        except Exception as exc:  # noqa: BLE001
            return FetchResult(key=self.key, status="error", error=str(exc))
        meta.key = self.key
        if comments is None:
            return meta
        jobs, discovered = parse_hn_comments(comments, story_id=story_id, now=now)
        candidates = [
            (source, token)
            for source, token in discovered
            if token.lower() not in self.known_tokens.get(source, set())
        ][: self.max_discovered_boards]

        async def fetch_board(source: str, token: str) -> FetchResult:
            adapter = _board_adapter(source, token, label=f"{source}:{token}")
            return await adapter.fetch(client, cache=cache, now=now)

        results = await asyncio.gather(
            *(fetch_board(source, token) for source, token in candidates),
            return_exceptions=True,
        )
        for sub_result in results:
            if isinstance(sub_result, BaseException):
                continue
            jobs.extend(sub_result.jobs)
        meta.jobs = jobs
        return meta
