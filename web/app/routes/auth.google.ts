import { redirect } from "react-router";
import {
  buildGoogleAuthorizeUrl,
  buildOAuthStateCookie,
  computeCodeChallenge,
  generateCodeVerifier,
  isSecureRequest,
  randomToken,
  sanitizeReturnTo,
} from "../lib/google-oauth";
import type { Route } from "./+types/auth.google";

export async function loader({ request, context }: Route.LoaderArgs) {
  const env = context.cloudflare.env;
  const url = new URL(request.url);
  const returnTo = sanitizeReturnTo(url.searchParams.get("return_to"));

  if (!env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET || !env.AUTH_SECRET) {
    return redirect("/?auth_error=oauth_not_configured", {
      headers: { "cache-control": "no-store" },
    });
  }

  const appUrl = env.APP_URL?.replace(/\/+$/, "") || url.origin;
  const redirectUri = `${appUrl}/auth/google/callback`;
  const state = randomToken(24);
  const nonce = randomToken(24);
  const codeVerifier = generateCodeVerifier();
  const codeChallenge = await computeCodeChallenge(codeVerifier);
  const secure = isSecureRequest(request);

  const cookie = await buildOAuthStateCookie(
    env.AUTH_SECRET,
    { state, nonce, codeVerifier, returnTo },
    { secure },
  );

  const authorizeUrl = buildGoogleAuthorizeUrl({
    clientId: env.GOOGLE_CLIENT_ID,
    redirectUri,
    state,
    nonce,
    codeChallenge,
  });

  return redirect(authorizeUrl, {
    headers: { "set-cookie": cookie, "cache-control": "no-store" },
  });
}
