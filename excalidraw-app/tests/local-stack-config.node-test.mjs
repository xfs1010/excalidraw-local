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
const hubCompose = await readFile(
  resolve(__dirname, "../../docker-compose.hub.yml"),
  "utf8",
);
const dockerfile = await readFile(
  resolve(__dirname, "../../Dockerfile"),
  "utf8",
);
const nginxConfig = await readFile(
  resolve(__dirname, "../../docker/nginx/default.conf"),
  "utf8",
);
const runtimeEntrypoint = await readFile(
  resolve(__dirname, "../../scripts/docker-entrypoint/40-runtime-config.sh"),
  "utf8",
);
const appHtml = await readFile(resolve(__dirname, "../index.html"), "utf8");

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

test("hub stack uses published images without host-exposing backend ports", () => {
  for (const image of [
    "xfs1010/excalidraw-local-app",
    "xfs1010/excalidraw-local-store",
    "xfs1010/excalidraw-local-room",
  ]) {
    assert.match(hubCompose, new RegExp(`image: ${image}:`));
  }

  assert.doesNotMatch(hubCompose, /\bbuild:/);
  assert.match(
    hubCompose,
    /"\$\{EXCALIDRAW_BIND_ADDRESS:-0\.0\.0\.0\}:\$\{EXCALIDRAW_APP_PORT:-3000\}:80"/,
  );
  assert.doesNotMatch(hubCompose, /:8081:8081/);
  assert.doesNotMatch(hubCompose, /:3002:80/);
});

test("app image supplies same-origin runtime config and reverse proxy", () => {
  assert.match(dockerfile, /docker\/nginx\/default\.conf/);
  assert.match(dockerfile, /40-runtime-config\.sh/);
  assert.match(runtimeEntrypoint, /window\.location\.origin/);
  assert.match(runtimeEntrypoint, /EXCALIDRAW_PUBLIC_ORIGIN/);
  assert.ok(
    appHtml.indexOf('<script src="/runtime-config.js"></script>') <
      appHtml.indexOf("</head>"),
    "runtime config must be loaded from head so Vite keeps it before the bundle",
  );
  assert.match(nginxConfig, /location = \/api\/v2\/healthz/);
  assert.match(nginxConfig, /proxy_pass http:\/\/local-store:8081\/healthz/);
  assert.match(nginxConfig, /location \/api\/v2\//);
  assert.match(nginxConfig, /proxy_pass http:\/\/local-store:8081/);
  assert.match(nginxConfig, /location \/socket\.io\//);
  assert.match(nginxConfig, /proxy_pass http:\/\/room:80/);
});
