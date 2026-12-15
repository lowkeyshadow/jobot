"""Zero-AI taxonomy extraction: tags, work mode, region, role, and salary."""

from __future__ import annotations

import re
from collections.abc import Iterable
from dataclasses import dataclass, field

TAG_ALIASES: dict[str, str] = {
    # Languages / runtimes
    "python": "python",
    "django": "python",
    "flask": "python",
    "fastapi": "python",
    "pandas": "python",
    "numpy": "python",
    "javascript": "javascript",
    "node": "nodejs",
    "node.js": "nodejs",
    "nodejs": "nodejs",
    "typescript": "typescript",
    "java": "java",
    "spring": "java",
    "spring boot": "java",
    "kotlin": "kotlin",
    "swift": "swift",
    "go": "go",
    "golang": "go",
    "rust": "rust",
    "ruby": "ruby",
    "rails": "ruby",
    "php": "php",
    "laravel": "php",
    "c#": "csharp",
    ".net": "dotnet",
    "c++": "cpp",
    "scala": "scala",
    "elixir": "elixir",
    "clojure": "clojure",
    "solidity": "solidity",
    # Frontend
    "react": "react",
    "react.js": "react",
    "reactjs": "react",
    "next.js": "nextjs",
    "nextjs": "nextjs",
    "vue": "vue",
    "vue.js": "vue",
    "nuxt": "vue",
    "angular": "angular",
    "svelte": "svelte",
    "sveltekit": "svelte",
    "redux": "redux",
    "tailwind": "tailwind",
    "tailwindcss": "tailwind",
    # Mobile
    "android": "android",
    "ios": "ios",
    "flutter": "flutter",
    "react native": "react-native",
    # Data stores / infra
    "sql": "sql",
    "postgres": "postgresql",
    "postgresql": "postgresql",
    "mysql": "mysql",
    "sqlite": "sqlite",
    "mongodb": "mongodb",
    "redis": "redis",
    "elasticsearch": "elasticsearch",
    "dynamodb": "dynamodb",
    "graphql": "graphql",
    "grpc": "grpc",
    "docker": "docker",
    "kubernetes": "kubernetes",
    "k8s": "kubernetes",
    "terraform": "terraform",
    "ansible": "ansible",
    "aws": "aws",
    "gcp": "gcp",
    "azure": "azure",
    "linux": "linux",
    "kafka": "kafka",
    "rabbitmq": "rabbitmq",
    # AI / ML / data
    "pytorch": "pytorch",
    "tensorflow": "tensorflow",
    "scikit-learn": "ml",
    "sklearn": "ml",
    "machine learning": "ml",
    "deep learning": "ml",
    "nlp": "nlp",
    "computer vision": "cv",
    "llm": "llm",
    "llms": "llm",
    "rag": "llm",
    "langchain": "llm",
    "openai": "llm",
    "spark": "spark",
    "airflow": "airflow",
    "dbt": "dbt",
    "snowflake": "snowflake",
    "bigquery": "bigquery",
    "tableau": "bi",
    "looker": "bi",
}

_TAG_PATTERNS = [
    (
        re.compile(
            r"(?<![A-Za-z0-9_+#.])" + re.escape(alias) + r"(?![A-Za-z0-9_+#])",
            re.IGNORECASE,
        ),
        tag,
    )
    for alias, tag in sorted(TAG_ALIASES.items(), key=lambda item: -len(item[0]))
]

_WORK_MODE_PATTERNS: tuple[tuple[str, re.Pattern[str]], ...] = (
    ("hybrid", re.compile(r"\bhybrid\b|\bpartially remote\b|\b\d+\s*days? in[- ]office", re.I)),
    (
        "remote",
        re.compile(
            r"\bremote\b|\bwork from home\b|\bwfh\b|\btelecommut\w*\b|\bdistributed team\b",
            re.I,
        ),
    ),
    (
        "onsite",
        re.compile(r"\bon[- ]?site\b|\bin[- ]office\b|\boffice[- ]based\b|\bin[- ]person\b", re.I),
    ),
)

