"""Phase 1 scraper intelligence tests."""

from __future__ import annotations

import json

from jobot_scraper import taxonomy
from jobot_scraper.adapters.base import FetchResult
from jobot_scraper.dedupe import dedupe_jobs
from jobot_scraper.main import collect_jobs
from jobot_scraper.models import NormalizedJob

NEW_INDIA_CITIES = (
    "Dehradun",
    "Rishikesh",
    "Roorkee",
    "Haridwar",
    "Haldwani",
    "Uttarakhand",
    "Mohali",
    "Trichy",
    "Warangal",
    "Manipal",
    "Pilani",
    "Vellore",
    "Guwahati",
    "Bhubaneswar",
    "Surat",
    "Nagpur",
    "Lucknow",
    "Patna",
    "Bhopal",
    "Mysuru",
    "Mangalore",
    "Himachal Pradesh",
    "Kerala",
    "Gujarat",
    "Rajasthan",
    "Punjab",
    "Andhra Pradesh",
)


def test_new_india_locations_are_detected() -> None:
    for city in NEW_INDIA_CITIES:
        assert taxonomy.detect_region(city) == "india", city
    assert taxonomy.detect_region("Remote - India") == "india"


def test_analyze_region_uses_new_india_locations() -> None:
    result = taxonomy.analyze(
        title="Backend Engineer",
        location="Remote - Dehradun",
        description="Python developer in Dehradun.",
    )
    assert result.region == "india"


def test_years_min_max_from_range() -> None:
    result = taxonomy.analyze(
        title="Backend Engineer",
        description="We need 2-5 years of experience with Python.",
    )
    assert (result.years_min, result.years_max) == (2, 5)


def test_years_single_and_plus() -> None:
    result = taxonomy.analyze(
        title="Backend Engineer",
        description="Requires 3 years of experience.",
    )
    assert (result.years_min, result.years_max) == (3, 3)
    result = taxonomy.analyze(
        title="Backend Engineer",
        description="3+ years of experience required.",
    )
    assert (result.years_min, result.years_max) == (3, None)


def test_years_ignores_company_age_noise() -> None:
    result = taxonomy.analyze(
        title="Backend Engineer",
        description=(
            "Founded 10 years ago. Looking for someone with 2-5 years of experience."
        ),
    )
    assert (result.years_min, result.years_max) == (2, 5)


def test_experience_tiers_split_fresher_entry_and_internship() -> None:
    assert taxonomy.detect_experience_level("Software Engineer Intern") == "internship"
    assert taxonomy.detect_experience_level("Fresher Software Engineer") == "fresher"
    assert taxonomy.detect_experience_level("New Grad Software Engineer") == "fresher"
    assert (
        taxonomy.detect_experience_level("Software Engineer", "0 years of experience")
        == "fresher"
    )
    assert (
        taxonomy.detect_experience_level(
            "Software Engineer", "No prior experience required"
        )
        == "fresher"
    )
    assert (
        taxonomy.detect_experience_level(
            "Software Engineer", "0-1 years of experience"
        )
        == "entry"
    )
    assert (
        taxonomy.detect_experience_level("Software Engineer", "1 year of experience")
        == "entry"
    )
    assert taxonomy.detect_experience_level("Junior Software Engineer") == "entry"
    assert taxonomy.detect_experience_level("Entry Level Engineer") == "entry"

    result = taxonomy.analyze(
        title="New Grad Software Engineer",
        description="0 years of experience required.",
    )
    assert result.experience_level == "fresher"


def test_required_and_optional_skills_split_by_section() -> None:
    description = "Required Skills:\nPython, React\n\nPreferred:\nGo developer\n\nBonus:\nDocker"
    result = taxonomy.analyze(
        title="Backend Engineer",
        description=description,
        source="greenhouse",
    )
    assert set(result.required_skills) == {"python", "react"}
    assert set(result.optional_skills) == {"go", "docker"}


def test_required_section_headings_variants() -> None:
    for heading in (
        "Required:",
        "Required Qualifications:",
        "Qualifications:",
        "Must Have:",
        "What You Bring:",
    ):
        result = taxonomy.analyze(
            title="Backend Engineer",
            description=f"{heading}\nPython",
            source="greenhouse",
        )
        assert set(result.required_skills) == {"python"}, heading


