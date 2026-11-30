import { CaptureUpdateAction } from "@excalidraw/excalidraw";
import {
  LoadIcon,
  PlusIcon,
  TrashIcon,
  file as fileIcon,
  pencilIcon,
  save as saveIcon,
  saveAs as saveAsIcon,
} from "@excalidraw/excalidraw/components/icons";
import {
  restoreAppState,
  restoreElements,
} from "@excalidraw/excalidraw/data/restore";
import { KEYS } from "@excalidraw/common";
import React, { useCallback, useEffect, useRef, useState } from "react";

import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";

import {
  DEFAULT_LOCAL_CANVAS_NAME,
  LOCAL_CANVAS_ACTIVE_CHANGE_EVENT,
  LocalCanvasStorage,
  createLocalCanvasData,
  type LocalCanvasData,
  type LocalCanvasId,
  type LocalCanvasMetadata,
} from "../data/localCanvasStorage";

type LocalCanvasesProps = {
  excalidrawAPI: ExcalidrawImperativeAPI;
  isCollaborating: boolean;
};

type NameDialogMode = "new" | "saveAs" | "rename";

type NameDialogState = {
  mode: NameDialogMode;
  title: string;
  description: string;
  submitLabel: string;
  initialName: string;
  canvas?: LocalCanvasMetadata;
};

const EMPTY_CANVAS: LocalCanvasData = {
  elements: [],
  appState: null,
  files: {},
};

