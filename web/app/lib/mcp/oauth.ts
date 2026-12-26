import { and, desc, eq, gt, isNull } from "drizzle-orm";
import { getDb } from "../../db/queries";
import {
  oauthAccessTokens,
  oauthAuthorizationCodes,
  oauthClients,
  oauthPendingRequests,
} from "../../db/schema";
import { computeCodeChallenge, randomToken, sha256Hex } from "../google-oauth";
import {
  OAUTH_ACCESS_PREFIX,
  OAUTH_CODE_PREFIX,
  OAUTH_REFRESH_PREFIX,
} from "./auth";
import {
  DEFAULT_MCP_SCOPE,
  MCP_SCOPES,
  McpError,
  validateCodeChallenge,
  validateRedirectUri,
  type McpScope,
} from "./validation";

const CLIENT_PREFIX = "jobot_client_";
const PENDING_TTL_MS = 10 * 60 * 1000;
const CODE_TTL_MS = 5 * 60 * 1000;
const ACCESS_TTL_MS = 24 * 60 * 60 * 1000;
const REFRESH_TTL_MS = 90 * 24 * 60 * 60 * 1000;
const REFRESH_MAX_LIFETIME_MS = 90 * 24 * 60 * 60 * 1000;
const REFRESH_GRACE_MS = 60 * 1000;
const encoder = new TextEncoder();

export interface OAuthClientRegistration {
  client_id: string;
  client_name: string;
  redirect_uris: string[];
  grant_types: string[];
  response_types: string[];
  token_endpoint_auth_method: "none";
  client_id_issued_at: number;
}

export interface PendingOAuthRequestInfo {
  id: string;
  clientId: string;
  clientName: string;
  redirectUri: string;
  state: string;
  scope: string;
  resource: string;
  expiresAt: string;
  createdAt: string;
}

export interface ApprovedOAuthRequest extends PendingOAuthRequestInfo {
  code: string;
  codeExpiresAt: string;
}

export interface OAuthTokenResponse {
  access_token: string;
  token_type: "Bearer";
  expires_in: number;
  refresh_token: string;
  refresh_expires_in: number;
  scope: string;
  resource: string;
}

export interface OAuthConnection {
  id: string;
  clientId: string;
  clientName: string;
  scope: string;
  resource: string;
  createdAt: string;
  lastUsedAt: string | null;
  accessExpiresAt: string;
  refreshExpiresAt: string;
  rotatedAt: string | null;
}

type TokenParams =
  | URLSearchParams
  | Record<string, string | number | boolean | null | undefined>;

function iso(now: number): string {
  return new Date(now).toISOString();
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function parseStringArray(value: string | null): string[] {
  if (!value) {
    return [];
  }
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed)
      ? parsed.filter((entry): entry is string => typeof entry === "string")
      : [];
  } catch {
    return [];
  }
}

function oauthError(message: string, status = 400): McpError {
  return new McpError(-32000, message, { status, retryable: false });
}

export interface OAuthCallbackRedirectParams {
  code?: string;
  error?: string;
  state?: string;
}

export function buildOAuthCallbackRedirect(
  redirectUri: string,
  issuerOrigin: string,
  params: OAuthCallbackRedirectParams,
): string {
  const redirect = new URL(redirectUri);
  if (params.code) {
    redirect.searchParams.set("code", params.code);
  }
  if (params.error) {
    redirect.searchParams.set("error", params.error);
  }
  if (params.state) {
    redirect.searchParams.set("state", params.state);
  }
  redirect.searchParams.set("iss", issuerOrigin);
  return redirect.toString();
}

export interface BasicAuthCredentials {
  clientId: string;
  clientSecret: string;
}

