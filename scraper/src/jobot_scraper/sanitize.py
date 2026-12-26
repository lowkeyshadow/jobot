"""Strict allow-list HTML sanitization and plain-text snippet helpers."""

from __future__ import annotations

import html
import re
from html.parser import HTMLParser
from urllib.parse import urlsplit

ALLOWED_TAGS: frozenset[str] = frozenset(
    {
        "p",
        "br",
        "div",
        "span",
        "ul",
        "ol",
        "li",
        "h1",
        "h2",
        "h3",
        "h4",
        "h5",
        "h6",
        "strong",
        "b",
        "em",
        "i",
        "u",
        "s",
        "code",
        "pre",
        "blockquote",
        "a",
        "hr",
        "table",
        "thead",
        "tbody",
        "tr",
        "th",
        "td",
        "img",
    }
)

VOID_TAGS: frozenset[str] = frozenset({"br", "hr", "img"})

DROP_CONTENT_TAGS: frozenset[str] = frozenset(
    {
        "script",
        "style",
        "iframe",
        "svg",
        "math",
        "object",
        "embed",
        "template",
        "title",
        "xmp",
        "plaintext",
        "noscript",
        "textarea",
        "noembed",
        "noframes",
    }
)

_BLOCK_TEXT_TAGS: frozenset[str] = frozenset(
    {
        "p",
        "br",
        "div",
        "ul",
        "ol",
        "li",
        "h1",
        "h2",
        "h3",
        "h4",
        "h5",
        "h6",
        "pre",
        "blockquote",
        "hr",
        "table",
        "thead",
        "tbody",
        "tr",
    }
)

_ALLOWED_A_SCHEMES: frozenset[str] = frozenset({"http", "https", "mailto"})
_CONTROL_RE = re.compile(r"[\x00-\x1f\x7f]")
_WHITESPACE_RE = re.compile(r"\s+")
_H_SPACE_RE = re.compile(r"[ \t\r\f\v]+")
_MULTI_NEWLINE_RE = re.compile(r"\n{3,}")
_IMG_DIM_RE = re.compile(r"^\d{1,5}(?:px|%)?$", re.IGNORECASE)
_RAW_SCRIPT_STYLE_TAG_RE = re.compile(
    r"<(/?)(script|style)(?=[\s/>]|$)(?:[^>\"']|\"[^\"]*\"|'[^']*')*>",
    re.IGNORECASE,
)


def _looks_escaped(raw: str) -> bool:
    return "&lt;" in raw and "<" not in raw


def _sanitize_url(value: str, allowed_schemes: frozenset[str]) -> str | None:
    cleaned = _CONTROL_RE.sub("", value).strip()
    if not cleaned:
        return None
    try:
        parts = urlsplit(cleaned)
    except ValueError:
        return None
    scheme = parts.scheme.lower()
    if scheme not in allowed_schemes:
        return None
    if scheme in {"http", "https"} and not parts.netloc:
        return None
    return cleaned


def _clean_anchor_attrs(attrs: list[tuple[str, str | None]]) -> list[tuple[str, str]]:
    href: str | None = None
    open_blank = False
    for raw_name, raw_value in attrs:
        name = raw_name.lower()
        value = raw_value or ""
        if name == "href" and href is None:
            href = _sanitize_url(value, _ALLOWED_A_SCHEMES)
        elif name == "target" and value.strip().lower() == "_blank":
            open_blank = True
    cleaned: list[tuple[str, str]] = []
    if href is not None:
        cleaned.append(("href", href))
    if open_blank:
        cleaned.append(("target", "_blank"))
        cleaned.append(("rel", "noopener noreferrer"))
    return cleaned


