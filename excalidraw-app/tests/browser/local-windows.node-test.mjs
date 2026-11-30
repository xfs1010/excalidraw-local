import assert from "node:assert/strict";
import test from "node:test";
import { chromium } from "playwright";

import { createCanvas, openPage, openPanel } from "./fixtures.mjs";
import { newCanvasTestContext } from "./canvas-context.mjs";

const inspectLocalScene = (page, name, seedInvisible = false) =>
  page.evaluate(
    async ({ name, seedInvisible }) => {
      const read = (request) =>
        new Promise((resolve, reject) => {
          request.onsuccess = () => resolve(request.result);
          request.onerror = () => reject(request.error);
        });
      const db = await read(
        indexedDB.open("excalidraw-local-canvases-metadata-db"),
      );
      try {
        const tx = db.transaction(
          ["directory", "scenes"],
          seedInvisible ? "readwrite" : "readonly",
        );
        const finished = new Promise((resolve, reject) => {
          tx.oncomplete = resolve;
          tx.onabort = () => reject(tx.error);
        });
        const entries = await read(tx.objectStore("directory").getAll());
        const metadata = entries.find(
          (item) => item.name === name || item.id === name,
        );
        const scenes = tx.objectStore("scenes");
        const data = await read(scenes.get(metadata.id));
        if (seedInvisible) {
          data.elements[0].width = data.elements[0].height = 0;
          await read(scenes.put(data, metadata.id));
        }
        await finished;
        return {
          id: metadata.id,
          elements: data.elements.map(
            ({ id, type, width, height, isDeleted }) => ({
              id,
              type,
              width,
              height,
              isDeleted,
            }),
          ),
          files: data.files,
        };
      } finally {
        db.close();
      }
    },
    { name, seedInvisible },
  );

const base = process.env.CANVAS_TEST_BASE_URL;
if (
  !base ||
  !["localhost", "127.0.0.1", "[::1]"].includes(new URL(base).hostname)
) {
  throw new Error(
    "Set CANVAS_TEST_BASE_URL to the isolated local test server.",
  );
}

const currentName = (page) =>
  page
    .locator('.local-canvases__item[data-active="true"] .local-canvases__name')
    .innerText();

const draw = async (page, type, x) => {
  await page.getByTestId("toolbar-" + type).click();
  await page.mouse.move(x, 220);
  await page.mouse.down();
  await page.mouse.move(x + 42, 276, { steps: 4 });
  await page.mouse.up();
};

// Copy through the editor so the assertion observes what the user can recover,
// independent of the database schema and the development build's debug hooks.
const copyScene = async (page) => {
  await page
    .locator("canvas.interactive")
    .click({ position: { x: 340, y: 410 } });
  await page.keyboard.press("Control+a");
  await page.keyboard.press("Control+c");
  return page.evaluate(async () => {
    const data = JSON.parse(await navigator.clipboard.readText());
    return data.elements.map(({ id, type, fileId, text }) => ({
      ...(type === "text" ? { text } : {}),
      id,
      type,
      ...(fileId ? { fileId, bytes: data.files[fileId].dataURL } : {}),
    }));
  });
};

const waitForAnonymousCommit = (page) =>
  page.evaluate(async () => {
    const { LocalCanvasStorage } = await import("/data/localCanvasStorage.ts");
    await LocalCanvasStorage.flushAnonymous();
  });

const pasteImage = async (page) => {
  await page
    .locator("canvas.interactive")
    .click({ position: { x: 550, y: 390 } });
  await page.evaluate(async () => {
    const sample = document.createElement("canvas");
    sample.width = sample.height = 24;
    const ctx = sample.getContext("2d");
    ctx.fillStyle = "#32a887";
    ctx.fillRect(0, 0, 24, 24);
    const blob = await new Promise((resolve) =>
      sample.toBlob(resolve, "image/png"),
    );
    await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
  });
  await page.keyboard.press("Control+v");
  for (let attempt = 0; attempt < 15; attempt++) {
    const image = (await copyScene(page)).find(({ type }) => type === "image");
    if (image?.bytes) {
      return image;
    }
    await page.waitForTimeout(100);
  }
  assert.fail(
    "Expected the pasted image and its bytes in the exported clipboard data",
  );
};