function decodeBasicComponent(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

export function parseBasicAuthCredentials(
  authHeader: string | null,
): BasicAuthCredentials | null {
  if (!authHeader || !authHeader.startsWith("Basic ")) {
    return null;
  }
  let decoded: string;
  try {
    decoded = atob(authHeader.slice("Basic ".length).trim());
  } catch {
    return null;
  }
  const separator = decoded.indexOf(":");
  if (separator <= 0) {
    return null;
  }
  const clientId = decodeBasicComponent(decoded.slice(0, separator));
  if (!clientId) {
    return null;
  }
  return {
    clientId,
    clientSecret: decodeBasicComponent(decoded.slice(separator + 1)),
  };
}

export function requireBasicAuthCredentials(
  authHeader: string | null,
): BasicAuthCredentials | null {
  if (!authHeader || !authHeader.startsWith("Basic ")) {
    return null;
  }
  const credentials = parseBasicAuthCredentials(authHeader);
  if (!credentials || !credentials.clientId || credentials.clientSecret) {
    throw oauthError("invalid_client", 401);
  }
  return credentials;
}

function timingSafeStringEqual(left: string, right: string): boolean {
  const leftBytes = encoder.encode(left);
  const rightBytes = encoder.encode(right);
  if (leftBytes.byteLength !== rightBytes.byteLength) {
    return false;
  }
  return crypto.subtle.timingSafeEqual(leftBytes, rightBytes);
}

function readParam(params: TokenParams, key: string): string {
  if (params instanceof URLSearchParams) {
    return (params.get(key) ?? "").trim();
  }
  const value = params[key];
  return typeof value === "string" ? value.trim() : "";
}

function normalizeStringList(
  value: unknown,
  allowed: readonly string[],
  fallback: string[],
): string[] {
  if (!Array.isArray(value) || value.length === 0) {
    return [...fallback];
  }
  const result: string[] = [];
  for (const entry of value) {
    if (typeof entry !== "string") {
      throw new McpError(-32602, "invalid_client_metadata", { status: 400 });
    }
    const normalized = entry.trim();
    if (!allowed.includes(normalized)) {
      throw new McpError(-32602, "invalid_client_metadata", { status: 400 });
    }
    if (!result.includes(normalized)) {
      result.push(normalized);
    }
  }
  return result;
}

function validateResource(value: string, requestOrigin: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new McpError(-32602, "invalid_target", { status: 400 });
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new McpError(-32602, "invalid_target", { status: 400 });
  }
  if (url.username || url.password || url.hash) {
    throw new McpError(-32602, "invalid_target", { status: 400 });
  }
  if (url.origin !== requestOrigin || url.pathname !== "/mcp") {
    throw new McpError(-32602, "invalid_target", { status: 400 });
  }
  return `${url.origin}${url.pathname}`;
}

function parseRequestedScope(rawScope: string): string {
  const trimmed = rawScope.trim();
  if (!trimmed) {
    return DEFAULT_MCP_SCOPE;
  }
  const tokens = trimmed.split(/\s+/).filter(Boolean);
  const scopes: McpScope[] = [];
  for (const token of tokens) {
    if (!(MCP_SCOPES as readonly string[]).includes(token)) {
      throw new McpError(-32602, "invalid_scope", { status: 400 });
    }
    if (!scopes.includes(token as McpScope)) {
      scopes.push(token as McpScope);
    }
  }
  if (scopes.length === 0) {
    throw new McpError(-32602, "invalid_scope", { status: 400 });
  }
  return scopes.join(" ");
}

export function getProtectedResourceMetadata(origin: string): Record<
  string,
  unknown
> {
  const base = origin.replace(/\/+$/, "");
  return {
    resource: `${base}/mcp`,
    authorization_servers: [base],
    scopes_supported: [...MCP_SCOPES],
    bearer_methods_supported: ["header"],
    resource_name: "Jobot MCP",
    resource_documentation: `${base}/`,
  };
}

export function getAuthorizationServerMetadata(origin: string): Record<
  string,
  unknown
