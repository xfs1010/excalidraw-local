import {
  clearAppStateForLocalStorage,
  getDefaultAppState,
} from "@excalidraw/excalidraw/appState";
import { isInitializedImageElement } from "@excalidraw/element";
import { getSceneVersion } from "@excalidraw/element";
import { createStore, del, entries, get, set } from "idb-keyval";
import isEqual from "lodash/isEqual";

import type { ImportedDataState } from "@excalidraw/excalidraw/data/types";
import type { ExcalidrawElement, FileId } from "@excalidraw/element/types";
import type { AppState, BinaryFiles } from "@excalidraw/excalidraw/types";

import { STORAGE_KEYS } from "../app_constants";

import { LocalData } from "./LocalData";
import { importFromLocalStorage } from "./localStorage";

export type LocalCanvasId = string & { _brand: "LocalCanvasId" };

export type LocalCanvasMetadata = {
  id: LocalCanvasId;
  name: string;
  created: number;
  updated: number;
  lastOpened: number;
  sceneVersion: number;
};

export type LocalCanvasData = Pick<
  ImportedDataState,
  "elements" | "appState" | "files"
>;

export const LOCAL_CANVAS_ACTIVE_CHANGE_EVENT =
  "excalidraw-local-canvas-active-change";

type CreateCanvasOptions = {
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

type PendingLocalCanvasSave = QueueSaveCanvasOptions & {
  baseVersion: number | null;
  invalidationToken: number;
};

export const DEFAULT_LOCAL_CANVAS_NAME = "未命名画布";

const LOCAL_CANVAS_AUTOSAVE_TIMEOUT = 500;
const LOCAL_CANVAS_VERSION_STORAGE_PREFIX = `${STORAGE_KEYS.VERSION_LOCAL_CANVAS}:`;
const LOCAL_CANVAS_DELETED_VERSION_STORAGE_PREFIX = `${STORAGE_KEYS.VERSION_LOCAL_CANVAS}:deleted:`;

type LocalCanvasVersionSignal = {
  id: LocalCanvasId;
  timestamp: number;
};

const LOCAL_CANVAS_STATE_VERSIONS = new Map<LocalCanvasId, number>();
const LOCAL_CANVAS_SAVE_INVALIDATION_TOKENS = new Map<LocalCanvasId, number>();

const metadataStore = createStore(
  `${STORAGE_KEYS.IDB_LOCAL_CANVASES}-metadata-db`,
  `${STORAGE_KEYS.IDB_LOCAL_CANVASES}-metadata`,
);

const dataStore = createStore(
  `${STORAGE_KEYS.IDB_LOCAL_CANVASES}-data-db`,
  `${STORAGE_KEYS.IDB_LOCAL_CANVASES}-data`,
);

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
  appState: data?.appState
    ? clearAppStateForLocalStorage(data.appState as Partial<AppState>)
    : getDefaultAppState(),
  files: data?.files || {},
});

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

const getNextLocalCanvasVersionTimestamp = (id: LocalCanvasId) => {
  const savedTimestamp = (readLocalCanvasSavedStateVersion(id) ?? -1) + 1;
  const deletedTimestamp = (readLocalCanvasDeletedStateVersion(id) ?? -1) + 1;
  const localTimestamp = (LOCAL_CANVAS_STATE_VERSIONS.get(id) ?? -1) + 1;

  return Math.max(Date.now(), savedTimestamp, deletedTimestamp, localTimestamp);
};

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

