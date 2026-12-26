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


def test_live_production_role_examples() -> None:
    expected = [
        ("Cloud FinOps Consulting Intern", "other", "internship"),
        ("Summer Intern in Health Policy/Economics", "other", "internship"),
        ("Compliance Investigations Associate", "other", "unspecified"),
        ("Deployment Strategist Lead", "other", "senior"),
        ("Technical Support Analyst", "other", None),
        ("Consultant, Veeva Safety", "other", None),
        ("Client Support Analyst", "other", None),
        ("Associate Data Engineer", "data", "entry"),
        ("Associate OT Security Analyst", "security", None),
        ("Machine Learning Engineer", "ai_ml", None),
        ("Cloud Infrastructure Engineer", "devops", None),
        ("Forward Deployed Engineer", "swe", None),
    ]
    for title, role, exp in expected:
        result = _analyze(title)
        assert result.role_category == role, (title, result.role_category)
        if exp is not None:
            assert result.experience_level == exp, (title, result.experience_level)


def test_live_support_titles_have_support_functional_area() -> None:
    for title in ("Technical Support Analyst", "Client Support Analyst", "Support Specialist"):
        result = _analyze(title)
        assert result.role_category == "other"
        assert result.functional_area == "support"


def test_live_ot_security_analyst_is_security_not_fullstack() -> None:
    result = _analyze("Associate OT Security Analyst")
    assert result.role_category == "security"
    assert result.role_category != "fullstack"


def test_live_forward_deployed_engineer_is_ic_engineering() -> None:
    result = _analyze("Forward Deployed Engineer")
    assert result.role_category in {"fullstack", "swe"}


def test_non_tech_analyst_never_leaks_engineering_role_from_prose() -> None:
    result = _analyze("Business Analyst", description="Requires Python, SQL, AWS experience.")
    assert result.role_category == "other"


def test_non_tech_consultant_never_leaks_engineering_role_from_tags() -> None:
    result = _analyze(
        "Consultant",
        description="Required Skills: Python, SQL, AWS, compliance, react",
    )
    assert result.role_category == "other"


def test_seven_to_eight_years_resolves_senior() -> None:
    result = _analyze("Backend Engineer", description="We need 7-8 years of experience.")
    assert result.experience_level == "senior"
    assert taxonomy.detect_experience_level(
        "Junior Backend Engineer", "We need 7-8 years of experience."
    ) == "entry"


def test_non_tech_skill_tags_excluded_from_required_and_optional_skills() -> None:
    description = (
        "Required Skills:\nPython, equity, performance, systems\n\n"
        "Preferred:\nDocker, compliance, async"
    )
    result = taxonomy.analyze(
        title="Backend Engineer", description=description, source="greenhouse"
    )
    assert "python" in result.required_skills
    for tag in ("equity", "performance", "systems", "compliance", "async"):
        assert tag not in result.required_skills
        assert tag not in result.optional_skills
        assert tag in result.tags


def test_run_telemetry_notes_include_budget_fields() -> None:
    statuses = [{"key": "greenhouse:1", "status": "ok", "count": 1}]
    notes = build_run_telemetry_notes(
        statuses, 0, budget_exhausted=True, deferred_jobs=2
    )
    data = json.loads(notes)
    assert data["budget_exhausted"] is True
    assert data["deferred_jobs"] == 2


def test_restricted_geo_has_non_empty_eligible_countries() -> None:
    result = _analyze("Backend Developer", location="Remote - Singapore")
    assert result.geo_scope == "remote_country_restricted"
    assert result.eligible_countries == ["SG"]
    result = _analyze("Backend Developer", location="Remote - Brazil")
    assert result.eligible_countries == ["BR"]
    result = _analyze("Backend Developer", location="Remote - Dubai")
    assert result.eligible_countries == ["AE"]