> {
  const base = origin.replace(/\/+$/, "");
  return {
    issuer: base,
    authorization_endpoint: `${base}/oauth/authorize`,
    token_endpoint: `${base}/oauth/token`,
    registration_endpoint: `${base}/oauth/register`,
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    token_endpoint_auth_methods_supported: ["none"],
    code_challenge_methods_supported: ["S256"],
    scopes_supported: [...MCP_SCOPES],
    authorization_response_iss_parameter_supported: true,
  };
}

export async function registerOAuthClient(
  env: Env,
  body: unknown,
  now: number = Date.now(),
): Promise<OAuthClientRegistration> {
  if (!isRecord(body)) {
    throw new McpError(-32602, "invalid_client_metadata", { status: 400 });
  }

  const redirectUrisRaw = body.redirect_uris;
  if (
    !Array.isArray(redirectUrisRaw) ||
    redirectUrisRaw.length < 1 ||
    redirectUrisRaw.length > 20
  ) {
    throw new McpError(-32602, "invalid_client_metadata", { status: 400 });
  }

  const redirectUris: string[] = [];
  for (const entry of redirectUrisRaw) {
    if (!validateRedirectUri(entry)) {
      throw new McpError(-32602, "invalid_client_metadata", { status: 400 });
    }
    if (redirectUris.includes(entry)) {
      throw new McpError(-32602, "invalid_client_metadata", { status: 400 });
    }
    redirectUris.push(entry);
  }

  if (
    body.token_endpoint_auth_method !== undefined &&
    body.token_endpoint_auth_method !== "none"
  ) {
    throw new McpError(-32602, "invalid_client_metadata", { status: 400 });
  }

  const grantTypes = normalizeStringList(
    body.grant_types,
    ["authorization_code", "refresh_token"],
    ["authorization_code", "refresh_token"],
  );
  if (!grantTypes.includes("authorization_code")) {
    throw new McpError(-32602, "invalid_client_metadata", { status: 400 });
  }
  const responseTypes = normalizeStringList(
    body.response_types,
    ["code"],
    ["code"],
  );

  const clientName =
    typeof body.client_name === "string" && body.client_name.trim()
      ? body.client_name.trim().slice(0, 120)
      : "MCP Client";
  const clientId = `${CLIENT_PREFIX}${randomToken(24)}`;
  const createdAt = iso(now);

  await getDb(env.DB).insert(oauthClients).values({
    clientId,
    clientName,
    redirectUrisJson: JSON.stringify(redirectUris),
    grantTypesJson: JSON.stringify(grantTypes),
    responseTypesJson: JSON.stringify(responseTypes),
    tokenEndpointAuthMethod: "none",
    createdAt,
  });

  return {
    client_id: clientId,
    client_name: clientName,
    redirect_uris: redirectUris,
    grant_types: grantTypes,
    response_types: responseTypes,
    token_endpoint_auth_method: "none",
    client_id_issued_at: Math.floor(now / 1000),
  };
}

