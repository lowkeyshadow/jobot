export type GeoCategory =
  | "worldwide_remote"
  | "india_remote"
  | "region_restricted"
  | "country_restricted"
  | "hybrid"
  | "onsite"
  | "uncertain";

export type EligibilityStatus = "eligible" | "ineligible" | "uncertain";

export interface GeoTarget {
  regions?: readonly string[];
  country?: string;
  workModes?: readonly string[];
  geoMode?: "confirmed" | "include_uncertain";
}

export interface GeoEligibilityResult {
  geoCategory: GeoCategory;
  geoScope: string | null;
  eligibleCountries: string[];
  excludedCountries: string[];
  geoConfidence: number | null;
  geoReason: string | null;
  eligibilityStatus: EligibilityStatus;
  eligibilityReason: string;
}

export interface JobLike {
  region?: string | null;
  location?: string | null;
  title?: string | null;
  descriptionSnippet?: string | null;
  descriptionHtml?: string | null;
  tags?: string[];
  tagsText?: string | null;
  intelligenceJson?: string | null;
  workMode?: string | null;
}

const COUNTRY_ALIASES: Record<string, string> = {
  in: "IN",
  india: "IN",
  ind: "IN",
  us: "US",
  usa: "US",
  "u.s": "US",
  "u.s.": "US",
  "united states": "US",
  united_states: "US",
  eu: "EU",
  europe: "EU",
  emea: "EU",
  uk: "GB",
  gb: "GB",
  "united kingdom": "GB",
  united_kingdom: "GB",
  ca: "CA",
  canada: "CA",
  br: "BR",
  brazil: "BR",
  mx: "MX",
  mexico: "MX",
  cl: "CL",
  chile: "CL",
  ar: "AR",
  argentina: "AR",
  co: "CO",
  colombia: "CO",
  au: "AU",
  australia: "AU",
  aus: "AU",
  tr: "TR",
  turkey: "TR",
  turkiye: "TR",
  de: "DE",
  germany: "DE",
  fr: "FR",
  france: "FR",
  nl: "NL",
  netherlands: "NL",
  sg: "SG",
  singapore: "SG",
  jp: "JP",
  japan: "JP",
};

function normalizeCountry(value: string): string | null {
  const key = value.trim().toLowerCase().replace(/[^a-z]+/g, "_").replace(/_+$/, "");
  if (!key) {
    return null;
  }
  return COUNTRY_ALIASES[key] ?? null;
}

const REGION_COUNTRIES: Record<string, string[]> = {
  eu: ["DE", "FR", "NL", "GB", "ES", "IT", "SE", "NO", "DK", "FI", "PL", "BE", "AT", "CH", "IE", "PT"],
  latam: ["BR", "MX", "AR", "CO", "CL", "PE", "UY", "PY", "BO", "EC", "CR", "PA", "GT", "SV", "HN", "NI", "CU", "DO", "PR"],
  apac: ["SG", "JP", "AU", "IN", "KR", "TH", "VN", "PH", "MY", "ID", "TW", "HK", "NZ"],
};

function countryInRegion(code: string, region: string): boolean {
  return (REGION_COUNTRIES[region.trim().toLowerCase()] ?? []).includes(code);
}

const WORLDWIDE_GEO_SCOPES = new Set([
  "remote_worldwide",
  "worldwide",
  "global",
  "remote_global",
  "remote_world",
  "world",
  "anywhere",
]);

const INDIA_GEO_SCOPES = new Set([
  "remote_india",
  "india_only",
  "india",
  "in_only",
  "remote_in",
  "india_remote",
]);

const US_ONLY_GEO_SCOPES = new Set([
  "remote_us_only",
  "us_only",
  "remote_us",
  "us_remote_only",
  "united_states_only",
  "remote_united_states_only",
  "us",
  "usa",
  "united_states",
]);

const EU_ONLY_GEO_SCOPES = new Set([
  "remote_eu_only",
  "eu_only",
  "remote_europe_only",
  "europe_only",
  "eu_remote_only",
  "eu",
  "europe",
]);

const LATAM_ONLY_GEO_SCOPES = new Set([
  "remote_latam_only",
  "latam_only",
  "remote_latam",
  "latin_america_only",
]);

