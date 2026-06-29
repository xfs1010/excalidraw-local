# Local Backend

`services/local-store` is the milestone-1 persistence backend for self-hosted local mode. It intentionally stores anonymous encrypted payloads and room/file snapshots only; it does not introduce users, login, ownership, or account sync.

## Contract

- Official-compatible share routes:
  - `POST /api/v2/post/`
  - `GET /api/v2/:id`
- Local collaboration persistence routes:
  - `PUT /api/v2/rooms/:id`
  - `GET /api/v2/rooms/:id`
  - `PUT /api/v2/files/:key`
  - `GET /api/v2/files/:key`

The frontend remains responsible for official-compatible encryption and room merge semantics. The backend stores opaque payloads and returns them unchanged. Room snapshots use optimistic revision checks: `GET /api/v2/rooms/:id` returns an `ETag`, and `PUT /api/v2/rooms/:id` must send `If-Match` for updates or `If-None-Match: *` for first writes.

## Storage

By default, data is stored under `services/local-store/data`, which is ignored by git. Set `EXCALIDRAW_LOCAL_STORE_DIR` to move persistent data elsewhere.

In the local Docker Compose stack, `EXCALIDRAW_LOCAL_STORE_DIR=/data` and `/data` is backed by the named Docker volume `local-store-data`. A container restart or `docker compose -f docker-compose.local.yml down && docker compose -f docker-compose.local.yml up -d` should preserve shares, room snapshots, and files. `docker compose -f docker-compose.local.yml down -v` removes the volume and deletes that persistence.

## Network Defaults

The service listens on `127.0.0.1` by default and only allows loopback browser origins by default. For Docker or LAN exposure, set `HOST` and `LOCAL_STORE_ALLOWED_ORIGINS` explicitly.

The local Docker Compose file publishes app, local-store, and room ports on `127.0.0.1` only. The local-store container still listens on `0.0.0.0` inside the Docker network so its health check works, but the host binding remains loopback-only.

## Frontend Local Mode

Copy `.env.local.example` to `.env.local` for local development. When `VITE_APP_LOCAL_STORAGE_BACKEND_URL` is set, the app derives the share backend URLs from that base URL and routes room/file persistence through `excalidraw-app/data/remoteStorage.ts`.

For Docker Compose, the app is built with host-visible browser URLs:

- `VITE_APP_LOCAL_STORAGE_BACKEND_URL=http://localhost:8081`
- `VITE_APP_WS_SERVER_URL=http://localhost:3002`

The Docker image also supports runtime config through `/runtime-config.js`. `docker-compose.hub.yml` uses that path and the app container reverse-proxies `/api/v2/` to `local-store` and `/socket.io/` to `room`, so a new host can publish only `http://SERVER:3000` without rebuilding the frontend.

Run from the repository root of `excalidraw-local/`:

```powershell
docker compose -f docker-compose.local.yml build
docker compose -f docker-compose.local.yml up -d
docker compose -f docker-compose.local.yml ps
```

Run from Docker Hub images without source builds:

```powershell
docker compose -f docker-compose.hub.yml pull
docker compose -f docker-compose.hub.yml up -d
docker compose -f docker-compose.hub.yml ps
```

Service URLs:

- App: `http://localhost:3000`
- Local-store health: `http://localhost:8081/healthz`
- Room health: `http://localhost:3002`

For the Hub stack, backend traffic is available through the app origin:

- Local-store health: `http://localhost:3000/api/v2/healthz`
- Room Socket.IO: `http://localhost:3000/socket.io/`

The Compose stack remains anonymous-only. Do not add login, OAuth, OIDC, JWT, backend users, account ownership, or user-owned backend APIs to local-store.

## How To Use The Running App

1. Open `http://localhost:3000`.
2. Use the local-canvas sidebar:
   - `新建`: create a blank local canvas.
   - `保存`: save the active local canvas.
   - `另存为`: duplicate the current canvas as a new local canvas.
   - canvas rows: open/switch canvases without re-sorting the list by click time.
   - pencil icon: rename a canvas.
   - trash icon: delete a canvas.
3. Dialog behavior:
   - dialogs are custom Excalidraw-styled UI, not browser `prompt` dialogs.
   - backdrop/blank-area clicks do not close dialogs.
   - close with `取消`, the submit/delete button, or `Esc`.
4. Storage behavior:
   - local canvases and images are stored in the browser's IndexedDB.
   - share links, room snapshots, and uploaded room files are stored by `services/local-store` in the Docker volume `local-store-data`.
   - deleting the final local canvas leaves the scene detached; it should not recreate an automatic `Untitled` canvas.

## Cross-Tab Local Canvas Sync

Local canvases are browser-owned IndexedDB records, but each tab receives sync signals through `localStorage` version keys:

- `version-localCanvas:<id>`: latest saved state version for one canvas.
- `version-localCanvas:deleted:<id>`: delete tombstone for one canvas.
- `version-localCanvasList`: canvas list metadata version.

When a tab has an active local canvas, the app treats that tab's active session id as the authority. Cross-tab storage events can load a newer IndexedDB snapshot, but the app must re-check that the same canvas is still active before and after the async load. Autosaves and manual saves carry the last synced canvas version and an invalidation token; stale writes are discarded instead of overwriting a newer tab's edits. Deletes win over equal or older saved versions so stale queued saves or metadata cannot recreate a deleted canvas.

The same rules apply to the local-canvas list dialog: it refreshes from `version-localCanvasList` and must hide tombstoned metadata.

If a rebuilt container still shows old English local-canvas buttons, clear the browser's service worker/PWA cache for `http://localhost:3000` or use a clean browser profile.

Stop without deleting data:

```powershell
docker compose -f docker-compose.local.yml down
```

Delete data only when intentional:

```powershell
docker compose -f docker-compose.local.yml down -v
```

## Tests

```powershell
yarn test:local-patches
```

The Node test suite covers official share bytes, room JSON snapshots, encrypted room shape validation, nested file keys, invalid room JSON rejection, oversized share rejection, room revision precondition enforcement, room revision conflicts, loopback host defaults, CORS defaults, active local-canvas detachment for external scene flows, and prevention of detached-state reattachment during multi-canvas migration. The files use `.node-test.mjs` names so Vitest does not collect them as app suites.

The focused patch suite also verifies browser-visible `ETag` CORS exposure for room revisions, official-compatible `RequestTooLargeError` responses for oversized shares, import safety from `node -e` contexts, active local-canvas ownership of startup/autosave state, singleton localStorage tab-sync suppression while a local canvas is active, IndexedDB local-canvas autosave/session behavior under Vitest, and loopback-only Compose port bindings.

Compose API smoke:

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
