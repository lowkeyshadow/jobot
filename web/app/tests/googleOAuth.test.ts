import { describe, expect, it } from "vitest";
import {
  GOOGLE_TOKEN_ENDPOINT,
  GOOGLE_USERINFO_ENDPOINT,
  GoogleOAuthError,
  OAUTH_STATE_COOKIE,
  OAUTH_STATE_TTL_SECONDS,
  SESSION_COOKIE,
  SESSION_TTL_SECONDS,
  buildGoogleAuthorizeUrl,
  buildOAuthStateCookie,
  buildSessionCookie,
  clearSessionCookie,
  computeCodeChallenge,
  createSignedOAuthState,
  exchangeGoogleCode,
  isSecureRequest,
  randomToken,
  sanitizeReturnTo,
  verifySameOrigin,
  verifySignedOAuthState,
} from "../lib/google-oauth";

const SECRET = "test-auth-secret-value";

function base64urlJson(value: unknown): string {
  return Buffer.from(JSON.stringify(value)).toString("base64url");
}

function makeIdToken(claims: Record<string, unknown>): string {
  return `${base64urlJson({ alg: "RS256", typ: "JWT" })}.${base64urlJson(claims)}.signature`;
}

function stateInput() {
  return {
    state: "state-123",
    nonce: "nonce-456",
    codeVerifier: "verifier-789",
    returnTo: "/jobs?q=rust",
  };
}

describe("PKCE", () => {
  it("computes the RFC 7636 S256 challenge", async () => {
    await expect(
      computeCodeChallenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"),
    ).resolves.toBe("E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM");
  });

  it("generates unique random tokens", () => {
    expect(randomToken(16)).not.toBe(randomToken(16));
  });
});

describe("sanitizeReturnTo", () => {
  it("keeps relative paths", () => {
    expect(sanitizeReturnTo("/jobs?q=rust")).toBe("/jobs?q=rust");
    expect(sanitizeReturnTo("/")).toBe("/");
  });

  it("blocks absolute, protocol-relative and backslash paths", () => {
    expect(sanitizeReturnTo("https://evil.example")).toBe("/");
    expect(sanitizeReturnTo("//evil.example")).toBe("/");
    expect(sanitizeReturnTo("/\\evil.example")).toBe("/");
    expect(sanitizeReturnTo("/\tevil")).toBe("/");
  });

  it("falls back for empty input", () => {
    expect(sanitizeReturnTo(null)).toBe("/");
    expect(sanitizeReturnTo(undefined)).toBe("/");
    expect(sanitizeReturnTo("")).toBe("/");
  });
});

describe("signed OAuth state", () => {
  it("round-trips valid state", async () => {
    const token = await createSignedOAuthState(SECRET, stateInput());
    const parsed = await verifySignedOAuthState(SECRET, token);
    expect(parsed).toMatchObject(stateInput());
  });

  it("rejects tampered state", async () => {
    const token = await createSignedOAuthState(SECRET, stateInput());
    const [payload] = token.split(".");
    await expect(
      verifySignedOAuthState(SECRET, `${payload}.deadbeef`),
    ).resolves.toBeNull();
  });

  it("rejects state signed with another secret", async () => {
    const token = await createSignedOAuthState("other", stateInput());
    await expect(verifySignedOAuthState(SECRET, token)).resolves.toBeNull();
  });

  it("rejects expired state", async () => {
    const token = await createSignedOAuthState(SECRET, stateInput(), {
      now: Date.now() - (OAUTH_STATE_TTL_SECONDS + 10) * 1000,
    });
    await expect(verifySignedOAuthState(SECRET, token)).resolves.toBeNull();
  });

  it("rejects malformed cookies", async () => {
    await expect(verifySignedOAuthState(SECRET, "")).resolves.toBeNull();
    await expect(verifySignedOAuthState(SECRET, "no-dot")).resolves.toBeNull();
    await expect(verifySignedOAuthState("", "a.b")).resolves.toBeNull();
  });
});

describe("cookie helpers", () => {
  it("serializes the OAuth state cookie with a 10 minute TTL", async () => {
    const cookie = await buildOAuthStateCookie(SECRET, stateInput(), {
      secure: true,
    });
    expect(cookie.startsWith(`${OAUTH_STATE_COOKIE}=`)).toBe(true);
    expect(cookie).toContain(`Max-Age=${OAUTH_STATE_TTL_SECONDS}`);
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("SameSite=Lax");
    expect(cookie).toContain("Secure");
    expect(cookie).toContain("Path=/");
  });

  it("serializes the session cookie with a 30 day TTL", () => {
    const cookie = buildSessionCookie("token-value", { secure: true });
    expect(cookie.startsWith(`${SESSION_COOKIE}=token-value`)).toBe(true);
    expect(cookie).toContain(`Max-Age=${SESSION_TTL_SECONDS}`);
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("SameSite=Lax");
    expect(cookie).toContain("Secure");
  });

  it("omits Secure over plain HTTP and clears cookies with Max-Age=0", () => {
    const session = buildSessionCookie("token-value", { secure: false });
    expect(session).not.toContain("Secure");
    expect(clearSessionCookie({ secure: false })).toContain("Max-Age=0");
  });
});

