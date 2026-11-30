import isEqual from "lodash/isEqual";
import {
  cleanAppStateForExport,
  getDefaultAppState,
} from "@excalidraw/excalidraw/appState";

import { canvasTransaction, readRequest } from "./localCanvasDatabase";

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

export const persistWindowDraft = async (draft: WindowDraft) => {
  const slot = slotName(draft.canvasId);
  const key = ownSlots.get(slot) || `${slot}:${draft.copyId}`;
  ownSlots.set(slot, key);
  latestEdits.set(slot, draft.copyId);
  sessionStorage.setItem(slot, key);
  await canvasTransaction(
    "readwrite",
    async (tx) => {
      await readRequest(tx.objectStore("drafts").put(draft, key));
    },
    ["drafts"],
  );
};

export const readWindowDraft = async (
  id: LocalCanvasId | null,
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
  const slot = slotName(null);
  const key = draft.copyId;
  sessionStorage.setItem(slot, key);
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
        await readRequest(drafts.put(draft, key));
      }
      await readRequest(drafts.put(true, migrated));
      return !alreadyNamed;
    },
    ["drafts", "scenes"],
  );
  if (claimed) {
    ownSlots.set(slot, key);
    latestEdits.set(slot, key);
    return draft;
  }
  if (sessionStorage.getItem(slot) === key) {
    sessionStorage.removeItem(slot);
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

const defaultDocumentState = cleanAppStateForExport(getDefaultAppState());
const documentSettings = (data: LocalCanvasData) => ({
  ...defaultDocumentState,
  ...cleanAppStateForExport(data.appState ?? {}),
});

export const sameDocument = (
  a: LocalCanvasData | undefined,
  b: LocalCanvasData,
) =>
  !!a &&
  isEqual(a.elements ?? [], b.elements ?? []) &&
  isEqual(documentSettings(a), documentSettings(b)) &&
  isEqual(a.files ?? {}, b.files ?? {});
