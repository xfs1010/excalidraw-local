import isEqual from "lodash/isEqual";
import { getSceneVersion } from "@excalidraw/element";
import {
  cleanAppStateForExport,
  getDefaultAppState,
} from "@excalidraw/excalidraw/appState";

import type { ExcalidrawElement } from "@excalidraw/element/types";

import { STORAGE_KEYS } from "../app_constants";

import type {
  LocalCanvasData,
  LocalCanvasId,
  LocalCanvasMetadata,
} from "./localCanvasStorage";
import type { WindowDraft } from "./localCanvasDrafts";

export const directory = "directory";
export const scenes = "scenes";
export const DEFAULT_LOCAL_CANVAS_NAME = "未命名画布";
const progress = "migration";
const archive = "original";
let opening: Promise<IDBDatabase> | undefined;

export const readRequest = <T>(request: IDBRequest<T>): Promise<T> =>
  new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });

const transact = async <T>(
  db: IDBDatabase,
  stores: string[],
  mode: IDBTransactionMode,
  operation: (tx: IDBTransaction) => Promise<T>,
) => {
  const tx = db.transaction(stores, mode);
  const finished = new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error ?? new Error("画布保存已中断。"));
  });
  try {
    const [result] = await Promise.all([operation(tx), finished]);
    return result;
  } catch (error) {
    try {
      tx.abort();
    } catch {
      /* The transaction may have already aborted. */
    }
    await finished.catch(() => {});
    throw error;
  }
};

// Older bundles eagerly open both v1 stores. The exclusive upgrade waits for
// their connections and keeps their original records under a read-only-by-convention name.
const openArchive = (kind: "metadata" | "data") =>
  new Promise<IDBDatabase>((resolve, reject) => {
    const name = `${STORAGE_KEYS.IDB_LOCAL_CANVASES}-${kind}`;
    const request = indexedDB.open(`${name}-db`, kind === "metadata" ? 3 : 2);
    let blocked = false;
    request.onblocked = () => {
      blocked = true;
      reject(
        new Error("请关闭或刷新旧版画布窗口，再重试。原画布仍保存在本机。"),
      );
    };
    request.onupgradeneeded = (event) => {
      if (event.oldVersion >= 2) {
        return;
      }
      const db = request.result;
      if (db.objectStoreNames.contains(name)) {
        request.transaction!.objectStore(name).name = archive;
      } else {
        db.createObjectStore(archive);
      }
      if (kind === "metadata") {
        db.createObjectStore(directory);
        db.createObjectStore(scenes);
        db.createObjectStore(progress);
        db.createObjectStore("drafts");
      }
    };
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => db.close();
      if (blocked) {
        db.close();
      } else {
        resolve(db);
      }
    };
    request.onerror = () => reject(request.error);
  });

const fromArchive = (db: IDBDatabase) =>
  db.transaction(archive).objectStore(archive);

export const insertCanvas = async (
  tx: IDBTransaction,
  id: LocalCanvasId,
  data: LocalCanvasData,
  name?: string,
) => {
  const records = tx.objectStore(directory);
  let title = name?.trim();
  if (!title || title === DEFAULT_LOCAL_CANVAS_NAME) {
    const all: LocalCanvasMetadata[] = await readRequest(records.getAll());
    const names = new Set(
      all.filter((item) => !item.deleted).map((item) => item.name),
    );
    let number = 1;
    do {
      title =
        number === 1
          ? DEFAULT_LOCAL_CANVAS_NAME
          : `${DEFAULT_LOCAL_CANVAS_NAME} ${number}`;
      number++;
    } while (names.has(title));
  }
  const now = Date.now();
  const entry: LocalCanvasMetadata = {
    id,
    name: title,
    created: now,
    updated: now,
    lastOpened: now,
    sceneVersion: getSceneVersion(
      (data.elements || []) as readonly ExcalidrawElement[],
    ),
    revision: 1,
  };
  records.add(entry, id);
  tx.objectStore(scenes).add(data, id);
  return entry;
};

const defaultDocumentState = cleanAppStateForExport(getDefaultAppState());
const documentSettings = (data: LocalCanvasData) => ({
  ...defaultDocumentState,
  ...cleanAppStateForExport(data.appState ?? {}),
});

// Retrieving a legacy image updates its timestamp without changing its bytes.
const fileContents = (data: LocalCanvasData) =>
  Object.fromEntries(
    Object.entries(data.files ?? {}).map(([id, file]) => [
      id,
      { ...file, lastRetrieved: undefined },
    ]),
  );

export const sameDocument = (
  a: LocalCanvasData | undefined,
  b: LocalCanvasData,
) =>
  !!a &&
  isEqual(a.elements ?? [], b.elements ?? []) &&
  isEqual(documentSettings(a), documentSettings(b)) &&
  (a.files === b.files || isEqual(fileContents(a), fileContents(b)));
