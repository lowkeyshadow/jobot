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


def test_sanitize_allowlist_strips_disallowed_attrs_and_tags() -> None:
    raw = (
        '<section id="s" class="c" style="color:red" autofocus>'
        '<div background="https://evil.example/bg.png" ping="https://evil.example/p" '
        'name="n" onclick="alert(1)">'
        '<p cite="javascript:alert(1)" longdesc="https://evil.example/d">Hello</p>'
        '<font color="red">World</font>'
        '<form action="https://evil.example"><input value="x"></form>'
        "</div></section>"
    )
    cleaned = sanitize_html(raw)
    for forbidden in (
        "section",
        "font",
        "form",
        "input",
        "id=",
        "class=",
        "style=",
        "autofocus",
        "background=",
        "ping=",
        "name=",
        "onclick=",
        "cite=",
        "longdesc=",
        "javascript:",
    ):
        assert forbidden not in cleaned.lower(), (forbidden, cleaned)
    assert "<p>Hello</p>" in cleaned
    assert "World" in cleaned


def test_sanitize_anchor_and_img_allowlist() -> None:
    raw = (
        '<a href="https://example.com/job" target="_BLANK" ping="https://t.example" rel="opener">ok</a>'
        '<a href="mailto:hr@example.com" target="_self">mail</a>'
        '<a href="blob:https://evil.example/123">blob</a>'
        '<a href="java\nscript:alert(1)">js</a>'
        '<a href="data:text/html,<script>alert(1)</script>">data</a>'
        '<a href="/relative/path">rel</a>'
        '<img src="https://cdn.example.com/logo.png" srcset="https://evil.example/x.png 2x" '
        'dynsrc="https://evil.example/y" alt="Acme" width="120" height="40" onerror="alert(1)">'
        '<img src="http://insecure.example.com/logo.png" alt="http">'
        '<img src="blob:https://evil.example/img" alt="blob">'
    )
    cleaned = sanitize_html(raw)
    assert 'href="https://example.com/job"' in cleaned
    assert 'target="_blank"' in cleaned
    assert 'rel="noopener noreferrer"' in cleaned
    assert 'target="_self"' not in cleaned.lower()
    assert 'href="mailto:hr@example.com"' in cleaned
    assert "blob:" not in cleaned.lower()
    assert "javascript:" not in cleaned.lower()
    assert "data:" not in cleaned.lower()
    assert 'href="/relative' not in cleaned
    assert "ping=" not in cleaned.lower()
    assert 'src="https://cdn.example.com/logo.png"' in cleaned
    assert 'alt="Acme"' in cleaned
    assert 'width="120"' in cleaned
    assert 'height="40"' in cleaned
    assert "srcset=" not in cleaned.lower()
    assert "dynsrc=" not in cleaned.lower()
    assert "onerror=" not in cleaned.lower()
    assert "http://insecure.example.com" not in cleaned


def test_sanitize_drops_all_dangerous_container_contents() -> None:
    raw = (
        "<p>Keep</p>"
        "<svg><script>alert(1)</script><text>svgtxt</text></svg>"
        "<math><mtext>mathtxt</mtext></math>"
        "<object>objtxt</object>"
        "<embed>embtxt</embed>"
        "<template><p>tmpltxt</p></template>"
        "<title>titletxt</title>"
        "<xmp>xmptxt</xmp>"
        "<plaintext>plaintxt"
    )
    cleaned = sanitize_html(raw)
    assert "<p>Keep</p>" in cleaned
    for token in (
        "svgtxt",
        "mathtxt",
        "objtxt",
        "embtxt",
        "tmpltxt",
        "titletxt",
        "xmptxt",
        "plaintxt",
        "alert",
    ):
        assert token not in cleaned.lower(), (token, cleaned)


def test_sanitize_nested_script_and_style_tags() -> None:
    nested_script = "<script><script>alert(1)</script>alert(2)</script><p>Safe</p>"
    assert sanitize_html(nested_script) == "<p>Safe</p>"

    nested_style = "<style><style>.a{}</style>.b{}</style><p>Safe</p>"
    assert sanitize_html(nested_style) == "<p>Safe</p>"

    double_write = "<scr<script>ipt>alert(1)</script><p>Safe</p>"
    cleaned_dw = sanitize_html(double_write)
    assert "<script" not in cleaned_dw.lower()
    assert "alert(1)" not in cleaned_dw
    assert "<p>Safe</p>" in cleaned_dw

    unclosed = "<div>Safe<script>alert(1)"
    cleaned_unclosed = sanitize_html(unclosed)
    assert "alert(1)" not in cleaned_unclosed
    assert "Safe" in cleaned_unclosed

    js_string_literal = '<script>const s = "<script>"; alert(1);</script><p>Safe</p>'
    assert sanitize_html(js_string_literal) == "<p>Safe</p>"


def test_strip_to_text_preserve_newlines() -> None:
    raw = "<p>Line 1<br>Line 2</p><div>  Line   3  </div><script>bad()</script><p>Line 4</p>"
    assert strip_to_text(raw) == "Line 1 Line 2 Line 3 Line 4"
    preserved = strip_to_text(raw, preserve_newlines=True)
    assert preserved == "Line 1\nLine 2\nLine 3\nLine 4"
    assert strip_to_text("Alpha   beta\n\n\n\nGamma", preserve_newlines=True) == "Alpha beta\n\nGamma"

