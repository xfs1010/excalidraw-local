import {
  clearAppStateForLocalStorage,
  getDefaultAppState,
} from "@excalidraw/excalidraw/appState";
import { isInitializedImageElement } from "@excalidraw/element";
import { getSceneVersion } from "@excalidraw/element";

import cloneDeep from "lodash/cloneDeep";
import isEqual from "lodash/isEqual";

import type { ImportedDataState } from "@excalidraw/excalidraw/data/types";
import type { ExcalidrawElement, FileId } from "@excalidraw/element/types";
import type { AppState, BinaryFiles } from "@excalidraw/excalidraw/types";

import { STORAGE_KEYS } from "../app_constants";

import {
  persistWindowDraft,
  claimLegacyDraft,
  readWindowDraft,
  clearWindowDraft,
  forgetAnonymousId,
  ownAnonymousRecord,
  readAnonymousId,
  rememberAnonymousId,
} from "./localCanvasDrafts";

import { LocalData } from "./LocalData";
import {
  canvasTransaction,
  DEFAULT_LOCAL_CANVAS_NAME,
  directory,
  insertCanvas,
  sameDocument,
  scenes,
  readRequest,
} from "./localCanvasDatabase";
import { importFromLocalStorage } from "./localStorage";

import type { WindowDraft } from "./localCanvasDrafts";

export type LocalCanvasId = string & { _brand: "LocalCanvasId" };

export type LocalCanvasMetadata = {
  id: LocalCanvasId;
  name: string;
  created: number;
  updated: number;
  lastOpened: number;
  sceneVersion: number;
  revision?: number;
  deleted?: boolean;
  migrationIssue?: string;
};

export type LocalCanvasData = Pick<
  ImportedDataState,
  "elements" | "appState" | "files"
>;

export const LOCAL_CANVAS_ACTIVE_CHANGE_EVENT =
  "excalidraw-local-canvas-active-change";

type CreateCanvasOptions = {
  activate?: boolean;
  id?: LocalCanvasId;
  name?: string;
  data?: LocalCanvasData;
};

type SaveCanvasOptions = {
  id: LocalCanvasId;
  name?: string;
  data: LocalCanvasData;
  baseVersion?: number | null;
  invalidationToken?: number;
};

type QueueSaveCanvasOptions = {
  id: LocalCanvasId;
  data: LocalCanvasData;
};

type PendingLocalCanvasSave = WindowDraft & {
  canvasId: LocalCanvasId;
  invalidationToken: number;
};

const externalMarker = "excalidraw-external-return";
const sessionSelection = STORAGE_KEYS.LOCAL_STORAGE_ACTIVE_CANVAS;
export const LOCAL_CANVAS_SAVE_NOTICE = "excalidraw-local-save-notice";

type SaveNotice = {
  message: string;
  failed?: boolean;
  originalId?: LocalCanvasId;
};
let saveNotice: SaveNotice | null = null;
const notifySave = (
  message: string,
  options: Omit<SaveNotice, "message"> = { failed: true },
) => {
  saveNotice = { message, ...options };
  window.dispatchEvent(
    new CustomEvent(LOCAL_CANVAS_SAVE_NOTICE, { detail: saveNotice }),
  );
};

export { DEFAULT_LOCAL_CANVAS_NAME };

const LOCAL_CANVAS_AUTOSAVE_TIMEOUT = 500;
const LOCAL_CANVAS_VERSION_STORAGE_PREFIX = `${STORAGE_KEYS.VERSION_LOCAL_CANVAS}:`;
const LOCAL_CANVAS_DELETED_VERSION_STORAGE_PREFIX = `${STORAGE_KEYS.VERSION_LOCAL_CANVAS}:deleted:`;

type LocalCanvasVersionSignal = {
  id: LocalCanvasId;
  timestamp: number;
};

const LOCAL_CANVAS_STATE_VERSIONS = new Map<LocalCanvasId, number>();
const LOCAL_CANVAS_SAVE_INVALIDATION_TOKENS = new Map<LocalCanvasId, number>();

const createLocalCanvasId = () => {
  if (globalThis.crypto?.randomUUID) {
    return globalThis.crypto.randomUUID() as LocalCanvasId;
  }

  const buffer = new Uint8Array(16);
  globalThis.crypto.getRandomValues(buffer);

  return Array.from(buffer, (byte) => byte.toString(16).padStart(2, "0")).join(
    "",
  ) as LocalCanvasId;
};

const normalizeCanvasData = (data?: LocalCanvasData): LocalCanvasData => ({
  elements: data?.elements || [],
  appState: clearAppStateForLocalStorage(
    data?.appState ?? getDefaultAppState(),
  ),
  files: data?.files || {},
});

// The editor can mutate an element in place during a drag while IndexedDB is pending.
export const snapshotLocalCanvasData = (
  data?: LocalCanvasData,
): LocalCanvasData => cloneDeep(normalizeCanvasData(data));

const getCanvasSceneVersion = (data: LocalCanvasData) =>
  getSceneVersion((data.elements || []) as readonly ExcalidrawElement[]);

const getImageFileIds = (elements: readonly ExcalidrawElement[]) =>
  elements.reduce((fileIds, element) => {
    if (isInitializedImageElement(element)) {
      fileIds.push(element.fileId);
    }
    return fileIds;
  }, [] as FileId[]);