def test_optional_section_headings_variants() -> None:
    for heading in (
        "Preferred:",
        "Nice to Have:",
        "Good to Have:",
        "Plus:",
    ):
        result = taxonomy.analyze(
            title="Backend Engineer",
            description=f"{heading}\nGo developer",
            source="greenhouse",
        )
        assert set(result.optional_skills) == {"go"}, heading


def test_unpaid_salary_status() -> None:
    result = taxonomy.analyze(
        title="Backend Engineer",
        description="Volunteer role, no salary.",
    )
    assert result.salary_status == "unpaid"
    assert "unpaid" in result.quality_flags


def test_listed_salary_status() -> None:
    result = taxonomy.analyze(
        title="Backend Engineer",
        description="Salary: $120k - $160k per year.",
    )
    assert result.salary_status == "listed"


def test_unknown_salary_status() -> None:
    result = taxonomy.analyze(
        title="Backend Engineer",
        description="No compensation details.",
    )
    assert result.salary_status == "unknown"


def test_suspicious_listing_flags() -> None:
    result = taxonomy.analyze(
        title="Backend Engineer",
        description="Pay to apply. Deposit required. Telegram group.",
    )
    assert "suspicious_fee" in result.quality_flags


def test_short_description_generic_title_and_no_tech_tags_flags() -> None:
    result = taxonomy.analyze(
        title="Engineer",
        description="We are looking for a person to join our team.",
    )
    assert "short_description" in result.quality_flags
    assert "generic_title" in result.quality_flags
    assert "no_tech_tags" in result.quality_flags


def test_education_detection() -> None:
    result = taxonomy.analyze(
        title="Backend Engineer",
        description="Internship opportunity, currently pursuing B.Tech.",
    )
    assert result.education_req == "enrolled_student"
    result = taxonomy.analyze(
        title="Backend Engineer",
        description="MS degree required.",
    )
    assert result.education_req == "masters"
    result = taxonomy.analyze(
        title="Backend Engineer",
        description="Bachelor's degree required.",
    )
    assert result.education_req == "bachelors"
    result = taxonomy.analyze(
        title="Backend Engineer",
        description="No degree requirement.",
    )
    assert result.education_req == "none"


def test_source_reliability_helper() -> None:
    assert taxonomy.source_reliability("greenhouse") == 92
    assert taxonomy.source_reliability("yc") == 85
    assert taxonomy.source_reliability("hn") == 85
    assert taxonomy.source_reliability("simplify_newgrad") == 82
    assert taxonomy.source_reliability("simplify_internships") == 82
    assert taxonomy.source_reliability("speedyapply") == 82
    assert taxonomy.source_reliability("vanshb") == 82
    assert taxonomy.source_reliability("remoteok") == 76
    assert taxonomy.source_reliability("wwr") == 76
    assert taxonomy.source_reliability("remotive") == 76
    assert taxonomy.source_reliability("himalayas") == 76
    assert taxonomy.source_reliability("arbeitnow") == 76
    assert taxonomy.source_reliability("jobicy") == 76
    assert taxonomy.source_reliability("workingnomads") == 76
    assert taxonomy.source_reliability("cryptocurrencyjobs") == 70
    assert taxonomy.source_reliability("cryptojobslist") == 70
    assert taxonomy.source_reliability("unknown_source") == 70


def _build_job(
    source: str,
    slug: str,
    *,
    title: str = "Backend Engineer",
    company: str = "Acme",
    location: str = "Remote - Dehradun",
    description_plain: str | None = None,
) -> NormalizedJob:
    return NormalizedJob.build(
        source=source,
        title=title,
        company=company,
        apply_url=f"https://example.com/{slug}",
        location=location,
        description_plain=description_plain,
    )


