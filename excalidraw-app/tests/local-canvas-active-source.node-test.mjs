import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const appSource = await readFile(resolve(__dirname, "../App.tsx"), "utf8");
const storageSource = await readFile(
  resolve(__dirname, "../data/localCanvasStorage.ts"),
  "utf8",
);
const localCanvasesSource = await readFile(
  resolve(__dirname, "../components/LocalCanvases.tsx"),
  "utf8",
);

const assertDetachBefore = (label, marker) => {
  const markerIndex = appSource.indexOf(marker);
  assert.notEqual(markerIndex, -1, `${label} marker must exist`);

  const detachIndex = appSource.lastIndexOf(
    "LocalCanvasStorage.setActiveId(null);",
    markerIndex,
  );
  assert.notEqual(detachIndex, -1, `${label} must detach active local canvas`);
};

test("external scene flows detach the active local canvas binding", () => {
  assert.match(
    appSource,
    /import \{[\s\S]*?LocalCanvasStorage,[\s\S]*?createLocalCanvasData,[\s\S]*?\} from "\.\/data\/localCanvasStorage";/,
  );

  assertDetachBefore(
    "backend share import",
    "id: jsonBackendMatch[1]",
  );
  assertDetachBefore(
    "external url import",
    "return { scene: data, isExternalScene };",
  );
  assertDetachBefore(
    "collaboration room import",
    "id: roomLinkData.roomId",
  );
});

