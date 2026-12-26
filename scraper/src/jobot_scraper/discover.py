"""Weekly ATS company discovery for the Jobot scraper.

Gathers candidate ATS boards from Y Combinator, Hacker News "Who is hiring?",
and SimplifyJobs listings, then verifies each board against its public API and
writes the surviving boards to ``discovered_sources.json``.
"""

from __future__ import annotations

import argparse
import asyncio
import json
import logging
import re
import sys
from collections.abc import Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Any
from urllib.parse import quote

import httpx

from .adapters.ashby import parse_ashby
from .adapters.greenhouse import parse_greenhouse
from .adapters.lever import parse_lever
from .adapters.recruitee import parse_recruitee
from .adapters.rippling import parse_rippling
from .adapters.workable import parse_workable
from .adapters.yc import select_companies
from .http import RETRY_STATUSES, HttpClient

log = logging.getLogger(__name__)


class DiscoveryAborted(RuntimeError):
    """Raised when the verified board count drops more than 15% without force."""

DEFAULT_SOURCES = Path(__file__).resolve().parents[2] / "sources.json"
DEFAULT_YC_LIMIT = 350
DEFAULT_CONCURRENCY = 10
PROBE_TIMEOUT = 8.0

YC_HIRING_URL = "https://yc-oss.github.io/api/companies/hiring.json"
HN_STORIES_URL = "https://hn.algolia.com/api/v1/search_by_date"
HN_COMMENTS_URL = "https://hn.algolia.com/api/v1/search"
SIMPLIFY_FEEDS: tuple[str, ...] = (
    "https://raw.githubusercontent.com/SimplifyJobs/New-Grad-Positions/dev/.github/scripts/"
    "listings.json",
    "https://raw.githubusercontent.com/SimplifyJobs/Summer2026-Internships/dev/.github/scripts/"
    "listings.json",
)

DISCOVERY_ADAPTERS: tuple[str, ...] = (
    "greenhouse",
    "lever",
    "ashby",
    "rippling",
    "recruitee",
    "workable",
)
YC_PROBE_ADAPTERS: tuple[str, ...] = (
    "greenhouse",
    "lever",
    "ashby",
    "rippling",
    "recruitee",
)
CURATED_KEYS: tuple[str, ...] = (
    "greenhouse",
    "lever",
    "ashby",
    "smartrecruiters",
    "workable",
    "rippling",
    "recruitee",
)

BOARD_URLS: dict[str, str] = {
    "greenhouse": "https://boards-api.greenhouse.io/v1/boards/{token}/jobs",
    "lever": "https://api.lever.co/v0/postings/{token}?mode=json",
    "ashby": "https://api.ashbyhq.com/posting-api/job-board/{token}",
    "rippling": "https://api.rippling.com/platform/api/ats/v1/board/{token}/jobs",
    "recruitee": "https://{token}.recruitee.com/api/offers/",
    "workable": "https://apply.workable.com/api/v1/widget/accounts/{token}",
}
BOARD_PARSERS = {
    "greenhouse": parse_greenhouse,
    "lever": parse_lever,
    "ashby": parse_ashby,
    "rippling": parse_rippling,
    "recruitee": parse_recruitee,
    "workable": parse_workable,
}

RESERVED_TOKENS = frozenset({"embed", "api", "j", "en-us", "www"})
_TRIM_CHARS = "/.,;:!?()[]{}\"'<>`\\ "
_TOKEN_RE = r"[A-Za-z0-9._-]+"

STRICT_TOKEN_RE = re.compile(r"^[a-z0-9][a-z0-9._-]*$")


def is_valid_token(token: str) -> bool:
    """Strict token validation for discovered_sources.json entries."""

    if not token or not STRICT_TOKEN_RE.fullmatch(token):
        return False
    return ".." not in token


_ATS_PATTERNS: tuple[tuple[re.Pattern[str], str], ...] = (
    (
        re.compile(rf"https?://(?:boards|job-boards)\.greenhouse\.io/({_TOKEN_RE})", re.I),
        "greenhouse",
    ),
    (re.compile(rf"https?://jobs\.lever\.co/({_TOKEN_RE})", re.I), "lever"),
    (re.compile(rf"https?://jobs\.ashbyhq\.com/({_TOKEN_RE})", re.I), "ashby"),
    (
        re.compile(rf"https?://apply\.workable\.com/(?!j/|api/)({_TOKEN_RE})", re.I),
        "workable",
    ),
    (
        re.compile(rf"https?://ats\.rippling\.com/(?!api/)({_TOKEN_RE})", re.I),
        "rippling",
    ),
    (re.compile(rf"https?://({_TOKEN_RE})\.recruitee\.com", re.I), "recruitee"),
)


