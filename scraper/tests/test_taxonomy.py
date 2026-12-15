"""Taxonomy extraction tests."""

from __future__ import annotations

from jobot_scraper.taxonomy import (
    analyze,
    detect_region,
    detect_role_category,
    detect_work_mode,
    extract_tags,
    parse_salary,
)


def test_extract_tags_normalizes_aliases() -> None:
    tags = extract_tags("We use React, Postgres, Node.js, Kubernetes and Python.")
    assert {"react", "postgresql", "nodejs", "kubernetes", "python"} <= set(tags)


def test_extract_tags_handles_special_languages() -> None:
    tags = extract_tags("Modern C++ and C# services with .NET and Go.")
    assert {"cpp", "csharp", "dotnet", "go"} <= set(tags)


def test_detect_work_mode() -> None:
    assert detect_work_mode("Hybrid role, 2 days in-office") == "hybrid"
    assert detect_work_mode("Fully remote, work from home") == "remote"
    assert detect_work_mode("On-site in Berlin") == "onsite"
    assert detect_work_mode("Berlin office") == "unknown"


def test_detect_region() -> None:
    assert detect_region("Bengaluru, India") == "india"
    assert detect_region("Remote - US") == "us"
    assert detect_region("Berlin, Germany") == "eu"
    assert detect_region("Singapore") == "apac"
    assert detect_region("São Paulo, Brazil") == "latam"
    assert detect_region("Remote") == "global"
    assert detect_region("") == "global"
    assert detect_region("Mars Base") == "other"


def test_detect_role_category_from_title_and_tags() -> None:
    assert detect_role_category("Full Stack Engineer", []) == "fullstack"
    assert detect_role_category("Data Engineer", []) == "data"
    assert detect_role_category("Site Reliability Engineer", []) == "devops"
    assert detect_role_category("Machine Learning Engineer", []) == "ai_ml"
    assert detect_role_category("Security Analyst", []) == "security"
    assert detect_role_category("Product Manager", []) == "product"
    assert detect_role_category("Software Engineer", ["react", "python"]) == "fullstack"
    assert detect_role_category("Software Engineer", ["python"]) == "backend"
    assert detect_role_category("Software Engineer", ["react"]) == "frontend"


def test_parse_salary_range_with_symbols_and_k() -> None:
    assert parse_salary("Compensation: $120k - $160k per year") == (120000, 160000, "USD")
    assert parse_salary("Salary €90k–110k") == (90000, 110000, "EUR")
    assert parse_salary("USD 100,000 to 140,000") == (100000, 140000, "USD")


def test_parse_salary_single_and_hourly() -> None:
    assert parse_salary("Base salary: $150,000 USD") == (150000, 150000, "USD")
    assert parse_salary("$60 per hour") == (124800, 124800, "USD")
    assert parse_salary("No numbers here") == (None, None, None)
    assert parse_salary("We raised $120M to $150M Series D") == (None, None, None)


def test_analyze_combines_outputs() -> None:
    result = analyze(
        title="Senior Backend Engineer",
        location="Remote - India",
        description="Python, AWS, Postgres. Salary $80k - $110k.",
    )
    assert result.work_mode == "remote"
    assert result.region == "india"
    assert result.role_category == "backend"
    assert "python" in result.tags and "aws" in result.tags
    assert (result.salary_min, result.salary_max, result.salary_currency) == (
        80000,
        110000,
        "USD",
    )
