# Upstream Sync

This repository is maintained as a small local patch stack on top of the official Excalidraw repository.

## Remotes

- `upstream`: `https://github.com/excalidraw/excalidraw.git`
- `origin`: reserved for the maintainer fork. Add it after creating your fork.

`upstream` has its push URL set to `DISABLED` locally so accidental pushes target the fork remote, not the official repository.

## Branches

- `master`: official upstream baseline.
- `local/self-hosted`: local self-hosted and multi-canvas patch stack.

## Sync Routine

```powershell
git fetch upstream
git checkout master
git merge --ff-only upstream/master
git checkout local/self-hosted
git rebase master
```

If you prefer release tags for a production line, replace `upstream/master` with the selected upstream tag and rebase `local/self-hosted` onto that tag.

## Conflict Expectations

Keep conflicts concentrated in these owned integration surfaces:

- `excalidraw-app/data/remoteStorage.ts`
- `excalidraw-app/data/localCanvasStorage.ts`
- direct app-shell wiring for local storage and multi-canvas UI
- `services/local-store`

When a rebase touches broader official files, document the reason in `docs/PATCH-STACK.md`.
