import assert from "node:assert/strict";
import { unlink } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { BACKGROUND_CONTEXT as ctx, type FolderPath, until } from "@earendil-works/pi-roam/v1";
import { ThisDevice, type MachineId } from "@earendil-works/pi-roam/v1/environments";
import type { ModelId } from "@earendil-works/pi-roam/v1/providers";
import { makeWorkspace, OneThing, Things } from "@earendil-works/pi-roam/v1/server";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
  BROWSER_SKIP, callAnswer, PHONE, DESKTOP, openPage, owner, within, testModelProvider, TEST_MODEL_PROVIDER,
} from "@earendil-works/pi-roam/v1/testing";
import { catalog } from "./catalog.ts";

test("Screenshots are inline on desktop and phone, including Code Mode, reload and zoom", { skip: BROWSER_SKIP }, async t => {
  const { repo } = await catalog(t);
  const page = await openPage({ as: owner, viewport: DESKTOP, plugins: [repo, TEST_MODEL_PROVIDER] }, ctx);
  const { server, as: principal, browser } = page;
  try {
    const pi = await server.host.root(async c => (await c.get(Things, {})).pi({}, c), ctx);
    const machine = await server.host.root(async c => {
      const one = await c.get(OneThing, { kind: ThisDevice.name });
      return await until(one.thing, id => id !== "", within("This device", c)) as MachineId;
    }, ctx);
    const folder = server.home as FolderPath;
    const path = join(folder, "preview.png");
    const provider = await testModelProvider(server, {
      workspace: pi, by: principal, script: [
        callAnswer("show_screenshot", { path, caption: "Desktop preview" }), "First preview.",
        callAnswer("codemode", { code: 'return await tools.show_screenshot({ path: "preview.png" })' }), "Second preview.",
      ],
    }, ctx);
    const { workspace } = await server.host.root(async c => makeWorkspace(await c.get(Things, {}), SessionWorkspace, {
      workspace: pi, name: "Test", by: { kind: "person", person: principal.person },
      input: { model: { provider, model: "faux-1" as ModelId, thinking: "off" },
        location: { kind: "folder", location: { machine, folder } } },
    }, c), ctx);
    await page.open(`/w/${pi}/${workspace}`);
    const field = "[data-composer-field] [data-message][contenteditable=true]";
    await browser.wait(`document.querySelector('${field}')`);
    await browser.screenshot(path);
    await browser.type(field, "Show the screenshot.");
    await browser.enter();
    await browser.wait("document.body.innerText.includes('First preview.')");
    const image = "[data-inline-screenshot] img";
    const rendered = `Array.from(document.querySelectorAll('${image}')).filter(i => i.naturalWidth > 0).length`;
    await browser.wait(rendered + " === 1");
    assert.equal(await browser.evaluate(`document.querySelector('${image}').alt`), "Desktop preview");
    await browser.click(image);
    await browser.wait("document.querySelector('[data-screenshot-viewer] [data-image-viewer-picture]')");
    await browser.click("[data-screenshot-close]");
    await browser.wait("!document.querySelector('[data-screenshot-viewer]')");
    await browser.size(PHONE);
    await browser.type(field, "Once more, via Code Mode.");
    await browser.click("[data-composer-send]");
    await browser.wait("document.body.innerText.includes('Second preview.')");
    await browser.wait(rendered + " === 2");
    await unlink(path);
    await browser.reload();
    await browser.wait(rendered + " === 2");
    assert.deepEqual(await browser.evaluate(`Array.from(document.querySelectorAll('${image}'), i => i.alt)`),
      ["Desktop preview", "preview.png"]);
    assert.equal(await browser.evaluate(`Array.from(document.querySelectorAll('${image}')).every(i =>
      i.src.startsWith("blob:") && i.getBoundingClientRect().right <= innerWidth)`), true);
    await browser.wait(`document.querySelectorAll('${image}')[1].getBoundingClientRect().bottom <=
      document.querySelector('[data-composer-field]').getBoundingClientRect().top`);
    assert.deepEqual(browser.errors, []);
    assert.deepEqual(server.errors, []);
  } finally { await page.close(ctx); }
});
