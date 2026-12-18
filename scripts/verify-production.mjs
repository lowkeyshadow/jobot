#!/usr/bin/env node
/**
 * Production smoke & contract verification for Jobot (Node 22 ESM, zero external deps).
 *
 * Usage:
 *   node scripts/verify-production.mjs [--url https://jobot.touchwood.workers.dev] [--token <token>]
 */

const DEFAULT_URL = "https://jobot.touchwood.workers.dev";

const EXPECTED_TOOLS = [
  "search_jobs",
  "get_job_details",
  "get_my_interests",
  "update_my_interests",
  "get_personalized_jobs",
  "list_my_radars",
  "run_radar",
  "save_radar",
  "list_saved_jobs",
  "set_job_state",
  "get_radar_stats",
  "discover_jobs_nl",
  "list_candidate_profiles",
  "upsert_candidate_profile",
  "analyze_job_match",
  "list_pipeline",
  "update_pipeline_stage",
  "submit_job_feedback",
];

function parseArgs(argv) {
  let url = DEFAULT_URL;
  let token = (process.env.JOBOT_MCP_TOKEN || "").trim();

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") {
      console.log(
        "Usage: node scripts/verify-production.mjs [--url <base-url>] [--token <mcp-token>]",
      );
      process.exit(0);
    }
    if (arg === "--url" || arg.startsWith("--url=")) {
      const value = arg.includes("=") ? arg.slice("--url=".length) : argv[++i];
      if (!value) {
        throw new Error("--url requires a value");
      }
      url = value;
      continue;
    }
    if (arg === "--token" || arg.startsWith("--token=")) {
      const value = arg.includes("=") ? arg.slice("--token=".length) : argv[++i];
      if (!value) {
        throw new Error("--token requires a value");
      }
      token = value.trim();
      continue;
    }
    throw new Error(`Unknown argument: ${arg}`);
  }

  const parsed = new URL(url);
  return { baseUrl: parsed.origin, token };
}

function assert(condition, message) {
  if (!condition) {
    throw new Error(message);
  }
}

function pass(label, detail = "") {
  console.log(`PASS  ${label}${detail ? ` (${detail})` : ""}`);
}

function skip(label, detail = "") {
  console.log(`SKIP  ${label}${detail ? ` (${detail})` : ""}`);
}

async function fetchJson(url, init = {}) {
  const response = await fetch(url, init);
  const text = await response.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    throw new Error(`${url} returned non-JSON (${response.status}): ${text.slice(0, 200)}`);
  }
  return { response, json, text };
}

async function postMcpRpc(baseUrl, body, token = "") {
  const headers = {
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
  };
  if (token) {
    headers.authorization = `Bearer ${token}`;
  }
  const response = await fetch(`${baseUrl}/mcp`, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
  const contentType = response.headers.get("content-type") || "";
  const raw = await response.text();

  if (contentType.includes("text/event-stream")) {
    const dataLines = raw
      .split(/\r?\n/)
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).trim())
      .filter(Boolean);
    assert(dataLines.length > 0, `Empty SSE response from /mcp (${response.status})`);
    return { response, json: JSON.parse(dataLines[dataLines.length - 1]) };
  }

  let json = null;
  try {
    json = raw ? JSON.parse(raw) : null;
  } catch {
    throw new Error(`/mcp returned non-JSON (${response.status}): ${raw.slice(0, 200)}`);
  }
  return { response, json };
}

function validateOpenAiSchemaNode(node, path, problems) {
  if (!node || typeof node !== "object" || Array.isArray(node)) {
    problems.push(`${path}: schema node must be an object`);
    return;
  }

  if (Array.isArray(node.type)) {
    problems.push(`${path}: multi-type array (${JSON.stringify(node.type)}) is forbidden`);
  }

  const hasCombinator =
    Array.isArray(node.anyOf) || Array.isArray(node.oneOf) || Array.isArray(node.allOf);

  if (node.type === undefined && !hasCombinator && node.$ref === undefined) {
    problems.push(`${path}: missing schema type or combinator`);
  }

  if (
    node.type === "object" &&
    node.properties === undefined &&
    node.additionalProperties === undefined
  ) {
    problems.push(`${path}: untyped object (missing properties and additionalProperties)`);
  }

  if (node.type === "array" && node.items === undefined) {
    problems.push(`${path}: array schema missing items`);
  }

  if (node.properties !== undefined) {
    if (!node.properties || typeof node.properties !== "object" || Array.isArray(node.properties)) {
      problems.push(`${path}.properties: must be an object`);
    } else {
      for (const [propName, propSchema] of Object.entries(node.properties)) {
        validateOpenAiSchemaNode(propSchema, `${path}.properties.${propName}`, problems);
      }
    }
  }

  if (node.items !== undefined) {
    if (Array.isArray(node.items)) {
      problems.push(`${path}.items: tuple array items are forbidden`);
    } else {
      validateOpenAiSchemaNode(node.items, `${path}.items`, problems);
    }
  }

  if (
    node.additionalProperties !== undefined &&
    typeof node.additionalProperties === "object" &&
    node.additionalProperties !== null
  ) {
    validateOpenAiSchemaNode(
      node.additionalProperties,
      `${path}.additionalProperties`,
      problems,
    );
  }

  for (const combinator of ["anyOf", "oneOf", "allOf"]) {
    if (node[combinator] !== undefined) {
      if (!Array.isArray(node[combinator]) || node[combinator].length === 0) {
        problems.push(`${path}.${combinator}: must be a non-empty array`);
      } else {
        node[combinator].forEach((branch, index) => {
          validateOpenAiSchemaNode(branch, `${path}.${combinator}[${index}]`, problems);
        });
      }
    }
  }
}