_REGION_KEYWORDS: tuple[tuple[str, re.Pattern[str]], ...] = (
    (
        "india",
        re.compile(
            r"\bindia\b|\bbengaluru\b|\bbangalore\b|\bmumbai\b|\bdelhi\b|\bnew delhi\b|"
            r"\bhyderabad\b|\bpune\b|\bchennai\b|\bgurgaon\b|\bgurugram\b|\bnoida\b|"
            r"\bkolkata\b|\bahmedabad\b|\bkochi\b|\bjaipur\b",
            re.I,
        ),
    ),
    (
        "us",
        re.compile(
            r"\busa\b|\bu\.s\.a?\.?\b|\bunited states\b|\bamerica\b|"
            r"\bremote\b\s*[-,/]?\s*(?:us|usa)\b|\bus[- ](?:remote|based|only)\b|"
            r"\bnew york\b|\bsan francisco\b|\bseattle\b|\baustin\b|\bboston\b|"
            r"\bchicago\b|\blos angeles\b|\bdenver\b|\batlanta\b|\bwashington\b|"
            r"\bsan jose\b|\bpalo alto\b|\bmountain view\b|\bremote[ -]usa\b",
            re.I,
        ),
    ),
    (
        "eu",
        re.compile(
            r"\beurope\b|\beuropean union\b|\beu\b|\buk\b|\bunited kingdom\b|\blondon\b|"
            r"\bgermany\b|\bberlin\b|\bmunich\b|\bfrance\b|\bparis\b|\bnetherlands\b|"
            r"\bamsterdam\b|\bspain\b|\bmadrid\b|\bbarcelona\b|\bportugal\b|\blisbon\b|"
            r"\bireland\b|\bdublin\b|\bpoland\b|\bwarsaw\b|\bsweden\b|\bstockholm\b|"
            r"\bdenmark\b|\bcopenhagen\b|\bswitzerland\b|\bzurich\b|\bitaly\b|\bmilan\b|"
            r"\bestonia\b|\btallinn\b|\bczech\b|\bprague\b|\baustria\b|\bvienna\b|"
            r"\bbelgium\b|\bbrussels\b|\bnorway\b|\boslo\b|\bfinland\b|\bhelsinki\b",
            re.I,
        ),
    ),
    (
        "apac",
        re.compile(
            r"\bapac\b|\basia\b|\bsingapore\b|\baustralia\b|\bsydney\b|\bmelbourne\b|"
            r"\bjapan\b|\btokyo\b|\bkorea\b|\bseoul\b|\bchina\b|\bshanghai\b|\bbeijing\b|"
            r"\bhong kong\b|\btaiwan\b|\bvietnam\b|\bindonesia\b|\bjakarta\b|"
            r"\bmalaysia\b|\bphilippines\b|\bthailand\b|\bbangkok\b|\bnew zealand\b|"
            r"\bauckland\b",
            re.I,
        ),
    ),
    (
        "latam",
        re.compile(
            r"\blatam\b|\blatin america\b|\bbrazil\b|\bs[aã]o paulo\b|\bargentina\b|"
            r"\bbuenos aires\b|\bmexico\b|\bmexico city\b|\bcolombia\b|\bbogot[aá]\b|"
            r"\bchile\b|\bsantiago\b|\bperu\b|\blima\b|\buruguay\b|\bmontevideo\b|"
            r"\bcosta rica\b",
            re.I,
        ),
    ),
    (
        "global",
        re.compile(r"\bglobal\b|\bworldwide\b|\banywhere\b|\bremote\b", re.I),
    ),
)

