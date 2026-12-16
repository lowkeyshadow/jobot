#!/usr/bin/env node
import { spawn } from "node:child_process";
import { parseCliConfig, formatUsage } from "../lib/config.mjs";

const config = parseCliConfig(process.argv.slice(2), process.env);

if (!config.ok) {
  const isHelp = config.error === formatUsage();
  if (isHelp) {
    console.log(config.error);
    process.exit(0);
  }
  console.error(`Error: ${config.error}`);
  console.error(formatUsage());
  process.exit(1);
}

const child = spawn("npx", config.spawnArgs, {
  stdio: "inherit",
  shell: false,
});

const forwardedSignals = ["SIGINT", "SIGTERM", "SIGHUP"];
const handlers = new Map();

for (const signal of forwardedSignals) {
  const handler = () => {
    if (!child.killed) {
      child.kill(signal);
    }
  };
  handlers.set(signal, handler);
  process.on(signal, handler);
}

let exiting = false;

function cleanup() {
  for (const [signal, handler] of handlers) {
    process.off(signal, handler);
  }
}

child.on("error", (err) => {
  if (exiting) return;
  exiting = true;
  cleanup();
  console.error(`Failed to launch npx: ${err.message}`);
  process.exit(1);
});

child.on("exit", (code, signal) => {
  if (exiting) return;
  exiting = true;
  cleanup();
  if (signal) {
    process.exitCode = 1;
    process.kill(process.pid, signal);
    return;
  }
  process.exit(code ?? 1);
});
