export const THEME_INIT_SCRIPT = `(function(){try{var t=localStorage.getItem("jobot.theme.v1");if(t!=="light"&&t!=="dark"){t="dark";}var r=document.documentElement;r.classList.toggle("light",t==="light");r.dataset.theme=t;var m=document.querySelector('meta[name="theme-color"]');if(m){m.setAttribute("content",t==="light"?"#fbfbfd":"#0d111a");}}catch(e){}})();`;

export const THEME_INIT_SCRIPT_HASH =
  "sha256-HaC5YBrI3f+cOyG16SKvQ6We2XYMLpC+sjDA6CSKXc0=";

export const DEFAULT_REFERRER_POLICY = "strict-origin-when-cross-origin";
export const PERMISSIONS_POLICY = "camera=(), microphone=(), geolocation=()";

export function buildCspHeader(): string {
  return [
    "default-src 'self'",
    "script-src 'self' 'unsafe-inline'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: https:",
    "font-src 'self' data:",
    "connect-src 'self'",
    "frame-ancestors 'none'",
    "base-uri 'self'",
    "form-action 'self' https://accounts.google.com",
    "object-src 'none'",
  ].join("; ");
}

export function buildCspReportOnlyHeader(): string {
  return [
    "default-src 'self'",
    `script-src 'self' '${THEME_INIT_SCRIPT_HASH}'`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: https:",
    "font-src 'self' data:",
    "connect-src 'self'",
    "frame-ancestors 'none'",
    "base-uri 'self'",
    "form-action 'self' https://accounts.google.com",
    "object-src 'none'",
  ].join("; ");
}

const NULL_BODY_STATUSES = new Set([204, 205, 304]);

export function applySecurityHeaders(response: Response): Response {
  if (response.status === 101) {
    return response;
  }

  const headers = new Headers(response.headers);
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("X-Frame-Options", "DENY");

  if (!headers.has("referrer-policy")) {
    headers.set("Referrer-Policy", DEFAULT_REFERRER_POLICY);
  }
  if (!headers.has("permissions-policy")) {
    headers.set("Permissions-Policy", PERMISSIONS_POLICY);
  }

  const contentType = (headers.get("content-type") ?? "").toLowerCase();
  if (contentType.includes("text/html")) {
    if (!headers.has("content-security-policy")) {
      headers.set("Content-Security-Policy", buildCspHeader());
    }
    if (!headers.has("content-security-policy-report-only")) {
      headers.set(
        "Content-Security-Policy-Report-Only",
        buildCspReportOnlyHeader(),
      );
    }
  }

  return new Response(
    NULL_BODY_STATUSES.has(response.status) ? null : response.body,
    {
      status: response.status,
      statusText: response.statusText,
      headers,
    },
  );
}
