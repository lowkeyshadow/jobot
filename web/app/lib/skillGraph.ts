import { TAG_CATEGORIES, normalizeTagAlias } from "./tagTaxonomy";

const EXTRA_ALIASES: Record<string, string> = {
  node: "nodejs",
  "node.js": "nodejs",
  "node js": "nodejs",
  "node-js": "nodejs",
  ts: "typescript",
  js: "javascript",
  reactjs: "react",
  "react.js": "react",
  vuejs: "vue",
  "vue.js": "vue",
  nextjs: "nextjs",
  "next.js": "nextjs",
  nuxtjs: "nuxt",
  "nuxt.js": "nuxt",
  sveltekit: "svelte",
  "svelte.js": "svelte",
  expressjs: "express",
  "express.js": "express",
  tailwindcss: "tailwind",
  "tailwind css": "tailwind",
  k8s: "kubernetes",
  postgres: "postgresql",
  psql: "postgresql",
  golang: "go",
  mongo: "mongodb",
  "react native": "react-native",
  reactnative: "react-native",
  "machine learning": "ml",
  "artificial intelligence": "ai",
  "spring boot": "spring-boot",
  springboot: "spring-boot",
  "rest api": "rest",
  "restful api": "rest",
  "amazon web services": "aws",
  "google cloud": "gcp",
  "google cloud platform": "gcp",
  "ruby on rails": "rails",
  "c++": "cpp",
  "c#": "csharp",
  ".net": "dotnet",
  "unit testing": "testing",
  "test automation": "qa-automation",
  "ci/cd": "ci-cd",
};

export function normalizeSkill(skill: string): string {
  const lower = skill.trim().toLowerCase().replace(/\s+/g, " ");
  if (!lower) {
    return "";
  }
  const extra = EXTRA_ALIASES[lower];
  if (extra) {
    return extra;
  }
  return normalizeTagAlias(lower);
}

const GRAPH_EDGES: ReadonlyArray<readonly [string, string, number]> = [
  ["react", "nextjs", 0.8],
  ["react", "typescript", 0.55],
  ["react", "javascript", 0.6],
  ["react", "react-native", 0.65],
  ["react", "redux", 0.6],
  ["react", "react-query", 0.55],
  ["react", "vue", 0.35],
  ["react", "angular", 0.35],
  ["nextjs", "nodejs", 0.65],
  ["nextjs", "typescript", 0.6],
  ["typescript", "javascript", 0.85],
  ["javascript", "nodejs", 0.75],
  ["nodejs", "express", 0.8],
  ["nodejs", "fastify", 0.7],
  ["nodejs", "nestjs", 0.65],
  ["nodejs", "deno", 0.6],
  ["nodejs", "bun", 0.6],
  ["express", "fastify", 0.7],
  ["express", "nestjs", 0.6],
  ["fastify", "nestjs", 0.6],
  ["nestjs", "typescript", 0.7],
  ["nodejs", "mongodb", 0.45],
  ["nodejs", "postgresql", 0.4],
  ["nodejs", "graphql", 0.5],
  ["graphql", "rest", 0.45],
  ["postgresql", "mysql", 0.7],
  ["postgresql", "sql", 0.85],
  ["mysql", "sql", 0.8],
  ["sqlite", "sql", 0.75],
  ["mongodb", "postgresql", 0.4],
  ["redis", "memcached", 0.7],
  ["docker", "kubernetes", 0.45],
  ["docker", "podman", 0.75],
  ["kubernetes", "helm", 0.65],
  ["kubernetes", "terraform", 0.45],
  ["aws", "gcp", 0.6],
  ["aws", "azure", 0.6],
  ["gcp", "azure", 0.6],
  ["aws", "terraform", 0.5],
  ["aws", "docker", 0.25],
  ["tailwind", "css", 0.8],
  ["tailwind", "sass", 0.55],
  ["css", "sass", 0.8],
  ["css", "html", 0.7],
  ["vitest", "jest", 0.9],
  ["jest", "mocha", 0.7],
  ["playwright", "cypress", 0.8],
  ["python", "django", 0.6],
  ["python", "flask", 0.6],
  ["python", "fastapi", 0.65],
  ["django", "flask", 0.6],
  ["django", "fastapi", 0.55],
  ["java", "spring", 0.7],
  ["spring", "spring-boot", 0.85],
  ["go", "gin", 0.65],
  ["rust", "actix", 0.6],
  ["rust", "axum", 0.65],
  ["pytorch", "tensorflow", 0.55],
  ["pandas", "numpy", 0.75],
  ["kafka", "rabbitmq", 0.6],
  ["prometheus", "grafana", 0.7],
  ["git", "github", 0.75],
  ["flutter", "dart", 0.8],
  ["solidity", "ethereum", 0.7],
  ["web3", "solidity", 0.6],
];

