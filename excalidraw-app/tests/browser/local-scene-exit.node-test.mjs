import assert from "node:assert/strict";
import test from "node:test";
import { chromium } from "playwright";
import { newCanvasTestContext } from "./canvas-context.mjs";
import { draw, scene, waitForShapes } from "./room-fixtures.mjs";

test("W4 cancelling a browser reload keeps an unwritten anonymous drawing until a successful retry", async (t) => {
  const base = new URL(process.env.CANVAS_TEST_BASE_URL);
  assert.ok(["localhost", "127.0.0.1", "[::1]"].includes(base.hostname));
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const context = await newCanvasTestContext(browser);
  const page = await context.newPage();
  await page.addInitScript(() => {
    if (sessionStorage.getItem("excalidraw-local-active-canvas") === null) {
      sessionStorage.setItem("excalidraw-local-active-canvas", "");
    }
  });
  await page.goto(base.href);
  await page.waitForFunction(
    () => window.collab?.excalidrawAPI?.getAppState().isLoading === false,
  );
  await page.getByTestId("toolbar-rectangle").click();
  await draw(page, "r", 420, 350);
  await waitForShapes(page, ["rectangle"]);
  await page.waitForFunction(async () => {
    const { LocalCanvasStorage } = await import("/data/localCanvasStorage.ts");
    return (
      (await LocalCanvasStorage.list()).length > 0 &&
      !LocalCanvasStorage.shouldPreventAnonymousUnload()
    );
  });
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (...args) {
      if (
        this.transaction.db.name === "excalidraw-local-canvases-metadata-db"
      ) {
        this.transaction.abort();
        window.rejectedDraftWrite = true;
      }
      return put.apply(this, args);
    };
    window.restoreDraftWrites = () => {
      IDBObjectStore.prototype.put = put;
    };
  });
  await draw(page, "o", 510, 340);
  await waitForShapes(page, ["rectangle", "ellipse"]);
  await page.waitForFunction(() => window.rejectedDraftWrite);
  const warning = page.waitForEvent("dialog", { timeout: 5000 });
  await page.evaluate(() => {
    setTimeout(() => window.location.reload(), 0);
  });
  const dialog = await warning;
  assert.equal(dialog.type(), "beforeunload");
  await dialog.dismiss();
  await waitForShapes(page, ["rectangle", "ellipse"]);

  await page.evaluate(() => window.restoreDraftWrites());
  await draw(page, "d", 610, 390);
  await waitForShapes(page, ["rectangle", "ellipse", "diamond"]);
  const expected = await scene(page);
  await page.waitForFunction(async () => {
    const { LocalCanvasStorage } = await import("/data/localCanvasStorage.ts");
    return !LocalCanvasStorage.shouldPreventAnonymousUnload();
  });
  const unexpectedDialogs = [];
  page.on("dialog", async (next) => {
    unexpectedDialogs.push(next.type());
    await next.accept();
  });
  await page.reload();
  await waitForShapes(page, ["rectangle", "ellipse", "diamond"]);
  assert.deepEqual(await scene(page), expected);
  assert.deepEqual(unexpectedDialogs, []);
});
