const encoder = new TextEncoder();
const decoder = new TextDecoder();

export const OAUTH_STATE_COOKIE = "jobot_oauth_state";
export const SESSION_COOKIE = "jobot_session";
export const OAUTH_STATE_TTL_SECONDS = 10 * 60;
export const SESSION_TTL_SECONDS = 30 * 24 * 60 * 60;

export const GOOGLE_AUTHORIZE_ENDPOINT =
  "https://accounts.google.com/o/oauth2/v2/auth";
export const GOOGLE_TOKEN_ENDPOINT = "https://oauth2.googleapis.com/token";
export const GOOGLE_USERINFO_ENDPOINT =
  "https://openidconnect.googleapis.com/v1/userinfo";
export const GOOGLE_ISSUERS = [
  "https://accounts.google.com",
  "accounts.google.com",
] as const;

export type GoogleOAuthErrorCode =
  | "not_configured"
  | "invalid_state"
  | "token_exchange_failed"
  | "invalid_id_token"
  | "unverified_email"
  | "userinfo_failed";

export class GoogleOAuthError extends Error {
  readonly code: GoogleOAuthErrorCode;

  constructor(code: GoogleOAuthErrorCode, message = code) {
    super(message);
    this.name = "GoogleOAuthError";
    this.code = code;
  }
}

export interface OAuthStateInput {
  state: string;
  nonce: string;
  codeVerifier: string;
  returnTo: string;
}

export interface OAuthState extends OAuthStateInput {
  issuedAt: number;
  expiresAt: number;
}

export interface CookieOptions {
  secure?: boolean;
  maxAge?: number;
  path?: string;
}

export interface GoogleAuthorizeParams {
  clientId: string;
  redirectUri: string;
  state: string;
  nonce: string;
  codeChallenge: string;
  scopes?: readonly string[];
}

export interface GoogleUserProfile {
  sub: string;
  email: string;
  emailVerified: boolean;
  name: string;
  avatarUrl: string;
}

export interface GoogleTokenResponse {
  accessToken: string;
  idToken: string;
  expiresIn: number;
  tokenType: string;
  scope: string;
}

export interface ExchangeGoogleCodeInput {
  code: string;
  codeVerifier: string;
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  nonce: string;
  fetchImpl?: typeof fetch;
  now?: number;
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

function base64UrlToBytes(value: string): Uint8Array {
  const padded = value.replace(/-/g, "+").replace(/_/g, "/");
  const padLength = (4 - (padded.length % 4)) % 4;
  const binary = atob(padded + "=".repeat(padLength));
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

function bytesToHex(bytes: Uint8Array): string {
  let hex = "";
  for (const byte of bytes) {
    hex += byte.toString(16).padStart(2, "0");
  }
  return hex;
}

export function randomToken(byteLength = 32): string {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  return bytesToBase64Url(bytes);
}

export function generateCodeVerifier(): string {
  return randomToken(32);
}

export async function computeCodeChallenge(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(verifier));
  return bytesToBase64Url(new Uint8Array(digest));
}

export async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(value));
  return bytesToHex(new Uint8Array(digest));
}

async function importHmacKey(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
}

async function signPayload(secret: string, payload: string): Promise<string> {
  const key = await importHmacKey(secret);
  const signature = await crypto.subtle.sign(
    "HMAC",
    key,
    encoder.encode(payload),
  );
  return bytesToBase64Url(new Uint8Array(signature));
}

function constantTimeStringEqual(left: string, right: string): boolean {
  if (left.length !== right.length) {
    return false;
  }
  const leftBytes = encoder.encode(left);
  const rightBytes = encoder.encode(right);
  return crypto.subtle.timingSafeEqual(leftBytes, rightBytes);
}

export async function createSignedOAuthState(
  secret: string,
  input: OAuthStateInput,
  options: { ttlSeconds?: number; now?: number } = {},
): Promise<string> {
  const now = options.now ?? Date.now();
  const ttlSeconds = options.ttlSeconds ?? OAUTH_STATE_TTL_SECONDS;
  const payload: OAuthState = {
    state: input.state,
    nonce: input.nonce,
    codeVerifier: input.codeVerifier,
    returnTo: sanitizeReturnTo(input.returnTo),
    issuedAt: now,
    expiresAt: now + ttlSeconds * 1000,
  };
  const encoded = bytesToBase64Url(encoder.encode(JSON.stringify(payload)));
  const signature = await signPayload(secret, encoded);
  return `${encoded}.${signature}`;
}

