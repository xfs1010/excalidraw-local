import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { getDefaultAppState } from "@excalidraw/excalidraw/appState";

import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";

import { STORAGE_KEYS } from "../app_constants";
import { LocalCanvases } from "../components/LocalCanvases";
import { LocalCanvasStorage } from "../data/localCanvasStorage";

const createExcalidrawAPI = () =>
  ({
    addFiles: vi.fn(),
    getAppState: vi.fn(() => getDefaultAppState()),
    getFiles: vi.fn(() => ({})),
    getSceneElementsIncludingDeleted: vi.fn(() => []),
    history: {
      clear: vi.fn(),
    },
    resetScene: vi.fn(),
    setToast: vi.fn(),
    updateScene: vi.fn(),
  } as unknown as ExcalidrawImperativeAPI);

const renderLocalCanvases = () =>
  render(
    <div className="excalidraw">
      <LocalCanvases
        excalidrawAPI={createExcalidrawAPI()}
        isCollaborating={false}
      />
    </div>,
  );

const clearCanvases = async () => {
  localStorage.clear();
  for (const canvas of await LocalCanvasStorage.list()) {
    await LocalCanvasStorage.delete(canvas.id);
  }
  localStorage.clear();
  localStorage.setItem(STORAGE_KEYS.LOCAL_STORAGE_CANVAS_MIGRATED, "true");
};

describe("LocalCanvases", () => {
  beforeEach(async () => {
    await clearCanvases();
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  test("renders local canvas controls in Chinese", () => {
    renderLocalCanvases();

    expect(screen.getByRole("button", { name: "新建" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "保存" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "另存为" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "New" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
  });

  test("opening the sidebar and saving keeps this tab's canvas selected", async () => {
    const other = await LocalCanvasStorage.create({ name: "Other tab" });
    const current = await LocalCanvasStorage.create({ name: "This tab" });
    localStorage.setItem(STORAGE_KEYS.LOCAL_STORAGE_ACTIVE_CANVAS, other.id);
    const save = vi.spyOn(LocalCanvasStorage, "saveIfSynced");
    renderLocalCanvases();

    const selected = await screen.findByTitle("This tab");
    expect(selected.closest("[data-active]")).toHaveAttribute(
      "data-active",
      "true",
    );
    fireEvent.click(screen.getByTitle("保存当前画布"));
    await waitFor(() =>
      expect(save).toHaveBeenCalledWith(
        expect.objectContaining({ id: current.id }),
      ),
    );
  });

  test("opens an Excalidraw-styled create dialog instead of a browser prompt", () => {
    const promptSpy = vi.spyOn(window, "prompt");

    renderLocalCanvases();
    fireEvent.click(screen.getByRole("button", { name: "新建" }));

    expect(promptSpy).not.toHaveBeenCalled();
    expect(
      screen.getByRole("dialog", { name: "新建本地画布" }),
    ).toBeInTheDocument();
    expect(screen.getByLabelText("画布名称")).toHaveValue("未命名画布");
    expect(screen.getByRole("button", { name: "取消" })).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "新建画布" }),
    ).toBeInTheDocument();
  });

  test("custom create dialog closes on Escape and traps keyboard focus", () => {
    renderLocalCanvases();
    fireEvent.click(screen.getByRole("button", { name: "新建" }));

    const dialog = screen.getByRole("dialog", { name: "新建本地画布" });
    const nameInput = screen.getByLabelText("画布名称");
    const submitButton = screen.getByRole("button", { name: "新建画布" });

    nameInput.focus();
    fireEvent.keyDown(dialog, { key: "Tab", shiftKey: true });
    expect(submitButton).toHaveFocus();

    fireEvent.keyDown(dialog, { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "新建本地画布" })).toBeNull();
  });

  test("custom create dialog does not close on backdrop clicks", () => {
    renderLocalCanvases();
    fireEvent.click(screen.getByRole("button", { name: "新建" }));

    const dialog = screen.getByRole("dialog", { name: "新建本地画布" });
    const backdrop = dialog.querySelector(".local-canvases-dialog__backdrop");

    expect(backdrop).not.toBeNull();
    fireEvent.click(backdrop as Element);

    expect(
      screen.getByRole("dialog", { name: "新建本地画布" }),
    ).toBeInTheDocument();

    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "新建本地画布" })).toBeNull();
  });
});
