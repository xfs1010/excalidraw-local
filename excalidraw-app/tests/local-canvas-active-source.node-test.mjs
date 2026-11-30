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

// The browser regressions cover observable results. These small integration
// guards keep upstream changes from routing edits around the local save path.
test("share and room loads use the window's external scene boundary", () => {
  assert.match(appSource, /await LocalCanvasStorage\.enterExternalScene\(\)/);
  assert.match(appSource, /LocalCanvasStorage\.leaveExternalScene\(\)/);
  assert.match(
    appSource,
    /await LocalCanvasStorage\.loadActive\(opts\.current\)/,
  );
});

test("window refresh checks the stored record after preserving pending edits", () => {
  const refresh = appSource.slice(
    appSource.indexOf("const refresh = async () =>"),
  );
  const compact = refresh.replace(/\s+/g, "");
  const flush = compact.indexOf("awaitLocalCanvasStorage.flushSave()");
  const read = compact.indexOf(
    "awaitLocalCanvasStorage.loadRecord(activeLocalCanvasId",
  );
  const apply = compact.indexOf("excalidrawAPI.updateScene");
  assert.ok(flush >= 0 && read > flush && apply > read);
  assert.match(
    compact.slice(read, apply),
    /isActiveSession\(activeLocalCanvasId/,
  );
  assert.match(
    compact.slice(read, apply),
    /LocalCanvasStorage\.hasPending\(\)/,
  );
  assert.doesNotMatch(
    compact.slice(flush, apply),
    /discardPendingSave|resetScene/,
  );
});

test("editor autosave cannot fall through into the shared singleton", () => {
  const onChange = appSource.slice(
    appSource.indexOf("const onChange = ("),
    appSource.indexOf("// Render the debug scene"),
  );
  assert.match(onChange, /appState\.isLoading/);
  assert.match(onChange, /LocalCanvasStorage\.isExternalScene\(\)/);
  assert.match(onChange, /LocalCanvasStorage\.queueSave\(/);
  assert.match(onChange, /LocalCanvasStorage\.saveAnonymous\(data\)/);
  assert.doesNotMatch(onChange, /LocalData\.save\(/);
});

test("switching uses a versioned read, includes files and preserves the sidebar", () => {
  assert.match(localCanvasesSource, /LocalCanvasStorage\.loadRecord\(/);
  assert.match(localCanvasesSource, /LocalCanvasStorage\.bindLoaded\(/);
  assert.match(localCanvasesSource, /LocalCanvasStorage\.saveCurrent\(/);
  assert.match(localCanvasesSource, /LocalCanvasStorage\.pauseAutosave\(/);
  assert.match(localCanvasesSource, /\.addFiles\(/);
  assert.match(
    localCanvasesSource,
    /openSidebar:\s*(?:closeOnMobile && isMobile \? null : )?currentAppState\.openSidebar/,
  );
});

test("directory changes can refresh open sidebars without adopting another window's selection", () => {
  assert.match(
    localCanvasesSource,
    /LocalCanvasStorage\.isCanvasListVersionKey\(/,
  );
  const migration = storageSource.slice(
    storageSource.indexOf("static ensureMigratedFromSingleton ="),
  );
  assert.doesNotMatch(migration, /LocalCanvasStorage\.getActiveId\(/);
});
