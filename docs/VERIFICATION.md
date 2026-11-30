# Verification

Verification recorded for the local self-hosted patch stack.

## Multi-canvas acceptance

Run the [acceptance matrix](../spec/capability-map.md) against an isolated local Vite frontend and temporary room and local-store services. The browser tests use Playwright Chromium. Set `CANVAS_TEST_BASE_URL` to the frontend loopback URL. For room restart checks, set `CANVAS_TEST_ROOM_CONTAINER` and `CANVAS_TEST_STORE_CONTAINER` to the two disposable test containers. Their names must start with `canvas-v1-test-`. Keep the isolated local-store container’s `/data` intact across the restart. Configure the Vite process with the two temporary service URLs (`VITE_APP_WS_SERVER_URL`, `VITE_APP_LOCAL_STORAGE_BACKEND_URL`) and allow its exact loopback origin in both services. The old-client migration test additionally needs `CANVAS_TEST_LEGACY_URL`, a loopback frontend serving a deployed pre-migration multi-canvas build.

```powershell
npx --yes yarn@1.22.22 test:local-patches
node --test excalidraw-app/tests/browser/canvas-migration.node-test.mjs excalidraw-app/tests/browser/canvas-database.node-test.mjs
node --test --test-concurrency=1 excalidraw-app/tests/browser/local-windows.node-test.mjs excalidraw-app/tests/browser/local-conflicts.node-test.mjs excalidraw-app/tests/browser/local-scene-exit.node-test.mjs excalidraw-app/tests/browser/share-canvas.node-test.mjs excalidraw-app/tests/browser/room-editing.node-test.mjs excalidraw-app/tests/browser/canvas-library.node-test.mjs
$env:CANVAS_TEST_PROFILE = "upgraded"
node --test --test-concurrency=1 excalidraw-app/tests/browser/local-windows.node-test.mjs excalidraw-app/tests/browser/local-conflicts.node-test.mjs excalidraw-app/tests/browser/local-scene-exit.node-test.mjs excalidraw-app/tests/browser/share-canvas.node-test.mjs excalidraw-app/tests/browser/room-editing.node-test.mjs excalidraw-app/tests/browser/canvas-library.node-test.mjs
Remove-Item Env:CANVAS_TEST_PROFILE
```

The upgraded profile seeds the old two-database format, including an attachment. The separate old-client test edits a drawing in a running legacy browser while the candidate is waiting to migrate. The restart test interrupts the page during copying and compares preserved records and image data after reopening.

On November 30, 2026, both fresh and upgraded profiles passed 25 browser cases covering local windows, conflict recovery, sharing, the canvas list and the browser’s reload prompt, plus nine collaboration cases each. Five additional storage cases covered a running legacy editor, interrupted migration, discovery of old anonymous drawings after tab closure, transaction abort and Chromium storage quota. Desktop scroll-thumb dragging and mobile touch were exercised in Chromium. The phone keyboard viewport was emulated. The native mobile IME and a physical screen reader were outside the run.

The application test suite reported 2,835 passed, 47 skipped and one pending. The production bundle, type, lint, format and local patch checks passed. A Chromium session using the production bundle reopened a drawing after a second window saved another canvas and verified the original rectangle’s dimensions. See the [task checklist](../tasks/todo.md) for the covered interactions.

## 2026-06-30 Local Canvas Cross-Tab Regression Fix

```powershell
npx -y yarn@1.22.22 test:local-patches
```

Result: passed. Coverage in this command:

- 12 local-store route/config tests.
- 7 local-canvas active-source source-boundary tests.
- 17 IndexedDB local-canvas storage tests.
- 7 local-stack config tests.

```powershell
npx -y yarn@1.22.22 test:app excalidraw-app/tests/LocalCanvases.test.tsx --watch=false
npx -y yarn@1.22.22 test:typecheck
npx -y yarn@1.22.22 test:code
git diff --check
```

Result: passed. `test:code` completed with the existing upstream `jsx-ast-utils` advisory output and exit code 0.

Docker Hub stack replacement smoke after rebuilding the `app` image:

```powershell
docker build -t xfs1010/excalidraw-local-app:official-4ce70b8-selfhosted-hubproxy3 .
docker compose -f docker-compose.hub.yml up -d --no-deps --force-recreate --no-build --pull never app
docker compose -f docker-compose.hub.yml ps
Invoke-WebRequest http://127.0.0.1:3000/ -UseBasicParsing
Invoke-WebRequest http://127.0.0.1:3000/runtime-config.js -UseBasicParsing
```

Result: app, local-store, and room containers were healthy. The app image id was `sha256:e4c53795e2d07c909ef85674b992445a60a59608123a4a4c4ee65616ba5624e0`, and the app port was restored to `127.0.0.1:3000->80`.

That release checked cross-tab behavior through source and storage tests. The multi-canvas acceptance suite above now also drives independent Chromium pages against IndexedDB and cross-tab notifications.

## 2026-06-28 Accepted Fix Pass

```powershell
npx -y yarn@1.22.22 test:local-patches
```

Result: passed. Coverage in this command:

- 12 local-store route/config tests.
- 5 local-canvas source-boundary tests.
- 7 IndexedDB local-canvas storage tests.
- 1 Compose loopback-port config test.

```powershell
npx -y yarn@1.22.22 test:app excalidraw-app/tests/LocalCanvases.test.tsx --watch=false
```

Result: passed, 4 focused UI tests. These cover Chinese local-canvas controls, custom create dialog behavior, backdrop non-close behavior, Escape close, and focus trapping.

```powershell
npx -y yarn@1.22.22 test:typecheck
```

Result: passed after the final dialog keyboard-handler fix.

```powershell
npx -y yarn@1.22.22 test:other
```

Result: passed after documentation updates.

```powershell
docker.exe compose -f docker-compose.local.yml build --progress=plain app local-store
docker.exe compose -f docker-compose.local.yml up -d --force-recreate
docker.exe compose -f docker-compose.local.yml ps
```

Result: `app` and `local-store` rebuilt; `app`, `local-store`, and `room` containers recreated and healthy. Published ports are loopback-only:

- `127.0.0.1:3000->80/tcp`
- `127.0.0.1:8081->8081/tcp`
- `127.0.0.1:3002->80/tcp`

```powershell
curl -fsSI http://localhost:3000/
curl -fsS http://localhost:8081/healthz
curl -fsSI http://localhost:3002/
```

Result: app and room returned `HTTP/1.1 200 OK`; local-store returned `{"ok":true}`.

```powershell
curl -X PUT http://localhost:8081/api/v2/rooms/schema-smoke `
  -H "content-type: application/json" `
  -H "if-none-match: *" `
  --data '{"hello":"world"}'
```

Result: rejected with `400` and message `Room payload must include sceneVersion, iv, and ciphertext byte arrays.`

Browser smoke with Playwright after clearing PWA/service-worker cache confirmed:

- page title `Excalidraw Whiteboard`
- local-canvas buttons render in Chinese: `新建`, `保存`, `另存为`
- create dialog opens with `未命名画布`
- backdrop click does not close the dialog

## Earlier Full-Suite Evidence In This Patch Stack

Earlier in the patch stack, before the final document-level `Esc` dialog handler adjustment, these checks had passed:

- `npx -y yarn@1.22.22 install --frozen-lockfile --ignore-scripts --registry https://registry.npmmirror.com`
- `npx -y yarn@1.22.22 test:code`
- `npx -y yarn@1.22.22 test:app --watch=false`
- `node -e "JSON.parse(require('fs').readFileSync('package.json','utf8')); JSON.parse(require('fs').readFileSync('services/local-store/package.json','utf8')); console.log('json ok')"`
- `git diff --check`

## Notes

- The focused Node test files are named `.node-test.mjs` so Vitest does not collect them as browser app suites.
- The local patch test command also runs `excalidraw-app/tests/localCanvasStorage.test.ts` through Vitest to cover IndexedDB active-canvas behavior.
- Yarn install/build produced peer dependency warnings; none failed the completed checks.
- If a browser shows old English local-canvas buttons after rebuilding, clear the Excalidraw service worker/PWA cache or use a clean browser profile.