export const getReferencedLocalCanvasFiles = (
  elements: readonly ExcalidrawElement[],
  files: BinaryFiles,
) => {
  const referencedFiles: BinaryFiles = {};

  for (const fileId of getImageFileIds(elements)) {
    if (files[fileId]) {
      referencedFiles[fileId] = files[fileId];
    }
  }

  return referencedFiles;
};

export const createLocalCanvasData = (
  elements: readonly ExcalidrawElement[],
  appState: AppState,
  files: BinaryFiles,
): LocalCanvasData => ({
  elements,
  appState,
  files: getReferencedLocalCanvasFiles(elements, files),
});

const preserveReferencedFiles = (
  data: LocalCanvasData,
  existingData?: LocalCanvasData | null,
) => {
  const canvasData = normalizeCanvasData(data);
  const preservedFiles = existingData
    ? getReferencedLocalCanvasFiles(
        (canvasData.elements || []) as readonly ExcalidrawElement[],
        normalizeCanvasData(existingData).files || {},
      )
    : {};

  return {
    ...canvasData,
    files: {
      ...preservedFiles,
      ...canvasData.files,
    },
  };
};

const readMigrationFlag = () => {
  try {
    return localStorage.getItem(STORAGE_KEYS.LOCAL_STORAGE_CANVAS_MIGRATED);
  } catch (error: any) {
    console.error(error);
    return null;
  }
};

const writeMigrationFlag = () => {
  try {
    localStorage.setItem(STORAGE_KEYS.LOCAL_STORAGE_CANVAS_MIGRATED, "true");
  } catch (error: any) {
    console.error(error);
  }
};

const isValidTimestamp = (timestamp: unknown): timestamp is number =>
  typeof timestamp === "number" && Number.isFinite(timestamp);

const getLocalCanvasVersionStorageKey = (id: LocalCanvasId) =>
  `${LOCAL_CANVAS_VERSION_STORAGE_PREFIX}${id}`;

const getLocalCanvasDeletedVersionStorageKey = (id: LocalCanvasId) =>
  `${LOCAL_CANVAS_DELETED_VERSION_STORAGE_PREFIX}${id}`;

const readLocalCanvasVersionFromKey = (key: string) => {
  try {
    const value = localStorage.getItem(key);
    if (!value) {
      return null;
    }

    const timestamp = JSON.parse(value);
    return isValidTimestamp(timestamp) ? timestamp : null;
  } catch (error: any) {
    console.error(error);
    return null;
  }
};

const writeLocalCanvasVersionToKey = (key: string, timestamp: number) => {
  localStorage.setItem(key, JSON.stringify(timestamp));
};

const readLegacyLocalCanvasVersionSignal =
  (): LocalCanvasVersionSignal | null => {
    try {
      const value = localStorage.getItem(STORAGE_KEYS.VERSION_LOCAL_CANVAS);
      if (!value) {
        return null;
      }

      const signal = JSON.parse(value);
      if (
        !signal ||
        typeof signal.id !== "string" ||
        !isValidTimestamp(signal.timestamp)
      ) {
        return null;
      }

      return signal as LocalCanvasVersionSignal;
    } catch (error: any) {
      console.error(error);
      return null;
    }
  };

const readLocalCanvasSavedStateVersion = (id: LocalCanvasId) => {
  const version = readLocalCanvasVersionFromKey(
    getLocalCanvasVersionStorageKey(id),
  );
  if (version !== null) {
    return version;
  }

  const legacySignal = readLegacyLocalCanvasVersionSignal();
  return legacySignal?.id === id ? legacySignal.timestamp : null;
};

const readLocalCanvasDeletedStateVersion = (id: LocalCanvasId) =>
  readLocalCanvasVersionFromKey(getLocalCanvasDeletedVersionStorageKey(id));

const readLocalCanvasListVersion = () =>
  readLocalCanvasVersionFromKey(STORAGE_KEYS.VERSION_LOCAL_CANVAS_LIST);

const getNextLocalCanvasListVersionTimestamp = () =>
  Math.max(Date.now(), (readLocalCanvasListVersion() ?? -1) + 1);

const publishLocalCanvasListVersionSignal = () => {
  try {
    writeLocalCanvasVersionToKey(
      STORAGE_KEYS.VERSION_LOCAL_CANVAS_LIST,
      getNextLocalCanvasListVersionTimestamp(),
    );
  } catch (error: any) {
    console.error(error);
  }
};

const publishLocalCanvasVersionSignal = (
  id: LocalCanvasId,
  revision: number,
  applied = true,
) => {
  if (applied) {
    LOCAL_CANVAS_STATE_VERSIONS.set(id, revision);
  }
  try {
    writeLocalCanvasVersionToKey(getLocalCanvasVersionStorageKey(id), revision);
  } catch (error) {
    console.error(error);
  }
};

const getLocalCanvasSaveInvalidationToken = (id: LocalCanvasId) =>
  LOCAL_CANVAS_SAVE_INVALIDATION_TOKENS.get(id) ?? 0;

const invalidateLocalCanvasSaves = (id: LocalCanvasId) => {
  LOCAL_CANVAS_SAVE_INVALIDATION_TOKENS.set(
    id,
    getLocalCanvasSaveInvalidationToken(id) + 1,
  );
};

const isLocalCanvasDeleted = (id: LocalCanvasId) => {
  const deletedVersion = readLocalCanvasDeletedStateVersion(id);
  const savedVersion = readLocalCanvasSavedStateVersion(id);

  return (
    isValidTimestamp(deletedVersion) && deletedVersion >= (savedVersion ?? -1)
  );
};

