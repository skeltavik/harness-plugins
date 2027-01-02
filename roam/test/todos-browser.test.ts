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
      workspace: pi, by: principal, script: [
        callAnswer("todo", { items }), callAnswer("todo", {}),
        callAnswer("todo", { updates: [{ text: items[3]!.text, status: "in_progress" }] }),
        "Ready.", callAnswer("todo", { items: [] }), "Cleared.",
      ],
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
      const button = ${node}.querySelector('button').getBoundingClientRect();
      const dot = ${node}.querySelector('button > span').getBoundingClientRect();
      const row = ${node}.querySelector('li');
      const line = getComputedStyle(row, '::before');
      const center = row.getBoundingClientRect().left + parseFloat(line.left) + parseFloat(line.width) / 2;
      return panel.bottom <= field.top && Math.abs(button.left - field.left) < 1 &&
        Math.abs(button.right - field.right) < 1 && dot.left > button.left &&
        (!row.offsetHeight || Math.abs(center - dot.left - dot.width / 2) < 1);
    })()`;
    assert.equal(await browser.evaluate(node), null);
    await browser.type(field, "Track the work.");
    await browser.enter();
    await browser.wait(`${node}?.innerText.includes("Todos (1/4)")`);
    await browser.wait('document.body.innerText.includes("Ready.")');
    const activity = "[data-transcript-activity]";
    await browser.click(activity);
    const steps = `Array.from(document.querySelectorAll('[data-transcript-step="todo"]'), step => step.innerText)`;
    await browser.wait(`${steps}.length === 3`);
    const labels = await browser.evaluate<string[]>(steps);
    assert.match(labels[0]!, /Update todos/);
    assert.match(labels[1]!, /Read todos/);
    assert.match(labels[2]!, /Update todos/);
    // Leave the steps pane before checking the composer across reload.
    await page.open(`/w/${pi}/${workspace}`);
    await browser.reload();
    await browser.wait(`${node}?.innerText.includes("Todos (1/4)")`);
    await browser.wait(`document.querySelector('${field}')`);
    assert.equal(await browser.evaluate(aligned), true);
    assert.deepEqual(await browser.evaluate(`Array.from(${node}.querySelectorAll('li'), li => li.innerText)`), items.map(i => i.text));
    await browser.click(panel + " button");
    await browser.wait(`${node}.querySelector('ul').hidden`);
    assert.equal(await browser.evaluate(aligned), true);
    assert.match(await browser.evaluate<string>(`${node}.innerText`), /Implement the checklist/);
    // Exercise the narrow pane independently of the desktop-to-phone transition.
    const fitsNarrowPane = `(() => {
      const panel = ${node};
      const button = panel.querySelector("button");
      panel.style.inlineSize = "126px";
      try {
        return panel.clientWidth === 126 && panel.scrollWidth <= panel.clientWidth &&
          button.scrollWidth <= button.clientWidth;
      } finally {
        panel.style.removeProperty("inline-size");
      }
    })()`;
    assert.equal(await browser.evaluate(fitsNarrowPane), true, "collapsed header fits a narrow pane");
    await browser.click(panel + " button");
    await browser.wait(`!${node}.querySelector('ul').hidden`);
    assert.equal(await browser.evaluate(fitsNarrowPane), true, "expanded header fits a narrow pane");
    await browser.size(PHONE);
    // The viewport resizes before Roam switches from the desktop sidebar to the phone layout.
    await browser.wait(`document.querySelector('[data-coding-app="phone"] ${panel} ul:not([hidden])')`);
    assert.equal(await browser.evaluate(`${node}.scrollWidth <= ${node}.clientWidth`), true);
    assert.equal(await browser.evaluate(aligned), true);
    await browser.type(field, "Clear the list.");
    await browser.click("[data-composer-send]");
    await browser.wait(`!${node}`);
    assert.deepEqual(browser.errors, []);
    assert.deepEqual(server.errors, []);
  } finally { await page.close(ctx); }
});
