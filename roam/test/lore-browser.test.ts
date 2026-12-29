import { strict as assert } from "node:assert";
import { test } from "node:test";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/pi-roam/v1";
import {
  builtInPlugin,
  BROWSER_SKIP,
  DESKTOP,
  openPage,
  owner,
  PHONE,
  TEST_MODEL_PROVIDER,
  testHarness,
} from "@earendil-works/pi-roam/v1/testing";
import { fauxAssistantMessage as reply, fauxToolCall } from "@earendil-works/pi-roam/v1/worker";
import { catalog } from "./catalog.ts";

test("Lore: personal consent, draft review, export and undo across desktop and phone", {
  skip: BROWSER_SKIP,
}, async (t) => {
  const { repo, plugins } = await catalog(t);
  const page = await openPage({ as: owner, viewport: DESKTOP, plugins: [repo, TEST_MODEL_PROVIDER] }, ctx);
  const { server, browser } = page;
  const click = (part: string) => browser.click(`[data-lore=${part}]`);
  try {
    await page.open("/?app=skeltavik.lore.app");
    await browser.wait(`document.querySelector('[data-mode=auto][aria-pressed=true]')`);
    await browser.click("[data-mode=suggest]");
    await click("enable");
    await browser.wait(`document.querySelector('[data-mode=suggest][aria-pressed=true]')`);
    const h = await testHarness(
      server,
      {
        plugins: [...plugins, ...["environments", "prompt", "tools", "mentions"].map(builtInPlugin)],
        settings: "agent thing",
      },
      ctx,
    );
    try {
      h.respond([
        reply(
          [
            fauxToolCall("lore", {
              action: "save",
              kind: "skill",
              name: "charts",
              version: 0,
              description: "Compare charts",
              reason: "Avoid ambiguity",
              content: "Compare both axes first.",
            }),
          ],
          { stopReason: "toolUse" },
        ),
        reply("ok"),
      ]);
      await h.ask("Charts", ctx);
      assert.match(h.results().at(-1)!.text, /draft/);
    } finally {
      await h.close(ctx);
    }
    await browser.click("[data-lore=draft] > summary");
    await browser.wait('document.body.innerText.includes("Compare both axes first.")');
    await click("accept");
    await browser.click("[data-lore=active] > summary");
    const data = await browser.evaluate(
      `document.querySelector('[data-lore=active] a[download]')?.getAttribute('href')`,
    );
    assert.match(decodeURIComponent(String(data)), /---\nname: charts\ndescription: "Compare charts"/);
    await browser.size(PHONE);
    await browser.wait(`document.querySelector('[data-lore=app]').scrollWidth <= innerWidth`);
    await click("undo");
    await click("confirm");
    await browser.wait(`!document.querySelector('[data-lore=active]')`);
    await browser.click("[data-mode=off]");
    await browser.wait(`document.querySelector('[data-mode=off][aria-pressed=true]')`);
    assert.deepEqual(browser.errors, []);
    assert.deepEqual(server.errors, []);
  } finally {
    await page.close(ctx);
  }
});
