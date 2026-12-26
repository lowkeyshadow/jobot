"""Zero-AI taxonomy extraction: tags, work mode, region, role, and salary."""

from __future__ import annotations

import re
from collections.abc import Iterable
from dataclasses import dataclass, field
from urllib.parse import urlsplit

TAG_ALIASES: dict[str, str] = {
    # Languages / runtimes
    "python": "python",
    "django": "django",
    "flask": "flask",
    "fastapi": "fastapi",
    "pandas": "python",
    "numpy": "python",
    "javascript": "javascript",
    "node": "nodejs",
    "node.js": "nodejs",
    "nodejs": "nodejs",
    "typescript": "typescript",
    "java": "java",
    "spring": "spring",
    "spring boot": "spring-boot",
    "kotlin": "kotlin",
    "swift": "swift",
    "swiftui": "swiftui",
    "golang": "go",
    "rust": "rust",
    "ruby": "ruby",
    "rails": "rails",
    "php": "php",
    "laravel": "laravel",
    "c#": "csharp",
    ".net": "dotnet",
    "c++": "cpp",
    "scala": "scala",
    "elixir": "elixir",
    "clojure": "clojure",
    "solidity": "solidity",
    # Web3 / crypto / blockchain
    "web3": "web3",
    "blockchain": "blockchain",
    "crypto": "crypto",
    "cryptocurrency": "crypto",
    "ethereum": "ethereum",
    "evm": "evm",
    "solana": "solana",
    "defi": "defi",
    "smart contract": "smart-contract",
    "smart contracts": "smart-contract",
    "foundry": "foundry",
    "hardhat": "hardhat",
    "wagmi": "wagmi",
    "viem": "viem",
    "zero knowledge": "zero-knowledge",
    "zk": "zk",
    "rollup": "rollup",
    "layer 2": "layer-2",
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
    "webgl": "webgl",
    "design system": "design-systems",
    "design systems": "design-systems",
    "a11y": "accessibility",
    "accessibility": "accessibility",
    "vite": "vite",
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
    "clickhouse": "clickhouse",
    "vector database": "vector-db",
    "vector db": "vector-db",
    "vectordb": "vector-db",
    "dynamodb": "dynamodb",
    "graphql": "graphql",
    "grpc": "grpc",
    "rest api": "rest-api",
    "restful api": "rest-api",
    "restful": "rest-api",
    "microservice": "microservices",
    "microservices": "microservices",
    "websocket": "websockets",
    "websockets": "websockets",
    "docker": "docker",
    "kubernetes": "kubernetes",
    "k8s": "kubernetes",
    "terraform": "terraform",
    "ansible": "ansible",
    "aws": "aws",
    "gcp": "gcp",
    "azure": "azure",
    "cloudflare": "cloudflare",
    "vercel": "vercel",
    "serverless": "serverless",
    "observability": "observability",
    "networking": "networking",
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
    "langchain": "llm",
    "openai": "llm",
    "ai agent": "ai-agents",
    "ai agents": "ai-agents",
    "mlops": "mlops",
    "data engineering": "data-engineering",
    "data engineer": "data-engineering",
    "spark": "spark",
    "airflow": "airflow",
    "dbt": "dbt",
    "snowflake": "snowflake",
    "bigquery": "bigquery",
    "tableau": "bi",
    "looker": "bi",
    # Security
    "appsec": "appsec",
    "infosec": "infosec",
    "penetration testing": "pentesting",
    "penetration test": "pentesting",
    "pen test": "pentesting",
    "pentest": "pentesting",
    "devsecops": "devsecops",
    "cryptography": "cryptography",
    "compliance": "compliance",
    # Domain / verticals
    "fintech": "fintech",
    "fin tech": "fintech",
    "devtools": "devtools",
    "dev tools": "devtools",
    "saas": "saas",
    "healthtech": "healthtech",
    "health tech": "healthtech",
    "edtech": "edtech",
    "ed tech": "edtech",
    "ecommerce": "ecommerce",
    "e-commerce": "ecommerce",
    "gaming": "gaming",
    "game development": "gaming",
    "robotics": "robotics",
    "climate": "climate",
    "climate tech": "climate",
    "open source": "open-source",
    "opensource": "open-source",
    # Engineering focus
    "distributed system": "distributed-systems",
    "distributed systems": "distributed-systems",
    "platform": "platform",
    "embedded": "embedded",
    "systems": "systems",
    "performance": "performance",
    "qa automation": "qa-automation",
    "quality assurance": "qa-automation",
    # Work style & perks
    "async": "async",
    "equity": "equity",
    "visa sponsorship": "visa-sponsorship",
    "visa sponsor": "visa-sponsorship",
    "early stage": "early-stage",
    "early-stage": "early-stage",
    "founding engineer": "founding-engineer",
    "relocation": "relocation",
    "relocate": "relocation",
    "relocation assistance": "relocation",
    "4 day week": "4-day-week",
    "four day week": "4-day-week",
    "4-day week": "4-day-week",
    "4-day work week": "4-day-week",
}

# Specific framework/tool tags imply their parent language/ecosystem tag(s).
IMPLIED_TAGS: dict[str, list[str]] = {
    "django": ["python"],
    "flask": ["python"],
    "fastapi": ["python"],
    "spring": ["java"],
    "spring-boot": ["java"],
    "rails": ["ruby"],
    "laravel": ["php"],
    "nextjs": ["react"],
    "react-native": ["react"],
    "swiftui": ["swift", "ios"],
    "rag": ["llm"],
}

# Generic job tags that are kept in ``tags`` but must not be treated as
# technical skills (and therefore must not drive role classification).
_NON_TECH_SKILL_TAGS = frozenset(
    {
        "equity",
        "performance",
        "systems",
        "platform",
        "async",
        "visa-sponsorship",
        "early-stage",
        "founding-engineer",
        "relocation",
        "4-day-week",
        "open-source",
        "fintech",
        "devtools",
        "saas",
        "healthtech",
        "edtech",
        "ecommerce",
        "gaming",
        "robotics",
        "climate",
        "compliance",
        "b2b",
        "early-career",
        "new-grad",
        "international",
    }
)

# Short acronyms are matched case-sensitively (uppercase only) so common
# English words (e.g. "rag", "sdk") do not false-positive.
_ACRONYM_ITEMS: tuple[tuple[str, str], ...] = (
    ("RAG", "rag"),
    ("SRE", "sre"),
    ("IAM", "iam"),
    ("SDK", "sdk"),
    ("SOC2", "soc2"),
    ("B2B", "b2b"),
    ("CI/CD", "ci-cd"),
)
_ACRONYM_TAG_PATTERNS: tuple[tuple[re.Pattern[str], str], ...] = tuple(
    (
        re.compile(rf"\b{re.escape(acronym)}\b"),
        tag,
    )
    for acronym, tag in _ACRONYM_ITEMS
)

_TAG_PATTERNS: list[tuple[re.Pattern[str], str]] = [
    (
        re.compile(
            r"(?<![A-Za-z0-9_+#.])" + re.escape(alias) + r"(?![A-Za-z0-9_+#])",
            re.IGNORECASE,
        ),
        tag,
    )
    for alias, tag in sorted(TAG_ALIASES.items(), key=lambda item: -len(item[0]))
]

# Pre-computed (alias, pattern, tag) entries used by extract_tags for cheap
# alias pre-filtering before running the (expensive) regex search.
_TAG_ENTRIES: tuple[tuple[str, re.Pattern[str], str], ...] = tuple(
    (alias.lower(), pattern, tag)
    for (pattern, tag), alias in zip(
        _TAG_PATTERNS, sorted(TAG_ALIASES, key=lambda key: -len(key)), strict=True
    )
)
_ACRONYM_ENTRIES: tuple[tuple[str, re.Pattern[str], str], ...] = tuple(
    (acronym, pattern, tag)
    for (pattern, tag), (acronym, _) in zip(
        _ACRONYM_TAG_PATTERNS, _ACRONYM_ITEMS, strict=True
    )
)

_ALPHA_APOS_RE = re.compile(r"[A-Za-z']+")
_SLASHES_RE = re.compile(r"/+")
_HYBRID_WORD_RE = re.compile(r"\bhybrid\b", re.I)
_HYBRID_FOLLOWER_RE = re.compile(r"\s*(?:[-/]\s*)?([A-Za-z][A-Za-z0-9+]*)")
_HYBRID_DEFINITE_RE = re.compile(r"\bpartially remote\b|\b\d+\s*days? in[- ]office", re.I)
_HYBRID_NEGATIONS = frozenset({"no", "not", "without", "unlike", "non"})
_HYBRID_TECH_FOLLOWERS = frozenset(
    {
        "cloud",
        "clouds",
        "search",
        "architecture",
        "architectures",
        "app",
        "apps",
        "mobile",
        "database",
        "databases",
        "model",
        "models",
        "ai",
        "ml",
        "infra",
        "infrastructure",
        "infrastructures",
        "storage",
        "retrieval",
        "inference",
        "system",
        "systems",
        "network",
        "networks",
        "networking",
        "vector",
        "vectors",
        "approach",
        "approaches",
    }
)

