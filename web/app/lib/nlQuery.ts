import { extractSkillMentions, normalizeSkill } from "./skillGraph";
import type {
  ExperienceFilter,
  JobsQueryInput,
  Region,
  RoleCategory,
  WorkMode,
} from "./validation";

export interface ParsedNaturalLanguageQuery {
  filters: Partial<JobsQueryInput>;
  extractedSkills: string[];
  extractedLocations: string[];
  explanation: string;
  rawQuery?: string;
}

interface CityEntry {
  name: string;
  region: Region;
}

const CITY_ENTRIES: CityEntry[] = [
  { name: "Dehradun", region: "india" },
  { name: "Rishikesh", region: "india" },
  { name: "Haridwar", region: "india" },
  { name: "Bangalore", region: "india" },
  { name: "Bengaluru", region: "india" },
  { name: "Hyderabad", region: "india" },
  { name: "Pune", region: "india" },
  { name: "Mumbai", region: "india" },
  { name: "Navi Mumbai", region: "india" },
  { name: "New Delhi", region: "india" },
  { name: "Delhi", region: "india" },
  { name: "Noida", region: "india" },
  { name: "Greater Noida", region: "india" },
  { name: "Gurgaon", region: "india" },
  { name: "Gurugram", region: "india" },
  { name: "Faridabad", region: "india" },
  { name: "Ghaziabad", region: "india" },
  { name: "Chennai", region: "india" },
  { name: "Kolkata", region: "india" },
  { name: "Ahmedabad", region: "india" },
  { name: "Jaipur", region: "india" },
  { name: "Chandigarh", region: "india" },
  { name: "Mohali", region: "india" },
  { name: "Indore", region: "india" },
  { name: "Bhopal", region: "india" },
  { name: "Lucknow", region: "india" },
  { name: "Kanpur", region: "india" },
  { name: "Nagpur", region: "india" },
  { name: "Coimbatore", region: "india" },
  { name: "Kochi", region: "india" },
  { name: "Trivandrum", region: "india" },
  { name: "Visakhapatnam", region: "india" },
  { name: "Bhubaneswar", region: "india" },
  { name: "Mysore", region: "india" },
  { name: "Mysuru", region: "india" },
  { name: "Surat", region: "india" },
  { name: "Vadodara", region: "india" },
  { name: "Nashik", region: "india" },
  { name: "Patna", region: "india" },
  { name: "Ranchi", region: "india" },
  { name: "Guwahati", region: "india" },
  { name: "Shimla", region: "india" },
  { name: "Ludhiana", region: "india" },
  { name: "Amritsar", region: "india" },
  { name: "Jodhpur", region: "india" },
  { name: "Udaipur", region: "india" },
  { name: "Panaji", region: "india" },
  { name: "New York", region: "us" },
  { name: "San Francisco", region: "us" },
  { name: "Seattle", region: "us" },
  { name: "Austin", region: "us" },
  { name: "Boston", region: "us" },
  { name: "Chicago", region: "us" },
  { name: "Los Angeles", region: "us" },
  { name: "Denver", region: "us" },
  { name: "Atlanta", region: "us" },
  { name: "Dallas", region: "us" },
  { name: "Houston", region: "us" },
  { name: "London", region: "eu" },
  { name: "Berlin", region: "eu" },
  { name: "Paris", region: "eu" },
  { name: "Amsterdam", region: "eu" },
  { name: "Dublin", region: "eu" },
  { name: "Madrid", region: "eu" },
  { name: "Barcelona", region: "eu" },
  { name: "Stockholm", region: "eu" },
  { name: "Munich", region: "eu" },
  { name: "Zurich", region: "eu" },
  { name: "Singapore", region: "apac" },
  { name: "Sydney", region: "apac" },
  { name: "Melbourne", region: "apac" },
  { name: "Tokyo", region: "apac" },
  { name: "Seoul", region: "apac" },
  { name: "Bangkok", region: "apac" },
  { name: "Jakarta", region: "apac" },
  { name: "Manila", region: "apac" },
  { name: "Hong Kong", region: "apac" },
  { name: "Sao Paulo", region: "latam" },
  { name: "Mexico City", region: "latam" },
  { name: "Buenos Aires", region: "latam" },
  { name: "Bogota", region: "latam" },
  { name: "Santiago", region: "latam" },
  { name: "Lima", region: "latam" },
];

const CITY_PATTERNS = CITY_ENTRIES.map((entry) => ({
  ...entry,
  pattern: new RegExp(
    `\\b${entry.name.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`,
    "i",
  ),
})).sort((a, b) => b.name.length - a.name.length);

