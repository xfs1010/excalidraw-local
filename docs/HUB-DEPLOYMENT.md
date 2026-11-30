# Docker Hub Deployment

This path runs the self-hosted stack from prebuilt Docker Hub images. It does not need the adjacent `excalidraw-room` checkout and does not build source code on the target machine.

## Images

The default tag is `official-4ce70b8-selfhosted-hubproxy3`.

The multi-canvas recovery update uses `official-a0d99e719-selfhosted-ba20aff9d` for all three images. To select it, set the tag before pulling and starting the stack:

```bash
export EXCALIDRAW_IMAGE_TAG=official-a0d99e719-selfhosted-ba20aff9d
docker compose -f docker-compose.hub.yml pull
docker compose -f docker-compose.hub.yml up -d
```

For later starts, record the same `EXCALIDRAW_IMAGE_TAG` in the stack's `.env` file.

| Service | Image |
| --- | --- |
| `app` | `xfs1010/excalidraw-local-app:official-4ce70b8-selfhosted-hubproxy3` |
| `local-store` | `xfs1010/excalidraw-local-store:official-4ce70b8-selfhosted-hubproxy3` |
| `room` | `xfs1010/excalidraw-local-room:official-4ce70b8-selfhosted-hubproxy3` |

Before replacing an existing tag, keep a backup tag for rollback:

```bash
docker tag \
  xfs1010/excalidraw-local-app:official-4ce70b8-selfhosted-hubproxy3 \
  xfs1010/excalidraw-local-app:official-4ce70b8-selfhosted-hubproxy3-backup-YYYYMMDDHHMMSS
```

Build and publish the app image from this repository root:

```bash
docker build -t xfs1010/excalidraw-local-app:official-4ce70b8-selfhosted-hubproxy3 .
docker push xfs1010/excalidraw-local-app:official-4ce70b8-selfhosted-hubproxy3
```

The `app` image serves the frontend and reverse-proxies:

- `/api/v2/` to `local-store:8081`
- `/socket.io/` to `room:80`

The frontend reads `/runtime-config.js` before loading the app. By default the container writes runtime config that points storage and collaboration to the current browser origin, so a server opened as `http://SERVER:3000` uses `http://SERVER:3000/api/v2/` and `http://SERVER:3000/socket.io/`.

The published images are currently built for `linux/amd64`.

## Deployment Contract

- Keep the Compose service names `local-store` and `room`; the app image proxies to those DNS names.
- Serve the app at the origin root. Subpath deployments must preserve `/api/v2/`, `/socket.io/`, and `/runtime-config.js`.
- Publish only the app port unless intentionally debugging on a trusted network.
- Keep `/runtime-config.js` uncached so runtime endpoint changes take effect after container restarts.

## First Run On A New Linux Host

```bash
mkdir -p /opt/excalidraw-local-stack
cd /opt/excalidraw-local-stack

git clone -b local/self-hosted https://github.com/xfs1010/excalidraw-local.git
cd excalidraw-local

docker compose -f docker-compose.hub.yml pull
docker compose -f docker-compose.hub.yml up -d
docker compose -f docker-compose.hub.yml ps
```

Open:

```text
http://SERVER:3000
```

Only the `app` port is published by default. `local-store` and `room` stay on the private Compose network.

## Optional Runtime Overrides

Copy the example env file if the server is behind a reverse proxy or needs a different bind address:

```bash
cp hub.env.example .env
```

Common reverse-proxy settings:

```dotenv
EXCALIDRAW_BIND_ADDRESS=127.0.0.1
EXCALIDRAW_APP_PORT=3000
EXCALIDRAW_PUBLIC_ORIGIN=https://draw.example.com
```

Use explicit URLs only if storage or collaboration live somewhere else:

```dotenv
EXCALIDRAW_LOCAL_STORAGE_BACKEND_URL=https://draw.example.com
EXCALIDRAW_WS_SERVER_URL=https://draw.example.com
```

## Health Checks

```bash
curl -fsSI http://localhost:3000/
curl -fsS http://localhost:3000/api/v2/healthz
curl -fsSI 'http://localhost:3000/socket.io/?EIO=4&transport=polling'
python3 - <<'PY'
import urllib.request
req = urllib.request.Request(
    "http://localhost:3000/api/v2/post/",
    data=b"x" * (2 * 1024 * 1024),
    method="POST",
)
print(urllib.request.urlopen(req).status)
PY
docker compose -f docker-compose.hub.yml logs --tail=100 app local-store room
```

## Data

Persistent share, room, and file payloads are stored in the named Docker volume `local-store-data`. Stop without deleting data:

```bash
docker compose -f docker-compose.hub.yml down
```

Delete data only when intentional:

```bash
docker compose -f docker-compose.hub.yml down -v
```
