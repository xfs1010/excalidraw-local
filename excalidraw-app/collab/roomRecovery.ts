import {
  decryptData,
  encryptData,
} from "@excalidraw/excalidraw/data/encryption";
import { serializeAsJSON } from "@excalidraw/excalidraw/data/json";
import { createStore, get, keys, update } from "idb-keyval";

import type { ExcalidrawElement } from "@excalidraw/element/types";
import type { AppState, BinaryFiles } from "@excalidraw/excalidraw/types";
import type { ExportedDataState } from "@excalidraw/excalidraw/data/types";

const recovery = createStore("excalidraw-room-recovery", "copies");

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
  await update<EncryptedCopy>(
    [roomId, id],
    (existing) => existing ?? { created: Date.now(), ...encrypted },
    recovery,
  );
  return id;
};

export const listRoomRecovery = async (roomId: string) => {
  const matches = (await keys(recovery)).filter(
    (key): key is [string, string] =>
      Array.isArray(key) && key[0] === roomId && typeof key[1] === "string",
  );
  return Promise.all(
    matches.map(async (key) => {
      const copy = await get<EncryptedCopy>(key, recovery);
      return { id: key[1], created: copy!.created };
    }),
  ).then((copies) => copies.sort((a, b) => b.created - a.created));
};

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