const newContext = async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  return newCanvasTestContext(browser, {
    locale: "zh-CN",
    permissions: ["clipboard-read", "clipboard-write"],
  });
};

test("W1 each open window reloads its own named canvas and elements", async (t) => {
  const context = await newContext(t);
  const a = await openPage(context);
  await createCanvas(a, "W1 甲");
  await draw(a, "rectangle", 340);
  await a.getByTitle("保存当前画布", { exact: true }).click();
  const original = await copyScene(a);
  const storeA = await inspectLocalScene(a, "W1 甲");
  assert.deepEqual(
    original.map(({ type }) => type),
    ["rectangle"],
  );
  const b = await openPage(context);
  await createCanvas(b, "W1 乙");
  await draw(b, "ellipse", 460);
  await b.getByTitle("保存当前画布", { exact: true }).click();
  const second = await copyScene(b);
  const storeB = await inspectLocalScene(b, "W1 乙");
  assert.deepEqual(
    second.map(({ type }) => type),
    ["ellipse"],
  );
  await a.reload();
  await openPanel(a);
  assert.equal(await currentName(a), "W1 甲");
  assert.deepEqual(await copyScene(a), original);
  await b.reload();
  await openPanel(b);
  assert.equal(await currentName(b), "W1 乙");
  assert.deepEqual(await copyScene(b), second);
  assert.notEqual(storeA.id, storeB.id);
  assert.deepEqual(await inspectLocalScene(a, storeA.id), storeA);
  assert.deepEqual(await inspectLocalScene(a, storeB.id), storeB);

  const copyOpened = context.waitForEvent("page");
  await a.evaluate(() => {
    window.open(location.href, "_blank");
  });
  const duplicate = await copyOpened;
  await openPanel(duplicate);
  assert.equal(await currentName(duplicate), "W1 甲");
  await duplicate.getByTitle("W1 乙", { exact: true }).click();
  await a.reload();
  await openPanel(a);
  assert.equal(await currentName(a), "W1 甲");
  assert.deepEqual(await copyScene(a), original);
});

test("W3 deleting a canvas in another window preserves the pending drawing and the recoverable original", async (t) => {
  const context = await newContext(t);
  const a = await openPage(context);
  await createCanvas(a, "W3 原件");
  await draw(a, "rectangle", 340);
  await a.getByTitle("保存当前画布", { exact: true }).click();
  const b = await openPage(context);
  await a.evaluate(() => {
    const setTimer = window.setTimeout.bind(window);
    window.setTimeout = (callback, delay, ...args) =>
      setTimer(callback, delay === 500 ? 60_000 : delay, ...args);
  });
  await draw(a, "diamond", 480);
  const originalRow = b
    .locator(".local-canvases__item")
    .filter({ has: b.getByTitle("W3 原件", { exact: true }) });
  await originalRow.getByTitle("删除", { exact: true }).click();
  await b
    .getByRole("dialog")
    .getByRole("button", { name: "删除画布", exact: true })
    .click();
  const recovery = a
    .locator(".local-canvases__name")
    .filter({ hasText: /W3 原件.*恢复/ });
  await recovery.waitFor();
  const notice = a.locator(".local-canvases__notice");
  assert.match(await notice.innerText(), /最近删除/);
  assert.equal(
    await notice.getByRole("button", { name: "打开原件" }).count(),
    0,
  );
  await a.reload();
  await openPanel(a);
  assert.deepEqual((await copyScene(a)).map(({ type }) => type).sort(), [
    "diamond",
    "rectangle",
  ]);
  await b.getByRole("button", { name: "最近删除", exact: true }).click();
  await b.getByTitle("W3 原件", { exact: true }).waitFor();
});

