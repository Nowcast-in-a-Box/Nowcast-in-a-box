// Run with playwright-core and Chrome against a local Handler with two
// compatible models and at least one available window. Never saves or runs.
const { chromium } = require("playwright-core");
const assert = require("node:assert/strict");

async function smoke() {
  const browser = await chromium.launch({channel: "chrome"});
  try {
    const page = await browser.newPage({viewport: {width: 1440, height: 940}});
    await page.addInitScript(() => { window.nibDesktop = {chooseFolder: async () => null}; });
    await page.goto("http://127.0.0.1:8765/#orders");
    await page.click("#new-order");
    await page.locator("[name=sample-start]:enabled").first().check();
    const models = page.locator("#block-palette [data-block^=inference-models]");
    await models.first().dragTo(page.locator("#phase-flow [data-step=models]"));
    assert.equal(await page.locator("[name=inference-models]:checked").count(), 1);
    await models.nth(1).click();
    await page.click("#block-palette [data-block=defaults-verification]");
    await page.click("#phase-flow [data-step=prepare]");
    assert.equal(await page.isVisible("#order-models"), false);
    await page.click("#validate-order");
    await page.waitForSelector("#editor-status .validation-card");
    assert.equal(await page.locator("[name=inference-models]:checked").count(), 2);
    assert.equal(await page.isChecked("#defaults-verification"), true);
    await page.click("#board-all");
    await page.locator("#phase-flow [data-block^=remove-inference-models]").first().click();
    assert.equal(await page.locator("[name=inference-models]:checked").count(), 1);
  } finally {
    await browser.close();
  }
}
smoke().catch(error => { console.error(error); process.exitCode = 1; });
