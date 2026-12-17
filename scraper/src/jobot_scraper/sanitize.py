"""HTML sanitization and plain-text snippet helpers."""

from __future__ import annotations

import html
import re
import warnings

from bs4 import BeautifulSoup, Comment, MarkupResemblesLocatorWarning

BLOCKED_TAGS = (
    "script",
    "style",
    "iframe",
    "object",
    "embed",
    "form",
    "input",
    "button",
    "textarea",
    "select",
    "noscript",
    "template",
    "svg",
    "math",
    "link",
    "meta",
    "base",
)

URL_ATTRS = ("href", "src", "action", "formaction", "poster", "xlink:href")
DANGEROUS_SCHEMES = ("javascript:", "vbscript:", "data:", "file:")
_CONTROL_RE = re.compile(r"[\x00-\x1f\x7f]")
_WHITESPACE_RE = re.compile(r"\s+")


def _looks_escaped(raw: str) -> bool:
    return "&lt;" in raw and "<" not in raw


def _is_dangerous_url(value: str) -> bool:
    cleaned = _CONTROL_RE.sub("", value).strip().lower()
    return cleaned.startswith(DANGEROUS_SCHEMES)


def _clean_attributes(tag) -> None:
    for name in list(tag.attrs):
        lowered = name.lower()
        value = tag.attrs.get(name)
        if lowered.startswith("on") or lowered in {"style", "srcdoc"} or lowered in URL_ATTRS and isinstance(value, str) and _is_dangerous_url(value):
            del tag.attrs[name]
    if tag.name == "a" and tag.attrs.get("target") == "_blank":
        tag.attrs["rel"] = "noopener noreferrer"


def _parse_html(text: str) -> BeautifulSoup:
    with warnings.catch_warnings():
        warnings.simplefilter("ignore", MarkupResemblesLocatorWarning)
        return BeautifulSoup(text, "html.parser")


def sanitize_html(raw: str | None) -> str:
    """Strip scripts, styles, iframes, event handlers, and unsafe URLs."""

    if not raw:
        return ""
    text = html.unescape(raw) if _looks_escaped(raw) else raw
    if "<" not in text:
        return text.strip()
    soup = _parse_html(text)
    for tag in soup.find_all(BLOCKED_TAGS):
        tag.decompose()
    for comment in soup.find_all(string=lambda node: isinstance(node, Comment)):
        comment.extract()
    for tag in soup.find_all(True):
        _clean_attributes(tag)
    return str(soup).strip()


def strip_to_text(raw: str | None) -> str:
    """Convert HTML (or plain text) into a single collapsed text line."""

    if not raw:
        return ""
    text = html.unescape(raw) if _looks_escaped(raw) else raw
    if "<" not in text:
        return _WHITESPACE_RE.sub(" ", text).strip()
    soup = _parse_html(text)
    for tag in soup.find_all(BLOCKED_TAGS):
        tag.decompose()
    for comment in soup.find_all(string=lambda node: isinstance(node, Comment)):
        comment.extract()
    return _WHITESPACE_RE.sub(" ", soup.get_text(separator=" ")).strip()


def sanitize_html_snippet_and_text(
    raw: str | None, max_chars: int = 360
) -> tuple[str, str, str]:
    """Parse once to return sanitized HTML, a capped snippet, and the full plain text."""

    if not raw:
        return "", "", ""
    text = html.unescape(raw) if _looks_escaped(raw) else raw
    if "<" not in text:
        cleaned = text.strip()
        return cleaned, truncate_text(cleaned, max_chars), cleaned
    soup = _parse_html(text)
    for tag in soup.find_all(BLOCKED_TAGS):
        tag.decompose()
    for comment in soup.find_all(string=lambda node: isinstance(node, Comment)):
        comment.extract()
    for tag in soup.find_all(True):
        _clean_attributes(tag)
    cleaned = str(soup).strip()
    plain = _WHITESPACE_RE.sub(" ", soup.get_text(separator=" ")).strip()
    return cleaned, truncate_text(plain, max_chars), plain


def sanitize_html_and_snippet(
    raw: str | None, *, max_chars: int = 360
) -> tuple[str, str]:
    """Parse once to return both sanitized HTML and a plain-text snippet."""

    cleaned, snippet, _plain_text = sanitize_html_snippet_and_text(raw, max_chars=max_chars)
    return cleaned, snippet


def truncate_text(text: str, max_chars: int = 360) -> str:
    """Trim text to ``max_chars`` at a word boundary, ellipsis included."""

    cleaned = _WHITESPACE_RE.sub(" ", text or "").strip()
    if max_chars <= 0:
        return ""
    if len(cleaned) <= max_chars:
        return cleaned
    if max_chars == 1:
        return "…"
    window = cleaned[: max_chars - 1]
    cut = window.rsplit(" ", 1)[0] if " " in window else window
    cut = cut.rstrip(" ,.;:-")
    return f"{cut}…"


def plain_snippet(raw: str | None, max_chars: int = 360) -> str:
    """Produce a clean plain-text excerpt capped at ``max_chars`` characters."""

    return truncate_text(strip_to_text(raw), max_chars)
