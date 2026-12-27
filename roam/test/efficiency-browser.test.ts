import assert from "node:assert/strict";
import { test } from "node:test";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/pi-roam/v1";
import { MyPreferences } from "@earendil-works/pi-roam/v1/preferences";
import type { ModelId } from "@earendil-works/pi-roam/v1/providers";
import { makeWorkspace, Things } from "@earendil-works/pi-roam/v1/server";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
  BROWSER_SKIP, DESKTOP, openPage, owner, PHONE, testModelProvider, TEST_MODEL_PROVIDER,
} from "@earendil-works/pi-roam/v1/testing";
import { Advice } from "../efficiency/contract.ts";
import { catalog } from "./catalog.ts";

test("Efficiency: a local suggestion changes the session only on confirmation and preserves the draft", { skip: BROWSER_SKIP }, async testCase => {
  const { repo } = await catalog(testCase);
  const page = await openPage({ as: owner, viewport: DESKTOP, plugins: [repo, TEST_MODEL_PROVIDER] }, ctx);
  const { server, as: principal, browser } = page;
  try {
    const pi = await server.host.root(async c => (await c.get(Things, {})).pi({}, c), ctx);
    const provider = await testModelProvider(server, { workspace: pi, by: principal, script: ["Unexpected send"] }, ctx);
    const { workspace } = await server.host.root(async c => makeWorkspace(await c.get(Things, {}), SessionWorkspace, {
      workspace: pi, name: "Test", by: { kind: "person", person: principal.person },
      input: { model: { provider, model: "faux-thinking" as ModelId, thinking: "high" }, location: null },
    }, c), ctx);
    await page.open(`/w/${pi}/${workspace}`);
    const field = "[data-composer-field] [data-message][contenteditable=true]";
    const box = `document.querySelector('${field}')`;
    const tip = "[data-efficiency-tip]";
    const trigger = `document.querySelector('${tip}')`;
    const thinking = 'document.querySelector("[data-composer-footer] [data-thinking]")?.dataset.thinking';
    const draft = "Wat is 21 + 21?";
    await browser.wait(`${box} && ${thinking} === "high"`);
    await browser.type(field, draft);
    assert.equal(await browser.evaluate(trigger), null);
    await server.host.root(async c => {
      const row = await c.get(MyPreferences, { key: Advice.name });
      assert.equal(row.current.value.value, "off");
      await row.set({ version: Advice.version, value: "suggest" }, c);
    }, ctx, { principal });
    await browser.wait(`${trigger}?.title.includes("medium")`);
    await browser.click(tip);
    await browser.wait('document.querySelector("[data-things-confirm-cancel]")');
    assert.match(await browser.evaluate<string>('document.body.innerText'), /session default/);
    await browser.click("[data-things-confirm-cancel]");
    await browser.wait('!document.querySelector("[data-things-confirm-go]")');
    assert.equal(await browser.evaluate(thinking), "high");
    assert.equal(await browser.evaluate(`${box}.textContent`), draft);
    await browser.size(PHONE);
    await browser.click(tip);
    await browser.wait('document.querySelector("[data-things-confirm-go]")');
    await browser.click("[data-things-confirm-go]");
    await browser.wait(`${thinking} === "medium" && !${trigger}`);
    assert.equal(await browser.evaluate(`${box}.textContent`), draft);
    assert.doesNotMatch(await browser.evaluate<string>("document.body.innerText"), /Unexpected send/);
    assert.deepEqual(browser.errors, []);
    assert.deepEqual(server.errors, []);
  } finally { await page.close(ctx); }
});