const APAC_ONLY_GEO_SCOPES = new Set([
  "remote_apac_only",
  "apac_only",
  "remote_apac",
  "asia_pacific_only",
]);

const UNCERTAIN_GEO_SCOPES = new Set([
  "remote_unknown",
  "unknown",
  "uncertain",
]);

function normalizeGeoToken(value: string | null | undefined): string {
  return (value ?? "").trim().toLowerCase().replace(/[\s-]+/g, "_");
}

function parseIntelligenceJson(job: JobLike): {
  geoScope: string | null;
  eligibleCountries: string[];
  excludedCountries: string[];
  geoConfidence: number | null;
  geoReason: string | null;
  raw: Record<string, unknown>;
} {
  let raw: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse(job.intelligenceJson ?? "{}");
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      raw = parsed as Record<string, unknown>;
    }
  } catch {
    raw = {};
  }

  const geoScope =
    (typeof raw.geoScope === "string" ? raw.geoScope :
      typeof raw.geo_scope === "string" ? raw.geo_scope :
      typeof raw.scope === "string" ? raw.scope : null) ?? null;

  const eligibleCountries = toStringList(
    raw.eligibleCountries,
    raw.eligible_countries,
    raw.countries,
    raw.eligibleRegions,
    raw.eligible_regions,
  );
  const excludedCountries = toStringList(
    raw.excludedCountries,
    raw.excluded_countries,
    raw.excludedRegions,
    raw.excluded_regions,
  );

  const geoConfidence =
    typeof raw.geoConfidence === "number" ? raw.geoConfidence :
    typeof raw.geo_confidence === "number" ? raw.geo_confidence :
    typeof raw.geoConfidence === "string" ? Number(raw.geoConfidence) :
    typeof raw.geo_confidence === "string" ? Number(raw.geo_confidence) :
    null;

  const geoReason =
    (typeof raw.geoReason === "string" ? raw.geoReason :
      typeof raw.geo_reason === "string" ? raw.geo_reason :
      typeof raw.geoReasoning === "string" ? raw.geoReasoning : null) ?? null;

  return { geoScope, eligibleCountries, excludedCountries, geoConfidence, geoReason, raw };
}

function toStringList(...values: unknown[]): string[] {
  for (const value of values) {
    if (!Array.isArray(value)) {
      continue;
    }
    const seen = new Set<string>();
    const result: string[] = [];
    for (const entry of value) {
      if (typeof entry !== "string") {
        continue;
      }
      const normalized = entry.trim();
      if (!normalized) {
        continue;
      }
      const key = normalized.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        result.push(normalized);
      }
    }
    if (result.length > 0) {
      return result;
    }
  }
  return [];
}

const US_ONLY_TEXT_PATTERNS: readonly RegExp[] = [
  /\bremote[_ -]us[_ -]only\b/,
  /\bus only\b/,
  /\bu\.s\.? only\b/,
  /\bunited states only\b/,
  /\b(?:us|u\.s\.a?|united states)-based candidates? only\b/,
  /\bonly (?:for |open to )?(?:us|u\.s\.a?|united states)-based\b/,
  /\bmust (?:be|reside|live|be located|be based).{0,40}\b(?:in|within) (?:the )?(?:us|u\.s\.a?|united states)\b/,
  /\b(?:based|located) in (?:the )?(?:us|u\.s\.a?|united states)\b.{0,30}\bonly\b/,
  /\b(?:authorized|authorised|eligible) to work in (?:the )?(?:us|u\.s\.a?|united states)\b/,
  /\bremote\s*[-–—,|]\s*(?:us|u\.s\.a?|united states)\b(?![^\n]{0,40}\b(?:india|worldwide|global)\b)/,
  /\bremote\s*\(\s*(?:us|u\.s\.a?|united states)\s*\)/,
  /\b(?:us|united states)\s+(?:remote only|only)\b/,
  /\bopen to us\b.{0,20}\bonly\b/,
  /\b(?:pst|est|et)\b.{0,40}\btimezone\b/,
  /\bus timezones only\b/,
];

