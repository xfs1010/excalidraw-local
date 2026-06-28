import "fake-indexeddb/auto";

import { beforeEach, describe, expect, test } from "vitest";

import type { BinaryFiles } from "@excalidraw/excalidraw/types";
import type { ExcalidrawElement } from "@excalidraw/element/types";

import { STORAGE_KEYS } from "../app_constants";
import { LocalCanvasStorage } from "../data/localCanvasStorage";

const emptyCanvasData = {
  elements: [],
  appState: null,
  files: {},
};

const createImageElement = (fileId: string) =>
  ({
    id: `image-${fileId}`,
    type: "image",
    x: 0,
    y: 0,
    width: 100,
    height: 100,
    angle: 0,
    strokeColor: "transparent",
    backgroundColor: "transparent",
    fillStyle: "solid",
    strokeWidth: 1,
    strokeStyle: "solid",
    roughness: 0,
    opacity: 100,
    groupIds: [],
    frameId: null,
    roundness: null,
    seed: 1,
    version: 1,
    versionNonce: 1,
    isDeleted: false,
    boundElements: null,
    updated: 1,
    link: null,
    locked: false,
    fileId,
    status: "saved",
    scale: [1, 1],
  } as unknown as ExcalidrawElement);

const createImageFile = (fileId: string): BinaryFiles[string] =>
  ({
    id: fileId,
    dataURL: "data:image/png;base64,iVBORw0KGgo=",
    mimeType: "image/png",
    created: 1,
  } as BinaryFiles[string]);

const clearCanvases = async () => {
  localStorage.clear();
  for (const canvas of await LocalCanvasStorage.list()) {
    await LocalCanvasStorage.delete(canvas.id);
  }
  localStorage.clear();
};

describe("LocalCanvasStorage", () => {
  beforeEach(async () => {
    await clearCanvases();
  });

  test("loads the active canvas and keeps an explicitly cleared active canvas detached", async () => {
    const metadata = await LocalCanvasStorage.create({
      name: "First",
      data: emptyCanvasData,
    });

    await expect(LocalCanvasStorage.loadActive()).resolves.toMatchObject({
      id: metadata.id,
      data: {
        elements: [],
        files: {},
      },
    });

    LocalCanvasStorage.setActiveId(null);

    await expect(
      LocalCanvasStorage.ensureMigratedFromSingleton(),
    ).resolves.toBeNull();
    expect(LocalCanvasStorage.getActiveId()).toBeNull();
    await expect(LocalCanvasStorage.list()).resolves.toHaveLength(1);
  });

  test("saving a different canvas does not replace the selected active canvas", async () => {
    const current = await LocalCanvasStorage.create({
      name: "Current",
      data: emptyCanvasData,
    });
    const background = await LocalCanvasStorage.create({
      name: "Background",
      data: emptyCanvasData,
    });

    LocalCanvasStorage.setActiveId(current.id);

    await LocalCanvasStorage.save({
      id: background.id,
      data: emptyCanvasData,
    });

    expect(LocalCanvasStorage.getActiveId()).toBe(current.id);
  });

  test("keeps canvas list order stable when a canvas is opened", async () => {
    const first = await LocalCanvasStorage.create({
      name: "First",
      data: emptyCanvasData,
    });
    await new Promise((resolve) => setTimeout(resolve, 2));
    const second = await LocalCanvasStorage.create({
      name: "Second",
      data: emptyCanvasData,
    });

    await expect(LocalCanvasStorage.list()).resolves.toMatchObject([
      { id: second.id },
      { id: first.id },
    ]);

    await LocalCanvasStorage.touch(first.id);

    await expect(LocalCanvasStorage.list()).resolves.toMatchObject([
      { id: second.id },
      { id: first.id },
    ]);
  });

  test("preserves stored image files when a later save still references them", async () => {
    const fileId = "file-1";
    const element = createImageElement(fileId);
    const imageFile = createImageFile(fileId);
    const metadata = await LocalCanvasStorage.create({
      name: "With image",
      data: {
        elements: [element],
        appState: null,
        files: { [fileId]: imageFile },
      },
    });

    await LocalCanvasStorage.save({
      id: metadata.id,
      data: {
        elements: [element],
        appState: null,
        files: {},
      },
    });

    await expect(LocalCanvasStorage.load(metadata.id)).resolves.toMatchObject({
      files: {
        [fileId]: imageFile,
      },
    });
  });

  test("active autosave writes stay scoped to the current browser tab", async () => {
    const fileId = "tab-file";
    const imageElement = createImageElement(fileId);
    const imageFile = createImageFile(fileId);
    const current = await LocalCanvasStorage.create({
      name: "Current tab",
      data: emptyCanvasData,
    });
    const otherTab = await LocalCanvasStorage.create({
      name: "Other tab",
      data: emptyCanvasData,
    });

    LocalCanvasStorage.setActiveId(current.id);
    localStorage.setItem(STORAGE_KEYS.LOCAL_STORAGE_ACTIVE_CANVAS, otherTab.id);

    expect(LocalCanvasStorage.getActiveId()).toBe(otherTab.id);
    expect(LocalCanvasStorage.getActiveSessionId()).toBe(current.id);

    LocalCanvasStorage.queueSaveActive({
      elements: [imageElement],
      appState: null,
      files: { [fileId]: imageFile },
    });
    await LocalCanvasStorage.flushSave();

    await expect(LocalCanvasStorage.load(current.id)).resolves.toMatchObject({
      files: {
        [fileId]: imageFile,
      },
    });
    await expect(LocalCanvasStorage.load(otherTab.id)).resolves.toMatchObject({
      files: {},
    });
  });

  test("pending active autosave is discarded when its canvas is deleted", async () => {
    const metadata = await LocalCanvasStorage.create({
      name: "Only",
      data: emptyCanvasData,
    });

    LocalCanvasStorage.queueSaveActive({
      elements: [createImageElement("deleted-file")],
      appState: null,
      files: { "deleted-file": createImageFile("deleted-file") },
    });
    await LocalCanvasStorage.delete(metadata.id);
    await LocalCanvasStorage.flushSave();

    expect(LocalCanvasStorage.getActiveId()).toBeNull();
    await expect(LocalCanvasStorage.list()).resolves.toHaveLength(0);
  });

  test("does not recreate an Untitled canvas after deleting the last local canvas", async () => {
    const metadata = await LocalCanvasStorage.create({
      name: "Only",
      data: emptyCanvasData,
    });

    await LocalCanvasStorage.delete(metadata.id);

    expect(LocalCanvasStorage.getActiveId()).toBeNull();
    await expect(
      LocalCanvasStorage.ensureMigratedFromSingleton(),
    ).resolves.toBeNull();
    await expect(LocalCanvasStorage.list()).resolves.toHaveLength(0);
  });
});
