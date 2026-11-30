import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { chromium } from "playwright";
import { draw, dropImage, scene } from "./room-fixtures.mjs";
import { createCanvas, openPage } from "./fixtures.mjs";
import { newCanvasTestContext } from "./canvas-context.mjs";

const baseURL = process.env.CANVAS_TEST_BASE_URL;
if (
  !baseURL ||
  !["127.0.0.1", "localhost", "[::1]"].includes(new URL(baseURL).hostname)
) {
  throw new Error("Set CANVAS_TEST_BASE_URL to an isolated local test app.");
}

async function openLibrary(page) {
  if (!(await page.getByTitle("新建画布").isVisible())) {
    await page.getByTitle("素材库", { exact: true }).click();
    await page
      .locator('[role="tab"][aria-controls$="-content-local-canvases"]')
      .click();
  }
}

async function scrollToEnd(page, touch) {
  const list = page.locator(".local-canvases__list");
  const area = await list.boundingBox();
  assert.ok(area);
  const scrollable = await list.evaluate(
    (node) => node.scrollHeight > node.clientHeight,
  );
  assert.ok(scrollable, "40 rows must overflow their own scrollable list");

  const x = Math.floor(area.x + area.width / 2);
  const y = Math.floor(area.y + area.height * 0.75);
  if (touch) {
    const client = await page.context().newCDPSession(page);
    try {
      for (let swipe = 0; swipe < 8; swipe++) {
        await client.send("Input.dispatchTouchEvent", {
          type: "touchStart",
          touchPoints: [{ x, y }],
        });
        for (let step = 1; step <= 8; step++) {
          await client.send("Input.dispatchTouchEvent", {
            type: "touchMove",
            touchPoints: [
              { x, y: y - Math.floor((area.height * 0.55 * step) / 8) },
            ],
          });
        }
        await client.send("Input.dispatchTouchEvent", {
          type: "touchEnd",
          touchPoints: [],
        });
        if (
          await list.evaluate(
            (node) =>
              node.scrollHeight - node.clientHeight - node.scrollTop < 2,
          )
        ) {
          break;
        }
      }
    } finally {
      await client.detach();
    }
  } else {
    await page.mouse.move(x, y);
    await page.mouse.wheel(0, 2800);
  }
  await page
    .waitForFunction(
      () => {
        const node = document.querySelector(".local-canvases__list");
        return node.scrollTop + node.clientHeight >= node.scrollHeight - 2;
      },
      null,
      { timeout: 5000 },
    )
    .catch(async (error) => {
      const state = await list.evaluate((node) => ({
        top: node.scrollTop,
        height: node.clientHeight,
        content: node.scrollHeight,
        rect: node.getBoundingClientRect().toJSON(),
      }));
      throw new Error(
        `${touch ? "phone" : "desktop"} scroll failed ${JSON.stringify(state)}`,
        { cause: error },
      );
    });
  const ends = await list.locator(".local-canvases__item").last().boundingBox();
  assert.ok(
    ends &&
      ends.y >= area.y &&
      ends.y + ends.height <= area.y + area.height + 2,
  );
}

test("W4 a delayed open cannot leave a recovered draft or discard its undo history", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const context = await newCanvasTestContext(browser, { locale: "zh-CN" });
  const a = await openPage(context);
  await createCanvas(a, "慢速目标");
  await createCanvas(a, "同一原件");
  await draw(a, "r", 340, 220);
  await a.getByTitle("保存当前画布").click();
  const b = await openPage(context);
  await a.evaluate(async () => {
    const url = performance
      .getEntriesByType("resource")
      .map((entry) => entry.name)
      .reverse()
      .find((name) => new URL(name).pathname === "/data/localCanvasStorage.ts");
    const { LocalCanvasStorage: storage } = await import(url);
    const load = storage.loadRecord;
    storage.loadRecord = async (id) => {
      const record = await load(id);
      if (record?.metadata.name === "慢速目标" && !window.releaseLibraryRead) {
        await new Promise((resolve) => {
          window.releaseLibraryRead = resolve;
        });
      }
      return record;
    };
    const timer = window.setTimeout.bind(window);
    window.setTimeout = (fn, delay, ...args) =>
      timer(fn, delay === 500 ? 60_000 : delay, ...args);
  });
  await a.getByTitle("慢速目标", { exact: true }).click();
  await a.waitForFunction(() => !!window.releaseLibraryRead);
  await draw(a, "d", 460, 220);
  await draw(b, "o", 600, 300);
  await b.getByTitle("保存当前画布").click();
  await a.bringToFront();
  await a.evaluate(() => window.dispatchEvent(new Event("focus")));
  const selected = a.locator(
    ".local-canvases__item[data-active=true] .local-canvases__name",
  );
  await a.waitForFunction(
    () =>
      document
        .querySelector(
          ".local-canvases__item[data-active=true] .local-canvases__name",
        )
        ?.textContent.includes("恢复副本"),
    null,
    { timeout: 10000 },
  );
  const recovery = await selected.textContent();
  await a.evaluate(() => window.releaseLibraryRead());
  await a.waitForFunction(
    () => !document.querySelector('button[title="新建画布"]').disabled,
  );
  assert.equal(
    await selected.textContent(),
    recovery,
    "late target read must not replace the active recovery copy",
  );
  assert.ok(
    (await scene(a)).some((el) => el.type === "diamond" && !el.isDeleted),
  );
  await a.keyboard.press("Control+z");
  await a.waitForFunction(
    () =>
      !window.collab.excalidrawAPI
        .getSceneElements()
        .some((el) => el.type === "diamond"),
  );
  assert.ok(
    (await scene(a)).some((el) => el.type === "rectangle" && !el.isDeleted),
  );
  await a.keyboard.press("Control+Shift+z");
  await a.waitForFunction(() =>
    window.collab.excalidrawAPI
      .getSceneElements()
      .some((el) => el.type === "diamond"),
  );
  await a.getByTitle("保存当前画布").click();
  await a.reload();
  await openLibrary(a);
  await a.getByTitle(recovery, { exact: true }).waitFor();
  assert.ok(
    (await scene(a)).some((el) => el.type === "diamond" && !el.isDeleted),
  );
  assert.ok(
    (await scene(b)).some((el) => el.type === "ellipse" && !el.isDeleted),
  );
});

