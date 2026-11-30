import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { getDefaultAppState } from "@excalidraw/excalidraw/appState";
import * as sceneJSON from "@excalidraw/excalidraw/data/json";

import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";

import { STORAGE_KEYS } from "../app_constants";
import { LocalCanvases } from "../components/LocalCanvases";
import {
  canvasTransaction,
  directory,
  scenes,
} from "../data/localCanvasDatabase";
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

const renderLocalCanvases = (
  api = createExcalidrawAPI(),
  isCollaborating = false,
  onLocalCopySaved?: () => Promise<boolean>,
) =>
  render(
    <div className="excalidraw">
      <LocalCanvases
        excalidrawAPI={api}
        isCollaborating={isCollaborating}
        onLocalCopySaved={onLocalCopySaved}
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
    const api = createExcalidrawAPI();
    const appState = api.getAppState();
    vi.mocked(api.getAppState).mockImplementation(() => ({
      ...appState,
      viewBackgroundColor: "#abcdef",
    }));
    renderLocalCanvases(api);

    const selected = await screen.findByTitle("This tab");
    expect(selected.closest("[data-active]")).toHaveAttribute(
      "data-active",
      "true",
    );
    fireEvent.click(screen.getByTitle("保存当前画布"));
    await waitFor(async () =>
      expect(
        (
          await LocalCanvasStorage.load(current.id)
        )?.appState?.viewBackgroundColor,
      ).toBe("#abcdef"),
    );
    expect(
      (await LocalCanvasStorage.load(other.id))?.appState?.viewBackgroundColor,
    ).not.toBe("#abcdef");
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

  test("cancelling by clicking the backdrop preserves the original name", async () => {
    const original = await LocalCanvasStorage.create({ name: "原件" });
    renderLocalCanvases();
    const trigger = within(
      (await screen.findByTitle("原件")).parentElement!,
    ).getByTitle("重命名");
    trigger.focus();
    fireEvent.click(trigger);

    const dialog = screen.getByRole("dialog", { name: "重命名本地画布" });
    fireEvent.change(screen.getByLabelText("画布名称"), {
      target: { value: "未确认" },
    });
    const backdrop = dialog.querySelector(".local-canvases-dialog__backdrop");

    expect(backdrop).not.toBeNull();
    fireEvent.click(backdrop as Element);

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(
      (await LocalCanvasStorage.list()).find(({ id }) => id === original.id)
        ?.name,
    ).toBe("原件");
    await waitFor(() => expect(trigger).toHaveFocus());
  });

  test("filters by title without switching the selected canvas", async () => {
    await LocalCanvasStorage.create({ name: "Map Alpha" });
    await LocalCanvasStorage.create({ name: "第二张" });
    renderLocalCanvases();
    await screen.findByTitle("第二张");
    const input = screen.getByRole("searchbox", { name: "搜索画布" });
    fireEvent.change(input, { target: { value: "  ALPHA " } });
    expect(screen.queryByTitle("第二张")).toBeNull();
    expect(screen.getByTitle("Map Alpha")).toBeVisible();
    fireEvent.change(input, { target: { value: "无匹配" } });
    expect(screen.getByText("没有匹配的画布。")).toBeVisible();
    fireEvent.change(input, { target: { value: "" } });
    expect(screen.getByTitle("第二张")).toHaveAttribute("aria-current", "true");
  });

  test("arrow keys move focus without opening a different drawing", async () => {
    await LocalCanvasStorage.create({ name: "Earlier" });
    const selected = await LocalCanvasStorage.create({ name: "Selected" });
    renderLocalCanvases();
    const button = await screen.findByTitle("Selected");
    button.focus();
    const earlier = screen.getByTitle("Earlier");
    const forward = Boolean(
      button.compareDocumentPosition(earlier) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    );
    fireEvent.keyDown(button, { key: forward ? "ArrowDown" : "ArrowUp" });
    expect(screen.getByTitle("Earlier")).toHaveFocus();
    expect(LocalCanvasStorage.getActiveSessionId()).toBe(selected.id);
  });

  test("deletes the confirmed drawing and restores its identity from recently deleted", async () => {
    const original = await LocalCanvasStorage.create({ name: "待恢复" });
    renderLocalCanvases();
    fireEvent.click(
      within((await screen.findByTitle("待恢复")).parentElement!).getByTitle(
        "删除",
      ),
    );
    const dialog = screen.getByRole("dialog", { name: "删除本地画布" });
    expect(within(dialog).getByRole("button", { name: "取消" })).toHaveFocus();
    fireEvent.click(within(dialog).getByRole("button", { name: "删除画布" }));
    await waitFor(() => expect(screen.queryByTitle("待恢复")).toBeNull());
    fireEvent.click(screen.getByRole("button", { name: "最近删除" }));
    const restore = await screen.findByRole("button", { name: "恢复 待恢复" });
    await waitFor(() => expect(restore).toBeEnabled());
    fireEvent.click(restore);
    await waitFor(async () =>
      expect(await LocalCanvasStorage.list()).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ id: original.id, name: "待恢复" }),
        ]),
      ),
    );
  });

  test("saving a room copy confirms its local content before leaving collaboration", async () => {
    const original = await LocalCanvasStorage.create({ name: "原件" });
    const leave = vi.fn(async () => {
      expect(
        (await LocalCanvasStorage.list()).some(
          (canvas) => canvas.name === "房间副本",
        ),
      ).toBe(true);
      return true;
    });
    renderLocalCanvases(createExcalidrawAPI(), true, leave);
    fireEvent.click(screen.getByRole("button", { name: "另存为本地画布" }));
    fireEvent.change(screen.getByLabelText("画布名称"), {
      target: { value: "房间副本" },
    });
    fireEvent.click(screen.getByRole("button", { name: "保存副本" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(leave).toHaveBeenCalledTimes(1);
    expect(LocalCanvasStorage.getActiveSessionId()).not.toBe(original.id);
    expect(await LocalCanvasStorage.load(original.id)).toBeTruthy();
  });

  test("keeps the editor and history when saving before a switch fails", async () => {
    await LocalCanvasStorage.create({ name: "目标" });
    const current = await LocalCanvasStorage.create({ name: "未提交" });
    const api = createExcalidrawAPI();
    renderLocalCanvases(api);
    vi.spyOn(LocalCanvasStorage, "saveCurrent").mockRejectedValue(
      new Error("空间不足"),
    );
    fireEvent.click(await screen.findByTitle("目标"));
    expect(await screen.findByText("空间不足")).toBeVisible();
    expect(screen.getByRole("button", { name: "导出画布" })).toBeEnabled();
    expect(LocalCanvasStorage.getActiveSessionId()).toBe(current.id);
    expect(api.history.clear).not.toHaveBeenCalled();
  });

  test("asks again inside the delete dialog after a concurrent rename", async () => {
    const original = await LocalCanvasStorage.create({ name: "共同编辑" });
    renderLocalCanvases();
    fireEvent.click(
      within((await screen.findByTitle("共同编辑")).parentElement!).getByTitle(
        "删除",
      ),
    );
    const dialog = screen.getByRole("dialog");
    await LocalCanvasStorage.rename(
      original.id,
      "另一窗口的新名称",
      original.revision,
    );
    fireEvent.click(within(dialog).getByRole("button", { name: "删除画布" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "重新确认",
    );
    expect(
      (await LocalCanvasStorage.list()).find(({ id }) => id === original.id)
        ?.name,
    ).toBe("另一窗口的新名称");
  });

  test("cancelling file export after a failed save keeps the local draft available for retry", async () => {
    const record = await LocalCanvasStorage.create({ name: "仍可重试" });
    const api = createExcalidrawAPI();
    const view = { ...api.getAppState(), viewBackgroundColor: "#872bb7" };
    vi.mocked(api.getAppState).mockReturnValue(view);
    api.getSceneElements = () => [];
    vi.spyOn(LocalCanvasStorage, "saveCurrent").mockRejectedValueOnce(
      new Error("空间不足"),
    );
    vi.spyOn(sceneJSON, "saveAsJSON").mockRejectedValueOnce(
      new DOMException("已取消导出", "AbortError"),
    );
    renderLocalCanvases(api);
    await screen.findByTitle("仍可重试");
    fireEvent.click(screen.getByTitle("保存当前画布"));
    fireEvent.click(await screen.findByRole("button", { name: "导出画布" }));
    await waitFor(() => expect(sceneJSON.saveAsJSON).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "重试保存" })).toBeEnabled(),
    );
    expect(screen.getByText("空间不足")).toBeVisible();
    expect(LocalCanvasStorage.getActiveSessionId()).toBe(record.id);
    expect(api.getAppState().viewBackgroundColor).toBe("#872bb7");
    fireEvent.click(screen.getByRole("button", { name: "重试保存" }));
    await waitFor(async () =>
      expect(
        (
          await LocalCanvasStorage.load(record.id)
        )?.appState?.viewBackgroundColor,
      ).toBe("#872bb7"),
    );
  });

  test("saving from the anonymous window adopts its existing drawing without adding a second canvas", async () => {
    LocalCanvasStorage.detachActiveSession();
    const api = createExcalidrawAPI();
    vi.mocked(api.getAppState).mockReturnValue({
      ...api.getAppState(),
      viewBackgroundColor: "#805d16",
    });
    await LocalCanvasStorage.saveAnonymous({
      elements: [],
      appState: api.getAppState(),
      files: {},
    });
    const before = await LocalCanvasStorage.list();
    renderLocalCanvases(api);
    fireEvent.click(screen.getByTitle("保存当前画布"));
    await screen.findByText("已保存到本地画布。");
    const active = LocalCanvasStorage.getActiveSessionId()!;
    expect(before.map((canvas) => canvas.id)).toContain(active);
    expect(
      (await LocalCanvasStorage.list()).map((canvas) => canvas.id),
    ).toEqual(before.map((canvas) => canvas.id));
    expect(
      (await LocalCanvasStorage.load(active))?.appState?.viewBackgroundColor,
    ).toBe("#805d16");
  });

  test("removes and undoes a missing-body entry without opening it or losing its metadata", async () => {
    const missing = await LocalCanvasStorage.create({ name: "仅存目录" });
    const current = await LocalCanvasStorage.create({ name: "正在编辑" });
    const migrationIssue = "旧画布缺少正文，已保留目录和原始记录。";
    await canvasTransaction("readwrite", async (tx) => {
      tx.objectStore(scenes).delete(missing.id);
      tx.objectStore(directory).put({ ...missing, migrationIssue }, missing.id);
    });
    const api = createExcalidrawAPI();
    renderLocalCanvases(api);
    fireEvent.click(
      within((await screen.findByTitle("仅存目录")).parentElement!).getByTitle(
        "删除",
      ),
    );
    fireEvent.click(
      within(screen.getByRole("dialog")).getByRole("button", {
        name: "删除画布",
      }),
    );
    const undo = await screen.findByRole("button", { name: "撤销删除" });
    expect(await LocalCanvasStorage.listDeleted()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: missing.id,
          name: "仅存目录",
          migrationIssue,
        }),
      ]),
    );
    fireEvent.click(undo);
    await screen.findByTitle("仅存目录");
    expect(await LocalCanvasStorage.list()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: missing.id,
          name: "仅存目录",
          migrationIssue,
        }),
      ]),
    );
    expect(LocalCanvasStorage.getActiveSessionId()).toBe(current.id);
    expect(api.resetScene).not.toHaveBeenCalled();
  });

  test("can undo deletion of the current drawing when only a missing-body entry remains", async () => {
    const broken = await LocalCanvasStorage.create({ name: "旧目录" });
    await canvasTransaction("readwrite", async (tx) => {
      tx.objectStore(scenes).delete(broken.id);
      tx.objectStore(directory).put(
        { ...broken, migrationIssue: "旧画布缺少正文" },
        broken.id,
      );
    });
    const original = await LocalCanvasStorage.create({ name: "当前健康原件" });
    const api = createExcalidrawAPI();
    renderLocalCanvases(api);
    fireEvent.click(
      within(
        (await screen.findByTitle(original.name)).parentElement!,
      ).getByTitle("删除"),
    );
    fireEvent.click(
      within(screen.getByRole("dialog")).getByRole("button", {
        name: "删除画布",
      }),
    );
    const undo = await screen.findByRole("button", { name: "撤销删除" });
    expect(LocalCanvasStorage.getActiveSessionId()).toBeNull();
    expect(api.resetScene).toHaveBeenCalled();
    expect(
      (await LocalCanvasStorage.list()).map((canvas) => canvas.id),
    ).toEqual([broken.id]);
    fireEvent.click(undo);
    await screen.findByTitle(original.name);
    expect(await LocalCanvasStorage.load(original.id)).not.toBeNull();
  });

  test("offers to export readable content of a damaged legacy entry", async () => {
    const old = await LocalCanvasStorage.create({ name: "旧图" });
    vi.spyOn(LocalCanvasStorage, "list").mockResolvedValue([
      { ...old, migrationIssue: "旧画布有缺失的图片。" },
    ]);
    renderLocalCanvases();
    expect(await screen.findByText("旧画布有缺失的图片。")).toBeVisible();
    expect(
      screen.getByRole("button", { name: "导出旧图的可读内容" }),
    ).toBeEnabled();
  });
});