const publishLocalCanvasDeleteSignal = (
  id: LocalCanvasId,
  revision: number,
) => {
  try {
    writeLocalCanvasVersionToKey(
      getLocalCanvasDeletedVersionStorageKey(id),
      revision,
    );
  } catch (error) {
    console.error(error);
  }
};

const markLocalCanvasVersionSynced = (
  id: LocalCanvasId,
  version = readLocalCanvasSavedStateVersion(id),
) => {
  if (isValidTimestamp(version)) {
    LOCAL_CANVAS_STATE_VERSIONS.set(id, version);
  }
};

const readLocalCanvasSyncedStateVersion = (id: LocalCanvasId) =>
  LOCAL_CANVAS_STATE_VERSIONS.get(id) ?? null;

const emitActiveCanvasChange = () => {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event(LOCAL_CANVAS_ACTIVE_CHANGE_EVENT));
  }
};

type CanvasCommit =
  | { status: "saved" | "unchanged"; metadata: LocalCanvasMetadata }
  | { status: "conflict"; revision: number }
  | { status: "deleted" | "missing" };

const assertImageFiles = (data: LocalCanvasData) => {
  for (const element of data.elements ?? []) {
    if (
      !element.isDeleted &&
      element.type === "image" &&
      (!element.fileId || !data.files?.[element.fileId]?.dataURL)
    ) {
      throw new Error("图片尚未载入，画布没有保存。请等图片载入后重试。");
    }
  }
};

export class LocalCanvasStorage {
  private static autosavePauseDepth = 0;
  private static autosaveSessionPauseDepths = new Map<LocalCanvasId, number>();
  private static activeSessionId: LocalCanvasId | null = null;
  private static pendingSave: PendingLocalCanvasSave | null = null;
  private static appliedData: LocalCanvasData | undefined;
  private static appliedName = "";
  private static anonymousDraft: WindowDraft | null = null;
  private static anonymousRecord: LocalCanvasMetadata | null = null;
  private static anonymousWriting = false;
  private static anonymousWrite = Promise.resolve();
  private static anonymousWriteFailed = false;
  private static saveChain: Promise<LocalCanvasMetadata | null> =
    Promise.resolve(null);
  private static saveTimer: ReturnType<typeof setTimeout> | null = null;

  static pauseAutosave = (id?: LocalCanvasId) => {
    if (id) {
      LocalCanvasStorage.autosaveSessionPauseDepths.set(
        id,
        (LocalCanvasStorage.autosaveSessionPauseDepths.get(id) ?? 0) + 1,
      );
      return;
    }

    LocalCanvasStorage.autosavePauseDepth += 1;
  };

  static resumeAutosave = (id?: LocalCanvasId) => {
    if (id) {
      const depth =
        (LocalCanvasStorage.autosaveSessionPauseDepths.get(id) ?? 0) - 1;
      if (depth > 0) {
        LocalCanvasStorage.autosaveSessionPauseDepths.set(id, depth);
      } else {
        LocalCanvasStorage.autosaveSessionPauseDepths.delete(id);
      }
      return;
    }

    LocalCanvasStorage.autosavePauseDepth = Math.max(
      0,
      LocalCanvasStorage.autosavePauseDepth - 1,
    );
  };

  static isAutosavePaused = (id?: LocalCanvasId) =>
    LocalCanvasStorage.autosavePauseDepth > 0 ||
    (id
      ? (LocalCanvasStorage.autosaveSessionPauseDepths.get(id) ?? 0) > 0
      : false);

  static getActiveSessionId = () => LocalCanvasStorage.activeSessionId;

  static isActiveSession = (id: LocalCanvasId) =>
    LocalCanvasStorage.activeSessionId === id;

  static getSavedStateVersion = (id: LocalCanvasId) =>
    readLocalCanvasSavedStateVersion(id);

  static isSavedStateDeleted = (id: LocalCanvasId) => isLocalCanvasDeleted(id);

  static isSavedStateVersionKey = (key: string | null) =>
    key === STORAGE_KEYS.VERSION_LOCAL_CANVAS ||
    (key?.startsWith(LOCAL_CANVAS_VERSION_STORAGE_PREFIX) === true &&
      key?.startsWith(LOCAL_CANVAS_DELETED_VERSION_STORAGE_PREFIX) !== true);

  static isDeletedStateVersionKey = (key: string | null) =>
    key?.startsWith(LOCAL_CANVAS_DELETED_VERSION_STORAGE_PREFIX) === true;

  static isCanvasListVersionKey = (key: string | null) =>
    key === STORAGE_KEYS.VERSION_LOCAL_CANVAS_LIST;

  static isLocalCanvasVersionKey = (key: string | null) =>
    LocalCanvasStorage.isSavedStateVersionKey(key) ||
    LocalCanvasStorage.isDeletedStateVersionKey(key) ||
    LocalCanvasStorage.isCanvasListVersionKey(key);

  static isSavedStateNewer = (
    id: LocalCanvasId,
    version = readLocalCanvasSavedStateVersion(id),
  ) => {
    return (
      isValidTimestamp(version) &&
      version > (LOCAL_CANVAS_STATE_VERSIONS.get(id) ?? -1)
    );
  };