def test_non_software_titles_never_inherit_stack_roles_from_tags_or_skills() -> None:
    non_software_cases = [
        ("PSV Mechanic - Livingston", ["go", "systems"]),
        ("Coach Builder & Smart Repair Technician", ["go", "compliance"]),
        ("Acoustic Engineer", ["go"]),
        ("Audio Engineer (DSP & Audio Simulation)", ["go", "python"]),
        ("Electrical Engineer - Consumer Electronics", ["cpp", "python", "linux"]),
        ("Mechanical Engineer", ["python", "cpp"]),
        ("Manufacturing Quality Engineer - DoorDash Dot", ["go", "python"]),
        ("Quality Engineer", ["java", "python"]),
        ("QA Automation Engineer, Oracle ERP", ["python", "go"]),
        ("Fabrication Oversight Representative", ["aws"]),
        ("Japanese to Chinese Lyrics Evaluator/Annotator", ["ml", "nlp"]),
        ("Senior Solutions Architect (Australia)", ["compliance", "devsecops", "go"]),
        ("Account Executive - Mid Market - Global", ["aws", "python"]),
        ("Senior Program ManagerRequirements", ["compliance", "security"]),
        ("onefootprint.com", ["python", "react", "typescript"]),
    ]
    for title, tags in non_software_cases:
        analyzed = taxonomy.analyze(title=title, base_tags=tags)
        if title == "onefootprint.com":
            assert analyzed.role_category == "uncertain", (title, analyzed.role_category)
        else:
            assert analyzed.role_category == "other", (title, analyzed.role_category)
        role_with_skills = taxonomy.detect_role_category(
            title,
            tags,
            required_skills=["python", "react"],
            optional_skills=["aws"],
        )
        if title == "onefootprint.com":
            assert role_with_skills == "uncertain", (title, role_with_skills)
        else:
            assert role_with_skills == "other", (title, role_with_skills)

    for base_tags in ([], ["go", "aws"], ["react", "python"]):
        fde = taxonomy.analyze(title="Forward Deployed Engineer", base_tags=base_tags)
        assert fde.role_category in {"swe", "fullstack"}, (base_tags, fde.role_category)


def test_explicit_ic_tech_nouns_beat_trailing_domain_qualifiers() -> None:
    ic_expected = [
        ("Senior Software Engineer, Backend (Consumer - Risk)", "backend"),
        ("Media & Marketing Data Scientist", "ai_ml"),
        ("Sr Architect, Machine Learning – Identity, Fraud & Risk", "ai_ml"),
        ("Cloud Engineer - NDC-MAR AWS Platform Operations", "devops"),
        ("Data Engineering Intern", "data"),
        ("Infrastructure Support Engineer", "devops"),
        ("Frontend Engineer, Ads Campaign Manager", "frontend"),
    ]
    for title, expected_role in ic_expected:
        result = _analyze(title)
        assert result.role_category == expected_role, (title, result.role_category)

    pure_non_tech = [
        "Senior Technical Consultant - Front-end Development",
        "PEO HR Advisor",
        "Integrated Campaign Strategist",
        "Cloud FinOps Consulting Intern",
        "Summer Intern in Health Policy/Economics",
        "Compliance Investigations Associate",
        "Consultant, Veeva Safety",
        "Technical Support Analyst",
        "Support Specialist",
        "Account Executive - Mid Market - Global",
        "Associate General Counsel",
        "Engineering Manager, Marketing Technology",
        "Manager, Machine Learning Engineering, Checkout",
    ]
    for title in pure_non_tech:
        result = _analyze(title)
        assert result.role_category == "other", (title, result.role_category)


def test_expanded_role_patterns_and_seniority_tiers() -> None:
    role_cases = [
        ("Staff Reliability Engineer", "devops"),
        ("Reliability Engineering Internship Spring 2027", "devops"),
        ("Observability Architect | France | Remote", "devops"),
        ("Principal Software Engineer - Observability & Telemetry Data", "devops"),
        ("Senior Network Engineer", "devops"),
        ("Infrastructure Support Engineer", "devops"),
        ("Lead Signal Processing Researcher", "ai_ml"),
        ("Senior Algorithm & Signal Processing Researcher", "ai_ml"),
        ("AI Solution Architect (m/w/d)", "ai_ml"),
        ("Cientista de Dados Sênior", "ai_ml"),
        ("Research Scientist", "ai_ml"),
        ("Applied AI Engineer", "ai_ml"),
        ("Data Engineering Intern", "data"),
        ("Senior Software Engineer, Data Pipelines", "data"),
    ]
    for title, expected_role in role_cases:
        result = _analyze(title)
        assert result.role_category == expected_role, (title, result.role_category)

    seniority_cases = [
        ("Cientista de Dados Sênior", "senior"),
        ("Expert Site Reliability Engineer - Edge Infrastructure (f/m/d)", "senior"),
        ("Pessoa Desenvolvedora Ruby on Rails - Especialista", "senior"),
        ("Engineering Manager, Marketing Technology", "senior"),
        ("Associate Product Manager", "entry"),
        ("Associate Manager, Foundational Products", "entry"),
        ("Product Manager 1", "entry"),
        ("Software Development Engineer (L2)", "entry"),
        ("Medior Data Engineer Consultant", "mid"),
        ("Frontend Engineer, Ads Campaign Manager", "unspecified"),
    ]
    for title, expected_exp in seniority_cases:
        assert taxonomy.detect_experience_level(title) == expected_exp, title



