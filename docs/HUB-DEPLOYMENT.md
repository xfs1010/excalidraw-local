# Docker Hub Deployment

This path runs the self-hosted stack from prebuilt Docker Hub images. It does not need the adjacent `excalidraw-room` checkout and does not build source code on the target machine.

## Images

The default tag is `official-4ce70b8-selfhosted-hubproxy1`.

| Service | Image |
| --- | --- |
| `app` | `xfs1010/excalidraw-local-app:official-4ce70b8-selfhosted-hubproxy1` |
| `local-store` | `xfs1010/excalidraw-local-store:official-4ce70b8-selfhosted-hubproxy1` |
| `room` | `xfs1010/excalidraw-local-room:official-4ce70b8-selfhosted-hubproxy1` |

The `app` image serves the frontend and reverse-proxies:

- `/api/v2/` to `local-store:8081`
- `/socket.io/` to `room:80`

The frontend reads `/runtime-config.js` before loading the app. By default the container writes runtime config that points storage and collaboration to the current browser origin, so a server opened as `http://SERVER:3000` uses `http://SERVER:3000/api/v2/` and `http://SERVER:3000/socket.io/`.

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