const EU_ONLY_TEXT_PATTERNS: readonly RegExp[] = [
  /\bremote[_ -]eu[_ -]only\b/,
  /\beu only\b/,
  /\beurope only\b/,
  /\beuropean union only\b/,
  /\b(?:eu|europe)-based candidates? only\b/,
  /\bmust (?:be|reside|live|be located|be based).{0,40}\b(?:in|within) (?:the )?(?:eu|europe|european union)\b/,
  /\b(?:based|located) in (?:the )?(?:eu|europe|european union)\b.{0,30}\bonly\b/,
  /\bremote\s*[-–—,|]\s*(?:eu|europe)\b(?![^\n]{0,40}\b(?:india|worldwide|global)\b)/,
  /\bremote\s*\(\s*(?:eu|europe)\s*\)/,
  /\bcet\b|\bcentral european time\b/,
];

const COUNTRY_ONLY_TEXT_PATTERNS: Array<{ code: string; patterns: readonly RegExp[] }> = [
  {
    code: "GB",
    patterns: [
      /\buk only\b/,
      /\bunited kingdom only\b/,
      /\bremote\s*[-–—,|]\s*(?:uk|united kingdom)\b(?![^\n]{0,40}\b(?:india|worldwide|global)\b)/,
      /\bremote\s*\(\s*(?:uk|united kingdom)\s*\)/,
    ],
  },
  {
    code: "CA",
    patterns: [
      /\bcanada only\b/,
      /\bremote\s*[-–—,|]\s*canada\b(?![^\n]{0,40}\b(?:india|worldwide|global)\b)/,
      /\bremote\s*\(\s*canada\s*\)/,
    ],
  },
  {
    code: "BR",
    patterns: [
      /\bbrazil only\b/,
      /\bremote\s*[-–—,|]\s*brazil\b(?![^\n]{0,40}\b(?:india|worldwide|global)\b)/,
      /\bremote\s*\(\s*brazil\s*\)/,
    ],
  },
  {
    code: "MX",
    patterns: [
      /\bmexico only\b/,
      /\bremote\s*[-–—,|]\s*mexico\b(?![^\n]{0,40}\b(?:india|worldwide|global)\b)/,
      /\bremote\s*\(\s*mexico\s*\)/,
      /\bméxico only\b/,
      /\bmexico city only\b/,
      /\bméxico city only\b/,
    ],
  },
  {
    code: "CL",
    patterns: [
      /\bchile only\b/,
      /\bremote\s*[-–—,|]\s*chile\b(?![^\n]{0,40}\b(?:india|worldwide|global)\b)/,
      /\bremote\s*\(\s*chile\s*\)/,
    ],
  },
  {
    code: "AR",
    patterns: [
      /\bargentina only\b/,
      /\bremote\s*[-–—,|]\s*argentina\b(?![^\n]{0,40}\b(?:india|worldwide|global)\b)/,
      /\bremote\s*\(\s*argentina\s*\)/,
    ],
  },
  {
    code: "CO",
    patterns: [
      /\bcolombia only\b/,
      /\bremote\s*[-–—,|]\s*colombia\b(?![^\n]{0,40}\b(?:india|worldwide|global)\b)/,
      /\bremote\s*\(\s*colombia\s*\)/,
    ],
  },
  {
    code: "AU",
    patterns: [
      /\baustralia only\b/,
      /\bremote\s*[-–—,|]\s*(?:australia|aus)\b(?![^\n]{0,40}\b(?:india|worldwide|global)\b)/,
      /\bremote\s*\(\s*(?:australia|aus)\s*\)/,
      /\baus only\b/,
      /\(\s*aus\s*\)/,
    ],
  },
  {
    code: "TR",
    patterns: [
      /\bturkey only\b/,
      /\bturkiye only\b/,
      /\bremote\s*[-–—,|]\s*(?:turkey|turkiye)\b(?![^\n]{0,40}\b(?:india|worldwide|global)\b)/,
      /\bremote\s*\(\s*(?:turkey|turkiye)\s*\)/,
    ],
  },
];

const LATAM_TEXT_PATTERNS: readonly RegExp[] = [
  /\bremote[_ -]latam[_ -]only\b/,
  /\b(?:latam|latin america)\s+only\b/,
  /\bremote\s*[-–—,|]\s*(?:latam|latin america)\b(?![^\n]{0,40}\b(?:india|worldwide|global)\b)/,
  /\bremote\s*\(\s*(?:latam|latin america)\s*\)/,
  /\b(?:bogota|bogotá|medellin|medellín|são paulo|sao paulo)\b/,
];

