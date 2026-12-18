"""Quality gate regression tests for classification, geo scope, dedupe, and telemetry."""

from __future__ import annotations

import json

from jobot_scraper import taxonomy
from jobot_scraper.dedupe import dedupe_jobs
from jobot_scraper.main import build_run_telemetry_notes
from jobot_scraper.models import NormalizedJob, compute_canonical_key


def _analyze(title: str, location: str = "", description: str = "") -> taxonomy.TaxonomyResult:
    return taxonomy.analyze(title=title, location=location, description=description)


def test_associate_general_counsel_is_other_and_senior() -> None:
    result = _analyze("Associate General Counsel")
    assert result.role_category == "other"
    assert result.functional_area == "legal"
    assert result.experience_level == "senior"


def test_influencer_marketing_is_other() -> None:
    result = _analyze("Influencer Marketing")
    assert result.role_category == "other"
    assert result.functional_area == "marketing"


def test_product_designer_is_product_with_design_area() -> None:
    result = _analyze("Product Designer")
    assert result.role_category == "product"
    assert result.functional_area == "design"


def test_ui_ux_brand_graphic_designer_is_other_with_design_area() -> None:
    for title in ("UI/UX Designer", "Brand Designer", "Graphic Designer"):
        result = _analyze(title)
        assert result.role_category == "other"
        assert result.functional_area == "design"


def test_software_engineer_intern_is_swe_and_internship() -> None:
    result = _analyze("Software Engineer Intern")
    assert result.role_category == "swe"
    assert result.experience_level == "internship"


def test_remote_office_assistant_is_other() -> None:
    result = _analyze("Remote Office Assistant")
    assert result.role_category == "other"
    assert result.functional_area == "support"


def test_global_collections_analyst_intern_is_other_and_internship() -> None:
    result = _analyze("Global Collections Analyst Intern")
    assert result.role_category == "other"
    assert result.experience_level == "internship"


def test_senior_software_engineer_is_senior() -> None:
    result = _analyze("Senior Software Engineer")
    assert result.experience_level == "senior"


def test_junior_backend_engineer_is_backend_and_entry() -> None:
    result = _analyze("Junior Backend Engineer")
    assert result.role_category == "backend"
    assert result.experience_level == "entry"


def test_marketing_intern_is_other_and_internship() -> None:
    result = _analyze("Marketing Intern")
    assert result.role_category == "other"
    assert result.experience_level == "internship"


def test_remote_us_only_developer() -> None:
    result = _analyze("Backend Developer", location="Remote - US")
    assert result.region == "us"
    assert result.geo_scope == "remote_us_only"


def test_worldwide_remote_developer() -> None:
    result = _analyze(
        "Backend Developer",
        location="Remote - Worldwide",
        description="Work from anywhere worldwide.",
    )
    assert result.region == "global"
    assert result.geo_scope == "remote_worldwide"


def test_bare_remote_without_worldwide_is_remote_unknown() -> None:
    result = _analyze(
        "Backend Developer",
        location="Remote",
        description="Build APIs and backend services.",
    )
    assert result.region == "global"
    assert result.geo_scope == "remote_unknown"


def test_unclassified_job_is_unspecified_with_remote_unknown_geo() -> None:
    result = _analyze("Some Job")
    assert result.experience_level == "unspecified"
    assert result.geo_scope == "remote_unknown"


def test_english_verb_go_is_not_a_tag() -> None:
    tags = taxonomy.extract_tags("go to market and go beyond")
    assert "go" not in tags


def test_capitalized_go_in_technical_contexts_is_a_tag() -> None:
    assert "go" in taxonomy.extract_tags("Modern C++ and C# services with .NET and Go.")
    assert "go" in taxonomy.extract_tags("Requires: Go")
    assert "go" in taxonomy.extract_tags("Go developer")


def test_canonical_key_dedupes_case_and_location_suffix_variants() -> None:
    first = compute_canonical_key(
        company="Acme", title="Backend Engineer (Remote)", location="Remote", work_mode="remote", region="global"
    )
    second = compute_canonical_key(
        company="ACME", title="backend engineer", location="Remote", work_mode="remote", region="global"
    )
    third = compute_canonical_key(
        company="Acme", title="Backend Engineer - US", location="Remote", work_mode="remote", region="global"
    )
    fourth = compute_canonical_key(
        company="Acme", title="Backend Engineer | India", location="Remote", work_mode="remote", region="global"
    )
    assert first == second
    assert first == third
    assert first == fourth


def _build_job(slug: str, title: str = "Backend Engineer") -> NormalizedJob:
    return NormalizedJob.build(
        source="greenhouse",
        title=title,
        company="Acme",
        apply_url=f"https://example.com/{slug}",
        location="Remote",
    )


def test_dedupe_tracks_duplicate_count() -> None:
    first = _build_job("1")
    second = _build_job("2", title="Backend Engineer")
    result = dedupe_jobs([first, second])
    assert len(result) == 1
    assert result.duplicate_count == 1


def test_run_telemetry_notes_include_failure_details() -> None:
    statuses = [
        {"key": "greenhouse:1", "status": "ok", "count": 2},
        {"key": "yc:2", "status": "not_modified"},
        {"key": "wwr:1", "status": "error", "error": "boom"},
    ]
    notes = build_run_telemetry_notes(statuses, 3)
    data = json.loads(notes)
    assert data["successful_sources"] == 1
    assert data["not_modified_sources"] == 1
    assert data["failed_sources"] == 1
    assert data["total_sources"] == 3
    assert data["duplicate_count"] == 3
    assert data["failed_source_details"] == [
        {"key": "wwr:1", "adapter": "wwr", "error": "boom"}
    ]


def test_intelligence_json_contains_new_keys() -> None:
    job = _build_job("1")
    data = json.loads(job.intelligence_json)
    assert data["functionalArea"]
    assert 0.0 <= data["roleConfidence"] <= 1.0
    assert data["roleSource"] in {"title", "required_skills", "tags", "non_tech", "fallback"}
    assert data["geoScope"]
    assert isinstance(data["eligibleCountries"], list)
    assert 0.0 <= data["geoConfidence"] <= 1.0
    assert "expConfidence" in data
    assert data["expSource"] in {"title", "description", "unspecified"}