export async function createPendingOAuthRequest(
  env: Env,
  url: URL,
  now: number = Date.now(),
): Promise<PendingOAuthRequestInfo> {
  const clientId = (url.searchParams.get("client_id") ?? "").trim();
  if (!clientId) {
    throw oauthError("invalid_request");
  }

  const redirectUri = (url.searchParams.get("redirect_uri") ?? "").trim();
  if (!redirectUri) {
    throw oauthError("invalid_request");
  }

  const responseType = url.searchParams.get("response_type") ?? "code";
  if (responseType !== "code") {
    throw oauthError("unsupported_response_type");
  }

  const codeChallenge = url.searchParams.get("code_challenge") ?? "";
  if (!validateCodeChallenge(codeChallenge)) {
    throw oauthError("invalid_request");
  }

  const codeChallengeMethod =
    url.searchParams.get("code_challenge_method") ?? "S256";
  if (codeChallengeMethod !== "S256") {
    throw oauthError("invalid_request");
  }

  const clientRows = await getDb(env.DB)
    .select()
    .from(oauthClients)
    .where(eq(oauthClients.clientId, clientId))
    .limit(1);
  const client = clientRows[0];
  if (!client) {
    throw oauthError("invalid_client");
  }

  const registeredRedirects = parseStringArray(client.redirectUrisJson);
  if (!registeredRedirects.includes(redirectUri)) {
    throw oauthError("invalid_request");
  }

  const scope = parseRequestedScope(url.searchParams.get("scope") ?? "");
  const resource = validateResource(
    url.searchParams.get("resource") ?? `${url.origin}/mcp`,
    url.origin,
  );
  const state = url.searchParams.get("state") ?? "";
  if (state.length > 4096) {
    throw oauthError("invalid_request");
  }
  const id = crypto.randomUUID();
  const createdAt = iso(now);
  const expiresAt = iso(now + PENDING_TTL_MS);

  await getDb(env.DB).insert(oauthPendingRequests).values({
    id,
    clientId,
    redirectUri,
    state,
    codeChallenge,
    codeChallengeMethod,
    scope,
    resource,
    expiresAt,
    consumedAt: null,
    createdAt,
  });

  return {
    id,
    clientId,
    clientName: client.clientName,
    redirectUri,
    state,
    scope,
    resource,
    expiresAt,
    createdAt,
  };
}

export async function getPendingOAuthRequestInfo(
  env: Env,
  id: string,
  now: number = Date.now(),
): Promise<PendingOAuthRequestInfo | null> {
  const nowIso = iso(now);
  const rows = await getDb(env.DB)
    .select({
      request: oauthPendingRequests,
      clientName: oauthClients.clientName,
    })
    .from(oauthPendingRequests)
    .innerJoin(
      oauthClients,
      eq(oauthClients.clientId, oauthPendingRequests.clientId),
    )
    .where(
      and(
        eq(oauthPendingRequests.id, id),
        isNull(oauthPendingRequests.consumedAt),
        gt(oauthPendingRequests.expiresAt, nowIso),
      ),
    )
    .limit(1);

  const row = rows[0];
  if (!row) {
    return null;
  }

  return {
    id: row.request.id,
    clientId: row.request.clientId,
    clientName: row.clientName,
    redirectUri: row.request.redirectUri,
    state: row.request.state,
    scope: row.request.scope,
    resource: row.request.resource,
    expiresAt: row.request.expiresAt,
    createdAt: row.request.createdAt,
  };
}

export async function approvePendingOAuthRequest(
  env: Env,
  id: string,
  userId: string,
  now: number = Date.now(),
): Promise<ApprovedOAuthRequest> {
  const db = getDb(env.DB);
  const nowIso = iso(now);

  const consumed = await db
    .update(oauthPendingRequests)
    .set({ consumedAt: nowIso })
    .where(
      and(
        eq(oauthPendingRequests.id, id),
        isNull(oauthPendingRequests.consumedAt),
        gt(oauthPendingRequests.expiresAt, nowIso),
      ),
    )
    .returning();

  const pending = consumed[0];
  if (!pending) {
    throw oauthError("invalid_request");
  }

  const code = `${OAUTH_CODE_PREFIX}${randomToken(32)}`;
  const codeHash = await sha256Hex(code);
  const codeExpiresAt = iso(now + CODE_TTL_MS);

  await db.insert(oauthAuthorizationCodes).values({
    codeHash,
    clientId: pending.clientId,
    userId,
    redirectUri: pending.redirectUri,
    codeChallenge: pending.codeChallenge,
    scope: pending.scope,
    resource: pending.resource,
    expiresAt: codeExpiresAt,
    consumedAt: null,
    createdAt: nowIso,
  });

  const clientRows = await db
    .select({ clientName: oauthClients.clientName })
    .from(oauthClients)
    .where(eq(oauthClients.clientId, pending.clientId))
    .limit(1);

  return {
    id: pending.id,
    clientId: pending.clientId,
    clientName: clientRows[0]?.clientName ?? "",
    redirectUri: pending.redirectUri,
    state: pending.state,
    scope: pending.scope,
    resource: pending.resource,
    expiresAt: pending.expiresAt,
    createdAt: pending.createdAt,
    code,
    codeExpiresAt,
  };
}

