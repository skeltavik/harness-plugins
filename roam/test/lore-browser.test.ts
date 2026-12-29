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
    // Two accepted skills, then a single review for both sides of a merge.
    await browser.click("[data-mode=auto]");
    await click("enable");
    await browser.wait(`document.querySelector('[data-mode=auto][aria-pressed=true]')`);
    const pair = await testHarness(
      server,
      {
        plugins: [...plugins, ...["environments", "prompt", "tools", "mentions"].map(builtInPlugin)],
        settings: "agent thing",
      },
      ctx,
    );
    try {
      const skill = {
        kind: "skill",
        action: "save",
        name: "chart",
        description: "Chart scales",
        reason: "Reduce confusion",
        content: "Check axes.",
        version: 0,
      };
      const round = (...commands: Record<string, string | number>[]) =>
        reply(
          commands.map((c) => fauxToolCall("lore", c)),
          { stopReason: "toolUse" },
        );
      pair.respond([round(skill, { ...skill, name: "ticks", content: "Check tick spacing." }), reply("ok")]);
      await pair.ask("Two checks", ctx);
      await browser.wait(`document.querySelectorAll('[data-lore=active]').length===2`);
      const versions = (await browser.evaluate(
        `Array.from(document.querySelectorAll('[data-lore=active] [data-version]'),el=>Number(el.dataset.version))`,
      )) as number[];
      await browser.click("[data-mode=suggest]");
      await click("enable");
      await browser.wait(`document.querySelector('[data-mode=suggest][aria-pressed=true]')`);
      pair.respond([
        round({ action: "compare", kind: "skill", name: "chart", other: "ticks" }),
        round({
          ...skill,
          action: "merge",
          other: "ticks",
          version: versions[1],
          otherVersion: versions[0],
          content: "Check both axes and tick spacing.",
        }),
        reply("ok"),
      ]);
      await pair.ask("Combine", ctx);
      assert.match(pair.results().at(-1)!.text, /draft/);
    } finally {
      await pair.close(ctx);
    }
    await browser.click("[data-lore=draft] > summary");
    await browser.wait(
      `document.querySelector('[data-lore=draft] [data-version=source]').innerText.includes('Check tick spacing.')`,
    );
    await click("accept");
    await browser.wait(`document.querySelectorAll('[data-lore=active]').length===1`);
    await browser.click("[data-lore=active] > summary");
    await browser.wait(`document.body.innerText.includes('Also available under: ticks')`);
    await click("undo");
    await browser.wait(`document.body.innerText.includes('Undo the merge')`);
    await click("confirm");
    await browser.wait(`document.querySelectorAll('[data-lore=active]').length===2`);
    await browser.click("[data-mode=off]");
    await browser.wait(`document.querySelector('[data-mode=off][aria-pressed=true]')`);
    assert.deepEqual(browser.errors, []);
    assert.deepEqual(server.errors, []);
  } finally {
    await page.close(ctx);
  }
});
