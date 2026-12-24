import assert from "node:assert/strict";
import { test } from "node:test";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/pi-roam/v1";
import type { ModelId } from "@earendil-works/pi-roam/v1/providers";
import { makeWorkspace, Things } from "@earendil-works/pi-roam/v1/server";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
  BROWSER_SKIP, callAnswer, DESKTOP, openPage, owner, testModelProvider, TEST_MODEL_PROVIDER,
} from "@earendil-works/pi-roam/v1/testing";
import { catalog } from "./catalog.ts";

test("Web search labels the collapsed chat activity as well as the step", { skip: BROWSER_SKIP }, async t => {
  const { repo } = await catalog(t);
  const page = await openPage({ as: owner, viewport: DESKTOP, plugins: [repo, TEST_MODEL_PROVIDER] }, ctx);
  const { server, as: principal, browser } = page;
  try {
    const pi = await server.host.root(async c => (await c.get(Things, {})).pi({}, c), ctx);
    // No Codex sign-in: the scripted call fails locally, but still renders a normal completed activity.
    const provider = await testModelProvider(server, {
      workspace: pi, by: principal, script: [callAnswer("web_search", { query: "sample query" }), "Finished."],
    }, ctx);
    const { workspace } = await server.host.root(async c => makeWorkspace(await c.get(Things, {}), SessionWorkspace, {
      workspace: pi, name: "Test", by: { kind: "person", person: principal.person },
      input: { model: { provider, model: "faux-1" as ModelId, thinking: "off" }, location: null },
    }, c), ctx);
    await page.open(`/w/${pi}/${workspace}`);
    const field = "[data-composer-field] [data-message][contenteditable=true]";
    await browser.wait(`document.querySelector('${field}')`);
    await browser.type(field, "Search");
    await browser.enter();
    await browser.wait('document.body.innerText.includes("Finished.")');
    const activity = "[data-transcript-activity]";
    const line = `document.querySelector('${activity}')?.innerText`;
    await browser.wait(`${line}?.includes("1 step")`);
    assert.match(await browser.evaluate<string>(line), /Web search/);
    assert.doesNotMatch(await browser.evaluate<string>(line), /web_search/);
    await browser.click(activity);
    await browser.wait(`document.querySelector('[data-transcript-step="web_search"]')?.innerText.includes("Web search")`);
    assert.deepEqual(browser.errors, []);
  } finally {
    await page.close(ctx);
  }
});