export async function denyPendingOAuthRequest(
  env: Env,
  id: string,
  now: number = Date.now(),
): Promise<boolean> {
  const nowIso = iso(now);
  const denied = await getDb(env.DB)
    .update(oauthPendingRequests)
    .set({ consumedAt: nowIso })
    .where(
      and(
        eq(oauthPendingRequests.id, id),
        isNull(oauthPendingRequests.consumedAt),
        gt(oauthPendingRequests.expiresAt, nowIso),
      ),
    )
    .returning({ id: oauthPendingRequests.id });
  return denied.length > 0;
}

interface TokenSource {
  clientId: string;
  userId: string;
  scope: string;
  resource: string;
}

async function mintTokenPair(
  env: Env,
  source: TokenSource,
  now: number,
): Promise<OAuthTokenResponse> {
  const accessToken = `${OAUTH_ACCESS_PREFIX}${randomToken(32)}`;
  const refreshToken = `${OAUTH_REFRESH_PREFIX}${randomToken(32)}`;
  const accessTokenHash = await sha256Hex(accessToken);
  const refreshTokenHash = await sha256Hex(refreshToken);
  const nowIso = iso(now);

  await getDb(env.DB).insert(oauthAccessTokens).values({
    id: crypto.randomUUID(),
    accessTokenHash,
    refreshTokenHash,
    previousRefreshTokenHash: null,
    rotatedAt: null,
    clientId: source.clientId,
    userId: source.userId,
    scope: source.scope,
    resource: source.resource,
    accessExpiresAt: iso(now + ACCESS_TTL_MS),
    refreshExpiresAt: iso(now + REFRESH_TTL_MS),
    revokedAt: null,
    lastUsedAt: null,
    createdAt: nowIso,
  });

  return {
    access_token: accessToken,
    token_type: "Bearer",
    expires_in: Math.floor(ACCESS_TTL_MS / 1000),
    refresh_token: refreshToken,
    refresh_expires_in: Math.floor(REFRESH_TTL_MS / 1000),
    scope: source.scope,
    resource: source.resource,
  };
}

function resolveClientId(
  params: TokenParams,
  basicClientId: string | undefined,
): string | null {
  const bodyClientId = readParam(params, "client_id");
  if (bodyClientId) {
    if (basicClientId !== undefined && basicClientId !== bodyClientId) {
      throw oauthError("invalid_client");
    }
    return bodyClientId;
  }
  if (basicClientId !== undefined) {
    return basicClientId;
  }
  return null;
}

