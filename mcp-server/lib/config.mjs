export const DEFAULT_MCP_URL = "https://jobot.touchwood.workers.dev/mcp";

export function formatUsage() {
  return [
    "Usage: jobot-mcp --api-key <jobot_live_...> [--url <url>]",
    "",
    "Options:",
    "  --api-key <key>   Jobot API key (or env JOBOT_API_KEY / API_KEY)",
    "  --url <url>       Jobot MCP URL (or env JOBOT_MCP_URL)",
    `                    Default: ${DEFAULT_MCP_URL}`,
    "",
    "Get an API key at https://jobot.touchwood.workers.dev/profile (prefix: jobot_live_).",
  ].join("\n");
}

function readFlag(argv, name) {
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === name) {
      const value = argv[i + 1];
      return typeof value === "string" && !value.startsWith("--") ? value : "";
    }
    if (arg.startsWith(`${name}=`)) {
      return arg.slice(name.length + 1);
    }
  }
  return undefined;
}

function validateUrl(rawUrl) {
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { ok: false, error: `Invalid URL: ${rawUrl}` };
  }

  if (parsed.username || parsed.password) {
    return {
      ok: false,
      error: "URL must not contain credentials (username or password).",
    };
  }

  if (parsed.hash) {
    return {
      ok: false,
      error: "URL must not contain a fragment (#...).",
    };
  }

  if (parsed.protocol === "https:") {
    return { ok: true, url: parsed.toString() };
  }

  if (parsed.protocol === "http:") {
    const localHost =
      parsed.hostname === "localhost" ||
      parsed.hostname === "127.0.0.1" ||
      parsed.hostname === "[::1]";
    if (localHost && parsed.port) {
      return { ok: true, url: parsed.toString() };
    }
    return {
      ok: false,
      error:
        "URL must use HTTPS (http:// is only allowed for localhost/127.0.0.1/[::1] with an explicit port).",
    };
  }

  return { ok: false, error: "URL must use HTTPS." };
}

export function parseCliConfig(argv = [], env = {}) {
  const args = Array.isArray(argv) ? argv : [];

  if (args.includes("--help") || args.includes("-h")) {
    return {
      ok: false,
      serverUrl: "",
      apiKey: "",
      spawnArgs: [],
      error: formatUsage(),
    };
  }

  const flagUrl = readFlag(args, "--url");
  const flagApiKey = readFlag(args, "--api-key");

  const rawUrl = (
    flagUrl !== undefined ? flagUrl : env.JOBOT_MCP_URL || DEFAULT_MCP_URL
  ).trim();
  const rawApiKey = (
    flagApiKey !== undefined
      ? flagApiKey
      : env.JOBOT_API_KEY || env.API_KEY || ""
  ).trim();

  const urlResult = validateUrl(rawUrl);
  if (!urlResult.ok) {
    return {
      ok: false,
      serverUrl: rawUrl,
      apiKey: "",
      spawnArgs: [],
      error: urlResult.error,
    };
  }

  if (!rawApiKey) {
    return {
      ok: false,
      serverUrl: urlResult.url,
      apiKey: "",
      spawnArgs: [],
      error:
        "Missing API key. Pass --api-key or set JOBOT_API_KEY (keys start with jobot_live_).",
    };
  }

  const serverUrl = urlResult.url;
  const spawnArgs = [
    "-y",
    "mcp-remote",
    serverUrl,
    "--header",
    `Authorization: Bearer ${rawApiKey}`,
  ];

  return {
    ok: true,
    serverUrl,
    apiKey: rawApiKey,
    spawnArgs,
    error: null,
  };
}