test("W2 a pending edit and a conflicting committed edit both reopen independently", async (t) => {
  const context = await newContext(t);
  const a = await openPage(context);
  await createCanvas(a, "W2 原件");
  await draw(a, "rectangle", 340);
  const image = await pasteImage(a);
  await a.getByTitle("保存当前画布", { exact: true }).click();
  const rectangle = (await copyScene(a)).find(
    (item) => item.type === "rectangle",
  );
  assert.ok(rectangle);
  const initial = await inspectLocalScene(a, "W2 原件");
  const b = await openPage(context);
  assert.equal(await currentName(b), "W2 原件");

  // Delay only the local autosave debounce. Manual saves and cross-window
  // storage notifications retain their normal timing and production handlers.
  await a.evaluate(() => {
    const setTimer = window.setTimeout.bind(window);
    window.setTimeout = (callback, delay, ...args) =>
      setTimer(callback, delay === 500 ? 60_000 : delay, ...args);
  });
  await draw(a, "diamond", 500);
  await draw(b, "ellipse", 670);
  await b.getByTitle("保存当前画布", { exact: true }).click();
  await a.getByTitle("保存当前画布", { exact: true }).click();

  const originalButton = b.getByTitle("W2 原件", { exact: true });
  await originalButton.click();
  const original = await copyScene(b);
  assert.deepEqual(original.map(({ type }) => type).sort(), [
    "ellipse",
    "image",
    "rectangle",
  ]);
  assert.deepEqual(
    original.find((item) => item.type === "image"),
    image,
  );
  assert.ok(original.some(({ id }) => id === rectangle.id));
  const recovered = a
    .locator(".local-canvases__name")
    .filter({ hasText: /W2 原件/ });
  await recovered.nth(1).waitFor({ timeout: 5000 });
  const name = (await recovered.allInnerTexts()).find(
    (item) => item !== "W2 原件",
  );
  assert.ok(name);
  await a.reload();
  await openPanel(a);
  await a.getByTitle(name, { exact: true }).click();
  const copy = await copyScene(a);
  assert.deepEqual(copy.map(({ type }) => type).sort(), [
    "diamond",
    "image",
    "rectangle",
  ]);
  assert.deepEqual(
    copy.find((item) => item.type === "image"),
    image,
  );
  assert.ok(copy.some(({ id }) => id === rectangle.id));
  const originalStored = await inspectLocalScene(a, initial.id);
  const copyStored = await inspectLocalScene(a, name);
  assert.notEqual(copyStored.id, originalStored.id);
  assert.deepEqual(
    originalStored.elements
      .filter((item) => !item.isDeleted)
      .map((item) => item.id)
      .sort(),
    original.map((item) => item.id).sort(),
  );
  assert.deepEqual(
    copyStored.elements
      .filter((item) => !item.isDeleted)
      .map((item) => item.id)
      .sort(),
    copy.map((item) => item.id).sort(),
  );
  assert.equal(originalStored.files[image.fileId].dataURL, image.bytes);
  assert.equal(copyStored.files[image.fileId].dataURL, image.bytes);
});

test("W4 a rejected transaction retains the visible edit and permits retry", async (t) => {
  const context = await newContext(t);
  const page = await openPage(context);
  await createCanvas(page, "W4 原件");
  await draw(page, "rectangle", 340);
  await page.getByTitle("保存当前画布", { exact: true }).click();
  const original = await copyScene(page);
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (...args) {
      if (this.name === "scenes") {
        this.transaction.abort();
      }
      return put.apply(this, args);
    };
    window.restoreCanvasWrites = () => {
      IDBObjectStore.prototype.put = put;
    };
  });
  await draw(page, "diamond", 480);
  await page.getByTitle("保存当前画布", { exact: true }).click();
  await page.getByRole("button", { name: "重试保存" }).waitFor();
  const unsaved = await copyScene(page);
  assert.deepEqual(unsaved.map(({ type }) => type).sort(), [
    "diamond",
    "rectangle",
  ]);
  const check = await openPage(context);
  assert.deepEqual(await copyScene(check), original);
  await openPanel(page);
  await page.evaluate(() => window.restoreCanvasWrites());
  await page.getByTitle("保存当前画布", { exact: true }).click();
  await page.reload();
  await openPanel(page);
  assert.deepEqual(await copyScene(page), unsaved);
});