async function exchangeAuthorizationCode(
  env: Env,
  params: TokenParams,
  basicClientId: string | undefined,
  now: number,
): Promise<OAuthTokenResponse> {
  const code = readParam(params, "code");
  const clientId = resolveClientId(params, basicClientId);
  const redirectUri = readParam(params, "redirect_uri");
  const codeVerifier = readParam(params, "code_verifier");

  if (!code || !clientId || !redirectUri || !codeVerifier) {
    throw oauthError("invalid_request");
  }

  const db = getDb(env.DB);
  const clientRows = await db
    .select({ grantTypesJson: oauthClients.grantTypesJson })
    .from(oauthClients)
    .where(eq(oauthClients.clientId, clientId))
    .limit(1);
  const client = clientRows[0];
  if (!client) {
    throw oauthError("invalid_client");
  }
  const grantTypes = parseStringArray(client.grantTypesJson);
  if (!grantTypes.includes("authorization_code")) {
    throw oauthError("unauthorized_client");
  }

  const nowIso = iso(now);
  const codeHash = await sha256Hex(code);

  const rows = await db
    .select()
    .from(oauthAuthorizationCodes)
    .where(
      and(
        eq(oauthAuthorizationCodes.codeHash, codeHash),
        isNull(oauthAuthorizationCodes.consumedAt),
        gt(oauthAuthorizationCodes.expiresAt, nowIso),
      ),
    )
    .limit(1);

  const codeRow = rows[0];
  if (!codeRow) {
    throw oauthError("invalid_grant");
  }
  if (codeRow.clientId !== clientId || codeRow.redirectUri !== redirectUri) {
    throw oauthError("invalid_grant");
  }

  const challenge = await computeCodeChallenge(codeVerifier);
  if (!timingSafeStringEqual(challenge, codeRow.codeChallenge)) {
    throw oauthError("invalid_grant");
  }

  const consumed = await db
    .update(oauthAuthorizationCodes)
    .set({ consumedAt: nowIso })
    .where(
      and(
        eq(oauthAuthorizationCodes.codeHash, codeHash),
        isNull(oauthAuthorizationCodes.consumedAt),
        gt(oauthAuthorizationCodes.expiresAt, nowIso),
      ),
    )
    .returning({ codeHash: oauthAuthorizationCodes.codeHash });

  if (consumed.length === 0) {
    throw oauthError("invalid_grant");
  }

  return mintTokenPair(
    env,
    {
      clientId: codeRow.clientId,
      userId: codeRow.userId,
      scope: codeRow.scope,
      resource: codeRow.resource,
    },
    now,
  );
}

