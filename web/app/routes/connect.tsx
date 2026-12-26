import { useEffect, useRef, useState } from "react";
import { Form, Link, redirect } from "react-router";
import { verifySameOrigin } from "../lib/google-oauth";
import { getSessionFromRequest } from "../lib/session";
import {
  approvePendingOAuthRequest,
  buildOAuthCallbackRedirect,
  denyPendingOAuthRequest,
  getPendingOAuthRequestInfo,
  type PendingOAuthRequestInfo,
} from "../lib/mcp/oauth";
import type { Route } from "./+types/connect";

const buttonClass =
  "inline-flex h-7 items-center justify-center rounded-md border border-hairline bg-surface-2 px-2.5 font-mono text-[11px] text-heading transition-colors hover:bg-surface-hover";
const accentButtonClass =
  "inline-flex h-8 items-center justify-center rounded-md border border-accent bg-accent-soft px-3 text-sm font-medium text-accent transition-colors hover:bg-accent hover:text-accent-fg";
const dangerButtonClass =
  "inline-flex h-8 items-center justify-center rounded-md border border-danger px-3 font-mono text-[11px] font-medium text-danger transition-colors hover:bg-surface-hover";

const SCOPE_DESCRIPTIONS: Record<string, { label: string; detail: string }> = {
  "jobs:read": {
    label: "Read job listings",
    detail: "Search and browse active job postings and match details.",
  },
  "profile:read": {
    label: "Read your profile",
    detail: "View your saved preferences, interests, and radars.",
  },
  "profile:write": {
    label: "Update your profile",
    detail: "Modify your saved preferences, interests, and radars.",
  },
  "pipeline:read": {
    label: "Read your job pipeline",
    detail: "View your saved, applied, and hidden jobs.",
  },
  "pipeline:write": {
    label: "Manage your job pipeline",
    detail: "Save, hide, or update application status on jobs.",
  },
  "mcp:read": {
    label: "Read-only MCP access",
    detail: "Query Jobot jobs and profile context from your MCP client.",
  },
  "mcp:write": {
    label: "Write MCP access",
    detail: "Save jobs and update pipeline state from your MCP client.",
  },
  openid: {
    label: "Verify your identity",
    detail: "Confirm your account identifier during sign-in.",
  },
  email: {
    label: "View your email address",
    detail: "Access the email address linked to your Jobot account.",
  },
  profile: {
    label: "View your basic profile",
    detail: "Access your display name and avatar.",
  },
};

function describeScope(scope: string): { label: string; detail: string } {
  const known = SCOPE_DESCRIPTIONS[scope];
  if (known) {
    return known;
  }
  const readable = scope.replace(/[:._-]+/g, " ").trim();
  return {
    label: readable ? readable.charAt(0).toUpperCase() + readable.slice(1) : scope,
    detail: "Access requested by this MCP client.",
  };
}

function userInitials(user: ConnectUser): string {
  const source = user.name.trim() || user.email;
  const parts = source.split(/[\s@._-]+/).filter(Boolean);
  const initials = parts
    .slice(0, 2)
    .map((part) => part.charAt(0).toUpperCase())
    .join("");
  return initials || "?";
}

interface ConnectUser {
  id: string;
  name: string;
  email: string;
  avatarUrl: string;
}

interface QuickConnectData {
  mode: "quick";
  mcpUrl: string;
  signInUrl: string | null;
  user: ConnectUser | null;
}

interface ConsentData {
  mode: "consent";
  mcpUrl: string;
  signInUrl: string;
  request: PendingOAuthRequestInfo;
  redirectOrigin: string;
  user: ConnectUser | null;
}

interface ErrorData {
  mode: "error";
  mcpUrl: string;
  signInUrl: string | null;
  message: string;
  user: ConnectUser | null;
}

type ConnectData = QuickConnectData | ConsentData | ErrorData;

function toPublicUser(user: {
  id: string;
  name: string;
  email: string;
  avatarUrl: string;
}): ConnectUser {
  return { id: user.id, name: user.name, email: user.email, avatarUrl: user.avatarUrl };
}

export function headers(): HeadersInit {
  return {
    "Cache-Control": "private, no-store",
    "Referrer-Policy": "no-referrer",
  };
}

export function meta(): Route.MetaDescriptors {
  return [{ title: "Jobot — Connect" }];
}