// v2 kept anonymous documents under tab-only pointers. Migrate even rows
// whose tab was closed, retaining a small alias for pages reloaded mid-upgrade.
const indexAnonymousDrafts = async (db: IDBDatabase) => {
  await transact(
    db,
    [directory, scenes, "drafts", progress],
    "readwrite",
    async (tx) => {
      const checkpoints = tx.objectStore(progress);
      if (await readRequest(checkpoints.get(["anonymous-directory"]))) {
        return;
      }
      const drafts = tx.objectStore("drafts");
      for (const key of await readRequest(drafts.getAllKeys())) {
        const draft: WindowDraft = await readRequest(drafts.get(key));
        if (draft?.canvasId !== null || !draft.data || !draft.copyId) {
          continue;
        }
        let id = draft.copyId;
        const existing = await readRequest(tx.objectStore(directory).get(id));
        if (
          existing &&
          !sameDocument(
            await readRequest(tx.objectStore(scenes).get(id)),
            draft.data,
          )
        ) {
          id = `anonymous:${key}` as LocalCanvasId;
        }
        if (id !== draft.copyId || !existing) {
          await insertCanvas(tx, id, draft.data);
        }
        drafts.put({ anonymousCanvasId: id }, key);
      }
      checkpoints.put(true, ["anonymous-directory"]);
    },
  );
};

const migrate = async (db: IDBDatabase, oldData: IDBDatabase) => {
  if (
    await readRequest(
      db.transaction(progress).objectStore(progress).get(["complete"]),
    )
  ) {
    return;
  }
  const ids = new Set(
    (
      await Promise.all([
        readRequest(fromArchive(db).getAllKeys()),
        readRequest(fromArchive(oldData).getAllKeys()),
      ])
    ).flat(),
  );
  for (const id of ids) {
    const [previous, data] = await Promise.all([
      readRequest<LocalCanvasMetadata | undefined>(fromArchive(db).get(id)),
      readRequest<LocalCanvasData | undefined>(fromArchive(oldData).get(id)),
    ]);
    const saved = Number(
      localStorage.getItem(`${STORAGE_KEYS.VERSION_LOCAL_CANVAS}:${id}`),
    );
    const deleted = Number(
      localStorage.getItem(
        `${STORAGE_KEYS.VERSION_LOCAL_CANVAS}:deleted:${id}`,
      ),
    );
    const metadata: LocalCanvasMetadata = {
      name: `恢复的画布 ${id}`,
      created: 0,
      updated: 0,
      lastOpened: 0,
      sceneVersion: 0,
      ...previous,
      id: id as LocalCanvasMetadata["id"],
      revision: Math.max(1, saved || 0, deleted || 0),
      deleted: deleted > 0 && deleted >= saved,
    };
    if (!data) {
      metadata.migrationIssue = "旧画布缺少正文，已保留目录和原始记录。";
    } else if (
      !previous ||
      data.elements?.some(
        (el) =>
          el.type === "image" && el.fileId && !data.files?.[el.fileId]?.dataURL,
      )
    ) {
      metadata.migrationIssue =
        "旧画布资料不完整，可打开并导出仍可读取的内容。";
    }
    await transact(
      db,
      [directory, scenes, progress],
      "readwrite",
      async (tx) => {
        const checkpoints = tx.objectStore(progress);
        if (await readRequest(checkpoints.get(id))) {
          return;
        }
        const records = tx.objectStore(directory);
        const bodies = tx.objectStore(scenes);
        await readRequest(records.add(metadata, id));
        if (data) {
          await readRequest(bodies.add(data, id));
        }
        if (
          !isEqual(await readRequest(records.get(id)), metadata) ||
          !isEqual(await readRequest(bodies.get(id)), data)
        ) {
          throw new Error(`迁移后核对画布失败：${metadata.name}。请重试。`);
        }
        checkpoints.put(true, id);
      },
    );
  }
  await transact(db, [progress], "readwrite", async (tx) => {
    await readRequest(tx.objectStore(progress).put(true, ["complete"]));
  });
};

const openDatabase = async () => {
  const oldData = await openArchive("data");
  try {
    const db = await openArchive("metadata");
    try {
      await migrate(db, oldData);
      await indexAnonymousDrafts(db);
      return db;
    } catch (error) {
      db.close();
      throw error;
    }
  } finally {
    oldData.close();
  }
};

export const canvasTransaction = async <T>(
  mode: IDBTransactionMode,
  operation: (tx: IDBTransaction) => Promise<T>,
  stores: string[] = [directory, scenes],
): Promise<T> => {
  opening ??= openDatabase().catch((error) => {
    opening = undefined;
    throw error;
  });
  return transact(await opening, stores, mode, operation);
};
