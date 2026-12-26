import { redirect } from "react-router";
import {
  GoogleOAuthError,
  OAUTH_STATE_COOKIE,
  buildSessionCookie,
  clearOAuthStateCookie,
  exchangeGoogleCode,
  isSecureRequest,
  readCookie,
  verifySignedOAuthState,
  type GoogleUserProfile,
} from "../lib/google-oauth";
import { constantTimeEqual } from "../lib/auth";
import { upsertGoogleUserAndCreateSession } from "../lib/session";
import type { Route } from "./+types/auth.google.callback";

function errorRedirect(code: string, secure: boolean) {
  const headers = new Headers();
  headers.append("set-cookie", clearOAuthStateCookie({ secure }));
  headers.set("cache-control", "no-store");
  return redirect(`/?auth_error=${encodeURIComponent(code)}`, { headers });
}

export async function loader({ request, context }: Route.LoaderArgs) {
  const env = context.cloudflare.env;
  const url = new URL(request.url);
  const secure = isSecureRequest(request);

  if (!env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET || !env.AUTH_SECRET) {
    return redirect("/?auth_error=oauth_not_configured", {
      headers: { "cache-control": "no-store" },
    });
  }

  if (url.searchParams.get("error")) {
    return errorRedirect("access_denied", secure);
  }

  const state = url.searchParams.get("state") ?? "";
  const code = url.searchParams.get("code") ?? "";
  const cookieValue = readCookie(request, OAUTH_STATE_COOKIE);
  const stored = cookieValue
    ? await verifySignedOAuthState(env.AUTH_SECRET, cookieValue)
    : null;

  if (!stored || !state || !(await constantTimeEqual(stored.state, state))) {
    return errorRedirect("invalid_state", secure);
  }

  if (!code) {
    return errorRedirect("missing_code", secure);
  }

  const appUrl = env.APP_URL?.replace(/\/+$/, "") || url.origin;
  const redirectUri = `${appUrl}/auth/google/callback`;

  let profile: GoogleUserProfile;
  try {
    profile = await exchangeGoogleCode({
      code,
      codeVerifier: stored.codeVerifier,
      clientId: env.GOOGLE_CLIENT_ID,
      clientSecret: env.GOOGLE_CLIENT_SECRET,
      redirectUri,
      nonce: stored.nonce,
    });
  } catch (error) {
    const errorCode =
      error instanceof GoogleOAuthError ? error.code : "oauth_failed";
    return errorRedirect(errorCode, secure);
  }

  const userAgent = request.headers.get("user-agent") ?? "";
  const { token } = await upsertGoogleUserAndCreateSession(env, profile, {
    userAgent,
  });

  const headers = new Headers();
  headers.append("set-cookie", clearOAuthStateCookie({ secure }));
  headers.append("set-cookie", buildSessionCookie(token, { secure }));
  headers.set("cache-control", "no-store");

  return redirect(stored.returnTo, { headers });
}