function parseToolStructuredResult(rpcJson, toolName) {
  assert(!rpcJson.error, `${toolName} returned JSON-RPC error: ${JSON.stringify(rpcJson.error)}`);
  assert(rpcJson.result && typeof rpcJson.result === "object", `${toolName} missing result`);
  assert(rpcJson.result.isError !== true, `${toolName} returned isError=true`);
  if (rpcJson.result.structuredContent !== undefined) {
    return rpcJson.result.structuredContent;
  }
  const textBlock = rpcJson.result.content?.find((item) => item?.type === "text");
  assert(typeof textBlock?.text === "string", `${toolName} missing structuredContent and text`);
  return JSON.parse(textBlock.text);
}

async function main() {
  const { baseUrl, token } = parseArgs(process.argv.slice(2));
  console.log(`Verifying Jobot production at ${baseUrl}`);

  // 1. Health check
  {
    const { response, json } = await fetchJson(`${baseUrl}/api/health`);
    assert(response.status === 200, `/api/health HTTP ${response.status}, expected 200`);
    assert(json?.status === "ok", `/api/health status=${json?.status}, expected "ok"`);
    assert(json?.db === "up", `/api/health db=${json?.db}, expected "up"`);
    pass("GET /api/health", `db=${json.db}, latency_ms=${json.latency_ms}`);
  }

  // 2. OAuth Protected Resource metadata (RFC 9728)
  {
    const { response, json } = await fetchJson(`${baseUrl}/.well-known/oauth-protected-resource`);
    assert(
      response.status === 200,
      `/.well-known/oauth-protected-resource HTTP ${response.status}, expected 200`,
    );
    assert(json?.resource === `${baseUrl}/mcp`, `Unexpected resource=${json?.resource}`);
    assert(
      Array.isArray(json?.authorization_servers) && json.authorization_servers.includes(baseUrl),
      "authorization_servers missing baseUrl",
    );
    assert(Array.isArray(json?.scopes_supported) && json.scopes_supported.length > 0, "scopes_supported empty");
    pass("GET /.well-known/oauth-protected-resource", json.resource);
  }

  // 3. OAuth Authorization Server metadata (RFC 8414)
  {
    const { response, json } = await fetchJson(
      `${baseUrl}/.well-known/oauth-authorization-server`,
    );
    assert(
      response.status === 200,
      `/.well-known/oauth-authorization-server HTTP ${response.status}, expected 200`,
    );
    assert(json?.issuer === baseUrl, `Unexpected issuer=${json?.issuer}`);
    assert(
      json?.authorization_endpoint === `${baseUrl}/oauth/authorize`,
      `Unexpected authorization_endpoint=${json?.authorization_endpoint}`,
    );
    assert(
      json?.token_endpoint === `${baseUrl}/oauth/token`,
      `Unexpected token_endpoint=${json?.token_endpoint}`,
    );
    assert(
      Array.isArray(json?.code_challenge_methods_supported) &&
        json.code_challenge_methods_supported.includes("S256"),
      "PKCE S256 not advertised",
    );
    pass("GET /.well-known/oauth-authorization-server", json.issuer);
  }

  // 4. Unauthenticated POST /mcp challenge
  {
    const { response, json } = await postMcpRpc(baseUrl, {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-03-26",
        capabilities: {},
        clientInfo: { name: "verify-production", version: "1.0.0" },
      },
    });
    assert(response.status === 401, `Unauthenticated POST /mcp HTTP ${response.status}, expected 401`);
    assert(
      Boolean(response.headers.get("www-authenticate")),
      "Unauthenticated POST /mcp missing WWW-Authenticate header",
    );
    assert(
      json?.error?.code === -32001,
      `Unauthenticated POST /mcp JSON-RPC error.code=${json?.error?.code}, expected -32001`,
    );
    pass("POST /mcp (unauthenticated)", "HTTP 401, JSON-RPC -32001");
  }

  if (!token) {
    skip("Authenticated MCP checks", "no --token or JOBOT_MCP_TOKEN provided");
    return;
  }

  // 5. Authenticated initialize
  {
    const { response, json } = await postMcpRpc(
      baseUrl,
      {
        jsonrpc: "2.0",
        id: 2,
        method: "initialize",
        params: {
          protocolVersion: "2025-03-26",
          capabilities: {},
          clientInfo: { name: "verify-production", version: "1.0.0" },
        },
      },
      token,
    );
    assert(response.status === 200, `POST /mcp initialize HTTP ${response.status}, expected 200`);
    assert(!json?.error, `initialize error: ${JSON.stringify(json?.error)}`);
    assert(
      json?.result?.serverInfo?.version === "1.1.0",
      `serverInfo.version=${json?.result?.serverInfo?.version}, expected "1.1.0"`,
    );
    assert(
      json?.result?.capabilities?.tools?.listChanged === true,
      `capabilities.tools.listChanged=${json?.result?.capabilities?.tools?.listChanged}, expected true`,
    );
    pass("POST /mcp initialize", `version=${json.result.serverInfo.version}`);
  }

  // 6. tools/list & strict OpenAI schema validation
  const advertisedToolNames = new Set();
  {
    const { response, json } = await postMcpRpc(
      baseUrl,
      { jsonrpc: "2.0", id: 3, method: "tools/list", params: {} },
      token,
    );
    assert(response.status === 200, `POST /mcp tools/list HTTP ${response.status}, expected 200`);
    const tools = json?.result?.tools;
    assert(Array.isArray(tools), "tools/list result.tools is not an array");

    for (const tool of tools) {
      advertisedToolNames.add(tool?.name);
    }

    const missing = EXPECTED_TOOLS.filter((name) => !advertisedToolNames.has(name));
    assert(
      missing.length === 0,
      `tools/list missing expected tools (${missing.length}): ${missing.join(", ")}`,
    );
    assert(
      tools.length === EXPECTED_TOOLS.length,
      `tools/list returned ${tools.length} tools, expected ${EXPECTED_TOOLS.length}`,
    );

    const problems = [];
    for (const tool of tools) {
      assert(
        tool?.inputSchema?.type === "object",
        `Tool ${tool?.name} root inputSchema.type=${tool?.inputSchema?.type}, expected "object"`,
      );
      validateOpenAiSchemaNode(tool.inputSchema, tool.name, problems);
    }
    assert(problems.length === 0, `OpenAI schema violations:\n  - ${problems.join("\n  - ")}`);
    pass("POST /mcp tools/list + OpenAI schemas", `${tools.length} tools valid`);
  }

  // 7. Read-only tool execution checks
  {
    const { response, json } = await postMcpRpc(
      baseUrl,
      {
        jsonrpc: "2.0",
        id: 4,
        method: "tools/call",
        params: { name: "search_jobs", arguments: { page: 1, page_size: 3 } },
      },
      token,
    );
    assert(response.status === 200, `search_jobs HTTP ${response.status}`);
    const data = parseToolStructuredResult(json, "search_jobs");
    assert(Array.isArray(data.jobs), "search_jobs result.jobs is not an array");
    assert(typeof data.pagination?.total === "number", "search_jobs missing pagination.total");
    pass("tools/call search_jobs", `total=${data.pagination.total}, returned=${data.jobs.length}`);
  }

  {
    const ingestToolName = advertisedToolNames.has("get_ingest_status")
      ? "get_ingest_status"
      : "get_radar_stats";
    const { response, json } = await postMcpRpc(
      baseUrl,
      {
        jsonrpc: "2.0",
        id: 5,
        method: "tools/call",
        params: { name: ingestToolName, arguments: {} },
      },
      token,
    );
    assert(response.status === 200, `${ingestToolName} HTTP ${response.status}`);
    const data = parseToolStructuredResult(json, ingestToolName);
    assert(
      typeof data.healthy_sources === "number" || typeof data.activeJobs === "number",
      `${ingestToolName} missing expected telemetry fields`,
    );
    pass(
      `tools/call ${ingestToolName}`,
      `healthy_sources=${data.healthy_sources}, failed_sources=${data.failed_sources_count ?? 0}`,
    );
  }

  {
    const { response, json } = await postMcpRpc(
      baseUrl,
      {
        jsonrpc: "2.0",
        id: 6,
        method: "tools/call",
        params: { name: "list_candidate_profiles", arguments: {} },
      },
      token,
    );
    assert(response.status === 200, `list_candidate_profiles HTTP ${response.status}`);
    const data = parseToolStructuredResult(json, "list_candidate_profiles");
    assert(Array.isArray(data.profiles), "list_candidate_profiles missing profiles array");
    pass("tools/call list_candidate_profiles", `profiles=${data.profiles.length}`);
  }

  {
    const radarsToolName = advertisedToolNames.has("list_radars")
      ? "list_radars"
      : "list_my_radars";
    const { response, json } = await postMcpRpc(
      baseUrl,
      {
        jsonrpc: "2.0",
        id: 7,
        method: "tools/call",
        params: { name: radarsToolName, arguments: {} },
      },
      token,
    );
    assert(response.status === 200, `${radarsToolName} HTTP ${response.status}`);
    const data = parseToolStructuredResult(json, radarsToolName);
    assert(Array.isArray(data.radars), `${radarsToolName} missing radars array`);
    pass(`tools/call ${radarsToolName}`, `radars=${data.radars.length}`);
  }
}

main().catch((error) => {
  console.error(`FAIL  ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
