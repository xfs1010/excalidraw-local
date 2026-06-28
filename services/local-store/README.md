# Excalidraw Local Store

Small anonymous persistence service for local self-hosted Excalidraw.

## Routes

- `GET /healthz`
- `POST /api/v2/post/`
- `GET /api/v2/:id`
- `PUT /api/v2/rooms/:id`
- `GET /api/v2/rooms/:id`
- `PUT /api/v2/files/:key`
- `GET /api/v2/files/:key`

`POST /api/v2/post/` and `GET /api/v2/:id` mirror the official share backend shape. Room and file routes are local-only support routes for replacing the official Firebase/GCS persistence layer without adding users or accounts. Room `GET` responses include an `ETag`; room `PUT` calls use `If-None-Match: *` for first writes or `If-Match` for updates so concurrent room snapshots do not silently overwrite one another.

## Configuration

- `PORT`: service port, default `8081`.
- `HOST`: listen host, default `127.0.0.1`. Set `0.0.0.0` only when a reverse proxy or container network is ready.
- `EXCALIDRAW_LOCAL_STORE_DIR`: storage directory, default `services/local-store/data`.
- `DATA_DIR`: fallback storage directory if `EXCALIDRAW_LOCAL_STORE_DIR` is not set.
- `FILE_SIZE_LIMIT`: file upload limit in bytes, default 25 MiB.
- `LOCAL_STORE_ALLOWED_ORIGINS`: comma-separated CORS allowlist. The default `local` allows loopback browser origins only. Use `*` only behind trusted deployment controls.

Run:

```powershell
yarn start:local-store
```
