import assert from "node:assert/strict";
import test from "node:test";
import { chromium } from "playwright";
import {
  draw,
  dropImage,
  imageDigest,
  roomFixture,
  scene,
  waitForShapes,
} from "./room-fixtures.mjs";
import { newCanvasTestContext } from "./canvas-context.mjs";
import { createCanvas, openPage, openPanel } from "./fixtures.mjs";

const saveMenu = async (page) => {
  await page.getByTestId("main-menu-trigger").click();
  await page.getByRole("menu").getByText("保存到...", { exact: true }).click();
};

const exportFile = async (page) => {
  await saveMenu(page);
  const exported = page.waitForEvent("download");
  await page.getByRole("button", { name: "保存为文件", exact: true }).click();
  const stream = await (await exported).createReadStream();
  const chunks = [];
  for await (const chunk of stream) {
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
};

const content = (document) => ({
  elements: document.elements
    .filter((el) => !el.isDeleted)
    .map(({ id, type, fileId }) => ({ id, type, fileId })),
  files: Object.fromEntries(
    Object.entries(document.files ?? {}).map(([id, file]) => [
      id,
      file.dataURL,
    ]),
  ),
});

test("C4 opening a share and saving a local copy preserves the original window and image bytes", async (t) => {
  const base = new URL(process.env.CANVAS_TEST_BASE_URL);
  assert.ok(["localhost", "127.0.0.1", "[::1]"].includes(base.hostname));
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const context = await newCanvasTestContext(browser, {
    locale: "zh-CN",
    permissions: ["clipboard-read", "clipboard-write"],
  });
  await context.addInitScript(() => {
    delete window.showSaveFilePicker;
    delete window.showOpenFilePicker;
  });
  const a = await openPage(context);
  await createCanvas(a, "分享对照原件");
  await a.getByTestId("toolbar-rectangle").click();
  await a.mouse.move(425, 220);
  await a.mouse.down();
  await a.mouse.move(501, 265);
  await a.mouse.up();
  await a.getByTitle("保存当前画布", { exact: true }).click();
  const original = content(await exportFile(a));
  assert.deepEqual(
    original.elements.map((el) => el.type),
    ["rectangle"],
  );

  const b = await openPage(context);
  await createCanvas(b, "快照来源");
  await b.locator("canvas.interactive").click({ position: { x: 350, y: 313 } });
  await b.evaluate(async () => {
    const c = document.createElement("canvas");
    c.width = c.height = 12;
    const ctx = c.getContext("2d");
    ctx.fillStyle = "#8942c1";
    ctx.fillRect(0, 0, c.width, c.height);
    const blob = await new Promise((resolve) => c.toBlob(resolve));
    await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
  });
  await b.keyboard.press("Control+v");
  await b.getByTitle("保存当前画布", { exact: true }).click();
  const exported = await exportFile(b);
  const snapshot = content(exported);
  assert.deepEqual(
    snapshot.elements.map((el) => el.type),
    ["image"],
  );
  assert.equal(Object.keys(snapshot.files).length, 1);
  await saveMenu(b);
  await b.getByRole("button", { name: "导出链接", exact: true }).click();
  const link = await b.locator('input[value*="#json="]').inputValue();
  assert.equal(new URL(link).origin, base.origin);
  // Leave the share in the original window while its attachment is still in flight.
  const isAttachment = (request) =>
    request.method() === "GET" && request.url().includes("/api/v2/files/");
  let resumeDownload;
  const resumed = new Promise((resolve) => {
    resumeDownload = resolve;
  });
  const holdDownload = async (route) => {
    if (route.request().method() === "GET") {
      await resumed;
    }
    await route.continue();
  };
  await a.route("**/api/v2/files/**", holdDownload);
  try {
    const started = a.waitForRequest(isAttachment);
    await a.evaluate((hash) => {
      window.location.hash = hash;
    }, new URL(link).hash);
    await a
      .getByRole("button", { name: /替换我的内容|Replace my content/i })
      .click();
    await a.waitForFunction(() =>
      window.collab.excalidrawAPI
        .getSceneElements()
        .some((el) => el.type === "image"),
    );
    await started;
    await a.goBack();
    await a.waitForFunction(() =>
      window.collab.excalidrawAPI
        .getSceneElements()
        .some((el) => el.type === "rectangle"),
    );
    const completed = a.waitForEvent("requestfinished", {
      predicate: isAttachment,
    });
    resumeDownload();
    await completed;
    assert.deepEqual(content(await exportFile(a)), original);
  } finally {
    resumeDownload();
    await a.unroute("**/api/v2/files/**", holdDownload);
  }

  const viewer = await context.newPage();
  await viewer.goto(link);
  await viewer
    .getByRole("button", { name: /替换我的内容|Replace my content/i })
    .click();
  await openPanel(viewer);
  await viewer.getByTitle("另存为本地画布", { exact: true }).click();
  const dialog = viewer.getByRole("dialog", { name: "另存为本地画布" });
  await dialog.getByRole("textbox").fill("分享的本地副本");
  await dialog.getByRole("button", { name: "保存副本" }).click();
  await dialog.waitFor({ state: "hidden" });
  await viewer.waitForURL((url) => url.hash === "");
  await viewer.reload();
  await openPanel(viewer);
  assert.deepEqual(content(await exportFile(viewer)), snapshot);
  await a.reload();
  await openPanel(a);
  assert.deepEqual(content(await exportFile(a)), original);

  const importer = await openPage(context);
  await createCanvas(importer, "从文件导入");
  const chooser = importer.waitForEvent("filechooser");
  await importer.keyboard.press("Escape");
  await importer.keyboard.press("Control+o");
  await (
    await chooser
  ).setFiles({
    name: "回归.excalidraw",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(exported)),
  });
  assert.deepEqual(content(await exportFile(importer)), snapshot);
});

