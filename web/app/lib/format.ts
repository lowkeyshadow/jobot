const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
const WEEK_MS = 7 * DAY_MS;
const MONTH_MS = 30 * DAY_MS;
const YEAR_MS = 365 * DAY_MS;

export function formatRelativeTime(
  value: string,
  now: Date | number = Date.now(),
): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return value || "unknown";
  }

  const nowMs = typeof now === "number" ? now : now.getTime();
  const delta = nowMs - date.getTime();
  const absolute = Math.abs(delta);

  if (absolute < MINUTE_MS) {
    return delta >= 0 ? "just now" : "in a moment";
  }

  let amount: number;
  let unit: string;

  if (absolute < HOUR_MS) {
    amount = Math.floor(absolute / MINUTE_MS);
    unit = "m";
  } else if (absolute < DAY_MS) {
    amount = Math.floor(absolute / HOUR_MS);
    unit = "h";
  } else if (absolute < WEEK_MS) {
    amount = Math.floor(absolute / DAY_MS);
    unit = "d";
  } else if (absolute < MONTH_MS) {
    amount = Math.floor(absolute / WEEK_MS);
    unit = "w";
  } else if (absolute < YEAR_MS) {
    amount = Math.floor(absolute / MONTH_MS);
    unit = "mo";
  } else {
    amount = Math.floor(absolute / YEAR_MS);
    unit = "y";
  }

  return delta >= 0 ? `${amount}${unit} ago` : `in ${amount}${unit}`;
}

export function formatUtcDate(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return value.slice(0, 10);
  }
  return date.toISOString().slice(0, 10);
}

export interface SalaryParts {
  salaryMin: number | null;
  salaryMax: number | null;
  salaryCurrency: string | null;
}

const SALARY_FORMATTERS = new Map<string, Intl.NumberFormat>();

function getSalaryFormatter(currency: string): Intl.NumberFormat {
  const cached = SALARY_FORMATTERS.get(currency);
  if (cached) {
    return cached;
  }

  try {
    const formatter = new Intl.NumberFormat("en", {
      style: "currency",
      currency,
      maximumFractionDigits: 0,
      notation: "compact",
    });
    SALARY_FORMATTERS.set(currency, formatter);
    return formatter;
  } catch {
    const usd = SALARY_FORMATTERS.get("USD");
    if (usd) {
      return usd;
    }
    const fallback = new Intl.NumberFormat("en", {
      style: "currency",
      currency: "USD",
      maximumFractionDigits: 0,
      notation: "compact",
    });
    SALARY_FORMATTERS.set("USD", fallback);
    return fallback;
  }
}

export function formatSalary(job: SalaryParts): string | null {
  const { salaryMin, salaryMax } = job;
  if (salaryMin == null && salaryMax == null) {
    return null;
  }

  const currency = normalizeCurrency(job.salaryCurrency);
  const formatter = getSalaryFormatter(currency);

  const formatAmount = (amount: number): string =>
    formatter.format(amount).replace(/\u00a0/g, " ");

  if (salaryMin != null && salaryMax != null) {
    return `${formatAmount(salaryMin)}–${formatAmount(salaryMax)}`;
  }
  if (salaryMin != null) {
    return `${formatAmount(salaryMin)}+`;
  }
  return `up to ${formatAmount(salaryMax as number)}`;
}

function normalizeCurrency(value: string | null): string {
  if (value && /^[A-Za-z]{3}$/.test(value)) {
    return value.toUpperCase();
  }
  return "USD";
}

const EXPERIENCE_BADGE_LABELS: Record<string, string> = {
  internship: "Intern",
  fresher: "0 yrs / Fresher",
  entry: "0-1 yrs",
  junior_mid: "1-3 yrs",
  mid: "3-5 yrs",
  senior: "5+ yrs",
  unspecified: "Unspecified",
};

export function formatExperienceLabel(value: string): string {
  return EXPERIENCE_BADGE_LABELS[value] ?? value;
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
};