export async function loader({ request, context }: Route.LoaderArgs) {
  const env = context.cloudflare.env;
  const url = new URL(request.url);
  const oauthRequestId = url.searchParams.get("oauth_request_id") ?? null;
  const origin = url.origin;

  const session = await getSessionFromRequest(
    request,
    env,
    context.cloudflare.ctx,
  );
  const user = session ? toPublicUser(session.user) : null;

  const returnTo = oauthRequestId
    ? `/connect?oauth_request_id=${encodeURIComponent(oauthRequestId)}`
    : "/connect";
  const signInUrl = `/auth/google?return_to=${encodeURIComponent(returnTo)}`;
  const mcpUrl = `${origin}/mcp`;

  if (oauthRequestId) {
    const info = await getPendingOAuthRequestInfo(env, oauthRequestId);
    if (!info) {
      return {
        mode: "error",
        mcpUrl,
        signInUrl: user ? null : signInUrl,
        message: "This connection request is invalid or has already expired.",
        user,
      } satisfies ErrorData;
    }
    return {
      mode: "consent",
      mcpUrl,
      signInUrl,
      request: info,
      redirectOrigin: new URL(info.redirectUri).origin,
      user,
    } satisfies ConsentData;
  }

  return {
    mode: "quick",
    mcpUrl,
    signInUrl: user ? null : signInUrl,
    user,
  } satisfies QuickConnectData;
}

export async function action({ request, context }: Route.ActionArgs) {
  const env = context.cloudflare.env;
  const url = new URL(request.url);

  if (!verifySameOrigin(request)) {
    return Response.json(
      { error: "invalid_origin" },
      { status: 403, headers: { "cache-control": "no-store" } },
    );
  }

  const session = await getSessionFromRequest(
    request,
    env,
    context.cloudflare.ctx,
  );
  if (!session) {
    const returnTo = `/connect${url.search}`;
    return redirect(
      `/auth/google?return_to=${encodeURIComponent(returnTo)}`,
      { headers: { "cache-control": "no-store" } },
    );
  }

  const formData = await request.formData();
  const oauthRequestId = String(formData.get("oauth_request_id") ?? "").trim();
  const intent = String(formData.get("action") ?? "");

  if (!oauthRequestId) {
    return Response.json(
      { error: "invalid_request" },
      { status: 400, headers: { "cache-control": "no-store" } },
    );
  }

  const info = await getPendingOAuthRequestInfo(env, oauthRequestId);
  if (!info) {
    return Response.json(
      { error: "not_found" },
      { status: 404, headers: { "cache-control": "no-store" } },
    );
  }

  if (intent === "approve") {
    const approved = await approvePendingOAuthRequest(
      env,
      oauthRequestId,
      session.user.id,
    );
    return redirect(
      buildOAuthCallbackRedirect(info.redirectUri, url.origin, {
        code: approved.code,
        state: info.state,
      }),
      {
        headers: { "cache-control": "no-store" },
      },
    );
  }

  if (intent === "deny") {
    await denyPendingOAuthRequest(env, oauthRequestId);
    return redirect(
      buildOAuthCallbackRedirect(info.redirectUri, url.origin, {
        error: "access_denied",
        state: info.state,
      }),
      {
        headers: { "cache-control": "no-store" },
      },
    );
  }

  return redirect("/profile", { headers: { "cache-control": "no-store" } });
}

function ConnectHeader() {
  return (
    <header className="border-b border-hairline bg-surface/95 backdrop-blur">
      <div className="mx-auto flex h-12 w-full max-w-xl items-center justify-between gap-3 px-4">
        <Link to="/" className="flex items-baseline gap-2 hover:opacity-90">
          <span className="font-mono text-[11px] font-semibold uppercase tracking-[0.28em] text-accent">
            Jobot
          </span>
          <span className="text-[11px] uppercase tracking-[0.2em] text-muted">
            Radar
          </span>
        </Link>
        <Link
          to="/"
          className="font-mono text-[11px] text-muted transition-colors hover:text-heading"
        >
          ← Back to Jobot
        </Link>
      </div>
    </header>
  );
}

export default function Connect({ loaderData }: Route.ComponentProps) {
  const data = loaderData as ConnectData;

  if (data.mode === "error") {
    return <ErrorView data={data} />;
  }

  if (data.mode === "quick") {
    return <QuickConnect data={data} />;
  }

  return <ConsentView data={data} />;
}

