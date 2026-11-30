import { CaptureUpdateAction } from "@excalidraw/excalidraw";
import {
  PlusIcon,
  save as saveIcon,
  saveAs as saveAsIcon,
} from "@excalidraw/excalidraw/components/icons";
import {
  restoreAppState,
  restoreElements,
} from "@excalidraw/excalidraw/data/restore";
import { saveAsJSON } from "@excalidraw/excalidraw/data/json";
import { fileSave } from "@excalidraw/excalidraw/data/filesystem";
import { KEYS, muteFSAbortError } from "@excalidraw/common";
import isEqual from "lodash/isEqual";
import React, { useCallback, useEffect, useRef, useState } from "react";

import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";

import {
  DEFAULT_LOCAL_CANVAS_NAME,
  LOCAL_CANVAS_ACTIVE_CHANGE_EVENT,
  LOCAL_CANVAS_SAVE_NOTICE,
  LocalCanvasStorage,
  createLocalCanvasData,
  type LocalCanvasData,
  type LocalCanvasId,
  type LocalCanvasMetadata,
} from "../data/localCanvasStorage";

import { LocalCanvasLibrary } from "./LocalCanvasLibrary";

type LocalCanvasesProps = {
  excalidrawAPI: ExcalidrawImperativeAPI;
  isCollaborating: boolean;
  isMobile?: boolean;
  onLocalCopySaved?: () => Promise<boolean>;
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
    const owner = panelRef.current?.ownerDocument;
    const onDocumentKeyDown = (event: KeyboardEvent) => {
      if (event.key === KEYS.ESCAPE) {
        event.preventDefault();
        onCancel();
      }
    };

    owner?.addEventListener("keydown", onDocumentKeyDown);
    return () => {
      owner?.removeEventListener("keydown", onDocumentKeyDown);
    };
  }, [onCancel]);

  const onKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLElement>) => {
      if (event.key === KEYS.ESCAPE) {
        event.preventDefault();
        event.stopPropagation();
        onCancel();
        return;
      }
      event.stopPropagation();
      if (event.key !== KEYS.TAB || !panelRef.current) {
        return;
      }

      const focusableElements = getFocusableDialogElements(panelRef.current);
      if (!focusableElements.length) {
        return;
      }

      const [firstElement] = focusableElements;
      const lastElement = focusableElements[focusableElements.length - 1];

      const active = panelRef.current.ownerDocument.activeElement;
      if (event.shiftKey && active === firstElement) {
        event.preventDefault();
        lastElement.focus();
      } else if (!event.shiftKey && active === lastElement) {
        event.preventDefault();
        firstElement.focus();
      }
    },
    [onCancel],
  );

  return { onKeyDown, panelRef };
};