async function exchangeRefreshToken(
  env: Env,
  params: TokenParams,
  basicClientId: string | undefined,
  now: number,
): Promise<OAuthTokenResponse> {
  const refreshToken = readParam(params, "refresh_token");
  const clientId = resolveClientId(params, basicClientId);
  if (!refreshToken) {
    throw oauthError("invalid_request");
  }

  const db = getDb(env.DB);
  const nowIso = iso(now);
  const refreshTokenHash = await sha256Hex(refreshToken);

  const currentRows = await db
    .select()
    .from(oauthAccessTokens)
    .where(
      and(
        eq(oauthAccessTokens.refreshTokenHash, refreshTokenHash),
        isNull(oauthAccessTokens.revokedAt),
        gt(oauthAccessTokens.refreshExpiresAt, nowIso),
      ),
    )
    .limit(1);

  const current = currentRows[0];
  if (current) {
    if (!clientId || clientId !== current.clientId) {
      throw oauthError("invalid_grant");
    }

    const clientRows = await db
      .select({ grantTypesJson: oauthClients.grantTypesJson })
      .from(oauthClients)
      .where(eq(oauthClients.clientId, current.clientId))
      .limit(1);
    const client = clientRows[0];
    if (!client || !parseStringArray(client.grantTypesJson).includes("refresh_token")) {
      throw oauthError("unauthorized_client");
    }

    const createdMs = Date.parse(current.createdAt);
    const absoluteMaxExpiresMs = Number.isFinite(createdMs)
      ? createdMs + REFRESH_MAX_LIFETIME_MS
      : now + REFRESH_TTL_MS;
    if (now >= absoluteMaxExpiresMs) {
      await db
        .update(oauthAccessTokens)
        .set({ revokedAt: nowIso })
        .where(
          and(
            eq(oauthAccessTokens.id, current.id),
            isNull(oauthAccessTokens.revokedAt),
          ),
        );
      throw oauthError("invalid_grant");
    }
    const nextRefreshExpiresMs = Math.min(
      now + REFRESH_TTL_MS,
      absoluteMaxExpiresMs,
    );

    const accessToken = `${OAUTH_ACCESS_PREFIX}${randomToken(32)}`;
    const nextRefreshToken = `${OAUTH_REFRESH_PREFIX}${randomToken(32)}`;
    const accessTokenHash = await sha256Hex(accessToken);
    const nextRefreshTokenHash = await sha256Hex(nextRefreshToken);

    const updated = await db
      .update(oauthAccessTokens)
      .set({
        accessTokenHash,
        refreshTokenHash: nextRefreshTokenHash,
        previousRefreshTokenHash: refreshTokenHash,
        rotatedAt: nowIso,
        accessExpiresAt: iso(now + ACCESS_TTL_MS),
        refreshExpiresAt: iso(nextRefreshExpiresMs),
        lastUsedAt: nowIso,
      })
      .where(
        and(
          eq(oauthAccessTokens.id, current.id),
          eq(oauthAccessTokens.refreshTokenHash, refreshTokenHash),
          isNull(oauthAccessTokens.revokedAt),
        ),
      )
      .returning({ id: oauthAccessTokens.id });

    if (updated.length > 0) {
      return {
        access_token: accessToken,
        token_type: "Bearer",
        expires_in: Math.floor(ACCESS_TTL_MS / 1000),
        refresh_token: nextRefreshToken,
        refresh_expires_in: Math.max(
          0,
          Math.floor((nextRefreshExpiresMs - now) / 1000),
        ),
        scope: current.scope,
        resource: current.resource,
      };
    }
  }

  const graceRows = await db
    .select()
    .from(oauthAccessTokens)
    .where(
      and(
        eq(oauthAccessTokens.previousRefreshTokenHash, refreshTokenHash),
        isNull(oauthAccessTokens.revokedAt),
      ),
    )
    .limit(1);

  const source = graceRows[0];
  if (!source) {
    throw oauthError("invalid_grant");
  }
  if (!clientId || clientId !== source.clientId) {
    throw oauthError("invalid_grant");
  }

  const graceClientRows = await db
    .select({ grantTypesJson: oauthClients.grantTypesJson })
    .from(oauthClients)
    .where(eq(oauthClients.clientId, source.clientId))
    .limit(1);
  const graceClient = graceClientRows[0];
  if (
    !graceClient ||
    !parseStringArray(graceClient.grantTypesJson).includes("refresh_token")
  ) {
    throw oauthError("unauthorized_client");
  }

  const rotatedAt = source.rotatedAt ? Date.parse(source.rotatedAt) : Number.NaN;
  if (
    !Number.isFinite(rotatedAt) ||
    rotatedAt > now ||
    now - rotatedAt > REFRESH_GRACE_MS
  ) {
    await db
      .update(oauthAccessTokens)
      .set({ revokedAt: nowIso })
      .where(
        and(
          eq(oauthAccessTokens.id, source.id),
          isNull(oauthAccessTokens.revokedAt),
        ),
      );
    throw oauthError("invalid_grant");
  }

  const sourceCreatedMs = Date.parse(source.createdAt);
  const sourceMaxExpiresMs = Number.isFinite(sourceCreatedMs)
    ? sourceCreatedMs + REFRESH_MAX_LIFETIME_MS
    : now + REFRESH_TTL_MS;
  if (now >= sourceMaxExpiresMs || source.refreshExpiresAt <= nowIso) {
    await db
      .update(oauthAccessTokens)
      .set({ revokedAt: nowIso })
      .where(
        and(
          eq(oauthAccessTokens.id, source.id),
          isNull(oauthAccessTokens.revokedAt),
        ),
      );
    throw oauthError("invalid_grant");
  }
  const graceRefreshExpiresMs = Math.min(
    now + REFRESH_TTL_MS,
    sourceMaxExpiresMs,
  );

  // Rotate the existing row in place instead of forking a new independent row.
  // Preserve previousRefreshTokenHash and rotatedAt so the grace window cannot
  // be extended indefinitely and replays outside the window revoke the family.
  const accessToken = `${OAUTH_ACCESS_PREFIX}${randomToken(32)}`;
  const nextRefreshToken = `${OAUTH_REFRESH_PREFIX}${randomToken(32)}`;
  const accessTokenHash = await sha256Hex(accessToken);
  const nextRefreshTokenHash = await sha256Hex(nextRefreshToken);

  const graceUpdated = await db
    .update(oauthAccessTokens)
    .set({
      accessTokenHash,
      refreshTokenHash: nextRefreshTokenHash,
      accessExpiresAt: iso(now + ACCESS_TTL_MS),
      refreshExpiresAt: iso(graceRefreshExpiresMs),
      lastUsedAt: nowIso,
    })
    .where(
      and(
        eq(oauthAccessTokens.id, source.id),
        eq(oauthAccessTokens.previousRefreshTokenHash, refreshTokenHash),
        isNull(oauthAccessTokens.revokedAt),
      ),
    )
    .returning({ id: oauthAccessTokens.id });

  if (graceUpdated.length === 0) {
    throw oauthError("invalid_grant");
  }

  return {
    access_token: accessToken,
    token_type: "Bearer",
    expires_in: Math.floor(ACCESS_TTL_MS / 1000),
    refresh_token: nextRefreshToken,
    refresh_expires_in: Math.max(
      0,
      Math.floor((graceRefreshExpiresMs - now) / 1000),
    ),
    scope: source.scope,
    resource: source.resource,
  };
}

