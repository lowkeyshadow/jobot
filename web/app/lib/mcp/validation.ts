export const MCP_SCOPES = [
  "jobs:read",
  "profile:read",
  "profile:write",
] as const;

export type McpScope = (typeof MCP_SCOPES)[number];

export const DEFAULT_MCP_SCOPE = "jobs:read profile:read";

export interface McpErrorOptions {
  resource_type?: string;
  resource_id?: string;
  operation?: string;
  retryable?: boolean;
  status?: number;
}

export class McpError extends Error {
  readonly code: number;
  readonly resource_type?: string;
  readonly resource_id?: string;
  readonly operation?: string;
  readonly retryable: boolean;
  readonly status: number;

  constructor(code: number, message: string, options: McpErrorOptions = {}) {
    super(message);
    this.name = "McpError";
    this.code = code;
    this.resource_type = options.resource_type;
    this.resource_id = options.resource_id;
    this.operation = options.operation;
    this.retryable = options.retryable ?? false;
    this.status = options.status ?? 400;
  }
}

export function parseScopes(
  input: string | readonly string[] | null | undefined,
): McpScope[] {
  const raw: readonly string[] = Array.isArray(input)
    ? input
    : typeof input === "string"
      ? input.split(/[\s,]+/)
      : [];

  const scopes: McpScope[] = [];
  for (const entry of raw) {
    const value = entry.trim();
    if (
      (MCP_SCOPES as readonly string[]).includes(value) &&
      !scopes.includes(value as McpScope)
    ) {
      scopes.push(value as McpScope);
    }
  }
  return scopes;
}

export function hasScope(
  scopes: readonly string[] | string | null | undefined,
  scope: McpScope,
): boolean {
  const list = Array.isArray(scopes) ? scopes : parseScopes(scopes);
  return list.includes(scope);
}

const ID_PATTERN = /^[A-Za-z0-9:._-]{1,128}$/;
const CODE_CHALLENGE_PATTERN = /^[A-Za-z0-9_-]{43,128}$/;

export function isValidJobId(value: unknown): value is string {
  return typeof value === "string" && ID_PATTERN.test(value);
}

export function isValidRadarId(value: unknown): value is string {
  return typeof value === "string" && ID_PATTERN.test(value);
}

export function validateJobId(value: unknown): string {
  if (typeof value !== "string" || value.length === 0) {
    throw new McpError(-32602, "job_id is required", {
      resource_type: "job",
      operation: "validate_job_id",
    });
  }
  if (!ID_PATTERN.test(value)) {
    throw new McpError(-32602, "invalid_job_id", {
      resource_type: "job",
      resource_id: value.slice(0, 128),
      operation: "validate_job_id",
    });
  }
  return value;
}

export function validateRadarId(value: unknown): string {
  if (typeof value !== "string" || value.length === 0) {
    throw new McpError(-32602, "radar_id is required", {
      resource_type: "radar",
      operation: "validate_radar_id",
    });
  }
  if (!ID_PATTERN.test(value)) {
    throw new McpError(-32602, "invalid_radar_id", {
      resource_type: "radar",
      resource_id: value.slice(0, 128),
      operation: "validate_radar_id",
    });
  }
  return value;
}

export function validateRedirectUri(value: unknown): boolean {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.length > 2048 ||
    /\s/.test(value)
  ) {
    return false;
  }

  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }

  if (url.hash || url.username || url.password) {
    return false;
  }

  if (url.protocol === "https:") {
    return true;
  }

  if (url.protocol !== "http:") {
    return false;
  }

  const host = url.hostname.toLowerCase();
  const isLoopback =
    host === "localhost" ||
    host === "127.0.0.1" ||
    host === "[::1]" ||
    host === "::1";
  if (!isLoopback || !url.port) {
    return false;
  }

  const port = Number.parseInt(url.port, 10);
  return Number.isFinite(port) && port > 0 && port <= 65535;
}

export function validateCodeChallenge(value: unknown): boolean {
  return typeof value === "string" && CODE_CHALLENGE_PATTERN.test(value);
}