test("active local canvas owns startup and skips singleton tab sync", () => {
  assert.match(
    appSource,
    /const activeLocalCanvas = await LocalCanvasStorage\.loadActive\(\);[\s\S]*?const localDataState = activeLocalCanvas\?\.data \?\? importFromLocalStorage\(\);/,
  );

  const syncDataIndex = appSource.indexOf(
    "const syncData = debounce(() => {",
  );
  const activeIdIndex = appSource.indexOf(
    "const activeLocalCanvasId = LocalCanvasStorage.getActiveSessionId();",
    syncDataIndex,
  );
  const activeBranchIndex = appSource.indexOf(
    "if (activeLocalCanvasId) {",
    activeIdIndex,
  );
  const singletonSyncIndex = appSource.indexOf(
    "if (isBrowserStorageStateNewer(STORAGE_KEYS.VERSION_DATA_STATE))",
    activeBranchIndex,
  );
  const activeSyncBranch = appSource.slice(activeBranchIndex, singletonSyncIndex);
  const versionIndex = activeSyncBranch.indexOf(
    "const activeLocalCanvasVersion =",
  );
  const getVersionIndex = activeSyncBranch.indexOf(
    "LocalCanvasStorage.getSavedStateVersion(activeLocalCanvasId)",
    versionIndex,
  );
  const newerCheckIndex = activeSyncBranch.indexOf(
    "LocalCanvasStorage.isSavedStateNewer(",
    getVersionIndex,
  );
  const newerCheckVersionIndex = activeSyncBranch.indexOf(
    "activeLocalCanvasVersion",
    newerCheckIndex,
  );
  const deletedCheckIndex = activeSyncBranch.indexOf(
    "LocalCanvasStorage.isSavedStateDeleted(activeLocalCanvasId)",
  );
  const detachIndex = activeSyncBranch.indexOf(
    "LocalCanvasStorage.detachActiveSession(activeLocalCanvasId);",
    deletedCheckIndex,
  );
  const resetDeletedSceneIndex = activeSyncBranch.indexOf(
    "excalidrawAPI.resetScene();",
    deletedCheckIndex,
  );
  const discardIndex = activeSyncBranch.indexOf(
    "LocalCanvasStorage.discardPendingSave(activeLocalCanvasId);",
    newerCheckIndex,
  );
  const pauseIndex = activeSyncBranch.indexOf(
    "LocalCanvasStorage.pauseAutosave(activeLocalCanvasId);",
    discardIndex,
  );
  const waitForPendingSavesIndex = activeSyncBranch.indexOf(
    "LocalCanvasStorage.waitForPendingSaves()",
    pauseIndex,
  );
  const sessionGuardBeforeLoadIndex = activeSyncBranch.indexOf(
    "LocalCanvasStorage.isActiveSession(activeLocalCanvasId)",
    waitForPendingSavesIndex,
  );
  const loadIndex = activeSyncBranch.indexOf(
    "LocalCanvasStorage.load(activeLocalCanvasId)",
    sessionGuardBeforeLoadIndex,
  );
  const sessionGuardAfterLoadIndex = activeSyncBranch.indexOf(
    "LocalCanvasStorage.isActiveSession(activeLocalCanvasId)",
    loadIndex,
  );
  const addFilesIndex = activeSyncBranch.indexOf(
    "excalidrawAPI.addFiles(Object.values(files));",
    sessionGuardAfterLoadIndex,
  );
  const markSyncedIndex = activeSyncBranch.indexOf(
    "LocalCanvasStorage.markSavedStateSynced(",
    loadIndex,
  );
  const markSyncedVersionIndex = activeSyncBranch.indexOf(
    "activeLocalCanvasVersion",
    markSyncedIndex,
  );
  const newerRecheckIndex = activeSyncBranch.indexOf(
    "LocalCanvasStorage.isSavedStateNewer(activeLocalCanvasId)",
    markSyncedIndex,
  );
  const recursiveSyncIndex = activeSyncBranch.indexOf(
    "syncData();",
    newerRecheckIndex,
  );

  assert.notEqual(syncDataIndex, -1, "syncData must exist");
  assert.ok(
    activeIdIndex > syncDataIndex,
    "syncData must read the tab-scoped active canvas id",
  );
  assert.ok(
    activeBranchIndex > activeIdIndex,
    "syncData must handle active local canvas before singleton storage",
  );
  assert.ok(
    singletonSyncIndex > activeBranchIndex,
    "singleton storage sync must remain after active local canvas handling",
  );
  assert.notEqual(
    versionIndex,
    -1,
    "syncData must snapshot the active canvas version before async load",
  );
  assert.ok(
    getVersionIndex > versionIndex,
    "syncData must read the active canvas version from LocalCanvasStorage",
  );
  assert.ok(
    newerCheckIndex > getVersionIndex &&
      newerCheckVersionIndex > newerCheckIndex,
    "syncData must compare against the snapshotted active canvas version",
  );
  assert.ok(
    deletedCheckIndex > getVersionIndex && deletedCheckIndex < newerCheckIndex,
    "syncData must handle active local canvas tombstones before loading updates",
  );
  assert.ok(
    detachIndex > deletedCheckIndex,
    "syncData must detach a tab from an active canvas deleted elsewhere",
  );
  assert.ok(
    resetDeletedSceneIndex > detachIndex,
    "syncData must clear the scene when the active local canvas was deleted elsewhere",
  );
  assert.ok(
    discardIndex > newerCheckIndex,
    "syncData must discard stale pending autosave before accepting remote state",
  );
  assert.ok(
    pauseIndex > discardIndex,
    "syncData must pause autosave after discarding stale pending save",
  );
  assert.ok(
    waitForPendingSavesIndex > pauseIndex,
    "syncData must wait for a drained autosave before loading remote state",
  );
  assert.ok(
    sessionGuardBeforeLoadIndex > waitForPendingSavesIndex,
    "syncData must stop before loading when the active session changed",
  );
  assert.ok(
    loadIndex > sessionGuardBeforeLoadIndex,
    "syncData must only load after drained stale saves are settled",
  );
  assert.ok(
    sessionGuardAfterLoadIndex > loadIndex,
    "syncData must stop before applying when the active session changed during load",
  );
  assert.ok(
    addFilesIndex > pauseIndex,
    "syncData must pause autosave before adding remote files",
  );
  assert.ok(
    markSyncedIndex > addFilesIndex &&
      markSyncedVersionIndex > markSyncedIndex,
    "syncData must mark the exact loaded version after applying remote state",
  );
  assert.ok(
    newerRecheckIndex > markSyncedIndex,
    "syncData must recheck for a newer version that arrived during async load",
  );
  assert.ok(
    recursiveSyncIndex > newerRecheckIndex,
    "syncData must schedule another sync when a newer version remains pending",
  );
  assert.match(activeSyncBranch, /return;/);
  assert.match(
    appSource,
    /LocalCanvasStorage\.queueSave\(\{[\s\S]*?id: activeLocalCanvasId,[\s\S]*?data: createLocalCanvasData\(\s*elements,\s*appState,\s*files\s*\)/,
  );
  assert.match(appSource, /LocalCanvasStorage\.flushSave\(\)/);
  assert.match(
    appSource,
    /const onStorageChange = \(event: StorageEvent\) => \{[\s\S]*?LocalCanvasStorage\.isLocalCanvasVersionKey\(event\.key\)[\s\S]*?syncData\(\);[\s\S]*?\};/,
  );
  assert.match(
    appSource,
    /window\.addEventListener\("storage", onStorageChange, false\);/,
  );
  assert.match(
    appSource,
    /window\.removeEventListener\("storage", onStorageChange, false\);/,
  );
  assert.match(
    storageSource,
    /static isLocalCanvasVersionKey = \(key: string \| null\) =>/,
  );
  assert.match(
    storageSource,
    /static isActiveSession = \(id: LocalCanvasId\) =>/,
  );
});

test("local canvas list refreshes when another tab changes metadata", () => {
  assert.match(
    localCanvasesSource,
    /const handleStorageChange = \(event: StorageEvent\) => \{[\s\S]*?LocalCanvasStorage\.isCanvasListVersionKey\(event\.key\)[\s\S]*?refreshCanvases\(\);[\s\S]*?\};/,
  );
  assert.match(
    localCanvasesSource,
    /window\.addEventListener\("storage", handleStorageChange\);/,
  );
  assert.match(
    localCanvasesSource,
    /window\.removeEventListener\("storage", handleStorageChange\);/,
  );
});

test("manual local canvas saves use stale-version guarded storage writes", () => {
  assert.match(
    localCanvasesSource,
    /const metadata = await LocalCanvasStorage\.saveIfSynced\(\{[\s\S]*?id,[\s\S]*?name,[\s\S]*?data: getCurrentCanvasData\(\),[\s\S]*?\}\);/,
  );
});

test("paused active local canvas autosave does not fall through to singleton storage", () => {
  const activeIdIndex = appSource.indexOf(
    "const activeLocalCanvasId = LocalCanvasStorage.getActiveSessionId();",
  );
  const localCanvasBranchIndex = appSource.indexOf(
    "if (!collabAPI?.isCollaborating() && activeLocalCanvasId) {",
    activeIdIndex,
  );
  const queueIndex = appSource.indexOf(
    "LocalCanvasStorage.queueSave({",
    localCanvasBranchIndex,
  );
  const returnIndex = appSource.indexOf("return;", queueIndex);
  const singletonSaveIndex = appSource.indexOf(
    "if (!LocalData.isSavePaused()) {",
    returnIndex,
  );

  assert.notEqual(activeIdIndex, -1, "onChange must use tab-scoped active id");
  assert.match(
    appSource.slice(localCanvasBranchIndex, returnIndex),
    /LocalCanvasStorage\.isAutosavePaused\(activeLocalCanvasId\)/,
  );
  assert.ok(
    queueIndex > localCanvasBranchIndex && queueIndex < returnIndex,
    "active local canvas changes must queue a local autosave before returning",
  );
  assert.ok(
    singletonSaveIndex > returnIndex,
    "paused active local canvas branch must not fall through to singleton save",
  );
});

test("local canvas switching suppresses transition autosave and restores files before scene", () => {
  const pauseIndex = localCanvasesSource.indexOf(
    "LocalCanvasStorage.pauseAutosave();",
  );
  const setActiveIndex = localCanvasesSource.indexOf(
    "LocalCanvasStorage.setActiveId(id);",
    pauseIndex,
  );
  const resetIndex = localCanvasesSource.indexOf(
    "excalidrawAPI.resetScene();",
    pauseIndex,
  );
  const currentAppStateIndex = localCanvasesSource.indexOf(
    "const currentAppState = excalidrawAPI.getAppState();",
    setActiveIndex,
  );
  const addFilesIndex = localCanvasesSource.indexOf(
    "excalidrawAPI.addFiles(files);",
    resetIndex,
  );
  const updateSceneIndex = localCanvasesSource.indexOf(
    "excalidrawAPI.updateScene({",
    resetIndex,
  );
  const resumeIndex = localCanvasesSource.indexOf(
    "LocalCanvasStorage.resumeAutosave();",
    updateSceneIndex,
  );

  assert.notEqual(pauseIndex, -1, "switch must pause local canvas autosave");
  assert.ok(
    setActiveIndex > pauseIndex && setActiveIndex < resetIndex,
    "target canvas must become active before scene reset can emit changes",
  );
  assert.ok(
    currentAppStateIndex > setActiveIndex && currentAppStateIndex < resetIndex,
    "current sidebar state must be captured before scene appState restore",
  );
  assert.ok(
    addFilesIndex > resetIndex && addFilesIndex < updateSceneIndex,
    "image files must be restored before image elements are applied",
  );
  assert.match(
    localCanvasesSource.slice(updateSceneIndex, resumeIndex),
    /openSidebar: currentAppState\.openSidebar/,
  );
  assert.ok(
    resumeIndex > updateSceneIndex,
    "switch must resume local canvas autosave after scene apply",
  );
});

test("opening the sidebar cannot bind a tab to another tab's last active canvas", () => {
  const migration = storageSource.slice(
    storageSource.indexOf("static ensureMigratedFromSingleton ="),
  );
  assert.match(
    migration,
    /if \(canvases\.length\) \{\s*return LocalCanvasStorage\.getActiveSessionId\(\);/,
  );
  assert.doesNotMatch(migration, /LocalCanvasStorage\.getActiveId\(/);
});
