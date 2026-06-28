import type { FileId } from "@excalidraw/element/types";

export type LocalStoredScene = {
  sceneVersion: number;
  iv: number[];
  ciphertext: number[];
};

export type LocalRoomSnapshot = {
  revision: string | null;
  storedScene: LocalStoredScene;
};

export class LocalRoomConflictError extends Error {
  constructor(message: string, public status: number) {
    super(message);
    this.name = "LocalRoomConflictError";
  }
}

const LOCAL_STORAGE_BACKEND_URL = import.meta.env
  .VITE_APP_LOCAL_STORAGE_BACKEND_URL;

export const isLocalStorageBackendEnabled = () =>
  typeof LOCAL_STORAGE_BACKEND_URL === "string" &&
  LOCAL_STORAGE_BACKEND_URL.trim() !== "";

export const getLocalStorageBackendUrl = (path = "") => {
  if (!isLocalStorageBackendEnabled()) {
    return null;
  }

  const baseUrl = LOCAL_STORAGE_BACKEND_URL.replace(/\/+$/, "");
  const normalizedPath = path.startsWith("/") ? path : `/${path}`;

  return `${baseUrl}${normalizedPath}`;
};

export const getBackendV2GetUrl = () =>
  getLocalStorageBackendUrl("/api/v2/") ??
  import.meta.env.VITE_APP_BACKEND_V2_GET_URL;

export const getBackendV2PostUrl = () =>
  getLocalStorageBackendUrl("/api/v2/post/") ??
  import.meta.env.VITE_APP_BACKEND_V2_POST_URL;

const getFileKey = (prefix: string, id: FileId) =>
  `${prefix.replace(/^\/+|\/+$/g, "")}/${id}`;

const toArrayBuffer = (buffer: Uint8Array) => {
  const body = new ArrayBuffer(buffer.byteLength);
  new Uint8Array(body).set(buffer);
  return body;
};

const requireLocalUrl = (path: string) => {
  const url = getLocalStorageBackendUrl(path);

  if (!url) {
    throw new Error("Local storage backend is not configured.");
  }

  return url;
};

const assertOk = async (response: Response, message: string) => {
  if (!response.ok) {
    throw new Error(`${message}: ${response.status}`);
  }
};

export const isLocalRoomConflictError = (
  error: unknown,
): error is LocalRoomConflictError => error instanceof LocalRoomConflictError;

export const loadLocalRoomScene = async (
  roomId: string,
): Promise<LocalRoomSnapshot | null> => {
  const response = await fetch(
    requireLocalUrl(`/api/v2/rooms/${encodeURIComponent(roomId)}`),
  );

  if (response.status === 404) {
    return null;
  }

  await assertOk(response, "Could not load local room scene");
  return {
    revision: response.headers.get("etag"),
    storedScene: await response.json(),
  };
};

export const saveLocalRoomScene = async (
  roomId: string,
  storedScene: LocalStoredScene,
  revision: string | null,
) => {
  const headers: Record<string, string> = {
    "content-type": "application/json",
  };

  if (revision) {
    headers["if-match"] = revision;
  } else {
    headers["if-none-match"] = "*";
  }

  const response = await fetch(
    requireLocalUrl(`/api/v2/rooms/${encodeURIComponent(roomId)}`),
    {
      method: "PUT",
      headers,
      body: JSON.stringify(storedScene),
    },
  );

  if (response.status === 409 || response.status === 412) {
    throw new LocalRoomConflictError(
      `Local room revision conflict: ${response.status}`,
      response.status,
    );
  }

  await assertOk(response, "Could not save local room scene");
  return response.headers.get("etag");
};

export const loadLocalFile = async (prefix: string, id: FileId) => {
  const response = await fetch(
    requireLocalUrl(
      `/api/v2/files/${encodeURIComponent(getFileKey(prefix, id))}`,
    ),
  );

  if (response.status === 404) {
    return null;
  }

  await assertOk(response, "Could not load local file");
  return new Uint8Array(await response.arrayBuffer());
};

export const saveLocalFile = async (
  prefix: string,
  id: FileId,
  buffer: Uint8Array,
) => {
  const response = await fetch(
    requireLocalUrl(
      `/api/v2/files/${encodeURIComponent(getFileKey(prefix, id))}`,
    ),
    {
      method: "PUT",
      body: toArrayBuffer(buffer),
    },
  );

  await assertOk(response, "Could not save local file");
};