@dataclass(frozen=True)
class Candidate:
    adapter: str
    token: str
    label: str


def _normalize_token(raw: str) -> str:
    token = (raw or "").strip().strip(_TRIM_CHARS)
    if not token:
        return ""
    token = token.lower()
    if token in RESERVED_TOKENS:
        return ""
    if not is_valid_token(token):
        return ""
    return token


def extract_ats_tokens_from_text(text: str) -> list[tuple[str, str]]:
    """Regex-extract ``(adapter, token)`` pairs from a blob of text or HTML."""

    found: list[tuple[str, str]] = []
    seen: set[tuple[str, str]] = set()
    if not text:
        return found
    for pattern, adapter in _ATS_PATTERNS:
        for match in pattern.finditer(text):
            token = _normalize_token(match.group(1))
            if not token:
                continue
            key = (adapter, token)
            if key in seen:
                continue
            seen.add(key)
            found.append(key)
    return found


def _load_json(path: Path) -> Any:
    try:
        with path.open(encoding="utf-8") as handle:
            return json.load(handle)
    except (FileNotFoundError, json.JSONDecodeError, OSError):
        return {}


def _load_curated_tokens(path: Path | None) -> set[tuple[str, str]]:
    payload = _load_json(path or DEFAULT_SOURCES)
    if not isinstance(payload, dict):
        return set()
    tokens: set[tuple[str, str]] = set()
    for adapter in CURATED_KEYS:
        for entry in payload.get(adapter, []) or []:
            token = entry if isinstance(entry, str) else (entry or {}).get("token")
            normalized = _normalize_token(str(token or ""))
            if normalized and is_valid_token(normalized):
                tokens.add((adapter, normalized))
    return tokens


def _load_discovered(path: Path | None) -> dict[str, list[dict[str, str]]]:
    payload = _load_json(path) if path else {}
    if not isinstance(payload, dict):
        return {}
    discovered: dict[str, list[dict[str, str]]] = {}
    for adapter, entries in payload.items():
        if adapter not in DISCOVERY_ADAPTERS or not isinstance(entries, list):
            continue
        cleaned: list[dict[str, str]] = []
        for entry in entries:
            token = entry if isinstance(entry, str) else (entry or {}).get("token")
            raw = str(token or "").strip()
            if not is_valid_token(raw):
                continue
            normalized = _normalize_token(raw)
            if not normalized:
                continue
            label = str((entry or {}).get("label") or normalized) if isinstance(entry, dict) else normalized
            cleaned.append({"token": normalized, "label": label})
        if cleaned:
            discovered[adapter] = cleaned
    return discovered


def _add_candidate(
    store: dict[tuple[str, str], Candidate],
    adapter: str,
    token: str,
    label: str,
) -> None:
    raw = str(token or "").strip()
    if not is_valid_token(raw):
        return
    normalized = _normalize_token(raw)
    if not normalized or adapter not in DISCOVERY_ADAPTERS:
        return
    key = (adapter, normalized)
    resolved_label = (label or "").strip() or normalized
    existing = store.get(key)
    if existing is None or (
        existing.label == existing.token and resolved_label.lower() != normalized
    ):
        store[key] = Candidate(adapter, normalized, resolved_label[:250])


async def _get_json(
    client: HttpClient,
    url: str,
    *,
    params: dict[str, Any] | None = None,
) -> Any:
    result = await client.get(url, params=params)
    return result.json()


async def _gather_yc(client: HttpClient, yc_limit: int) -> list[Candidate]:
    payload = await _get_json(client, YC_HIRING_URL)
    companies = select_companies(payload, max_companies=yc_limit)
    candidates: list[Candidate] = []
    for company in companies:
        slug = _normalize_token(str(company.get("slug") or ""))
        if not slug:
            continue
        label = str(company.get("name") or slug)
        for adapter in YC_PROBE_ADAPTERS:
            candidates.append(Candidate(adapter, slug, label))
    return candidates


MAX_HN_COMMENT_PAGES = 4


async def _fetch_hn_comment_hits(
    client: HttpClient,
    story_id: str,
    *,
    page: int,
) -> tuple[list[dict[str, Any]], int]:
    payload = await _get_json(
        client,
        HN_COMMENTS_URL,
        params={"tags": f"comment,story_{story_id}", "hitsPerPage": 250, "page": page},
    )
    hits = payload.get("hits") if isinstance(payload, dict) else None
    raw_nb = payload.get("nbPages") if isinstance(payload, dict) else None
    nb_pages = raw_nb if isinstance(raw_nb, int) and raw_nb > 1 else 1
    return [hit for hit in (hits or []) if isinstance(hit, dict)], nb_pages