const ROLE_PATTERNS: ReadonlyArray<readonly [RoleCategory, RegExp]> = [
  ["fullstack", /\bfull[\s-]?stack\b|\bmern\b|\bmean stack\b/],
  ["frontend", /\bfront[\s-]?end\b|\bui (?:developer|engineer)\b/],
  ["backend", /\bback[\s-]?end\b|\bapi (?:developer|engineer)\b/],
  ["mobile", /\bmobile\b|\bios\b|\bandroid\b|\bflutter\b|\breact native\b/],
  [
    "devops",
    /\bdevops\b|\bsre\b|\bplatform engineer\b|\binfrastructure\b|\bcloud engineer\b/,
  ],
  [
    "ai_ml",
    /\bai\b|\bml\b|\bmachine learning\b|\bdata scien\w*\b|\bdeep learning\b|\bllm\b/,
  ],
  ["security", /\bsecurity\b|\bcyber\b|\bappsec\b/],
  ["data", /\bdata engineer\b|\bdata analyst\b|\banalytics\b/],
  ["product", /\bproduct manager\b|\bproduct owner\b/],
  // Generic software role: only reached when no specialized stack matched above.
  ["swe", /\bsoftware\s+engineer(?:ing)?\b|\bsoftware\s+developer\b|\bswe\b|\bsde\b/],
];

function detectExperience(lower: string): ExperienceFilter | undefined {
  const internship = /\binternships?\b|\binterns?\b/.test(lower);
  const fresher =
    /\bfreshers?\b|\b0\s*years?\b|\bno experience\b|\bnew grad(?:uate)?\b/.test(
      lower,
    );
  const entry =
    /\bentry[\s-]?level\b|\b0\s*-\s*1\s*years?\b|\b1\s*year\b|\bgraduate\b/.test(
      lower,
    );

  if (internship && fresher) return "beginner";
  if (internship) return "internship";
  if (fresher) return "fresher";
  if (entry) return "entry";
  if (/\bjunior\b/.test(lower)) return "junior_mid";
  if (/\bmid[\s-]?level\b/.test(lower)) return "mid";
  if (/\bsenior\b|\bstaff\b|\bprincipal\b/.test(lower)) return "senior";
  if (/\bbeginner\b/.test(lower)) return "beginner";
  return undefined;
}

function detectMode(lower: string): WorkMode | undefined {
  if (/\bremote\b|\bwork from home\b|\bwfh\b/.test(lower)) return "remote";
  if (/\bhybrid\b/.test(lower)) return "hybrid";
  if (/\bonsite\b|\bon-site\b|\bin[\s-]?office\b/.test(lower)) return "onsite";
  return undefined;
}

function detectRegion(lower: string): Region | undefined {
  if (/\bindia\b|\bindian\b|\bbharat\b/.test(lower)) return "india";
  if (/\bunited states\b|\busa\b|\bu\.s\.a?\b|\bamerica\b/.test(lower)) {
    return "us";
  }
  if (/\beurope\b|\beu\b|\bemea\b/.test(lower)) return "eu";
  if (/\bapac\b|\basia\b|\baustralia\b/.test(lower)) return "apac";
  if (/\blatam\b|\blatin america\b/.test(lower)) return "latam";
  if (/\bglobal\b|\bworldwide\b/.test(lower)) return "global";
  return undefined;
}

function detectDays(lower: string): JobsQueryInput["days"] | undefined {
  if (/\btoday\b|\blast 24 hours?\b|\bpast 24 hours?\b/.test(lower)) return 1;
  if (/\blast 3 days?\b|\bpast 3 days?\b/.test(lower)) return 3;
  if (/\blast 14 days?\b|\bpast 14 days?\b|\btwo weeks\b/.test(lower)) {
    return 14;
  }
  if (
    /\blast 7 days?\b|\bpast 7 days?\b|\bthis week\b|\bposted this week\b/.test(
      lower,
    )
  ) {
    return 7;
  }
  return undefined;
}

function detectLocations(
  lower: string,
): { locations: string[]; region?: Region } {
  const locations: string[] = [];
  const seen = new Set<string>();
  let region: Region | undefined;
  for (const entry of CITY_PATTERNS) {
    if (!entry.pattern.test(lower)) {
      continue;
    }
    const key = entry.name.toLowerCase();
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    locations.push(entry.name);
    if (!region) {
      region = entry.region;
    }
  }
  return { locations, region };
}

