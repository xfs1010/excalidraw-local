import { fireEvent, screen } from "@testing-library/react";
import { resolvablePromise } from "@excalidraw/common";
import { actionSaveFileToDisk } from "@excalidraw/excalidraw/actions/actionExport";
import * as overwrite from "@excalidraw/excalidraw/components/OverwriteConfirm/OverwriteConfirmState";
import * as sceneJSON from "@excalidraw/excalidraw/data/json";
import { API } from "@excalidraw/excalidraw/tests/helpers/api";
import { act, render, waitFor } from "@excalidraw/excalidraw/tests/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { BinaryFileData } from "@excalidraw/excalidraw/types";
import type { FileId } from "@excalidraw/element/types";

import ExcalidrawApp from "../App";
import * as data from "../data";
import * as backend from "../data/firebase";
import { LocalCanvasStorage } from "../data/localCanvasStorage";

vi.mock("../data/firebase", () => ({ loadFilesFromFirebase: vi.fn() }));

const { h } = window;

const attemptsToLeave = () => {
  const event = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
};

const navigateToHash = (hash: string) => {
  const oldURL = window.location.href;
  act(() => {
    window.history.pushState({}, "", window.location.pathname + hash);
    window.dispatchEvent(
      new HashChangeEvent("hashchange", {
        oldURL,
        newURL: window.location.href,
      }),
    );
  });
};

type DownloadedFiles = Awaited<
  ReturnType<typeof backend.loadFilesFromFirebase>
>;