function ErrorView({ data }: { data: ErrorData }) {
  return (
    <div className="flex min-h-screen flex-col bg-surface">
      <ConnectHeader />
      <main className="mx-auto flex min-h-[70vh] w-full max-w-xl flex-1 flex-col justify-center gap-4 px-4 py-10">
        <section className="rounded-lg border border-hairline bg-surface-1 p-6">
          <p className="font-mono text-[11px] uppercase tracking-[0.28em] text-accent">
            MCP Connect
          </p>
          <h1 className="mt-2 text-2xl font-semibold text-heading">
            Connection request invalid
          </h1>
          <p className="mt-2 text-sm text-body">{data.message}</p>
          {data.signInUrl ? (
            <a
              href={data.signInUrl}
              className={`${accentButtonClass} mt-4 w-full justify-center`}
            >
              Sign in with Google
            </a>
          ) : null}
          <Link
            to="/profile"
            className="mt-4 inline-block font-mono text-[11px] text-muted underline underline-offset-2 hover:text-heading"
          >
            Open profile
          </Link>
        </section>
      </main>
    </div>
  );
}

function QuickConnect({ data }: { data: QuickConnectData }) {
  const [copyState, setCopyState] = useState<"idle" | "copied" | "error">("idle");
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        clearTimeout(timerRef.current);
      }
    };
  }, []);

  const handleCopy = async () => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
    }
    try {
      await navigator.clipboard.writeText(data.mcpUrl);
      setCopyState("copied");
    } catch {
      setCopyState("error");
    }
    timerRef.current = setTimeout(() => {
      setCopyState("idle");
      timerRef.current = null;
    }, 1500);
  };

  return (
    <div className="flex min-h-screen flex-col bg-surface">
      <ConnectHeader />
      <main className="mx-auto flex min-h-[70vh] w-full max-w-xl flex-1 flex-col justify-center gap-4 px-4 py-10">
        <section className="rounded-lg border border-hairline bg-surface-1 p-6">
          <p className="font-mono text-[11px] uppercase tracking-[0.28em] text-accent">
            MCP Connect
          </p>
          <h1 className="mt-2 text-2xl font-semibold text-heading">
            Connect an MCP client
          </h1>
          <p className="mt-2 text-sm text-body">
            Point your MCP client at Jobot&rsquo;s remote MCP server:
          </p>

          <div className="mt-4 rounded-md border border-hairline bg-surface p-3">
            <p className="font-mono text-[10px] uppercase tracking-wide text-muted">
              Remote MCP URL
            </p>
            <div className="mt-1 flex items-center gap-2">
              <span className="flex-1 truncate font-mono text-xs text-body">
                {data.mcpUrl}
              </span>
              <button
                type="button"
                className={
                  copyState === "copied"
                    ? `${buttonClass} border-accent bg-accent-soft text-accent`
                    : copyState === "error"
                      ? `${buttonClass} border-danger text-danger`
                      : buttonClass
                }
                aria-live="polite"
                onClick={() => {
                  void handleCopy();
                }}
              >
                {copyState === "copied"
                  ? "Copied"
                  : copyState === "error"
                    ? "Copy failed"
                    : "Copy"}
              </button>
            </div>
          </div>

          <p className="mt-3 text-sm text-body">
            Or run the local stdio bridge with an API key from your profile:
          </p>
          <pre className="mt-2 overflow-x-auto rounded-md border border-hairline bg-surface-1 p-3 font-mono text-[11px] text-body">
            JOBOT_API_KEY={'<key>'} npx @jobot/mcp-server --url {data.mcpUrl}
          </pre>

          <div className="mt-5 flex flex-wrap items-center gap-2">
            <Link to="/profile" className={accentButtonClass}>
              Manage API keys
            </Link>
            {data.signInUrl ? (
              <a href={data.signInUrl} className={buttonClass}>
                Sign in with Google
              </a>
            ) : null}
          </div>
        </section>
      </main>
    </div>
  );
}

function ConsentView({ data }: { data: ConsentData }) {
  const request = data.request;
  const scopes = request.scope.split(/\s+/).filter(Boolean);

  return (
    <div className="flex min-h-screen flex-col bg-surface">
      <ConnectHeader />
      <main className="mx-auto flex min-h-[70vh] w-full max-w-xl flex-1 flex-col justify-center px-4 py-10">
        <section className="rounded-lg border border-hairline bg-surface-1 p-6">
          <div className="flex flex-wrap items-center gap-2 border-b border-hairline pb-3">
            <p className="font-mono text-[11px] uppercase tracking-[0.28em] text-accent">
              MCP Connect
            </p>
            <h1 className="ml-auto text-sm font-semibold text-heading">
              Authorize {request.clientName}
            </h1>
          </div>

          {!data.user ? (
            <SignedOutConsent data={data} request={request} scopes={scopes} />
          ) : (
            <SignedInConsent
              data={data}
              user={data.user}
              request={request}
              scopes={scopes}
            />
          )}
        </section>
      </main>
    </div>
  );
}