## Docker Compose Local Stack Verification

Run from `excalidraw-local/`:

```powershell
npx -y yarn@1.22.22 test:local-patches
npx -y yarn@1.22.22 test:typecheck
npx -y yarn@1.22.22 test:code

docker compose -f docker-compose.local.yml build
docker compose -f docker-compose.local.yml up -d
docker compose -f docker-compose.local.yml ps
docker compose -f docker-compose.local.yml logs --tail=100 app local-store room
```

Health checks:

```powershell
Invoke-WebRequest http://localhost:3000 -UseBasicParsing
Invoke-RestMethod http://localhost:8081/healthz
Invoke-WebRequest http://localhost:3002 -UseBasicParsing
```

Local-store API smoke:

```powershell
$body = [Text.Encoding]::UTF8.GetBytes("compose-share-smoke")
$created = Invoke-RestMethod -Method Post -Uri http://localhost:8081/api/v2/post/ -Body $body -ContentType "application/octet-stream"
Invoke-WebRequest -Uri "http://localhost:8081/api/v2/$($created.id)" -UseBasicParsing

$room = @{ sceneVersion = 1; iv = @(1,2,3); ciphertext = @(4,5,6) } | ConvertTo-Json -Compress
$put = Invoke-WebRequest -Method Put -Uri http://localhost:8081/api/v2/rooms/compose-smoke -Body $room -ContentType "application/json" -Headers @{ "If-None-Match" = "*" } -UseBasicParsing
$put.Headers.ETag
Invoke-WebRequest -Uri http://localhost:8081/api/v2/rooms/compose-smoke -Headers @{ Origin = "http://localhost:3000" } -UseBasicParsing

$fileBytes = [Text.Encoding]::UTF8.GetBytes("compose-file-smoke")
Invoke-WebRequest -Method Put -Uri http://localhost:8081/api/v2/files/compose/file-smoke -Body $fileBytes -ContentType "application/octet-stream" -UseBasicParsing
Invoke-WebRequest -Uri http://localhost:8081/api/v2/files/compose/file-smoke -UseBasicParsing
```

Persistence checks:

```powershell
docker compose -f docker-compose.local.yml restart local-store
# Re-run share, room, and file GET checks for ids/keys created before restart.

docker compose -f docker-compose.local.yml down
docker compose -f docker-compose.local.yml up -d
# Re-run share, room, and file GET checks again.
```

Do not use `down -v` during persistence verification because it deletes the `local-store-data` volume. Keep services running after final verification unless shutdown is requested.

## Browser Smoke Tests For Docker Compose

- Create, rename, save, open, save-as, and delete local canvases.
- Refresh the page and confirm the active canvas and canvas list persist.
- Export a local canvas to `.excalidraw` and import it into a fresh scene.
- Create a local share link through `services/local-store` and reopen it.
- Run two browser tabs against local `excalidraw-room`; edit from both tabs and confirm the room snapshot reloads after both tabs close.

The browser entrypoint is `http://localhost:3000`. The app must use `http://localhost:8081` for local-store and `http://localhost:3002` for the room server. The Compose path is anonymous-only and must not require login, OAuth, OIDC, JWT, backend users, or account ownership.

## Docker Hub Stack Verification

Run from `excalidraw-local/`:

```powershell
docker compose -f docker-compose.hub.yml config
docker compose -f docker-compose.hub.yml pull
docker compose -f docker-compose.hub.yml up -d --force-recreate
docker compose -f docker-compose.hub.yml ps
```

Health checks:

```powershell
Invoke-WebRequest http://localhost:3000 -UseBasicParsing
Invoke-WebRequest http://localhost:3000/runtime-config.js -UseBasicParsing
Invoke-RestMethod http://localhost:3000/api/v2/healthz
Invoke-WebRequest "http://localhost:3000/socket.io/?EIO=4&transport=polling" -UseBasicParsing
```

The Hub stack should publish only app port `3000` on the host. Local-store and room remain private Compose services reached through the app Nginx proxy.
