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
  assert.match(
    appSource,
    /if \(LocalCanvasStorage\.getActiveSessionId\(\)\) \{[\s\S]*?return;[\s\S]*?if \(isBrowserStorageStateNewer\(STORAGE_KEYS\.VERSION_DATA_STATE\)\)/,
  );
  assert.match(
    appSource,
    /LocalCanvasStorage\.queueSave\(\{[\s\S]*?id: activeLocalCanvasId,[\s\S]*?data: createLocalCanvasData\(\s*elements,\s*appState,\s*files\s*\)/,
  );
  assert.match(appSource, /LocalCanvasStorage\.flushSave\(\)/);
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
    /LocalCanvasStorage\.isAutosavePaused\(\)/,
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

test("cleared active local canvas stays detached when canvases already exist", () => {
  assert.match(
    storageSource,
    /if \(activeId && canvases\.length\) \{[\s\S]*?LocalCanvasStorage\.setActiveId\(firstCanvas\.id\);/,
  );
});
