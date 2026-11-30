import assert from "node:assert/strict";
import { test } from "node:test";
import { createCanvas, openPanel } from "./fixtures.mjs";
import {
  draw,
  dropImage,
  geometry,
  imageDigest,
  joinRoom,
  restartTestServices,
  roomFixture,
  scene,
  waitForShapes,
} from "./room-fixtures.mjs";

for (const shared of [false, true]) {
  test(`C1 concurrent drawing and durable images (${
    shared ? "two windows" : "two participants"
  })`, async (t) => {
    const { browser, first, second, link } = await roomFixture(t, shared);
    const openPrivateCanvas = async (participant, name) => {
      const local = await participant.context().newPage();
      await local.goto(process.env.CANVAS_TEST_BASE_URL);
      await openPanel(local);
      await createCanvas(local, name);
      return local;
    };
    const privateA = await openPrivateCanvas(first, "协作者甲的本地画布");
    const privateB = await openPrivateCanvas(second, "协作者乙的本地画布");
    await Promise.all([
      draw(first, "r", 420, 370),
      draw(second, "d", 700, 350),
      draw(privateA, "o", 450, 420),
      draw(privateB, "l", 690, 480),
    ]);
    const originals = [];
    const canvasIds = [];
    for (const [page, type] of [
      [privateA, "ellipse"],
      [privateB, "line"],
    ]) {
      await waitForShapes(page, [type]);
      await page.getByTitle("保存当前画布", { exact: true }).click();
      await page.getByText("已保存到本地画布。", { exact: true }).waitFor();
      canvasIds.push(
        await page.evaluate(
          async (name) => {
            const { LocalCanvasStorage } = await import(
              "/data/localCanvasStorage.ts"
            );
            return (await LocalCanvasStorage.list()).find(
              (canvas) => canvas.name === name,
            )?.id;
          },
          page === privateA ? "协作者甲的本地画布" : "协作者乙的本地画布",
        ),
      );
      const actual = (await scene(page)).filter((e) => !e.isDeleted);
      assert.deepEqual(
        actual.map((e) => e.type),
        [type],
      );
      originals.push(actual);
    }
    await Promise.all([
      waitForShapes(first, ["rectangle", "diamond"]),
      waitForShapes(second, ["rectangle", "diamond"]),
    ]);
    await dropImage(first);
    await waitForShapes(second, ["image"]);
    const visible = (await scene(first)).filter((e) => !e.isDeleted);
    assert.deepEqual(visible.map((e) => e.type).sort(), [
      "diamond",
      "image",
      "rectangle",
    ]);
    assert.deepEqual(
      (await scene(second))
        .filter((e) => !e.isDeleted)
        .map((e) => e.id)
        .sort(),
      visible.map((e) => e.id).sort(),
    );
    for (const [index, page] of [privateA, privateB].entries()) {
      await page.reload();
      await waitForShapes(page, [originals[index][0].type]);
      assert.deepEqual(
        (await scene(page)).filter((e) => !e.isDeleted),
        originals[index],
      );
      const stored = await page.evaluate(async (id) => {
        const { LocalCanvasStorage } = await import(
          "/data/localCanvasStorage.ts"
        );
        return (await LocalCanvasStorage.load(id))?.elements;
      }, canvasIds[index]);
      assert.deepEqual(
        geometry(stored.filter((e) => !e.isDeleted)),
        originals[index],
      );
      await page.close();
    }
    const fileId = visible.find((e) => e.type === "image").fileId;
    const digest = await imageDigest(first, fileId);
    assert.deepEqual(await imageDigest(second, fileId), digest);
    await first.waitForFunction(
      () => window.collab.getRoomSaveStatus() === "saved",
      undefined,
      { timeout: 75000 },
    );
    await Promise.all([first.close(), second.close()]);
    await restartTestServices();
    const fresh = await browser.newContext();
    const restored = await fresh.newPage();
    await joinRoom(restored, link);
    const persisted = await restored.evaluate(async () => {
      const { loadFromFirebase } = await import("/data/firebase.ts");
      const { roomId, roomKey } = window.collab.portal;
      return (await loadFromFirebase(roomId, roomKey, null))
        ?.filter((e) => !e.isDeleted)
        .map((e) => e.id);
    });
    assert.deepEqual(
      persisted?.sort(),
      visible.map((e) => e.id).sort(),
      "actual server readback after restart",
    );
    await waitForShapes(restored, ["rectangle", "diamond", "image"]);
    assert.deepEqual(
      (await scene(restored)).filter((e) => !e.isDeleted),
      visible,
    );
    assert.deepEqual(await imageDigest(restored, fileId), digest);
  });
}