const formatUpdatedAt = (updated: number) =>
  new Intl.DateTimeFormat("zh-CN", {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(updated);

const FOCUSABLE_DIALOG_SELECTOR = [
  "button:not([disabled])",
  "input:not([disabled])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  "a[href]",
  '[tabindex]:not([tabindex="-1"])',
].join(",");

const getFocusableDialogElements = (container: HTMLElement) =>
  Array.from(
    container.querySelectorAll<HTMLElement>(FOCUSABLE_DIALOG_SELECTOR),
  );

const useLocalCanvasDialogKeyboard = <T extends HTMLElement>(
  onCancel: () => void,
) => {
  const panelRef = useRef<T>(null);

  useEffect(() => {
    const onDocumentKeyDown = (event: KeyboardEvent) => {
      if (event.key === KEYS.ESCAPE) {
        event.preventDefault();
        onCancel();
      }
    };

    document.addEventListener("keydown", onDocumentKeyDown);
    return () => {
      document.removeEventListener("keydown", onDocumentKeyDown);
    };
  }, [onCancel]);

  const onKeyDown = useCallback((event: React.KeyboardEvent<HTMLElement>) => {
    if (event.key !== KEYS.TAB || !panelRef.current) {
      return;
    }

    const focusableElements = getFocusableDialogElements(panelRef.current);
    if (!focusableElements.length) {
      return;
    }

    const [firstElement] = focusableElements;
    const lastElement = focusableElements[focusableElements.length - 1];

    if (event.shiftKey && document.activeElement === firstElement) {
      event.preventDefault();
      lastElement.focus();
    } else if (!event.shiftKey && document.activeElement === lastElement) {
      event.preventDefault();
      firstElement.focus();
    }
  }, []);

  return { onKeyDown, panelRef };
};

const LocalCanvasNameDialog = ({
  dialog,
  disabled,
  onCancel,
  onSubmit,
}: {
  dialog: NameDialogState;
  disabled: boolean;
  onCancel: () => void;
  onSubmit: (name: string) => void;
}) => {
  const [name, setName] = useState(dialog.initialName);
  const trimmedName = name.trim();
  const { onKeyDown, panelRef } =
    useLocalCanvasDialogKeyboard<HTMLFormElement>(onCancel);

  useEffect(() => {
    setName(dialog.initialName);
  }, [dialog.initialName]);

  return (
    <div
      className="local-canvases-dialog"
      role="dialog"
      aria-modal="true"
      aria-labelledby="local-canvas-name-dialog-title"
      onKeyDown={onKeyDown}
    >
      <div className="local-canvases-dialog__backdrop" />
      <form
        ref={panelRef}
        className="local-canvases-dialog__panel"
        onSubmit={(event) => {
          event.preventDefault();
          if (trimmedName) {
            onSubmit(trimmedName);
          }
        }}
      >
        <h2
          className="local-canvases-dialog__title"
          id="local-canvas-name-dialog-title"
        >
          {dialog.title}
        </h2>
        <p className="local-canvases-dialog__description">
          {dialog.description}
        </p>
        <label
          className="local-canvases-dialog__label"
          htmlFor="local-canvas-name-dialog-input"
        >
          画布名称
        </label>
        <input
          autoFocus
          className="local-canvases-dialog__input"
          disabled={disabled}
          id="local-canvas-name-dialog-input"
          maxLength={120}
          onChange={(event) => setName(event.target.value)}
          value={name}
        />
        <div className="local-canvases-dialog__actions">
          <button type="button" disabled={disabled} onClick={onCancel}>
            取消
          </button>
          <button
            type="submit"
            className="local-canvases-dialog__button--primary"
            disabled={disabled || !trimmedName}
          >
            {dialog.submitLabel}
          </button>
        </div>
      </form>
    </div>
  );
};

const LocalCanvasDeleteDialog = ({
  canvas,
  disabled,
  onCancel,
  onConfirm,
}: {
  canvas: LocalCanvasMetadata;
  disabled: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) => {
  const { onKeyDown, panelRef } =
    useLocalCanvasDialogKeyboard<HTMLDivElement>(onCancel);

  return (
    <div
      className="local-canvases-dialog"
      role="dialog"
      aria-modal="true"
      aria-labelledby="local-canvas-delete-dialog-title"
      onKeyDown={onKeyDown}
    >
      <div className="local-canvases-dialog__backdrop" />
      <div className="local-canvases-dialog__panel" ref={panelRef}>
        <h2
          className="local-canvases-dialog__title"
          id="local-canvas-delete-dialog-title"
        >
          删除本地画布
        </h2>
        <p className="local-canvases-dialog__description">
          确定删除“{canvas.name}”吗？此操作不会影响其它本地画布。
        </p>
        <div className="local-canvases-dialog__actions">
          <button type="button" disabled={disabled} onClick={onCancel}>
            取消
          </button>
          <button
            type="button"
            className="local-canvases-dialog__button--danger"
            disabled={disabled}
            onClick={onConfirm}
          >
            删除画布
          </button>
        </div>
      </div>
    </div>
  );
};

export const LocalCanvases = React.memo(
  ({ excalidrawAPI, isCollaborating }: LocalCanvasesProps) => {
    const [canvases, setCanvases] = useState<LocalCanvasMetadata[]>([]);
    const [activeId, setActiveId] = useState<LocalCanvasId | null>(
      LocalCanvasStorage.getActiveSessionId(),
    );
    const [busy, setBusy] = useState(false);
    const [nameDialog, setNameDialog] = useState<NameDialogState | null>(null);
    const [deleteDialogCanvas, setDeleteDialogCanvas] =
      useState<LocalCanvasMetadata | null>(null);
    const disabled = busy || isCollaborating;

    const refreshCanvases = useCallback(async () => {
      setCanvases(await LocalCanvasStorage.list());
      setActiveId(LocalCanvasStorage.getActiveSessionId());
    }, []);

    useEffect(() => {
      let isMounted = true;

      LocalCanvasStorage.ensureMigratedFromSingleton()
        .then(() => {
          if (isMounted) {
            return refreshCanvases();
          }
        })
        .catch((error) => {
          console.error(error);
        });

      return () => {
        isMounted = false;
      };
    }, [refreshCanvases]);

    useEffect(() => {
      const handleActiveCanvasChange = () => {
        setActiveId(LocalCanvasStorage.getActiveSessionId());
      };
      const handleStorageChange = (event: StorageEvent) => {
        if (LocalCanvasStorage.isCanvasListVersionKey(event.key)) {
          refreshCanvases();
        }
      };

      window.addEventListener(
        LOCAL_CANVAS_ACTIVE_CHANGE_EVENT,
        handleActiveCanvasChange,
      );
      window.addEventListener("storage", handleStorageChange);

      return () => {
        window.removeEventListener(
          LOCAL_CANVAS_ACTIVE_CHANGE_EVENT,
          handleActiveCanvasChange,
        );
        window.removeEventListener("storage", handleStorageChange);
      };
    }, [refreshCanvases]);

    const getCurrentCanvasData = useCallback((): LocalCanvasData => {
      const elements = excalidrawAPI.getSceneElementsIncludingDeleted();
      const files = excalidrawAPI.getFiles();

      return createLocalCanvasData(
        elements,
        excalidrawAPI.getAppState(),
        files,
      );
    }, [excalidrawAPI]);

    const runAction = useCallback(
      async (action: () => Promise<void>) => {
        if (busy || isCollaborating) {
          return;
        }

        setBusy(true);
        try {
          await action();
        } catch (error: any) {
          console.error(error);
          excalidrawAPI.setToast({
            message: error?.message || "本地画布操作失败。",
          });
        } finally {
          setBusy(false);
        }
      },
      [busy, excalidrawAPI, isCollaborating],
    );

    const saveCanvas = useCallback(
      async (id: LocalCanvasId, name?: string) => {
        await LocalCanvasStorage.flushSave();
        const metadata = await LocalCanvasStorage.saveIfSynced({
          id,
          name,
          data: getCurrentCanvasData(),
        });
        if (!metadata) {
          await refreshCanvases();
          return;
        }
        setActiveId(metadata.id);
        await refreshCanvases();
        excalidrawAPI.setToast({ message: "已保存到本地画布。" });
      },
      [excalidrawAPI, getCurrentCanvasData, refreshCanvases],
    );

    const applyCanvas = useCallback(
      async (id: LocalCanvasId, data: LocalCanvasData) => {
        LocalCanvasStorage.pauseAutosave();
        try {
          LocalCanvasStorage.setActiveId(id);
          setActiveId(id);

          const currentAppState = excalidrawAPI.getAppState();

          excalidrawAPI.resetScene();

          const files = Object.values(data.files || {});
          if (files.length) {
            excalidrawAPI.addFiles(files);
          }

          excalidrawAPI.updateScene({
            elements: restoreElements(data.elements || [], null, {
              repairBindings: true,
              deleteInvisibleElements: true,
            }),
            appState: {
              ...restoreAppState(data.appState || null, null),
              defaultSidebarDockedPreference:
                currentAppState.defaultSidebarDockedPreference,
              openSidebar: currentAppState.openSidebar,
            },
            captureUpdate: CaptureUpdateAction.NEVER,
          });

          excalidrawAPI.history.clear();
          await LocalCanvasStorage.touch(id);
          setActiveId(id);
          await refreshCanvases();
        } finally {
          LocalCanvasStorage.resumeAutosave();
        }
      },
      [excalidrawAPI, refreshCanvases],
    );

    const handleOpen = (id: LocalCanvasId) =>
      runAction(async () => {
        if (activeId) {
          await saveCanvas(activeId);
        }

        const data = await LocalCanvasStorage.load(id);
        if (!data) {
          return;
        }

        await applyCanvas(id, data);
      });

    const openNameDialog = useCallback(
      (dialog: NameDialogState) => {
        if (disabled) {
          return;
        }
        setNameDialog(dialog);
      },
      [disabled],
    );

    const handleNew = () =>
      openNameDialog({
        mode: "new",
        title: "新建本地画布",
        description: "创建一个空白画布，并在本机浏览器中保存。",
        submitLabel: "新建画布",
        initialName: DEFAULT_LOCAL_CANVAS_NAME,
      });

    const handleSaveActive = () =>
      runAction(async () => {
        if (activeId) {
          await saveCanvas(activeId);
          return;
        }

        const metadata = await LocalCanvasStorage.create({
          data: getCurrentCanvasData(),
        });
        setActiveId(metadata.id);
        await refreshCanvases();
      });

    const handleSaveAs = () =>
      openNameDialog({
        mode: "saveAs",
        title: "另存为本地画布",
        description: "把当前画布复制成新的本地画布。",
        submitLabel: "保存副本",
        initialName: DEFAULT_LOCAL_CANVAS_NAME,
      });

    const handleRename = (canvas: LocalCanvasMetadata) =>
      openNameDialog({
        mode: "rename",
        title: "重命名本地画布",
        description: "修改列表中显示的画布名称。",
        submitLabel: "保存名称",
        initialName: canvas.name,
        canvas,
      });

    const handleDelete = (canvas: LocalCanvasMetadata) =>
      setDeleteDialogCanvas(canvas);

    const handleNameDialogSubmit = (name: string) => {
      const dialog = nameDialog;
      if (!dialog) {
        return;
      }

      runAction(async () => {
        if (dialog.mode === "new") {
          if (activeId) {
            await saveCanvas(activeId);
          }

          const metadata = await LocalCanvasStorage.create({
            name,
            data: EMPTY_CANVAS,
          });
          await applyCanvas(metadata.id, EMPTY_CANVAS);
        } else if (dialog.mode === "saveAs") {
          const metadata = await LocalCanvasStorage.create({
            name,
            data: getCurrentCanvasData(),
          });
          setActiveId(metadata.id);
          await refreshCanvases();
          excalidrawAPI.setToast({ message: "已另存为本地画布。" });
        } else if (dialog.canvas) {
          await LocalCanvasStorage.rename(dialog.canvas.id, name);
          await refreshCanvases();
        }

        setNameDialog(null);
      });
    };

    const handleDeleteConfirm = () => {
      const canvas = deleteDialogCanvas;
      if (!canvas) {
        return;
      }

      runAction(async () => {
        if (activeId) {
          await saveCanvas(activeId);
        }

        await LocalCanvasStorage.delete(canvas.id);
        if (canvas.id !== activeId) {
          await refreshCanvases();
          setDeleteDialogCanvas(null);
          return;
        }
        const nextActiveId = LocalCanvasStorage.getActiveSessionId();
        const nextData = nextActiveId
          ? await LocalCanvasStorage.load(nextActiveId)
          : null;

        if (nextActiveId && nextData) {
          await applyCanvas(nextActiveId, nextData);
        } else {
          excalidrawAPI.resetScene();
          excalidrawAPI.history.clear();
          setActiveId(null);
          await refreshCanvases();
        }

        setDeleteDialogCanvas(null);
      });
    };

    return (
      <>
        <div className="local-canvases">
          <div className="local-canvases__toolbar">
            <button
              type="button"
              title="新建画布"
              onClick={handleNew}
              disabled={disabled}
            >
              {PlusIcon}
              <span>新建</span>
            </button>
            <button
              type="button"
              title="保存当前画布"
              onClick={handleSaveActive}
              disabled={disabled}
            >
              {saveIcon}
              <span>保存</span>
            </button>
            <button
              type="button"
              title="另存为"
              onClick={handleSaveAs}
              disabled={disabled}
            >
              {saveAsIcon}
              <span>另存为</span>
            </button>
          </div>

          {isCollaborating && (
            <div className="local-canvases__notice">协作中暂停本地画布。</div>
          )}

          <div className="local-canvases__list">
            {canvases.map((canvas) => (
              <div
                className="local-canvases__item"
                data-active={canvas.id === activeId}
                key={canvas.id}
              >
                <button
                  type="button"
                  className="local-canvases__open"
                  onClick={() => handleOpen(canvas.id)}
                  disabled={disabled}
                  title={canvas.name}
                >
                  {fileIcon}
                  <span className="local-canvases__name">{canvas.name}</span>
                  <span className="local-canvases__time">
                    {formatUpdatedAt(canvas.updated)}
                  </span>
                </button>
                <button
                  type="button"
                  className="local-canvases__icon-button"
                  title="重命名"
                  onClick={() => handleRename(canvas)}
                  disabled={disabled}
                >
                  {pencilIcon}
                </button>
                <button
                  type="button"
                  className="local-canvases__icon-button"
                  title="删除"
                  onClick={() => handleDelete(canvas)}
                  disabled={disabled}
                >
                  {TrashIcon}
                </button>
              </div>
            ))}

            {!canvases.length && (
              <div className="local-canvases__empty">
                {LoadIcon}
                <span>暂无本地画布。</span>
              </div>
            )}
          </div>
        </div>

        {nameDialog && (
          <LocalCanvasNameDialog
            dialog={nameDialog}
            disabled={disabled}
            onCancel={() => setNameDialog(null)}
            onSubmit={handleNameDialogSubmit}
          />
        )}

        {deleteDialogCanvas && (
          <LocalCanvasDeleteDialog
            canvas={deleteDialogCanvas}
            disabled={disabled}
            onCancel={() => setDeleteDialogCanvas(null)}
            onConfirm={handleDeleteConfirm}
          />
        )}
      </>
    );
  },
);
