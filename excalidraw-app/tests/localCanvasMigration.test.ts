import "fake-indexeddb/auto";
import { createStore, set } from "idb-keyval";
import { expect, test } from "vitest";

import { STORAGE_KEYS } from "../app_constants";
import { LocalCanvasStorage } from "../data/localCanvasStorage";

const openLegacy = (kind: string) =>
  new Promise<IDBDatabase>((resolve, reject) => {
    const name = `${STORAGE_KEYS.IDB_LOCAL_CANVASES}-${kind}`;
    const request = indexedDB.open(`${name}-db`, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(name);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });

test("migration waits for an old writer and preserves its last edit on retry", async () => {
  const metadata = await openLegacy("metadata");
  const body = await openLegacy("data");
  const storeName = (kind: string) =>
    `${STORAGE_KEYS.IDB_LOCAL_CANVASES}-${kind}`;
  const put = (db: IDBDatabase, kind: string, value: unknown, id = "old-id") =>
    new Promise<void>((resolve, reject) => {
      const tx = db.transaction(storeName(kind), "readwrite");
      tx.objectStore(storeName(kind)).put(value, id);
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error);
    });
  try {
    await put(metadata, "metadata", {
      id: "old-id",
      name: "Legacy",
      updated: 2,
      created: 1,
      lastOpened: 1,
      sceneVersion: 0,
    });
    await put(body, "data", {
      elements: [],
      appState: { viewBackgroundColor: "#ffffff" },
      files: {},
    });
    await put(
      metadata,
      "metadata",
      {
        id: "deleted-id",
        name: "旧库已删除",
        updated: 2,
        created: 1,
        lastOpened: 1,
        sceneVersion: 0,
      },
      "deleted-id",
    );
    await put(body, "data", { elements: [], files: {} }, "deleted-id");
    localStorage.setItem(
      `${STORAGE_KEYS.VERSION_LOCAL_CANVAS}:deleted:deleted-id`,
      "2",
    );
    await put(
      metadata,
      "metadata",
      {
        id: "damaged",
        name: "损图样本",
        created: 0,
        updated: 1,
        lastOpened: 0,
        sceneVersion: 1,
      },
      "damaged",
    );
    await put(
      body,
      "data",
      {
        elements: [{ type: "image", id: "old-image", fileId: "old-file" }],
        files: { "old-file": { id: "old-file", mimeType: "image/png" } },
      },
      "damaged",
    );
    await put(
      metadata,
      "metadata",
      {
        id: "no-body",
        name: "缺正文",
        created: 0,
        updated: 1,
        lastOpened: 0,
        sceneVersion: 1,
      },
      "no-body",
    );
    await expect(LocalCanvasStorage.list()).rejects.toThrow(/旧.*窗口/);
    const image = {
      type: "image",
      id: "same-picture",
      fileId: "same-file",
      version: 1,
    };
    const file = {
      id: "same-file",
      dataURL: "data:image/png;base64,AA==",
      mimeType: "image/png",
      created: 1,
      lastRetrieved: 1,
    };
    await put(body, "data", {
      elements: [image],
      appState: { viewBackgroundColor: "#123456" },
      files: { "same-file": file },
    });
    metadata.close();
    body.close();
    const [canvas] = await LocalCanvasStorage.list();
    expect(canvas).toMatchObject({
      id: "old-id",
      name: "Legacy",
      created: 1,
      updated: 2,
    });
    expect(
      (await LocalCanvasStorage.load(canvas.id))?.appState?.viewBackgroundColor,
    ).toBe("#123456");
    const list = await LocalCanvasStorage.list();
    expect(list).toHaveLength(3);
    const damaged = list.find((item) => item.id === "damaged")!;
    expect(damaged.migrationIssue).toMatch(/不完整/);
    const incomplete = list.find((item) => item.id === "no-body")!;
    await expect(LocalCanvasStorage.load(incomplete.id)).rejects.toThrow(
      /缺少正文/,
    );
    expect(await LocalCanvasStorage.listDeleted()).toContainEqual(
      expect.objectContaining({ id: "deleted-id", name: "旧库已删除" }),
    );
    // The old singleton still references these exact bytes. Reading them
    // through the real file manager assigns a fresh lastRetrieved value.
    localStorage.setItem(
      STORAGE_KEYS.LOCAL_STORAGE_ELEMENTS,
      JSON.stringify([image]),
    );
    localStorage.setItem(
      STORAGE_KEYS.LOCAL_STORAGE_APP_STATE,
      JSON.stringify({ viewBackgroundColor: "#123456" }),
    );
    await set(file.id, file, createStore("files-db", "files-store"));
    expect((await LocalCanvasStorage.loadAnonymous()).elements).toEqual([]);
    expect(await LocalCanvasStorage.list()).toHaveLength(list.length);
  } finally {
    metadata.close();
    body.close();
  }
});