const APAC_TEXT_PATTERNS: readonly RegExp[] = [
  /\bremote[_ -]apac[_ -]only\b/,
  /\bapac only\b/,
  /\bremote\s*[-–—,|]\s*apac\b(?![^\n]{0,40}\b(?:india|worldwide|global)\b)/,
  /\bremote\s*\(\s*apac\s*\)/,
];

const EXPLICIT_EXCLUSION_PATTERNS: readonly RegExp[] = [
  /\bnot (?:open to|eligible for|available in) (?:india|the us|united states|europe|eu)\b/,
  /\b(?:no|not) (?:candidates? from|applicants? from) (?:india|us|usa|eu|europe)\b/,
];

function detectTextGeoCategory(text: string): {
  category: GeoCategory | null;
  code: string | null;
  reason: string;
} {
  if (US_ONLY_TEXT_PATTERNS.some((pattern) => pattern.test(text))) {
    return { category: "country_restricted", code: "US", reason: "US-only detected in location/title/snippet" };
  }
  if (EU_ONLY_TEXT_PATTERNS.some((pattern) => pattern.test(text))) {
    return { category: "region_restricted", code: "EU", reason: "EU-only detected in location/title/snippet" };
  }
  for (const { code, patterns } of COUNTRY_ONLY_TEXT_PATTERNS) {
    if (patterns.some((pattern) => pattern.test(text))) {
      return { category: "country_restricted", code, reason: `${code}-only detected in location/title/snippet` };
    }
  }
  if (LATAM_TEXT_PATTERNS.some((pattern) => pattern.test(text))) {
    return { category: "region_restricted", code: "LATAM", reason: "LATAM-only detected in location/title/snippet" };
  }
  if (APAC_TEXT_PATTERNS.some((pattern) => pattern.test(text))) {
    return { category: "region_restricted", code: "APAC", reason: "APAC-only detected in location/title/snippet" };
  }
  if (EXPLICIT_EXCLUSION_PATTERNS.some((pattern) => pattern.test(text))) {
    return { category: "uncertain", code: null, reason: "Explicit geographic exclusion detected" };
  }
  return { category: null, code: null, reason: "" };
}

function extractExcludedCountries(text: string): string[] {
  const found: string[] = [];
  const seen = new Set<string>();
  for (const { code, patterns } of COUNTRY_ONLY_TEXT_PATTERNS) {
    if (patterns.some((pattern) => pattern.test(text))) {
      if (!seen.has(code)) {
        seen.add(code);
        found.push(code);
      }
    }
  }
  if (US_ONLY_TEXT_PATTERNS.some((pattern) => pattern.test(text))) {
    if (!seen.has("US")) {
      seen.add("US");
      found.push("US");
    }
  }
  if (EU_ONLY_TEXT_PATTERNS.some((pattern) => pattern.test(text))) {
    if (!seen.has("EU")) {
      seen.add("EU");
      found.push("EU");
    }
  }
  return found;
}

function categoryFromIntelligence(
  geoScope: string | null,
  eligibleCountries: string[],
): { category: GeoCategory | null; code: string | null } {
  const scope = normalizeGeoToken(geoScope);
  if (WORLDWIDE_GEO_SCOPES.has(scope)) {
    return { category: "worldwide_remote", code: null };
  }
  const normalizedEligible = eligibleCountries
    .map((c) => normalizeCountry(c))
    .filter((c): c is string => Boolean(c));
  if (normalizedEligible.length === 1) {
    const single = normalizedEligible[0];
    if (single === "IN") {
      return { category: "india_remote", code: "IN" };
    }
    if (single !== "EU" && single !== "GLOBAL" && single !== "WW") {
      return { category: "country_restricted", code: single };
    }
  }
  if (INDIA_GEO_SCOPES.has(scope)) {
    return { category: "india_remote", code: "IN" };
  }
  if (US_ONLY_GEO_SCOPES.has(scope)) {
    return { category: "country_restricted", code: "US" };
  }
  if (EU_ONLY_GEO_SCOPES.has(scope)) {
    return { category: "region_restricted", code: "EU" };
  }
  if (LATAM_ONLY_GEO_SCOPES.has(scope)) {
    return { category: "region_restricted", code: "LATAM" };
  }
  if (APAC_ONLY_GEO_SCOPES.has(scope)) {
    return { category: "region_restricted", code: "APAC" };
  }
  if (UNCERTAIN_GEO_SCOPES.has(scope)) {
    return { category: "uncertain", code: null };
  }
  if (normalizedEligible.length > 1) {
    const hasGlobal = normalizedEligible.some((c) => c === "EU" || c === "GLOBAL" || c === "WW");
    if (!hasGlobal) {
      const first = normalizedEligible[0];
      const allMatch = normalizedEligible.every((c) => c === first);
      if (allMatch) {
        return { category: "country_restricted", code: first };
      }
    }
  }
  return { category: null, code: null };
}