const leaveRoom = async (page) => {
  if (await page.getByTestId("sidebar-close").isVisible()) {
    await page.getByTestId("sidebar-close").click();
  }
  await page
    .locator('button[title*="实时协作"], button[title*="collaboration" i]')
    .click();
  page.once("dialog", (dialog) => dialog.accept());
  await page.getByRole("button", { name: /结束会话|Stop session/i }).click();
  await page.waitForFunction(
    () => !window.location.hash && !window.collab.isCollaborating(),
  );
};

for (const shared of [false, true]) {
  test(`C4 host and guest return to their own local canvas (${
    shared ? "two windows" : "two participants"
  })`, async (t) => {
    const named = async (page, name, key) => {
      await openPanel(page);
      await createCanvas(page, name);
      await draw(page, key, 480, 320);
      await page.getByTitle("保存当前画布", { exact: true }).click();
      await page.getByTestId("sidebar-close").click();
    };
    const { first, second } = await roomFixture(t, shared, {
      host: (page) => named(page, "房主私人稿", "r"),
      guest: (page) => named(page, "加入者私人稿", "o"),
    });
    await waitForShapes(second, ["rectangle"]);
    await draw(second, "d", 680, 310);
    await waitForShapes(first, ["diamond"]);
    // Exercise both orders. The remaining peer must retain the room scene.
    const [leaving, remaining, firstType, secondType] = shared
      ? [second, first, "ellipse", "rectangle"]
      : [first, second, "rectangle", "ellipse"];
    await leaveRoom(leaving);
    await waitForShapes(leaving, [firstType]);
    assert.equal((await scene(leaving)).filter((e) => !e.isDeleted).length, 1);
    await waitForShapes(remaining, ["rectangle", "diamond"]);
    await leaveRoom(remaining);
    await remaining.reload();
    await waitForShapes(remaining, [secondType]);
    assert.equal(
      (await scene(remaining)).filter((e) => !e.isDeleted).length,
      1,
    );
  });

  test(`C3 intentional deletion survives a stale reconnect (${
    shared ? "two windows" : "two participants"
  })`, async (t) => {
    const { first, second, browser, link } = await roomFixture(t, shared);
    await draw(first, "r", 500, 330);
    await waitForShapes(second, ["rectangle"]);
    const original = (await scene(first)).find((e) => e.type === "rectangle");
    await second.evaluate(() => window.collab.portal.socket.disconnect());
    await first
      .locator("canvas.interactive")
      .click({ position: { x: 510, y: 340 } });
    await first.keyboard.press("Control+a");
    await first.keyboard.press("Delete");
    await first.waitForFunction(
      (id) =>
        window.collab
          .getSceneElementsIncludingDeleted()
          .some((e) => e.id === id && e.isDeleted),
      original.id,
    );
    await draw(second, "d", 700, 430);
    await second.evaluate(() => window.collab.portal.socket.connect());
    await first.waitForFunction(
      (id) => {
        const elements = window.collab.getSceneElementsIncludingDeleted();
        return (
          elements.some((e) => e.id === id && e.isDeleted) &&
          elements.some((e) => e.type === "diamond" && !e.isDeleted)
        );
      },
      original.id,
      { timeout: 75000 },
    );
    await first.waitForFunction(
      () => window.collab.getRoomSaveStatus() === "saved",
      undefined,
      { timeout: 75000 },
    );
    const fresh = await browser.newContext();
    const reopened = await fresh.newPage();
    await joinRoom(reopened, link);
    await waitForShapes(reopened, ["diamond"]);
    assert.equal(
      (await scene(reopened)).find((e) => e.id === original.id)?.isDeleted,
      true,
    );
  });
}

