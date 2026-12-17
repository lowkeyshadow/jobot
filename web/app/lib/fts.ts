const FTS_OPERATORS = new Set(["AND", "OR", "NOT", "NEAR"]);
const MAX_TOKENS = 12;
const MAX_TOKEN_LENGTH = 64;
const TOKEN_SPLIT = /[^\p{L}\p{N}_+#.-]+/u;
const HAS_WORD_CHAR = /[\p{L}\p{N}]/u;

export function sanitizeFtsQuery(input: string | null | undefined): string {
  if (!input) {
    return "";
  }

  const tokens = stripControlCharacters(input.normalize("NFKC"))
    .split(TOKEN_SPLIT)
    .map((token) => token.replace(/^[.-]+|[.-]+$/g, ""))
    .filter((token) => token.length > 0 && token.length <= MAX_TOKEN_LENGTH)
    .filter((token) => HAS_WORD_CHAR.test(token))
    .filter((token) => !FTS_OPERATORS.has(token.toUpperCase()))
    .slice(0, MAX_TOKENS);

  return tokens
    .map((token) => `"${token.replace(/"/g, '""')}"`)
    .join(" AND ");
}

function stripControlCharacters(value: string): string {
  let output = "";
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0;
    output += code < 0x20 || code === 0x7f ? " " : char;
  }
  return output;
}

export function tokenizeForFts(input: string | null | undefined): string[] {
  const expression = sanitizeFtsQuery(input);
  if (!expression) {
    return [];
  }
  return expression
    .split(" AND ")
    .map((token) => token.slice(1, -1).replace(/""/g, '"'));
}

export function sanitizeTagFtsQuery(tags: string[], mode: "all" | "any"): string {
  if (tags.length === 0) {
    return "";
  }
  const tokens = tags
    .map((tag) => sanitizeFtsQuery(tag))
    .filter(Boolean)
    .map((token) => `tags_text : ${token}`);
  if (tokens.length === 0) {
    return "";
  }
  const joiner = mode === "all" ? " AND " : " OR ";
  return tokens.join(joiner);
}

export function combineFtsQueries(...parts: string[]): string {
  const nonEmpty = parts.filter((part) => part.length > 0);
  if (nonEmpty.length === 0) {
    return "";
  }
  if (nonEmpty.length === 1) {
    return nonEmpty[0];
  }
  return nonEmpty.map((part) => `(${part})`).join(" AND ");
}
