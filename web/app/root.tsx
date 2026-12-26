import type { ReactNode } from "react";
import {
  isRouteErrorResponse,
  Links,
  Meta,
  Outlet,
  Scripts,
  ScrollRestoration,
  useRouteError,
} from "react-router";
import "./app.css";

const THEME_INIT_SCRIPT = `(function(){try{var t=localStorage.getItem("jobot.theme.v1");if(t!=="light"&&t!=="dark"){t="dark";}var r=document.documentElement;r.classList.toggle("light",t==="light");r.dataset.theme=t;var m=document.querySelector('meta[name="theme-color"]');if(m){m.setAttribute("content",t==="light"?"#fbfbfd":"#0d111a");}}catch(e){}})();`;

export function meta() {
  return [
    { title: "Jobot" },
    {
      name: "description",
      content:
        "Search and track curated software engineering jobs, remote roles, and personalized radars.",
    },
  ];
}

export function Layout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <meta charSet="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <meta name="color-scheme" content="dark light" />
        <meta name="theme-color" content="#0d111a" />
        <link rel="icon" type="image/svg+xml" href="/favicon.svg" />
        <script dangerouslySetInnerHTML={{ __html: THEME_INIT_SCRIPT }} />
        <Meta />
        <Links />
      </head>
      <body>
        {children}
        <ScrollRestoration />
        <Scripts />
      </body>
    </html>
  );
}

export default function App() {
  return <Outlet />;
}

export function ErrorBoundary() {
  const error = useRouteError();

  const isRouteError = isRouteErrorResponse(error);
  const status = isRouteError ? error.status : 500;
  const message =
    isRouteError && status < 500
      ? error.statusText || "Request failed"
      : !import.meta.env.PROD && error instanceof Error
        ? error.message
        : "An unexpected error occurred. Please try again.";

  return (
    <main className="mx-auto flex min-h-screen w-full max-w-2xl flex-col items-start justify-center gap-3 px-6">
      <p className="font-mono text-xs uppercase tracking-[0.3em] text-danger">
        Error {status}
      </p>
      <h1 className="text-2xl font-semibold text-heading">
        Something went wrong
      </h1>
      <p className="text-sm text-body">{message}</p>
      <a
        href="/"
        className="rounded-md border border-hairline bg-surface-1 px-3 py-2 text-sm text-heading hover:bg-surface-hover"
      >
        Back to jobs
      </a>
    </main>
  );
}