const ADJACENCY = new Map<string, Map<string, number>>();

function addEdge(a: string, b: string, weight: number): void {
  const na = normalizeSkill(a);
  const nb = normalizeSkill(b);
  if (!na || !nb || na === nb) {
    return;
  }
  const left = ADJACENCY.get(na) ?? new Map<string, number>();
  left.set(nb, Math.max(left.get(nb) ?? 0, weight));
  ADJACENCY.set(na, left);
  const right = ADJACENCY.get(nb) ?? new Map<string, number>();
  right.set(na, Math.max(right.get(na) ?? 0, weight));
  ADJACENCY.set(nb, right);
}

for (const [a, b, weight] of GRAPH_EDGES) {
  addEdge(a, b, weight);
}

export interface AdjacentSkill {
  skill: string;
  matchedVia: string;
  strength: number;
}

export function getAdjacentSkills(skill: string): AdjacentSkill[] {
  const normalized = normalizeSkill(skill);
  const neighbors = ADJACENCY.get(normalized);
  if (!neighbors) {
    return [];
  }
  return Array.from(neighbors.entries())
    .map(([neighbor, strength]) => ({
      skill: neighbor,
      matchedVia: normalized,
      strength,
    }))
    .sort((a, b) => b.strength - a.strength || a.skill.localeCompare(b.skill));
}

export function getTransferStrength(source: string, target: string): number {
  const ns = normalizeSkill(source);
  const nt = normalizeSkill(target);
  if (!ns || !nt) {
    return 0;
  }
  if (ns === nt) {
    return 1;
  }
  return ADJACENCY.get(ns)?.get(nt) ?? 0;
}

export interface SkillCoverage {
  matchedSkills: string[];
  adjacentSkills: AdjacentSkill[];
  missingRequiredSkills: string[];
  missingOptionalSkills: string[];
  learnableMissingSkills: string[];
  normalizedCandidateSkills: string[];
}

function uniqueNormalized(skills: readonly string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const skill of skills) {
    const normalized = normalizeSkill(skill);
    if (normalized && !seen.has(normalized)) {
      seen.add(normalized);
      result.push(normalized);
    }
  }
  return result;
}

const LEARNABLE_THRESHOLD = 0.5;

export function evaluateSkillCoverage(
  candidateSkills: readonly string[],
  requiredSkills: readonly string[],
  optionalSkills: readonly string[] = [],
  jobTags: readonly string[] = [],
): SkillCoverage {
  const candidate = uniqueNormalized(candidateSkills);
  const required = uniqueNormalized(requiredSkills);
  const optional = uniqueNormalized(optionalSkills);
  const tags = uniqueNormalized(jobTags);
  const candidateSet = new Set(candidate);

  const targets = Array.from(new Set([...required, ...optional, ...tags]));
  const matched = new Set<string>();
  for (const target of targets) {
    if (candidateSet.has(target)) {
      matched.add(target);
    }
  }

  const adjacentByTarget = new Map<string, AdjacentSkill>();
  for (const target of targets) {
    if (matched.has(target)) {
      continue;
    }
    let best: AdjacentSkill | null = null;
    for (const cand of candidate) {
      const strength = getTransferStrength(cand, target);
      if (
        strength > 0 &&
        (!best || strength > best.strength || (strength === best.strength && cand < best.matchedVia))
      ) {
        best = { skill: target, matchedVia: cand, strength };
      }
    }
    if (best) {
      adjacentByTarget.set(target, best);
    }
  }

  const missingRequiredSkills = required.filter((skill) => !matched.has(skill));
  const missingOptionalSkills = optional.filter((skill) => !matched.has(skill));

  const learnableMissingSkills = Array.from(
    new Set([...missingRequiredSkills, ...missingOptionalSkills]),
  ).filter((skill) => {
    const adjacent = adjacentByTarget.get(skill);
    return Boolean(adjacent && adjacent.strength >= LEARNABLE_THRESHOLD);
  });

  return {
    matchedSkills: targets.filter((skill) => matched.has(skill)),
    adjacentSkills: Array.from(adjacentByTarget.values()).sort(
      (a, b) => b.strength - a.strength || a.skill.localeCompare(b.skill),
    ),
    missingRequiredSkills,
    missingOptionalSkills,
    learnableMissingSkills,
    normalizedCandidateSkills: candidate,
  };
}