async def _gather_hn(client: HttpClient) -> list[Candidate]:
    stories = await _get_json(
        client,
        HN_STORIES_URL,
        params={"tags": "author_whoishiring,story", "hitsPerPage": 5},
    )
    hits = stories.get("hits") if isinstance(stories, dict) else None
    if not hits:
        return []
    story_id = hits[0].get("objectID")
    if story_id is None:
        return []
    comment_hits, nb_pages = await _fetch_hn_comment_hits(client, story_id, page=1)
    for page in range(2, min(nb_pages, MAX_HN_COMMENT_PAGES) + 1):
        page_hits, _ = await _fetch_hn_comment_hits(client, story_id, page=page)
        if not page_hits:
            break
        comment_hits.extend(page_hits)
    candidates: list[Candidate] = []
    for hit in comment_hits:
        if not isinstance(hit, dict):
            continue
        parent = hit.get("parent_id")
        if parent is not None and str(parent) != str(story_id):
            continue
        text = hit.get("comment_text") or ""
        for adapter, token in extract_ats_tokens_from_text(text):
            candidates.append(Candidate(adapter, token, token))
    return candidates


async def _gather_simplify(client: HttpClient) -> list[Candidate]:
    candidates: list[Candidate] = []
    for url in SIMPLIFY_FEEDS:
        payload = await _get_json(client, url)
        if isinstance(payload, dict):
            listings = payload.get("listings") or payload.get("jobs") or []
        elif isinstance(payload, list):
            listings = payload
        else:
            listings = []
        for item in listings or []:
            if not isinstance(item, dict):
                continue
            if item.get("active") is not True:
                continue
            if item.get("is_visible", True) is False:
                continue
            listing_url = str(item.get("url") or "")
            if not listing_url:
                continue
            label = str(item.get("company_name") or "").strip()
            for adapter, token in extract_ats_tokens_from_text(listing_url):
                candidates.append(Candidate(adapter, token, label or token))
    return candidates


async def _verify_candidate(
    client: HttpClient, candidate: Candidate
) -> tuple[Candidate | None, bool]:
    """Verify a candidate board.

    Returns ``(candidate_or_None, transient)`` where ``transient`` marks
    failures caused by transport errors or retryable HTTP statuses (429/5xx).
    Transient failures must not prune previously verified boards.
    """

    url = BOARD_URLS[candidate.adapter].format(token=quote(candidate.token, safe=""))
    try:
        result = await client.get(url)
    except httpx.HTTPError as exc:
        response = getattr(exc, "response", None)
        status = getattr(response, "status_code", None)
        transient = status is None or status in RETRY_STATUSES
        log.warning(
            "board probe error for %s token %s: %s", candidate.adapter, candidate.token, exc
        )
        return None, transient
    if result.status != 200 or not result.text:
        status = result.status
        transient = status in RETRY_STATUSES or status >= 500
        log.warning(
            "board probe failed for %s token %s: status=%s", candidate.adapter, candidate.token, status
        )
        return None, transient
    try:
        payload = result.json()
    except ValueError:
        log.error("board payload is not JSON for %s token %s", candidate.adapter, candidate.token)
        return None, False
    try:
        jobs = BOARD_PARSERS[candidate.adapter](
            payload, token=candidate.token, label=candidate.label
        )
    except Exception:  # noqa: BLE001 - malformed payloads are pruned
        log.exception(
            "board parser error for %s token %s", candidate.adapter, candidate.token
        )
        return None, False
    if not jobs:
        return None, False
    return candidate, False