test("C4 explicitly saving a room as a local canvas keeps the other participant in the room", async (t) => {
  const { first, second, link } = await roomFixture(t);
  await draw(first, "r", 410, 320);
  let resumeDownload;
  const download = new Promise((resolve) => {
    resumeDownload = resolve;
  });
  await first.route("**/api/v2/files/**", async (route) => {
    if (route.request().method() === "GET") {
      await download;
    }
    await route.continue();
  });
  await dropImage(second);
  await Promise.all([
    waitForShapes(first, ["rectangle", "image"]),
    waitForShapes(second, ["rectangle", "image"]),
  ]);
  await first.waitForFunction(() =>
    window.collab.excalidrawAPI
      .getSceneElements()
      .some((e) => e.type === "image" && e.fileId && e.status === "saved"),
  );
  const roomScene = (await scene(first)).filter((e) => !e.isDeleted);
  const fileId = roomScene.find((e) => e.type === "image").fileId;
  const bytes = await imageDigest(second, fileId);
  await openPanel(first);
  await first.getByTitle("另存为本地画布", { exact: true }).click();
  const dialog = first.getByRole("dialog", { name: "另存为本地画布" });
  await dialog.getByRole("textbox").fill("房间的私人副本");
  await dialog.getByRole("button", { name: "保存副本" }).click();
  await dialog.getByText(/图片尚未载入/).waitFor();
  assert.equal(first.url(), link);
  resumeDownload();
  assert.deepEqual(await imageDigest(first, fileId), bytes);
  await dialog.getByRole("button", { name: "保存副本" }).click();
  await dialog.waitFor({ state: "hidden" });
  await first.waitForURL((url) => url.hash === "");
  await first.reload();
  await openPanel(first);
  assert.equal(
    await first
      .locator(
        '.local-canvases__item[data-active="true"] .local-canvases__name',
      )
      .innerText(),
    "房间的私人副本",
  );
  assert.deepEqual(
    (await scene(first)).filter((e) => !e.isDeleted),
    roomScene,
  );
  assert.deepEqual(await imageDigest(first, fileId), bytes);
  assert.equal(second.url(), link);
  await draw(second, "d", 660, 390);
  await waitForShapes(second, ["diamond"]);
  await first.reload();
  await openPanel(first);
  assert.deepEqual(
    (await scene(first)).filter((e) => !e.isDeleted),
    roomScene,
  );
});