def test_build_populates_intelligence_fields() -> None:
    job = _build_job("greenhouse", "1")
    assert job.canonical_key
    assert isinstance(job.quality_score, int)
    assert 0 <= job.quality_score <= 100
    data = json.loads(job.intelligence_json)
    assert {
        "reqSkills",
        "optSkills",
        "edu",
        "salaryStatus",
        "sourceReliability",
        "flags",
        "classifierVersion",
    } <= set(data)
    assert data["classifierVersion"] == "2.0"
    assert data["sourceReliability"] == 92
    assert data["edu"] in {"none", "enrolled_student", "bachelors", "masters"}
    assert data["salaryStatus"] in {"listed", "unpaid", "unknown"}
    assert isinstance(data["flags"], list)
    assert data["functionalArea"] in {
        "legal",
        "marketing",
        "sales",
        "operations",
        "finance",
        "hr",
        "support",
        "design",
        "management",
        "product",
        "software_engineering",
        "other",
    }
    assert 0.0 <= data["roleConfidence"] <= 1.0
    assert data["roleSource"] in {"title", "required_skills", "tags", "non_tech", "fallback"}
    assert data["geoScope"] in {
        "remote_worldwide",
        "remote_india",
        "remote_us_only",
        "remote_eu_only",
        "remote_country_restricted",
        "remote_unknown",
        "hybrid",
        "onsite",
    }
    assert isinstance(data["eligibleCountries"], list)
    assert 0.0 <= data["geoConfidence"] <= 1.0
    assert "expConfidence" in data
    assert data["expSource"] in {"title", "description", "unspecified"}


def test_build_extracts_years() -> None:
    job = _build_job(
        "greenhouse",
        "1",
        description_plain="We need 2-5 years of experience with Python.",
    )
    assert (job.years_min, job.years_max) == (2, 5)


def test_canonical_key_matches_across_sources() -> None:
    first = _build_job("greenhouse", "1")
    second = _build_job("yc", "2")
    assert first.canonical_key == second.canonical_key


def test_dedupe_jobs_merges_cross_source_duplicates() -> None:
    first = _build_job("greenhouse", "1")
    second = _build_job("yc", "2")
    jobs = dedupe_jobs([first, second])
    assert len(jobs) == 1
    assert jobs[0].source == "greenhouse"
    data = json.loads(jobs[0].intelligence_json)
    assert data["dupSources"] == ["greenhouse", "yc"]


def test_collect_jobs_applies_cross_source_dedup() -> None:
    first = _build_job("greenhouse", "1")
    second = _build_job("yc", "2")
    results = [
        FetchResult(jobs=[first], key="greenhouse:1"),
        FetchResult(jobs=[second], key="yc:2"),
    ]
    jobs, statuses, errors = collect_jobs(results)
    assert len(jobs) == 1
    assert jobs[0].source == "greenhouse"
    data = json.loads(jobs[0].intelligence_json)
    assert data["dupSources"] == ["greenhouse", "yc"]


def test_dedupe_preserves_jobs_without_canonical_key() -> None:
    job = _build_job("greenhouse", "1")
    orphan = job.model_copy(
        update={
            "canonical_key": "",
            "apply_url": "https://example.com/other",
            "title": "Data Engineer",
        }
    )
    jobs = dedupe_jobs([job, orphan])
    assert len(jobs) == 2


def test_to_record_and_payload_include_intelligence_fields() -> None:
    job = _build_job("greenhouse", "1")
    record = job.to_record()
    payload = job.to_payload()
    for field in (
        "canonical_key",
        "years_min",
        "years_max",
        "quality_score",
        "intelligence_json",
    ):
        assert field in record
        assert field in payload
    assert "experience_level" in record
    assert "tags_json" in record
    assert payload["is_active"] is True


def _role(title: str, text: str = "") -> str:
    tags = taxonomy.extract_tags(text)
    return taxonomy.detect_role_category(title, tags, text)


def test_management_titles_never_leak_into_ic_categories() -> None:
    assert _role("Engineering Manager, Backend", "Python and Go required.") == "other"
    assert _role("Backend Engineering Manager") == "other"
    assert _role("Director of Frontend Engineering", "React and Node required.") == "other"
    assert _role("VP of Engineering", "Python and Go required.") == "other"
    assert _role("Technical Program Manager") == "other"
    assert _role("Technical Recruiter - Backend & AI", "Python and AI skills.") == "other"
    assert _role("Backend Manager") == "other"
    assert _role("Package Manager") == "uncertain"


def test_product_titles_win_over_ic_mentions() -> None:
    assert _role("Technical Product Manager", "Fullstack and AI skills.") == "product"
    assert _role("Product Manager", "Backend and AI skills.") == "product"


def test_ic_titles_resolve_via_title_then_tags() -> None:
    assert _role("Backend Engineer", "Python and Go required.") == "backend"
    assert _role("Software Engineer (Go, PostgreSQL)", "Go and PostgreSQL required.") == "backend"
    assert _role("Full-stack Engineering Intern") == "fullstack"
    assert _role("Senior Software Engineer", "React and Node skills.") == "fullstack"
