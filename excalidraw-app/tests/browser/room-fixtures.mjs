import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { chromium } from "playwright";
import { newCanvasTestContext } from "./canvas-context.mjs";
import { createCanvas, openPanel } from "./fixtures.mjs";

export const roomFixture = async (t, shared = false, prepare = {}) => {
  const address = process.env.CANVAS_TEST_BASE_URL;
  assert.ok(
    address,
    "Set CANVAS_TEST_BASE_URL to an isolated loopback Vite test instance",
  );
  const url = new URL(address);
  assert.ok(
    ["127.0.0.1", "localhost"].includes(url.hostname) && url.port,
    "Use the isolated loopback test stack",
  );
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const host = await newCanvasTestContext(browser);
  const guest = shared ? host : await newCanvasTestContext(browser);
  // Keep Vite's development hot reload from replacing pages mid-gesture
  // while other workspace tests are being edited. The room socket is separate.
  for (const context of new Set([host, guest])) {
    await context.routeWebSocket(
      (target) => target.host === url.host,
      () => {},
    );
  }
  const first = await host.newPage();
  const second = await guest.newPage();
  await first.goto(url.href);
  await first.waitForFunction(() => !!window.collab);
  if (prepare.host) {
    await prepare.host(first);
  } else if (process.env.CANVAS_TEST_PROFILE === "upgraded") {
    await openPanel(first);
    await createCanvas(first, "协作验收画布");
  }
  if (prepare.guest) {
    await second.goto(url.href);
    await second.waitForFunction(() => !!window.collab);
    await prepare.guest(second);
  }
  if (await first.getByTestId("sidebar-close").isVisible()) {
    await first.getByTestId("sidebar-close").click();
  }
  await first
    .locator('button[title*="实时协作"], button[title*="collaboration" i]')
    .click();
  await first.getByRole("button", { name: /开始会话|Start session/i }).click();
  await first.waitForFunction(() => window.collab?.portal?.isOpen());
  const link = first.url();
  assert.equal(new URL(link).hash.split("=")[0], "#room");
  await first.getByRole("button", { name: /结束会话|Stop session/i }).waitFor();
  await first
    .locator(".Modal__background")
    .last()
    .click({ position: { x: 15, y: 20 } });
  await first.waitForFunction(
    () => document.elementFromPoint(420, 370)?.tagName === "CANVAS",
  );
  await joinRoom(second, link);
  await first.waitForFunction(() => window.collab?.collaborators?.size >= 2);
  return { browser, first, second, link };
};

export const joinRoom = async (page, link) => {
  await page.goto(link);
  await page.waitForFunction(() => window.collab?.portal?.isOpen());
};

export const draw = async (page, key, x, y) => {
  await page.keyboard.press(key);
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 70, y + 55, { steps: 4 });
  await page.mouse.up();
};

export const geometry = (elements) =>
  elements.map(
    ({ id, type, x, y, width, height, isDeleted, fileId, text }) => ({
      id,
      type,
      x,
      y,
      width,
      height,
      isDeleted,
      fileId,
      text,
    }),
  );

export const scene = async (page) =>
  geometry(
    await page.evaluate(() =>
      window.collab.excalidrawAPI.getSceneElementsIncludingDeleted(),
    ),
  );

export const waitForShapes = async (page, types) => {
  try {
    await page.waitForFunction((expected) => {
      const elements = window.collab?.excalidrawAPI?.getSceneElements();
      return expected.every((type) =>
        elements?.some((element) => element.type === type),
      );
    }, types);
  } catch (error) {
    throw new Error(
      `Expected ${types.join(", ")}; visible ${JSON.stringify(
        await scene(page),
      )}`,
      { cause: error },
    );
  }
};

export const dropImage = async (page) => {
  await page.locator("canvas.interactive").evaluate(async (canvas) => {
    const source = document.createElement("canvas");
    source.width = 20;
    source.height = 15;
    const context = source.getContext("2d");
    context.fillStyle = "#525acc";
    context.fillRect(0, 0, source.width, source.height);
    const blob = await new Promise((resolve) =>
      source.toBlob(resolve, "image/png"),
    );
    const transfer = new DataTransfer();
    transfer.items.add(new File([blob], "room.png", { type: "image/png" }));
    canvas.dispatchEvent(
      new DragEvent("drop", {
        bubbles: true,
        cancelable: true,
        clientX: 500,
        clientY: 400,
        dataTransfer: transfer,
      }),
    );
  });
};

export const imageDigest = async (page, fileId) => {
  await page.waitForFunction(
    (id) => !!window.collab.excalidrawAPI.getFiles()[id]?.dataURL,
    fileId,
  );
  return page.evaluate(async (id) => {
    const dataURL = window.collab.excalidrawAPI.getFiles()[id].dataURL;
    const image = new Image();
    image.src = dataURL;
    await image.decode();
    const bytes = await (await fetch(dataURL)).arrayBuffer();
    return Array.from(
      new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)),
    );
  }, fileId);
};

export const restartTestServices = async () => {
  const names = [
    process.env.CANVAS_TEST_ROOM_CONTAINER,
    process.env.CANVAS_TEST_STORE_CONTAINER,
  ];
  for (const name of names) {
    assert.match(
      name || "",
      /^canvas-v1-test-[\w-]+$/,
      "Provide the isolated test containers via CANVAS_TEST_ROOM_CONTAINER and CANVAS_TEST_STORE_CONTAINER",
    );
  }
  await promisify(execFile)("docker", ["restart", ...names]);
};