test("C5 failed image upload keeps the room open until a retry persists both edits", async (t) => {
  const { first, second, browser, link } = await roomFixture(t);
  await first.route("**/api/v2/files/**", (route) =>
    route.request().method() === "PUT"
      ? route.fulfill({ status: 503, body: "test: upload unavailable" })
      : route.continue(),
  );
  await dropImage(first);
  await waitForShapes(first, ["image"]);
  await draw(second, "o", 740, 400);
  await waitForShapes(first, ["ellipse"]);
  assert.equal(
    await first.evaluate(() => window.collab.getRoomSaveStatus() === "saved"),
    false,
  );
  const stayed = await first.evaluate(() =>
    window.collab.stopCollaboration(false),
  );
  assert.equal(stayed, false);
  const image = (await scene(first)).find((e) => e.type === "image");
  const digest = await imageDigest(first, image.fileId);
  await first.unroute("**/api/v2/files/**");
  // Retrying through the exit action waits for both image and scene.
  assert.equal(
    await first.evaluate(() => window.collab.stopCollaboration(false)),
    true,
  );
  await first.close();
  await second.close();
  const fresh = await browser.newContext();
  const page = await fresh.newPage();
  await joinRoom(page, link);
  await waitForShapes(page, ["ellipse", "image"]);
  assert.deepEqual(await imageDigest(page, image.fileId), digest);
});

for (const deletion of [false, true]) {
  test(
    deletion
      ? "C2 deletion versus an offline edit of the same text"
      : "C2 concurrent edits of the same text preserve both versions",
    async (t) => {
      const { first, second, browser, link } = await roomFixture(t);
      await first.keyboard.press("t");
      await first.mouse.click(500, 320);
      await first.keyboard.insertText("shared text");
      await first.keyboard.press("Escape");
      await waitForShapes(second, ["text"]);
      const base = await first.evaluate(() =>
        window.collab.excalidrawAPI
          .getSceneElements()
          .find((e) => e.type === "text"),
      );
      const [online, offline] = deletion ? [second, first] : [first, second];
      await offline.evaluate(() => window.collab.portal.socket.disconnect());
      await offline.route("**/api/v2/rooms/**", (route) =>
        route.request().method() === "PUT" ? route.abort() : route.continue(),
      );
      const edit = (page, text, nonce, isDeleted) =>
        page.evaluate(
          ({ base, text, nonce, isDeleted }) => {
            // Both edits start at the same revision. Choose deterministic nonces,
            // then deliver through the real editor, socket, merge and database.
            const api = window.collab.excalidrawAPI;
            api.updateScene({
              elements: api.getSceneElementsIncludingDeleted().map((e) =>
                e.id === base.id
                  ? {
                      ...base,
                      text,
                      originalText: text,
                      isDeleted,
                      version: base.version + 1,
                      versionNonce: nonce,
                    }
                  : e,
              ),
            });
          },
          { base, text, nonce, isDeleted },
        );
      await Promise.all([
        edit(online, "online version", 11, deletion),
        edit(offline, "offline version", 33, false),
      ]);
      await offline.unroute("**/api/v2/rooms/**");
      await offline.evaluate(() => window.collab.portal.socket.connect());
      const waitForWinner = (page) =>
        page.waitForFunction(
          ({ id, deletion }) => {
            const found = window.collab?.excalidrawAPI
              ?.getSceneElementsIncludingDeleted()
              .find((e) => e.id === id);
            return (
              found?.text === "online version" && found.isDeleted === deletion
            );
          },
          { id: base.id, deletion },
          { timeout: 75000 },
        );
      await Promise.all([waitForWinner(online), waitForWinner(offline)]);
      const copy = await offline.evaluate(async () => {
        const copies = await window.collab.listRecoveryCopies();
        if (!copies.length) return null;
        const { loadRoomRecovery } = await import("/collab/roomRecovery.ts");
        const { roomId, roomKey } = window.collab.portal;
        return await loadRoomRecovery(roomId, roomKey, copies[0].id);
      });
      assert.equal(
        copy?.elements?.find((e) => e.id === base.id)?.text,
        "offline version",
      );
      await online.waitForFunction(
        () => window.collab.getRoomSaveStatus() === "saved",
        undefined,
        { timeout: 75000 },
      );
      await Promise.all([online.close(), offline.close()]);
      const fresh = await browser.newContext();
      const reopened = await fresh.newPage();
      await joinRoom(reopened, link);
      await waitForWinner(reopened);
    },
  );
}