describe("buildGoogleAuthorizeUrl", () => {
  it("targets Google with PKCE S256 parameters", () => {
    const url = new URL(
      buildGoogleAuthorizeUrl({
        clientId: "client-1",
        redirectUri: "https://jobot.example/auth/google/callback",
        state: "state-1",
        nonce: "nonce-1",
        codeChallenge: "challenge-1",
      }),
    );
    expect(url.origin + url.pathname).toBe(
      "https://accounts.google.com/o/oauth2/v2/auth",
    );
    expect(url.searchParams.get("client_id")).toBe("client-1");
    expect(url.searchParams.get("response_type")).toBe("code");
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.searchParams.get("code_challenge")).toBe("challenge-1");
    expect(url.searchParams.get("state")).toBe("state-1");
    expect(url.searchParams.get("nonce")).toBe("nonce-1");
    expect(url.searchParams.get("scope")).toBe("openid email profile");
  });
});

describe("verifySameOrigin", () => {
  it("accepts a matching Origin header", () => {
    const request = new Request("https://jobot.example/api", {
      method: "POST",
      headers: { origin: "https://jobot.example" },
    });
    expect(verifySameOrigin(request)).toBe(true);
  });

  it("rejects a mismatched or missing origin", () => {
    const cross = new Request("https://jobot.example/api", {
      method: "POST",
      headers: { origin: "https://evil.example" },
    });
    const missing = new Request("https://jobot.example/api", {
      method: "POST",
    });
    expect(verifySameOrigin(cross)).toBe(false);
    expect(verifySameOrigin(missing)).toBe(false);
  });

  it("accepts same-origin fetch metadata and matching referer", () => {
    const metadata = new Request("https://jobot.example/api", {
      method: "POST",
      headers: { "sec-fetch-site": "same-origin" },
    });
    const referer = new Request("https://jobot.example/api", {
      method: "POST",
      headers: { referer: "https://jobot.example/page" },
    });
    expect(verifySameOrigin(metadata)).toBe(true);
    expect(verifySameOrigin(referer)).toBe(true);
  });
});

describe("isSecureRequest", () => {
  it("detects HTTPS", () => {
    expect(isSecureRequest(new Request("https://jobot.example/"))).toBe(true);
    expect(isSecureRequest(new Request("http://jobot.example/"))).toBe(false);
  });
});