export function parseNaturalLanguageQuery(
  text: string,
): ParsedNaturalLanguageQuery {
  const input = (text ?? "").trim();
  const lower = input.toLowerCase();
  const filters: Partial<JobsQueryInput> = {};

  if (!lower) {
    return {
      filters,
      extractedSkills: [],
      extractedLocations: [],
      explanation: "No query provided",
    };
  }

  const mode = detectMode(lower);
  if (mode) {
    filters.mode = mode;
  }

  for (const [role, pattern] of ROLE_PATTERNS) {
    if (pattern.test(lower)) {
      filters.role = role;
      break;
    }
  }

  const exp = detectExperience(lower);
  if (exp) {
    filters.exp = exp;
  }

  const { locations, region: cityRegion } = detectLocations(lower);
  const region = detectRegion(lower) ?? cityRegion;
  if (region) {
    filters.region = region;
  }
  if (region === "india") {
    filters.eligibleCountry = "IN";
    filters.geoMode = "confirmed";
  }

  const days = detectDays(lower);
  if (days) {
    filters.days = days;
  }

  const skills = extractSkillMentions(input);
  if (/\bmern\b/.test(lower)) {
    for (const skill of ["mongodb", "express", "react", "nodejs"]) {
      const normalized = normalizeSkill(skill);
      if (!skills.includes(normalized)) {
        skills.push(normalized);
      }
    }
  }
  if (/\bmean stack\b/.test(lower)) {
    for (const skill of ["mongodb", "express", "angular", "nodejs"]) {
      const normalized = normalizeSkill(skill);
      if (!skills.includes(normalized)) {
        skills.push(normalized);
      }
    }
  }
  if (skills.length > 0) {
    filters.tags = skills.slice(0, 20);
    filters.tagMode = "any";
  }

  if (/\bsalary\b|\bpaid\b/.test(lower)) {
    filters.salaryOnly = true;
  }

  const parts: string[] = [];
  if (filters.mode) parts.push(`mode=${filters.mode}`);
  if (filters.role) parts.push(`role=${filters.role}`);
  if (filters.exp) parts.push(`exp=${filters.exp}`);
  if (filters.region) parts.push(`region=${filters.region}`);
  if (locations.length > 0) parts.push(`locations=${locations.join(", ")}`);
  if (skills.length > 0) parts.push(`skills=${skills.join(", ")}`);
  if (filters.days) parts.push(`days=${filters.days}`);
  if (filters.salaryOnly) parts.push("salaryOnly=true");

  const explanation =
    parts.length > 0 ? `Parsed filters: ${parts.join(" · ")}` : "No filters recognized";

  return {
    filters,
    extractedSkills: skills,
    extractedLocations: locations,
    explanation,
    rawQuery: input,
  };
}

export interface AppliedNaturalLanguageQuery {
  input: JobsQueryInput;
  parsedQuery: ParsedNaturalLanguageQuery;
}

export function applyNaturalLanguageQuery(
  input: JobsQueryInput,
  text: string = input.q ?? "",
): AppliedNaturalLanguageQuery {
  const parsedQuery = parseNaturalLanguageQuery(text);
  const parsed = parsedQuery.filters;
  const hasParsedFilters =
    Object.keys(parsed).length > 0 || parsedQuery.extractedLocations.length > 0;
  const base: JobsQueryInput = { ...input, nl: false };
  if (base.q === text && hasParsedFilters) {
    base.q = undefined;
  }

  const mode = base.mode ?? parsed.mode;
  const role = base.role ?? parsed.role;
  const region = base.region ?? parsed.region;
  const exp = base.exp ?? parsed.exp;
  const days = base.days ?? parsed.days;
  const eligibleCountry = base.eligibleCountry ?? parsed.eligibleCountry;
  const geoMode = base.geoMode ?? parsed.geoMode;

  const tags =
    base.tags.length > 0
      ? base.tags
      : parsed.tags && parsed.tags.length > 0
        ? [...parsed.tags]
        : base.tags;
  const tagMode =
    base.tags.length > 0
      ? base.tagMode
      : (parsed.tagMode ?? base.tagMode);
  const salaryOnly = base.salaryOnly || parsed.salaryOnly === true;

  const locations = Array.from(
    new Set([
      ...(base.locations ?? []),
      ...parsedQuery.extractedLocations,
    ]),
  );

  const merged: JobsQueryInput = {
    ...base,
    ...(mode ? { mode } : {}),
    ...(role ? { role } : {}),
    ...(region ? { region } : {}),
    ...(exp ? { exp } : {}),
    ...(days ? { days } : {}),
    ...(eligibleCountry ? { eligibleCountry } : {}),
    ...(geoMode ? { geoMode } : {}),
    tags,
    ...(tagMode ? { tagMode } : {}),
    salaryOnly,
    ...(locations.length > 0 ? { locations } : {}),
  };

  return { input: merged, parsedQuery };
}
