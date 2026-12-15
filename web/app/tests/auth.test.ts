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

  it("compares arbitrary strings in constant time", async () => {
    await expect(constantTimeEqual(SECRET, SECRET)).resolves.toBe(true);
    await expect(constantTimeEqual("a", "a-much-longer-value")).resolves.toBe(
      false,
    );
  });
});