def _make_job(
    slug: str,
    title: str = "Backend Engineer",
    company: str = "Acme",
    source: str = "greenhouse",
    apply_url: str | None = None,
    external_id: str = "",
    location: str = "Remote",
) -> NormalizedJob:
    return NormalizedJob.build(
        source=source,
        title=title,
        company=company,
        apply_url=apply_url or f"https://example.com/{slug}",
        external_id=external_id,
        location=location,
    )


def test_slash_separated_swe_titles_classify_as_swe_and_internship() -> None:
    result = _analyze("Software Development/Engineer Intern")
    assert result.role_category == "swe"
    assert result.experience_level == "internship"


def test_data_annotation_and_rating_titles_are_other_with_annotation_area() -> None:
    for title in (
        "Data Annotation Analyst",
        "AI Data Rater Specialist",
        "Lyrics Evaluator",
        "Data Labeling Specialist",
        "Search Quality Rater",
        "AI Trainer",
    ):
        result = _analyze(title)
        assert result.role_category == "other", (title, result.role_category)
        assert result.functional_area == "annotation", (title, result.functional_area)
        assert result.role_category not in {"ai_ml", "data", "swe", "backend", "frontend", "fullstack"}


def test_translation_title_is_other_with_content_area() -> None:
    result = _analyze("Translation Specialist")
    assert result.role_category == "other"
    assert result.functional_area == "content"


def test_hardware_title_is_other_with_hardware_area() -> None:
    result = _analyze("AI Accelerator RTL Microarchitecture/Design Engineer")
    assert result.role_category == "other"
    assert result.functional_area == "hardware"


def test_compliance_removed_from_security_tags_and_stack() -> None:
    assert "compliance" not in taxonomy._SECURITY_TAGS
    assert taxonomy._stack_from_tag_sets([{"compliance"}]) is None
    assert taxonomy._stack_from_tag_sets([{"systems", "platform"}]) is None
    assert taxonomy.detect_role_category("DevOps Engineer", ["compliance"]) == "devops"


def test_ambiguous_placeholder_returns_uncertain() -> None:
    result = taxonomy.analyze(title="onefootprint.com", base_tags=["python"])
    assert result.role_category == "uncertain"
    assert result.role_reason == "fallback"


def test_title_explicit_years_extract_and_classify_senior() -> None:
    result = _analyze("Full Stack Developer _DC_.NET + Angular_7 to 8 yrs")
    assert (result.years_min, result.years_max) == (7, 8)
    assert result.experience_level == "senior"
    assert taxonomy.detect_experience_level(
        "Full Stack Developer _DC_.NET + Angular_7 to 8 yrs"
    ) == "senior"


def test_geo_specific_country_iso_codes() -> None:
    cases = {
        "Remote - Australia": ["AU"],
        "Remote - Turkey": ["TR"],
        "Remote - Mexico": ["MX"],
        "Remote - Chile": ["CL"],
        "Remote - Argentina": ["AR"],
        "Remote - Colombia": ["CO"],
        "Remote - Canada": ["CA"],
        "Remote - UK": ["GB"],
        "Remote - Germany": ["DE"],
        "Remote - France": ["FR"],
        "Remote - Spain": ["ES"],
        "Remote - Poland": ["PL"],
        "Remote - Ireland": ["IE"],
        "Remote - Israel": ["IL"],
        "Remote - UAE": ["AE"],
        "Remote - Singapore": ["SG"],
        "Remote - Japan": ["JP"],
        "Remote - India": ["IN"],
    }
    for location, expected in cases.items():
        result = _analyze("Backend Developer", location=location)
        assert result.eligible_countries == expected, (location, result.eligible_countries)


