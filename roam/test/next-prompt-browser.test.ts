import assert from "node:assert/strict";
import { test } from "node:test";
import { catalog } from "./catalog.ts";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/pi-roam/v1";
import { MyPreferences } from "@earendil-works/pi-roam/v1/preferences";
import type { ModelId } from "@earendil-works/pi-roam/v1/providers";
import { makeWorkspace, Things } from "@earendil-works/pi-roam/v1/server";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
  BROWSER_SKIP, DESKTOP, openPage, owner, PHONE, testModelProvider, TEST_MODEL_PROVIDER,
} from "@earendil-works/pi-roam/v1/testing";
import { Mode } from "../next-prompt/contract.ts";

test("Next Prompt uses the native placeholder without changing the draft", { skip: BROWSER_SKIP }, async testCase => {
  const { repo } = await catalog(testCase);
  const page = await openPage({ as: owner, viewport: DESKTOP, plugins: [repo, TEST_MODEL_PROVIDER] }, ctx);
  const { server, as: principal, browser } = page;
  const suggestion = "Run all tests now?";
  try {
    const pi = await server.host.root(async c => (await c.get(Things, {})).pi({}, c), ctx);
    const provider = await testModelProvider(server, { workspace: pi, by: principal, script: [suggestion] }, ctx);
    const { workspace } = await server.host.root(async c => makeWorkspace(await c.get(Things, {}), SessionWorkspace, {
      workspace: pi, name: "Test", by: { kind: "person", person: principal.person },
      input: { model: { provider, model: "faux-1" as ModelId, thinking: "off" }, location: null },
    }, c), ctx);
    await server.host.root(async c => {
      const pref = await c.get(MyPreferences, { key: Mode.name });
      await pref.set({ version: Mode.version, value: "session" }, c);
    }, ctx, { principal });

    await page.open(`/w/${pi}/${workspace}`);
    const field = "[data-composer-field] [data-message][contenteditable=true]";
    const box = `document.querySelector('${field}')`;
    const placeholder = `${box}.getAttribute("aria-placeholder")`;
    const colour = `getComputedStyle(${box}, "::before").color`;
    await browser.wait(box);
    const normal = await browser.evaluate<string>(placeholder);
    const muted = await browser.evaluate<string>(colour);
    const ask = async () => {
      await browser.type(field, "I made the change.");
      await browser.enter();
      await browser.wait(`${placeholder} === ${JSON.stringify(suggestion)}`);
      assert.equal(await browser.evaluate(colour), muted);
      assert.equal(await browser.evaluate(`${box}.textContent`), "");
      assert.equal(await browser.evaluate('document.querySelector("[data-composer-below]")?.innerText || ""'), "");
    };
    await ask();
    await browser.escape();
    await browser.wait(`${placeholder} === ${JSON.stringify(normal)}`);
    await ask();
    await browser.type(field, "My own draft");
    assert.equal(await browser.evaluate(`${box}.textContent`), "My own draft");
    assert.equal(await browser.evaluate(placeholder), normal);
    await browser.enter();
    await browser.wait(`${placeholder} === ${JSON.stringify(suggestion)}`);
    for (const type of ["keyDown", "keyUp"]) {
      await browser.call("Input.dispatchKeyEvent", { type, key: "Tab", code: "Tab", windowsVirtualKeyCode: 9 });
    }
    await browser.wait(`${box}.textContent === ${JSON.stringify(suggestion)}`);
    assert.equal(await browser.evaluate(placeholder), normal);
    await browser.size(PHONE);
    await browser.click("[data-composer-send]");
    await browser.wait(`${placeholder} === ${JSON.stringify(suggestion)}`);
    await browser.click("[data-next-prompt]");
    await browser.wait(`${box}.textContent === ${JSON.stringify(suggestion)}`);
    assert.equal(await browser.evaluate(placeholder), normal);
    assert.deepEqual(browser.errors, []);
    assert.deepEqual(server.errors, []);
  } finally {
    await page.close(ctx);
  }
});
