import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const compose = await readFile(
  resolve(__dirname, "../../docker-compose.local.yml"),
  "utf8",
);

test("local stack publishes browser-facing services on loopback only", () => {
  for (const binding of [
    "127.0.0.1:3000:80",
    "127.0.0.1:8081:8081",
    "127.0.0.1:3002:80",
  ]) {
    assert.match(compose, new RegExp(`"${binding.replaceAll(".", "\\.")}"`));
  }

  assert.doesNotMatch(compose, /-\s+"(?:0\.0\.0\.0:)?8081:8081"/);
});