describe("local scene lifecycle", () => {
  afterEach(() => {
    window.history.replaceState({}, "", "/");
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("warns before closing while an anonymous edit is being written", async () => {
    await render(<ExcalidrawApp />);
    await waitFor(() => expect(h.state.isLoading).toBe(false));
    const writing = LocalCanvasStorage.saveAnonymous({
      elements: [API.createElement({ type: "rectangle", id: "pending" })],
    });
    const warned = attemptsToLeave();
    await writing;
    expect(warned).toBe(true);
    expect(attemptsToLeave()).toBe(false);
  });

  it("keeps warning before closing after an anonymous write failed, until a successful retry", async () => {
    await render(<ExcalidrawApp />);
    await waitFor(() => expect(h.state.isLoading).toBe(false));
    const scene = {
      elements: [API.createElement({ type: "ellipse", id: "unsaved" })],
    };
    const put = vi
      .spyOn(IDBObjectStore.prototype, "put")
      .mockImplementationOnce(() => {
        throw new DOMException("full", "QuotaExceededError");
      });
    await act(async () => {
      await expect(LocalCanvasStorage.saveAnonymous(scene)).rejects.toThrow();
    });
    put.mockRestore();
    const warned = attemptsToLeave();
    await LocalCanvasStorage.saveAnonymous(scene);
    expect(warned).toBe(true);
    expect(attemptsToLeave()).toBe(false);
  });

  it("returns to the failed anonymous drawing before waiting for an external share download", async () => {
    LocalCanvasStorage.detachActiveSession();
    const saved = API.createElement({
      type: "rectangle",
      id: "already-saved-box",
    });
    const latest = API.createElement({
      type: "ellipse",
      id: "last-unsaved-ellipse",
    });
    vi.spyOn(overwrite, "openConfirmModal").mockResolvedValue(true);
    const response =
      resolvablePromise<Awaited<ReturnType<typeof data.importFromBackend>>>();
    vi.spyOn(data, "importFromBackend").mockReturnValue(response);
    await render(<ExcalidrawApp />);
    API.updateScene({ elements: [saved] });
    await LocalCanvasStorage.saveAnonymous({
      elements: [saved],
      appState: h.state,
    });
    const write = IDBObjectStore.prototype.put;
    const rejected = vi
      .spyOn(IDBObjectStore.prototype, "put")
      .mockImplementation(function (this: IDBObjectStore, ...args) {
        // The last complete scene still fits; only the larger drawing fails.
        if (this.name === "scenes" && args[0].elements.length > 1) {
          throw new DOMException("quota exhausted", "QuotaExceededError");
        }
        return write.apply(this, args);
      });
    try {
      API.updateScene({ elements: [saved, latest] });
      await act(async () => {
        await expect(
          LocalCanvasStorage.saveAnonymous({
            elements: [saved, latest],
            appState: h.state,
          }),
        ).rejects.toThrow("quota exhausted");
      });
      const originalURL = window.location.href;
      navigateToHash("#json=unavailable,test-key");
      await waitFor(() => expect(window.location.href).toBe(originalURL));
      expect(LocalCanvasStorage.isExternalScene()).toBe(false);
      expect(h.elements.map((element) => element.id)).toEqual([
        saved.id,
        latest.id,
      ]);
    } finally {
      rejected.mockRestore();
      await act(async () => {
        response.resolve({});
        await response;
      });
    }
    await LocalCanvasStorage.saveAnonymous({
      elements: h.elements,
      appState: h.state,
    });
    expect(
      (await LocalCanvasStorage.loadAnonymous()).elements?.map(
        (element) => element.id,
      ),
    ).toEqual([saved.id, latest.id]);
  });

  it("awaits the new share's own download when two shares use the same image identifier", async () => {
    const first = API.createElement({
      type: "image",
      id: "first-share",
      fileId: "common-file",
    });
    const second = API.createElement({
      type: "image",
      id: "second-share",
      fileId: "common-file",
    });
    const fileId = second.fileId!;
    const late = resolvablePromise<DownloadedFiles>();
    const current = resolvablePromise<DownloadedFiles>();
    vi.spyOn(data, "importFromBackend")
      .mockResolvedValueOnce({ elements: [first] })
      .mockResolvedValueOnce({ elements: [second] });
    const load = vi
      .spyOn(backend, "loadFilesFromFirebase")
      .mockReturnValueOnce(late)
      .mockReturnValueOnce(current);
    await LocalCanvasStorage.create({ name: "Empty drawing" });
    await render(<ExcalidrawApp />);
    navigateToHash("#json=first,test-key");
    await waitFor(() => expect(load).toHaveBeenCalledTimes(1));
    navigateToHash("#json=second,test-key");
    await waitFor(() => expect(load).toHaveBeenCalledTimes(2));
    await waitFor(() =>
      expect(h.elements.map((el) => el.id)).toEqual([second.id]),
    );
    const exported = vi.fn();
    const save = vi
      .spyOn(sceneJSON, "saveAsJSON")
      .mockImplementation(async ({ data }) => {
        const snapshot = await data;
        exported(snapshot.files[fileId]?.dataURL);
        return { fileHandle: null };
      });
    API.executeAction(actionSaveFileToDisk);
    await waitFor(() => expect(save).toHaveBeenCalled());
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    await act(async () => {
      late.resolve({
        loadedFiles: [],
        erroredFiles: new Map([[fileId, true]]),
      });
      await late;
      // The export action delays completion to display its progress. Let that
      // delay elapse before making the second share's bytes available.
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(exported).not.toHaveBeenCalled();
    vi.useRealTimers();
    const file: BinaryFileData = {
      id: fileId,
      created: 1,
      mimeType: "image/png",
      dataURL:
        "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=" as BinaryFileData["dataURL"],
    };
    await act(async () => {
      current.resolve({ loadedFiles: [file], erroredFiles: new Map() });
      await current;
    });
    await waitFor(() => expect(exported).toHaveBeenCalledWith(file.dataURL));
    navigateToHash("");
    await waitFor(() =>
      expect(LocalCanvasStorage.isExternalScene()).toBe(false),
    );
  });

  it("exports the current local drawing when a previous share's image download finishes late", async () => {
    const image = API.createElement({
      type: "image",
      id: "share-image",
      fileId: "share-file",
    });
    const fileId = image.fileId as FileId;
    const download = resolvablePromise<DownloadedFiles>();
    vi.spyOn(data, "importFromBackend").mockResolvedValue({
      elements: [image],
    });
    vi.spyOn(backend, "loadFilesFromFirebase").mockReturnValue(download);
    const box = API.createElement({
      type: "rectangle",
      id: "export-this-rectangle",
    });
    await LocalCanvasStorage.create({
      name: "Current drawing",
      data: { elements: [box] },
    });
    await render(<ExcalidrawApp />);
    await waitFor(() =>
      expect(h.elements.map((element) => element.id)).toEqual([box.id]),
    );
    navigateToHash("#json=shared,test-key");
    fireEvent.click(
      await screen.findByRole("button", {
        name: /Replace my content|替换我的内容/,
      }),
    );
    await waitFor(() =>
      expect(h.elements.map((element) => element.id)).toEqual([image.id]),
    );
    await waitFor(() =>
      expect(backend.loadFilesFromFirebase).toHaveBeenCalled(),
    );
    navigateToHash("");
    await waitFor(() =>
      expect(h.elements.map((element) => element.id)).toEqual([box.id]),
    );
    await act(async () => {
      download.resolve({
        loadedFiles: [],
        erroredFiles: new Map([[fileId, true]]),
      });
      await download;
    });
    const exported = vi.fn();
    vi.spyOn(sceneJSON, "saveAsJSON").mockImplementation(async ({ data }) => {
      const snapshot = await data;
      exported(snapshot.elements.map((element) => element.id));
      return { fileHandle: null };
    });
    API.executeAction(actionSaveFileToDisk);
    await waitFor(() => expect(exported).toHaveBeenCalledWith([box.id]));
  });
});