def test_bare_remote_stays_remote_unknown_with_reason() -> None:
    result = _analyze("Backend Developer", location="Remote")
    assert result.geo_scope == "remote_unknown"
    assert result.geo_reason
    assert result.eligible_countries == []


def test_explicit_geo_exclusions_are_detected() -> None:
    result = _analyze("Backend Developer", location="Remote", description="Remote. Excluding India.")
    assert result.excluded_countries == ["IN"]
    result = _analyze("Backend Developer", location="Remote", description="Outside the US.")
    assert result.excluded_countries == ["US"]
    result = _analyze("Backend Developer", location="Remote", description="Not open to engineers in Germany.")
    assert result.excluded_countries == ["DE"]


def test_company_suffix_normalization_makes_atoms_and_atoms_careers_equal() -> None:
    first = compute_canonical_key(
        company="Atoms", title="Backend Engineer", location="Remote", work_mode="remote", region="global"
    )
    second = compute_canonical_key(
        company="ATOMS Careers", title="Backend Engineer", location="Remote", work_mode="remote", region="global"
    )
    assert first == second


def test_conflicting_external_ids_are_not_merged() -> None:
    first = _make_job("1", external_id="ext-1")
    second = _make_job("2", external_id="ext-2")
    result = dedupe_jobs([first, second])
    assert len(result) == 2


def test_conflicting_regions_are_not_merged() -> None:
    first = _make_job("1")
    second = first.model_copy(
        update={"region": "us", "location": "Remote - US", "canonical_key": first.canonical_key}
    )
    result = dedupe_jobs([first, second])
    assert len(result) == 2


def test_apply_url_fallback_dedupe_records_dup_sources() -> None:
    first = _make_job("1", title="Backend Engineer", company="Acme", apply_url="https://example.com/jobs/9")
    second = _make_job("2", title="Data Engineer", company="Globex", apply_url="https://example.com/jobs/9")
    result = dedupe_jobs([first, second])
    assert len(result) == 1
    data = json.loads(result[0].intelligence_json)
    assert data["dupSources"] == ["greenhouse"]
    assert data["dupConfidence"] == 1.0


def test_fuzzy_title_similarity_dedupe() -> None:
    first = _make_job("1", title="Senior Backend Engineer")
    second = _make_job("2", title="Senior Back-End Engineer")
    result = dedupe_jobs([first, second])
    assert len(result) == 1
    data = json.loads(result[0].intelligence_json)
    assert data["dupConfidence"] == 0.8
    assert result[0].content_hash == result[0].compute_content_hash()


def test_fuzzy_dedupe_guards_role_qualifiers_and_category() -> None:
    distinct_pairs = [
        ("Backend Engineer", "Backend Engineer II"),
        ("Software Engineer I", "Software Engineer II"),
        ("Software Engineer II", "Software Engineer III"),
        ("Senior Backend Engineer", "Senior Frontend Engineer"),
        ("Senior Fullstack Engineer", "Senior Mobile Engineer"),
        ("Senior iOS Engineer", "Senior Android Engineer"),
        ("Senior Platform Engineer", "Senior Payments Engineer"),
        ("Senior Infra Engineer", "Senior Data Engineer"),
        ("Senior ML Engineer", "Senior Security Engineer"),
    ]
    for first_title, second_title in distinct_pairs:
        first = _make_job("1", title=first_title)
        second = _make_job("2", title=second_title)
        result = dedupe_jobs([first, second])
        assert len(result) == 2, (first_title, second_title)

    diff_cat_first = _make_job("1", title="Senior Software Engineer")
    diff_cat_second = _make_job("2", title="Senior Software Engineerr").with_updates(
        role_category="frontend",
    )
    assert len(dedupe_jobs([diff_cat_first, diff_cat_second])) == 2


def test_dedupe_avoids_transitive_double_drop_and_refreshes_hash() -> None:
    # A and B share canonical_key; B wins (higher reliability: greenhouse > yc).
    # A and C share apply_url; A would beat C (yc > web3career) if A were not skipped.
    job_b = _make_job(
        "b",
        source="greenhouse",
        title="Backend Engineer",
        company="Acme",
        apply_url="https://example.com/b",
    )
    job_a = _make_job(
        "a",
        source="yc",
        title="Backend Engineer",
        company="Acme",
        apply_url="https://example.com/shared",
    )
    job_c = _make_job(
        "c",
        source="web3career",
        title="Completely Different Role",
        company="OtherCo",
        apply_url="https://example.com/shared",
    )
    result = dedupe_jobs([job_a, job_b, job_c])
    assert len(result) == 2
    assert {job.source for job in result} == {"greenhouse", "web3career"}
    for job in result:
        assert job.content_hash == job.compute_content_hash()