_ROLE_PATTERNS: tuple[tuple[str, re.Pattern[str]], ...] = (
    ("fullstack", re.compile(r"\bfull[ -]?stack\b", re.I)),
    (
        "ai_ml",
        re.compile(
            r"\bmachine learning\b|\bml engineer\b|\bai engineer\b|\bdeep learning\b|"
            r"\bnlp\b|\bcomputer vision\b|\bllm\b|\bdata scientist\b|\bresearch engineer\b",
            re.I,
        ),
    ),
    (
        "security",
        re.compile(
            r"\bsecurity\b|\binfosec\b|\bappsec\b|\bpenetration\b|\bcyber\b|"
            r"\bsoc analyst\b|\bcompliance engineer\b",
            re.I,
        ),
    ),
    (
        "mobile",
        re.compile(r"\bmobile\b|\bios\b|\bandroid\b|\bflutter\b|\breact native\b", re.I),
    ),
    (
        "devops",
        re.compile(
            r"\bdevops\b|\bsre\b|\bsite reliability\b|\bplatform engineer\b|"
            r"\binfrastructure engineer\b|\bcloud engineer\b|\bkubernetes\b",
            re.I,
        ),
    ),
    (
        "data",
        re.compile(
            r"\bdata engineer\b|\bdata analyst\b|\banalytics engineer\b|\bdata science\b|"
            r"\bbusiness intelligence\b|\betl\b|\bdata warehouse\b|\bbi developer\b",
            re.I,
        ),
    ),
    (
        "frontend",
        re.compile(r"\bfront[ -]?end\b|\bui engineer\b|\bweb developer\b|\breact developer\b", re.I),
    ),
    (
        "backend",
        re.compile(
            r"\bback[ -]?end\b|\bserver[ -]?side\b|\bapi engineer\b|\bsoftware engineer\b",
            re.I,
        ),
    ),
    (
        "product",
        re.compile(r"\bproduct manager\b|\bproduct owner\b|\bproduct lead\b|\bproduct designer\b", re.I),
    ),
)

_FRONTEND_TAGS = frozenset({"react", "nextjs", "vue", "angular", "svelte", "javascript", "typescript"})
_BACKEND_TAGS = frozenset({"python", "java", "go", "rust", "nodejs", "ruby", "php", "csharp", "cpp"})

_CURRENCY_SYMBOLS = {"$": "USD", "€": "EUR", "£": "GBP", "₹": "INR", "¥": "JPY"}
_CURRENCY_CODES = frozenset(
    {"usd", "eur", "gbp", "inr", "cad", "aud", "jpy", "chf", "sgd", "brl", "mxn", "rub", "pln"}
)
_CUR = r"[$€£₹¥]|\b(?:usd|eur|gbp|inr|cad|aud|jpy|chf|sgd|brl|mxn|rub|pln)\b"
_NUM = r"\d[\d,]*(?:\.\d+)?"
_RANGE_RE = re.compile(
    rf"(?P<c1>{_CUR})?\s*(?P<n1>{_NUM})\s*(?P<k1>[kKmM])?\s*"
    rf"(?:-|–|—|to|until)\s*"
    rf"(?P<c2>{_CUR})?\s*(?P<n2>{_NUM})\s*(?P<k2>[kKmM])?",
    re.I,
)
_SINGLE_RE = re.compile(
    rf"(?P<c>{_CUR})\s*(?P<n>{_NUM})\s*(?P<k>[kKmM])?|"
    rf"(?P<n2>{_NUM})\s*(?P<k2>[kKmM])\s*(?P<c2>{_CUR})",
    re.I,
)
_HOURLY_RE = re.compile(r"per\s+hour|/\s*(?:hr|hour)|hourly", re.I)


@dataclass
class TaxonomyResult:
    tags: list[str] = field(default_factory=list)
    work_mode: str = "unknown"
    region: str = "global"
    role_category: str = "other"
    salary_min: int | None = None
    salary_max: int | None = None
    salary_currency: str | None = None


def extract_tags(text: str) -> list[str]:
    if not text:
        return []
    found: set[str] = set()
    for pattern, tag in _TAG_PATTERNS:
        if pattern.search(text):
            found.add(tag)
    return sorted(found)


def detect_work_mode(text: str) -> str:
    if not text:
        return "unknown"
    for mode, pattern in _WORK_MODE_PATTERNS:
        if pattern.search(text):
            return mode
    return "unknown"


def detect_region(location: str, description: str = "") -> str:
    combined = " ".join(part for part in (location, description) if part)
    if not combined:
        return "global"
    for region, pattern in _REGION_KEYWORDS:
        if pattern.search(combined):
            return region
    return "other" if location and location.strip() else "global"


def detect_role_category(title: str, tags: Iterable[str], text: str = "") -> str:
    haystack = " ".join(part for part in (title, text) if part)
    for role, pattern in _ROLE_PATTERNS:
        if pattern.search(haystack):
            if role == "backend" and re.search(r"\bsoftware engineer\b", title, re.I):
                break
            return role
    tag_set = set(tags)
    frontend = bool(tag_set & _FRONTEND_TAGS)
    backend = bool(tag_set & _BACKEND_TAGS)
    if frontend and backend:
        return "fullstack"
    if frontend:
        return "frontend"
    if backend:
        return "backend"
    if tag_set & {"llm", "ml", "pytorch", "tensorflow", "nlp", "cv"}:
        return "ai_ml"
    if tag_set & {"kubernetes", "terraform", "docker", "aws", "gcp", "azure"}:
        return "devops"
    return "other"


