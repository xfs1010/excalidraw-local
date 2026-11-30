import {
  canvasTransaction,
  directory,
  insertCanvas,
  readRequest,
  scenes,
  sameDocument,
} from "./localCanvasDatabase";

import type { LocalCanvasData, LocalCanvasId } from "./localCanvasStorage";

export type WindowDraft = {
  canvasId: LocalCanvasId | null;
  baseVersion: number | null;
  copyId: LocalCanvasId;
  name: string;
  data: LocalCanvasData;
};

// A duplicate tab inherits sessionStorage at creation. Give its next write
// a new object-store key so the two windows cannot rewrite each other's draft.
const ownSlots = new Map<string, string>();
const latestEdits = new Map<string, LocalCanvasId>();
const slotName = (id: LocalCanvasId | null) =>
  `excalidraw-window-draft:${id || "anonymous"}`;

export const rememberAnonymousId = (id: LocalCanvasId) =>
  sessionStorage.setItem(slotName(null), `canvas:${id}`);

const anonymousOwners = new Map<LocalCanvasId, () => void>();
export const forgetAnonymousId = () => {
  sessionStorage.removeItem(slotName(null));
  for (const release of anonymousOwners.values()) {
    release();
  }
};

export const readAnonymousId = async (): Promise<LocalCanvasId | null> => {
  const pointer = sessionStorage.getItem(slotName(null));
  if (!pointer) {
    return null;
  }
  if (pointer.startsWith("canvas:")) {
    return pointer.slice("canvas:".length) as LocalCanvasId;
  }
  return canvasTransaction(
    "readonly",
    async (tx) =>
      (await readRequest(tx.objectStore("drafts").get(pointer)))
        ?.anonymousCanvasId ?? null,
    ["drafts"],
  );
};

// A duplicate can inherit the pointer but must branch on its first edit.
// An ordinary reload can reacquire the original's released browser lock.
export const ownAnonymousRecord = async (
  id: LocalCanvasId,
  created = false,
) => {
  if (anonymousOwners.has(id)) {
    return true;
  }
  if (!navigator.locks) {
    // A copied session starts a navigation. Retain that distinction across
    // reloads until its first edit commits a new id. Ordinary reloads keep
    // updating their original with the same revision check as named canvases.
    const forkKey = "excalidraw-anonymous-inherited";
    const navigation = performance.getEntriesByType?.("navigation")[0] as
      | PerformanceNavigationTiming
      | undefined;
    if (created) {
      sessionStorage.removeItem(forkKey);
    } else if (
      navigation?.type !== "reload" ||
      sessionStorage.getItem(forkKey) === id
    ) {
      sessionStorage.setItem(forkKey, id);
      return false;
    }
    anonymousOwners.set(id, () => anonymousOwners.delete(id));
    return true;
  }
  return new Promise<boolean>((resolve, reject) => {
    navigator.locks
      .request(
        `excalidraw-anonymous:${id}`,
        { ifAvailable: true },
        async (lock) => {
          if (!lock) {
            resolve(false);
            return;
          }
          await new Promise<void>((done) => {
            const release = () => {
              anonymousOwners.delete(id);
              window.removeEventListener("pagehide", release);
              done();
            };
            anonymousOwners.set(id, release);
            window.addEventListener("pagehide", release, { once: true });
            resolve(true);
          });
        },
      )
      .catch(reject);
  });
};

export const persistWindowDraft = async (
  draft: WindowDraft & { canvasId: LocalCanvasId },
) => {
  const slot = slotName(draft.canvasId);
  const key = ownSlots.get(slot) || `${slot}:${draft.copyId}`;
  ownSlots.set(slot, key);
  latestEdits.set(slot, draft.copyId);
  await canvasTransaction(
    "readwrite",
    async (tx) => {
      await readRequest(tx.objectStore("drafts").put(draft, key));
    },
    ["drafts"],
  );
  if (latestEdits.get(slot) === draft.copyId) {
    sessionStorage.setItem(slot, key);
  }
};

export const readWindowDraft = async (
  id: LocalCanvasId,
): Promise<WindowDraft | null> => {
  const key = sessionStorage.getItem(slotName(id));
  if (!key) {
    return null;
  }
  return canvasTransaction(
    "readonly",
    async (tx) =>
      (await readRequest(tx.objectStore("drafts").get(key))) ?? null,
    ["drafts"],
  );
};

// The old singleton could still be edited after its first named copy. Adopt the
// data once under a window slot, keeping the original legacy storage intact.
export const claimLegacyDraft = async (draft: WindowDraft) => {
  const claimed = await canvasTransaction(
    "readwrite",
    async (tx) => {
      const drafts = tx.objectStore("drafts");
      const migrated = "legacy-anonymous-claimed";
      if (await readRequest(drafts.get(migrated))) {
        return false;
      }
      const alreadyNamed = await new Promise<boolean>((resolve, reject) => {
        const cursor = tx.objectStore("scenes").openCursor();
        cursor.onerror = () => reject(cursor.error);
        cursor.onsuccess = () => {
          const item = cursor.result;
          if (!item || sameDocument(item.value, draft.data)) {
            resolve(Boolean(item));
          } else {
            item.continue();
          }
        };
      });
      if (!alreadyNamed) {
        await insertCanvas(tx, draft.copyId, draft.data);
      }
      await readRequest(drafts.put(true, migrated));
      return !alreadyNamed;
    },
    ["drafts", scenes, directory],
  );
  if (claimed) {
    rememberAnonymousId(draft.copyId);
    await ownAnonymousRecord(draft.copyId, true);
    return draft;
  }
  return null;
};

export const clearWindowDraft = async (
  id: LocalCanvasId,
  copyId: LocalCanvasId,
) => {
  const slot = slotName(id);
  const key = sessionStorage.getItem(slot);
  if (!key) {
    return;
  }
  if (ownSlots.get(slot) !== key) {
    sessionStorage.removeItem(slot);
    return;
  }
  await canvasTransaction(
    "readwrite",
    async (tx) => {
      const store = tx.objectStore("drafts");
      const draft = await readRequest<WindowDraft | undefined>(store.get(key));
      if (draft?.copyId === copyId) {
        await readRequest(store.delete(key));
      }
    },
    ["drafts"],
  );
  if (
    sessionStorage.getItem(slot) === key &&
    latestEdits.get(slot) === copyId
  ) {
    latestEdits.delete(slot);
    sessionStorage.removeItem(slot);
    ownSlots.delete(slot);
  }
};
