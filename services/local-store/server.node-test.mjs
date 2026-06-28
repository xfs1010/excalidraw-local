import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { promisify } from "node:util";

import { createServer, getConfig } from "./server.mjs";

const execFileAsync = promisify(execFile);

const withServer = async (fn, overrides = {}) => {
  const dataDir = await mkdtemp(join(tmpdir(), "excalidraw-local-store-"));
  const server = createServer({ ...overrides, dataDir, port: 0 });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();

  try {
    await fn(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await rm(dataDir, { recursive: true, force: true });
  }
};

test("stores and loads official share payload bytes", async () => {
  await withServer(async (baseUrl) => {
    const payload = new Uint8Array([1, 2, 3, 4]);
    const postResponse = await fetch(`${baseUrl}/api/v2/post/`, {
      method: "POST",
      body: payload,
    });

    assert.equal(postResponse.status, 200);
    const json = await postResponse.json();
    assert.equal(typeof json.id, "string");
    assert.match(json.data, /\/api\/v2\//);

    const getResponse = await fetch(`${baseUrl}/api/v2/${json.id}`);
    assert.equal(getResponse.status, 200);
    assert.deepEqual(
      Array.from(new Uint8Array(await getResponse.arrayBuffer())),
      Array.from(payload),
    );
  });
});

test("stores and loads room snapshots as JSON", async () => {
  await withServer(async (baseUrl) => {
    const room = { sceneVersion: 1, iv: [1], ciphertext: [2] };
    const putResponse = await fetch(`${baseUrl}/api/v2/rooms/room_1`, {
      method: "PUT",
      headers: {
        "content-type": "application/json",
        "if-none-match": "*",
      },
      body: JSON.stringify(room),
    });

    assert.equal(putResponse.status, 200);

    const getResponse = await fetch(`${baseUrl}/api/v2/rooms/room_1`);
    assert.equal(getResponse.status, 200);
    assert.deepEqual(await getResponse.json(), room);
  });
});

test("exposes room revisions to browser CORS fetches", async () => {
  await withServer(async (baseUrl) => {
    const room = { sceneVersion: 1, iv: [1], ciphertext: [2] };
    const putResponse = await fetch(`${baseUrl}/api/v2/rooms/room_1`, {
      method: "PUT",
      headers: {
        "content-type": "application/json",
        "if-none-match": "*",
        origin: "http://localhost:3000",
      },
      body: JSON.stringify(room),
    });

    assert.equal(putResponse.status, 200);
    assert.equal(putResponse.headers.get("access-control-expose-headers"), "etag");

    const getResponse = await fetch(`${baseUrl}/api/v2/rooms/room_1`, {
      headers: {
        origin: "http://localhost:3000",
      },
    });

    assert.equal(getResponse.status, 200);
    assert.ok(getResponse.headers.get("etag"));
    assert.equal(getResponse.headers.get("access-control-expose-headers"), "etag");
  });
});

test("rejects room writes without a create or update precondition", async () => {
  await withServer(async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/v2/rooms/room_1`, {
      method: "PUT",
      headers: {
        "content-type": "application/json",
      },
      body: JSON.stringify({ sceneVersion: 1, iv: [1], ciphertext: [2] }),
    });

    assert.equal(response.status, 428);
  });
});

test("rejects stale room revisions and preserves newer data", async () => {
  await withServer(async (baseUrl) => {
    const firstRoom = { sceneVersion: 1, iv: [1], ciphertext: [2] };
    const createResponse = await fetch(`${baseUrl}/api/v2/rooms/room_1`, {
      method: "PUT",
      headers: {
        "content-type": "application/json",
        "if-none-match": "*",
      },
      body: JSON.stringify(firstRoom),
    });

    assert.equal(createResponse.status, 200);
    const firstRevision = createResponse.headers.get("etag");
    assert.ok(firstRevision);

    const secondRoom = { sceneVersion: 2, iv: [3], ciphertext: [4] };
    const updateResponse = await fetch(`${baseUrl}/api/v2/rooms/room_1`, {
      method: "PUT",
      headers: {
        "content-type": "application/json",
        "if-match": firstRevision,
      },
      body: JSON.stringify(secondRoom),
    });

    assert.equal(updateResponse.status, 200);

    const staleResponse = await fetch(`${baseUrl}/api/v2/rooms/room_1`, {
      method: "PUT",
      headers: {
        "content-type": "application/json",
        "if-match": firstRevision,
      },
      body: JSON.stringify({ sceneVersion: 3, iv: [5], ciphertext: [6] }),
    });

    assert.equal(staleResponse.status, 409);

    const getResponse = await fetch(`${baseUrl}/api/v2/rooms/room_1`);
    assert.equal(getResponse.status, 200);
    assert.deepEqual(await getResponse.json(), secondRoom);
  });
});

test("stores file payloads under encoded nested keys", async () => {
  await withServer(async (baseUrl) => {
    const key = encodeURIComponent("files/rooms/room_1/file_1");
    const payload = new Uint8Array([9, 8, 7]);
    const putResponse = await fetch(`${baseUrl}/api/v2/files/${key}`, {
      method: "PUT",
      body: payload,
    });

    assert.equal(putResponse.status, 200);

    const getResponse = await fetch(`${baseUrl}/api/v2/files/${key}`);
    assert.equal(getResponse.status, 200);
    assert.deepEqual(
      Array.from(new Uint8Array(await getResponse.arrayBuffer())),
      Array.from(payload),
    );
  });
});

test("rejects invalid room JSON", async () => {
  await withServer(async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/v2/rooms/room_1`, {
      method: "PUT",
      body: "{not json",
    });

    assert.equal(response.status, 400);
  });
});

test("rejects room JSON without the encrypted scene shape", async () => {
  await withServer(async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/v2/rooms/room_1`, {
      method: "PUT",
      headers: {
        "content-type": "application/json",
        "if-none-match": "*",
      },
      body: JSON.stringify({ hello: "world" }),
    });

    assert.equal(response.status, 400);
    assert.match((await response.json()).message, /sceneVersion/);
  });
});

test("rejects oversized share payloads with JSON 413 response", async () => {
  await withServer(
    async (baseUrl) => {
      const response = await fetch(`${baseUrl}/api/v2/post/`, {
        method: "POST",
        body: new Uint8Array([1, 2, 3]),
      });

      assert.equal(response.status, 413);
      assert.deepEqual(await response.json(), {
        error_class: "RequestTooLargeError",
        message: "Data is too large.",
        max_limit: 2,
      });
    },
    { shareLimit: 2 },
  );
});

test("binds local-store to loopback by default", () => {
  assert.equal(getConfig({}).host, "127.0.0.1");
  assert.equal(getConfig({ host: "0.0.0.0" }).host, "0.0.0.0");
});

test("rejects non-local browser origins by default", async () => {
  await withServer(async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/v2/post/`, {
      method: "POST",
      headers: {
        origin: "https://example.com",
      },
      body: new Uint8Array([1, 2, 3]),
    });

    assert.equal(response.status, 403);
  });
});

test("imports local-store from node eval contexts", async () => {
  await execFileAsync(process.execPath, [
    "-e",
    "import('./services/local-store/server.mjs')",
  ], {
    cwd: new URL("../..", import.meta.url),
  });
});
