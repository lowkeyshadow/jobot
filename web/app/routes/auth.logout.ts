import { redirect } from "react-router";
import {
  clearSessionCookie,
  isSecureRequest,
  verifySameOrigin,
} from "../lib/google-oauth";
import { deleteSessionByRequest } from "../lib/session";
import { invalidateRouteCache } from "../lib/routeCache";
import type { Route } from "./+types/auth.logout";

const NO_STORE = { "cache-control": "no-store" } as const;

export async function action({ request, context }: Route.ActionArgs) {
  const secure = isSecureRequest(request);

  if (!verifySameOrigin(request)) {
    return Response.json(
      { error: "invalid_origin" },
      { status: 403, headers: NO_STORE },
    );
  }

  await deleteSessionByRequest(request, context.cloudflare.env);

  const headers = new Headers();
  headers.append("set-cookie", clearSessionCookie({ secure }));
  return redirect("/", { headers });
}

export function loader() {
  return redirect("/");
}

export async function clientAction({
  serverAction,
}: Route.ClientActionArgs) {
  invalidateRouteCache();
  return serverAction();
}
