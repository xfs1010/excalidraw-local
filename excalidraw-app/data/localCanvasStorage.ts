import {
  clearAppStateForLocalStorage,
  getDefaultAppState,
} from "@excalidraw/excalidraw/appState";
import { isInitializedImageElement } from "@excalidraw/element";
import { getSceneVersion } from "@excalidraw/element";
import { createStore, del, entries, get, set } from "idb-keyval";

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
};

type QueueSaveCanvasOptions = {
  id: LocalCanvasId;
  data: LocalCanvasData;
};

type PendingLocalCanvasSave = QueueSaveCanvasOptions;

export const DEFAULT_LOCAL_CANVAS_NAME = "未命名画布";

const LOCAL_CANVAS_AUTOSAVE_TIMEOUT = 500;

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

const emitActiveCanvasChange = () => {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event(LOCAL_CANVAS_ACTIVE_CHANGE_EVENT));
  }
};

export class LocalCanvasStorage {
  private static autosavePauseDepth = 0;
  private static activeSessionId: LocalCanvasId | null = null;
  private static pendingSave: PendingLocalCanvasSave | null = null;
  private static saveChain: Promise<LocalCanvasMetadata | null> =
    Promise.resolve(null);
  private static saveTimer: ReturnType<typeof setTimeout> | null = null;

  static pauseAutosave = () => {
    LocalCanvasStorage.autosavePauseDepth += 1;
  };

  static resumeAutosave = () => {
    LocalCanvasStorage.autosavePauseDepth = Math.max(
      0,
      LocalCanvasStorage.autosavePauseDepth - 1,
    );
  };

  static isAutosavePaused = () => LocalCanvasStorage.autosavePauseDepth > 0;

  static getActiveSessionId = () => LocalCanvasStorage.activeSessionId;

  private static clearSaveTimer = () => {
    if (LocalCanvasStorage.saveTimer) {
      clearTimeout(LocalCanvasStorage.saveTimer);
      LocalCanvasStorage.saveTimer = null;
    }
  };

  private static discardPendingSave = (id?: LocalCanvasId) => {
    if (!LocalCanvasStorage.pendingSave) {
      return;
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

  static list = async () => {
    const storedEntries = (await entries(metadataStore)) as [
      LocalCanvasId,
      LocalCanvasMetadata,
    ][];

    return storedEntries
      .map(([, metadata]) => metadata)
      .sort((a, b) => b.created - a.created);
  };

  static load = async (id: LocalCanvasId) => {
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
    LocalCanvasStorage.setActiveId(id);

    return metadata;
  };

  static save = async ({ id, name, data }: SaveCanvasOptions) => {
    const now = Date.now();
    const existingData = await get<LocalCanvasData>(id, dataStore);
    const canvasData = preserveReferencedFiles(data, existingData);
    const metadata =
      (await get<LocalCanvasMetadata>(id, metadataStore)) ??
      ({
        id,
        name: name?.trim() || DEFAULT_LOCAL_CANVAS_NAME,
        created: now,
      } as LocalCanvasMetadata);

    const nextMetadata: LocalCanvasMetadata = {
      ...metadata,
      name: name?.trim() || metadata.name || DEFAULT_LOCAL_CANVAS_NAME,
      updated: now,
      lastOpened: now,
      sceneVersion: getCanvasSceneVersion(canvasData),
    };

    await set(id, canvasData, dataStore);
    await set(id, nextMetadata, metadataStore);

    return nextMetadata;
  };

  static saveActive = async (data: LocalCanvasData) => {
    const id = LocalCanvasStorage.getActiveSessionId();
    if (!id) {
      return null;
    }

    return LocalCanvasStorage.save({ id, data });
  };

  static queueSave = ({ id, data }: QueueSaveCanvasOptions) => {
    if (LocalCanvasStorage.isAutosavePaused()) {
      return null;
    }

    LocalCanvasStorage.pendingSave = { id, data };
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
      .then(() => LocalCanvasStorage.save(pendingSave));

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
    LocalCanvasStorage.setActiveId(id);

    return nextMetadata;
  };

  static delete = async (id: LocalCanvasId) => {
    LocalCanvasStorage.discardPendingSave(id);
    await del(id, dataStore);
    await del(id, metadataStore);

    const canvases = await LocalCanvasStorage.list();
    const activeId = LocalCanvasStorage.getActiveId();
    const activeSessionId = LocalCanvasStorage.getActiveSessionId();

    if (!canvases.length) {
      LocalCanvasStorage.setActiveId(null);
      writeMigrationFlag();
      return;
    }

    if (
      activeSessionId === id ||
      activeId === id ||
      (activeId && !canvases.some((canvas) => canvas.id === activeId))
    ) {
      const [nextCanvas] = canvases;
      LocalCanvasStorage.setActiveId(nextCanvas.id);
    }
  };

  static ensureMigratedFromSingleton = async () => {
    const canvases = await LocalCanvasStorage.list();
    const activeId = LocalCanvasStorage.getActiveId();

    if (canvases.some((canvas) => canvas.id === activeId)) {
      LocalCanvasStorage.activeSessionId = activeId;
      return activeId;
    }

    if (activeId && canvases.length) {
      const [firstCanvas] = canvases;
      LocalCanvasStorage.setActiveId(firstCanvas.id);
      return firstCanvas.id;
    }

    if (canvases.length) {
      return null;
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
