import assert from "node:assert/strict";

export async function newCanvasTestContext(browser, options = {}) {
  const context = await browser.newContext(options);
  if (process.env.CANVAS_TEST_PROFILE !== "upgraded") {
    return context;
  }
  const url = new URL(process.env.CANVAS_TEST_BASE_URL);
  assert.ok(["127.0.0.1", "localhost", "[::1]"].includes(url.hostname));
  const seed = await context.newPage();
  try {
    const entry = url.origin + "/__old-canvas-fixture";
    await seed.route(entry, (route) =>
      route.fulfill({
        contentType: "text/html",
        body: "<title>旧库样本</title>",
      }),
    );
    await seed.goto(entry);
    await seed.evaluate(async () => {
      const id = "archived-fixture";
      const element = {
        type: "image",
        id: "legacy-image",
        fileId: "legacy-file",
        status: "saved",
        version: 1,
        versionNonce: 2,
        x: 10,
        y: 10,
        width: 10,
        height: 10,
        isDeleted: false,
        scale: [1, 1],
        angle: 0,
        updated: 1,
        seed: 1,
      };
      const data = {
        elements: [element],
        appState: { viewBackgroundColor: "#ffffff" },
        files: {
          "legacy-file": {
            id: "legacy-file",
            created: 1,
            mimeType: "image/png",
            dataURL:
              "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=",
          },
        },
      };
      const metadata = {
        id,
        name: "升级验收原件",
        created: 1,
        updated: 2,
        lastOpened: 2,
        sceneVersion: 1,
      };
      for (const [kind, record] of [
        ["data", data],
        ["metadata", metadata],
      ]) {
        const name = "excalidraw-local-canvases-" + kind;
        const db = await new Promise((resolve, reject) => {
          const req = indexedDB.open(name + "-db", 1);
          req.onupgradeneeded = () => req.result.createObjectStore(name);
          req.onerror = () => reject(req.error);
          req.onsuccess = () => resolve(req.result);
        });
        try {
          const tx = db.transaction(name, "readwrite");
          tx.objectStore(name).add(record, id);
          await new Promise((resolve, reject) => {
            tx.oncomplete = resolve;
            tx.onabort = () => reject(tx.error);
          });
        } finally {
          db.close();
        }
      }
      localStorage.setItem("excalidraw-local-canvases-migrated", "true");
    });
  } finally {
    await seed.close();
  }
  return context;
}
