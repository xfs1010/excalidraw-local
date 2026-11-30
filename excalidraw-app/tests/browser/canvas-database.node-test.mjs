import assert from "node:assert/strict";
import test from "node:test";
import { chromium } from "playwright";

const pageForStorage = async (context, origin) => {
  const page = await context.newPage();
  await page.route(origin + "/__migration", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: "<title>迁移验证</title>",
    }),
  );
  await page.goto(origin + "/__migration");
  return page;
};

test("v2 tab drafts become discoverable after the tab closed and existing tabs retain their own selection", async (t) => {
  const url = new URL(process.env.CANVAS_TEST_BASE_URL);
  assert.ok(["127.0.0.1", "localhost", "[::1]"].includes(url.hostname));
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const context = await browser.newContext();
  const oldTab = await pageForStorage(context, url.origin);
  await oldTab.evaluate(async () => {
    const request = indexedDB.open("excalidraw-local-canvases-metadata-db", 2);
    request.onupgradeneeded = () => {
      for (const store of [
        "original",
        "directory",
        "scenes",
        "migration",
        "drafts",
      ]) {
        request.result.createObjectStore(store);
      }
    };
    const db = await new Promise((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const tx = db.transaction(["drafts", "migration"], "readwrite");
    tx.objectStore("migration").put(true, ["complete"]);
    for (const [id, color] of [
      ["closed", "#abcdef"],
      ["open", "#123456"],
    ]) {
      tx.objectStore("drafts").put(
        {
          copyId: id,
          name: "",
          canvasId: null,
          baseVersion: null,
          data: {
            elements: [],
            files: {},
            appState: { viewBackgroundColor: color },
          },
        },
        "excalidraw-window-draft:anonymous:" + id,
      );
    }
    await new Promise((resolve, reject) => {
      tx.oncomplete = resolve;
      tx.onabort = () => reject(tx.error);
    });
    db.close();
    sessionStorage.setItem(
      "excalidraw-window-draft:anonymous",
      "excalidraw-window-draft:anonymous:open",
    );
  });
  const reader = await context.newPage();
  await reader.goto(url.origin);
  await reader.getByTestId("toolbar-rectangle").waitFor();
  await oldTab.goto(url.origin);
  await oldTab.getByTestId("toolbar-rectangle").waitFor();
  const colors = () =>
    reader.evaluate(async () => {
      const { LocalCanvasStorage } = await import(
        "/data/localCanvasStorage.ts"
      );
      const entries = await LocalCanvasStorage.list();
      return Promise.all(
        entries.map(async ({ id }) => [
          id,
          (await LocalCanvasStorage.load(id)).appState.viewBackgroundColor,
        ]),
      );
    });
  const expected = [
    ["closed", "#abcdef"],
    ["open", "#123456"],
  ];
  assert.deepEqual((await colors()).sort(), expected);
  await oldTab.waitForFunction(
    () =>
      window.collab?.excalidrawAPI?.getAppState().viewBackgroundColor ===
      "#123456",
  );
  await reader.reload();
  assert.deepEqual((await colors()).sort(), expected);
});

test("a closed migration page resumes verified rows and keeps archived image bytes", async (t) => {
  const url = new URL(process.env.CANVAS_TEST_BASE_URL);
  assert.ok(["127.0.0.1", "localhost", "[::1]"].includes(url.hostname));
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const context = await browser.newContext();
  const page = await pageForStorage(context, url.origin);
  await page.evaluate(async () => {
    const read = (req) =>
      new Promise((resolve, reject) => {
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
    const image = {
      id: "pic",
      mimeType: "image/png",
      created: 1,
      dataURL:
        "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=",
    };
    for (const kind of ["metadata", "data"]) {
      const store = "excalidraw-local-canvases-" + kind;
      const req = indexedDB.open(store + "-db", 1);
      req.onupgradeneeded = () => req.result.createObjectStore(store);
      const db = await read(req);
      const tx = db.transaction(store, "readwrite");
      for (const id of ["first", "second"]) {
        tx.objectStore(store).put(
          kind === "metadata"
            ? {
                id,
                name: id,
                created: 1,
                updated: 2,
                lastOpened: 2,
                sceneVersion: 1,
              }
            : {
                elements: [{ id: id + "-image", type: "image", fileId: "pic" }],
                files: { pic: image },
              },
          id,
        );
      }
      await new Promise((resolve, reject) => {
        tx.oncomplete = resolve;
        tx.onabort = () => reject(tx.error);
      });
      db.close();
    }
    // Hold the delivery of the second read after the first row is durably copied.
    const get = IDBObjectStore.prototype.get;
    IDBObjectStore.prototype.get = function (key) {
      const req = get.call(this, key);
      if (this.name === "original" && key === "second") {
        req.addEventListener(
          "success",
          (event) => {
            window.secondReadReached = true;
            event.stopImmediatePropagation();
          },
          { once: true },
        );
      }
      return req;
    };
  });
  const copying = page
    .evaluate(async () => {
      const { canvasTransaction } = await import(
        "/data/localCanvasDatabase.ts"
      );
      return canvasTransaction("readonly", async () => true);
    })
    .catch(() => {});
  await page.waitForFunction(() => window.secondReadReached);
  const legacyPage = await pageForStorage(context, url.origin);
  const rejected = await legacyPage.evaluate(async () => {
    const results = [];
    for (const kind of ["metadata", "data"]) {
      const store = "excalidraw-local-canvases-" + kind;
      const read = (req) =>
        new Promise((resolve, reject) => {
          req.onsuccess = () => resolve(req.result);
          req.onerror = () => reject(req.error);
        });
      const oldVersion = await read(indexedDB.open(store + "-db", 1)).catch(
        (e) => e.name,
      );
      const db = await read(indexedDB.open(store + "-db"));
      try {
        db.transaction(store, "readwrite");
        results.push([oldVersion, "write permitted"]);
      } catch (error) {
        results.push([oldVersion, error.name]);
      } finally {
        db.close();
      }
    }
    return results;
  });
  assert.deepEqual(rejected, [
    ["VersionError", "NotFoundError"],
    ["VersionError", "NotFoundError"],
  ]);
  await legacyPage.close();
  await page.close();
  await copying;

  const reopened = await pageForStorage(context, url.origin);
  const result = await reopened.evaluate(async () => {
    const { canvasTransaction, readRequest, directory, scenes } = await import(
      "/data/localCanvasDatabase.ts"
    );
    const master = await readRequest(
      indexedDB.open("excalidraw-local-canvases-metadata-db"),
    );
    const copiedBeforeResume = await readRequest(
      master.transaction(directory).objectStore(directory).getAllKeys(),
    );
    master.close();
    const migrated = await canvasTransaction("readonly", async (tx) => ({
      names: await readRequest(tx.objectStore(directory).getAllKeys()),
      data: await readRequest(tx.objectStore(scenes).getAll()),
    }));
    const archived = await readRequest(
      indexedDB.open("excalidraw-local-canvases-data-db"),
    );
    const originals = await readRequest(
      archived.transaction("original").objectStore("original").getAll(),
    );
    archived.close();
    return { copiedBeforeResume, migrated, originals };
  });
  assert.deepEqual(result.copiedBeforeResume, ["first"]);
  assert.deepEqual(result.migrated.names, ["first", "second"]);
  assert.deepEqual(result.migrated.data, result.originals);
});

test("Chromium rolls back both object stores when a late write aborts", async (t) => {
  const url = new URL(process.env.CANVAS_TEST_BASE_URL);
  assert.ok(["127.0.0.1", "localhost", "[::1]"].includes(url.hostname));
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await pageForStorage(await browser.newContext(), url.origin);
  const result = await page.evaluate(async () => {
    const { canvasTransaction, readRequest, directory, scenes } = await import(
      "/data/localCanvasDatabase.ts"
    );
    await canvasTransaction("readwrite", async (tx) => {
      tx.objectStore(directory).add({ name: "first" }, "same");
      tx.objectStore(scenes).add({ elements: ["original"] }, "same");
    });
    let error;
    try {
      await canvasTransaction("readwrite", async (tx) => {
        await readRequest(
          tx.objectStore(scenes).put({ elements: ["wrong"] }, "same"),
        );
        await readRequest(
          tx.objectStore(directory).add({ name: "duplicate" }, "same"),
        );
      });
    } catch (failure) {
      error = failure.name;
    }
    return canvasTransaction("readonly", async (tx) => ({
      error,
      name: await readRequest(tx.objectStore(directory).get("same")),
      data: await readRequest(tx.objectStore(scenes).get("same")),
    }));
  });
  assert.deepEqual(result, {
    error: "ConstraintError",
    name: { name: "first" },
    data: { elements: ["original"] },
  });
});

test("a Chromium quota failure preserves the original metadata and scene", async (t) => {
  const url = new URL(process.env.CANVAS_TEST_BASE_URL);
  assert.ok(["127.0.0.1", "localhost", "[::1]"].includes(url.hostname));
  const context = await chromium.launchPersistentContext("");
  t.after(() => context.close());
  const page = await pageForStorage(context, url.origin);
  const client = await context.newCDPSession(page);
  await client.send("Storage.overrideQuotaForOrigin", {
    origin: url.origin,
    quotaSize: 128 * 1024,
  });
  await page.evaluate(async () => {
    const { canvasTransaction, directory, scenes } = await import(
      "/data/localCanvasDatabase.ts"
    );
    await canvasTransaction("readwrite", async (tx) => {
      tx.objectStore(directory).put({ name: "原件" }, "q");
      tx.objectStore(scenes).put({ elements: ["rectangle"] }, "q");
    });
  });
  const result = await page.evaluate(async () => {
    const { canvasTransaction, readRequest, directory, scenes } = await import(
      "/data/localCanvasDatabase.ts"
    );
    let failure;
    try {
      const image = new Uint8Array(8 * 1024 * 1024);
      for (let i = 0; i < image.length; i += 65536) {
        crypto.getRandomValues(image.subarray(i, i + 65536));
      }
      await canvasTransaction("readwrite", async (tx) => {
        tx.objectStore(directory).put({ name: "错误版本" }, "q");
        tx.objectStore(scenes).put({ elements: ["image"], image }, "q");
      });
    } catch (error) {
      failure = error.name;
    }
    return canvasTransaction("readonly", async (tx) => ({
      failure,
      record: await readRequest(tx.objectStore(directory).get("q")),
      body: await readRequest(tx.objectStore(scenes).get("q")),
    }));
  });
  assert.equal(result.failure, "QuotaExceededError");
  assert.deepEqual(result.record, { name: "原件" });
  assert.deepEqual(result.body, { elements: ["rectangle"] });
});
