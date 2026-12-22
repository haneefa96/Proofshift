import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["tests/**/*.test.ts"],
    // The pipeline tests start real git and node processes.
    // Each one has its own folders, database and server, so they can run side by side.
    maxConcurrency: 3,
    testTimeout: 120_000,
    hookTimeout: 60_000
  }
});
