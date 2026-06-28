import { createHash, randomBytes } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import { createServer as createHttpServer } from "node:http";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));

const DEFAULT_PORT = 8081;
const DEFAULT_HOST = "127.0.0.1";
const DEFAULT_DATA_DIR = resolve(__dirname, "data");
const DEFAULT_ALLOWED_ORIGINS = "local";
const SHARE_LIMIT = 2 * 1024 * 1024;
const ROOM_LIMIT = 8 * 1024 * 1024;
const FILE_LIMIT = 25 * 1024 * 1024;

const JSON_HEADERS = { "content-type": "application/json; charset=utf-8" };
const BYTE_HEADERS = { "content-type": "application/octet-stream" };

const normalizeAllowedOrigins = (value) => {
  const origins = Array.isArray(value)
    ? value
    : String(value).split(",");

  return origins.map((origin) => origin.trim()).filter(Boolean);
};

export const getConfig = (overrides = {}) => ({
  allowedOrigins: normalizeAllowedOrigins(
    overrides.allowedOrigins ??
      process.env.LOCAL_STORE_ALLOWED_ORIGINS ??
      DEFAULT_ALLOWED_ORIGINS,
  ),
  dataDir:
    overrides.dataDir ??
    process.env.EXCALIDRAW_LOCAL_STORE_DIR ??
    process.env.DATA_DIR ??
    DEFAULT_DATA_DIR,
  fileLimit: Number(overrides.fileLimit ?? process.env.FILE_SIZE_LIMIT ?? FILE_LIMIT),
  host: overrides.host ?? process.env.HOST ?? DEFAULT_HOST,
  port: Number(overrides.port ?? process.env.PORT ?? DEFAULT_PORT),
  roomLimit: Number(overrides.roomLimit ?? ROOM_LIMIT),
  shareLimit: Number(overrides.shareLimit ?? SHARE_LIMIT),
});

const sendJson = (res, status, value) => {
  res.writeHead(status, JSON_HEADERS);
  res.end(JSON.stringify(value));
};

const sendNotFound = (res) => {
  sendJson(res, 404, { message: "Could not find the file." });
};

const isLocalOrigin = (origin) => {
  try {
    const { hostname, protocol } = new URL(origin);
    return (
      (protocol === "http:" || protocol === "https:") &&
      (hostname === "localhost" ||
        hostname === "127.0.0.1" ||
        hostname === "::1" ||
        hostname === "[::1]")
    );
  } catch {
    return false;
  }
};

const isAllowedOrigin = (origin, allowedOrigins) =>
  !origin ||
  allowedOrigins.includes("*") ||
  allowedOrigins.includes(origin) ||
  (allowedOrigins.includes("local") && isLocalOrigin(origin));

const setCorsHeaders = (req, res, config) => {
  const origin = req.headers.origin;
  if (!isAllowedOrigin(origin, config.allowedOrigins)) {
    return false;
  }

  if (origin) {
    res.setHeader(
      "access-control-allow-origin",
      config.allowedOrigins.includes("*") ? "*" : origin,
    );
    res.setHeader("vary", "origin");
  } else if (config.allowedOrigins.includes("*")) {
    res.setHeader("access-control-allow-origin", "*");
  }

  res.setHeader("access-control-allow-methods", "GET,POST,PUT,OPTIONS");
  res.setHeader(
    "access-control-allow-headers",
    "content-type,if-match,if-none-match",
  );
  res.setHeader("access-control-expose-headers", "etag");
  res.setHeader("access-control-max-age", "86400");

  return true;
};

const safeSegment = (value) => {
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(value)) {
    const error = new Error("Invalid storage key.");
    error.status = 400;
    throw error;
  }
  return value;
};

const hashKey = (value) =>
  createHash("sha256").update(value).digest("base64url");

const getFileRevision = async (filePath) => {
  try {
    return hashKey(await readFile(filePath));
  } catch (error) {
    if (error.code === "ENOENT") {
      return null;
    }
    throw error;
  }
};

const getHeader = (value) => {
  if (Array.isArray(value)) {
    return value[0];
  }
  return value;
};

const createHttpError = (status, message, extra = {}) => {
  const error = new Error(message);
  error.status = status;
  Object.assign(error, extra);
  return error;
};

const roomLocks = new Map();

const withRoomLock = async (key, task) => {
  const previous = roomLocks.get(key) ?? Promise.resolve();
  let release;
  const next = new Promise((resolveLock) => {
    release = resolveLock;
  });
  const lock = previous.then(() => next);
  roomLocks.set(key, lock);

  await previous;
  try {
    return await task();
  } finally {
    release();
    if (roomLocks.get(key) === lock) {
      roomLocks.delete(key);
    }
  }
};

const ensureParent = async (filePath) => {
  await mkdir(dirname(filePath), { recursive: true });
};

const writeAtomic = async (filePath, body) => {
  await ensureParent(filePath);
  const tempPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  await writeFile(tempPath, body);
  await rename(tempPath, filePath);
};

const readBody = (req, limit) =>
  new Promise((resolveBody, rejectBody) => {
    const chunks = [];
    let size = 0;
    let settled = false;

    req.on("data", (chunk) => {
      if (settled) {
        return;
      }
      size += chunk.length;
      if (size > limit) {
        settled = true;
        const error = new Error("Data is too large.");
        error.status = 413;
        error.max_limit = limit;
        rejectBody(error);
        return;
      }
      chunks.push(chunk);
    });

    req.on("end", () => {
      if (!settled) {
        settled = true;
        resolveBody(Buffer.concat(chunks));
      }
    });

    req.on("error", (error) => {
      if (!settled) {
        settled = true;
        rejectBody(error);
      }
    });
  });

