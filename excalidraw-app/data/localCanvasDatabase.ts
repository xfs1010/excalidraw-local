import isEqual from "lodash/isEqual";

import { STORAGE_KEYS } from "../app_constants";

import type {
  LocalCanvasData,
  LocalCanvasMetadata,
} from "./localCanvasStorage";

export const directory = "directory";
export const scenes = "scenes";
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
    const request = indexedDB.open(`${name}-db`, 2);
    let blocked = false;
    request.onblocked = () => {
      blocked = true;
      reject(
        new Error("请关闭或刷新旧版画布窗口，再重试。原画布仍保存在本机。"),
      );
    };
    request.onupgradeneeded = () => {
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
