import { and, desc, eq, isNull } from "drizzle-orm";
import { getDb } from "../../db/queries";
import { oauthAccessTokens, userApiKeys } from "../../db/schema";
import { randomToken, sha256Hex } from "../google-oauth";
import { MCP_SCOPES, McpError, parseScopes, type McpScope } from "./validation";

export const API_KEY_PREFIX = "jobot_live_";
export const OAUTH_ACCESS_PREFIX = "jobot_oauth_";
export const OAUTH_REFRESH_PREFIX = "jobot_refresh_";
export const OAUTH_CODE_PREFIX = "jobot_code_";

const DUMMY_HEX_HASH = "0".repeat(64);
const HEX_64 = /^[0-9a-f]{64}$/i;
const LAST_USED_THROTTLE_MS = 5 * 60 * 1000;
const MAX_ACTIVE_API_KEYS = 20;

export interface McpAuth {
  kind: "api_key" | "oauth";
  userId: string;
  scopes: McpScope[];
  tokenId?: string;
  clientId?: string;
  resource?: string;
}

export interface CreatedApiKey {
  id: string;
  name: string;
  token: string;
  keyPrefix: string;
  createdAt: string;
}

export interface PublicApiKey {
  id: string;
  name: string;
  keyPrefix: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
  createdAt: string;
}

export interface McpChallengeOptions {
  jsonRpc?: boolean;
  id?: string | number | null;
  error?: string;
  errorDescription?: string;
  resourceMetadataUrl?: string;
}

function hexToBytes(hex: string): Uint8Array {
  const bytes = new Uint8Array(hex.length / 2);
  for (let index = 0; index < bytes.length; index += 1) {
    bytes[index] = Number.parseInt(hex.slice(index * 2, index * 2 + 2), 16);
  }
  return bytes;
}

export function constantTimeHexEqual(left: string, right: string): boolean {
  const leftValid = HEX_64.test(left);
  const rightValid = HEX_64.test(right);
  const leftBytes = hexToBytes(leftValid ? left : DUMMY_HEX_HASH);
  const rightBytes = hexToBytes(rightValid ? right : DUMMY_HEX_HASH);
  const equal = crypto.subtle.timingSafeEqual(leftBytes, rightBytes);
  return equal && leftValid && rightValid;
}

function readBearerToken(request: Request): string | null {
  const header = request.headers.get("authorization");
  if (!header) {
    return null;
  }
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  const token = match?.[1]?.trim();
  return token ? token : null;
}

function isMcpPath(request: Request): boolean {
  const pathname = new URL(request.url).pathname;
  return pathname === "/mcp" || pathname.startsWith("/mcp/");
}

function isTrustedResource(resource: string, request: Request): boolean {
  let parsed: URL;
  try {
    parsed = new URL(resource);
  } catch {
    return false;
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    return false;
  }
  if (parsed.username || parsed.password || parsed.hash) {
    return false;
  }
  if (parsed.pathname !== "/mcp") {
    return false;
  }
  return parsed.origin === new URL(request.url).origin;
}

function shouldTouch(lastUsedAt: string | null, now: number): boolean {
  if (!lastUsedAt) {
    return true;
  }
  const parsed = Date.parse(lastUsedAt);
  return !Number.isFinite(parsed) || now - parsed >= LAST_USED_THROTTLE_MS;
}

export async function authenticateMcpRequest(
  request: Request,
  env: Env,
  ctx?: ExecutionContext,
  now: number = Date.now(),
): Promise<McpAuth | null> {
  const token = readBearerToken(request);
  if (!token) {
    return null;
  }

  const db = getDb(env.DB);
  const tokenHash = await sha256Hex(token);
  const nowIso = new Date(now).toISOString();

  if (token.startsWith(API_KEY_PREFIX)) {
    const rows = await db
      .select()
      .from(userApiKeys)
      .where(
        and(
          eq(userApiKeys.keyHash, tokenHash),
          isNull(userApiKeys.revokedAt),
        ),
      )
      .limit(1);

    const row = rows[0];
    if (!constantTimeHexEqual(row?.keyHash ?? DUMMY_HEX_HASH, tokenHash)) {
      return null;
    }

    if (ctx && shouldTouch(row.lastUsedAt, now)) {
      ctx.waitUntil(
        db
          .update(userApiKeys)
          .set({ lastUsedAt: nowIso })
          .where(eq(userApiKeys.id, row.id)),
      );
    }

    return {
      kind: "api_key",
      userId: row.userId,
      scopes: [...MCP_SCOPES],
      tokenId: row.id,
    };
  }

  if (token.startsWith(OAUTH_ACCESS_PREFIX)) {
    if (!isMcpPath(request)) {
      return null;
    }

    const rows = await db
      .select()
      .from(oauthAccessTokens)
      .where(
        and(
          eq(oauthAccessTokens.accessTokenHash, tokenHash),
          isNull(oauthAccessTokens.revokedAt),
        ),
      )
      .limit(1);

    const row = rows[0];
    if (!constantTimeHexEqual(row?.accessTokenHash ?? DUMMY_HEX_HASH, tokenHash)) {
      return null;
    }
    if (row.accessExpiresAt <= nowIso) {
      return null;
    }
    if (!isTrustedResource(row.resource, request)) {
      return null;
    }

    if (ctx && shouldTouch(row.lastUsedAt, now)) {
      ctx.waitUntil(
        db
          .update(oauthAccessTokens)
          .set({ lastUsedAt: nowIso })
          .where(eq(oauthAccessTokens.id, row.id)),
      );
    }

    return {
      kind: "oauth",
      userId: row.userId,
      scopes: parseScopes(row.scope),
      tokenId: row.id,
      clientId: row.clientId,
      resource: row.resource,
    };
  }

  return null;
}

