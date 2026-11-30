import { webcrypto } from "node:crypto";

import {
  encryptData,
  generateEncryptionKey,
} from "@excalidraw/excalidraw/data/encryption";
import { promisifyRequest } from "idb-keyval";
import { API } from "@excalidraw/excalidraw/tests/helpers/api";
import { vi } from "vitest";

import type { BinaryFiles } from "@excalidraw/excalidraw/types";

import {
  listRoomRecovery,
  loadRoomRecovery,
  saveRoomRecovery,
} from "../collab/roomRecovery";

describe("private room recovery", () => {
  it("lists older encrypted copies without reading their payloads", async () => {
    vi.stubGlobal("crypto", webcrypto);
    try {
      const roomKey = await generateEncryptionKey();
      const original = { elements: [{ id: "old-shape" }] };
      const encrypted = await encryptData(roomKey, JSON.stringify(original));
      const opening = indexedDB.open("excalidraw-room-recovery");
      opening.onupgradeneeded = () =>
        opening.result.createObjectStore("copies");
      const db = await promisifyRequest<IDBDatabase>(opening);
      try {
        const tx = db.transaction("copies", "readwrite");
        const store = tx.objectStore("copies");
        store.put({ created: 15, ...encrypted }, ["legacy-room", "first"]);
        store.put({ created: 30, ...encrypted }, ["legacy-room", "second"]);
        store.put({ created: 20, ...encrypted }, ["other-room", "third"]);
        await promisifyRequest(tx);
      } finally {
        db.close();
      }
      const read = vi.spyOn(IDBObjectStore.prototype, "get");
      const readAll = vi.spyOn(IDBObjectStore.prototype, "getAll");
      const cursor = vi.spyOn(IDBObjectStore.prototype, "openCursor");
      expect(await listRoomRecovery("legacy-room")).toEqual([
        { id: "second", created: 30 },
        { id: "first", created: 15 },
      ]);
      expect(read).not.toHaveBeenCalled();
      expect(readAll).not.toHaveBeenCalled();
      expect(cursor).not.toHaveBeenCalled();
      expect(await loadRoomRecovery("legacy-room", roomKey, "first")).toEqual(
        original,
      );
    } finally {
      vi.restoreAllMocks();
      vi.unstubAllGlobals();
    }
  });
  it.each([undefined, "image-bytes"])(
    "rejects an incomplete image placeholder (%s)",
    async (fileId) => {
      vi.stubGlobal("crypto", webcrypto);
      try {
        const roomKey = await generateEncryptionKey();
        const image = API.createElement({
          type: "image",
          fileId,
          status: "pending",
        });
        const files = (
          fileId ? { [fileId]: { id: fileId, dataURL: "" } } : {}
        ) as BinaryFiles;
        const snapshot = { elements: [image], appState: {}, files };
        await expect(
          saveRoomRecovery("incomplete-image", roomKey, snapshot, [image]),
        ).rejects.toThrow("图片尚未载入");
      } finally {
        vi.unstubAllGlobals();
      }
    },
  );
  it("can reopen a losing edit only with its room key and does not duplicate a repeated update", async () => {
    vi.stubGlobal("crypto", webcrypto);
    try {
      const roomKey = await generateEncryptionKey();
      const local = API.createElement({
        type: "rectangle",
        id: "my-edit",
        x: 33,
      });
      const snapshot = { elements: [local], appState: {}, files: {} };
      await saveRoomRecovery("room-one", roomKey, snapshot, [local]);
      await saveRoomRecovery("room-one", roomKey, snapshot, [local]);
      const copies = await listRoomRecovery("room-one");
      expect(copies).toHaveLength(1);
      expect(await listRoomRecovery("room-two")).toHaveLength(0);
      const reopened = await loadRoomRecovery(
        "room-one",
        roomKey,
        copies[0].id,
      );
      expect(reopened.elements).toEqual([local]);
      await expect(
        loadRoomRecovery(
          "room-one",
          await generateEncryptionKey(),
          copies[0].id,
        ),
      ).rejects.toThrow();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