  static markSavedStateSynced = (
    id: LocalCanvasId,
    version?: number | null,
  ) => {
    markLocalCanvasVersionSynced(id, version);
  };

  private static clearSaveTimer = () => {
    if (LocalCanvasStorage.saveTimer) {
      clearTimeout(LocalCanvasStorage.saveTimer);
      LocalCanvasStorage.saveTimer = null;
    }
  };

  static discardPendingSave = (id?: LocalCanvasId) => {
    if (!LocalCanvasStorage.pendingSave) {
      if (id) {
        invalidateLocalCanvasSaves(id);
      }
      return;
    }

    if (!id || LocalCanvasStorage.pendingSave.canvasId === id) {
      invalidateLocalCanvasSaves(LocalCanvasStorage.pendingSave.canvasId);
    } else {
      invalidateLocalCanvasSaves(id);
    }

    if (!id || LocalCanvasStorage.pendingSave.canvasId === id) {
      LocalCanvasStorage.pendingSave = null;
      LocalCanvasStorage.clearSaveTimer();
    }
  };

  static getActiveId = () => {
    try {
      return localStorage.getItem(
        STORAGE_KEYS.LOCAL_STORAGE_ACTIVE_CANVAS,
      ) as LocalCanvasId | null;
    } catch (error: any) {
      console.error(error);
      return null;
    }
  };

  static setActiveId = (id: LocalCanvasId | null) => {
    LocalCanvasStorage.activeSessionId = id;
    sessionStorage.setItem(sessionSelection, id ?? "");
    if (id && !LocalCanvasStorage.shouldPreventAnonymousUnload()) {
      LocalCanvasStorage.anonymousDraft = null;
      LocalCanvasStorage.anonymousRecord = null;
      forgetAnonymousId();
    }
    if (!id) {
      LocalCanvasStorage.discardPendingSave();
    }

    try {
      if (id) {
        localStorage.setItem(STORAGE_KEYS.LOCAL_STORAGE_ACTIVE_CANVAS, id);
      } else {
        localStorage.removeItem(STORAGE_KEYS.LOCAL_STORAGE_ACTIVE_CANVAS);
      }
      emitActiveCanvasChange();
    } catch (error: any) {
      console.error(error);
    }
  };

  static detachActiveSession = (id?: LocalCanvasId) => {
    if (id && LocalCanvasStorage.activeSessionId !== id) {
      return;
    }

    LocalCanvasStorage.discardPendingSave(id);
    LocalCanvasStorage.activeSessionId = null;
    LocalCanvasStorage.appliedData = undefined;
    sessionStorage.setItem(sessionSelection, "");
    emitActiveCanvasChange();
  };

  static waitForPendingSaves = async () => {
    await LocalCanvasStorage.saveChain.catch((error) => {
      console.error(error);
      return null;
    });
  };

  private static listByDeletion = async (deleted: boolean) => {
    const all: LocalCanvasMetadata[] = await canvasTransaction(
      "readonly",
      (tx) => readRequest(tx.objectStore(directory).getAll()),
    );
    return all
      .filter((item) => Boolean(item.deleted) === deleted)
      .sort((a, b) => b.created - a.created || a.id.localeCompare(b.id));
  };

  static list = () => LocalCanvasStorage.listByDeletion(false);
  static listDeleted = () => LocalCanvasStorage.listByDeletion(true);

  static getMetadata = (id: LocalCanvasId) =>
    canvasTransaction(
      "readonly",
      (tx) =>
        readRequest<LocalCanvasMetadata | undefined>(
          tx.objectStore(directory).get(id),
        ),
      [directory],
    );

  static loadRecord = (id: LocalCanvasId) =>
    canvasTransaction("readonly", async (tx) => {
      const metadata: LocalCanvasMetadata | undefined = await readRequest(
        tx.objectStore(directory).get(id),
      );
      if (!metadata || metadata.deleted) {
        return null;
      }
      const data: LocalCanvasData | undefined = await readRequest(
        tx.objectStore(scenes).get(id),
      );
      if (!data) {
        throw new Error(
          metadata.migrationIssue || "找不到画布正文，原记录已保留。",
        );
      }
      return { metadata, data: normalizeCanvasData(data) };
    });

  static load = async (id: LocalCanvasId) =>
    (await LocalCanvasStorage.loadRecord(id))?.data ?? null;

  static getSaveNotice = () => saveNotice;

  static bindLoaded = (
    id: LocalCanvasId,
    revision?: number,
    data?: LocalCanvasData,
    name?: string,
  ) => {
    if (LocalCanvasStorage.activeSessionId !== id) {
      saveNotice = null;
    }
    LocalCanvasStorage.setActiveId(id);
    if (revision !== undefined) {
      markLocalCanvasVersionSynced(id, revision);
    }
    LocalCanvasStorage.appliedData = data && snapshotLocalCanvasData(data);
    LocalCanvasStorage.appliedName = name ?? "";
  };

  static rememberRendered = (id: LocalCanvasId, data: LocalCanvasData) => {
    if (
      LocalCanvasStorage.isActiveSession(id) &&
      !LocalCanvasStorage.hasPending()
    ) {
      LocalCanvasStorage.appliedData = snapshotLocalCanvasData(data);
    }
  };

  static isExternalScene = () =>
    sessionStorage.getItem(externalMarker) !== null;