async def discover_sources(
    *,
    sources_path: str | Path | None = None,
    discovered_path: str | Path | None = None,
    yc_limit: int = DEFAULT_YC_LIMIT,
    concurrency: int = DEFAULT_CONCURRENCY,
    client: httpx.AsyncClient | None = None,
    force: bool = False,
) -> dict[str, list[dict[str, str]]]:
    """Discover and verify ATS boards, returning a grouped, sorted mapping.

    Previously verified boards are preserved when their probe fails with a
    transient error (transport failure or 429/5xx). If the total verified
    count drops more than 15% below the existing count, the write is aborted
    unless ``force`` is set.
    """

    sources = Path(sources_path) if sources_path else DEFAULT_SOURCES
    discovered_file = Path(discovered_path) if discovered_path else None

    owned_client = client is None
    http = HttpClient(
        concurrency=concurrency,
        timeout=PROBE_TIMEOUT,
        max_retries=0,
        client=client,
    )
    try:
        store: dict[tuple[str, str], Candidate] = {}

        for gather in (
            lambda: _gather_yc(http, yc_limit),
            lambda: _gather_hn(http),
            lambda: _gather_simplify(http),
        ):
            try:
                for candidate in await gather():
                    _add_candidate(store, candidate.adapter, candidate.token, candidate.label)
            except Exception:
                log.exception("source gather failed; skipping source")

        previous = _load_discovered(discovered_file)
        for adapter, entries in previous.items():
            for entry in entries:
                _add_candidate(store, adapter, entry["token"], entry.get("label", ""))

        curated = _load_curated_tokens(sources)
        pending = [
            candidate
            for key, candidate in store.items()
            if key not in curated
        ]

        verified: dict[tuple[str, str], Candidate] = {}
        transient: set[tuple[str, str]] = set()
        results = await asyncio.gather(
            *(_verify_candidate(http, candidate) for candidate in pending)
        )
        for candidate, (result, is_transient) in zip(pending, results, strict=True):
            if result is not None:
                verified[(candidate.adapter, candidate.token)] = result
            elif is_transient:
                transient.add((candidate.adapter, candidate.token))

        # Preserve previously verified boards whose probe only failed transiently.
        for adapter, entries in previous.items():
            for entry in entries:
                key = (adapter, entry["token"])
                if key not in verified and key in transient:
                    verified[key] = Candidate(adapter, entry["token"], entry.get("label") or entry["token"])

        grouped: dict[str, list[dict[str, str]]] = {}
        for candidate in verified.values():
            grouped.setdefault(candidate.adapter, []).append(
                {"token": candidate.token, "label": candidate.label}
            )
        for entries in grouped.values():
            entries.sort(key=lambda entry: entry["token"])
        payload = {adapter: grouped[adapter] for adapter in sorted(grouped)}

        if previous and not force:
            existing_total = sum(len(entries) for entries in previous.values())
            new_total = sum(len(entries) for entries in payload.values())
            if new_total * 100 < existing_total * 85:
                raise DiscoveryAborted(
                    f"verified board count dropped from {existing_total} to {new_total} "
                    f"(more than 15%); use --force to write anyway"
                )
        return payload
    finally:
        if owned_client:
            await http.aclose()


def _write_output(path: Path, payload: dict[str, list[dict[str, str]]]) -> None:
    directory = path.parent
    if directory and not directory.exists():
        directory.mkdir(parents=True, exist_ok=True)
    with path.open("w", encoding="utf-8") as handle:
        json.dump(payload, handle, indent=2, sort_keys=True)
        handle.write("\n")


def parse_args(argv: Sequence[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Discover and verify ATS company boards for Jobot"
    )
    parser.add_argument(
        "--sources-file",
        default=str(DEFAULT_SOURCES),
        help="Path to curated sources.json",
    )
    parser.add_argument(
        "--output",
        help="Path to write discovered_sources.json (default: sibling of sources file)",
    )
    parser.add_argument(
        "--yc-limit",
        type=int,
        default=DEFAULT_YC_LIMIT,
        help="Max YC hiring companies to probe",
    )
    parser.add_argument("--dry-run", action="store_true", help="Print JSON; do not write")
    parser.add_argument(
        "--concurrency",
        type=int,
        default=DEFAULT_CONCURRENCY,
        help="Max concurrent board verifications",
    )
    parser.add_argument(
        "--force",
        action="store_true",
        help="Write even if the verified board count drops more than 15% below the existing count",
    )
    return parser.parse_args(argv)


def main(argv: Sequence[str] | None = None) -> int:
    args = parse_args(argv)
    sources_path = Path(args.sources_file)
    output_path = (
        Path(args.output)
        if args.output
        else sources_path.with_name("discovered_sources.json")
    )
    try:
        payload = asyncio.run(
            discover_sources(
                sources_path=sources_path,
                discovered_path=output_path,
                yc_limit=args.yc_limit,
                concurrency=args.concurrency,
                force=args.force,
            )
        )
    except (OSError, httpx.HTTPError, DiscoveryAborted) as exc:
        print(json.dumps({"status": "error", "error": str(exc)}), file=sys.stderr)
        return 1

    if args.dry_run:
        print(json.dumps(payload, indent=2, sort_keys=True))
        return 0

    _write_output(output_path, payload)
    counts = {adapter: len(entries) for adapter, entries in payload.items()}
    print(
        json.dumps(
            {"status": "ok", "output": str(output_path), "counts": counts},
            sort_keys=True,
        )
    )
    return 0


def cli() -> None:
    raise SystemExit(main())


if __name__ == "__main__":
    raise SystemExit(main())