test("W3 explicitly deleting every element persists only in the target canvas", async (t) => {
  const context = await newContext(t);
  const a = await openPage(context);
  await createCanvas(a, "W3 清空目标");
  await draw(a, "rectangle", 340);
  await a.getByTitle("保存当前画布", { exact: true }).click();
  const b = await openPage(context);
  await createCanvas(b, "W3 对照");
  await draw(b, "ellipse", 460);
  await b.getByTitle("保存当前画布", { exact: true }).click();
  const untouched = await copyScene(b);
  await a.locator("canvas.interactive").click({ position: { x: 330, y: 390 } });
  await a.keyboard.press("Control+a");
  await a.keyboard.press("Delete");
  await a.getByTitle("保存当前画布", { exact: true }).click();
  await a.reload();
  await openPanel(a);
  assert.equal(await currentName(a), "W3 清空目标");
  await draw(a, "diamond", 520);
  assert.deepEqual(
    (await copyScene(a)).map(({ type }) => type),
    ["diamond"],
  );
  await b.reload();
  await openPanel(b);
  assert.deepEqual(await copyScene(b), untouched);
});

test("W4 a broken external file leaves the original bound and visible", async (t) => {
  const context = await newContext(t);
  const page = await openPage(context);
  await createCanvas(page, "W4 返回原件");
  await draw(page, "rectangle", 340);
  await page.getByTitle("保存当前画布", { exact: true }).click();
  const original = await copyScene(page);
  await page.route("**/broken-canvas.excalidraw", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: "{" }),
  );
  await page.evaluate(() => {
    location.hash =
      "url=" +
      encodeURIComponent(location.origin + "/broken-canvas.excalidraw");
  });
  const error = page
    .getByRole("dialog")
    .filter({ hasText: /无效|错误|加载|打开|有效|重试/ })
    .first();
  await error.waitFor();
  await error.locator(".Modal__background").click({ position: { x: 5, y: 5 } });
  await error.waitFor({ state: "hidden" });
  await openPanel(page);
  assert.equal(await currentName(page), "W4 返回原件");
  assert.deepEqual(await copyScene(page), original);
});

test("W2 concurrent edits to one text element remain readable in both versions", async (t) => {
  const context = await newContext(t);
  const first = await openPage(context);
  await createCanvas(first, "W2 同一文本");
  const writeText = async (page, value) => {
    await page
      .locator("canvas.interactive")
      .dblclick({ position: { x: 525, y: 322 } });
    await page.locator("textarea.excalidraw-wysiwyg").fill(value);
    await page
      .locator("canvas.interactive")
      .click({ position: { x: 500, y: 430 } });
    await openPanel(page);
  };
  await writeText(first, "original");
  await first.getByTitle("保存当前画布", { exact: true }).click();
  const [original] = await copyScene(first);
  assert.equal(original.text, "original");
  const second = await openPage(context);
  await second.evaluate(() => {
    const setTimer = window.setTimeout.bind(window);
    window.setTimeout = (callback, delay, ...args) =>
      setTimer(callback, delay === 500 ? 60_000 : delay, ...args);
  });
  await writeText(second, "second version");
  await writeText(first, "first version");
  await first.getByTitle("保存当前画布", { exact: true }).click();
  await second.getByTitle("保存当前画布", { exact: true }).click();
  const copy = second
    .locator(".local-canvases__name")
    .filter({ hasText: /W2 同一文本.*恢复/ });
  await copy.waitFor();
  await first.reload();
  await openPanel(first);
  assert.deepEqual(await copyScene(first), [
    { ...original, text: "first version" },
  ]);
  await second.reload();
  await openPanel(second);
  assert.deepEqual(await copyScene(second), [
    { ...original, text: "second version" },
  ]);
});