  static enterExternalScene = async () => {
    if (!LocalCanvasStorage.isExternalScene()) {
      await LocalCanvasStorage.flushSave();
      if (
        !LocalCanvasStorage.activeSessionId &&
        LocalCanvasStorage.anonymousDraft
      ) {
        await LocalCanvasStorage.saveAnonymous(
          LocalCanvasStorage.anonymousDraft.data,
        );
      }
      sessionStorage.setItem(
        externalMarker,
        LocalCanvasStorage.activeSessionId ?? "",
      );
    }
    LocalCanvasStorage.activeSessionId = null;
    LocalCanvasStorage.appliedData = undefined;
    emitActiveCanvasChange();
  };

  static leaveExternalScene = () => {
    const returning = sessionStorage.getItem(externalMarker);
    if (returning !== null) {
      sessionStorage.setItem(sessionSelection, returning);
      sessionStorage.removeItem(externalMarker);
      emitActiveCanvasChange();
    }
  };

  static finishExternalSave = () => {
    sessionStorage.removeItem(externalMarker);
    window.history.replaceState({}, "", window.location.pathname);
    emitActiveCanvasChange();
  };

  static loadAnonymous = async () => {
    const id = await readAnonymousId();
    const record = id && (await LocalCanvasStorage.loadRecord(id));
    LocalCanvasStorage.anonymousRecord = record ? record.metadata : null;
    LocalCanvasStorage.anonymousDraft = null;
    if (record && id) {
      await ownAnonymousRecord(id);
      LocalCanvasStorage.anonymousDraft = {
        canvasId: null,
        baseVersion: record.metadata.revision ?? null,
        copyId: id,
        name: record.metadata.name,
        data: record.data,
      };
      return record.data;
    }
    const legacy = importFromLocalStorage();
    if (
      !legacy.elements.length &&
      sameDocument(normalizeCanvasData(), legacy)
    ) {
      return normalizeCanvasData();
    }
    const files: BinaryFiles = {};
    const ids = getImageFileIds(legacy.elements);
    if (ids.length) {
      const loaded = await LocalData.fileStorage.getFiles(ids);
      for (const file of loaded.loadedFiles) {
        files[file.id] = file;
      }
      if (loaded.erroredFiles.size) {
        notifySave("旧草稿的部分图片无法读取，已保留可用内容和原始记录。");
      }
    }
    const claimed = await claimLegacyDraft({
      canvasId: null,
      baseVersion: null,
      name: "",
      copyId: createLocalCanvasId(),
      data: { ...legacy, files },
    });
    LocalCanvasStorage.anonymousDraft = claimed;
    if (claimed) {
      LocalCanvasStorage.anonymousRecord = (await LocalCanvasStorage.loadRecord(
        claimed.copyId,
      ))!.metadata;
      publishLocalCanvasListVersionSignal();
    }
    return claimed?.data ?? normalizeCanvasData();
  };

  static shouldPreventAnonymousUnload = () =>
    LocalCanvasStorage.anonymousWriting ||
    LocalCanvasStorage.anonymousWriteFailed;

  static flushAnonymous = async () => {
    let write;
    do {
      write = LocalCanvasStorage.anonymousWrite;
      await write;
    } while (write !== LocalCanvasStorage.anonymousWrite);
  };

  static saveAnonymous = (data: LocalCanvasData, confirm = false) => {
    const previous = LocalCanvasStorage.anonymousDraft;
    if (
      !confirm &&
      !LocalCanvasStorage.anonymousWriteFailed &&
      sameDocument(previous?.data ?? normalizeCanvasData(), data)
    ) {
      return LocalCanvasStorage.anonymousWrite;
    }
    const draft = {
      canvasId: null,
      baseVersion: null,
      name: "",
      copyId: createLocalCanvasId(),
      data: snapshotLocalCanvasData(data),
    };
    LocalCanvasStorage.anonymousDraft = draft;
    LocalCanvasStorage.anonymousWriteFailed = false;
    LocalCanvasStorage.anonymousWriting = true;
    LocalCanvasStorage.anonymousWrite = LocalCanvasStorage.anonymousWrite
      .catch(() => {})
      .then(async () => {
        // Intermediate drag frames can be replaced until their transaction starts.
        if (LocalCanvasStorage.anonymousDraft !== draft) {
          return;
        }
        assertImageFiles(draft.data);
        const original = LocalCanvasStorage.anonymousRecord;
        let saved: LocalCanvasMetadata | undefined;
        if (original && (await ownAnonymousRecord(original.id))) {
          const result = await LocalCanvasStorage.commitCanvas({
            id: original.id,
            baseVersion: original.revision,
            data: draft.data,
          });
          if ("metadata" in result) {
            saved = result.metadata;
          }
        } else if (original && confirm) {
          const current = await LocalCanvasStorage.loadRecord(original.id);
          if (current && sameDocument(current.data, draft.data)) {
            saved = current.metadata;
          }
        }
        if (!saved) {
          saved = await LocalCanvasStorage.create({
            id: draft.copyId,
            data: draft.data,
            activate: false,
          });
          await ownAnonymousRecord(saved.id, true);
        }
        LocalCanvasStorage.anonymousRecord = saved;
        rememberAnonymousId(saved.id);
      })
      .then(
        () => {
          if (LocalCanvasStorage.anonymousDraft === draft) {
            LocalCanvasStorage.anonymousWriting = false;
          }
        },
        (error) => {
          if (LocalCanvasStorage.anonymousDraft === draft) {
            LocalCanvasStorage.anonymousWriting = false;
            LocalCanvasStorage.anonymousWriteFailed = true;
            notifySave("当前草稿尚未保存，请重试或导出画布。");
          }
          throw error;
        },
      );
    LocalCanvasStorage.anonymousWrite.catch(() => {});
    return LocalCanvasStorage.anonymousWrite;
  };

