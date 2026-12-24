import assert from "node:assert/strict";
import { test } from "node:test";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/pi-roam/v1";
import type { ModelId } from "@earendil-works/pi-roam/v1/providers";
import { makeWorkspace, Things } from "@earendil-works/pi-roam/v1/server";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
  BROWSER_SKIP, callAnswer, PHONE, DESKTOP, openPage, owner, testModelProvider, TEST_MODEL_PROVIDER,
} from "@earendil-works/pi-roam/v1/testing";
import { catalog } from "./catalog.ts";

test("Todos updates above the composer, collapses and disappears when cleared", { skip: BROWSER_SKIP }, async t => {
  const { repo } = await catalog(t);
  const page = await openPage({ as: owner, viewport: DESKTOP, plugins: [repo, TEST_MODEL_PROVIDER] }, ctx);
  const { server, as: principal, browser } = page;
  try {
    const pi = await server.host.root(async c => (await c.get(Things, {})).pi({}, c), ctx);
    const items = [
      { text: "Read the project guidelines", status: "completed" },
      { text: "Implement the checklist", status: "in_progress" },
      { text: "Check desktop and mobile layouts", status: "pending" },
      { text: "Run the test suite", status: "pending" },
    ];
    const provider = await testModelProvider(server, {
      workspace: pi, by: principal, script: [callAnswer("todo", { items }), "Ready.", callAnswer("todo", { items: [] }), "Cleared."],
    }, ctx);
    const { workspace } = await server.host.root(async c => makeWorkspace(await c.get(Things, {}), SessionWorkspace, {
      workspace: pi, name: "Test", by: { kind: "person", person: principal.person },
      input: { model: { provider, model: "faux-1" as ModelId, thinking: "off" }, location: null },
    }, c), ctx);
    await page.open(`/w/${pi}/${workspace}`);
    const field = "[data-composer-field] [data-message][contenteditable=true]";
    await browser.wait(`document.querySelector('${field}')`);
    const panel = "[data-todos-panel]";
    const node = `document.querySelector('${panel}')`;
    const aligned = `(() => {
      const field = document.querySelector("[data-composer-field]").getBoundingClientRect();
      const panel = ${node}.getBoundingClientRect();
      const dot = ${node}.querySelector("button > span").getBoundingClientRect();
      return panel.bottom <= field.top && Math.abs(dot.left - field.left) < 1 && Math.abs(panel.right - field.right) < 1;
    })()`;
    assert.equal(await browser.evaluate(node), null);
    await browser.type(field, "Track the work.");
    await browser.enter();
    await browser.wait(`${node}?.innerText.includes("Todos (1/4)")`);
    await browser.wait('document.body.innerText.includes("Ready.")');
    await browser.reload();
    await browser.wait(`${node}?.innerText.includes("Todos (1/4)")`);
    await browser.wait(`document.querySelector('${field}')`);
    assert.equal(await browser.evaluate(aligned), true);
    assert.deepEqual(await browser.evaluate(`Array.from(${node}.querySelectorAll('li'), li => li.innerText)`), items.map(i => i.text));
    await browser.click(panel + " button");
    await browser.wait(`${node}.querySelector('ul').hidden`);
    assert.equal(await browser.evaluate(aligned), true);
    assert.match(await browser.evaluate<string>(`${node}.innerText`), /Implement the checklist/);
    await browser.click(panel + " button");
    await browser.size(PHONE);
    await browser.wait(`!${node}.querySelector('ul').hidden`);
    assert.equal(await browser.evaluate(`${node}.scrollWidth <= ${node}.clientWidth`), true);
    assert.equal(await browser.evaluate(aligned), true);
    await browser.type(field, "Clear the list.");
    await browser.click("[data-composer-send]");
    await browser.wait(`!${node}`);
    assert.deepEqual(browser.errors, []);
    assert.deepEqual(server.errors, []);
  } finally { await page.close(ctx); }
});