const LocalCanvasNameDialog = ({
  dialog,
  error,
  disabled,
  onCancel,
  onSubmit,
}: {
  dialog: NameDialogState;
  error?: string;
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
      <div
        className="local-canvases-dialog__backdrop"
        onClick={disabled ? undefined : onCancel}
      />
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
        {error && <p role="alert">{error}</p>}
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
  error,
  disabled,
  onCancel,
  onConfirm,
}: {
  canvas: LocalCanvasMetadata;
  error?: string;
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
      <div
        className="local-canvases-dialog__backdrop"
        onClick={disabled ? undefined : onCancel}
      />
      <div className="local-canvases-dialog__panel" ref={panelRef}>
        <h2
          className="local-canvases-dialog__title"
          id="local-canvas-delete-dialog-title"
        >
          删除本地画布
        </h2>
        <p className="local-canvases-dialog__description">
          确定删除“{canvas.name}”吗？上次修改于{" "}
          {formatUpdatedAt(canvas.updated)}。删除后可在“最近删除”中恢复。
        </p>
        {error && <p role="alert">{error}</p>}
        <div className="local-canvases-dialog__actions">
          <button
            autoFocus
            type="button"
            disabled={disabled}
            onClick={onCancel}
          >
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

type Notice = {
  text: string;
  undo?: LocalCanvasId;
  original?: LocalCanvasId;
  failed?: boolean;
};

const readSaveNotice = (): Notice | null => {
  const notice = LocalCanvasStorage.getSaveNotice();
  return notice
    ? {
        text: notice.message,
        failed: notice.failed,
        original: notice.originalId,
      }
    : null;
};

export const LocalCanvases = React.memo(
  ({
    excalidrawAPI,
    isCollaborating,
    isMobile = false,
    onLocalCopySaved,
  }: LocalCanvasesProps) => {
    const panel = useRef<HTMLDivElement>(null);
    const returnFocus = useRef<HTMLElement | null>(null);
    const inFlight = useRef(false);
    const listing = useRef(0);
    const [canvases, setCanvases] = useState<LocalCanvasMetadata[]>([]);
    const [deleted, setDeleted] = useState<LocalCanvasMetadata[]>([]);
    const [showDeleted, setShowDeleted] = useState(false);
    const [activeId, setActiveId] = useState(
      LocalCanvasStorage.getActiveSessionId,
    );
    const [external, setExternal] = useState(
      LocalCanvasStorage.isExternalScene,
    );
    const [busy, setBusy] = useState(false);
    const [dialogError, setDialogError] = useState<string>();
    const [notice, setNotice] = useState<Notice | null>(readSaveNotice);
    const [nameDialog, setNameDialog] = useState<NameDialogState | null>(null);
    const [deleteDialogCanvas, setDeleteDialogCanvas] =
      useState<LocalCanvasMetadata | null>(null);
    const isExternal = isCollaborating || external;
    const disabled = busy || isExternal;
    const binding = useRef({ id: activeId, external });

    const updateBinding = useCallback(() => {
      const id = LocalCanvasStorage.getActiveSessionId();
      const external = LocalCanvasStorage.isExternalScene();
      if (binding.current.id !== id || binding.current.external !== external) {
        binding.current = { id, external };
      }
      setActiveId(id);
      setExternal(external);
    }, []);

    const refresh = useCallback(async () => {
      const generation = ++listing.current;
      const [active, removed] = await Promise.all([
        LocalCanvasStorage.list(),
        LocalCanvasStorage.listDeleted(),
      ]);
      if (panel.current && generation === listing.current) {
        setCanvases(active);
        setDeleted(removed);
        updateBinding();
      }
    }, [updateBinding]);

    const reportError = useCallback((error: unknown) => {
      const text =
        error instanceof Error ? error.message : "本地画布操作失败，请重试。";
      setNotice({ text, failed: true });
      setDialogError(text);
    }, []);

    useEffect(() => {
      const owner = panel.current?.ownerDocument.defaultView;
      const handleActiveCanvasChange = () => {
        updateBinding();
        void refresh().catch(reportError);
      };
      const handleStorageChange = (event: StorageEvent) => {
        if (LocalCanvasStorage.isCanvasListVersionKey(event.key)) {
          void refresh().catch(reportError);
        }
      };
      const handleSaveNotice = () => setNotice(readSaveNotice());
      LocalCanvasStorage.ensureMigratedFromSingleton()
        .then(refresh)
        .catch(reportError);
      owner?.addEventListener(
        LOCAL_CANVAS_ACTIVE_CHANGE_EVENT,
        handleActiveCanvasChange,
      );
      owner?.addEventListener("storage", handleStorageChange);
      owner?.addEventListener(LOCAL_CANVAS_SAVE_NOTICE, handleSaveNotice);
      return () => {
        owner?.removeEventListener(
          LOCAL_CANVAS_ACTIVE_CHANGE_EVENT,
          handleActiveCanvasChange,
        );
        owner?.removeEventListener("storage", handleStorageChange);
        owner?.removeEventListener(LOCAL_CANVAS_SAVE_NOTICE, handleSaveNotice);
      };
    }, [refresh, reportError, updateBinding]);

    const currentData = () =>
      createLocalCanvasData(
        excalidrawAPI.getSceneElementsIncludingDeleted(),
        excalidrawAPI.getAppState(),
        excalidrawAPI.getFiles(),
      );

    // A recovery copy, external link or unmount supersedes an unfinished navigation.
    const captureSource = () => {
      const source = binding.current;
      const owner = panel.current?.ownerDocument.defaultView;
      const href = owner?.location.href;
      return () =>
        Boolean(panel.current) &&
        binding.current === source &&
        LocalCanvasStorage.getActiveSessionId() === source.id &&
        LocalCanvasStorage.isExternalScene() === source.external &&
        owner?.location.href === href;
    };

    const run = async (action: () => Promise<void>) => {
      if (inFlight.current) {
        return;
      }
      inFlight.current = true;
      setBusy(true);
      try {
        await action();
      } catch (error) {
        reportError(error);
      } finally {
        inFlight.current = false;
        setBusy(false);
      }
    };

    const saveCurrent = async (manual = false) => {
      let id = LocalCanvasStorage.getActiveSessionId();
      if (LocalCanvasStorage.isExternalScene()) {
        return null;
      }
      if (!id) {
        await LocalCanvasStorage.saveAnonymous(currentData());
        return null;
      }
      // Edits made while a transaction was pending must be saved before navigation.
      let data = currentData();
      let saved = await LocalCanvasStorage.saveCurrent(id, data);
      let recovered = saved.recovered;
      while (!isEqual(data, currentData())) {
        id = saved.metadata.id;
        if (
          id !== LocalCanvasStorage.getActiveSessionId() ||
          LocalCanvasStorage.isExternalScene()
        ) {
          throw new Error("当前画布已切换，请重新选择要打开的画布。");
        }
        data = currentData();
        saved = await LocalCanvasStorage.saveCurrent(id, data);
        recovered ||= saved.recovered;
      }
      if (recovered) {
        setNotice(readSaveNotice());
      } else if (manual) {
        setNotice({ text: "已保存到本地画布。" });
      }
      return { ...saved, recovered };
    };

    const applyCanvas = async (
      metadata: LocalCanvasMetadata,
      data: LocalCanvasData,
      closeOnMobile = false,
    ) => {
      const elements = restoreElements(data.elements || [], null, {
        repairBindings: true,
        deleteInvisibleElements: true,
      });
      const appState = restoreAppState(data.appState || null, null);
      LocalCanvasStorage.pauseAutosave();
      try {
        const currentAppState = excalidrawAPI.getAppState();
        LocalCanvasStorage.bindLoaded(
          metadata.id,
          metadata.revision,
          { ...data, elements, appState },
          metadata.name,
        );
        excalidrawAPI.resetScene();
        const files = Object.values(data.files || {});
        if (files.length) {
          excalidrawAPI.addFiles(files);
        }
        excalidrawAPI.updateScene({
          elements,
          appState: {
            ...appState,
            defaultSidebarDockedPreference:
              currentAppState.defaultSidebarDockedPreference,
            openSidebar:
              closeOnMobile && isMobile ? null : currentAppState.openSidebar,
          },
          captureUpdate: CaptureUpdateAction.NEVER,
        });
        excalidrawAPI.history.clear();
        await LocalCanvasStorage.touch(metadata.id);
        setShowDeleted(false);
        await refresh();
      } finally {
        LocalCanvasStorage.resumeAutosave();
      }
    };

    const open = (id: LocalCanvasId) =>
      run(async () => {
        if (disabled) {
          return;
        }
        if (LocalCanvasStorage.getActiveSessionId() === id) {
          if (isMobile) {
            excalidrawAPI.updateScene({ appState: { openSidebar: null } });
          }
          return;
        }
        const isCurrent = captureSource();
        const target = await LocalCanvasStorage.loadRecord(id);
        if (!isCurrent()) {
          return;
        }
        if (!target) {
          throw new Error("这张画布已被删除，可到“最近删除”查找。");
        }
        if ((await saveCurrent())?.recovered || !isCurrent()) {
          await refresh();
          return;
        }
        await applyCanvas(target.metadata, target.data, true);
      });

    const rememberFocus = () => {
      setDialogError(undefined);
      returnFocus.current = panel.current?.ownerDocument
        .activeElement as HTMLElement | null;
    };

    const closeDialog = () => {
      setNameDialog(null);
      setDeleteDialogCanvas(null);
      const owner = panel.current?.ownerDocument.defaultView;
      const trigger = returnFocus.current;
      owner?.requestAnimationFrame(() => {
        const target =
          trigger?.isConnected && trigger !== panel.current?.ownerDocument.body
            ? trigger
            : panel.current?.querySelector<HTMLElement>(
                "button:not(:disabled)",
              );
        target?.focus();
      });
    };

    const name = (mode: NameDialogMode, canvas?: LocalCanvasMetadata) => {
      rememberFocus();
      const labels = {
        new: ["新建本地画布", "创建空白画布并保存在此浏览器中。", "新建画布"],
        saveAs: [
          "另存为本地画布",
          "把当前图形和图片复制成新的本地画布。",
          "保存副本",
        ],
        rename: [
          "重命名本地画布",
          `修改“${canvas?.name ?? ""}”的名称。`,
          "保存名称",
        ],
      }[mode];
      setNameDialog({
        mode,
        title: labels[0],
        description: labels[1],
        submitLabel: labels[2],
        initialName: canvas?.name ?? DEFAULT_LOCAL_CANVAS_NAME,
        canvas,
      });
    };

    const handleSave = () =>
      run(async () => {
        if (disabled) {
          return;
        }
        if (LocalCanvasStorage.getActiveSessionId()) {
          await saveCurrent(true);
        } else {
          await LocalCanvasStorage.saveAnonymousAsCanvas(currentData());
          setNotice({ text: "已保存到本地画布。" });
        }
        await refresh();
      });

    const submitName = (title: string) =>
      run(async () => {
        if (!nameDialog) {
          return;
        }
        const isCurrent = captureSource();
        if (nameDialog.mode === "rename" && nameDialog.canvas) {
          const canvas = nameDialog.canvas;
          let revision = canvas.revision;
          if (
            LocalCanvasStorage.isActiveSession(canvas.id) &&
            LocalCanvasStorage.hasPending() &&
            (await LocalCanvasStorage.loadRecord(canvas.id))?.metadata
              .revision === revision
          ) {
            const saved = await saveCurrent();
            if (saved?.recovered || !isCurrent()) {
              closeDialog();
              await refresh();
              return;
            }
            revision = saved?.metadata.revision ?? revision;
          }
          try {
            await LocalCanvasStorage.rename(canvas.id, title, revision);
          } catch (error) {
            const latest = (await LocalCanvasStorage.list()).find(
              (item) => item.id === canvas.id,
            );
            if (!latest || latest.revision === revision) {
              throw error;
            }
            setNameDialog({
              ...nameDialog,
              canvas: latest,
              description: `当前画布名称为“${latest.name}”。`,
            });
            setDialogError("另一窗口已修改这张画布，请重新确认名称。");
            return;
          }
        } else if (nameDialog.mode === "new") {
          if ((await saveCurrent())?.recovered || !isCurrent()) {
            closeDialog();
            await refresh();
            return;
          }
          const metadata = await LocalCanvasStorage.create({
            name: title,
            data: EMPTY_CANVAS,
            activate: false,
          });
          if (!isCurrent()) {
            closeDialog();
            await refresh();
            return;
          }
          await applyCanvas(metadata, EMPTY_CANVAS);
        } else if (nameDialog.mode === "saveAs") {
          if (
            (!isExternal && (await saveCurrent())?.recovered) ||
            !isCurrent()
          ) {
            closeDialog();
            await refresh();
            return;
          }
          const data = currentData();
          const metadata = await LocalCanvasStorage.create({
            name: title,
            data,
            activate: false,
          });
          if (!isCurrent()) {
            closeDialog();
            await refresh();
            return;
          }
          if (isExternal && onLocalCopySaved && !(await onLocalCopySaved())) {
            closeDialog();
            setNotice({
              text: `本地副本“${metadata.name}”已保存，仍在当前协作房间。`,
            });
            await refresh();
            return;
          }
          await applyCanvas(metadata, data);
          setNotice({ text: `已另存为“${metadata.name}”。` });
        }
        closeDialog();
        await refresh();
      });

    const remove = () =>
      run(async () => {
        const target = deleteDialogCanvas;
        if (!target) {
          return;
        }
        const latest = await LocalCanvasStorage.getMetadata(target.id);
        if (!latest || latest.deleted) {
          closeDialog();
          await refresh();
          return;
        }
        if (latest.revision !== target.revision) {
          setDeleteDialogCanvas(latest);
          setDialogError("这张画布已被修改，请重新确认删除。");
          return;
        }
        const revision = target.revision;
        const wasActive = target.id === LocalCanvasStorage.getActiveSessionId();
        if (wasActive) {
          const saved = await saveCurrent();
          if (saved?.recovered) {
            closeDialog();
            await refresh();
            return;
          }
          if (saved && saved.metadata.revision !== revision) {
            setDeleteDialogCanvas(saved.metadata);
            setDialogError("画布内容已更新，请重新确认删除。");
            return;
          }
        }
        await LocalCanvasStorage.delete(target.id, revision);
        closeDialog();
        if (wasActive) {
          const nextId = LocalCanvasStorage.getActiveSessionId();
          const record =
            nextId && (await LocalCanvasStorage.loadRecord(nextId));
          if (record) {
            await applyCanvas(record.metadata, record.data);
          } else {
            LocalCanvasStorage.pauseAutosave();
            try {
              LocalCanvasStorage.setActiveId(null);
              excalidrawAPI.resetScene();
              excalidrawAPI.history.clear();
            } finally {
              LocalCanvasStorage.resumeAutosave();
            }
          }
        }
        setNotice({ text: `已删除“${target.name}”。`, undo: target.id });
        await refresh();
      });

    const restore = (id: LocalCanvasId) =>
      run(async () => {
        const metadata = await LocalCanvasStorage.restore(id);
        await refresh();
        setNotice({ text: `已恢复“${metadata.name}”。` });
      });

    const exportCurrent = () =>
      run(async () => {
        await saveAsJSON({
          data: {
            elements: excalidrawAPI.getSceneElements(),
            appState: excalidrawAPI.getAppState(),
            files: excalidrawAPI.getFiles(),
          },
          filename:
            canvases.find((canvas) => canvas.id === activeId)?.name ??
            DEFAULT_LOCAL_CANVAS_NAME,
          fileHandle: null,
        }).catch(muteFSAbortError);
      });

    const exportDamaged = (canvas: LocalCanvasMetadata) =>
      run(async () => {
        let record;
        try {
          record = await LocalCanvasStorage.loadRecord(canvas.id);
        } catch (error) {
          if (
            !(error instanceof Error) ||
            error.message !== canvas.migrationIssue
          ) {
            throw error;
          }
          await fileSave(
            new Blob([JSON.stringify(canvas, null, 2)], {
              type: "application/json",
            }),
            {
              name: `${canvas.name}（目录信息）`,
              extension: "json",
              description: "旧画布目录信息",
            },
          )
            .then(() =>
              setNotice({ text: "已导出目录信息，旧记录中缺少画布正文。" }),
            )
            .catch(muteFSAbortError);
          return;
        }
        if (!record) {
          throw new Error("这张画布已删除，请先从最近删除中恢复。");
        }
        await saveAsJSON({
          data: {
            elements: record.data.elements ?? [],
            appState: {
              ...excalidrawAPI.getAppState(),
              ...restoreAppState(record.data.appState ?? null, null),
            },
            files: record.data.files ?? {},
          },
          filename: canvas.name,
          fileHandle: null,
        }).catch(muteFSAbortError);
      });

    return (
      <>
        <div className="local-canvases" ref={panel}>
          <div className="local-canvases__toolbar">
            <button
              type="button"
              title="新建画布"
              onClick={() => name("new")}
              disabled={disabled}
            >
              {PlusIcon}
              <span>新建</span>
            </button>
            <button
              type="button"
              title="保存当前画布"
              onClick={handleSave}
              disabled={disabled}
            >
              {saveIcon}
              <span>保存</span>
            </button>
            <button
              type="button"
              title="另存为本地画布"
              onClick={() => name("saveAs")}
              disabled={busy}
            >
              {saveAsIcon}
              <span>{isExternal ? "另存为本地画布" : "另存为"}</span>
            </button>
          </div>
          {isExternal && (
            <div className="local-canvases__notice">
              {isCollaborating
                ? "当前正在编辑协作房间。"
                : "当前正在编辑分享快照。"}
            </div>
          )}
          {notice && (
            <div className="local-canvases__notice">
              <span role="status">{notice.text}</span>
              {notice.undo && (
                <button
                  type="button"
                  disabled={disabled}
                  onClick={() => restore(notice.undo!)}
                >
                  撤销删除
                </button>
              )}
              {notice.original && (
                <button
                  type="button"
                  disabled={disabled}
                  onClick={() => open(notice.original!)}
                >
                  打开原件
                </button>
              )}
              {notice.failed && (
                <>
                  <button
                    type="button"
                    disabled={disabled}
                    onClick={handleSave}
                  >
                    重试保存
                  </button>
                  <button type="button" disabled={busy} onClick={exportCurrent}>
                    导出画布
                  </button>
                </>
              )}
            </div>
          )}
          <LocalCanvasLibrary
            canvases={showDeleted ? deleted : canvases}
            activeId={activeId}
            disabled={disabled}
            isMobile={isMobile}
            showDeleted={showDeleted}
            onOpen={open}
            onRename={(canvas) => name("rename", canvas)}
            onDelete={(canvas) => {
              rememberFocus();
              setDeleteDialogCanvas(canvas);
            }}
            onRestore={(canvas) => restore(canvas.id)}
            onExportDamaged={exportDamaged}
            onToggleDeleted={() => setShowDeleted((value) => !value)}
          />
        </div>
        {nameDialog && (
          <LocalCanvasNameDialog
            dialog={nameDialog}
            error={dialogError}
            disabled={busy}
            onCancel={() => {
              if (!inFlight.current) {
                closeDialog();
              }
            }}
            onSubmit={submitName}
          />
        )}
        {deleteDialogCanvas && (
          <LocalCanvasDeleteDialog
            canvas={deleteDialogCanvas}
            error={dialogError}
            disabled={busy}
            onCancel={() => {
              if (!inFlight.current) {
                closeDialog();
              }
            }}
            onConfirm={remove}
          />
        )}
      </>
    );
  },
);
