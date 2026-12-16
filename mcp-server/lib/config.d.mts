export const DEFAULT_MCP_URL: string;

export interface CliConfig {
  ok: boolean;
  serverUrl: string;
  apiKey: string;
  spawnArgs: string[];
  error: string | null;
}

export function formatUsage(): string;
export function parseCliConfig(
  argv?: string[],
  env?: Record<string, string | undefined>,
): CliConfig;
