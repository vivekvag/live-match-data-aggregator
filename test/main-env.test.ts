import { execFile, spawn } from "node:child_process";
import { createServer } from "node:net";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import { testDatabaseUrl } from "./aggregator.ts";

const baseEnv = { PATH: process.env.PATH, DATABASE_URL: testDatabaseUrl, PROVIDER_B_URL: "http://127.0.0.1:1" };

describe("aggregator settings", () => {
  it("fails fast with a clear message when PORT or POLL_INTERVAL_MS is not a positive integer", async () => {
    for (const [name, value] of [
      ["PORT", "abc"],
      ["POLL_INTERVAL_MS", "-5"],
    ]) {
      const run = promisify(execFile)("node", ["src/aggregator/main.ts"], {
        env: { ...baseEnv, [name]: value },
        timeout: 5000,
      });
      await expect(run, name).rejects.toMatchObject({ code: 1, stderr: expect.stringContaining(name) });
    }
  }, 15_000);

  // PORT itself is set: its default, 3000, may be taken on this machine. It goes through the same parsing.
  it("uses the defaults when POLL_INTERVAL_MS and PRIMARY_PROVIDER are empty", async () => {
    const port = await freePort();
    const child = spawn("node", ["src/aggregator/main.ts"], {
      env: { ...baseEnv, PORT: String(port), POLL_INTERVAL_MS: "", PRIMARY_PROVIDER: "" },
    });
    try {
      let output = "";
      const listening = await new Promise<string>((resolve, reject) => {
        child.stdout.on("data", (chunk) => {
          output += chunk;
          if (output.includes("listening")) resolve(output);
        });
        child.stderr.on("data", (chunk) => (output += chunk));
        child.on("exit", () => reject(new Error(output)));
      });
      expect(listening).toContain(`listening on ${port}`);
    } finally {
      child.kill();
    }
  }, 15_000);
});

function freePort() {
  return new Promise<number>((resolve) => {
    const server = createServer().listen(0, () => {
      const { port } = server.address() as { port: number };
      server.close(() => resolve(port));
    });
  });
}
