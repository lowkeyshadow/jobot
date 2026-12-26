"""Taxonomy extraction tests."""

from __future__ import annotations

from jobot_scraper.taxonomy import (
    analyze,
    detect_experience_level,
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


def test_detect_work_mode_ignores_technical_hybrid_phrases() -> None:
    assert detect_work_mode("Experience with hybrid cloud deployments.") == "unknown"
    assert detect_work_mode("Build hybrid search and retrieval pipelines.") == "unknown"
    assert detect_work_mode("We use a hybrid architecture and hybrid databases.") == "unknown"
    assert detect_work_mode("Hybrid mobile app experience required.") == "unknown"
    assert detect_work_mode("Knowledge of hybrid model inference.") == "unknown"
    assert detect_work_mode("Familiarity with hybrid cloud and hybrid vector systems.") == "unknown"
    assert detect_work_mode("No hybrid experience needed.") == "unknown"
    assert detect_work_mode("Not a hybrid role.") == "unknown"
    assert detect_work_mode("Unlike hybrid setups, this is fully remote.") == "remote"


def test_detect_work_mode_explicit_title_and_location_win() -> None:
    assert (
        detect_work_mode(
            "We run a hybrid cloud stack and host an annual on-site retreat.",
            title="Software Engineer",
            location="Remote",
        )
        == "remote"
    )
    assert (
        detect_work_mode(
            "Our hybrid cloud platform powers the product.",
            title="Senior Engineer (Remote)",
            location="San Francisco, CA",
        )
        == "remote"
    )
    assert (
        detect_work_mode(
            "Annual on-site retreat in Hawaii. Hybrid cloud is a plus.",
            title="Engineer",
            location="Hybrid - Berlin",
        )
        == "hybrid"
    )
    assert (
        detect_work_mode(
            "This role is fully remote with flexible hours.",
            title="Engineer",
            location="Hybrid - Berlin",
        )
        == "hybrid"
    )


def test_detect_region() -> None:
    assert detect_region("Bengaluru, India") == "india"
    assert detect_region("Remote - US") == "us"
    assert detect_region("Berlin, Germany") == "eu"
    assert detect_region("Singapore") == "apac"
    assert detect_region("São Paulo, Brazil") == "latam"
    assert detect_region("Remote") == "global"
    assert detect_region("") == "global"
    assert detect_region("Mars Base") == "other"


def test_detect_region_location_first_and_global_strictness() -> None:
    # Random HQ mentions in description must not override explicit global or India locations.
    assert (
        detect_region(
            "Remote - Anywhere",
            "Our headquarters are in San Francisco, CA and we have a London office.",
        )
        == "global"
    )
    assert (
        detect_region(
            "India",
            "We are a San Francisco, CA company with offices in London, UK.",
        )
        == "india"
    )
    assert (
        detect_region(
            "Remote",
            "Our HQ is in San Francisco, CA and our team works across London.",
        )
        == "global"
    )
    assert (
        detect_region(
            "Remote",
            "We are based in San Francisco, CA and hiring worldwide.",
        )
        == "global"
    )

    # US patterns: \bus\b, \bu.s.\b, US - remote, Remote in the US, state codes, Canada, timezones
    assert detect_region("US - remote") == "us"
    assert detect_region("Remote in the US") == "us"
    assert detect_region("Remote in the U.S.") == "us"
    assert detect_region("U.S.A.") == "us"
    assert detect_region("San Francisco, CA") == "us"
    assert detect_region("Brooklyn, NY") == "us"
    assert detect_region("Raleigh, NC") == "us"
    assert detect_region("Toronto, Canada") == "us"
    assert detect_region("Remote - North America") == "us"
    assert detect_region("Remote (PST/PDT)") == "us"
    assert detect_region("Remote - EST") == "us"
    assert detect_region("Remote - CST / MST") == "us"

    # India patterns: cities, IST, GMT+5:30 / UTC+5:30
    assert detect_region("Remote - IST") == "india"
    assert detect_region("GMT+5:30") == "india"
    assert detect_region("UTC+5:30") == "india"
    assert detect_region("Hyderabad") == "india"

    # EU/UK patterns: Europe, EU, EMEA, UK, CET/CEST/BST, and Berlin, DE vs Delaware
    assert detect_region("EMEA") == "eu"
    assert detect_region("Remote - EU") == "eu"
    assert detect_region("London, UK") == "eu"
    assert detect_region("Remote (CET/CEST)") == "eu"
    assert detect_region("Remote - BST") == "eu"
    assert detect_region("Berlin, DE") == "eu"
    assert detect_region("Wilmington, DE") == "us"

    # UAE/KSA/Dubai/Africa/unrecognized single-country locations -> 'other', NEVER 'global'
    assert detect_region("Dubai, UAE") == "other"
    assert detect_region("Riyadh, KSA") == "other"
    assert detect_region("Remote - Dubai, UAE") == "other"
    assert detect_region("Africa") == "other"
    assert detect_region("Remote, South Africa") == "other"
    assert detect_region("Tel Aviv, Israel") == "other"


def test_detect_region_description_explicit_restrictions() -> None:
    assert detect_region("Remote", "Candidates must be located in the US.") == "us"
    assert detect_region("Remote", "You must be based in Germany to apply.") == "eu"
    assert detect_region("Remote", "US only. Competitive salary.") == "us"
    assert detect_region("Remote", "EU only role.") == "eu"
    assert detect_region("Remote", "India only.") == "india"
    assert detect_region("Remote", "Must overlap with IST timezone.") == "india"
    assert detect_region("Remote", "Requires overlap with pst/est working hours.") == "us"
    assert detect_region("Remote", "Must work in CET hours.") == "eu"
    assert detect_region("Remote", "Requires work authorization in the United States.") == "us"
    assert detect_region("Remote", "Must be located in Dubai, UAE.") == "other"
    # German word 'ist' in description must not trigger India.
    assert detect_region("Remote", "Das ist eine tolle Position fuer Entwickler.") == "global"
    # Company founding year 'Est. 2019' must not trigger US EST timezone.
    assert detect_region("Remote", "Est. 2019. Distributed worldwide team.") == "global"


def test_detect_experience_level_title_and_description() -> None:
    # Title checks take precedence
    assert detect_experience_level("Software Engineer Intern") == "internship"
    assert detect_experience_level("Engineering Internship") == "internship"
    assert detect_experience_level("Co-op Software Developer") == "internship"
    assert detect_experience_level("Software Apprentice") == "internship"
    assert detect_experience_level("Internal Tools Engineer") == "unspecified"

    assert detect_experience_level("Senior Backend Engineer", "2+ years of experience") == "senior"
    assert detect_experience_level("Sr. Platform Engineer") == "senior"
    assert detect_experience_level("Staff Software Engineer") == "senior"
    assert detect_experience_level("Principal Architect") == "senior"
    assert detect_experience_level("Tech Lead") == "senior"
    assert detect_experience_level("Head of Engineering") == "senior"
    assert detect_experience_level("Director of Product") == "senior"
    assert detect_experience_level("VP of Engineering") == "senior"

    assert detect_experience_level("Junior Software Engineer") == "entry"
    assert detect_experience_level("Jr. Backend Developer") == "entry"
    assert detect_experience_level("Entry Level Engineer") == "entry"
    assert detect_experience_level("Associate Product Manager") == "entry"
    assert detect_experience_level("Mid-Level Full Stack Engineer") == "mid"

    assert detect_experience_level("New Grad Software Engineer") == "fresher"
    assert detect_experience_level("Fresher Developer") == "fresher"
    assert detect_experience_level("University Grad Engineer") == "fresher"
    assert detect_experience_level("College Graduate Developer") == "fresher"
    assert detect_experience_level("Graduate Software Engineer") == "fresher"
    assert detect_experience_level("Trainee Developer") == "fresher"

    assert detect_experience_level("Early Career Software Engineer") == "entry"
    assert detect_experience_level("Rotational Software Engineer") == "entry"
    assert detect_experience_level("Software Engineer I") == "entry"
    assert detect_experience_level("Backend Developer 1") == "entry"
    assert detect_experience_level("SWE I") == "entry"
    assert detect_experience_level("SDE-1") == "entry"
    assert detect_experience_level("L3 Engineer") == "entry"

    # Description fallback when title has no seniority signal
    assert detect_experience_level("Software Engineer", "0 years of experience required.") == "fresher"
    assert detect_experience_level("Software Engineer", "0-0 yrs of experience.") == "fresher"
    assert detect_experience_level("Software Engineer", "New grad welcome to apply.") == "fresher"
    assert detect_experience_level("Software Engineer", "No prior experience needed.") == "fresher"
    assert detect_experience_level("Software Engineer", "University grad program.") == "fresher"
    assert detect_experience_level("Software Engineer", "Recent graduate program.") == "fresher"
    assert detect_experience_level("Software Engineer", "0-1 yrs of experience.") == "entry"
    assert detect_experience_level("Software Engineer", "1 year of experience.") == "entry"
    assert detect_experience_level("Software Engineer", "1+ years of experience") == "entry"
    assert detect_experience_level("Software Engineer", "Early career candidates welcome.") == "entry"
    assert detect_experience_level("Software Engineer", "Entry-level candidates welcome.") == "entry"

    assert detect_experience_level("Software Engineer", "1-2 years of experience") == "junior_mid"
    assert detect_experience_level("Software Engineer", "1-3 yrs in Python") == "junior_mid"
    assert detect_experience_level("Software Engineer", "2-3 years building APIs") == "junior_mid"
    assert detect_experience_level("Software Engineer", "2+ yrs experience") == "junior_mid"

    assert detect_experience_level("Software Engineer", "3-4 years of experience") == "mid"
    assert detect_experience_level("Software Engineer", "3-5 yrs experience") == "mid"
    assert detect_experience_level("Software Engineer", "4-5 years in backend systems") == "mid"
    assert detect_experience_level("Software Engineer", "3+ years of experience") == "mid"
    assert detect_experience_level("Software Engineer", "4+ yrs of experience") == "mid"

    assert detect_experience_level("Software Engineer", "5+ years of experience") == "senior"
    assert detect_experience_level("Software Engineer", "At least 6 years of experience") == "senior"

    # Ignore company-age phrases
    assert (
        detect_experience_level(
            "Software Engineer",
            "Our company was founded 10 years ago in London and has 4-year vesting.",
        )
        == "unspecified"
    )
    assert (
        detect_experience_level(
            "Software Engineer",
            "Founded 10 years ago. Seeking someone with 2-3 years of experience.",
        )
        == "junior_mid"
    )
    assert detect_experience_level("Software Engineer", "Build reliable systems.") == "unspecified"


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
    assert detect_region("Hamburg, Germany", "Das ist eine tolle Stelle.") == "eu"
    assert detect_region("Remote", "Located in Berlin, das ist super.") == "eu"
    result = analyze(
        title="Senior Backend Engineer",
        location="Remote - India",
        description="Python, AWS, Postgres. Salary $80k - $110k.",
    )
    assert result.work_mode == "remote"
    assert result.region == "india"
    assert result.role_category == "backend"
    assert result.experience_level == "senior"
    assert "python" in result.tags and "aws" in result.tags
    assert (result.salary_min, result.salary_max, result.salary_currency) == (
        80000,
        110000,
        "USD",
    )


def test_web3_tag_aliases() -> None:
    tags = extract_tags(
        "Web3 blockchain Ethereum EVM Solana DeFi smart contracts Foundry Hardhat "
        "wagmi viem zero knowledge zk rollup Layer 2 crypto"
    )
    assert {
        "web3",
        "blockchain",
        "crypto",
        "ethereum",
        "evm",
        "solana",
        "defi",
        "smart-contract",
        "foundry",
        "hardhat",
        "wagmi",
        "viem",
        "zero-knowledge",
        "zk",
        "rollup",
        "layer-2",
    } <= set(tags)


def test_extract_tags_implied_parent_tags() -> None:
    assert {"django", "python"} <= set(extract_tags("Django developer"))
    assert {"flask", "python"} <= set(extract_tags("Flask API"))
    assert {"fastapi", "python"} <= set(extract_tags("FastAPI service"))
    assert {"spring-boot", "java"} <= set(extract_tags("Spring Boot"))
    assert {"spring", "java"} <= set(extract_tags("Spring"))
    assert {"rails", "ruby"} <= set(extract_tags("Rails app"))
    assert {"laravel", "php"} <= set(extract_tags("Laravel"))
    assert {"nextjs", "react"} <= set(extract_tags("Next.js"))
    assert {"react-native", "react"} <= set(extract_tags("React Native"))
    assert {"swiftui", "swift", "ios"} <= set(extract_tags("SwiftUI"))
    assert {"rag", "llm"} <= set(extract_tags("RAG pipeline"))
    # Base tags without a mapping still emit only themselves.
    assert set(extract_tags("React")) == {"react"}
    assert set(extract_tags("Python")) == {"python"}


def test_extract_tags_new_categories() -> None:
    assert {
        "webgl",
        "design-systems",
        "accessibility",
        "vite",
    } <= set(extract_tags("WebGL, design systems, a11y, Vite"))
    assert {"rest-api", "microservices", "websockets"} <= set(
        extract_tags("REST API, microservices, WebSockets")
    )
    assert {"grpc"} <= set(extract_tags("gRPC"))
    assert {"ai-agents", "mlops", "data-engineering"} <= set(
        extract_tags("AI agents, MLOps, data engineering")
    )
    assert {
        "cloudflare",
        "vercel",
        "serverless",
        "observability",
        "networking",
    } <= set(extract_tags("Cloudflare, Vercel, serverless, observability, networking"))
    assert {"clickhouse", "vector-db"} <= set(extract_tags("ClickHouse, vector database"))
    assert {
        "appsec",
        "infosec",
        "pentesting",
        "devsecops",
        "cryptography",
        "compliance",
    } <= set(
        extract_tags(
            "AppSec, Infosec, penetration testing, DevSecOps, cryptography, compliance"
        )
    )
    assert {
        "fintech",
        "devtools",
        "saas",
        "healthtech",
        "edtech",
        "ecommerce",
        "gaming",
        "robotics",
        "climate",
        "open-source",
    } <= set(
        extract_tags(
            "fintech devtools saas healthtech edtech ecommerce gaming robotics "
            "climate open source"
        )
    )
    assert {
        "distributed-systems",
        "platform",
        "embedded",
        "systems",
        "performance",
        "qa-automation",
        "sre",
    } <= set(
        extract_tags(
            "distributed systems platform embedded systems performance QA automation SRE"
        )
    )
    assert {
        "async",
        "equity",
        "visa-sponsorship",
        "early-stage",
        "founding-engineer",
        "relocation",
        "4-day-week",
    } <= set(
        extract_tags(
            "async equity visa sponsorship early-stage founding engineer relocation "
            "4-day week"
        )
    )


def test_extract_tags_acronym_case_sensitive_guards() -> None:
    # Uppercase acronyms match.
    assert {"rag", "llm"} <= set(extract_tags("RAG pipeline"))
    assert {"sre"} <= set(extract_tags("SRE role"))
    assert {"iam"} <= set(extract_tags("IAM policies"))
    assert {"sdk"} <= set(extract_tags("iOS SDK"))
    assert {"soc2"} <= set(extract_tags("SOC2 compliance"))
    assert {"b2b", "saas"} <= set(extract_tags("B2B SaaS"))
    assert {"ci-cd"} <= set(extract_tags("CI/CD pipeline"))

    # Normal English words and lowercase forms must not false-positive.
    assert "rag" not in set(extract_tags("a rag tag team"))
    assert "rag" not in set(extract_tags("to rag on a coworker"))
    assert "sre" not in set(extract_tags("sre"))
    assert "sre" not in set(extract_tags("silver screen"))
    assert "iam" not in set(extract_tags("i am tired"))
    assert "iam" not in set(extract_tags("iam"))
    assert "sdk" not in set(extract_tags("sdk"))
    assert "soc2" not in set(extract_tags("soc2"))
    assert "b2b" not in set(extract_tags("b2b"))
    assert "ci-cd" not in set(extract_tags("ci/cd"))

    # Boundaries still respected: acronyms glued to other word chars do not match.
    assert "sre" not in set(extract_tags("SREs"))
    assert "sdk" not in set(extract_tags("SDKs"))


def test_middle_east_iso_codes() -> None:
    assert analyze(title="Backend Engineer", location="Remote - Riyadh").eligible_countries == ["SA"]
    assert analyze(title="Backend Engineer", location="Remote - Jeddah").eligible_countries == ["SA"]
    assert analyze(title="Backend Engineer", location="Remote - Doha").eligible_countries == ["QA"]
    assert analyze(title="Backend Engineer", location="Remote - Kuwait").eligible_countries == ["KW"]


def test_not_open_to_geo_exclusion_scoped_to_clause() -> None:
    recruiter_note = analyze(
        title="Backend Engineer",
        location="Berlin, Germany",
        description="Not open to third-party recruiters. Our office is in Berlin.",
    )
    assert "DE" not in recruiter_note.excluded_countries
    assert "EU" not in recruiter_note.excluded_countries

    explicit_excl = analyze(
        title="Backend Engineer",
        location="Remote",
        description="Not open to candidates in Germany.",
    )
    assert explicit_excl.excluded_countries == ["DE"]


def test_junior_title_beats_prose_five_plus_years() -> None:
    result = analyze(
        title="Junior Software Engineer",
        description="Work alongside mentors with 5+ years of experience.",
    )
    assert result.experience_level == "entry"
    assert result.exp_source == "title"
    assert result.exp_confidence == 1.0


def test_inline_section_heading_splits_after_colon_and_pentesting_tag() -> None:
    from jobot_scraper import taxonomy

    assert "pentesting" in taxonomy._SECURITY_TAGS
    assert "pentest" not in taxonomy._SECURITY_TAGS
    result = analyze(
        title="Software Engineer",
        description="Must have: pentest experience.",
        source="greenhouse",
    )
    assert "pentesting" in result.required_skills
    assert result.role_category == "security"

    multi = analyze(
        title="Backend Engineer",
        description="Required skills: Python, Postgres. Nice to have: Go developer.",
        source="greenhouse",
    )
    assert {"python", "postgresql"} <= set(multi.required_skills)
    assert "go" in multi.optional_skills


def test_comma_in_disambiguates_india_and_indiana() -> None:
    assert detect_region("Varanasi, IN") == "india"
    assert detect_region("SomeCity, IN 221001") == "india"
    assert detect_region("SomeCity, IN (India)") == "india"
    assert detect_region("Indianapolis, IN") == "us"
    assert detect_region("SomeTown, IN 46204") == "us"
    assert detect_region("UnknownCity, IN") == "other"