export function decodeHtmlEntities(value: string): string {
  return value.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g, (match, entity) => {
    if (entity.startsWith("#")) {
      const isHex = entity[1]?.toLowerCase() === "x";
      const codePoint = Number.parseInt(
        isHex ? entity.slice(2) : entity.slice(1),
        isHex ? 16 : 10,
      );
      if (
        Number.isFinite(codePoint) &&
        codePoint > 0 &&
        codePoint <= 0x10ffff
      ) {
        return String.fromCodePoint(codePoint);
      }
      return match;
    }
    return ENTITIES[entity.toLowerCase()] ?? match;
  });
}

export function stripHtml(value: string): string {
  if (!value) {
    return "";
  }
  return decodeHtmlEntities(
    value
      .replace(/<!--[\s\S]*?-->/g, " ")
      .replace(/<[^>]*>/g, " "),
  )
    .replace(/[<>]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function stripControlCharacters(value: string): string {
  let output = "";
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0;
    output += code < 0x20 || code === 0x7f ? " " : char;
  }
  return output;
}

export function sanitizeText(value: string, maxLength = 5_000): string {
  return stripControlCharacters(stripHtml(value)).slice(0, maxLength);
}

const ALLOWED_TAGS = new Set([
  "a",
  "b",
  "strong",
  "i",
  "em",
  "u",
  "p",
  "br",
  "ul",
  "ol",
  "li",
  "code",
  "pre",
  "blockquote",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "hr",
  "span",
  "div",
]);

const VOID_TAGS = new Set(["br", "hr"]);
const SAFE_URL = /^(?:https?:\/\/|mailto:|\/(?!\/)|#)/i;

export function safeHttpUrl(url: string | null | undefined): string | null {
  if (typeof url !== "string") {
    return null;
  }
  const trimmed = url.trim();
  if (!trimmed) {
    return null;
  }
  if (stripControlCharacters(trimmed) !== trimmed) {
    return null;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      return trimmed;
    }
    return null;
  } catch {
    return null;
  }
}

export function sanitizeUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) {
    return null;
  }
  const normalized = stripControlCharacters(trimmed).replace(/\s+/g, "");
  if (!SAFE_URL.test(normalized)) {
    return null;
  }
  return normalized;
}

export function sanitizeHtml(value: string): string {
  if (!value) {
    return "";
  }

  const withoutUnsafeBlocks = value
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(
      /<\s*(script|style|iframe|object|embed|template|noscript|svg|math)\b[\s\S]*?<\s*\/\s*\1\s*>/gi,
      "",
    )
    .replace(
      /<\s*(script|style|iframe|object|embed|template|noscript|svg|math)\b[^>]*\/?\s*>/gi,
      "",
    )
    .replace(/<!\[CDATA\[[\s\S]*?\]\]>/gi, "")
    .replace(/<\?[\s\S]*?\?>/g, "")
    .replace(/<!DOCTYPE[^>]*>/gi, "");

  let output = "";
  const tokens = withoutUnsafeBlocks.match(/<[^>]*>|[^<]+/g) ?? [];

  for (const token of tokens) {
    if (!token.startsWith("<")) {
      output += escapeHtml(token);
      continue;
    }

    const closing = /^<\s*\/\s*([a-zA-Z0-9]+)\s*>$/.exec(token);
    if (closing) {
      const tag = closing[1].toLowerCase();
      if (ALLOWED_TAGS.has(tag) && !VOID_TAGS.has(tag)) {
        output += `</${tag}>`;
      }
      continue;
    }

    const opening = /^<\s*([a-zA-Z0-9]+)([^>]*)>$/i.exec(token);
    if (!opening) {
      continue;
    }

    const tag = opening[1].toLowerCase();
    if (!ALLOWED_TAGS.has(tag)) {
      continue;
    }

    if (tag === "a") {
      const hrefMatch = /(?:^|\s)href\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(
        opening[2],
      );
      const rawHref = hrefMatch
        ? (hrefMatch[1] ?? hrefMatch[2] ?? hrefMatch[3] ?? "")
        : "";
      const href = sanitizeUrl(rawHref);
      if (href) {
        output += `<a href="${escapeHtml(href)}" target="_blank" rel="noreferrer noopener">`;
      } else {
        output += "<a>";
      }
      continue;
    }

    output += `<${tag}>`;
  }

  return output;
}