def _clean_img_attrs(attrs: list[tuple[str, str | None]]) -> list[tuple[str, str]]:
    seen: dict[str, str] = {}
    for raw_name, raw_value in attrs:
        name = raw_name.lower()
        if name in seen or raw_value is None:
            continue
        if name == "src":
            safe_src = _sanitize_url(raw_value, frozenset({"https"}))
            if safe_src is not None:
                seen["src"] = safe_src
        elif name == "alt":
            seen["alt"] = raw_value
        elif name in {"width", "height"}:
            dim = raw_value.strip()
            if _IMG_DIM_RE.match(dim):
                seen[name] = dim
    order = ("src", "alt", "width", "height")
    return [(key, seen[key]) for key in order if key in seen]


def _format_attrs(attrs: list[tuple[str, str]]) -> str:
    if not attrs:
        return ""
    return "".join(f' {name}="{html.escape(value, quote=True)}"' for name, value in attrs)


def _strip_nested_script_style(text: str) -> str:
    """Drop balanced nested ``<script>``/``<style>`` blocks safely.

    Python's ``HTMLParser`` exits CDATA mode on the very first closing tag,
    which lets payloads like ``<script><script>x</script>y</script>`` leak
    ``y``. This pass tracks nesting depth using a closing-tag lookahead so
    balanced nested blocks are completely dropped while a lone ``"<script>"``
    inside JS code does not swallow the rest of the document.
    """

    matches = list(_RAW_SCRIPT_STYLE_TAG_RE.finditer(text))
    if not matches:
        return text

    remaining_closes: dict[str, int] = {"script": 0, "style": 0}
    for match in matches:
        if match.group(1) == "/":
            remaining_closes[match.group(2).lower()] += 1

    out: list[str] = []
    cursor = 0
    stack: list[str] = []
    block_start = 0

    for match in matches:
        is_close = match.group(1) == "/"
        tag = match.group(2).lower()
        if not is_close:
            if not stack:
                out.append(text[cursor : match.start()])
                block_start = match.start()
                stack.append(tag)
            elif tag == stack[-1]:
                # Only treat as a nested opening tag when enough closing tags
                # remain to balance it (guards against string literals in JS).
                open_same = sum(1 for item in stack if item == tag)
                if remaining_closes[tag] > open_same:
                    stack.append(tag)
        else:
            remaining_closes[tag] -= 1
            if stack and tag == stack[-1]:
                stack.pop()
                if not stack:
                    # Prevent double-write payloads like '<scr<script>ipt>' from
                    # fusing into '<script>' or swallowing the next tag.
                    if text.rfind("<", cursor, block_start) > text.rfind(">", cursor, block_start):
                        next_pos = match.end()
                        out.append(">" if next_pos < len(text) and text[next_pos] == "<" else " ")
                    cursor = match.end()

    if not stack:
        out.append(text[cursor:])
    return "".join(out)


def _collapse_plain_text(parts: list[str], *, preserve_newlines: bool) -> str:
    joined = "".join(parts)
    if not preserve_newlines:
        return _WHITESPACE_RE.sub(" ", joined).strip()
    lines = [_H_SPACE_RE.sub(" ", line).strip() for line in joined.splitlines()]
    normalized = "\n".join(lines)
    normalized = _MULTI_NEWLINE_RE.sub("\n\n", normalized)
    return normalized.strip()