export async function exchangeOAuthToken(
  env: Env,
  _origin: string,
  params: TokenParams,
  nowOrBasicClientId?: number | string,
  basicClientIdOrNow?: string | number,
  now?: number,
): Promise<OAuthTokenResponse> {
  let basicClientId: string | undefined;
  let effectiveNow: number | undefined;
  if (typeof nowOrBasicClientId === "string") {
    basicClientId = nowOrBasicClientId;
    if (typeof basicClientIdOrNow === "number") {
      effectiveNow = basicClientIdOrNow;
    }
  } else if (typeof nowOrBasicClientId === "number") {
    effectiveNow = nowOrBasicClientId;
    if (typeof basicClientIdOrNow === "string") {
      basicClientId = basicClientIdOrNow;
    }
  }
  if (effectiveNow === undefined) {
    effectiveNow = now ?? Date.now();
  }
  const grantType = readParam(params, "grant_type");
  if (grantType === "authorization_code") {
    return exchangeAuthorizationCode(env, params, basicClientId, effectiveNow);
  }
  if (grantType === "refresh_token") {
    return exchangeRefreshToken(env, params, basicClientId, effectiveNow);
  }
  throw oauthError("unsupported_grant_type");
}

export async function listUserOAuthConnections(
  env: Env,
  userId: string,
): Promise<OAuthConnection[]> {
  const rows = await getDb(env.DB)
    .select({
      token: oauthAccessTokens,
      clientName: oauthClients.clientName,
    })
    .from(oauthAccessTokens)
    .innerJoin(
      oauthClients,
      eq(oauthClients.clientId, oauthAccessTokens.clientId),
    )
    .where(
      and(
        eq(oauthAccessTokens.userId, userId),
        isNull(oauthAccessTokens.revokedAt),
      ),
    )
    .orderBy(desc(oauthAccessTokens.createdAt));

  return rows.map((row) => ({
    id: row.token.id,
    clientId: row.token.clientId,
    clientName: row.clientName,
    scope: row.token.scope,
    resource: row.token.resource,
    createdAt: row.token.createdAt,
    lastUsedAt: row.token.lastUsedAt,
    accessExpiresAt: row.token.accessExpiresAt,
    refreshExpiresAt: row.token.refreshExpiresAt,
    rotatedAt: row.token.rotatedAt,
  }));
}

export async function revokeUserOAuthConnection(
  env: Env,
  userId: string,
  tokenId: string,
  now: number = Date.now(),
): Promise<boolean> {
  const revoked = await getDb(env.DB)
    .update(oauthAccessTokens)
    .set({ revokedAt: iso(now) })
    .where(
      and(
        eq(oauthAccessTokens.userId, userId),
        eq(oauthAccessTokens.id, tokenId),
        isNull(oauthAccessTokens.revokedAt),
      ),
    )
    .returning({ id: oauthAccessTokens.id });
  return revoked.length > 0;
}