const streamFile = async (res, filePath, headers = BYTE_HEADERS) => {
  try {
    await stat(filePath);
    res.writeHead(200, headers);
    createReadStream(filePath).pipe(res);
  } catch {
    sendNotFound(res);
  }
};

const streamRoom = async (res, filePath) => {
  try {
    const body = await readFile(filePath);
    res.writeHead(200, {
      ...JSON_HEADERS,
      etag: hashKey(body),
    });
    res.end(body);
  } catch {
    sendNotFound(res);
  }
};

const sharePath = (dataDir, id) => join(dataDir, "share", `${safeSegment(id)}.bin`);
const roomPath = (dataDir, id) => join(dataDir, "rooms", `${safeSegment(id)}.json`);
const filePath = (dataDir, key) => join(dataDir, "files", `${hashKey(key)}.bin`);

const isByteArray = (value) =>
  Array.isArray(value) &&
  value.every((item) => Number.isInteger(item) && item >= 0 && item <= 255);

const isStoredScene = (value) =>
  value &&
  typeof value === "object" &&
  Number.isFinite(value.sceneVersion) &&
  isByteArray(value.iv) &&
  isByteArray(value.ciphertext);

const createShare = async (req, res, config) => {
  const body = await readBody(req, config.shareLimit);
  const id = randomBytes(16).toString("base64url");
  await writeAtomic(sharePath(config.dataDir, id), body);
  const host = req.headers.host ?? `localhost:${config.port}`;
  sendJson(res, 200, {
    id,
    data: `http://${host}/api/v2/${id}`,
  });
};

const saveRoom = async (req, res, config, id) => {
  const body = await readBody(req, config.roomLimit);
  let roomPayload;

  try {
    roomPayload = JSON.parse(body.toString("utf8"));
  } catch {
    sendJson(res, 400, { message: "Room payload must be JSON." });
    return;
  }

  if (!isStoredScene(roomPayload)) {
    sendJson(res, 400, {
      message:
        "Room payload must include sceneVersion, iv, and ciphertext byte arrays.",
    });
    return;
  }

  const filePath = roomPath(config.dataDir, id);
  await withRoomLock(filePath, async () => {
    const currentRevision = await getFileRevision(filePath);
    const ifMatch = getHeader(req.headers["if-match"]);
    const ifNoneMatch = getHeader(req.headers["if-none-match"]);

    if (currentRevision) {
      if (ifNoneMatch === "*") {
        throw createHttpError(412, "Room already exists.", {
          revision: currentRevision,
        });
      }
      if (!ifMatch) {
        throw createHttpError(428, "Room update requires If-Match.", {
          revision: currentRevision,
        });
      }
      if (ifMatch !== currentRevision) {
        throw createHttpError(409, "Room revision conflict.", {
          revision: currentRevision,
        });
      }
    } else if (ifMatch && ifMatch !== "*") {
      throw createHttpError(409, "Room revision conflict.");
    } else if (ifNoneMatch !== "*") {
      throw createHttpError(428, "Room create requires If-None-Match.");
    }

    await writeAtomic(filePath, body);
    const revision = hashKey(body);
    res.setHeader("etag", revision);
    sendJson(res, 200, { id, revision });
  });
};

const saveFile = async (req, res, config, key) => {
  const body = await readBody(req, config.fileLimit);
  await writeAtomic(filePath(config.dataDir, key), body);
  sendJson(res, 200, { id: key });
};

const parseUrl = (req) => new URL(req.url ?? "/", "http://localhost");

export const createServer = (overrides = {}) => {
  const config = getConfig(overrides);

  return createHttpServer(async (req, res) => {
    if (!setCorsHeaders(req, res, config)) {
      sendJson(res, 403, { message: "Origin is not allowed." });
      return;
    }

    if (req.method === "OPTIONS") {
      res.writeHead(204);
      res.end();
      return;
    }

    try {
      const url = parseUrl(req);
      const pathname = url.pathname;

      if (req.method === "GET" && pathname === "/healthz") {
        sendJson(res, 200, { ok: true });
        return;
      }

      if (
        req.method === "POST" &&
        (pathname === "/api/v2/post/" || pathname === "/api/v2/post")
      ) {
        await createShare(req, res, config);
        return;
      }

      if (req.method === "GET" && /^\/api\/v2\/[^/]+$/.test(pathname)) {
        const id = decodeURIComponent(pathname.slice("/api/v2/".length));
        await streamFile(res, sharePath(config.dataDir, id));
        return;
      }

      if (pathname.startsWith("/api/v2/rooms/")) {
        const id = decodeURIComponent(pathname.slice("/api/v2/rooms/".length));
        if (req.method === "GET") {
          await streamRoom(res, roomPath(config.dataDir, id));
          return;
        }
        if (req.method === "PUT") {
          await saveRoom(req, res, config, id);
          return;
        }
      }

      if (pathname.startsWith("/api/v2/files/")) {
        const key = decodeURIComponent(pathname.slice("/api/v2/files/".length));
        if (req.method === "GET") {
          await streamFile(res, filePath(config.dataDir, key));
          return;
        }
        if (req.method === "PUT") {
          await saveFile(req, res, config, key);
          return;
        }
      }

      sendNotFound(res);
    } catch (error) {
      const status = error.status ?? 500;
      const payload = { message: error.message ?? "Internal server error." };
      if (error.max_limit) {
        payload.error_class = "RequestTooLargeError";
        payload.max_limit = error.max_limit;
      }
      sendJson(res, status, payload);
    }
  });
};

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const config = getConfig();
  const server = createServer(config);

  server.listen(config.port, config.host, () => {
    console.log(
      `Excalidraw local store listening on http://${config.host}:${config.port}`,
    );
    console.log(`Data directory: ${config.dataDir}`);
  });
}