  static saveAnonymousAsCanvas = async (data: LocalCanvasData) => {
    await LocalCanvasStorage.saveAnonymous(data, true);
    await LocalCanvasStorage.flushAnonymous();
    const saved = LocalCanvasStorage.anonymousRecord!;
    LocalCanvasStorage.bindLoaded(
      saved.id,
      saved.revision,
      LocalCanvasStorage.anonymousDraft?.data ?? data,
      saved.name,
    );
    return saved;
  };

  static loadActive = async (current = () => true) => {
    const selected = sessionStorage.getItem(sessionSelection);
    const id =
      selected === null && !(await readAnonymousId())
        ? LocalCanvasStorage.getActiveId()
        : (selected as LocalCanvasId | null);
    if (!id) {
      await canvasTransaction("readonly", async () => null);
      if (current()) {
        sessionStorage.setItem(sessionSelection, "");
      }
      return null;
    }
    const [record, draft] = await Promise.all([
      LocalCanvasStorage.loadRecord(id),
      readWindowDraft(id),
    ]);
    if (!current()) {
      return null;
    }
    if (draft) {
      LocalCanvasStorage.bindLoaded(
        id,
        draft.baseVersion ?? undefined,
        record?.data,
        draft.name,
      );
      LocalCanvasStorage.pendingSave = {
        ...draft,
        canvasId: id,
        invalidationToken: getLocalCanvasSaveInvalidationToken(id),
      };
      try {
        const metadata = await LocalCanvasStorage.flushSave();
        if (metadata) {
          return { id: metadata.id, data: draft.data };
        }
      } catch {
        notifySave("已找回未保存的草稿。请重试保存或导出画布。");
        return { id, data: draft.data };
      }
    }
    if (!record) {
      LocalCanvasStorage.detachActiveSession();
      return null;
    }
    LocalCanvasStorage.bindLoaded(
      id,
      record.metadata.revision,
      record.data,
      record.metadata.name,
    );
    return { id, data: record.data };
  };

  static create = async ({
    id = createLocalCanvasId(),
    name,
    data,
    activate = true,
  }: CreateCanvasOptions = {}) => {
    const canvasData = snapshotLocalCanvasData(data);
    assertImageFiles(canvasData);
    const metadata = await canvasTransaction("readwrite", async (tx) => {
      const records = tx.objectStore(directory);
      const existing: LocalCanvasMetadata | undefined = await readRequest(
        records.get(id),
      );
      if (existing) {
        const stored = await readRequest(tx.objectStore(scenes).get(id));
        if (!existing.deleted && isEqual(stored, canvasData)) {
          return existing;
        }
        throw new Error("同一画布标识已有其他内容，请另存。");
      }
      return insertCanvas(tx, id, canvasData, name);
    });
    publishLocalCanvasVersionSignal(id, metadata.revision!);
    publishLocalCanvasListVersionSignal();
    if (activate) {
      LocalCanvasStorage.bindLoaded(
        id,
        metadata.revision,
        canvasData,
        metadata.name,
      );
    }
    return metadata;
  };

  static commitCanvas = async ({
    id,
    name,
    data,
    baseVersion,
    invalidationToken,
  }: SaveCanvasOptions): Promise<CanvasCommit> => {
    const submitted = snapshotLocalCanvasData(data);
    const result = await canvasTransaction<CanvasCommit>(
      "readwrite",
      async (tx) => {
        const records = tx.objectStore(directory);
        const bodies = tx.objectStore(scenes);
        const metadata: LocalCanvasMetadata | undefined = await readRequest(
          records.get(id),
        );
        if (!metadata) {
          return { status: "missing" };
        }
        if (metadata.deleted) {
          return { status: "deleted" };
        }
        const current: LocalCanvasData | undefined = await readRequest(
          bodies.get(id),
        );
        if (!current) {
          return { status: "missing" };
        }
        const canvasData = preserveReferencedFiles(submitted, current);
        const nextName = name?.trim() || metadata.name;
        if (metadata.name === nextName && isEqual(current, canvasData)) {
          return { status: "unchanged", metadata };
        }
        if (
          (baseVersion !== undefined && baseVersion !== metadata.revision) ||
          (invalidationToken !== undefined &&
            invalidationToken !== getLocalCanvasSaveInvalidationToken(id))
        ) {
          return { status: "conflict", revision: metadata.revision! };
        }
        assertImageFiles(canvasData);
        const next = {
          ...metadata,
          name: nextName,
          updated: Date.now(),
          revision: metadata.revision! + 1,
          sceneVersion: getCanvasSceneVersion(canvasData),
        };
        bodies.put(canvasData, id);
        records.put(next, id);
        return { status: "saved", metadata: next };
      },
    );
    if (result.status === "saved") {
      publishLocalCanvasVersionSignal(id, result.metadata.revision!);
      publishLocalCanvasListVersionSignal();
    }
    return result;
  };

  static save = async (options: SaveCanvasOptions) => {
    const result = await LocalCanvasStorage.commitCanvas(options);
    return "metadata" in result ? result.metadata : null;
  };