function sanitizeKeyName(value: string): string {
  const name = value.trim().replace(/\s+/g, " ").slice(0, 80);
  return name || "API key";
}

export async function createUserApiKey(
  env: Env,
  userId: string,
  name: string,
  now: number = Date.now(),
): Promise<CreatedApiKey> {
  const db = getDb(env.DB);
  const active = await db
    .select({ id: userApiKeys.id })
    .from(userApiKeys)
    .where(
      and(eq(userApiKeys.userId, userId), isNull(userApiKeys.revokedAt)),
    )
    .limit(MAX_ACTIVE_API_KEYS);
  if (active.length >= MAX_ACTIVE_API_KEYS) {
    throw new McpError(-32000, "api_key_limit_reached", {
      status: 400,
      retryable: false,
    });
  }

  const token = `${API_KEY_PREFIX}${randomToken(32)}`;
  const keyHash = await sha256Hex(token);
  const keyPrefix = token.slice(0, API_KEY_PREFIX.length + 8);
  const id = crypto.randomUUID();
  const createdAt = new Date(now).toISOString();

  await db.insert(userApiKeys).values({
    id,
    userId,
    name: sanitizeKeyName(name),
    keyPrefix,
    keyHash,
    lastUsedAt: null,
    revokedAt: null,
    createdAt,
  });

  return { id, name: sanitizeKeyName(name), token, keyPrefix, createdAt };
}

export async function listUserApiKeys(
  env: Env,
  userId: string,
): Promise<PublicApiKey[]> {
  return getDb(env.DB)
    .select({
      id: userApiKeys.id,
      name: userApiKeys.name,
      keyPrefix: userApiKeys.keyPrefix,
      lastUsedAt: userApiKeys.lastUsedAt,
      revokedAt: userApiKeys.revokedAt,
      createdAt: userApiKeys.createdAt,
    })
    .from(userApiKeys)
    .where(eq(userApiKeys.userId, userId))
    .orderBy(desc(userApiKeys.createdAt));
}

export async function revokeUserApiKey(
  env: Env,
  userId: string,
  keyId: string,
  now: number = Date.now(),
): Promise<boolean> {
  const revoked = await getDb(env.DB)
    .update(userApiKeys)
    .set({ revokedAt: new Date(now).toISOString() })
    .where(
      and(
        eq(userApiKeys.userId, userId),
        eq(userApiKeys.id, keyId),
        isNull(userApiKeys.revokedAt),
      ),
    )
    .returning({ id: userApiKeys.id });
  return revoked.length > 0;
}

function escapeHeaderValue(value: string): string {
  return value.replace(/["\\\r\n]/g, "");
}

export function withMcpOAuthChallenge(
  request: Request,
  options: McpChallengeOptions = {},
): Response {
  const origin = new URL(request.url).origin;
  const resourceMetadataUrl =
    options.resourceMetadataUrl ??
    `${origin}/.well-known/oauth-protected-resource/mcp`;

  let challenge = `Bearer resource_metadata="${escapeHeaderValue(resourceMetadataUrl)}"`;
  if (options.error) {
    challenge += `, error="${escapeHeaderValue(options.error)}"`;
  }
  if (options.errorDescription) {
    challenge += `, error_description="${escapeHeaderValue(options.errorDescription)}"`;
  }

  const headers = new Headers({
    "www-authenticate": challenge,
    "access-control-expose-headers": "WWW-Authenticate",
    "access-control-allow-origin": "*",
    "cache-control": "no-store",
  });

  const wantsJsonRpc = request.method === "POST" && options.jsonRpc !== false;
  if (wantsJsonRpc) {
    headers.set("content-type", "application/json; charset=utf-8");
    return new Response(
      JSON.stringify({
        jsonrpc: "2.0",
        id: options.id ?? null,
        error: {
          code: -32001,
          message: "Unauthorized",
          data: {
            _meta: {
              "mcp/www_authenticate": challenge,
            },
          },
        },
      }),
      { status: 401, headers },
    );
  }

  headers.set("content-type", "application/json; charset=utf-8");
  return new Response(
    JSON.stringify({
      error: "unauthorized",
      error_description:
        options.errorDescription ?? "Authentication required",
    }),
    { status: 401, headers },
  );
}