_WORK_MODE_PATTERNS: tuple[tuple[str, re.Pattern[str]], ...] = (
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

_INDIA_LOCATION_TOKENS: tuple[str, ...] = (
    "india",
    "dehradun",
    "rishikesh",
    "roorkee",
    "haridwar",
    "haldwani",
    "uttarakhand",
    "mohali",
    "trichy",
    "warangal",
    "manipal",
    "pilani",
    "vellore",
    "guwahati",
    "bhubaneswar",
    "surat",
    "nagpur",
    "lucknow",
    "patna",
    "bhopal",
    "mysuru",
    "mangalore",
    "himachal pradesh",
    "kerala",
    "gujarat",
    "rajasthan",
    "punjab",
    "andhra pradesh",
    "bengaluru",
    "bangalore",
    "mumbai",
    "delhi",
    "new delhi",
    "hyderabad",
    "pune",
    "chennai",
    "gurgaon",
    "gurugram",
    "noida",
    "kolkata",
    "ahmedabad",
    "kochi",
    "jaipur",
    "chandigarh",
    "indore",
    "coimbatore",
    "trivandrum",
    "thiruvananthapuram",
    "karnataka",
    "maharashtra",
    "telangana",
    "tamil nadu",
    "varanasi",
    "prayagraj",
    "allahabad",
    "gorakhpur",
    "kanpur",
    "agra",
    "bareilly",
    "moradabad",
    "aligarh",
    "jhansi",
    "meerut",
    "ayodhya",
    "raipur",
    "ranchi",
    "jamshedpur",
    "gaya",
    "muzaffarpur",
    "siliguri",
    "shillong",
    "imphal",
    "kohima",
    "dimapur",
    "silchar",
    "dibrugarh",
    "jorhat",
    "uttar pradesh",
)
_INDIANA_LOCATION_TOKENS: tuple[str, ...] = (
    "indiana",
    "indianapolis",
    "fort wayne",
    "south bend",
    "bloomington",
    "evansville",
    "terre haute",
    "muncie",
    "lafayette",
    "elkhart",
    "hammond",
    "gary",
    "kokomo",
    "anderson",
    "greenwood",
    "fishers",
    "carmel",
)
_LOCATION_INDIA_RE = re.compile(
    r"\b(?:" + "|".join(re.escape(token) for token in _INDIA_LOCATION_TOKENS) + r")\b|"
    r"\bindian standard time\b|(?:gmt|utc)\s*\+\s*5:?30",
    re.I,
)
_LOCATION_INDIA_TZ_RE = re.compile(r"\bIST\b")
_LOCATION_US_RE = re.compile(
    r"\busa\b|\bunited states\b|\bnorth america\b|\bcanada\b|"
    r"(?<![A-Za-z0-9])u\.s\.(?:a\.?)?(?![A-Za-z0-9])|"
    r"\bus\b|\bremote\s+in\s+(?:the\s+)?us\b|\bus\s*[-,/]\s*remote\b|"
    r"\bnew york\b|\bnyc\b|\bbrooklyn\b|\bmanhattan\b|\bsan francisco\b|\bsf\b|"
    r"\bbay area\b|\bsilicon valley\b|\bseattle\b|\baustin\b|\bboston\b|"
    r"\bchicago\b|\blos angeles\b|\bdenver\b|\batlanta\b|\bwashington\b|"
    r"\bmiami\b|\bdallas\b|\bhouston\b|\bphoenix\b|\bportland\b|\bsan diego\b|"
    r"\bsan jose\b|\bpalo alto\b|\bmountain view\b|\bmenlo park\b|\bsunnyvale\b|"
    r"\btoronto\b|\bvancouver\b|\bmontreal\b|\bottawa\b|\bcalgary\b|\bwaterloo\b|"
    r"\b(?:pst|pdt|edt|cst|cdt|mst|mdt)\b|\best(?!\.?\s*(?:\d{4}|[$€£₹]))\b",
    re.I,
)
_US_STATE_CODE_RE = re.compile(
    r",\s*(?:AL|AK|AZ|AR|CA|CO|CT|DC|DE|FL|GA|HI|ID|IL|IA|KS|KY|LA|ME|MD|MA|MI|MN|"
    r"MS|MO|MT|NE|NV|NH|NJ|NM|NY|NC|ND|OH|OK|OR|PA|RI|SC|SD|TN|TX|UT|VT|VA|WA|WV|WI|WY)"
    r"(?![A-Za-z0-9])"
)
# ``, IN`` is ambiguous: Indiana (US) vs India (ISO code). Context decides.
_COMMA_IN_RE = re.compile(r",\s*IN(?![A-Za-z0-9])")
_INDIA_CONTEXT_RE = re.compile(r"\bindia\b|\bindian\b", re.I)
_INDIANA_LOCATION_RE = re.compile(
    r"\b(?:" + "|".join(re.escape(token) for token in _INDIANA_LOCATION_TOKENS) + r")\b",
    re.I,
)
_INDIA_PIN_AFTER_IN_RE = re.compile(r",\s*IN(?![A-Za-z0-9])\s*\d{6}\b")
_US_ZIP_AFTER_IN_RE = re.compile(r",\s*IN(?![A-Za-z0-9])\s*\d{5}(?:-\d{4})?\b")
_LOCATION_EU_RE = re.compile(
    r"\beurope\b|\beuropean union\b|\beu\b|\bemea\b|\buk\b|\bunited kingdom\b|"
    r"\bgreat britain\b|\bengland\b|\bscotland\b|\bwales\b|\blondon\b|"
    r"\bmanchester\b|\bedinburgh\b|\bbristol\b|"
    r"\bgermany\b|\bberlin\b|\bmunich\b|\bfrankfurt\b|\bhamburg\b|\bcologne\b|\bstuttgart\b|"
    r"\bfrance\b|\bparis\b|\blyon\b|\bnetherlands\b|\bamsterdam\b|\brotterdam\b|\butrecht\b|"
    r"\bspain\b|\bmadrid\b|\bbarcelona\b|\bportugal\b|\blisbon\b|\bporto\b|"
    r"\bireland\b|\bdublin\b|\bpoland\b|\bwarsaw\b|\bkrakow\b|\bwroclaw\b|"
    r"\bsweden\b|\bstockholm\b|\bdenmark\b|\bcopenhagen\b|\bswitzerland\b|\bzurich\b|"
    r"\bgeneva\b|\bbasel\b|\bitaly\b|\bmilan\b|\brome\b|\bestonia\b|\btallinn\b|"
    r"\bczech\b|\bczechia\b|\bprague\b|\baustria\b|\bvienna\b|\bbelgium\b|\bbrussels\b|"
    r"\bnorway\b|\boslo\b|\bfinland\b|\bhelsinki\b|\bromania\b|\bbucharest\b|"
    r"\bhungary\b|\bbudapest\b|\bgreece\b|\bathens\b|\bluxembourg\b|"
    r"\bcet\b|\bcest\b|\bbst\b",
    re.I,
)
_LOCATION_APAC_RE = re.compile(
    r"\bapac\b|\basia\b|\basia[- ]pacific\b|\bsingapore\b|\baustralia\b|\bsydney\b|"
    r"\bmelbourne\b|\bbrisbane\b|\bperth\b|\badelaide\b|\bjapan\b|\btokyo\b|\bosaka\b|"
    r"\bkorea\b|\bsouth korea\b|\bseoul\b|\bchina\b|\bshanghai\b|\bbeijing\b|"
    r"\bhong kong\b|\btaiwan\b|\btaipei\b|\bvietnam\b|\bho chi minh\b|\bhanoi\b|"
    r"\bindonesia\b|\bjakarta\b|\bmalaysia\b|\bkuala lumpur\b|\bphilippines\b|\bmanila\b|"
    r"\bthailand\b|\bbangkok\b|\bnew zealand\b|\bauckland\b|\bwellington\b|"
    r"\b(?:aest|aedt|jst|sgt|hkt|kst|nzst)\b",
    re.I,
)
_LOCATION_LATAM_RE = re.compile(
    r"\blatam\b|\blatin america\b|\bsouth america\b|\bcentral america\b|"
    r"\bbrazil\b|\bs[aã]o paulo\b|\brio de janeiro\b|\bcuritiba\b|\bflorian[oó]polis\b|"
    r"\bargentina\b|\bbuenos aires\b|\bmexico\b|\bmexico city\b|\bguadalajara\b|\bmonterrey\b|"
    r"\bcolombia\b|\bbogot[aá]\b|\bmedell[ií]n\b|\bchile\b|\bsantiago\b|"
    r"\bperu\b|\blima\b|\buruguay\b|\bmontevideo\b|\bcosta rica\b|\becuador\b|\bpanama\b",
    re.I,
)
_GLOBAL_LOCATION_RE = re.compile(
    r"\b(?:worldwide|global|anywhere|work from anywhere|international)\b",
    re.I,
)
_GENERIC_REMOTE_RE = re.compile(
    r"^\s*(?:fully|100%|all)?\s*"
    r"(?:remote(?:[- ](?:first|friendly|only|ok))?|work from home|wfh|telecommute|virtual|distributed(?:\s+team)?)"
    r"(?:\s*[/,&\-|()]+\s*(?:fully|100%)?\s*"
    r"(?:remote(?:[- ](?:first|friendly|only|ok))?|work from home|wfh|telecommute|virtual|distributed(?:\s+team)?|flexible))*"
    r"[.\s()-]*$",
    re.I,
)
_OTHER_GEO_RE = re.compile(
    r"\b(?:uae|united arab emirates|dubai|abu dhabi|sharjah|ksa|saudi arabia|riyadh|jeddah|"
    r"qatar|doha|kuwait|bahrain|oman|jordan|amman|lebanon|beirut|middle east|mena|"
    r"africa|south africa|cape town|johannesburg|nigeria|lagos|kenya|nairobi|egypt|cairo|"
    r"morocco|casablanca|ghana|accra|tunisia|ethiopia|rwanda|israel|tel aviv|jerusalem|"
    r"turkey|t[uü]rkiye|istanbul|ankara|russia|moscow|kazakhstan)\b",
    re.I,
)

# Description-level checks intentionally match only explicit candidate restrictions or timezones,
# never casual company HQ mentions like "Our HQ is in San Francisco".
_DESC_RESTRICTION_RE = re.compile(
    r"(?:"
    r"(?:must|should|need\s+to|required\s+to)\s+be\s+(?:located|based|residing)\s+in|"
    r"(?:candidates?|applicants?|engineers?|developers?|you|role|position)\s+"
    r"(?:must\s+be\s+|should\s+be\s+|are\s+|is\s+)?(?:located|based)\s+in|"
    r"\b(?:located|based)\s+in|"
    r"\b(?:must\s+)?reside\s+in|"
    r"\bresidents?\s+(?:of|in)|"
    r"\b(?:work\s+authorization|authorized\s+to\s+work|eligible\s+to\s+work|right\s+to\s+work|work\s+permit)\s+(?:in|for)"
    r")\s+(?P<geo>[^.;\n<>]{1,60})",
    re.I,
)
_DESC_ONLY_RE = re.compile(
    r"\b(?P<geo>(?:[A-Za-z.]{2,20}\s+){0,2}[A-Za-z.]{2,20})[- ]only\b",
    re.I,
)
_HQ_PREFIX_RE = re.compile(
    r"\b(?:hq|headquarters|headquartered|offices?|company|startup|firm|org|organization|"
    r"team|we|founded)\s*(?:is|are)?\s*$",
    re.I,
)
_DESC_INDIA_TZ_RE = re.compile(
    r"\bist\s*(?:time\s*zone|timezone|hours?|overlap|only)\b|"
    r"\b(?:time\s*zone|timezone|tz)\s*(?::|is|of|in)?\s*ist\b|"
    r"(?:gmt|utc)\s*\+\s*5:?30|\bindian standard time\b",
    re.I,
)
_DESC_US_TZ_UPPER_RE = re.compile(r"\b(?:PST|PDT|EST|EDT|CST|CDT|MST|MDT)\b")
_DESC_US_TZ_CTX_RE = re.compile(
    r"\b(?:pst|pdt|est|edt|cst|cdt|mst|mdt)\s*"
    r"(?:/\s*(?:pst|pdt|est|edt|cst|cdt|mst|mdt)|time\s*zone|timezone|hours?|overlap|only)\b",
    re.I,
)
_DESC_EU_TZ_RE = re.compile(
    r"\b(?:cet|cest)\b|\bbst\s*(?:time\s*zone|timezone|hours?|overlap|only)\b",
    re.I,
)
_DESC_EU_TZ_UPPER_RE = re.compile(r"\bBST\b")
_DESC_APAC_TZ_UPPER_RE = re.compile(r"\b(?:AEST|AEDT|JST|SGT|HKT|KST|NZST)\b")

_EXP_INTERN_RE = re.compile(r"\b(?:intern|internship|interns|co-?op|apprentice(?:ship)?)\b", re.I)
_EXP_SENIOR_RE = re.compile(
    r"\b(?:s[eê]nior|staff|principal|lead|architect|director|chief|cto|cfo|coo|counsel|"
    r"general\s+counsel|distinguished|fellow|founding|especialista)\b"
    r"|\bengineering\s+manager\b|\bmanager,\s*(?:software|machine learning|engineering|sales|s&o|people|media)"
    r"|\bexpert\s+(?:site|software|backend|frontend|fullstack|full-stack|devops|security|data|ml|ai)\b"
    r"|\bsr(?![A-Za-z0-9])"
    r"|\bhead\s+of\b"
    r"|\bvp\b|\b(?:evp|svp|avp)\b"
    r"|\bvice\s+president\b"
    r"|\b(?:sde|swe)\b\s*[- ]?(?:iii|iv)\b"
    r"|\bL[5-7]\b|\bE[5-6]\b",
    re.I,
)
_EXP_FRESHER_TITLE_RE = re.compile(
    r"\bfreshers?\b|\bnew\s+grad(?:uate)?\b|"
    r"\buniversity\s+grad(?:uate)?\b|\bcollege\s+grad(?:uate)?\b|"
    r"\bgraduate\s+(?:software|engineer|developer|analyst|data|product)\b|"
    r"\btrainee\b",
    re.I,
)
_EXP_ENTRY_TITLE_RE = re.compile(
    r"\b(?:junior|entry[- ]level|early[- ]career|rotational)\b"
    r"|\bjr(?![A-Za-z0-9])"
    r"|\bassociate\s+(?:software|backend|frontend|fullstack|full-stack|data|platform|product)\b"
    r"|\bassociate\s+(?:[\w&,-]+\s+){0,3}manager\b"
    r"|\b(?:(?:software|backend|frontend|fullstack|full-stack|data|platform)\s+"
    r"(?:engineer|developer)|product\s+manager|implementation\s+specialist|"
    r"technical\s+support\s+engineer)\s+(?:i|1)\b"
    r"|\b(?:software\s+development\s+engineer|technical\s+support\s+engineer)\s*"
    r"(?:\(\s*L2\s*\)|2\b)"
    r"|\bswe\s*[- ]?(?:i|1)\b|\bsde\s*[- ]?(?:i|1)\b|\bl3\b",
    re.I,
)
_EXP_JUNIOR_MID_TITLE_RE = re.compile(
    r"\bmanager\s*(?:ii|2)\b|\b(?:customer\s+success|account)\s+manager\s+ii\b",
    re.I,
)
_EXP_MID_TITLE_RE = re.compile(r"\b(?:mid[- ]?level|medior)\b", re.I)
_PRODUCT_NOUN_MANAGER_RE = re.compile(
    r"\b(?:campaign|ads|package|secrets?|tag|certificate|cluster|queue|window)\s+manager\b",
    re.I,
)

_EXP_FRESHER_DESC_RE = re.compile(
    r"\bno\s+(?:prior\s+|previous\s+)?experience(?:\s+(?:required|needed|necessary))?\b|"
    r"\bnew\s+grad(?:uate)?s?\b|\bfreshers?\b|"
    r"\buniversity\s+grad(?:uate)?\b|\brecent\s+grad(?:uate)?\b",
    re.I,
)
_EXP_ENTRY_DESC_RE = re.compile(r"\bentry[- ]level\b|\bearly[- ]career\b", re.I)
_EXP_NEGATED_ENTRY_RE = re.compile(r"\b(?:not|no)\s+(?:an?\s+)?(?:entry[- ]level|new\s+grad)\b", re.I)
_EXP_COMPANY_AGE_RE = re.compile(
    r"\b(?:founded|established|started|launched|created|built|incorporated|operating|"
    r"in\s+business|serving\s+\w+)\s+(?:for\s+)?(?:over\s+|nearly\s+|about\s+|around\s+|more\s+than\s+)?"
    r"\d{1,3}\s*(?:\+|[-–]\s*\d{1,3})?\s*years?(?:\s+ago)?\b|"
    r"\b\d{1,3}\s*(?:\+\s*)?years?\s+ago\b|"
    r"\b\d{1,3}\s*[-– ]?\s*year\s+(?:vesting|cliff|runway|roadmap|anniversary|history|warranty|contract|lease)\b",
    re.I,
)
_EXP_RANGE_OR_PLUS_RE = re.compile(
    r"(?P<low>\d{1,2})\s*(?:(?:-|–|—|to)\s*(?P<high>\d{1,2})\s*(?P<plus_r>\+)?|(?P<plus>\+))\s*"
    r"(?:years?|yrs?)\b",
    re.I,
)
_EXP_SINGLE_YEARS_RE = re.compile(
    r"(?:(?P<ctx_pre>\b(?:minimum|at\s+least|requires?|require|with|experience\s*(?::|of)?)\s+))?"
    r"(?P<years>\d{1,2})\s*(?:years?|yrs?)"
    r"(?P<ctx_post>\s+(?:of\s+)?(?:[A-Za-z]+\s+){0,3}(?:experience|exp)\b)?",
    re.I,
)
_EXP_LEVEL_RANK = {
    "unspecified": 0,
    "fresher": 1,
    "entry": 2,
    "junior_mid": 3,
    "mid": 4,
    "senior": 5,
}

_ROLE_PATTERNS: tuple[tuple[str, re.Pattern[str]], ...] = (
    ("fullstack", re.compile(r"\bfull[ -]?stack\b", re.I)),
    (
        "ai_ml",
        re.compile(
            r"\bmachine learning\b|\bml engineer\b|\bai engineer\b|\bdeep learning\b|"
            r"\bnlp\b|\bcomputer vision\b|\bllm\b|\bdata scientist\b|\bresearch engineer\b|"
            r"\bsignal processing\b|\balgorithm\b.*\bresearcher\b|\bai solution architect\b|"
            r"\bcientista de dados\b|\bresearch scientist\b|\bapplied ai\b|"
            r"\bmember of technical staff\b.*\bai\b|\bai\b.*\bmember of technical staff\b",
            re.I,
        ),
    ),
    (
        "security",
        re.compile(
            r"\bsecurity\b|\bcybersecurity\b|\binfosec\b|\bappsec\b|\bpenetration\b|\bcyber\b|"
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
            r"\bdevops\b|\bsre\b|\bsite reliability\b|\breliability engineer(?:ing)?\b|"
            r"\bplatform engineer\b|\binfrastructure engineer\b|\bcloud engineer\b|"
            r"\bkubernetes\b|\bobservability\b|\bnetwork engineer\b|"
            r"\binfrastructure support engineer\b|\bsystems?\s+administrator\b|\bsysadmin\b",
            re.I,
        ),
    ),
    (
        "data",
        re.compile(
            r"\bdata engineering\b|\bdata engineer\b|\bdata pipelines?\b|\bdata analyst\b|"
            r"\banalytics engineer\b|\bdata science\b|\bbusiness intelligence\b|\betl\b|"
            r"\bdata warehouse\b|\bbi developer\b",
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
    experience_level: str = "unspecified"
    salary_min: int | None = None
    salary_max: int | None = None
    salary_currency: str | None = None
    years_min: int | None = None
    years_max: int | None = None
    required_skills: list[str] = field(default_factory=list)
    optional_skills: list[str] = field(default_factory=list)
    education_req: str = "none"
    salary_status: str = "unknown"
    quality_score: int = 70
    quality_flags: list[str] = field(default_factory=list)
    source_reliability: int = 70
    functional_area: str = "other"
    role_confidence: float = 0.0
    role_source: str = "fallback"
    role_reason: str = ""
    geo_scope: str = "remote_unknown"
    eligible_countries: list[str] = field(default_factory=list)
    geo_confidence: float = 0.0
    geo_reason: str = ""
    excluded_countries: list[str] = field(default_factory=list)
    exp_confidence: float = 0.0
    exp_source: str = "unspecified"


_GO_WORD_RE = re.compile(r"\bGo\b")
_GO_FOLLOWER_RE = re.compile(r"\s*(?:[-/()]?\s*)?([A-Za-z][A-Za-z0-9]*)")
_GO_TECH_FOLLOWERS = frozenset(
    {
        "developer",
        "engineer",
        "engineers",
        "backend",
        "frontend",
        "services",
        "service",
        "platform",
        "programming",
        "language",
        "team",
        "stack",
        "designer",
        "architect",
        "architects",
    }
)
_GO_TECH_BEFORE = frozenset({"in", "with", "using", "via", "and", "or", "by"})
_GO_TECH_AFTER_WORDS = frozenset({"and", "or", "plus", "with", "in", "using", "via"})


def _is_technical_go_context(text: str, match: re.Match[str]) -> bool:
    """Return True when a capital ``Go`` token appears in a technical context."""

    start, end = match.span()
    before = text[:start]
    after = text[end:]
    pre_words = _ALPHA_APOS_RE.findall(before)
    if pre_words and pre_words[-1].lower() in _GO_TECH_BEFORE:
        return True
    if before.rstrip().endswith((":", "(", "[", ";", "-", "—")):
        return True
    follower = _GO_FOLLOWER_RE.match(after)
    if follower:
        word = follower.group(1).lower()
        if word in _GO_TECH_FOLLOWERS or word in _GO_TECH_AFTER_WORDS:
            return True
    return after.lstrip()[:1] in {"/", ")", "]", ","}


def _extract_go_tags(text: str) -> set[str]:
    """Only capitalized ``Go`` tokens in technical contexts produce the ``go`` tag."""

    found: set[str] = set()
    for match in _GO_WORD_RE.finditer(text):
        if _is_technical_go_context(text, match):
            found.add("go")
    return found


def extract_tags(text: str) -> list[str]:
    if not text:
        return []
    found: set[str] = set()
    lowered = text.lower()
    for alias, pattern, tag in _TAG_ENTRIES:
        if tag not in found and alias in lowered and pattern.search(text):
            found.add(tag)
    for acronym, pattern, tag in _ACRONYM_ENTRIES:
        if tag not in found and acronym in text and pattern.search(text):
            found.add(tag)
    found.update(_extract_go_tags(text))
    implied: set[str] = set(found)
    for tag in found:
        for parent in IMPLIED_TAGS.get(tag, ()):
            implied.add(parent)
    return sorted(implied)


def _has_work_mode_hybrid(text: str) -> bool:
    if _HYBRID_DEFINITE_RE.search(text):
        return True
    for match in _HYBRID_WORD_RE.finditer(text):
        before = text[: match.start()]
        preceding = _ALPHA_APOS_RE.findall(before.lower())
        if any(word in _HYBRID_NEGATIONS for word in preceding[-2:]):
            continue
        after = text[match.end() :]
        follower = _HYBRID_FOLLOWER_RE.match(after)
        if follower and follower.group(1).lower() in _HYBRID_TECH_FOLLOWERS:
            continue
        return True
    return False


def _match_work_mode(text: str) -> str:
    if not text:
        return "unknown"
    if _has_work_mode_hybrid(text):
        return "hybrid"
    for mode, pattern in _WORK_MODE_PATTERNS:
        if pattern.search(text):
            return mode
    return "unknown"


def detect_work_mode(text: str, *, title: str = "", location: str = "") -> str:
    """Detect work mode, giving explicit title/location priority over description noise."""

    for segment in (title, location):
        mode = _match_work_mode(segment)
        if mode != "unknown":
            return mode
    return _match_work_mode(text)


def _match_location_region(text: str) -> str | None:
    if _LOCATION_INDIA_RE.search(text) or _LOCATION_INDIA_TZ_RE.search(text):
        return "india"
    if _LOCATION_US_RE.search(text):
        return "us"
    if _LOCATION_EU_RE.search(text):
        return "eu"
    if _LOCATION_APAC_RE.search(text):
        return "apac"
    if _LOCATION_LATAM_RE.search(text):
        return "latam"
    if _COMMA_IN_RE.search(text):
        # Disambiguate ``, IN`` using context: Indiana cities / US ZIPs win
        # for the US, Indian context / PINs win for India. Varanasi-style
        # Indian cities are already handled by _LOCATION_INDIA_RE above.
        if _INDIANA_LOCATION_RE.search(text) or _US_ZIP_AFTER_IN_RE.search(text):
            return "us"
        if _INDIA_CONTEXT_RE.search(text) or _INDIA_PIN_AFTER_IN_RE.search(text):
            return "india"
    if _US_STATE_CODE_RE.search(text):
        return "us"
    return None


_DESC_WORK_DOC_RE = re.compile(
    r"\b(?:w-?2|401\s*\(?\s*k\s*\)?|50\s+states?)\b", re.I
)
_DESC_REMOTE_LOC_RE = re.compile(
    r"\bremote\s+(?:within|in)\s+(?:the\s+)?(?P<geo>[A-Za-z][A-Za-z .]{0,40})",
    re.I,
)
_DESC_OPEN_TO_RE = re.compile(
    r"\bopen\s+to\s+(?:candidates?|applicants?|engineers?|developers?|you|the\s+\w+)"
    r"\s+in\s+(?P<geo>[^.;\n<>]{1,60})",
    re.I,
)


def _detect_description_restriction(description: str) -> str | None:
    if not description:
        return None

    for match in _DESC_RESTRICTION_RE.finditer(description):
        prefix = description[max(0, match.start() - 32) : match.start()]
        if _HQ_PREFIX_RE.search(prefix):
            continue
        geo = match.group("geo").strip()
        if not geo:
            continue
        region = _match_location_region(geo)
        if region is not None:
            return region
        if _GLOBAL_LOCATION_RE.search(geo):
            continue
        if _OTHER_GEO_RE.search(geo):
            return "other"

    for match in _DESC_ONLY_RE.finditer(description):
        geo = match.group("geo").strip()
        region = _match_location_region(geo)
        if region is not None:
            return region
        if _OTHER_GEO_RE.search(geo):
            return "other"

    if _DESC_INDIA_TZ_RE.search(description):
        return "india"
    if _DESC_US_TZ_UPPER_RE.search(description) or _DESC_US_TZ_CTX_RE.search(description):
        return "us"
    if _DESC_EU_TZ_RE.search(description) or _DESC_EU_TZ_UPPER_RE.search(description):
        return "eu"
    if _DESC_APAC_TZ_UPPER_RE.search(description):
        return "apac"

    if _DESC_WORK_DOC_RE.search(description):
        return "us"
    for match in _DESC_REMOTE_LOC_RE.finditer(description):
        geo = match.group("geo").strip()
        region = _match_location_region(geo)
        if region is not None:
            return region
    match = _DESC_OPEN_TO_RE.search(description)
    if match is not None:
        geo = match.group("geo").strip()
        region = _match_location_region(geo)
        if region is not None:
            return region
        if _OTHER_GEO_RE.search(geo):
            return "other"
    return None


def detect_region(location: str, description: str = "") -> str:
    loc = (location or "").strip()
    restricted = _detect_description_restriction(description)
    if loc:
        matched = _match_location_region(loc)
        if matched is not None:
            return matched
        globalish = bool(_GLOBAL_LOCATION_RE.search(loc)) or bool(_GENERIC_REMOTE_RE.match(loc))
        if globalish:
            return restricted if restricted is not None else "global"
        if not globalish:
            return "other"
    return restricted if restricted is not None else "global"


def _resolve_geo_mode(location: str, description: str, work_mode: str) -> str:
    if work_mode in {"remote", "hybrid", "onsite"}:
        return work_mode
    return detect_work_mode(description, title=location or "", location=location or "")


_COUNTRY_ISO_NAMES: tuple[tuple[str, str], ...] = (
    ("australia", "AU"),
    ("turkiye", "TR"),
    ("turkey", "TR"),
    ("mexico", "MX"),
    ("chile", "CL"),
    ("argentina", "AR"),
    ("colombia", "CO"),
    ("brazil", "BR"),
    ("canada", "CA"),
    ("united kingdom", "GB"),
    ("uk", "GB"),
    ("germany", "DE"),
    ("france", "FR"),
    ("spain", "ES"),
    ("poland", "PL"),
    ("ireland", "IE"),
    ("israel", "IL"),
    ("united arab emirates", "AE"),
    ("uae", "AE"),
    ("singapore", "SG"),
    ("japan", "JP"),
    ("india", "IN"),
    ("dubai", "AE"),
    ("abu dhabi", "AE"),
    ("riyadh", "SA"),
    ("jeddah", "SA"),
    ("saudi arabia", "SA"),
    ("ksa", "SA"),
    ("doha", "QA"),
    ("qatar", "QA"),
    ("kuwait", "KW"),
    ("tel aviv", "IL"),
    ("jordan", "JO"),
    ("amman", "JO"),
    ("lebanon", "LB"),
    ("beirut", "LB"),
)


_COUNTRY_ISO_PATTERNS: tuple[tuple[re.Pattern[str], str], ...] = tuple(
    (re.compile(rf"\b{re.escape(name)}\b", re.IGNORECASE), code)
    for name, code in _COUNTRY_ISO_NAMES
)


def _detect_country_iso_codes(text: str) -> list[str]:
    codes: list[str] = []
    haystack = text or ""
    for pattern, code in _COUNTRY_ISO_PATTERNS:
        if code not in codes and pattern.search(haystack):
            codes.append(code)
    return codes


_REGION_TO_EXCLUDED_ISO: dict[str, str] = {
    "us": "US",
    "usa": "US",
    "india": "IN",
    "eu": "EU",
    "europe": "EU",
    "apac": "APAC",
    "latam": "LATAM",
    "global": "GLOBAL",
    "other": "RESTRICTED",
}


def _geo_token_to_iso(geo: str) -> list[str]:
    codes = _detect_country_iso_codes(geo)
    if codes:
        return codes
    region = _match_location_region(geo)
    if region is not None:
        code = _REGION_TO_EXCLUDED_ISO.get(region)
        if code:
            return [code]
    return []


_GEO_EXCLUDING_RE = re.compile(r"\bexcluding\s+(?P<geo>[A-Za-z][A-Za-z .]{0,60})", re.I)
_GEO_OUTSIDE_RE = re.compile(r"\boutside\s+(?:the\s+)?(?P<geo>[A-Za-z][A-Za-z .]{0,60})", re.I)
# Scoped to its own clause: only a people-noun + ``in/of <geo>`` immediately
# following "not open to" counts. "Not open to third-party recruiters"
# (or a later, unrelated "in Berlin" elsewhere) must never exclude a geo.
_NOT_OPEN_TO_RE = re.compile(
    r"\bnot\s+open\s+to\s+"
    r"(?:(?:candidates?|applicants?|engineers?|developers?|workers?|people|"
    r"individuals?|talent|professionals?|residents?|citizens?|you|those|"
    r"anyone|everyone|others?|hires?|employees?)\s+)?"
    r"(?:(?:based|located|residing)\s+)?(?:in|of)\s+"
    r"(?P<geo>[^.;\n<>]{1,60})",
    re.I,
)


def _detect_geo_exclusions(text: str) -> list[str]:
    excluded: set[str] = set()
    combined = text or ""
    for pattern in (_GEO_EXCLUDING_RE, _GEO_OUTSIDE_RE):
        for match in pattern.finditer(combined):
            for code in _geo_token_to_iso(match.group("geo").strip()):
                excluded.add(code)
    for match in _NOT_OPEN_TO_RE.finditer(combined):
        for code in _geo_token_to_iso(match.group("geo").strip()):
            excluded.add(code)
    return sorted(excluded)


def _geo_info(
    location: str = "",
    description: str = "",
    work_mode: str = "unknown",
) -> tuple[str, list[str], float, str]:
    mode = _resolve_geo_mode(location, description, work_mode)
    if mode == "hybrid":
        return ("hybrid", [], 1.0, "hybrid_work_mode")
    if mode == "onsite":
        return ("onsite", [], 1.0, "onsite_work_mode")
    if mode != "remote":
        return ("remote_unknown", [], 0.0, "unknown_work_mode")
    region = detect_region(location, description)
    text = f"{location}\n{description}"
    country_codes = _detect_country_iso_codes(text)
    if region == "us":
        return ("remote_us_only", country_codes or ["US"], 1.0, "remote_us_only")
    if region == "india":
        return ("remote_india", country_codes or ["IN"], 1.0, "remote_india_only")
    if region == "eu":
        return ("remote_eu_only", country_codes or ["EU"], 1.0, "remote_eu_only")
    if region in ("apac", "latam", "other"):
        if country_codes:
            return (
                "remote_country_restricted",
                country_codes,
                0.5,
                "remote_country_restricted",
            )
        restricted_countries = {"apac": ["APAC"], "latam": ["LATAM"]}.get(region, ["RESTRICTED"])
        return ("remote_country_restricted", restricted_countries, 0.5, "remote_country_restricted")
    if region == "global":
        explicit_worldwide = bool(
            _GLOBAL_LOCATION_RE.search(location or "")
            or _GLOBAL_LOCATION_RE.search(description or "")
        )
        if explicit_worldwide:
            return ("remote_worldwide", ["GLOBAL"], 0.9, "remote_worldwide")
        return ("remote_unknown", [], 0.3, "remote_without_country_evidence")
    return ("remote_unknown", [], 0.0, "unknown_work_mode")


def detect_geo_scope(
    location: str = "",
    description: str = "",
    work_mode: str = "unknown",
) -> str:
    return _geo_info(location, description, work_mode)[0]


def detect_geo_countries(
    location: str = "",
    description: str = "",
    work_mode: str = "unknown",
) -> list[str]:
    return _geo_info(location, description, work_mode)[1]


def detect_geo_confidence(
    location: str = "",
    description: str = "",
    work_mode: str = "unknown",
) -> float:
    return _geo_info(location, description, work_mode)[2]


def _classify_years(low: int, high: int | None, is_plus: bool) -> str:
    if high is not None:
        if low > high:
            low, high = high, low
        if low == 0 and high == 0:
            return "fresher"
        if low == 0 and high == 1:
            return "entry"
        if high <= 3:
            return "junior_mid"
        if low >= 5 or high >= 6:
            return "senior"
        return "mid"
    if low == 0:
        return "fresher"
    if low == 1:
        return "entry"
    if low == 2:
        return "junior_mid"
    if low in (3, 4):
        return "mid"
    if low >= 5:
        return "senior"
    return "unspecified"


def _match_title_experience(clean_title: str) -> str | None:
    if _EXP_SENIOR_RE.search(clean_title):
        return "senior"
    if _EXP_FRESHER_TITLE_RE.search(clean_title):
        return "fresher"
    if _EXP_ENTRY_TITLE_RE.search(clean_title):
        return "entry"
    if _EXP_JUNIOR_MID_TITLE_RE.search(clean_title):
        return "junior_mid"
    if _EXP_MID_TITLE_RE.search(clean_title):
        return "mid"
    return None


def detect_experience_level(title: str, description: str = "") -> str:
    """Detect seniority/experience tier from job title first, then explicit years in description."""

    clean_title = _normalize_title_for_match((title or "").strip())
    if clean_title:
        if _EXP_INTERN_RE.search(clean_title):
            return "internship"
        title_level = _match_title_experience(clean_title)
        if title_level is not None:
            return title_level
        desc_years_min, _ = _extract_years_bounds(f"{title}\n{description}")
        if desc_years_min is not None and desc_years_min >= 5:
            return "senior"

    clean_desc = (description or "").strip()
    if not clean_desc:
        return "unspecified"

    sanitized = _EXP_COMPANY_AGE_RE.sub(" ", clean_desc)
    best = "unspecified"

    for match in _EXP_RANGE_OR_PLUS_RE.finditer(sanitized):
        low = int(match.group("low"))
        high_raw = match.group("high")
        high = int(high_raw) if high_raw is not None else None
        is_plus = bool(match.group("plus") or match.group("plus_r"))
        if low > 25 or (high is not None and high > 25):
            continue
        candidate = _classify_years(low, high, is_plus)
        if _EXP_LEVEL_RANK[candidate] > _EXP_LEVEL_RANK[best]:
            best = candidate

    # Remove ranges/plus already matched so single-year regex doesn't double-parse the upper bound.
    without_ranges = _EXP_RANGE_OR_PLUS_RE.sub(" ", sanitized)
    for match in _EXP_SINGLE_YEARS_RE.finditer(without_ranges):
        if not (match.group("ctx_pre") or match.group("ctx_post")):
            continue
        years = int(match.group("years"))
        if years > 25:
            continue
        candidate = _classify_years(years, None, False)
        if _EXP_LEVEL_RANK[candidate] > _EXP_LEVEL_RANK[best]:
            best = candidate

    if best == "unspecified":
        desc_no_neg = _EXP_NEGATED_ENTRY_RE.sub(" ", sanitized)
        if _EXP_FRESHER_DESC_RE.search(desc_no_neg):
            return "fresher"
        if _EXP_ENTRY_DESC_RE.search(desc_no_neg):
            return "entry"

    return best


_PRODUCT_TITLE_RE = re.compile(
    r"\b(?:product manager|product owner|product lead|product designer|"
    r"associate product manager)\b",
    re.I,
)
_NON_IC_TITLE_RE = re.compile(
    r"\b(?:"
    r"engineering manager|program manager|project manager|delivery manager|scrum master|"
    r"vice president|vp|director|cto|head of|recruiter|talent acquisition|"
    r"customer success|em"
    r")\b",
    re.I,
)
_GENERIC_MANAGER_RE = re.compile(r"\bmanagers?\b|\bmanager(?=(?-i:[A-Z]))", re.I)
_FORWARD_DEPLOYED_RE = re.compile(r"\bforward deployed\b", re.I)
_IC_GENERAL_TITLE_RE = re.compile(
    r"\b(?:software engineer(?:ing)?|software development engineer|software developer|"
    r"swe|sde|founding engineer|member of technical staff|forward deployed|"
    r"product engineer|robotics engineer|gtm engineer|creative engineer|"
    r"business systems developer)\b",
    re.I,
)
_STACK_SOFTWARE_TITLE_RE = re.compile(
    r"\b(?:python|java|go|golang|rust|ruby(?:\s+on\s+rails)?|rails|php|c\+\+|cpp|c#|dotnet|"
    r"\.net|scala|elixir|node\.?js|typescript|javascript|react|vue|angular|next\.?js|"
    r"django|flask|fastapi|spring(?:\s+boot)?|laravel|blockchain|smart\s+contract|"
    r"solidity|protocol)\s+"
    r"(?:engineer|developer|programmer|architect|desenvolvedor[a]?|entwickler)\b|"
    r"\bdesenvolvedor[a]?\s+(?:ruby\s+on\s+rails|python|java|node\.?js|react|php)\b",
    re.I,
)
_DESIGN_TITLE_RE = re.compile(r"\b(?:designer|ui/ux|ui ux|brand|graphic)\b", re.I)
_PURE_NON_TECH_FUNCTIONAL_RES: tuple[tuple[re.Pattern[str], str], ...] = (
    (
        re.compile(r"\b(?:counsel|attorney|lawyer|law|legal|paralegal)\b", re.I),
        "legal",
    ),
    (
        re.compile(r"\b(?:hr|human resources|recruiter|talent acquisition)\b", re.I),
        "hr",
    ),
    (
        re.compile(
            r"\b(?:account executive|sales engineer|presales|pre-sales|sales representative|"
            r"sales specialist|business development|account manager|client partner|"
            r"solutions architect)\b",
            re.I,
        ),
        "sales",
    ),
)
_FUNCTIONAL_AREA_RES: tuple[tuple[re.Pattern[str], str], ...] = (
    (
        re.compile(r"\b(?:marketing|marketer|influencer|social media|communications)\b", re.I),
        "marketing",
    ),
    (
        re.compile(r"\bsales\b", re.I),
        "sales",
    ),
    (re.compile(r"\b(?:operations|ops)\b", re.I), "operations"),
    (
        re.compile(r"\b(?:finance|accounting|financial|collections|controller|trader)\b", re.I),
        "finance",
    ),
    (
        re.compile(r"\b(?:support|assistant|office assistant|help desk)\b", re.I),
        "support",
    ),
)

# Pure non-technical functional rules that must always classify as 'other' even
# when technical keywords appear elsewhere in the title.
_NON_TECH_FUNCTIONAL_RULES: list[tuple[re.Pattern[str], str]] = [
    (
        re.compile(
            r"\b(?:consultant|consulting|advisor|strategist|solutions consultant|"
            r"implementation specialist|deployment strategist)\b",
            re.I,
        ),
        "other",
    ),
    (
        re.compile(
            r"\b(?:finops|economics|economist|policy|health policy|public policy|"
            r"regulatory|underwriter|treasury|actuary|accountant|payroll)\b",
            re.I,
        ),
        "other",
    ),
    (
        re.compile(
            r"\b(?:compliance investigations?|investigative|aml|kyc|kyb|"
            r"pharmacovigilance|veeva safety|clinical safety)\b",
            re.I,
        ),
        "other",
    ),
    (
        re.compile(
            r"\b(?:technical support|client support|customer support|it support|"
            r"support analyst|support specialist|help\s*desk|service desk|office assistant)\b",
            re.I,
        ),
        "support",
    ),
    (
        re.compile(
            r"\b(?:mechanic|coach builder|technician|oversight representative|"
            r"annotator|evaluator|installer|trainer)\b|"
            r"\b(?:acoustic|audio|electrical|mechanical|manufacturing|thermal|"
            r"failure analysis|safety|quality|qa(?:\s+automation)?)\s+engineer\b|"
            r"\bmobile qa\b",
            re.I,
        ),
        "other",
    ),
]
_SECURITY_TITLE_GUARD_RE = re.compile(
    r"\b(?:security|cybersecurity|infosec|appsec)\b", re.I
)
_COMPLIANCE_WORD_RE = re.compile(r"\bcompliance\b", re.I)
_TRAILING_DOMAIN_RISK_RE = re.compile(r"\b(?:risk|fraud)\b", re.I)

# General non-engineering words that must classify as 'other' unless the
# title also carries an engineering/data/security/AI/ML signal.
_GENERAL_NON_TECH_WORDS_RE = re.compile(
    r"\b(?:analyst|associate|specialist|coordinator|intern|fellow)\b", re.I
)
_ENGINEERING_TITLE_SIGNAL_RE = re.compile(
    r"\b(?:engineer|developer|programmer|swe|sde|architect|sre|devops|scientist|"
    r"data analyst|security analyst|ot security|bi analyst)\b",
    re.I,
)


def _normalize_title_for_match(title: str) -> str:
    """Normalize slash-separated title variants so pattern matching sees tokens."""

    if "/" not in title:
        return title
    return _SLASHES_RE.sub(" ", title)


# Data annotation / labeling / rating / evaluation / translation / prompt-writer
# jobs must never leak into ai_ml or data role categories.
_ANNOTATION_TITLE_RE = re.compile(
    r"\b(?:"
    r"data\s+(?:annotation|annotat\w+|label\w+|rater|evaluator|translator|translation)"
    r"|annotation|annotator|labeling|rater|evaluator|translator|translation"
    r"|prompt\s*writer|trainer"
    r")\b",
    re.I,
)
_TRANSLATION_TITLE_RE = re.compile(r"\b(?:translation|translator)\b", re.I)
_HARDWARE_TITLE_RE = re.compile(
    r"\b(?:rtl|asic|fpga|verilog|vlsi|silicon|hardware|pcb|photonics|power conversion)\b",
    re.I,
)


def _has_engineering_title_signal(clean_title: str) -> bool:
    if _ENGINEERING_TITLE_SIGNAL_RE.search(clean_title):
        return True
    return any(pattern.search(clean_title) for _, pattern in _ROLE_PATTERNS)


def _is_general_non_engineering_title(clean_title: str) -> bool:
    if not _GENERAL_NON_TECH_WORDS_RE.search(clean_title):
        return False
    return not _has_engineering_title_signal(clean_title)


_ROLE_AREA_BY_ROLE: dict[str, str] = {
    "backend": "software_engineering",
    "frontend": "software_engineering",
    "fullstack": "software_engineering",
    "mobile": "software_engineering",
    "devops": "software_engineering",
    "ai_ml": "software_engineering",
    "security": "software_engineering",
    "data": "software_engineering",
    "product": "product",
    "swe": "software_engineering",
    "other": "other",
}

_DATA_TAGS = frozenset({"clickhouse"})
_SECURITY_TAGS = frozenset({"appsec", "infosec", "pentesting", "devsecops", "cryptography"})
_MOBILE_TAGS = frozenset({"android", "ios", "flutter", "react-native"})


def _is_management_title(title: str) -> bool:
    if _NON_IC_TITLE_RE.search(title):
        return True
    stripped = _PRODUCT_NOUN_MANAGER_RE.sub(" ", title)
    return bool(_GENERIC_MANAGER_RE.search(stripped))


def _stack_from_tag_sets(tag_sets: Iterable[set[str]] | None = None) -> str | None:
    merged: set[str] = set()
    for group in tag_sets or ():
        merged.update(group)
    merged = {tag for tag in merged if tag not in _NON_TECH_SKILL_TAGS}
    frontend = bool(merged & _FRONTEND_TAGS)
    backend = bool(merged & _BACKEND_TAGS)
    if frontend and backend:
        return "fullstack"
    if frontend:
        return "frontend"
    if backend:
        return "backend"
    if merged & {"llm", "ml", "pytorch", "tensorflow", "nlp", "cv"}:
        return "ai_ml"
    if merged & {"kubernetes", "terraform", "docker", "aws", "gcp", "azure"}:
        return "devops"
    if merged & _MOBILE_TAGS:
        return "mobile"
    if merged & _SECURITY_TAGS:
        return "security"
    if merged & _DATA_TAGS:
        return "data"
    return None


_EXPLICIT_BACKEND_RE = re.compile(
    r"\b(?:back[ -]?end|server[ -]?side|api engineer)\b", re.I
)


def _role_from_title_patterns(clean_title: str) -> str | None:
    for role, pattern in _ROLE_PATTERNS:
        if pattern.search(clean_title):
            if role == "backend" and not _EXPLICIT_BACKEND_RE.search(clean_title):
                break
            return role
    return None


_PRODUCT_WORD_RE = re.compile(r"\bproduct\b", re.I)


def _detect_role(
    title: str,
    tags: Iterable[str],
    text: str = "",
    required_skills: Iterable[str] | None = None,
    optional_skills: Iterable[str] | None = None,
) -> tuple[str, str, float, str]:
    """Return (role_category, functional_area, role_confidence, role_source)."""

    clean_title = _normalize_title_for_match((title or "").strip())
    tag_set = set(tags or [])
    stack = _stack_from_tag_sets([tag_set])

    # Pure non-technical / management / design / product roles take precedence over
    # prose or trailing tech keywords, while trailing domain qualifiers (risk,
    # marketing, operations, generic support) must not override explicit IC tech nouns.
    if _DESIGN_TITLE_RE.search(clean_title):
        role = "product" if _PRODUCT_WORD_RE.search(clean_title) else "other"
        return (role, "design", 0.9, "non_tech")
    if _PRODUCT_TITLE_RE.search(clean_title):
        return ("product", "product", 1.0, "title")
    if _is_management_title(clean_title):
        return ("other", "management", 1.0, "title")
    # Data annotation / labeling / rating / evaluation / translation / prompt-writer
    # jobs must classify as 'other' with a functional area, never as ai_ml/data/swe.
    if _ANNOTATION_TITLE_RE.search(clean_title):
        area = "content" if _TRANSLATION_TITLE_RE.search(clean_title) else "annotation"
        return ("other", area, 0.9, "non_tech")
    # Hardware / RTL / ASIC / FPGA / Verilog / VLSI / Silicon titles must not
    # classify as backend or ai_ml.
    if _HARDWARE_TITLE_RE.search(clean_title):
        return ("other", "hardware", 0.9, "non_tech")
    for pattern, area in _PURE_NON_TECH_FUNCTIONAL_RES:
        if pattern.search(clean_title):
            return ("other", area, 0.9, "non_tech")
    for pattern, area in _NON_TECH_FUNCTIONAL_RULES:
        if pattern.search(clean_title):
            return ("other", area, 0.9, "non_tech")
    if _COMPLIANCE_WORD_RE.search(clean_title) and not _SECURITY_TITLE_GUARD_RE.search(
        clean_title
    ):
        return ("other", "other", 0.9, "non_tech")

    title_role = _role_from_title_patterns(clean_title)
    if title_role is not None:
        return (title_role, _ROLE_AREA_BY_ROLE.get(title_role, "other"), 1.0, "title")

    if _FORWARD_DEPLOYED_RE.search(clean_title):
        return ("swe", "software_engineering", 1.0, "title")

    if _IC_GENERAL_TITLE_RE.search(clean_title) or _STACK_SOFTWARE_TITLE_RE.search(clean_title):
        if stack is not None:
            return (stack, _ROLE_AREA_BY_ROLE.get(stack, "other"), 0.6, "tags")
        required_stack = _stack_from_tag_sets([set(required_skills or [])])
        if required_stack is not None:
            return (
                required_stack,
                _ROLE_AREA_BY_ROLE.get(required_stack, "other"),
                0.7,
                "required_skills",
            )
        optional_stack = _stack_from_tag_sets([set(optional_skills or [])])
        if optional_stack is not None:
            return (
                optional_stack,
                _ROLE_AREA_BY_ROLE.get(optional_stack, "other"),
                0.5,
                "tags",
            )
        return ("swe", "software_engineering", 1.0, "title")

    for pattern, area in _FUNCTIONAL_AREA_RES:
        if pattern.search(clean_title):
            return ("other", area, 0.9, "non_tech")
    if _TRAILING_DOMAIN_RISK_RE.search(clean_title):
        return ("other", "other", 0.9, "non_tech")
    if _is_general_non_engineering_title(clean_title):
        return ("other", "other", 0.9, "non_tech")
    # Low-confidence fallback: ambiguous titles are flagged as 'uncertain'
    # instead of being silently forced into 'other'.
    return ("uncertain", "other", 0.0, "fallback")


def detect_role(
    title: str,
    tags: Iterable[str],
    text: str = "",
    required_skills: Iterable[str] | None = None,
    optional_skills: Iterable[str] | None = None,
) -> tuple[str, str, float, str]:
    """Detect (role_category, functional_area, role_confidence, role_source)."""

    return _detect_role(title, tags, text, required_skills, optional_skills)


def detect_role_category(
    title: str,
    tags: Iterable[str],
    text: str = "",
    required_skills: Iterable[str] | None = None,
    optional_skills: Iterable[str] | None = None,
) -> str:
    return _detect_role(title, tags, text, required_skills, optional_skills)[0]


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


_CURRENCY_RE = re.compile(_CUR, re.I)


def _detect_currency(text: str) -> str | None:
    for symbol, code in _CURRENCY_SYMBOLS.items():
        if symbol in text:
            return code
    for match in _CURRENCY_RE.finditer(text):
        code = _currency_from(match.group(0))
        if code:
            return code
    return None


# ---------------------------------------------------------------------------
# Scraper intelligence extraction (Phase 1)
# ---------------------------------------------------------------------------

_SOURCE_RELIABILITY: dict[str, int] = {
    # ATS boards
    "greenhouse": 92,
    "lever": 92,
    "ashby": 92,
    "workable": 92,
    "rippling": 92,
    "recruitee": 92,
    "smartrecruiters": 92,
    # YC / HN
    "yc": 85,
    "hn": 85,
    # Simplify / SpeedyApply / VanshB
    "simplify_newgrad": 82,
    "simplify_internships": 82,
    "speedyapply": 82,
    "vanshb": 82,
    # Remote job boards
    "arbeitnow": 76,
    "jobicy": 76,
    "remoteok": 76,
    "wwr": 76,
    "remotive": 76,
    "himalayas": 76,
    "workingnomads": 76,
    "japandev": 78,
    "cryptocurrencyjobs": 70,
    "cryptojobslist": 70,
    "web3career": 70,
}


def source_reliability(source: str) -> int:
    """Return the 0..100 reliability score for a scraper source name."""

    key = (source or "").strip().lower()
    if key in _SOURCE_RELIABILITY:
        return _SOURCE_RELIABILITY[key]
    if key.startswith("simplify_") or key in {"speedyapply", "vanshb"}:
        return 82
    if key in {"remoteok", "wwr", "remotive", "himalayas"} or key.startswith("remoteok"):
        return 76
    return 70


def _extract_years_bounds(text: str) -> tuple[int | None, int | None]:
    """Extract ``(years_min, years_max)`` from the description.

    Company-age / vesting noise is stripped first, then ``X-Y years`` and
    ``X years`` / ``X+ years`` patterns are parsed and clamped to 0..25.
    """

    sanitized = _EXP_COMPANY_AGE_RE.sub(" ", text)
    bounds: list[tuple[int, int | None]] = []

    def _clamp(value: int) -> int:
        return max(0, min(25, value))

    for match in _EXP_RANGE_OR_PLUS_RE.finditer(sanitized):
        low = int(match.group("low"))
        high_raw = match.group("high")
        high = int(high_raw) if high_raw is not None else None
        low_clamped = _clamp(low)
        high_clamped = _clamp(high) if high is not None else None
        if high_clamped is not None and high_clamped < low_clamped:
            low_clamped, high_clamped = high_clamped, low_clamped
        bounds.append((low_clamped, high_clamped))
    without_ranges = _EXP_RANGE_OR_PLUS_RE.sub(" ", sanitized)
    for match in _EXP_SINGLE_YEARS_RE.finditer(without_ranges):
        if not (match.group("ctx_pre") or match.group("ctx_post")):
            continue
        years = _clamp(int(match.group("years")))
        bounds.append((years, years))
    if not bounds:
        return None, None
    years_min = min(low for low, _ in bounds)
    highs = [high for _, high in bounds if high is not None]
    years_max = max(highs) if highs else None
    return years_min, years_max


_REQUIRED_SECTION_HEADS = frozenset(
    {
        "required",
        "required skills",
        "required qualifications",
        "qualifications",
        "must have",
        "must-have",
        "what you bring",
        "requirements",
        "required experience",
        "mandatory",
    }
)
_OPTIONAL_SECTION_HEADS = frozenset(
    {
        "preferred",
        "preferred skills",
        "preferred qualifications",
        "nice to have",
        "nice-to-have",
        "bonus",
        "good to have",
        "plus",
        "optional",
        "desirable",
    }
)
_HEADING_LINE_RE = re.compile(r"^[A-Za-z][A-Za-z0-9 /+\-]*[\s:]*$")
_NON_ALNUM_SPACE_RE = re.compile(r"[^A-Za-z0-9 ]")


def _is_heading_line(line: str) -> bool:
    text = line.strip()
    if ":" not in text:
        return False
    return bool(_HEADING_LINE_RE.match(text))


def _heading_bucket(line: str) -> str | None:
    text = line.strip()
    normalized = _NON_ALNUM_SPACE_RE.sub(" ", text)
    normalized = " ".join(normalized.lower().split())
    if normalized in _REQUIRED_SECTION_HEADS:
        return "required"
    if normalized in _OPTIONAL_SECTION_HEADS:
        return "optional"
    return None


_SECTION_HEADING_RE = re.compile(
    r"(?i)\b(?P<head>"
    r"required qualifications|required experience|required skills|required|"
    r"qualifications|must have|must-have|what you bring|requirements|mandatory|"
    r"preferred qualifications|preferred skills|preferred|"
    r"nice to have|nice-to-have|good to have|bonus|plus|optional|desirable"
    r")\s*:"
)


def _normalize_jd_section_text(text: str) -> str:
    """Move inline section headings onto their own lines."""

    return _SECTION_HEADING_RE.sub(lambda match: "\n" + match.group(0) + "\n", text)


def _split_jd_sections(text: str) -> tuple[list[str], list[str]]:
    """Split JD body lines into required/optional section buckets."""

    required: list[str] = []
    optional: list[str] = []
    current: str | None = None
    for line in _normalize_jd_section_text(text).splitlines():
        stripped = line.strip()
        if not stripped:
            continue
        if _is_heading_line(stripped):
            current = _heading_bucket(stripped)
            continue
        if current == "required":
            required.append(stripped)
        elif current == "optional":
            optional.append(stripped)
    return required, optional


_ENROLLED_RE = re.compile(
    r"\b(?:intern|internship|interns|co-?op|apprentice|currently\s+pursuing|"
    r"currently\s+enrolled|final\s+year|\bstudent\b|b\.?\s?tech\s+student|cse\s+student)\b",
    re.I,
)
_MASTERS_RE = re.compile(r"\b(?:ms|mtech|phd|ph\.?\s?d)\b", re.I)
_BACHELORS_RE = re.compile(r"\b(?:bs|btech|bachelor)\b", re.I)


def _detect_education_req(text: str) -> str:
    if _ENROLLED_RE.search(text):
        return "enrolled_student"
    if _MASTERS_RE.search(text):
        return "masters"
    if _BACHELORS_RE.search(text):
        return "bachelors"
    return "none"


_UNPAID_RE = re.compile(r"\b(?:unpaid|volunteer|uncompensated|academic\s+credit)\b", re.I)
_SUSPICIOUS_RE = re.compile(
    r"\b(?:pay\s*(?:to|for)?\s*apply|application\s+fee|registration\s+fee|"
    r"pay\s+a?\s*fee|pay\s+deposit|deposit|paywall|telegram|scam)\b",
    re.I,
)
_GENERIC_TITLE_SET = frozenset(
    {
        "engineer",
        "developer",
        "software engineer",
        "job",
        "position",
        "application",
        "opening",
        "role",
        "any",
        "n/a",
    }
)


_NON_ALPHA_SPACE_RE = re.compile(r"[^a-z ]")


def _is_generic_title(title: str) -> bool:
    text = _NON_ALPHA_SPACE_RE.sub(" ", (title or "").lower())
    text = " ".join(text.split())
    return text in _GENERIC_TITLE_SET


def _detect_salary_status(text: str) -> str:
    if _UNPAID_RE.search(text):
        return "unpaid"
    min_value, _, _ = parse_salary(text)
    if min_value is not None:
        return "listed"
    return "unknown"


def _is_valid_apply_url(url: str) -> bool:
    if not url:
        return False
    try:
        parts = urlsplit(url.strip())
    except ValueError:
        return False
    return parts.scheme in {"http", "https"} and bool(parts.hostname)


def _compute_quality(
    description: str,
    title: str,
    *,
    tags: list[str],
    salary_status: str,
    apply_url: str | None = None,
    company: str | None = None,
    location: str | None = None,
) -> tuple[int, list[str]]:
    flags: list[str] = []
    score = 100
    if len((description or "").strip()) < 120:
        flags.append("short_description")
        score -= 20
    if salary_status == "unpaid":
        flags.append("unpaid")
        score -= 20
    if _SUSPICIOUS_RE.search(description or "") or _SUSPICIOUS_RE.search(title or ""):
        flags.append("suspicious_fee")
        score -= 30
    if _is_generic_title(title):
        flags.append("generic_title")
        score -= 20
    if not tags:
        flags.append("no_tech_tags")
        score -= 20
    if apply_url is not None and not _is_valid_apply_url(apply_url):
        flags.append("invalid_apply_url")
        score -= 20
    if company is not None and not (company or "").strip():
        flags.append("missing_company")
        score -= 20
    if location is not None and not (location or "").strip():
        flags.append("missing_location")
        score -= 20
    if salary_status == "listed":
        score += 15
    return max(0, min(100, score)), flags


def _detect_experience_meta(title: str, description: str) -> tuple[str, float]:
    clean_title = _normalize_title_for_match((title or "").strip())
    if clean_title:
        if _EXP_INTERN_RE.search(clean_title):
            return ("title", 1.0)
        if _match_title_experience(clean_title) is not None:
            return ("title", 1.0)
        desc_years_min, _ = _extract_years_bounds(f"{title}\n{description}")
        if desc_years_min is not None and desc_years_min >= 5:
            return ("description", 0.5)
    level = detect_experience_level(title, description)
    if level in {"fresher", "entry", "junior_mid", "mid", "senior"}:
        return ("description", 0.5)
    return ("unspecified", 0.0)


def analyze(
    *,
    title: str,
    location: str = "",
    description: str = "",
    base_tags: Iterable[str] | None = None,
    source: str = "",
    include_quality: bool = True,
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
    years_min, years_max = _extract_years_bounds(f"{title}\n{description}")
    required_lines, optional_lines = _split_jd_sections(description)
    required_skills = [
        tag for tag in extract_tags("\n".join(required_lines)) if tag not in _NON_TECH_SKILL_TAGS
    ]
    optional_skills = [
        tag for tag in extract_tags("\n".join(optional_lines)) if tag not in _NON_TECH_SKILL_TAGS
    ]
    education_req = _detect_education_req(mode_text)
    salary_status = _detect_salary_status(mode_text)
    if include_quality:
        quality_score, quality_flags = _compute_quality(
            description, title, tags=ordered, salary_status=salary_status
        )
    else:
        quality_score, quality_flags = 70, []
    mode = detect_work_mode(description, title=title, location=location)
    (
        role_category,
        functional_area,
        role_confidence,
        role_source,
    ) = _detect_role(
        title,
        ordered,
        description,
        required_skills=required_skills,
        optional_skills=optional_skills,
    )
    experience_level = detect_experience_level(title, description)
    exp_source, exp_confidence = _detect_experience_meta(title, description)
    geo_scope, eligible_countries, geo_confidence, geo_reason = _geo_info(
        location=location,
        description=description,
        work_mode=mode,
    )
    excluded_countries = _detect_geo_exclusions(f"{location}\n{description}")
    if excluded_countries:
        eligible_countries = [
            code for code in eligible_countries if code not in excluded_countries
        ]
    return TaxonomyResult(
        tags=ordered,
        work_mode=mode,
        region=detect_region(location, description),
        role_category=role_category,
        experience_level=experience_level,
        salary_min=salary_min,
        salary_max=salary_max,
        salary_currency=salary_currency,
        years_min=years_min,
        years_max=years_max,
        required_skills=required_skills,
        optional_skills=optional_skills,
        education_req=education_req,
        salary_status=salary_status,
        quality_score=quality_score,
        quality_flags=quality_flags,
        source_reliability=source_reliability(source),
        functional_area=functional_area,
        role_confidence=role_confidence,
        role_source=role_source,
        role_reason=role_source,
        geo_scope=geo_scope,
        eligible_countries=eligible_countries,
        geo_confidence=geo_confidence,
        geo_reason=geo_reason,
        excluded_countries=excluded_countries,
        exp_confidence=exp_confidence,
        exp_source=exp_source,
    )
