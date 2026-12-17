"""HTML sanitization and snippet tests."""

from __future__ import annotations

import warnings

from bs4 import MarkupResemblesLocatorWarning

from jobot_scraper.sanitize import (
    plain_snippet,
    sanitize_html,
    sanitize_html_and_snippet,
    sanitize_html_snippet_and_text,
    strip_to_text,
    truncate_text,
)


def test_sanitize_removes_script_and_style_content() -> None:
    raw = "<div>Hello<script>alert('x')</script><style>.a{}</style>World</div>"
    cleaned = sanitize_html(raw)
    assert "script" not in cleaned.lower()
    assert "alert" not in cleaned
    assert ".a" not in cleaned
    assert "Hello" in cleaned and "World" in cleaned


def test_sanitize_strips_iframe_and_event_handlers() -> None:
    raw = (
        '<p onclick="steal()">Safe</p>'
        '<iframe src="https://evil.example"></iframe>'
        '<a href="javascript:alert(1)" onmouseover="x()">link</a>'
    )
    cleaned = sanitize_html(raw)
    assert "onclick" not in cleaned
    assert "onmouseover" not in cleaned
    assert "iframe" not in cleaned
    assert "javascript:" not in cleaned
    assert "Safe" in cleaned


def test_sanitize_decodes_escaped_html() -> None:
    cleaned = sanitize_html("&lt;p&gt;Python &amp; Go&lt;/p&gt;")
    assert "<p>" in cleaned
    assert "Python &amp; Go" in cleaned


def test_strip_to_text_collapses_whitespace() -> None:
    text = strip_to_text("<p>Hello\n\n   world</p><p>again</p>")
    assert text == "Hello world again"


def test_plain_snippet_is_capped_at_360_chars() -> None:
    raw = "<p>" + ("word " * 200) + "</p>"
    snippet = plain_snippet(raw, 360)
    assert len(snippet) <= 360
    assert snippet.endswith("…")


def test_truncate_prefers_word_boundary() -> None:
    assert truncate_text("alpha beta gamma", 12) == "alpha beta…"
    assert truncate_text("short", 12) == "short"


def test_sanitize_blank_input() -> None:
    assert sanitize_html(None) == ""
    assert sanitize_html("") == ""
    assert strip_to_text(None) == ""


def test_no_markup_locator_warning_for_urls_or_plain_text() -> None:
    with warnings.catch_warnings(record=True) as caught:
        warnings.simplefilter("always")
        sanitize_html("https://example.com/jobs/backend-engineer")
        strip_to_text("https://example.com/jobs/backend-engineer")
        sanitize_html("Plain text description without tags")
        strip_to_text("Plain text description without tags")
    locator_warnings = [
        warning
        for warning in caught
        if issubclass(warning.category, MarkupResemblesLocatorWarning)
    ]
    assert locator_warnings == []


def test_sanitize_html_and_snippet_returns_cleaned_and_capped_snippet() -> None:
    raw = "<script>bad()</script><p>" + ("Python and AWS " * 60) + "</p>"
    cleaned, snippet = sanitize_html_and_snippet(raw, max_chars=360)
    assert "script" not in cleaned.lower()
    assert "Python and AWS" in snippet
    assert len(snippet) <= 360
    assert snippet.endswith("…")


def test_sanitize_html_and_snippet_fast_paths_plain_text() -> None:
    cleaned, snippet = sanitize_html_and_snippet("https://example.com/jobs/1")
    assert cleaned == "https://example.com/jobs/1"
    assert snippet == "https://example.com/jobs/1"


def test_sanitize_html_snippet_and_text_returns_cleaned_snippet_and_plain() -> None:
    raw = "<script>bad()</script><p>Python and AWS</p>"
    cleaned, snippet, plain = sanitize_html_snippet_and_text(raw)
    assert "script" not in cleaned.lower()
    assert "Python and AWS" in snippet
    assert plain == "Python and AWS"
    assert snippet == plain


def test_sanitize_html_snippet_and_text_fast_path_plain_text() -> None:
    cleaned, snippet, plain = sanitize_html_snippet_and_text("hello world")
    assert (cleaned, snippet, plain) == ("hello world", "hello world", "hello world")