const TECHNICAL_CATEGORY_IDS = new Set([
  "languages",
  "frontend",
  "backend",
  "ai_ml",
  "infra",
  "databases",
  "mobile",
  "web3",
  "security",
]);

const SKILL_VOCAB: readonly string[] = Array.from(
  new Set(
    TAG_CATEGORIES.filter((category) =>
      TECHNICAL_CATEGORY_IDS.has(category.id),
    ).flatMap((category) =>
      category.tags.map((tag) => normalizeSkill(tag)),
    ),
  ),
).filter((skill) => skill.length > 0);

const EXTRA_VOCAB = [
  "nodejs",
  "typescript",
  "javascript",
  "nextjs",
  "react",
  "redux",
  "react-query",
  "html",
  "git",
  "github",
  "linux",
  "rest",
  "testing",
].map(normalizeSkill);

const VOCAB_SET = new Set<string>([...SKILL_VOCAB, ...EXTRA_VOCAB]);

const TOKEN_ALIASES: Record<string, string> = {
  js: "javascript",
  ts: "typescript",
  node: "nodejs",
  nodejs: "nodejs",
  golang: "go",
  postgres: "postgresql",
  k8s: "kubernetes",
  mongo: "mongodb",
  reactjs: "react",
  tailwindcss: "tailwind",
  "c++": "cpp",
  "c#": "csharp",
  ".net": "dotnet",
};

function normalizeTextForExtraction(text: string): string {
  return text
    .toLowerCase()
    .replace(/node\.js/g, "nodejs")
    .replace(/next\.js/g, "nextjs")
    .replace(/react\.js/g, "react")
    .replace(/vue\.js/g, "vue")
    .replace(/express\.js/g, "express")
    .replace(/nuxt\.js/g, "nuxt")
    .replace(/svelte\.js/g, "svelte")
    .replace(/c\+\+/g, "cpp")
    .replace(/c#/g, "csharp")
    .replace(/\.net/g, "dotnet")
    .replace(/full[\s-]?stack/g, " fullstack ")
    .replace(/front[\s-]?end/g, " frontend ")
    .replace(/back[\s-]?end/g, " backend ")
    .replace(/machine\s+learning/g, " ml ")
    .replace(/artificial\s+intelligence/g, " ai ")
    .replace(/react\s+native/g, " react-native ")
    .replace(/tailwind\s*css/g, " tailwind ")
    .replace(/amazon\s+web\s+services/g, " aws ")
    .replace(/google\s+cloud(?:\s+platform)?/g, " gcp ")
    .replace(/rest(?:ful)?\s+apis?/g, " rest ")
    .replace(/spring\s+boot/g, " spring-boot ")
    .replace(/ruby\s+on\s+rails/g, " rails ")
    .replace(/unit\s+testing/g, " testing ");
}

export function extractSkillMentions(text: string): string[] {
  if (!text) {
    return [];
  }
  const normalized = normalizeTextForExtraction(text);
  const rawTokens = normalized
    .split(/[^a-z0-9+#.-]+/)
    .map((token) => token.replace(/^\.+|\.+$/g, ""))
    .filter((token) => token.length > 0);
  const seen = new Set<string>();
  const found: string[] = [];
  for (const rawToken of rawTokens) {
    const token = TOKEN_ALIASES[rawToken] ?? rawToken;
    const canonical = normalizeSkill(token);
    if (!canonical || !VOCAB_SET.has(canonical) || seen.has(canonical)) {
      continue;
    }
    seen.add(canonical);
    found.push(canonical);
  }
  return found;
}
