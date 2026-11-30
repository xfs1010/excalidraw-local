import assert from "node:assert/strict";
import test from "node:test";
import { chromium } from "playwright";

import { newCanvasTestContext } from "./canvas-context.mjs";
import { createCanvas, openPage, openPanel } from "./fixtures.mjs";

const base = process.env.CANVAS_TEST_BASE_URL;
if (
  !base ||
  !["127.0.0.1", "localhost", "[::1]"].includes(new URL(base).hostname)
) {
  throw new Error("Set CANVAS_TEST_BASE_URL to an isolated local test app.");
}

const displayedText = (page) =>
  page.evaluate(() =>
    window.collab.excalidrawAPI
      .getSceneElements()
      .filter((el) => el.type === "text")
      .map(({ id, text }) => ({ id, text })),
  );

async function writeText(page, text, creating = false) {
  if (creating) {
    await page.getByTestId("toolbar-text").click();
    await page.mouse.click(360, 260);
  } else {
    await page.getByTestId("toolbar-selection").click();
    await page
      .locator("canvas.interactive")
      .click({ position: { x: 340, y: 400 } });
    await page.keyboard.press("Control+a");
    await page.keyboard.press("Enter");
  }
  const input = page.locator(".excalidraw-textEditorContainer > textarea");
  await input.fill(text);
  await input.press("Escape");
  await page.waitForFunction(
    (expected) =>
      window.collab.excalidrawAPI
        .getSceneElements()
        .some((el) => el.text === expected),
    text,
  );
}

async function firstSave(page) {
  const save = page.getByTitle("保存当前画布", { exact: true });
  if (!(await save.isVisible())) {
    await openPanel(page);
  }
  await save.click();
  await page.waitForFunction(
    () => !document.querySelector('button[title="保存当前画布"]').disabled,
  );
}

async function setup(t) {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const context = await newCanvasTestContext(browser, { locale: "zh-CN" });
  context.setDefaultTimeout(8000);
  const first = await openPage(context);
  await createCanvas(first, "同一文档");
  await writeText(first, "初始文案", true);
  await firstSave(first);
  const second = await openPage(context);
  const [initial] = await displayedText(first);
  assert.deepEqual(await displayedText(second), [initial]);
  for (const page of [first, second]) {
    await page.evaluate(() => {
      const timer = window.setTimeout.bind(window);
      window.setTimeout = (fn, delay, ...args) =>
        timer(fn, delay === 500 ? 60_000 : delay, ...args);
    });
  }
  return { first, second, initial };
}

const copyTitle = (page) =>
  page.locator(".local-canvases__name").filter({ hasText: "（恢复副本）" });
const currentTitle = (page) =>
  page
    .locator(".local-canvases__item[data-active=true] .local-canvases__name")
    .innerText();
async function reopen(page, name) {
  await page.reload();
  await openPanel(page);
  await page.getByTitle(name, { exact: true }).click();
  await page.waitForFunction(
    (expected) =>
      document.querySelector(
        ".local-canvases__item[data-active=true] .local-canvases__name",
      )?.textContent === expected,
    name,
  );
}

for (const winner of ["first", "second"]) {
  test(`W2 same text edited in both windows retains both versions after ${winner} saves first`, async (t) => {
    const { first, second, initial } = await setup(t);
    await writeText(first, "甲的修改");
    await writeText(second, "乙的修改");
    const [original, other, originalText, otherText] =
      winner === "first"
        ? [first, second, "甲的修改", "乙的修改"]
        : [second, first, "乙的修改", "甲的修改"];
    await firstSave(original);
    await firstSave(other);
    const copies = copyTitle(other);
    await copies.first().waitFor();
    const name = await copies.first().innerText();
    await Promise.all([firstSave(original), firstSave(other)]);
    await firstSave(other);
    assert.equal(
      await copies.count(),
      1,
      "repeated saves must reuse the same conflict copy",
    );
    await reopen(original, "同一文档");
    await reopen(other, name);
    assert.deepEqual(await displayedText(original), [
      { id: initial.id, text: originalText },
    ]);
    assert.deepEqual(await displayedText(other), [
      { id: initial.id, text: otherText },
    ]);
    assert.equal(await copies.count(), 1);
  });
}

test("W2 a rename while another window edits text preserves the new title and the draft", async (t) => {
  const { first, second, initial } = await setup(t);
  await writeText(second, "保留乙的文字");
  const row = first.getByTitle("同一文档", { exact: true }).locator("..");
  await row.getByTitle("重命名").click();
  await first.getByLabel("画布名称").fill("新名称");
  await first.getByRole("button", { name: "保存名称", exact: true }).click();
  await first
    .getByRole("dialog", { name: "重命名本地画布" })
    .waitFor({ state: "hidden" });
  await firstSave(second);
  const copy = copyTitle(second);
  await copy.first().waitFor();
  const name = await copy.first().textContent();
  await reopen(first, "新名称");
  await reopen(second, name);
  assert.deepEqual(await displayedText(first), [
    { id: initial.id, text: "初始文案" },
  ]);
  assert.deepEqual(await displayedText(second), [
    { id: initial.id, text: "保留乙的文字" },
  ]);
  assert.equal(await copy.count(), 1);
});

test("W2 a rename opened before a concurrent content commit can be confirmed again", async (t) => {
  const { first, second, initial } = await setup(t);
  await first
    .getByTitle("同一文档", { exact: true })
    .locator("..")
    .getByTitle("重命名")
    .click();
  await first.getByLabel("画布名称").fill("再次确认");
  await writeText(second, "已确认的文字");
  await firstSave(second);
  const dialog = first.getByRole("dialog", { name: "重命名本地画布" });
  await dialog.getByRole("button", { name: "保存名称" }).click();
  await dialog.getByRole("alert").waitFor();
  assert.equal(await first.getByLabel("画布名称").inputValue(), "再次确认");
  await dialog.getByRole("button", { name: "保存名称" }).click();
  await dialog.waitFor({ state: "hidden", timeout: 3000 });
  await reopen(first, "再次确认");
  assert.equal(await currentTitle(first), "再次确认");
  assert.deepEqual(await displayedText(first), [
    { id: initial.id, text: "已确认的文字" },
  ]);
});

test("W2 renaming a canvas with its own pending text edit keeps one document", async (t) => {
  const { first, initial } = await setup(t);
  await writeText(first, "本人刚写的字");
  await openPanel(first);
  await first
    .getByTitle("同一文档", { exact: true })
    .locator("..")
    .getByTitle("重命名")
    .click();
  await first.getByLabel("画布名称").fill("本窗口的新名");
  await first.getByRole("button", { name: "保存名称" }).click();
  await first
    .getByRole("dialog", { name: "重命名本地画布" })
    .waitFor({ state: "hidden" });
  await firstSave(first);
  await reopen(first, "本窗口的新名");
  assert.deepEqual(await displayedText(first), [
    { id: initial.id, text: "本人刚写的字" },
  ]);
  assert.equal(await copyTitle(first).count(), 0);
});
