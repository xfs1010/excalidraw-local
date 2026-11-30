import assert from "node:assert/strict";
import test from "node:test";
import { chromium } from "playwright";

const testOrigin = (key) => {
  const value = process.env[key];
  if (
    !value ||
    !["127.0.0.1", "localhost", "[::1]"].includes(new URL(value).hostname)
  ) {
    throw new Error(`Set ${key} to an isolated loopback test instance.`);
  }
  return new URL(value).origin;
};

test("an open legacy editor blocks cutover and its final edit survives restart", async (t) => {
  const origin = testOrigin("CANVAS_TEST_BASE_URL");
  const legacy = testOrigin("CANVAS_TEST_LEGACY_URL");
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const context = await browser.newContext({
    locale: "zh-CN",
    serviceWorkers: "block",
  });
  const old = await context.newPage();
  // Serve the deployed legacy bundle on the same origin as the candidate.
  await old.route(origin + "/**", async (route) => {
    const path = new URL(route.request().url());
    await route.fulfill({
      response: await route.fetch({
        url: legacy + path.pathname + path.search,
      }),
    });
  });
  await old.addInitScript(() => {
    const transaction = IDBDatabase.prototype.transaction;
    IDBDatabase.prototype.transaction = function (...args) {
      if (this.name === "excalidraw-local-canvases-data-db") {
        window.migrationTestConnection = this;
      }
      return transaction.apply(this, args);
    };
  });
  await old.goto(origin);
  await old.getByTestId("toolbar-rectangle").waitFor();
  await old.getByTitle("素材库", { exact: true }).click();
  await old
    .locator('[role="tab"][aria-controls$="-content-local-canvases"]')
    .click();
  await old.getByTitle("新建画布", { exact: true }).click();
  const dialog = old.getByRole("dialog");
  await dialog.getByRole("textbox").fill("迁移前最后一稿");
  await dialog.getByRole("button", { name: "新建画布", exact: true }).click();
  await dialog.waitFor({ state: "hidden" });
  const probe = await context.newPage();
  await probe.route(origin + "/__storage-check", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: "<title>Storage check</title>",
    }),
  );
  await probe.goto(origin + "/__storage-check");
  const readDirectory = () =>
    probe.evaluate(async () => {
      const { canvasTransaction, directory, readRequest } = await import(
        "/data/localCanvasDatabase.ts"
      );
      return canvasTransaction("readonly", (tx) =>
        readRequest(tx.objectStore(directory).getAll()),
      );
    });
  await assert.rejects(readDirectory(), /旧版画布窗口/);

  await old.getByTestId("toolbar-diamond").locator("..").click();
  await old.mouse.move(450, 230);
  await old.mouse.down();
  await old.mouse.move(510, 284, { steps: 5 });
  await old.mouse.up();
  await old.getByTitle("保存当前画布", { exact: true }).click();
  await old.waitForFunction(async () => {
    const query = (req) =>
      new Promise((resolve, reject) => {
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
    const db = window.migrationTestConnection;
    const records = await query(
      db
        .transaction("excalidraw-local-canvases-data")
        .objectStore("excalidraw-local-canvases-data")
        .getAll(),
    );
    return records.some((r) => r.elements?.some((el) => el.type === "diamond"));
  });
  await old.close();
  const directory = await readDirectory();
  const migrated = directory.find((item) => item.name === "迁移前最后一稿");
  assert.ok(migrated);
  await probe.reload();
  const [source, target] = await probe.evaluate(async (id) => {
    const { canvasTransaction, scenes, readRequest } = await import(
      "/data/localCanvasDatabase.ts"
    );
    const oldDb = await readRequest(
      indexedDB.open("excalidraw-local-canvases-data-db"),
    );
    try {
      return [
        await readRequest(
          oldDb.transaction("original").objectStore("original").get(id),
        ),
        await canvasTransaction("readonly", (tx) =>
          readRequest(tx.objectStore(scenes).get(id)),
        ),
      ];
    } finally {
      oldDb.close();
    }
  }, migrated.id);
  assert.deepEqual(target, source);
  assert.ok(target.elements.some((el) => el.type === "diamond"));
});
