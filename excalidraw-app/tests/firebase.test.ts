import { webcrypto } from "node:crypto";

import { vi } from "vitest";
import { API } from "@excalidraw/excalidraw/tests/helpers/api";
import * as encryption from "@excalidraw/excalidraw/data/encryption";

import { getDefaultAppState } from "@excalidraw/excalidraw/appState";

import { syncInvalidIndices } from "@excalidraw/element";

import type { FileId } from "@excalidraw/element/types";

import {
  isSavedToFirebase,
  loadFromFirebase,
  saveToFirebase,
  saveFilesToFirebase,
} from "../data/firebase";
import { getSyncableElements } from "../data";

import * as remoteStorage from "../data/remoteStorage";

import type Portal from "../collab/Portal";

vi.mock("../data/firebaseSDK", () => {
  throw new TypeError(
    "Failed to fetch dynamically imported module: http://localhost/assets/firebaseSDK.js",
  );
});

describe("room persistence acknowledgement", () => {
  afterEach(() => vi.restoreAllMocks());

  it("distinguishes concurrent versions with the same version sum", async () => {
    const portal = { socket: {}, roomId: "room", roomKey: "key" } as Portal;
    const confirmed = API.createElement({ type: "rectangle", id: "shape" });
    vi.spyOn(remoteStorage, "isLocalStorageBackendEnabled").mockReturnValue(
      true,
    );
    vi.spyOn(remoteStorage, "loadLocalRoomScene").mockResolvedValue({
      revision: "first",
      storedScene: { sceneVersion: confirmed.version, iv: [], ciphertext: [] },
    });
    vi.spyOn(encryption, "decryptData").mockResolvedValue(
      new TextEncoder().encode(JSON.stringify([confirmed])).buffer,
    );

    const loaded = await loadFromFirebase("room", "key", portal.socket);
    const [stored] = loaded!;
    const competing = {
      ...stored,
      x: stored.x + 12,
      versionNonce: stored.versionNonce + 1,
    };
    expect(isSavedToFirebase(portal, loaded!)).toBe(true);
    expect(isSavedToFirebase(portal, [competing])).toBe(false);
  });

  it.each([409, 412])(
    "reopens and merges the committed revision after a %s conflict",
    async (status) => {
      vi.stubGlobal("crypto", webcrypto);
      try {
        const roomKey = await encryption.generateEncryptionKey();
        const portal = { socket: {}, roomId: "room", roomKey } as Portal;
        const own = getSyncableElements(
          syncInvalidIndices([
            API.createElement({ type: "diamond", id: "mine" }),
          ]),
        );
        const peer = getSyncableElements(
          syncInvalidIndices([
            API.createElement({ type: "rectangle", id: "theirs" }),
          ]),
        );
        const { encryptedBuffer, iv } = await encryption.encryptData(
          roomKey,
          JSON.stringify(peer),
        );
        vi.spyOn(remoteStorage, "isLocalStorageBackendEnabled").mockReturnValue(
          true,
        );
        const recent = {
          revision: "peer",
          storedScene: {
            sceneVersion: peer[0].version,
            iv: Array.from(iv),
            ciphertext: Array.from(new Uint8Array(encryptedBuffer)),
          },
        };
        const read = vi
          .spyOn(remoteStorage, "loadLocalRoomScene")
          .mockResolvedValueOnce(null)
          .mockResolvedValue(recent);
        const write = vi
          .spyOn(remoteStorage, "saveLocalRoomScene")
          .mockRejectedValueOnce(
            new remoteStorage.LocalRoomConflictError("race", status),
          )
          .mockResolvedValue("merged");
        await saveToFirebase(
          portal,
          own,
          getDefaultAppState() as Parameters<typeof saveToFirebase>[2],
        );
        const [, saved, baseRevision] = write.mock.calls[1];
        expect(baseRevision).toBe("peer");
        read.mockResolvedValue({ revision: "merged", storedScene: saved });
        const reloaded = await loadFromFirebase("room", roomKey, null);
        expect(reloaded?.map((e) => e.id).sort()).toEqual(["mine", "theirs"]);
      } finally {
        vi.unstubAllGlobals();
      }
    },
  );
});

describe("saveFilesToFirebase", () => {
  it("should reject when the Firebase SDK fails to load", async () => {
    await expect(
      saveFilesToFirebase({
        prefix: "/files/shareLinks/id",
        files: [{ id: "file" as FileId, buffer: new Uint8Array([1]) }],
      }),
    ).rejects.toThrow();
  });
});
