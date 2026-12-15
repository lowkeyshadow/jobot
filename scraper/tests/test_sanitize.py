"""HTML sanitization and snippet tests."""

from __future__ import annotations

from jobot_scraper.sanitize import plain_snippet, sanitize_html, strip_to_text, truncate_text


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
