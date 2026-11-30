import { webcrypto } from "node:crypto";

import { fireEvent, screen } from "@testing-library/react";
import { resolvablePromise, toBrandedType } from "@excalidraw/common";
import { generateEncryptionKey } from "@excalidraw/excalidraw/data/encryption";
import { syncInvalidIndices } from "@excalidraw/element";
import { API } from "@excalidraw/excalidraw/tests/helpers/api";
import { UI } from "@excalidraw/excalidraw/tests/helpers/ui";
import { act, render, waitFor } from "@excalidraw/excalidraw/tests/test-utils";
import { vi } from "vitest";

import type { RemoteExcalidrawElement } from "@excalidraw/excalidraw/data/reconcile";

import ExcalidrawApp from "../App";
import * as roomStorage from "../data/firebase";
import * as recovery from "../collab/roomRecovery";
import { getSyncableElements } from "../data";

import type { Socket } from "socket.io-client";

const { h } = window;
vi.mock("socket.io-client", () => ({
  default: () => ({
    close: vi.fn(),
    on: vi.fn(),
    once: vi.fn(),
    off: vi.fn(),
    emit: vi.fn(),
  }),
}));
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
    vi.unstubAllGlobals();
  });
  it("saves a host's edits when they exit before the first socket handshake", async () => {
    vi.stubGlobal("crypto", webcrypto);
    vi.spyOn(window, "confirm").mockReturnValue(true);
    const save = vi.spyOn(roomStorage, "saveToFirebase");
    await render(<ExcalidrawApp />);
    await waitFor(() => expect(h.state.isLoading).toBe(false));
    const openDialog = () =>
      fireEvent.click(
        document.querySelector(
          'button[title*="实时协作"], button[title*="collaboration" i]',
        )!,
      );
    openDialog();
    fireEvent.click(
      await screen.findByRole("button", { name: /开始会话|Start session/i }),
    );
    const exit = { name: /结束会话|Stop session/i };
    await screen.findByRole("button", exit);
    const collab = window.collab;
    expect(collab.portal.socketInitialized).toBe(false);
    fireEvent.click(document.querySelector(".Modal__background")!);
    const addedId = UI.createElement("rectangle", { x: 400, y: 250 }).id;
    openDialog();
    fireEvent.click(await screen.findByRole("button", exit));
    await waitFor(() => expect(collab.portal.socket).toBeNull());
    expect(save.mock.calls.at(-1)?.[1].map((e) => e.id)).toContain(addedId);
  });

  it("preserves an in-place edit made while its prior version is being encrypted", async () => {
    vi.stubGlobal("crypto", webcrypto);
    await render(<ExcalidrawApp />);
    await waitFor(() => expect(h.state.isLoading).toBe(false));
    const collab = window.collab;
    API.updateScene({
      elements: syncInvalidIndices([
        API.createElement({ type: "rectangle", id: "losing-shape", x: 25 }),
      ]),
    });
    const roomId = "in-place-edit";
    const roomKey = await generateEncryptionKey();
    Object.assign(collab.portal, { socket: {}, roomId, roomKey });
    try {
      await act(async () => {
        const [current] = collab.getSceneElementsIncludingDeleted();
        const remote = {
          ...current,
          x: 80,
          version: current.version + 10,
          versionNonce: current.versionNonce + 1,
        };
        // eslint-disable-next-line dot-notation -- deliver a socket scene before its first await
        const receiving = collab["receiveRoomScene"](
          toBrandedType<readonly RemoteExcalidrawElement[]>([remote]),
        );
        API.updateElement(current, { x: 55 });
        await receiving;
      });
      expect(collab.getSceneElementsIncludingDeleted()[0].x).toBe(80);
      const copies = await recovery.listRoomRecovery(roomId);
      const scenes = await Promise.all(
        copies.map(({ id }) => recovery.loadRoomRecovery(roomId, roomKey, id)),
      );
      expect(scenes.map((scene) => scene.elements[0].x).sort()).toEqual([
        25, 55,
      ]);
    } finally {
      collab.portal.socket = null;
    }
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
    vi.spyOn(collab, "isCollaborating").mockReturnValue(true);
    vi.spyOn(roomStorage, "isSavedToFirebase").mockReturnValue(false);
    const save = vi.spyOn(roomStorage, "saveToFirebase");
    Object.assign(collab.portal.socket!, { close: vi.fn() });
    const unload = new Event("beforeunload", { cancelable: true });
    await act(async () => {
      window.dispatchEvent(unload);
      expect(unload.defaultPrevented).toBe(false);
      expect(await collab.stopCollaboration(false)).toBe(true);
    });
    expect(save).not.toHaveBeenCalled();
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