class _AllowListHTMLSanitizer(HTMLParser):
    def __init__(self, *, preserve_newlines: bool = False) -> None:
        super().__init__(convert_charrefs=True)
        self._preserve_newlines = preserve_newlines
        self._drop_stack: list[str] = []
        self._open_tags: list[str] = []
        self.html_parts: list[str] = []
        self.text_parts: list[str] = []

    def _emit_text_break(self) -> None:
        if self._preserve_newlines:
            if self.text_parts and self.text_parts[-1] != "\n":
                self.text_parts.append("\n")
        else:
            self.text_parts.append(" ")

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        name = tag.lower()
        if self._drop_stack:
            if name in DROP_CONTENT_TAGS:
                self._drop_stack.append(name)
            return
        if name in DROP_CONTENT_TAGS:
            self._drop_stack.append(name)
            return
        if name not in ALLOWED_TAGS:
            if name in _BLOCK_TEXT_TAGS:
                self._emit_text_break()
            return
        if name in _BLOCK_TEXT_TAGS:
            self._emit_text_break()
        if name == "a":
            safe_attrs = _clean_anchor_attrs(attrs)
        elif name == "img":
            safe_attrs = _clean_img_attrs(attrs)
        else:
            safe_attrs = []
        self.html_parts.append(f"<{name}{_format_attrs(safe_attrs)}>")
        if name not in VOID_TAGS:
            self._open_tags.append(name)

    def handle_startendtag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        name = tag.lower()
        if self._drop_stack or name in DROP_CONTENT_TAGS:
            return
        if name not in ALLOWED_TAGS:
            if name in _BLOCK_TEXT_TAGS:
                self._emit_text_break()
            return
        if name in _BLOCK_TEXT_TAGS:
            self._emit_text_break()
        if name == "a":
            safe_attrs = _clean_anchor_attrs(attrs)
        elif name == "img":
            safe_attrs = _clean_img_attrs(attrs)
        else:
            safe_attrs = []
        if name in VOID_TAGS:
            self.html_parts.append(f"<{name}{_format_attrs(safe_attrs)}>")
        else:
            self.html_parts.append(f"<{name}{_format_attrs(safe_attrs)}></{name}>")

    def handle_endtag(self, tag: str) -> None:
        name = tag.lower()
        if self._drop_stack:
            if name in self._drop_stack:
                while self._drop_stack:
                    popped = self._drop_stack.pop()
                    if popped == name:
                        break
            return
        if name not in ALLOWED_TAGS or name in VOID_TAGS:
            if name in _BLOCK_TEXT_TAGS:
                self._emit_text_break()
            return
        if name not in self._open_tags:
            return
        while self._open_tags:
            open_name = self._open_tags.pop()
            self.html_parts.append(f"</{open_name}>")
            if open_name in _BLOCK_TEXT_TAGS:
                self._emit_text_break()
            if open_name == name:
                break

    def handle_data(self, data: str) -> None:
        if self._drop_stack or not data:
            return
        self.html_parts.append(html.escape(data, quote=False))
        self.text_parts.append(data)

    def handle_comment(self, data: str) -> None:
        return

    def handle_decl(self, decl: str) -> None:
        return

    def handle_pi(self, data: str) -> None:
        return

    def unknown_decl(self, data: str) -> None:
        return

    def finalize(self) -> tuple[str, str]:
        while self._open_tags:
            open_name = self._open_tags.pop()
            self.html_parts.append(f"</{open_name}>")
        cleaned_html = "".join(self.html_parts).strip()
        plain_text = _collapse_plain_text(
            self.text_parts, preserve_newlines=self._preserve_newlines
        )
        return cleaned_html, plain_text


def _parse_and_sanitize(raw: str, *, preserve_newlines: bool = False) -> tuple[str, str]:
    preprocessed = _strip_nested_script_style(raw)
    parser = _AllowListHTMLSanitizer(preserve_newlines=preserve_newlines)
    parser.feed(preprocessed)
    parser.close()
    return parser.finalize()


def sanitize_html(raw: str | None) -> str:
    """Sanitize HTML using a strict allow-list of safe tags and attributes."""

    if not raw:
        return ""
    text = html.unescape(raw) if _looks_escaped(raw) else raw
    if "<" not in text:
        return text.strip()
    cleaned_html, _ = _parse_and_sanitize(text)
    return cleaned_html


def strip_to_text(raw: str | None, preserve_newlines: bool = False) -> str:
    """Convert HTML (or plain text) into plain text, optionally preserving line breaks."""

    if not raw:
        return ""
    text = html.unescape(raw) if _looks_escaped(raw) else raw
    if "<" not in text:
        return _collapse_plain_text([text], preserve_newlines=preserve_newlines)
    _, plain_text = _parse_and_sanitize(text, preserve_newlines=preserve_newlines)
    return plain_text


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
    cleaned, plain = _parse_and_sanitize(text)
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
