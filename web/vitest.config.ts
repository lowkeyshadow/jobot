import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: ["app/tests/**/*.test.ts"],
    setupFiles: ["app/tests/setup.ts"],
    testTimeout: 10_000,
  },
});
