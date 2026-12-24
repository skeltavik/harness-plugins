import assert from "node:assert/strict";
import { test } from "node:test";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/pi-roam/v1";
import { MyPreferences } from "@earendil-works/pi-roam/v1/preferences";
import { BROWSER_SKIP, DESKTOP, openPage, owner } from "@earendil-works/pi-roam/v1/testing";
import { FooterOptions, PreviousDisplay } from "../nerd-footer/options.ts";
import { catalog } from "./catalog.ts";

test("Nerd Footer keeps existing choices across its ID change", { skip: BROWSER_SKIP }, async testCase => {
  const { repo } = await catalog(testCase);
  const page = await openPage({ as: owner, viewport: DESKTOP, plugins: [repo] }, ctx);
  const { server, as: principal, browser } = page;
  const old = {
    ...PreviousDisplay.default, gitBranch: true, mcpStatus: true, contextBar: false,
    compact: true, vendorIcon: true, speedMeter: true,
  };
  try {
    assert.equal(FooterOptions.name, "skeltavik.nerdfooter.display");
    await server.host.root(async c => {
      const legacy = await c.get(MyPreferences, { key: PreviousDisplay.name });
      await legacy.set({ version: PreviousDisplay.version, value: old }, c);
    }, ctx, { principal });
    const read = (key: string) => server.host.root(async c => {
      const row = await c.get(MyPreferences, { key });
      return row.current.value.value;
    }, ctx, { principal });
    const settings = "/?modal=pi.chrome.me/nerd-footer";
    const switches = `[...document.querySelectorAll('[role=switch]')].map(e => e.getAttribute("aria-checked") === "true")`;
    await page.open(settings);
    await browser.wait(`${switches}.length === 8`);
    assert.deepEqual(await browser.evaluate(switches), [true, false, true, true, true, true, true, true]);
    assert.equal(await read(FooterOptions.name), null);

    // Flip just the thinking colours; carry all other choices, even the hidden fields.
    await browser.click("[role=switch]");
    await browser.wait(`${switches}[0] === false`);
    assert.deepEqual(await read(FooterOptions.name), { ...old, thinkingColor: false, goalStatus: true });
    assert.deepEqual(await read(PreviousDisplay.name), old);

    await browser.reload();
    await browser.wait(`${switches}.length === 8`);
    assert.deepEqual(await browser.evaluate(switches), [false, false, true, true, true, true, true, true]);
    assert.deepEqual(browser.errors, []);
    assert.deepEqual(server.errors, []);
  } finally {
    await page.close(ctx);
  }
});
