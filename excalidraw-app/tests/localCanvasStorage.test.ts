import "fake-indexeddb/auto";

import { beforeEach, describe, expect, test } from "vitest";

import type { BinaryFiles } from "@excalidraw/excalidraw/types";
import type { ExcalidrawElement } from "@excalidraw/element/types";

import { STORAGE_KEYS } from "../app_constants";
import { LocalCanvasStorage } from "../data/localCanvasStorage";

const getLocalCanvasVersionKey = (id: string) =>
  `${STORAGE_KEYS.VERSION_LOCAL_CANVAS}:${id}`;

const getLocalCanvasDeletedVersionKey = (id: string) =>
  `${STORAGE_KEYS.VERSION_LOCAL_CANVAS}:deleted:${id}`;

const getLocalCanvasListVersion = () =>
  JSON.parse(
    localStorage.getItem(STORAGE_KEYS.VERSION_LOCAL_CANVAS_LIST) || "-1",
  );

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
  test("the first remote image placeholder cannot become an incomplete local copy", async () => {
    const image = { ...createImageElement("loading"), fileId: null };
    const data = { ...emptyCanvasData, elements: [image] };
    const records = await LocalCanvasStorage.list();
    await expect(
      LocalCanvasStorage.create({ name: "尚在下载", data }),
    ).rejects.toThrow(/图片尚未载入/);
    expect(await LocalCanvasStorage.list()).toEqual(records);
    await LocalCanvasStorage.saveAnonymous(emptyCanvasData);
    await expect(LocalCanvasStorage.saveAnonymous(data)).rejects.toThrow(
      /图片尚未载入/,
    );
    expect((await LocalCanvasStorage.loadAnonymous()).elements).toEqual([]);
  });

  test("repeating an empty creation snapshot does not advance the revision", async () => {
    const canvas = await LocalCanvasStorage.create({ data: emptyCanvasData });
    const repeat = await LocalCanvasStorage.commitCanvas({
      id: canvas.id,
      data: emptyCanvasData,
      baseVersion: canvas.revision,
    });
    expect(repeat).toMatchObject({
      status: "unchanged",
      metadata: { revision: canvas.revision },
    });
  });
  test("an in-flight creation keeps the geometry submitted even if the editor mutates the same object", async () => {
    const element = { ...createImageElement("moving"), width: 17 };
    const writing = LocalCanvasStorage.create({
      data: {
        ...emptyCanvasData,
        elements: [element],
        files: { moving: createImageFile("moving") },
      },
    });
    element.width = 70;
    const entry = await writing;
    expect((await LocalCanvasStorage.load(entry.id))?.elements?.[0].width).toBe(
      17,
    );
  });
  test("a conflicting writer receives the revision actually committed to the original", async () => {
    const canvas = await LocalCanvasStorage.create({ name: "original" });
    const renamed = await LocalCanvasStorage.rename(
      canvas.id,
      "renamed",
      canvas.revision,
    );
    await expect(
      LocalCanvasStorage.commitCanvas({
        id: canvas.id,
        baseVersion: canvas.revision,
        data: emptyCanvasData,
        name: "other",
      }),
    ).resolves.toMatchObject({
      status: "conflict",
      revision: renamed.revision,
    });
  });
  test("renaming a directory entry cannot mark unseen remote content as applied", async () => {
    const original = await LocalCanvasStorage.create({ name: "first" });
    const remote = await LocalCanvasStorage.save({
      id: original.id,
      data: {
        ...emptyCanvasData,
        elements: [createImageElement("remote")],
        files: { remote: createImageFile("remote") },
      },
    });
    LocalCanvasStorage.markSavedStateSynced(original.id, original.revision);
    await LocalCanvasStorage.rename(original.id, "renamed", remote!.revision);
    await LocalCanvasStorage.saveIfSynced({
      id: original.id,
      data: emptyCanvasData,
    });
    expect((await LocalCanvasStorage.load(original.id))?.files).toHaveProperty(
      "remote",
    );
  });
  test("only one writer commits two different changes based on the same revision", async () => {
    const original = await LocalCanvasStorage.create({ name: "Original" });
    const baseVersion = LocalCanvasStorage.getSavedStateVersion(original.id);
    const write = (name: string) =>
      LocalCanvasStorage.save({
        id: original.id,
        baseVersion,
        name,
        data: {
          ...emptyCanvasData,
          elements: [createImageElement(name)],
          files: { [name]: createImageFile(name) },
        },
      });
    const results = await Promise.all([write("first"), write("second")]);
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(
      (await LocalCanvasStorage.list()).find((item) => item.id === original.id)
        ?.name,
    ).toBe(results.find(Boolean)?.name);
    expect(
      Object.keys((await LocalCanvasStorage.load(original.id))?.files || {}),
    ).toEqual([results.find(Boolean)?.name]);
  });

  test("a missing referenced image prevents the whole save", async () => {
    const original = await LocalCanvasStorage.create({ name: "Before" });
    await expect(
      LocalCanvasStorage.save({
        id: original.id,
        name: "After",
        data: { ...emptyCanvasData, elements: [createImageElement("missing")] },
      }),
    ).rejects.toThrow();
    expect((await LocalCanvasStorage.load(original.id))?.elements).toEqual([]);
    expect(
      (await LocalCanvasStorage.list()).find((item) => item.id === original.id)
        ?.name,
    ).toBe("Before");
  });

  test("delete and restore retain the original id and image bytes", async () => {
    const file = createImageFile("original");
    const data = {
      ...emptyCanvasData,
      elements: [createImageElement("original")],
      files: { original: file },
    };
    const original = await LocalCanvasStorage.create({ name: "Drawing", data });
    await LocalCanvasStorage.delete(original.id);
    expect(await LocalCanvasStorage.load(original.id)).toBeNull();
    expect(await LocalCanvasStorage.listDeleted()).toContainEqual(
      expect.objectContaining({ id: original.id }),
    );
    await Promise.all([
      LocalCanvasStorage.restore(original.id),
      LocalCanvasStorage.restore(original.id),
    ]);
    expect(
      (await LocalCanvasStorage.list()).filter(
        (item) => item.id === original.id,
      ),
    ).toHaveLength(1);
    expect((await LocalCanvasStorage.load(original.id))?.files).toEqual(
      data.files,
    );
  });

  test("concurrent unnamed creations get different names", async () => {
    const pair = await Promise.all([
      LocalCanvasStorage.create(),
      LocalCanvasStorage.create(),
    ]);
    expect(pair[0].name).not.toBe(pair[1].name);
  });
  test("opening the library saves this window's anonymous drawing and its image", async () => {
    const file = createImageFile("anonymous");
    LocalCanvasStorage.saveAnonymous({
      ...emptyCanvasData,
      elements: [createImageElement("anonymous")],
      files: { anonymous: file },
    });
    const id = await LocalCanvasStorage.ensureMigratedFromSingleton();
    expect(id).toBeTruthy();
    expect((await LocalCanvasStorage.load(id!))?.files).toEqual({
      anonymous: file,
    });
  });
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

  test("local canvas saves publish a per-canvas cross-tab version signal", async () => {
    const metadata = await LocalCanvasStorage.create({
      name: "Shared tab canvas",
      data: emptyCanvasData,
    });

    await LocalCanvasStorage.save({
      id: metadata.id,
      data: {
        elements: [createImageElement("shared-file")],
        appState: null,
        files: { "shared-file": createImageFile("shared-file") },
      },
    });

    const versionKey = getLocalCanvasVersionKey(metadata.id);
    const savedVersion = JSON.parse(localStorage.getItem(versionKey) || "null");

    expect(typeof savedVersion).toBe("number");
    expect(LocalCanvasStorage.getSavedStateVersion(metadata.id)).toBe(
      savedVersion,
    );
    expect(LocalCanvasStorage.isSavedStateNewer(metadata.id)).toBe(false);

    localStorage.setItem(versionKey, JSON.stringify(savedVersion + 1));

    expect(LocalCanvasStorage.isSavedStateNewer(metadata.id)).toBe(true);

    LocalCanvasStorage.markSavedStateSynced(metadata.id, savedVersion + 1);

    expect(LocalCanvasStorage.isSavedStateNewer(metadata.id)).toBe(false);
  });

  test("per-canvas version signals cannot be overwritten by another canvas save", async () => {
    const first = await LocalCanvasStorage.create({
      name: "First shared tab canvas",
      data: emptyCanvasData,
    });
    const second = await LocalCanvasStorage.create({
      name: "Second shared tab canvas",
      data: emptyCanvasData,
    });

    await LocalCanvasStorage.save({
      id: first.id,
      data: {
        elements: [createImageElement("first-file")],
        appState: null,
        files: { "first-file": createImageFile("first-file") },
      },
    });
    await LocalCanvasStorage.save({
      id: second.id,
      data: {
        elements: [createImageElement("second-file")],
        appState: null,
        files: { "second-file": createImageFile("second-file") },
      },
    });

    const firstVersion = LocalCanvasStorage.getSavedStateVersion(first.id);
    const secondVersion = LocalCanvasStorage.getSavedStateVersion(second.id);

    expect(typeof firstVersion).toBe("number");
    expect(typeof secondVersion).toBe("number");

    localStorage.setItem(
      getLocalCanvasVersionKey(first.id),
      JSON.stringify(firstVersion! + 1),
    );
    localStorage.setItem(
      getLocalCanvasVersionKey(second.id),
      JSON.stringify(secondVersion! + 2),
    );

    expect(LocalCanvasStorage.isSavedStateNewer(first.id)).toBe(true);
    LocalCanvasStorage.markSavedStateSynced(first.id, firstVersion! + 1);
    expect(LocalCanvasStorage.isSavedStateNewer(first.id)).toBe(false);
    expect(LocalCanvasStorage.isSavedStateNewer(second.id)).toBe(true);
  });

  test("marking an exact local canvas version does not hide a newer remote save", async () => {
    const metadata = await LocalCanvasStorage.create({
      name: "Race guarded canvas",
      data: emptyCanvasData,
    });

    await LocalCanvasStorage.save({
      id: metadata.id,
      data: {
        elements: [createImageElement("loaded-file")],
        appState: null,
        files: { "loaded-file": createImageFile("loaded-file") },
      },
    });

    const loadedVersion = LocalCanvasStorage.getSavedStateVersion(metadata.id);
    expect(typeof loadedVersion).toBe("number");

    localStorage.setItem(
      getLocalCanvasVersionKey(metadata.id),
      JSON.stringify(loadedVersion! + 2),
    );

    LocalCanvasStorage.markSavedStateSynced(metadata.id, loadedVersion! + 1);

    expect(LocalCanvasStorage.isSavedStateNewer(metadata.id)).toBe(true);
  });

  test("autosaving a restored scene does not publish another change", async () => {
    const data = {
      elements: [createImageElement("same")],
      appState: { viewBackgroundColor: "#ffffff" },
      files: { same: createImageFile("same") },
    };
    const canvas = await LocalCanvasStorage.create({ data });
    const version = LocalCanvasStorage.getSavedStateVersion(canvas.id);
    const listVersion = getLocalCanvasListVersion();
    const restored = (await LocalCanvasStorage.load(canvas.id))!;

    LocalCanvasStorage.queueSaveActive(restored);
    await LocalCanvasStorage.flushSave();
    expect(LocalCanvasStorage.getSavedStateVersion(canvas.id)).toBe(version);
    expect(getLocalCanvasListVersion()).toBe(listVersion);

    LocalCanvasStorage.queueSaveActive({
      ...restored,
      appState: { viewBackgroundColor: "#000000" },
    });
    await LocalCanvasStorage.flushSave();
    expect(LocalCanvasStorage.getSavedStateVersion(canvas.id)).toBeGreaterThan(
      version!,
    );
  });

  test("an autosave queued before applying another tab's update keeps that update", async () => {
    const canvas = await LocalCanvasStorage.create({ data: emptyCanvasData });
    const originalVersion = LocalCanvasStorage.getSavedStateVersion(canvas.id);
    const remoteElement = createImageElement("remote");
    await LocalCanvasStorage.save({
      id: canvas.id,
      data: {
        ...emptyCanvasData,
        elements: [remoteElement],
        files: { remote: createImageFile("remote") },
      },
    });
    LocalCanvasStorage.markSavedStateSynced(canvas.id, originalVersion);

    LocalCanvasStorage.queueSaveActive(emptyCanvasData);
    await LocalCanvasStorage.flushSave();
    expect((await LocalCanvasStorage.load(canvas.id))?.elements).toEqual([
      remoteElement,
    ]);
  });

  test("active saves reject stale explicit writes when another tab won", async () => {
    const metadata = await LocalCanvasStorage.create({
      name: "Stale explicit save canvas",
      data: emptyCanvasData,
    });
    const staleVersion = LocalCanvasStorage.getSavedStateVersion(metadata.id);
    const remoteFile = createImageFile("remote-explicit-file");

    await LocalCanvasStorage.save({
      id: metadata.id,
      data: {
        elements: [createImageElement("remote-explicit-file")],
        appState: null,
        files: { "remote-explicit-file": remoteFile },
      },
    });

    LocalCanvasStorage.markSavedStateSynced(metadata.id, staleVersion);

    await expect(
      LocalCanvasStorage.saveActive({
        elements: [createImageElement("stale-explicit-file")],
        appState: null,
        files: {
          "stale-explicit-file": createImageFile("stale-explicit-file"),
        },
      }),
    ).resolves.toBeNull();

    await expect(LocalCanvasStorage.load(metadata.id)).resolves.toMatchObject({
      files: {
        "remote-explicit-file": remoteFile,
      },
    });
  });

  test("pausing autosave for one canvas does not block a different active canvas", async () => {
    const first = await LocalCanvasStorage.create({
      name: "Paused canvas",
      data: emptyCanvasData,
    });
    const second = await LocalCanvasStorage.create({
      name: "Unpaused canvas",
      data: emptyCanvasData,
    });

    LocalCanvasStorage.pauseAutosave(first.id);
    try {
      expect(
        LocalCanvasStorage.queueSave({
          id: first.id,
          data: {
            elements: [createImageElement("paused-file")],
            appState: null,
            files: { "paused-file": createImageFile("paused-file") },
          },
        }),
      ).toBeNull();

      expect(
        LocalCanvasStorage.queueSave({
          id: second.id,
          data: {
            elements: [createImageElement("unpaused-file")],
            appState: null,
            files: { "unpaused-file": createImageFile("unpaused-file") },
          },
        }),
      ).toBe(second.id);
    } finally {
      LocalCanvasStorage.resumeAutosave(first.id);
      LocalCanvasStorage.discardPendingSave(second.id);
      await LocalCanvasStorage.flushSave();
    }
  });

  test("discarding a pending save prevents stale autosave from overwriting a remote win", async () => {
    const metadata = await LocalCanvasStorage.create({
      name: "Pending save canvas",
      data: emptyCanvasData,
    });
    const remoteFile = createImageFile("remote-file");

    LocalCanvasStorage.queueSave({
      id: metadata.id,
      data: {
        elements: [createImageElement("stale-file")],
        appState: null,
        files: { "stale-file": createImageFile("stale-file") },
      },
    });

    await LocalCanvasStorage.save({
      id: metadata.id,
      data: {
        elements: [createImageElement("remote-file")],
        appState: null,
        files: { "remote-file": remoteFile },
      },
    });

    LocalCanvasStorage.discardPendingSave(metadata.id);
    await LocalCanvasStorage.flushSave();

    await expect(LocalCanvasStorage.load(metadata.id)).resolves.toMatchObject({
      files: {
        "remote-file": remoteFile,
      },
    });
  });

  test("discarding after flush invalidates a drained autosave before it can overwrite remote state", async () => {
    const metadata = await LocalCanvasStorage.create({
      name: "Drained pending save canvas",
      data: emptyCanvasData,
    });
    const remoteFile = createImageFile("remote-drained-file");

    await LocalCanvasStorage.save({
      id: metadata.id,
      data: {
        elements: [createImageElement("remote-drained-file")],
        appState: null,
        files: { "remote-drained-file": remoteFile },
      },
    });

    const remoteVersion = LocalCanvasStorage.getSavedStateVersion(metadata.id);

    LocalCanvasStorage.queueSave({
      id: metadata.id,
      data: {
        elements: [createImageElement("stale-drained-file")],
        appState: null,
        files: {
          "stale-drained-file": createImageFile("stale-drained-file"),
        },
      },
    });

    const staleFlush = LocalCanvasStorage.flushSave();
    LocalCanvasStorage.discardPendingSave(metadata.id);
    await staleFlush;

    expect(LocalCanvasStorage.getSavedStateVersion(metadata.id)).toBe(
      remoteVersion,
    );
    await expect(LocalCanvasStorage.load(metadata.id)).resolves.toMatchObject({
      files: {
        "remote-drained-file": remoteFile,
      },
    });
  });

  test("deleting a canvas publishes a tombstone and prevents stale saves from recreating it", async () => {
    const metadata = await LocalCanvasStorage.create({
      name: "Deleted elsewhere",
      data: emptyCanvasData,
    });

    LocalCanvasStorage.queueSave({
      id: metadata.id,
      data: {
        elements: [createImageElement("stale-deleted-file")],
        appState: null,
        files: {
          "stale-deleted-file": createImageFile("stale-deleted-file"),
        },
      },
    });

    await LocalCanvasStorage.delete(metadata.id);

    const deletedVersion = JSON.parse(
      localStorage.getItem(getLocalCanvasDeletedVersionKey(metadata.id)) ||
        "null",
    );

    expect(typeof deletedVersion).toBe("number");
    expect(LocalCanvasStorage.isSavedStateDeleted(metadata.id)).toBe(true);

    await LocalCanvasStorage.flushSave();
    await expect(
      LocalCanvasStorage.save({
        id: metadata.id,
        data: {
          elements: [createImageElement("stale-direct-file")],
          appState: null,
          files: {
            "stale-direct-file": createImageFile("stale-direct-file"),
          },
        },
      }),
    ).resolves.toBeNull();

    await expect(LocalCanvasStorage.load(metadata.id)).resolves.toBeNull();
    await expect(LocalCanvasStorage.list()).resolves.toHaveLength(0);
  });

  test("a delayed deletion notification cannot hide a live database record", async () => {
    const metadata = await LocalCanvasStorage.create({
      name: "Racing delete",
      data: {
        elements: [createImageElement("racing-file")],
        appState: null,
        files: {
          "racing-file": createImageFile("racing-file"),
        },
      },
    });
    const savedVersion = LocalCanvasStorage.getSavedStateVersion(metadata.id);

    localStorage.setItem(
      getLocalCanvasDeletedVersionKey(metadata.id),
      JSON.stringify(savedVersion),
    );

    expect(LocalCanvasStorage.isSavedStateDeleted(metadata.id)).toBe(true);
    await expect(LocalCanvasStorage.load(metadata.id)).resolves.toHaveProperty(
      "files.racing-file",
    );
    await expect(LocalCanvasStorage.list()).resolves.toContainEqual(metadata);
  });

  test("local canvas metadata mutations publish a list version signal", async () => {
    const initialVersion = getLocalCanvasListVersion();

    const metadata = await LocalCanvasStorage.create({
      name: "List signal canvas",
      data: emptyCanvasData,
    });
    const createVersion = getLocalCanvasListVersion();
    expect(createVersion).toBeGreaterThan(initialVersion);

    await LocalCanvasStorage.rename(metadata.id, "Renamed");
    const renameVersion = getLocalCanvasListVersion();
    expect(renameVersion).toBeGreaterThan(createVersion);

    await LocalCanvasStorage.touch(metadata.id);
    const touchVersion = getLocalCanvasListVersion();
    expect(touchVersion).toBeGreaterThan(renameVersion);

    await LocalCanvasStorage.delete(metadata.id);
    expect(getLocalCanvasListVersion()).toBeGreaterThan(touchVersion);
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
