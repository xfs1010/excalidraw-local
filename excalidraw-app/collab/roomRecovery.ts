import {
  decryptData,
  encryptData,
} from "@excalidraw/excalidraw/data/encryption";
import { serializeAsJSON } from "@excalidraw/excalidraw/data/json";
import { get, promisifyRequest } from "idb-keyval";

import type { ExcalidrawElement } from "@excalidraw/element/types";
import type { AppState, BinaryFiles } from "@excalidraw/excalidraw/types";
import type { ExportedDataState } from "@excalidraw/excalidraw/data/types";

import type { UseStore } from "idb-keyval";

let opening: Promise<IDBDatabase> | undefined;

const openRecovery = () => {
  if (!opening) {
    opening = new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open("excalidraw-room-recovery", 2);
      request.onupgradeneeded = () => {
        const db = request.result;
        const copies = db.objectStoreNames.contains("copies")
          ? request.transaction!.objectStore("copies")
          : db.createObjectStore("copies");
        copies.createIndex("created", "created");
      };
      request.onblocked = () =>
        reject(new Error("请关闭或刷新旧版画布窗口，再重试打开恢复稿。"));
      request.onerror = () => {
        opening = undefined;
        reject(request.error);
      };
      request.onsuccess = () => {
        const db = request.result;
        db.onversionchange = () => {
          opening = undefined;
          db.close();
        };
        // A previously blocked request can finish once the old window closes.
        opening = Promise.resolve(db);
        resolve(db);
      };
    });
  }
  return opening;
};

const recovery: UseStore = async (mode, operation) => {
  const db = await openRecovery();
  return operation(db.transaction("copies", mode).objectStore("copies"));
};

type EncryptedCopy = {
  created: number;
  iv: Uint8Array<ArrayBuffer>;
  encryptedBuffer: ArrayBuffer;
};

export const saveRoomRecovery = async (
  roomId: string,
  roomKey: string,
  data: {
    elements: readonly ExcalidrawElement[];
    appState: Partial<AppState>;
    files: BinaryFiles;
  },
  conflicts: readonly ExcalidrawElement[],
) => {
  for (const element of data.elements) {
    if (
      !element.isDeleted &&
      element.type === "image" &&
      (!element.fileId || !data.files[element.fileId]?.dataURL)
    ) {
      throw new Error("恢复稿仍有图片尚未载入，请重试或保持当前画布打开。");
    }
  }
  const id = JSON.stringify(
    conflicts
      .map(({ id, version, versionNonce }) => [id, version, versionNonce])
      .sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
  );
  const serialized = serializeAsJSON(
    data.elements,
    data.appState,
    data.files,
    "local",
  );
  const encrypted = await encryptData(roomKey, serialized);
  await recovery("readwrite", async (copies) => {
    const key = [roomId, id];
    const existing = await promisifyRequest<IDBValidKey | undefined>(
      copies.getKey(key),
    );
    if (existing === undefined) {
      copies.add({ created: Date.now(), ...encrypted }, key);
    }
    await promisifyRequest(copies.transaction);
  });
  return id;
};

export const listRoomRecovery = (roomId: string) =>
  recovery("readonly", async (copies) => {
    const result: { id: string; created: number }[] = [];
    const request = copies.index("created").openKeyCursor(null, "prev");
    request.onsuccess = () => {
      const cursor = request.result;
      if (cursor) {
        const key = cursor.primaryKey;
        if (Array.isArray(key) && key[0] === roomId) {
          result.push({ id: String(key[1]), created: Number(cursor.key) });
        }
        cursor.continue();
      }
    };
    await promisifyRequest(copies.transaction);
    return result;
  });

export const loadRoomRecovery = async (
  roomId: string,
  roomKey: string,
  id: string,
): Promise<ExportedDataState> => {
  const copy = await get<EncryptedCopy>([roomId, id], recovery);
  if (!copy) {
    throw new Error("当前房间中找不到这份恢复稿。");
  }
  return JSON.parse(
    new TextDecoder().decode(
      await decryptData(copy.iv, copy.encryptedBuffer, roomKey),
    ),
  );
};
