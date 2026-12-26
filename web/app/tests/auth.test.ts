import { describe, expect, it } from "vitest";
import { constantTimeEqual, verifyIngestAuth } from "../lib/auth";

const SECRET = "jobot-ingest-secret-42";

function ingestRequest(authorization?: string): Request {
  return new Request("https://jobot.example/api/ingest", {
    method: "POST",
    headers: authorization ? { authorization } : undefined,
  });
}

describe("verifyIngestAuth", () => {
  it("accepts a matching bearer token", async () => {
    await expect(
      verifyIngestAuth(ingestRequest(`Bearer ${SECRET}`), SECRET),
    ).resolves.toBe(true);
  });

  it("rejects an incorrect token", async () => {
    await expect(
      verifyIngestAuth(ingestRequest("Bearer wrong-secret"), SECRET),
    ).resolves.toBe(false);
  });

  it("rejects a token with a different length", async () => {
    await expect(
      verifyIngestAuth(ingestRequest("Bearer short"), SECRET),
    ).resolves.toBe(false);
  });

  it("rejects a missing authorization header", async () => {
    await expect(verifyIngestAuth(ingestRequest(), SECRET)).resolves.toBe(
      false,
    );
  });

  it("rejects a non-bearer scheme", async () => {
    await expect(
      verifyIngestAuth(ingestRequest(`Basic ${SECRET}`), SECRET),
    ).resolves.toBe(false);
  });

  it("rejects an empty bearer token", async () => {
    await expect(
      verifyIngestAuth(ingestRequest("Bearer   "), SECRET),
    ).resolves.toBe(false);
  });

  it("rejects when the server secret is not configured", async () => {
    await expect(
      verifyIngestAuth(ingestRequest(`Bearer ${SECRET}`), undefined),
    ).resolves.toBe(false);
    await expect(
      verifyIngestAuth(ingestRequest("Bearer "), ""),
    ).resolves.toBe(false);
  });

  it("accepts a matching bearer token case-insensitively", async () => {
    await expect(
      verifyIngestAuth(ingestRequest(`Bearer ${SECRET}`), SECRET),
    ).resolves.toBe(true);
    await expect(
      verifyIngestAuth(ingestRequest(`bearer ${SECRET}`), SECRET),
    ).resolves.toBe(true);
    await expect(
      verifyIngestAuth(ingestRequest(`BEARER  ${SECRET}`), SECRET),
    ).resolves.toBe(true);
  });

  it("returns generic 500 without leaking raw error message on api.ingest", async () => {
    const { action: ingestAction } = await import("../routes/api.ingest");
    const env = {
      INGEST_SECRET: SECRET,
      DB: {
        prepare() {
          throw new Error("SECRET_INTERNAL_DB_ERROR");
        },
        batch() {
          throw new Error("SECRET_INTERNAL_DB_ERROR");
        },
      },
    } as unknown as Env;
    const context = {
      cloudflare: {
        env,
        ctx: { waitUntil: () => {}, passThroughOnException: () => {} },
      },
    };
    const response = await ingestAction({
      request: new Request("https://jobot.example/api/ingest", {
        method: "POST",
        headers: {
          authorization: `Bearer ${SECRET}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          jobs: [],
          expire_ids: ["job-1"],
          source_stats: [],
        }),
      }),
      params: {},
      context,
    } as any);
    expect(response.status).toBe(500);
    const body = (await response.json()) as Record<string, unknown>;
    expect(body).toEqual({ error: "ingest_failed" });
    expect(JSON.stringify(body)).not.toContain("SECRET_INTERNAL_DB_ERROR");
  });

  it("rejects api.ingest payloads larger than 5 MB", async () => {
    const { action: ingestAction } = await import("../routes/api.ingest");
    const context = {
      cloudflare: {
        env: { INGEST_SECRET: SECRET } as unknown as Env,
        ctx: { waitUntil: () => {}, passThroughOnException: () => {} },
      },
    };
    const response = await ingestAction({
      request: new Request("https://jobot.example/api/ingest", {
        method: "POST",
        headers: {
          authorization: `Bearer ${SECRET}`,
          "content-type": "application/json",
          "content-length": String(6 * 1024 * 1024),
        },
        body: "{}",
      }),
      params: {},
      context,
    } as any);
    expect(response.status).toBe(413);
  });

  it("compares arbitrary strings in constant time", async () => {
    await expect(constantTimeEqual(SECRET, SECRET)).resolves.toBe(true);
    await expect(constantTimeEqual("a", "a-much-longer-value")).resolves.toBe(
      false,
    );
  });
});