def _currency_from(token: str | None) -> str | None:
    if not token:
        return None
    cleaned = token.strip()
    if cleaned in _CURRENCY_SYMBOLS:
        return _CURRENCY_SYMBOLS[cleaned]
    lowered = cleaned.lower()
    return lowered.upper() if lowered in _CURRENCY_CODES else None


def _to_int(number: str, suffix: str | None) -> int:
    value = float(number.replace(",", ""))
    if suffix:
        if suffix.lower() == "k":
            value *= 1_000
        elif suffix.lower() == "m":
            value *= 1_000_000
    return int(round(value))


def _annualize(value: int, text: str) -> int:
    if value < 1_000 and _HOURLY_RE.search(text):
        return value * 2_080
    return value


_MAX_SALARY_DEFAULT = 100_000_000
_MAX_MAJOR_CURRENCY_SALARY = 5_000_000
_MAJOR_CURRENCIES = frozenset({"USD", "EUR", "GBP", "CAD", "AUD", "CHF", "SGD"})


def _is_plausible_salary(lower: int, upper: int, currency: str | None) -> bool:
    if lower < 0 or upper < 0 or upper > _MAX_SALARY_DEFAULT:
        return False
    return not (currency in _MAJOR_CURRENCIES and upper > _MAX_MAJOR_CURRENCY_SALARY)


def parse_salary(text: str) -> tuple[int | None, int | None, str | None]:
    """Parse the first plausible salary range into (min, max, currency)."""

    if not text:
        return None, None, None
    range_match = _RANGE_RE.search(text)
    if range_match:
        first = _to_int(range_match.group("n1"), range_match.group("k1"))
        second = _to_int(range_match.group("n2"), range_match.group("k2"))
        if first >= 100 or second >= 100:
            currency = (
                _currency_from(range_match.group("c1"))
                or _currency_from(range_match.group("c2"))
                or _detect_currency(text)
            )
            lower, upper = sorted((_annualize(first, text), _annualize(second, text)))
            if _is_plausible_salary(lower, upper, currency):
                return lower, upper, currency
    single = _SINGLE_RE.search(text)
    if single:
        number = single.group("n") or single.group("n2")
        suffix = single.group("k") or single.group("k2")
        if number is None:
            return None, None, None
        value = _to_int(number, suffix)
        hourly = bool(_HOURLY_RE.search(text))
        if value < 100 and not hourly:
            return None, None, None
        if value < 1_000 and not suffix and not hourly:
            return None, None, None
        currency = (
            _currency_from(single.group("c"))
            or _currency_from(single.group("c2"))
            or _detect_currency(text)
        )
        annual = _annualize(value, text)
        if _is_plausible_salary(annual, annual, currency):
            return annual, annual, currency
    return None, None, None


def _detect_currency(text: str) -> str | None:
    for symbol, code in _CURRENCY_SYMBOLS.items():
        if symbol in text:
            return code
    for match in re.finditer(_CUR, text, re.I):
        code = _currency_from(match.group(0))
        if code:
            return code
    return None


def analyze(
    *,
    title: str,
    location: str = "",
    description: str = "",
    base_tags: Iterable[str] | None = None,
) -> TaxonomyResult:
    tag_text = " ".join(part for part in (title, description) if part)
    tags = set(extract_tags(tag_text))
    for item in base_tags or []:
        cleaned = str(item).strip().lower()
        if cleaned:
            tags.add(cleaned)
    ordered = sorted(tags)
    mode_text = " ".join(part for part in (title, location, description) if part)
    salary_min, salary_max, salary_currency = parse_salary(mode_text)
    return TaxonomyResult(
        tags=ordered,
        work_mode=detect_work_mode(mode_text),
        region=detect_region(location, description),
        role_category=detect_role_category(title, ordered, description),
        salary_min=salary_min,
        salary_max=salary_max,
        salary_currency=salary_currency,
    )
