import "fake-indexeddb/auto";

import { describe, expect, it, vi } from "vitest";

import type { ExcalidrawElement } from "@excalidraw/element/types";

import { LocalCanvasStorage } from "../data/localCanvasStorage";

describe("window-owned local canvas edits", () => {
  it("saves the end of a drag even when the editor mutates the already saved element object", async () => {
    const original = await LocalCanvasStorage.create({ name: "Drag" });
    const box = {
      id: "rectangle",
      type: "rectangle",
      width: 17.5,
      height: 13.75,
      version: 1,
    };
    const data = {
      elements: [box as ExcalidrawElement],
      files: {},
      appState: {},
    };
    await LocalCanvasStorage.saveCurrent(original.id, data);
    Object.assign(box, { width: 70, height: 55, version: 2 });
    await LocalCanvasStorage.saveCurrent(original.id, data);
    expect(
      (await LocalCanvasStorage.load(original.id))?.elements?.[0],
    ).toMatchObject({ width: 70, height: 55 });
  });
  it("keeps a later edit made while a recovery copy is being created, without leaving an old draft on the original", async () => {
    const original = await LocalCanvasStorage.create({ name: "Original" });
    const scene = (color: string) => ({
      elements: [],
      files: {},
      appState: { viewBackgroundColor: color },
    });
    LocalCanvasStorage.queueSaveActive(scene("#112233"));
    await LocalCanvasStorage.save({ id: original.id, data: scene("#445566") });
    const create = LocalCanvasStorage.create;
    const duringRecovery = vi
      .spyOn(LocalCanvasStorage, "create")
      .mockImplementationOnce(async (opts) => {
        LocalCanvasStorage.queueSaveActive(scene("#aabbcc"));
        return create(opts);
      });
    try {
      const saved = await LocalCanvasStorage.flushSave();
      expect(saved?.id).not.toBe(original.id);
      expect(
        (await LocalCanvasStorage.load(saved!.id))?.appState
          ?.viewBackgroundColor,
      ).toBe("#aabbcc");
      expect(
        (await LocalCanvasStorage.load(original.id))?.appState
          ?.viewBackgroundColor,
      ).toBe("#445566");
      expect(
        sessionStorage.getItem(`excalidraw-window-draft:${original.id}`),
      ).toBeNull();
    } finally {
      duringRecovery.mockRestore();
    }
  });
  it("retries the same anonymous draft after storage becomes writable", async () => {
    const scene = {
      elements: [],
      appState: { viewBackgroundColor: "#9281e4" },
      files: {},
    };
    await LocalCanvasStorage.list();
    const put = vi
      .spyOn(IDBObjectStore.prototype, "put")
      .mockImplementationOnce(() => {
        throw new DOMException("full", "QuotaExceededError");
      });
    try {
      await expect(LocalCanvasStorage.saveAnonymous(scene)).rejects.toThrow();
    } finally {
      put.mockRestore();
    }
    await expect(
      LocalCanvasStorage.saveAnonymous(scene),
    ).resolves.toBeUndefined();
    expect(
      (await LocalCanvasStorage.loadAnonymous()).appState?.viewBackgroundColor,
    ).toBe("#9281e4");
  });
  it("recovers a detached legacy singleton even after its initial named-canvas migration", async () => {
    sessionStorage.clear();
    localStorage.setItem("excalidraw-local-canvases-migrated", "true");
    localStorage.removeItem("excalidraw-local-active-canvas");
    localStorage.setItem(
      "excalidraw",
      JSON.stringify([{ id: "detached", type: "rectangle", version: 2 }]),
    );
    const recovered = await LocalCanvasStorage.loadAnonymous();
    expect(recovered.elements?.map((element) => element.id)).toEqual([
      "detached",
    ]);
    expect(
      (await LocalCanvasStorage.loadAnonymous()).elements?.map(
        (element) => element.id,
      ),
    ).toEqual(["detached"]);
    sessionStorage.clear();
    expect((await LocalCanvasStorage.loadAnonymous()).elements).toEqual([]);
  });
  it("persists document settings changed without adding another element", async () => {
    const canvas = await LocalCanvasStorage.create({
      name: "Grid",
      data: { elements: [], appState: { gridModeEnabled: false }, files: {} },
    });
    const original = (await LocalCanvasStorage.load(canvas.id))!;
    await LocalCanvasStorage.saveCurrent(canvas.id, {
      ...original,
      appState: { ...original.appState, gridModeEnabled: true },
    });
    expect(
      (await LocalCanvasStorage.load(canvas.id))?.appState?.gridModeEnabled,
    ).toBe(true);
  });

  it("detaching for a share restores the same window's last local canvas", async () => {
    const original = await LocalCanvasStorage.create({ name: "Local" });
    await LocalCanvasStorage.enterExternalScene();
    await LocalCanvasStorage.create({ name: "Unrelated", activate: false });
    expect(LocalCanvasStorage.getActiveSessionId()).toBeNull();
    LocalCanvasStorage.leaveExternalScene();
    expect((await LocalCanvasStorage.loadActive())?.id).toBe(original.id);
  });
});