export async function verifySignedOAuthState(
  secret: string,
  token: string,
  now = Date.now(),
): Promise<OAuthState | null> {
  if (!secret || !token) {
    return null;
  }
  const separator = token.lastIndexOf(".");
  if (separator <= 0 || separator === token.length - 1) {
    return null;
  }
  const encoded = token.slice(0, separator);
  const signature = token.slice(separator + 1);
  const expected = await signPayload(secret, encoded);
  if (!constantTimeStringEqual(signature, expected)) {
    return null;
  }
  try {
    const parsed = JSON.parse(decoder.decode(base64UrlToBytes(encoded))) as
      | Partial<OAuthState>
      | null;
    if (
      !parsed ||
      typeof parsed.state !== "string" ||
      typeof parsed.nonce !== "string" ||
      typeof parsed.codeVerifier !== "string" ||
      typeof parsed.returnTo !== "string" ||
      typeof parsed.expiresAt !== "number"
    ) {
      return null;
    }
    if (parsed.expiresAt <= now) {
      return null;
    }
    return {
      state: parsed.state,
      nonce: parsed.nonce,
      codeVerifier: parsed.codeVerifier,
      returnTo: sanitizeReturnTo(parsed.returnTo),
      issuedAt: typeof parsed.issuedAt === "number" ? parsed.issuedAt : 0,
      expiresAt: parsed.expiresAt,
    };
  } catch {
    return null;
  }
}

export function sanitizeReturnTo(value: string | null | undefined): string {
  if (!value) {
    return "/";
  }
  if (!value.startsWith("/")) {
    return "/";
  }
  if (value.startsWith("//")) {
    return "/";
  }
  if (value.includes("\\")) {
    return "/";
  }
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(value)) {
    return "/";
  }
  return value.slice(0, 2048);
}

export function readCookie(request: Request, name: string): string | null {
  const header = request.headers.get("cookie");
  if (!header) {
    return null;
  }
  for (const part of header.split(";")) {
    const separator = part.indexOf("=");
    if (separator === -1) {
      continue;
    }
    const key = part.slice(0, separator).trim();
    if (key === name) {
      return part.slice(separator + 1).trim();
    }
  }
  return null;
}

export function isSecureRequest(request: Request): boolean {
  return new URL(request.url).protocol === "https:";
}

function serializeCookie(
  name: string,
  value: string,
  options: CookieOptions = {},
): string {
  const segments = [
    `${name}=${value}`,
    `Path=${options.path ?? "/"}`,
    `Max-Age=${options.maxAge ?? 0}`,
    "HttpOnly",
    "SameSite=Lax",
  ];
  if (options.secure) {
    segments.push("Secure");
  }
  return segments.join("; ");
}

export async function buildOAuthStateCookie(
  secret: string,
  input: OAuthStateInput,
  options: CookieOptions & { now?: number } = {},
): Promise<string> {
  const token = await createSignedOAuthState(secret, input, {
    now: options.now,
    ttlSeconds: options.maxAge ?? OAUTH_STATE_TTL_SECONDS,
  });
  return serializeCookie(OAUTH_STATE_COOKIE, token, {
    secure: options.secure,
    path: options.path,
    maxAge: options.maxAge ?? OAUTH_STATE_TTL_SECONDS,
  });
}

export function clearOAuthStateCookie(options: CookieOptions = {}): string {
  return serializeCookie(OAUTH_STATE_COOKIE, "", {
    secure: options.secure,
    path: options.path,
    maxAge: 0,
  });
}

export function buildSessionCookie(
  token: string,
  options: CookieOptions = {},
): string {
  return serializeCookie(SESSION_COOKIE, token, {
    secure: options.secure,
    path: options.path,
    maxAge: options.maxAge ?? SESSION_TTL_SECONDS,
  });
}

export function clearSessionCookie(options: CookieOptions = {}): string {
  return serializeCookie(SESSION_COOKIE, "", {
    secure: options.secure,
    path: options.path,
    maxAge: 0,
  });
}

export function verifySameOrigin(request: Request): boolean {
  const origin = request.headers.get("origin");
  const requestOrigin = new URL(request.url).origin;
  if (origin) {
    return origin === requestOrigin;
  }
  const site = request.headers.get("sec-fetch-site");
  if (site === "same-origin") {
    return true;
  }
  const referer = request.headers.get("referer");
  if (referer) {
    try {
      return new URL(referer).origin === requestOrigin;
    } catch {
      return false;
    }
  }
  return false;
}

