export const openPanel = async (page) => {
  const tab = page.locator(
    '[role="tab"][aria-controls$="-content-local-canvases"]',
  );
  await page.getByTestId("toolbar-rectangle").waitFor();
  const library = page.getByRole("button", {
    name: /素材库|Library/i,
    exact: true,
  });
  await tab.or(library).first().waitFor();
  if (!(await tab.isVisible())) {
    // Startup can restore a sidebar between two Playwright actions. Check and
    // activate the real library button in the same browser task as the click.
    await library.evaluate((button) => {
      const restored = button.ownerDocument.querySelector(
        '[role="tab"][aria-controls$="-content-local-canvases"]',
      );
      if (!restored?.getClientRects().length) {
        button.click();
      }
    });
  }
  await tab.click();
  await page.getByTitle("保存当前画布", { exact: true }).waitFor();
};

export const openPage = async (
  context,
  base = process.env.CANVAS_TEST_BASE_URL,
) => {
  const page = await context.newPage();
  await page.goto(base);
  await openPanel(page);
  return page;
};

export const createCanvas = async (page, name) => {
  await page.getByTitle("新建画布", { exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "新建本地画布" });
  await dialog.getByRole("textbox").fill(name);
  await dialog.getByRole("button", { name: "新建画布", exact: true }).click();
  await dialog.waitFor({ state: "hidden" });
};
