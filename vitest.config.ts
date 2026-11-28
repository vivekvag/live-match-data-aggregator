import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    globalSetup: ["test/global-setup.ts"],
    setupFiles: ["test/reset-db.ts"],
    include: ["test/**/*.test.ts"],
    // ponytail: one test database, so files run one at a time; use a database per worker if the suite gets slow
    fileParallelism: false,
  },
});