function ScopeList({ scopes }: { scopes: string[] }) {
  return (
    <ul className="mt-2 space-y-2">
      {scopes.map((scope) => {
        const info = describeScope(scope);
        return (
          <li
            key={scope}
            className="flex flex-col gap-0.5 rounded border border-hairline bg-surface-1 px-2.5 py-2"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-medium text-heading">
                {info.label}
              </span>
              <span className="rounded border border-hairline bg-surface px-1.5 py-0.5 font-mono text-[10px] text-muted">
                {scope}
              </span>
            </div>
            <span className="text-xs text-muted">{info.detail}</span>
          </li>
        );
      })}
    </ul>
  );
}

function SignedOutConsent({
  data,
  request,
  scopes,
}: {
  data: ConsentData;
  request: PendingOAuthRequestInfo;
  scopes: string[];
}) {
  return (
    <div className="mt-3 space-y-3">
      <p className="text-sm text-body">
        <span className="font-medium text-heading">{request.clientName}</span>{" "}
        (<span className="font-mono text-xs text-muted">{data.redirectOrigin}</span>)
        is requesting access to your Jobot data:
      </p>
      <div className="rounded-md border border-hairline bg-surface p-3">
        <p className="font-mono text-[10px] uppercase tracking-wide text-muted">
          Requested permissions
        </p>
        <ScopeList scopes={scopes} />
      </div>
      <p className="rounded-md border border-hairline bg-surface px-3 py-2 text-xs text-muted">
        Sign in to approve or deny this request.
      </p>
      <a
        href={data.signInUrl}
        className={`${accentButtonClass} w-full justify-center`}
      >
        Sign in with Google
      </a>
    </div>
  );
}

function SignedInConsent({
  data,
  user,
  request,
  scopes,
}: {
  data: ConsentData;
  user: ConnectUser;
  request: PendingOAuthRequestInfo;
  scopes: string[];
}) {
  return (
    <div className="mt-3 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-hairline bg-surface p-3">
        <div className="flex min-w-0 items-center gap-2.5">
          {user.avatarUrl ? (
            <img
              src={user.avatarUrl}
              alt=""
              className="h-8 w-8 shrink-0 rounded-full border border-hairline object-cover"
            />
          ) : (
            <span
              aria-hidden="true"
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-accent bg-accent-soft font-mono text-[11px] font-semibold text-accent"
            >
              {userInitials(user)}
            </span>
          )}
          <div className="min-w-0">
            <p className="font-mono text-[10px] uppercase tracking-wide text-muted">
              Authorizing as
            </p>
            <p className="truncate text-xs font-medium text-heading">
              {user.email}
            </p>
          </div>
        </div>
        <a
          href={data.signInUrl}
          className="shrink-0 font-mono text-[11px] text-muted underline underline-offset-2 hover:text-heading"
        >
          Switch account
        </a>
      </div>

      <div className="rounded-md border border-hairline bg-surface p-3">
        <p className="font-mono text-[10px] uppercase tracking-wide text-muted">
          Client
        </p>
        <p className="text-sm font-medium text-heading">{request.clientName}</p>
        <p className="font-mono text-[11px] text-muted">
          {data.redirectOrigin}
        </p>
      </div>

      <div className="rounded-md border border-hairline bg-surface p-3">
        <p className="font-mono text-[10px] uppercase tracking-wide text-muted">
          Requested permissions
        </p>
        <ScopeList scopes={scopes} />
      </div>

      <p className="text-sm text-body">
        Approving grants this client access to Jobot on your behalf. Revoke
        access anytime from your profile.
      </p>

      <div className="flex flex-wrap items-center gap-2 pt-1">
        <Form method="post" reloadDocument>
          <input type="hidden" name="oauth_request_id" value={request.id} />
          <input type="hidden" name="action" value="approve" />
          <button type="submit" className={accentButtonClass}>
            Approve
          </button>
        </Form>
        <Form method="post" reloadDocument>
          <input type="hidden" name="oauth_request_id" value={request.id} />
          <input type="hidden" name="action" value="deny" />
          <button type="submit" className={dangerButtonClass}>
            Deny
          </button>
        </Form>
      </div>
    </div>
  );
}