  static saveActive = async (data: LocalCanvasData) => {
    const id = LocalCanvasStorage.getActiveSessionId();
    if (!id) {
      return null;
    }

    return LocalCanvasStorage.saveIfSynced({ id, data });
  };

  static saveIfSynced = async ({ id, name, data }: SaveCanvasOptions) => {
    return LocalCanvasStorage.save({
      id,
      name,
      data,
      baseVersion: readLocalCanvasSyncedStateVersion(id),
      invalidationToken: getLocalCanvasSaveInvalidationToken(id),
    });
  };

  static hasPending = () => Boolean(LocalCanvasStorage.pendingSave);

  static queueSave = ({ id, data }: QueueSaveCanvasOptions) => {
    if (
      LocalCanvasStorage.isAutosavePaused(id) ||
      !LocalCanvasStorage.isActiveSession(id)
    ) {
      return null;
    }
    const previous = LocalCanvasStorage.pendingSave;
    if (sameDocument(previous?.data ?? LocalCanvasStorage.appliedData, data)) {
      return id;
    }
    const draft: PendingLocalCanvasSave = {
      canvasId: id,
      data: snapshotLocalCanvasData(data),
      name: previous?.name || LocalCanvasStorage.appliedName,
      copyId: previous?.copyId ?? createLocalCanvasId(),
      baseVersion:
        previous?.baseVersion ?? readLocalCanvasSyncedStateVersion(id),
      invalidationToken: getLocalCanvasSaveInvalidationToken(id),
    };
    LocalCanvasStorage.pendingSave = draft;
    persistWindowDraft(draft).catch(() =>
      notifySave("草稿尚未保存，请重试或导出画布。"),
    );
    LocalCanvasStorage.clearSaveTimer();
    LocalCanvasStorage.saveTimer = setTimeout(() => {
      LocalCanvasStorage.flushSave().catch(() =>
        notifySave("保存失败，已保留当前画布。请重试或导出。"),
      );
    }, LOCAL_CANVAS_AUTOSAVE_TIMEOUT);
    return id;
  };

  static queueSaveActive = (data: LocalCanvasData) => {
    const id = LocalCanvasStorage.activeSessionId;
    return id ? LocalCanvasStorage.queueSave({ id, data }) : null;
  };

  static flushSave = async () => {
    LocalCanvasStorage.clearSaveTimer();
    if (!LocalCanvasStorage.pendingSave) {
      return LocalCanvasStorage.saveChain;
    }
    LocalCanvasStorage.saveChain = LocalCanvasStorage.saveChain
      .catch(() => null)
      .then(async () => {
        let metadata: LocalCanvasMetadata | null = null;
        while (LocalCanvasStorage.pendingSave) {
          const draft = LocalCanvasStorage.pendingSave;
          const id = draft.canvasId;
          if (
            draft.invalidationToken !== getLocalCanvasSaveInvalidationToken(id)
          ) {
            return null;
          }
          const result = await LocalCanvasStorage.commitCanvas({
            id,
            data: draft.data,
            baseVersion: draft.baseVersion,
            invalidationToken: draft.invalidationToken,
          });
          if (
            draft.invalidationToken !== getLocalCanvasSaveInvalidationToken(id)
          ) {
            return null;
          }
          if ("metadata" in result) {
            metadata = result.metadata;
          } else {
            const original = await LocalCanvasStorage.loadRecord(id);
            const name =
              original?.metadata.name ||
              draft.name ||
              DEFAULT_LOCAL_CANVAS_NAME;
            metadata = await LocalCanvasStorage.create({
              id: draft.copyId,
              name: `${name}（恢复副本）`,
              data: draft.data,
              activate: false,
            });
          }
          if (LocalCanvasStorage.isActiveSession(id)) {
            LocalCanvasStorage.bindLoaded(
              metadata.id,
              metadata.revision,
              draft.data,
              metadata.name,
            );
          }
          if (metadata.id !== id) {
            const saved = `编辑已保存在「${metadata.name}」。`;
            if (result.status === "conflict") {
              notifySave(`${saved}其他窗口已修改原件。`, { originalId: id });
            } else if (result.status === "deleted") {
              notifySave(`${saved}原件可在“最近删除”中恢复。`, {});
            } else {
              notifySave(`${saved}原件已无法打开。`, {});
            }
          } else if (saveNotice?.failed) {
            saveNotice = null;
          }
          const next = LocalCanvasStorage.pendingSave;
          if (next === draft) {
            LocalCanvasStorage.pendingSave = null;
            await clearWindowDraft(id, draft.copyId);
          } else if (
            next &&
            next.canvasId === id &&
            next.baseVersion === draft.baseVersion
          ) {
            next.canvasId = metadata.id;
            next.baseVersion = metadata.revision ?? null;
            next.name = metadata.name;
            next.invalidationToken = getLocalCanvasSaveInvalidationToken(
              metadata.id,
            );
            await persistWindowDraft(next);
            if (next.canvasId !== id) {
              await clearWindowDraft(id, draft.copyId);
            }
          }
        }
        return metadata;
      });
    return LocalCanvasStorage.saveChain;
  };