def test_distinct_vacancies_with_different_company_and_title_are_not_merged() -> None:
    first = _make_job("1", title="Backend Engineer", company="Acme")
    second = _make_job("2", title="Data Engineer", company="Globex")
    result = dedupe_jobs([first, second])
    assert len(result) == 2


def test_cross_source_dedupe_records_dup_sources() -> None:
    first = _make_job("1", source="greenhouse")
    second = _make_job("2", source="yc")
    result = dedupe_jobs([first, second])
    assert len(result) == 1
    data = json.loads(result[0].intelligence_json)
    assert data["dupSources"] == ["greenhouse", "yc"]
    assert data["dupConfidence"] == 1.0


def test_quality_scoring_includes_apply_url_company_location_and_description() -> None:
    long_desc = "Requires Python, SQL, and AWS skills. " + "x" * 130
    full = NormalizedJob.build(
        source="greenhouse",
        title="Backend Engineer",
        company="Acme",
        apply_url="https://example.com/1",
        location="Remote",
        description_plain=long_desc,
    )
    weak = NormalizedJob.build(
        source="greenhouse",
        title="Engineer",
        company="",
        apply_url="https://example.com/2",
        location="",
        description_plain="short",
    )
    assert full.quality_score > weak.quality_score
    full_flags = json.loads(full.intelligence_json)["flags"]
    weak_flags = json.loads(weak.intelligence_json)["flags"]
    assert "short_description" not in full_flags
    assert "invalid_apply_url" not in full_flags
    assert "missing_company" in weak_flags


def test_quality_salary_presence_bonus() -> None:
    job = NormalizedJob.build(
        source="greenhouse",
        title="Backend Engineer",
        company="Acme",
        apply_url="https://example.com/1",
        location="Remote",
        description_plain="short",
        salary_min=100000,
        salary_max=120000,
    )
    data = json.loads(job.intelligence_json)
    assert "short_description" in data["flags"]
    assert job.quality_score == 75


def test_compute_quality_flags_invalid_apply_url() -> None:
    _, flags = taxonomy._compute_quality(
        "description", "title", tags=["python"], salary_status="unknown", apply_url="not a url"
    )
    assert "invalid_apply_url" in flags


def test_intelligence_json_serializes_role_reason_geo_reason_and_excluded_countries() -> None:
    job = _build_job("1")
    data = json.loads(job.intelligence_json)
    assert "roleReason" in data
    assert "geoReason" in data
    assert "excludedCountries" in data
    assert isinstance(data["excludedCountries"], list)


def test_ambiguous_title_builds_job_with_uncertain_role_category() -> None:
    job = _build_job("1", title="onefootprint.com")
    assert job.role_category == "uncertain"
    data = json.loads(job.intelligence_json)
    assert data["roleReason"] == "fallback"


def test_compute_quality_flags_missing_location() -> None:
    _, flags = taxonomy._compute_quality(
        "description", "title", tags=["python"], salary_status="unknown", location=""
    )
    assert "missing_location" in flags


def test_live_audit_role_edge_cases() -> None:
    swe_sql = taxonomy.analyze(
        title="Senior Software Engineer",
        description="Build reliable distributed systems using PostgreSQL, SQL, and GraphQL.",
    )
    assert swe_sql.role_category == "swe"

    for hw_title in (
        "Senior PCB Layout Engineer",
        "Silicon Photonics Optical Engineer",
        "Power Conversion Hardware Engineer",
    ):
        hw = taxonomy.analyze(title=hw_title, description="")
        assert hw.role_category == "other"
        assert hw.functional_area == "hardware"

    marketer = taxonomy.analyze(title="Growth Marketer", description="")
    assert marketer.role_category == "other"
    assert marketer.functional_area == "marketing"

    trader = taxonomy.analyze(title="Quantitative Trader", description="")
    assert trader.role_category == "other"
    assert trader.functional_area == "finance"

    mts_ai = taxonomy.analyze(title="Member of Technical Staff, AI", description="")
    assert mts_ai.role_category == "ai_ml"