export function buildGoogleAuthorizeUrl(
  params: GoogleAuthorizeParams,
): string {
  const url = new URL(GOOGLE_AUTHORIZE_ENDPOINT);
  url.searchParams.set("client_id", params.clientId);
  url.searchParams.set("redirect_uri", params.redirectUri);
  url.searchParams.set("response_type", "code");
  url.searchParams.set(
    "scope",
    (params.scopes ?? ["openid", "email", "profile"]).join(" "),
  );
  url.searchParams.set("state", params.state);
  url.searchParams.set("nonce", params.nonce);
  url.searchParams.set("code_challenge", params.codeChallenge);
  url.searchParams.set("code_challenge_method", "S256");
  url.searchParams.set("access_type", "online");
  url.searchParams.set("prompt", "select_account");
  return url.toString();
}

function decodeJwtPayload(token: string): Record<string, unknown> | null {
  const parts = token.split(".");
  if (parts.length !== 3) {
    return null;
  }
  try {
    const parsed = JSON.parse(
      decoder.decode(base64UrlToBytes(parts[1])),
    ) as unknown;
    return typeof parsed === "object" && parsed !== null
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function audienceMatches(aud: unknown, clientId: string): boolean {
  if (typeof aud === "string") {
    return aud === clientId;
  }
  if (Array.isArray(aud)) {
    return aud.some((entry) => entry === clientId);
  }
  return false;
}

export async function exchangeGoogleCode(
  input: ExchangeGoogleCodeInput,
): Promise<GoogleUserProfile> {
  const fetchImpl = input.fetchImpl ?? fetch;
  const now = input.now ?? Date.now();

  const tokenBody = new URLSearchParams({
    code: input.code,
    client_id: input.clientId,
    client_secret: input.clientSecret,
    redirect_uri: input.redirectUri,
    grant_type: "authorization_code",
    code_verifier: input.codeVerifier,
  });

  const tokenResponse = await fetchImpl(GOOGLE_TOKEN_ENDPOINT, {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      accept: "application/json",
    },
    body: tokenBody.toString(),
  });

  if (!tokenResponse.ok) {
    throw new GoogleOAuthError("token_exchange_failed");
  }

  const tokenJson = (await tokenResponse.json()) as Record<string, unknown>;
  const accessToken =
    typeof tokenJson.access_token === "string" ? tokenJson.access_token : "";
  const idToken = typeof tokenJson.id_token === "string" ? tokenJson.id_token : "";

  if (!accessToken || !idToken) {
    throw new GoogleOAuthError("token_exchange_failed");
  }

  const claims = decodeJwtPayload(idToken);
  if (!claims) {
    throw new GoogleOAuthError("invalid_id_token");
  }
  if (!GOOGLE_ISSUERS.includes(claims.iss as (typeof GOOGLE_ISSUERS)[number])) {
    throw new GoogleOAuthError("invalid_id_token");
  }
  if (!audienceMatches(claims.aud, input.clientId)) {
    throw new GoogleOAuthError("invalid_id_token");
  }
  if (claims.nonce !== input.nonce) {
    throw new GoogleOAuthError("invalid_id_token");
  }
  if (
    typeof claims.exp !== "number" ||
    claims.exp * 1000 <= now
  ) {
    throw new GoogleOAuthError("invalid_id_token");
  }

  const userinfoResponse = await fetchImpl(GOOGLE_USERINFO_ENDPOINT, {
    headers: {
      authorization: `Bearer ${accessToken}`,
      accept: "application/json",
    },
  });

  if (!userinfoResponse.ok) {
    throw new GoogleOAuthError("userinfo_failed");
  }

  const userinfo = (await userinfoResponse.json()) as Record<string, unknown>;
  const sub = typeof userinfo.sub === "string" ? userinfo.sub : "";
  const email = typeof userinfo.email === "string" ? userinfo.email : "";
  if (!sub || !email) {
    throw new GoogleOAuthError("userinfo_failed");
  }
  if (typeof claims.sub === "string" && claims.sub !== sub) {
    throw new GoogleOAuthError("invalid_id_token");
  }
  if (userinfo.email_verified !== true) {
    throw new GoogleOAuthError("unverified_email");
  }

  return {
    sub,
    email,
    emailVerified: true,
    name: typeof userinfo.name === "string" ? userinfo.name : "",
    avatarUrl: typeof userinfo.picture === "string" ? userinfo.picture : "",
  };
}