async function verifyLibraryActions(page, touch) {
  const search = page.getByRole("searchbox", { name: "搜索画布" });
  await search.fill("图纸 1");
  const first = page.getByTitle("图纸 1", { exact: true });
  await first.focus();
  await first.press("ArrowUp");
  assert.notEqual(
    await page.evaluate(() => document.activeElement.title),
    "图纸 1",
  );
  await first.press("Enter");
  if (touch) {
    await search.waitFor({ state: "hidden" });
    await openLibrary(page);
  }
  await search.fill("图纸 1");
  const row = first.locator("..");
  const showActions = async (entry) => {
    if (touch) {
      const more = entry.getByRole("button", { name: /更多操作/ });
      if ((await more.getAttribute("aria-expanded")) !== "true") {
        await more.click();
      }
      const box = await more.boundingBox();
      assert.ok(box.width >= 44 && box.height >= 44);
    }
  };
  await showActions(row);
  await row.getByTitle("重命名").click();
  await page.getByLabel("画布名称").fill("图纸 1（校对版本，名称较长）");
  if (touch) {
    const original = page.viewportSize();
    for (const size of [
      { width: 844, height: 390 },
      { width: 390, height: 430 },
      original,
    ]) {
      await page.setViewportSize(size);
      const submit = page.getByRole("button", { name: "保存名称" });
      await submit.scrollIntoViewIfNeeded();
      const box = await submit.boundingBox();
      assert.ok(box && box.y >= 0 && box.y + box.height <= size.height);
      assert.equal(
        await page.getByLabel("画布名称").inputValue(),
        "图纸 1（校对版本，名称较长）",
      );
    }
  }
  await page.getByRole("button", { name: "保存名称" }).click();
  const renamed = page.getByTitle("图纸 1（校对版本，名称较长）");
  await renamed.waitFor();
  const renamedRow = renamed.locator("..");
  await showActions(renamedRow);
  await renamedRow.getByTitle("删除").click();
  const dialog = page.getByRole("dialog");
  assert.equal(
    await dialog
      .getByRole("button", { name: "取消" })
      .evaluate((node) => node === node.ownerDocument.activeElement),
    true,
  );
  await dialog.getByRole("button", { name: "删除画布" }).click();
  await renamed.waitFor({ state: "hidden" });
  await page.getByRole("button", { name: "撤销删除" }).click();
  await renamed.waitFor();
  await search.fill("");
}