describe("exchangeGoogleCode", () => {
  const now = 1_700_000_000_000;

  function tokenResponse(claims: Record<string, unknown>) {
    return Response.json({
      access_token: "access-token",
      id_token: makeIdToken(claims),
      expires_in: 3600,
      token_type: "Bearer",
      scope: "openid email profile",
    });
  }

  function validClaims(overrides: Record<string, unknown> = {}) {
    return {
      iss: "https://accounts.google.com",
      aud: "client-1",
      sub: "google-sub-1",
      nonce: "nonce-1",
      exp: Math.floor(now / 1000) + 300,
      ...overrides,
    };
  }

  it("exchanges the code and returns a verified profile", async () => {
    const seen: { tokenBody: string | null } = { tokenBody: null };
    const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === GOOGLE_TOKEN_ENDPOINT) {
        seen.tokenBody =
          typeof init?.body === "string" ? init.body : null;
        return tokenResponse(validClaims());
      }
      if (url === GOOGLE_USERINFO_ENDPOINT) {
        return Response.json({
          sub: "google-sub-1",
          email: "ada@example.com",
          email_verified: true,
          name: "Ada Lovelace",
          picture: "https://example.com/avatar.png",
        });
      }
      throw new Error(`unexpected url ${url}`);
    }) as typeof fetch;

    const profile = await exchangeGoogleCode({
      code: "auth-code",
      codeVerifier: "verifier-1",
      clientId: "client-1",
      clientSecret: "secret-1",
      redirectUri: "https://jobot.example/auth/google/callback",
      nonce: "nonce-1",
      fetchImpl,
      now,
    });

    expect(profile).toEqual({
      sub: "google-sub-1",
      email: "ada@example.com",
      emailVerified: true,
      name: "Ada Lovelace",
      avatarUrl: "https://example.com/avatar.png",
    });
    expect(seen.tokenBody).toContain("code_verifier=verifier-1");
    expect(seen.tokenBody).toContain("grant_type=authorization_code");
  });

  it("rejects an unverified email", async () => {
    const fetchImpl = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === GOOGLE_TOKEN_ENDPOINT) {
        return tokenResponse(validClaims());
      }
      return Response.json({
        sub: "google-sub-1",
        email: "ada@example.com",
        email_verified: false,
      });
    }) as typeof fetch;

    await expect(
      exchangeGoogleCode({
        code: "auth-code",
        codeVerifier: "verifier-1",
        clientId: "client-1",
        clientSecret: "secret-1",
        redirectUri: "https://jobot.example/auth/google/callback",
        nonce: "nonce-1",
        fetchImpl,
        now,
      }),
    ).rejects.toMatchObject({ code: "unverified_email" });
  });

  it("rejects a nonce or audience mismatch", async () => {
    const nonceFetch = (async (input: RequestInfo | URL) => {
      if (String(input) === GOOGLE_TOKEN_ENDPOINT) {
        return tokenResponse(validClaims({ nonce: "wrong" }));
      }
      throw new Error("userinfo should not be called");
    }) as typeof fetch;

    await expect(
      exchangeGoogleCode({
        code: "auth-code",
        codeVerifier: "verifier-1",
        clientId: "client-1",
        clientSecret: "secret-1",
        redirectUri: "https://jobot.example/auth/google/callback",
        nonce: "nonce-1",
        fetchImpl: nonceFetch,
        now,
      }),
    ).rejects.toMatchObject({ code: "invalid_id_token" });

    const audienceFetch = (async (input: RequestInfo | URL) => {
      if (String(input) === GOOGLE_TOKEN_ENDPOINT) {
        return tokenResponse(validClaims({ aud: "someone-else" }));
      }
      throw new Error("userinfo should not be called");
    }) as typeof fetch;

    await expect(
      exchangeGoogleCode({
        code: "auth-code",
        codeVerifier: "verifier-1",
        clientId: "client-1",
        clientSecret: "secret-1",
        redirectUri: "https://jobot.example/auth/google/callback",
        nonce: "nonce-1",
        fetchImpl: audienceFetch,
        now,
      }),
    ).rejects.toBeInstanceOf(GoogleOAuthError);
  });

  it("rejects expired id tokens", async () => {
    const fetchImpl = (async (input: RequestInfo | URL) => {
      if (String(input) === GOOGLE_TOKEN_ENDPOINT) {
        return tokenResponse(
          validClaims({ exp: Math.floor(now / 1000) - 1 }),
        );
      }
      throw new Error("userinfo should not be called");
    }) as typeof fetch;

    await expect(
      exchangeGoogleCode({
        code: "auth-code",
        codeVerifier: "verifier-1",
        clientId: "client-1",
        clientSecret: "secret-1",
        redirectUri: "https://jobot.example/auth/google/callback",
        nonce: "nonce-1",
        fetchImpl,
        now,
      }),
    ).rejects.toMatchObject({ code: "invalid_id_token" });
  });

  it("rejects a failed token exchange", async () => {
    const fetchImpl = (async () =>
      new Response("bad request", { status: 400 })) as typeof fetch;

    await expect(
      exchangeGoogleCode({
        code: "auth-code",
        codeVerifier: "verifier-1",
        clientId: "client-1",
        clientSecret: "secret-1",
        redirectUri: "https://jobot.example/auth/google/callback",
        nonce: "nonce-1",
        fetchImpl,
        now,
      }),
    ).rejects.toMatchObject({ code: "token_exchange_failed" });
  });
});

describe("auth.google.callback state verification", () => {
  it("rejects mismatched OAuth state using constant-time comparison", async () => {
    const { loader: callbackLoader } = await import(
      "../routes/auth.google.callback"
    );
    const stateCookie = await buildOAuthStateCookie(SECRET, stateInput());
    const cookiePair = stateCookie.split(";")[0];
    const response = await callbackLoader({
      request: new Request(
        "https://jobot.example/auth/google/callback?state=wrong-state&code=abc",
        {
          headers: { cookie: cookiePair },
        },
      ),
      params: {},
      context: {
        cloudflare: {
          env: {
            GOOGLE_CLIENT_ID: "cid",
            GOOGLE_CLIENT_SECRET: "csecret",
            AUTH_SECRET: SECRET,
          } as unknown as Env,
          ctx: { waitUntil: () => {}, passThroughOnException: () => {} },
        },
      },
    } as any);
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toContain("auth_error=invalid_state");
    expect(response.headers.get("cache-control")).toBe("no-store");
  });
});
