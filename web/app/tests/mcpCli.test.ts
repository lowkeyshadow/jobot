import { describe, expect, it } from "vitest";
import {
  DEFAULT_MCP_URL,
  formatUsage,
  parseCliConfig,
} from "../../../mcp-server/lib/config.mjs";

describe("parseCliConfig", () => {
  it("uses the default URL and env API key", () => {
    const config = parseCliConfig([], { JOBOT_API_KEY: "jobot_live_abc" });
    expect(config.ok).toBe(true);
    expect(config.serverUrl).toBe(DEFAULT_MCP_URL);
    expect(config.apiKey).toBe("jobot_live_abc");
    expect(config.error).toBeNull();
    expect(config.spawnArgs).toEqual([
      "-y",
      "mcp-remote",
      DEFAULT_MCP_URL,
      "--header",
      "Authorization: Bearer jobot_live_abc",
    ]);
  });

  it("supports --url and --api-key overrides", () => {
    const config = parseCliConfig(
      ["--url", "https://mcp.example.com/mcp", "--api-key", "jobot_live_flag"],
      { JOBOT_API_KEY: "jobot_live_env", JOBOT_MCP_URL: "https://ignored.test/mcp" },
    );
    expect(config.ok).toBe(true);
    expect(config.serverUrl).toBe("https://mcp.example.com/mcp");
    expect(config.apiKey).toBe("jobot_live_flag");
    expect(config.spawnArgs).toEqual([
      "-y",
      "mcp-remote",
      "https://mcp.example.com/mcp",
      "--header",
      "Authorization: Bearer jobot_live_flag",
    ]);
  });

  it("reads URL from JOBOT_MCP_URL and key from API_KEY fallback", () => {
    const config = parseCliConfig([], {
      API_KEY: "jobot_live_fallback",
      JOBOT_MCP_URL: "http://localhost:8787/mcp",
    });
    expect(config.ok).toBe(true);
    expect(config.serverUrl).toBe("http://localhost:8787/mcp");
    expect(config.apiKey).toBe("jobot_live_fallback");
  });

  it("errors when the API key is missing and suggests the prefix", () => {
    const config = parseCliConfig([], {});
    expect(config.ok).toBe(false);
    expect(config.spawnArgs).toEqual([]);
    expect(config.error).toMatch(/Missing API key/i);
    expect(config.error).toContain("jobot_live_");
  });

  it("rejects non-HTTPS remote URLs", () => {
    const config = parseCliConfig(
      ["--url", "http://jobot.touchwood.workers.dev/mcp", "--api-key", "jobot_live_abc"],
      {},
    );
    expect(config.ok).toBe(false);
    expect(config.error).toMatch(/HTTPS/i);
  });

  it("rejects localhost http without an explicit port", () => {
    const config = parseCliConfig(
      ["--url", "http://localhost/mcp", "--api-key", "jobot_live_abc"],
      {},
    );
    expect(config.ok).toBe(false);
  });

  it("allows IPv6 loopback with an explicit port and rejects userinfo or fragment", () => {
    const ipv6 = parseCliConfig(
      ["--url", "http://[::1]:8787/mcp", "--api-key", "jobot_live_abc"],
      {},
    );
    expect(ipv6.ok).toBe(true);
    expect(ipv6.serverUrl).toBe("http://[::1]:8787/mcp");

    const withUser = parseCliConfig(
      ["--url", "https://user:pass@mcp.example.com/mcp", "--api-key", "jobot_live_abc"],
      {},
    );
    expect(withUser.ok).toBe(false);

    const withHash = parseCliConfig(
      ["--url", "https://mcp.example.com/mcp#frag", "--api-key", "jobot_live_abc"],
      {},
    );
    expect(withHash.ok).toBe(false);
  });

  it("exposes usage text", () => {
    expect(formatUsage()).toContain("--api-key");
    expect(formatUsage()).toContain("JOBOT_API_KEY");
  });
});
