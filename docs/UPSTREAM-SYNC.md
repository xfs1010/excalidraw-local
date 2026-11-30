# Upstream Sync

This repository is maintained as a small local patch stack on top of the official Excalidraw repository.

## Remotes

- `upstream`: `https://github.com/excalidraw/excalidraw.git`
- `origin`: the maintainer fork at `https://github.com/xfs1010/excalidraw-local.git`.

`upstream` has its push URL set to `DISABLED` locally so accidental pushes target the fork remote, not the official repository.

## Branches

- `master`: official upstream baseline.
- `local/self-hosted`: local self-hosted and multi-canvas patch stack.

## Sync Routine

```powershell
git fetch origin
git fetch upstream master
git checkout master
git merge --ff-only upstream/master
git checkout local/self-hosted
git merge --ff-only origin/local/self-hosted
git merge master
yarn install --frozen-lockfile
yarn test:local-patches
yarn test:app excalidraw-app/tests/LocalCanvases.test.tsx --watch=false
yarn test:typecheck
```

Merging preserves the published maintenance branch history. Verify that `git merge-base --is-ancestor upstream/master HEAD` succeeds after syncing.

For changes to startup, saving, image loading or room lifecycle, run the [multi-canvas browser acceptance](VERIFICATION.md#multi-canvas-acceptance) on fresh and upgraded profiles. It checks what each window or collaborator can reopen after the others have edited or left.

## Conflict Expectations

Keep conflicts concentrated in these owned integration surfaces:

- `excalidraw-app/data/remoteStorage.ts`
- `excalidraw-app/data/localCanvasStorage.ts`
- direct app-shell wiring for local storage and multi-canvas UI
- `services/local-store`

When a merge touches broader official files, document the reason in `docs/PATCH-STACK.md`.
