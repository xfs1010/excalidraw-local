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
const localConfig = await readFile(
  resolve(__dirname, "../localConfig.ts"),
  "utf8",
);
const viteConfig = await readFile(
  resolve(__dirname, "../vite.config.mts"),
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

test("hub stack uses published images without host-exposing backend ports", () => {
  const images = [
    ...hubCompose.matchAll(
      /image: (\S+):\$\{EXCALIDRAW_IMAGE_TAG:-([^}\s]+)\}/g,
    ),
  ];
  assert.deepEqual(images.map(([, image]) => image).sort(), [
    "xfs1010/excalidraw-local-app",
    "xfs1010/excalidraw-local-room",
    "xfs1010/excalidraw-local-store",
  ]);
  assert.equal(
    new Set(images.map(([, , tag]) => tag)).size,
    1,
    "all Hub services must use the same default image tag",
  );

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

test("hub app proxy preserves backend limits without leaking backend CORS", () => {
  assert.match(nginxConfig, /client_max_body_size\s+25m;/);
  assert.match(nginxConfig, /proxy_hide_header\s+Access-Control-Allow-Origin;/);
  assert.match(
    nginxConfig,
    /proxy_hide_header\s+Access-Control-Allow-Methods;/,
  );
  assert.match(
    nginxConfig,
    /proxy_hide_header\s+Access-Control-Allow-Headers;/,
  );
  assert.doesNotMatch(hubCompose, /LOCAL_STORE_ALLOWED_ORIGINS:\s+"\*"/);
  assert.doesNotMatch(hubCompose, /CORS_ORIGIN:\s+"\*"/);
});

test("runtime config is not cached or precached", () => {
  assert.match(nginxConfig, /location = \/runtime-config\.js/);
  assert.match(nginxConfig, /Cache-Control\s+"no-store"/);
  assert.match(viteConfig, /globIgnores:[\s\S]*runtime-config\.js/);
});

test("runtime config helpers always return string fallbacks", () => {
  assert.match(
    localConfig,
    /trimConfigValue\(import\.meta\.env\.VITE_APP_LOCAL_STORAGE_BACKEND_URL\)/,
  );
  assert.match(
    localConfig,
    /trimConfigValue\(import\.meta\.env\.VITE_APP_WS_SERVER_URL\)/,
  );
});

test("runtime config entrypoint escapes multiline env values", () => {
  assert.match(runtimeEntrypoint, /\\\\n/);
  assert.match(runtimeEntrypoint, /\\\\r/);
  assert.match(runtimeEntrypoint, /\\\\t/);
});