const publishLocalCanvasVersionSignal = (id: LocalCanvasId) => {
  const timestamp = getNextLocalCanvasVersionTimestamp(id);

  try {
    writeLocalCanvasVersionToKey(
      getLocalCanvasVersionStorageKey(id),
      timestamp,
    );
    LOCAL_CANVAS_STATE_VERSIONS.set(id, timestamp);
  } catch (error: any) {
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

const publishLocalCanvasDeleteSignal = (id: LocalCanvasId) => {
  const timestamp = Math.max(
    Date.now(),
    (readLocalCanvasSavedStateVersion(id) ?? -1) + 1,
    (readLocalCanvasDeletedStateVersion(id) ?? -1) + 1,
  );

  try {
    writeLocalCanvasVersionToKey(
      getLocalCanvasDeletedVersionStorageKey(id),
      timestamp,
    );
  } catch (error: any) {
    console.error(error);
  }
};

const shouldDiscardSaveAttempt = ({
  id,
  baseVersion,
  invalidationToken,
}: Pick<SaveCanvasOptions, "id" | "baseVersion" | "invalidationToken">) => {
  if (
    invalidationToken !== undefined &&
    invalidationToken !== getLocalCanvasSaveInvalidationToken(id)
  ) {
    return true;
  }

  if (isLocalCanvasDeleted(id)) {
    return true;
  }

  if (baseVersion === undefined) {
    return false;
  }

  const currentVersion = readLocalCanvasSavedStateVersion(id);
  return (
    isValidTimestamp(currentVersion) && currentVersion > (baseVersion ?? -1)
  );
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

export class LocalCanvasStorage {
  private static autosavePauseDepth = 0;
  private static autosaveSessionPauseDepths = new Map<LocalCanvasId, number>();
  private static activeSessionId: LocalCanvasId | null = null;
  private static pendingSave: PendingLocalCanvasSave | null = null;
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

    if (!id || LocalCanvasStorage.pendingSave.id === id) {
      invalidateLocalCanvasSaves(LocalCanvasStorage.pendingSave.id);
    } else {
      invalidateLocalCanvasSaves(id);
    }

    if (!id || LocalCanvasStorage.pendingSave.id === id) {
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
    emitActiveCanvasChange();
  };

  static waitForPendingSaves = async () => {
    await LocalCanvasStorage.saveChain.catch((error) => {
      console.error(error);
      return null;
    });
  };

  static list = async () => {
    const storedEntries = (await entries(metadataStore)) as [
      LocalCanvasId,
      LocalCanvasMetadata,
    ][];

    return storedEntries
      .map(([, metadata]) => metadata)
      .filter((metadata) => !isLocalCanvasDeleted(metadata.id))
      .sort((a, b) => b.created - a.created);
  };

  static load = async (id: LocalCanvasId) => {
    if (isLocalCanvasDeleted(id)) {
      return null;
    }

    const data = await get<LocalCanvasData>(id, dataStore);
    return data ? normalizeCanvasData(data) : null;
  };

  static loadActive = async () => {
    const id = LocalCanvasStorage.getActiveId();
    if (!id) {
      return null;
    }

    const data = await LocalCanvasStorage.load(id);
    if (!data) {
      LocalCanvasStorage.setActiveId(null);
      return null;
    }

    LocalCanvasStorage.activeSessionId = id;
    markLocalCanvasVersionSynced(id);
    return { id, data };
  };

  static create = async ({ name, data }: CreateCanvasOptions = {}) => {
    const id = createLocalCanvasId();
    const now = Date.now();
    const canvasData = normalizeCanvasData(data);
    const metadata: LocalCanvasMetadata = {
      id,
      name: name?.trim() || DEFAULT_LOCAL_CANVAS_NAME,
      created: now,
      updated: now,
      lastOpened: now,
      sceneVersion: getCanvasSceneVersion(canvasData),
    };

    await set(id, canvasData, dataStore);
    await set(id, metadata, metadataStore);
    publishLocalCanvasVersionSignal(id);
    publishLocalCanvasListVersionSignal();
    LocalCanvasStorage.setActiveId(id);

    return metadata;
  };

  static save = async ({
    id,
    name,
    data,
    baseVersion,
    invalidationToken,
  }: SaveCanvasOptions) => {
    const shouldDiscardSave = () =>
      shouldDiscardSaveAttempt({ id, baseVersion, invalidationToken });

    if (shouldDiscardSave()) {
      return null;
    }

    const now = Date.now();
    const existingData = await get<LocalCanvasData>(id, dataStore);
    const canvasData = preserveReferencedFiles(data, existingData);
    const metadata = await get<LocalCanvasMetadata>(id, metadataStore);
    if (!metadata || shouldDiscardSave()) {
      return null;
    }

    const nextName = name?.trim() || metadata.name || DEFAULT_LOCAL_CANVAS_NAME;
    // Applying a cross-tab update also fires onChange. Publishing that same
    // snapshot again can invalidate a pending edit in the originating tab.
    if (nextName === metadata.name && isEqual(existingData, canvasData)) {
      return metadata;
    }

    const nextMetadata: LocalCanvasMetadata = {
      ...metadata,
      name: nextName,
      updated: now,
      lastOpened: now,
      sceneVersion: getCanvasSceneVersion(canvasData),
    };

    await set(id, canvasData, dataStore);
    if (shouldDiscardSave()) {
      return null;
    }
    await set(id, nextMetadata, metadataStore);
    if (shouldDiscardSave()) {
      return null;
    }
    publishLocalCanvasVersionSignal(id);
    publishLocalCanvasListVersionSignal();

    return nextMetadata;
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

  static queueSave = ({ id, data }: QueueSaveCanvasOptions) => {
    if (LocalCanvasStorage.isAutosavePaused(id)) {
      return null;
    }

    LocalCanvasStorage.pendingSave = {
      id,
      data,
      baseVersion: readLocalCanvasSyncedStateVersion(id),
      invalidationToken: getLocalCanvasSaveInvalidationToken(id),
    };
    LocalCanvasStorage.clearSaveTimer();
    LocalCanvasStorage.saveTimer = setTimeout(() => {
      LocalCanvasStorage.flushSave().catch((error) => {
        console.error(error);
      });
    }, LOCAL_CANVAS_AUTOSAVE_TIMEOUT);

    return id;
  };

  static queueSaveActive = (data: LocalCanvasData) => {
    const id = LocalCanvasStorage.getActiveSessionId();
    if (!id) {
      return null;
    }

    return LocalCanvasStorage.queueSave({ id, data });
  };

  static flushSave = async () => {
    LocalCanvasStorage.clearSaveTimer();
    const pendingSave = LocalCanvasStorage.pendingSave;
    LocalCanvasStorage.pendingSave = null;

    if (!pendingSave) {
      return LocalCanvasStorage.saveChain;
    }

    LocalCanvasStorage.saveChain = LocalCanvasStorage.saveChain
      .catch((error) => {
        console.error(error);
        return null;
      })
      .then(() => {
        if (shouldDiscardSaveAttempt(pendingSave)) {
          return null;
        }
        return LocalCanvasStorage.save(pendingSave);
      });

    return LocalCanvasStorage.saveChain;
  };

  static rename = async (id: LocalCanvasId, name: string) => {
    const metadata = await get<LocalCanvasMetadata>(id, metadataStore);
    if (!metadata) {
      return null;
    }

    const nextMetadata = {
      ...metadata,
      name: name.trim() || metadata.name,
      updated: Date.now(),
    };

    await set(id, nextMetadata, metadataStore);
    publishLocalCanvasListVersionSignal();
    return nextMetadata;
  };

  static touch = async (id: LocalCanvasId) => {
    const metadata = await get<LocalCanvasMetadata>(id, metadataStore);
    if (!metadata) {
      return null;
    }

    const nextMetadata = {
      ...metadata,
      lastOpened: Date.now(),
    };

    await set(id, nextMetadata, metadataStore);
    publishLocalCanvasListVersionSignal();
    LocalCanvasStorage.setActiveId(id);
    markLocalCanvasVersionSynced(id);

    return nextMetadata;
  };

  static delete = async (id: LocalCanvasId) => {
    LocalCanvasStorage.discardPendingSave(id);
    await LocalCanvasStorage.waitForPendingSaves();
    await del(id, dataStore);
    await del(id, metadataStore);
    publishLocalCanvasDeleteSignal(id);
    publishLocalCanvasListVersionSignal();

    const canvases = await LocalCanvasStorage.list();
    const activeId = LocalCanvasStorage.getActiveId();
    const activeSessionId = LocalCanvasStorage.getActiveSessionId();

    if (!canvases.length) {
      LocalCanvasStorage.setActiveId(null);
      writeMigrationFlag();
      return;
    }

    if (activeSessionId === id) {
      LocalCanvasStorage.setActiveId(canvases[0].id);
    } else if (activeId && !canvases.some((canvas) => canvas.id === activeId)) {
      localStorage.setItem(
        STORAGE_KEYS.LOCAL_STORAGE_ACTIVE_CANVAS,
        activeSessionId ?? canvases[0].id,
      );
    }
  };

  static ensureMigratedFromSingleton = async () => {
    const canvases = await LocalCanvasStorage.list();
    if (canvases.length) {
      return LocalCanvasStorage.getActiveSessionId();
    }

    if (readMigrationFlag()) {
      return null;
    }

    const localData = importFromLocalStorage();
    const elements = (localData.elements || []) as ExcalidrawElement[];
    const fileIds = getImageFileIds(elements);
    const files: BinaryFiles = {};

    if (fileIds.length) {
      const { loadedFiles } = await LocalData.fileStorage.getFiles(fileIds);
      for (const file of loadedFiles) {
        files[file.id] = file;
      }
    }

    const metadata = await LocalCanvasStorage.create({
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