function regionFromJob(job: JobLike): string | null {
  const region = (job.region ?? "").trim().toLowerCase();
  if (!region) {
    return null;
  }
  return region;
}

export function evaluateJobGeoEligibility(
  job: JobLike,
  target: GeoTarget = {},
): GeoEligibilityResult {
  const intelligence = parseIntelligenceJson(job);
  const text = [
    job.location,
    job.title,
    job.descriptionSnippet,
    job.descriptionHtml,
    job.tagsText,
    ...(job.tags ?? []),
  ]
    .filter((value): value is string => typeof value === "string" && value.length > 0)
    .join(" ")
    .toLowerCase();

  const intelCategory = categoryFromIntelligence(intelligence.geoScope, intelligence.eligibleCountries);
  const textDetection = detectTextGeoCategory(text);

  let geoCategory: GeoCategory = intelCategory.category ?? "uncertain";
  let inferredCode: string | null = intelCategory.code;
  let reason = intelCategory.category
    ? `intelligence_json:${intelCategory.category}`
    : "no explicit geo scope";

  if (textDetection.category) {
    geoCategory = textDetection.category;
    inferredCode = textDetection.code ?? inferredCode;
    reason = textDetection.reason;
  } else if (!intelCategory.category) {
    const workMode = (job.workMode ?? "").trim().toLowerCase();
    const region = regionFromJob(job);
    if (workMode === "onsite" || region === "onsite") {
      geoCategory = "onsite";
      reason = "onsite work mode / location";
    } else if (workMode === "hybrid") {
      geoCategory = "hybrid";
      reason = "hybrid work mode";
    } else if (region === "india") {
      geoCategory = "india_remote";
      inferredCode = "IN";
      reason = "region=india";
    } else if (region === "us") {
      geoCategory = "country_restricted";
      inferredCode = "US";
      reason = "region=us";
    } else if (region === "eu") {
      geoCategory = "region_restricted";
      inferredCode = "EU";
      reason = "region=eu";
    } else if (region === "latam") {
      geoCategory = "region_restricted";
      inferredCode = "LATAM";
      reason = "region=latam";
    } else if (region === "apac") {
      geoCategory = "region_restricted";
      inferredCode = "APAC";
      reason = "region=apac";
    } else if ((workMode === "remote" || !workMode) && (region === "global" || region === "worldwide" || !region)) {
      geoCategory = "uncertain";
      reason = "bare remote/global without explicit worldwide or India confirmation";
    }
  }

  const eligibleCountries = intelligence.eligibleCountries.map((c) => {
    const code = normalizeCountry(c);
    return code ? code : c;
  });
  const excludedCountries = [
    ...intelligence.excludedCountries.map((c) => normalizeCountry(c) ?? c),
    ...extractExcludedCountries(text),
  ];

  const geoConfidence = intelligence.geoConfidence ?? null;

  const targetCountry = target.country ? normalizeCountry(target.country) ?? target.country : null;
  const targetRegions = (target.regions ?? []).map((r) => r.trim().toLowerCase());
  const targetWorkModes = (target.workModes ?? []).map((m) => m.trim().toLowerCase());
  const geoMode = target.geoMode ?? "include_uncertain";

  let eligibilityStatus: EligibilityStatus;
  let eligibilityReason: string;

  if (targetCountry && excludedCountries.includes(targetCountry)) {
    eligibilityStatus = "ineligible";
    eligibilityReason = `Target country (${targetCountry}) is excluded`;
  } else if (geoCategory === "worldwide_remote") {
    eligibilityStatus = "eligible";
    eligibilityReason = "Worldwide remote eligibility confirmed";
  } else if (geoCategory === "india_remote") {
    if (targetCountry === "IN" || targetRegions.includes("india")) {
      eligibilityStatus = "eligible";
      eligibilityReason = "India-eligible (india_remote)";
    } else if (targetCountry) {
      eligibilityStatus = "ineligible";
      eligibilityReason = "India-only remote, not eligible for target country";
    } else {
      eligibilityStatus = "uncertain";
      eligibilityReason = "India-only remote with no target country";
    }
  } else if (geoCategory === "country_restricted") {
    const code = inferredCode;
    const countryEligible = code ? eligibleCountries.includes(code) : false;
    if (targetCountry && countryEligible && targetCountry === code) {
      eligibilityStatus = "eligible";
      eligibilityReason = `Country-restricted to ${code}, matches target`;
    } else if (targetCountry) {
      eligibilityStatus = "ineligible";
      eligibilityReason = `Country-restricted to ${code || "specific country"}, not eligible for ${targetCountry}`;
    } else if (targetRegions.length > 0) {
      const matched = targetRegions.some((region) =>
        REGION_COUNTRIES[region]?.includes(code ?? "") || region === code?.toLowerCase(),
      );
      if (matched) {
        eligibilityStatus = "eligible";
        eligibilityReason = `Country-restricted to ${code}, within target region`;
      } else {
        eligibilityStatus = "ineligible";
        eligibilityReason = `Country-restricted to ${code}, outside target regions`;
      }
    } else {
      eligibilityStatus = "uncertain";
      eligibilityReason = `Country-restricted to ${code || "specific country"} with no target`;
    }
  } else if (geoCategory === "region_restricted") {
    const code = inferredCode;
    if (targetCountry) {
      const inRegion = code ? countryInRegion(targetCountry, code) : false;
      if (inRegion) {
        eligibilityStatus = "eligible";
        eligibilityReason = `Region-restricted to ${code}, target country within region`;
      } else {
        eligibilityStatus = "ineligible";
        eligibilityReason = `Region-restricted to ${code}, target country outside region`;
      }
    } else if (targetRegions.includes((code ?? "").toLowerCase())) {
      eligibilityStatus = "eligible";
      eligibilityReason = `Region-restricted to ${code}, matches target region`;
    } else {
      eligibilityStatus = "ineligible";
      eligibilityReason = `Region-restricted to ${code}, no matching target`;
    }
  } else if (geoCategory === "hybrid" || geoCategory === "onsite") {
    const workMode = (job.workMode ?? "").trim().toLowerCase();
    const region = regionFromJob(job);
    const jobCountry = region ? normalizeCountry(region) ?? region : null;
    if (targetCountry && jobCountry && targetCountry === jobCountry) {
      eligibilityStatus = "eligible";
      eligibilityReason = `${geoCategory} job in target country`;
    } else if (targetWorkModes.length > 0 && targetWorkModes.includes(workMode)) {
      eligibilityStatus = "eligible";
      eligibilityReason = `${geoCategory} with matching work mode`;
    } else {
      eligibilityStatus = "uncertain";
      eligibilityReason = `${geoCategory} job without clear target-country confirmation`;
    }
  } else {
    // uncertain
    if (geoMode === "confirmed") {
      eligibilityStatus = "ineligible";
      eligibilityReason = "Geo eligibility unconfirmed; geoMode=confirmed excludes uncertain jobs";
    } else {
      eligibilityStatus = "uncertain";
      eligibilityReason = "Geo eligibility cannot be determined from available signals";
    }
  }

  return {
    geoCategory,
    geoScope: intelligence.geoScope,
    eligibleCountries,
    excludedCountries,
    geoConfidence,
    geoReason: intelligence.geoReason ?? (reason || null),
    eligibilityStatus,
    eligibilityReason,
  };
}

export function isGeoEligible(
  result: EligibilityStatus | GeoEligibilityResult,
): boolean {
  const status = typeof result === "string" ? result : result.eligibilityStatus;
  return status === "eligible";
}

export function isGeoUncertain(result: EligibilityStatus | GeoEligibilityResult): boolean {
  const status = typeof result === "string" ? result : result.eligibilityStatus;
  return status === "uncertain";
}
