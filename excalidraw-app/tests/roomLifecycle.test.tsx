import { resolvablePromise, toBrandedType } from "@excalidraw/common";
import { syncInvalidIndices } from "@excalidraw/element";
import { API } from "@excalidraw/excalidraw/tests/helpers/api";
import { act, render, waitFor } from "@excalidraw/excalidraw/tests/test-utils";
import { vi } from "vitest";

import type { RemoteExcalidrawElement } from "@excalidraw/excalidraw/data/reconcile";

import ExcalidrawApp from "../App";
import * as roomStorage from "../data/firebase";
import * as recovery from "../collab/roomRecovery";
import { getSyncableElements } from "../data";

import type { Socket } from "socket.io-client";

const { h } = window;
vi.mock("../../excalidraw-app/data/firebase.ts", () => {
  const loadFromFirebase = async () => null;
  const saveToFirebase = () => {};
  const isSavedToFirebase = () => true;
  const loadFilesFromFirebase = async () => ({
    loadedFiles: [],
    erroredFiles: [],
  });
  const saveFilesToFirebase = async () => ({
    savedFiles: new Map(),
    erroredFiles: new Map(),
  });

  return {
    loadFromFirebase,
    saveToFirebase,
    isSavedToFirebase,
    loadFilesFromFirebase,
    saveFilesToFirebase,
  };
});