test("W4 a failed recovery-copy transaction preserves the draft across reload", async (t) => {
  const context = await newContext(t);
  const a = await openPage(context);
  await createCanvas(a, "W4 恢复失败");
  await draw(a, "rectangle", 340);
  await a.getByTitle("保存当前画布", { exact: true }).click();
  const b = await openPage(context);
  await a.evaluate(() => {
    const setTimer = window.setTimeout.bind(window);
    window.setTimeout = (callback, delay, ...args) =>
      setTimer(callback, delay === 500 ? 60_000 : delay, ...args);
    const add = IDBObjectStore.prototype.add;
    IDBObjectStore.prototype.add = function (...args) {
      if (this.name === "directory") {
        this.transaction.abort();
      }
      return add.apply(this, args);
    };
  });
  await draw(a, "diamond", 470);
  await draw(b, "ellipse", 650);
  await b.getByTitle("保存当前画布", { exact: true }).click();
  await a.getByTitle("保存当前画布", { exact: true }).click();
  await a.getByRole("button", { name: "重试保存" }).waitFor();
  const pending = await copyScene(a);
  assert.deepEqual(pending.map(({ type }) => type).sort(), [
    "diamond",
    "rectangle",
  ]);
  assert.deepEqual((await copyScene(b)).map(({ type }) => type).sort(), [
    "ellipse",
    "rectangle",
  ]);
  a.once("dialog", (dialog) => dialog.accept());
  await a.reload();
  await openPanel(a);
  assert.match(await currentName(a), /W4 恢复失败.*恢复/);
  assert.deepEqual(await copyScene(a), pending);
});

test("W1 anonymous windows restore their own work after reload", async (t) => {
  const context = await newContext(t);
  const windows = await Promise.all([context.newPage(), context.newPage()]);
  const [a, b] = windows;
  await Promise.all(windows.map((page) => page.goto(base)));
  await draw(a, "rectangle", 350);
  await draw(b, "ellipse", 540);
  const expected = [await copyScene(a), await copyScene(b)];
  assert.deepEqual(
    expected.map((elements) => elements.map(({ type }) => type)),
    [["rectangle"], ["ellipse"]],
  );
  for (const [index, page] of windows.entries()) {
    await page.reload();
    await page.getByTestId("toolbar-selection").waitFor();
    assert.deepEqual(await copyScene(page), expected[index]);
  }
});

test("closed anonymous windows can each be opened from the library without adopting a live window", async (t) => {
  const context = await newContext(t);
  const a = await context.newPage();
  await a.goto(base);
  await a.locator(".welcome-screen-center").waitFor();
  await draw(a, "rectangle", 350);
  const original = await copyScene(a);
  assert.deepEqual(
    original.map((item) => item.type),
    ["rectangle"],
  );
  const b = await context.newPage();
  await b.goto(base);
  await b.locator(".welcome-screen-center").waitFor();
  await draw(b, "ellipse", 520);
  const other = await copyScene(b);
  assert.deepEqual(
    other.map((item) => item.type),
    ["ellipse"],
  );
  await a.close();
  const reader = await openPage(context);
  const first = reader.getByTitle("未命名画布", { exact: true });
  await first.click();
  assert.deepEqual(await copyScene(reader), original);
  // Opening a recovered row changes the browser's last named selection.
  // It must not displace the still-open anonymous window on its next reload.
  await b.reload();
  await b.getByTestId("toolbar-selection").waitFor();
  assert.deepEqual(await copyScene(b), other);
  await b.close();
  await reader.getByTitle("未命名画布 2", { exact: true }).click();
  assert.deepEqual(await copyScene(reader), other);
  assert.equal(
    await reader
      .locator(".local-canvases__name")
      .filter({ hasText: /^未命名画布/ })
      .count(),
    2,
  );
});