test("U1 desktop and phone can scroll forty canvases independently of the toolbar", async () => {
  const browser = await chromium.launch({
    ignoreDefaultArgs: ["--hide-scrollbars"],
  });
  try {
    for (const touch of [false, true]) {
      const viewport = touch
        ? { width: 390, height: 844 }
        : { width: 1280, height: 720 };
      const ctx = await newCanvasTestContext(browser, {
        viewport,
        hasTouch: touch,
        locale: "zh-CN",
      });
      try {
        const page = await ctx.newPage();
        await page.goto(baseURL);
        await openLibrary(page);
        for (let row = 1; row <= 40; row++) {
          await page.getByTitle("新建画布").click();
          await page.getByLabel("画布名称").fill(`图纸 ${row}`);
          await page
            .getByRole("button", { name: "新建画布", exact: true })
            .click();
          await page.getByRole("dialog").waitFor({ state: "hidden" });
          await openLibrary(page);
        }
        for (const theme of ["light", "dark"]) {
          await page.evaluate(
            (mode) => localStorage.setItem("excalidraw-theme", mode),
            theme,
          );
          await page.reload();
          await openLibrary(page);
          assert.equal(
            await page
              .locator(".excalidraw")
              .first()
              .evaluate((el) => el.classList.contains("theme--dark")),
            theme === "dark",
          );
          const toolbar = page.getByTitle("新建画布");
          const before = await toolbar.boundingBox();
          const canvasView = () =>
            page.evaluate(() => {
              const { scrollX, scrollY, zoom } =
                window.collab.excalidrawAPI.getAppState();
              return [scrollX, scrollY, zoom.value];
            });
          const initialView = await canvasView();
          await scrollToEnd(page, touch);
          assert.deepEqual(await toolbar.boundingBox(), before);
          assert.deepEqual(
            await canvasView(),
            initialView,
            "scrolling the library must not pan or zoom the drawing",
          );
          if (!touch) {
            const list = page.locator(".local-canvases__list");
            const box = await list.boundingBox();
            const gutter = await list.evaluate(
              (el) => el.offsetWidth - el.clientWidth,
            );
            assert.ok(
              gutter > 0,
              "desktop scroll thumb has a draggable gutter",
            );
            const x = box.x + box.width - gutter / 2;
            await page.mouse.move(x, box.y + box.height - 5);
            await page.mouse.down();
            await page.mouse.move(x, box.y + 1, { steps: 12 });
            await page.mouse.up();
            assert.ok(
              await list.evaluate((el) => el.scrollTop < 2),
              "desktop scroll thumb can be dragged back to the top",
            );
          }
          await verifyLibraryActions(page, touch);
          const renamed = page.getByTitle("图纸 1（校对版本，名称较长）");
          if (touch) {
            await renamed
              .locator("..")
              .getByRole("button", { name: /更多操作/ })
              .click();
          }
          await renamed.locator("..").getByTitle("重命名").click();
          await page.getByLabel("画布名称").fill("图纸 1");
          await page.getByRole("button", { name: "保存名称" }).click();
          await page.getByRole("dialog").waitFor({ state: "hidden" });
        }
      } finally {
        await ctx.close();
      }
    }
  } finally {
    await browser.close();
  }
});

test("W4 exports the unsaved image after a real transaction abort, and opens that file in a fresh editor", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const ctx = await newCanvasTestContext(browser, {
    locale: "zh-CN",
    acceptDownloads: true,
  });
  await ctx.addInitScript(() => {
    delete window.showOpenFilePicker;
    delete window.showSaveFilePicker;
    delete window.showDirectoryPicker;
  });
  const page = await ctx.newPage();
  await page.goto(baseURL);
  await openLibrary(page);
  await page.getByTitle("新建画布").click();
  await page.getByLabel("画布名称").fill("存储失败的草稿");
  await page.getByRole("button", { name: "新建画布", exact: true }).click();
  await page.getByRole("dialog").waitFor({ state: "hidden" });
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (...args) {
      if (this.name === "scenes") {
        this.transaction.abort();
      }
      return put.apply(this, args);
    };
  });
  await dropImage(page);
  await page.waitForFunction(() => {
    const api = window.collab?.excalidrawAPI;
    return api
      ?.getSceneElements()
      .some((el) => el.type === "image" && api.getFiles()[el.fileId]?.dataURL);
  });
  const expected = await page.evaluate(() => {
    const api = window.collab.excalidrawAPI;
    const image = api.getSceneElements().find((el) => el.type === "image");
    return {
      id: image.id,
      fileId: image.fileId,
      dataURL: api.getFiles()[image.fileId].dataURL,
    };
  });
  await page.getByTitle("保存当前画布").click();
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("button", { name: "导出画布" }).click(),
  ]);
  const data = await readFile(await download.path());
  const copy = JSON.parse(data.toString());
  assert.equal(
    copy.elements.find((el) => el.id === expected.id).fileId,
    expected.fileId,
  );
  assert.equal(copy.files[expected.fileId].dataURL, expected.dataURL);
  const fresh = await newCanvasTestContext(browser, { locale: "zh-CN" });
  const incoming = await fresh.newPage();
  await incoming.goto(baseURL);
  await incoming.locator("canvas.interactive").evaluate((canvas, text) => {
    const transfer = new DataTransfer();
    transfer.items.add(
      new File([text], "保留的草稿.excalidraw", {
        type: "application/vnd.excalidraw+json",
      }),
    );
    canvas.dispatchEvent(
      new DragEvent("drop", {
        bubbles: true,
        cancelable: true,
        clientX: 360,
        clientY: 300,
        dataTransfer: transfer,
      }),
    );
  }, data.toString());
  await incoming.waitForFunction(({ id, fileId, dataURL }) => {
    const api = window.collab?.excalidrawAPI;
    return (
      api
        ?.getSceneElements()
        .some((el) => el.id === id && el.fileId === fileId) &&
      api.getFiles()[fileId]?.dataURL === dataURL
    );
  }, expected);
  assert.ok(
    await incoming.evaluate(async ({ dataURL }) => {
      const img = new Image();
      img.src = dataURL;
      await img.decode();
      return img.width > 0;
    }, expected),
  );
});
