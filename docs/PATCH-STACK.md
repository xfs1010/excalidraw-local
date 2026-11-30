# Patch Stack

This project keeps local behavior as small, reviewable patches above official Excalidraw. The goal is to preserve upstream formats and call boundaries while localizing the cloud-backed behavior needed for self-hosting.

## Current Baseline

- Upstream repository: `https://github.com/excalidraw/excalidraw.git`
- Baseline commit: `a0d99e7191a5a0c6c08268c7a3742a36bb5c0fe6`
- Working branch: `local/self-hosted`

## Accepted Local Patches

1. Local store service for official-compatible share links plus room/file persistence.
2. Frontend remote-storage adapter selected by local-mode environment variables.
3. IndexedDB local multi-canvas storage with official `.excalidraw` export compatibility.
4. Multi-canvas app-shell UI/actions without login, users, or account sync.
5. Local Docker Compose path for the app, local-store, official room server, and persistent `local-store-data` volume.
6. Window-scoped saving and conflict recovery for local drawings, including unnamed canvases. See the [window save contract](../spec/SPEC-canvas-session.md).
7. Share and room transitions preserve the local original, and a collaborator can recover their edits after a conflict. See the [share and room contract](../spec/SPEC-external-scenes.md).

The sidebar uses the canvas selected in its own tab. Reapplying the same stored snapshot does not publish a new revision. The shared `withInternalFallback` component tracks mounted host overrides per editor so a default sidebar cannot cover the local-canvas tab when the phone layout mounts in a different order.

## Patch Files

- `services/local-store/server.mjs`
- `services/local-store/server.node-test.mjs`
- `services/local-store/Dockerfile`
- `docker-compose.local.yml`
- `Dockerfile`
- `excalidraw-app/tests/local-canvas-active-source.node-test.mjs`
- `excalidraw-app/tests/local-stack-config.node-test.mjs`
- `excalidraw-app/tests/localCanvasStorage.test.ts`
- `excalidraw-app/tests/LocalCanvases.test.tsx`
- `excalidraw-app/app_constants.ts`
- `excalidraw-app/data/remoteStorage.ts`
- `excalidraw-app/data/localCanvasStorage.ts`
- `excalidraw-app/components/LocalCanvases.tsx`
- direct wiring in `excalidraw-app/data/firebase.ts`, `excalidraw-app/data/index.ts`, `excalidraw-app/components/AppSidebar.tsx`, and `excalidraw-app/App.tsx`

## Boundaries

- No user accounts, login flows, or backend ownership model.
- Backend persistence is allowed for behavior that official Excalidraw already backs with remote services.
- Local mode must preserve official encryption and URL hash-key behavior.
- Collaboration room persistence must reconcile with the stored room state before saving; blind room overwrites are not an accepted patch.
- Local store defaults must stay loopback-only unless deployment docs and runtime configuration explicitly widen the network boundary.
- External scene imports and collaboration rooms must detach the active local canvas binding before local canvas autosave can run again.
- When a local canvas is active, it is the startup and autosave source of truth; singleton localStorage tab sync must not overwrite it.
- Active local-canvas autosave must use the tab-scoped active session id, not the shared last-active localStorage key.
- Active local-canvas sync must re-check the tab-scoped active session before and after async IndexedDB loads; a stale cross-tab load must not apply into a different active canvas.
- Check the base revision in the same transaction that commits the scene and its directory entry. Preserve divergent local edits as separate recovery copies.
- Local-canvas deletes must publish tombstones and list-version updates; stale metadata or queued saves must not resurrect deleted canvases.
- In-app navigation waits for pending edits. Refresh or close can only request the browser’s leave prompt while the latest edit is at risk. See the [edit and navigation tests](../excalidraw-app/tests/localSceneLifecycle.test.tsx) and the [browser reload test](../excalidraw-app/tests/browser/local-scene-exit.node-test.mjs).
- Multi-canvas migration must not auto-select an existing canvas after the active canvas was deliberately cleared by an external scene.
- Local-canvas dialogs close on confirmation, cancel, Escape, or a click on the backdrop. Dismissing a dialog leaves the original intact.
- Room snapshots stored in `services/local-store` must validate the encrypted `{ sceneVersion, iv, ciphertext }` JSON shape.
- Docker Compose is a local development/operator path in `docker-compose.local.yml`; it must not replace the upstream-looking `docker-compose.yml`.
- Compose build args must stay browser-visible: `VITE_APP_LOCAL_STORAGE_BACKEND_URL=http://localhost:8081` and `VITE_APP_WS_SERVER_URL=http://localhost:3002`.
- The Compose stack remains anonymous-only: no login, OAuth, OIDC, JWT, backend users, account ownership, or user-owned backend APIs.
- One-service packaging remains deferred.

## Review Checklist

Before adding a patch, answer:

- Does this change preserve official import/export scene format?
- Is the change isolated to an owned integration surface?
- Can this patch be rebased over upstream `master` or a release tag?
- Is any divergence from official behavior documented here?

## Verification

See `docs/VERIFICATION.md`.

For the Compose stack, verify from this repository root:

```powershell
docker compose -f docker-compose.local.yml build
docker compose -f docker-compose.local.yml up -d
docker compose -f docker-compose.local.yml ps
```

Keep services running after verification unless shutdown is requested. Use `docker compose -f docker-compose.local.yml down` to stop containers while preserving the `local-store-data` volume; `down -v` deletes local persistence.