  static saveCurrent = async (id: LocalCanvasId, data: LocalCanvasData) => {
    if (!LocalCanvasStorage.isActiveSession(id)) {
      throw new Error("画布已切换，请在当前画布上重试。");
    }
    LocalCanvasStorage.queueSave({ id, data });
    if (LocalCanvasStorage.hasPending()) {
      const metadata = await LocalCanvasStorage.flushSave();
      if (metadata) {
        return { metadata, recovered: metadata.id !== id };
      }
    }
    const current = await LocalCanvasStorage.loadRecord(id);
    if (!current) {
      throw new Error("原画布已被移除，请保留当前内容并另存。");
    }
    return { metadata: current.metadata, recovered: false };
  };

  private static changeMetadata = async (
    id: LocalCanvasId,
    operation: "rename" | "touch" | "delete" | "restore",
    expectedRevision?: number,
    name?: string,
  ) => {
    const entry = await canvasTransaction("readwrite", async (tx) => {
      const records = tx.objectStore(directory);
      const current: LocalCanvasMetadata | undefined = await readRequest(
        records.get(id),
      );
      if (!current) {
        throw new Error("找不到这张画布。");
      }
      if (
        expectedRevision !== undefined &&
        current.revision !== expectedRevision
      ) {
        throw new Error("画布已在其他窗口更改，请重新确认。");
      }
      if (current.deleted && operation !== "restore") {
        throw new Error("这张画布已删除，可在最近删除中恢复。");
      }
      if (operation === "restore" && !current.deleted) {
        return current;
      }
      const next = { ...current };
      if (operation === "touch") {
        next.lastOpened = Date.now();
      } else {
        next.revision = current.revision! + 1;
        next.updated = Date.now();
        if (operation === "rename") {
          next.name = name?.trim() || current.name;
        } else {
          next.deleted = operation === "delete";
        }
      }
      records.put(next, id);
      return next;
    });
    if (operation === "delete") {
      publishLocalCanvasDeleteSignal(id, entry.revision!);
    } else if (operation !== "touch") {
      const applied =
        operation === "rename" &&
        readLocalCanvasSyncedStateVersion(id) === entry.revision! - 1;
      publishLocalCanvasVersionSignal(id, entry.revision!, applied);
    }
    publishLocalCanvasListVersionSignal();
    return entry;
  };

  static rename = (
    id: LocalCanvasId,
    name: string,
    expectedRevision?: number,
  ) => LocalCanvasStorage.changeMetadata(id, "rename", expectedRevision, name);
  static touch = (id: LocalCanvasId) =>
    LocalCanvasStorage.changeMetadata(id, "touch");
  static restore = (id: LocalCanvasId) =>
    LocalCanvasStorage.changeMetadata(id, "restore");

  static delete = async (id: LocalCanvasId, expectedRevision?: number) => {
    await LocalCanvasStorage.changeMetadata(id, "delete", expectedRevision);
    LocalCanvasStorage.discardPendingSave(id);
    const canvases = await LocalCanvasStorage.list();
    const activeId = LocalCanvasStorage.getActiveId();
    const activeSessionId = LocalCanvasStorage.getActiveSessionId();

    if (!canvases.length) {
      writeMigrationFlag();
    }
    if (
      activeSessionId !== id &&
      (!activeId || canvases.some((canvas) => canvas.id === activeId))
    ) {
      return;
    }
    // A migrated directory entry may have no body. Keep it available for
    // recovery, and only select a drawing the editor can actually open.
    const next = await canvasTransaction(
      "readonly",
      async (tx) => {
        const bodies = tx.objectStore(scenes);
        for (const canvas of canvases) {
          if ((await readRequest(bodies.getKey(canvas.id))) !== undefined) {
            return canvas.id;
          }
        }
        return null;
      },
      [scenes],
    );
    const lastOpened = activeSessionId ?? next;
    if (activeSessionId === id) {
      LocalCanvasStorage.setActiveId(next);
    } else if (lastOpened) {
      localStorage.setItem(
        STORAGE_KEYS.LOCAL_STORAGE_ACTIVE_CANVAS,
        lastOpened,
      );
    } else {
      localStorage.removeItem(STORAGE_KEYS.LOCAL_STORAGE_ACTIVE_CANVAS);
    }
  };

  static ensureMigratedFromSingleton = async () => {
    // A failed edit must not hide other saved canvases when this panel opens.
    await LocalCanvasStorage.anonymousWrite.catch(() => {});
    const canvases = await LocalCanvasStorage.list();
    if (canvases.length) {
      return (
        LocalCanvasStorage.getActiveSessionId() ??
        canvases.find(
          (entry) => entry.id === LocalCanvasStorage.anonymousRecord?.id,
        )?.id ??
        null
      );
    }

    if (LocalCanvasStorage.anonymousWriteFailed || readMigrationFlag()) {
      return null;
    }

    const localData = importFromLocalStorage();
    const elements = (localData.elements || []) as ExcalidrawElement[];
    const files: BinaryFiles = {};
    const fileIds = getImageFileIds(elements).filter((id) => !files[id]);

    if (fileIds.length) {
      const { loadedFiles } = await LocalData.fileStorage.getFiles(fileIds);
      for (const file of loadedFiles) {
        files[file.id] = file;
      }
    }

    const metadata = await LocalCanvasStorage.create({
      id: "legacy-singleton" as LocalCanvasId,
      name: DEFAULT_LOCAL_CANVAS_NAME,
      data: {
        elements,
        appState: localData.appState as Partial<AppState>,
        files,
      },
    });

    writeMigrationFlag();
    return metadata.id;
  };
}