describe("room lifecycle", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });
  it.each([0, 30])(
    "keeps a room with an image placeholder open (size=%s)",
    async (size) => {
      await render(<ExcalidrawApp />);
      await waitFor(() => expect(h.state.isLoading).toBe(false));
      const collab = window.collab;
      const elements = syncInvalidIndices([
        API.createElement({
          type: "image",
          status: "pending",
          width: size,
          height: size,
        }),
      ]);
      vi.spyOn(collab, "getSceneElementsIncludingDeleted").mockReturnValue(
        elements,
      );
      vi.spyOn(collab, "isCollaborating").mockReturnValue(true);
      const save = vi.spyOn(roomStorage, "saveToFirebase");
      const socket = {
        close: () => {},
        off: () => {},
        connected: true,
      } as unknown as Socket;
      Object.assign(collab.portal, {
        socket,
        roomId: "room",
        roomKey: "key",
        socketInitialized: true,
      });
      try {
        expect(collab.getRoomSaveStatus()).toBe("synced");
        const event = new Event("beforeunload", { cancelable: true });
        window.dispatchEvent(event);
        expect(event.defaultPrevented).toBe(true);
        expect(await collab.stopCollaboration(false)).toBe(false);
        expect(collab.portal.socket).toBe(socket);
        expect(save).not.toHaveBeenCalled();
      } finally {
        collab.portal.socket = null;
      }
    },
  );
  it("keeps a late room save from applying its elements to a different room", async () => {
    await render(<ExcalidrawApp />);
    const collab = window.collab;
    const original = API.createElement({
      type: "rectangle",
      id: "original-room",
    });
    const second = API.createElement({ type: "diamond", id: "second-room" });
    const response = resolvablePromise<RemoteExcalidrawElement[]>();
    vi.spyOn(roomStorage, "saveToFirebase").mockReturnValueOnce(response);
    const collaborating = vi
      .spyOn(collab, "isCollaborating")
      .mockReturnValue(true);
    collab.portal.socket = {} as Socket;
    const pending = collab.saveCollabRoomToFirebase(
      getSyncableElements(syncInvalidIndices([original])),
    );
    collab.portal.socket = {} as Socket;
    API.updateScene({ elements: syncInvalidIndices([second]) });
    response.resolve(toBrandedType<RemoteExcalidrawElement[]>([original]));
    await pending;
    expect(h.elements.map((element) => element.id)).toEqual(["second-room"]);
    collaborating.mockRestore();
    collab.portal.socket = null;
  });

  it("keeps the room open when the final save fails", async () => {
    await render(<ExcalidrawApp />);
    const collab = window.collab;
    const socket = { close: () => {}, off: () => {} } as unknown as Socket;
    collab.portal.socket = socket;
    collab.portal.roomId = "room";
    collab.portal.roomKey = "test";
    collab.portal.socketInitialized = true;
    vi.spyOn(roomStorage, "saveToFirebase").mockRejectedValueOnce(
      new Error("offline"),
    );
    await collab.stopCollaboration(false);
    expect(collab.portal.socket).toBe(socket);
    collab.portal.socket = null;
  });

  it("does not publish a temporary empty scene while an existing room cannot load", async () => {
    await render(<ExcalidrawApp />);
    const collab = window.collab;
    collab.portal.socket = { off: () => {} } as unknown as Socket;
    vi.spyOn(roomStorage, "loadFromFirebase").mockRejectedValueOnce(
      new Error("offline"),
    );
    await act(async () => {
      // eslint-disable-next-line dot-notation -- drive the socket initialization callback
      await collab["initializeRoom"]({
        fetchScene: true,
        roomLinkData: { roomId: "room", roomKey: "test" },
      });
    });
    expect(collab.portal.socketInitialized).toBe(false);
    collab.portal.socket = null;
  });

  it("can leave an offline room after explicitly preserving the complete local scene", async () => {
    await render(<ExcalidrawApp />);
    await waitFor(() => expect(h.state.isLoading).toBe(false));
    const collab = window.collab;
    const [local] = syncInvalidIndices([
      API.createElement({ type: "diamond", id: "offline-work" }),
    ]);
    API.updateScene({ elements: [local] });
    collab.portal.socket = {
      close: () => {},
      off: () => {},
    } as unknown as Socket;
    collab.portal.roomId = "offline-room";
    collab.portal.roomKey = "key";
    collab.portal.socketInitialized = true;
    vi.spyOn(window, "confirm").mockReturnValue(true);
    vi.spyOn(roomStorage, "saveToFirebase").mockRejectedValueOnce(
      new Error("offline"),
    );
    const saved = vi
      .spyOn(recovery, "saveRoomRecovery")
      .mockResolvedValueOnce("private-copy");
    await act(async () => {
      await collab.stopCollaboration();
    });
    expect(saved.mock.calls[0]?.[2].elements.map((e) => e.id)).toEqual([
      "offline-work",
    ]);
    expect(collab.portal.roomId).toBeNull();
  });

  it("keeps the losing edit on screen when its recovery copy cannot be saved", async () => {
    await render(<ExcalidrawApp />);
    await waitFor(() => expect(h.state.isLoading).toBe(false));
    const collab = window.collab;
    const [local] = syncInvalidIndices([
      API.createElement({ type: "rectangle", id: "same-shape", x: 85 }),
    ]);
    const remote = { ...local, x: 24, versionNonce: local.versionNonce - 1 };
    API.updateScene({ elements: [local] });
    collab.portal.roomId = "room";
    collab.portal.roomKey = "key";
    collab.portal.socket = {} as Socket;
    vi.spyOn(recovery, "saveRoomRecovery").mockRejectedValueOnce(
      new Error("storage full"),
    );
    await act(async () => {
      vi.spyOn(collab, "isCollaborating").mockReturnValue(true);
      vi.spyOn(roomStorage, "saveToFirebase").mockResolvedValueOnce(
        toBrandedType<RemoteExcalidrawElement[]>([remote]),
      );
      await collab.saveCollabRoomToFirebase(getSyncableElements([local]));
    });
    expect(h.elements[0].x).toBe(85);
    expect(collab.state.errorMessage).toContain("storage full");
    collab.portal.socket = null;
  });

  it.each([false, true])(
    "applies a later edit to confirmed work without a conflict alert (deleted=%s)",
    async (isDeleted) => {
      await render(<ExcalidrawApp />);
      await waitFor(() => expect(h.state.isLoading).toBe(false));
      const collab = window.collab;
      const [local] = syncInvalidIndices([
        API.createElement({ type: "rectangle", id: "confirmed", x: 25 }),
      ]);
      API.updateScene({ elements: [local] });
      collab.portal.roomId = "room";
      collab.portal.roomKey = "key";
      collab.portal.socket = {} as Socket;
      vi.spyOn(collab, "isCollaborating").mockReturnValue(true);
      vi.spyOn(recovery, "saveRoomRecovery").mockResolvedValue("private");
      const save = vi.spyOn(roomStorage, "saveToFirebase");
      save.mockResolvedValueOnce(
        toBrandedType<RemoteExcalidrawElement[]>([local]),
      );
      await act(async () => {
        await collab.saveCollabRoomToFirebase(getSyncableElements([local]));
      });
      const next = {
        ...local,
        version: local.version + 1,
        versionNonce: local.versionNonce + 1,
        x: 50,
        isDeleted,
      };
      save.mockResolvedValueOnce(
        toBrandedType<RemoteExcalidrawElement[]>([next]),
      );
      await act(async () => {
        await collab.saveCollabRoomToFirebase(getSyncableElements([local]));
      });
      expect(h.elements[0]).toMatchObject({ x: 50, isDeleted });
      expect(collab.state.errorMessage).toBeNull();
      collab.portal.socket = null;
    },
  );
});
