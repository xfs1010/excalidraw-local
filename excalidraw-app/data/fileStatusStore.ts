import { VersionedSnapshotStore } from "@excalidraw/common";

import type { FileId } from "@excalidraw/element/types";

export type FileLoadingStatus = "loading" | "loaded" | "error";

export class FileStatusStore {
  private readonly store = new VersionedSnapshotStore<
    Map<FileId, FileLoadingStatus>
  >(new Map());

  getSnapshot() {
    return this.store.getSnapshot();
  }

  pull(sinceVersion?: number) {
    return this.store.pull(sinceVersion);
  }

  updateStatuses(updates: Array<[FileId, FileLoadingStatus]>) {
    if (!updates.length) {
      return;
    }
    this.store.update((prev) => {
      let changed = false;
      const next = new Map(prev);
      for (const [id, status] of updates) {
        if (next.get(id) !== status) {
          next.set(id, status);
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }

  getPendingCount(
    statuses: Map<FileId, FileLoadingStatus>,
    fileIds: ReadonlySet<FileId>,
  ) {
    let pending = 0;
    for (const id of fileIds) {
      if (statuses.get(id) === "loading") {
        pending++;
      }
    }
    return { pending, total: fileIds.size };
  }
}

export const fileStatusStore = new FileStatusStore();