for (const webLocks of [true, false]) {
  test(`duplicating an anonymous tab branches on edit and retains a failed write's previous commit (Web Locks: ${webLocks})`, async (t) => {
    const context = await newContext(t);
    if (!webLocks) {
      await context.addInitScript(() =>
        Object.defineProperty(navigator, "locks", { value: undefined }),
      );
    }
    const a = await context.newPage();
    await a.goto(base);
    await a.locator(".welcome-screen-center").waitFor();
    await draw(a, "rectangle", 350);
    const original = await copyScene(a);
    await waitForAnonymousCommit(a);
    const opened = context.waitForEvent("page");
    await a.evaluate(() => window.open(location.href, "_blank"));
    const b = await opened;
    await b.getByTestId("toolbar-selection").waitFor();
    assert.deepEqual(await copyScene(b), original);
    await draw(b, "diamond", 520);
    const copy = await copyScene(b);
    assert.equal(copy.length, 2);
    await a.reload();
    await a.getByTestId("toolbar-selection").waitFor();
    assert.deepEqual(await copyScene(a), original);
    await draw(a, "ellipse", 610);
    const lastComplete = await copyScene(a);
    assert.deepEqual(lastComplete.map((element) => element.type).sort(), [
      "ellipse",
      "rectangle",
    ]);
    await waitForAnonymousCommit(a);
    assert.deepEqual(
      (await inspectLocalScene(a, "未命名画布")).elements
        .filter((el) => !el.isDeleted)
        .map((el) => el.id),
      lastComplete.map((el) => el.id),
    );
    await a.evaluate(() => {
      for (const method of ["add", "put"]) {
        const original = IDBObjectStore.prototype[method];
        IDBObjectStore.prototype[method] = function (...args) {
          if (this.name === "scenes") {
            throw new DOMException("full", "QuotaExceededError");
          }
          return original.apply(this, args);
        };
      }
    });
    await draw(a, "diamond", 710);
    await a
      .getByText(/当前草稿尚未保存/)
      .first()
      .waitFor();
    await a.close();
    await b.close();
    const reader = await openPage(context);
    await reader.getByTitle("未命名画布", { exact: true }).click();
    assert.deepEqual(await copyScene(reader), lastComplete);
    await reader.getByTitle("未命名画布 2", { exact: true }).click();
    assert.deepEqual(await copyScene(reader), copy);
    assert.equal(
      await reader
        .locator(".local-canvases__name")
        .filter({ hasText: /^未命名画布/ })
        .count(),
      2,
    );
  });
}

test("W3 opening a stored scene that renders empty does not erase its original elements", async (t) => {
  const context = await newContext(t);
  const page = await openPage(context);
  await createCanvas(page, "W3 暂时为空");
  await draw(page, "rectangle", 350);
  await page.getByTitle("保存当前画布", { exact: true }).click();
  const original = await inspectLocalScene(page, "W3 暂时为空", true);
  await page.reload();
  await openPanel(page);
  await page.getByTitle("保存当前画布", { exact: true }).click();
  const record = await inspectLocalScene(page, "W3 暂时为空");
  assert.deepEqual(record, original);
});

test("W2 concurrent rename preserves the pending edit exactly once", async (t) => {
  const context = await newContext(t);
  const a = await openPage(context);
  await createCanvas(a, "W2 旧名称");
  await draw(a, "rectangle", 350);
  await a.getByTitle("保存当前画布", { exact: true }).click();
  const b = await openPage(context);
  await a.evaluate(() => {
    const setTimer = window.setTimeout.bind(window);
    window.setTimeout = (callback, delay, ...args) =>
      setTimer(callback, delay === 500 ? 60_000 : delay, ...args);
  });
  const row = b
    .locator(".local-canvases__item")
    .filter({ has: b.getByTitle("W2 旧名称", { exact: true }) });
  await row.getByTitle("重命名", { exact: true }).click();
  const dialog = b.getByRole("dialog", { name: "重命名本地画布" });
  await dialog.getByRole("textbox").fill("W2 新名称");
  await draw(a, "diamond", 500);
  await dialog.getByRole("button", { name: "保存名称" }).click();
  await dialog.waitFor({ state: "hidden" });
  await a.getByTitle("保存当前画布", { exact: true }).click();
  await a.getByTitle("保存当前画布", { exact: true }).click();
  await a.reload();
  await openPanel(a);
  assert.match(await currentName(a), /W2 新名称.*恢复/);
  assert.equal(
    await a
      .locator(".local-canvases__name")
      .filter({ hasText: /W2 新名称.*恢复/ })
      .count(),
    1,
  );
  assert.deepEqual((await copyScene(a)).map(({ type }) => type).sort(), [
    "diamond",
    "rectangle",
  ]);
  await b.reload();
  await openPanel(b);
  assert.equal(await currentName(b), "W2 新名称");
  assert.deepEqual(
    (await copyScene(b)).map(({ type }) => type),
    ["rectangle"],
  );
});
