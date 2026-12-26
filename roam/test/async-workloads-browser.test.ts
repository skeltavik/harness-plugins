import assert from "node:assert/strict";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { BACKGROUND_CONTEXT as ctx, until } from "@earendil-works/pi-roam/v1";
import { type MachineId, ThisDevice } from "@earendil-works/pi-roam/v1/environments";
import type { ModelId } from "@earendil-works/pi-roam/v1/providers";
import { makeWorkspace, OneThing, Things } from "@earendil-works/pi-roam/v1/server";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
  BROWSER_SKIP, callAnswer, DESKTOP, openPage, owner, testModelProvider, TEST_MODEL_PROVIDER, within,
} from "@earendil-works/pi-roam/v1/testing";
import { catalog } from "./catalog.ts";

test("Jobs follows active work, collapses and disappears on completion", { skip: BROWSER_SKIP }, async t => {
  const { repo } = await catalog(t);
  const folder = await realpath(await mkdtemp(join(tmpdir(), "async-browser-")));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const page = await openPage({ as: owner, viewport: DESKTOP, plugins: [repo, TEST_MODEL_PROVIDER] }, ctx);
  const { server, as: principal, browser } = page;
  try {
    const pi = await server.host.root(async c => (await c.get(Things, {})).pi({}, c), ctx);
    const machine = await server.host.root(async c => {
      const one = await c.get(OneThing, { kind: ThisDevice.name });
      return (await until(one.thing, thing => thing !== "", within("This device", c))) as MachineId;
    }, ctx);
    const command = 'i=0; while [ ! -f release ] && [ "$i" -lt 150 ]; do sleep 0.1; i=$((i+1)); done';
    const provider = await testModelProvider(server, {
      workspace: pi, by: principal, script: [
        callAnswer("async_workload", { action: "shell", command, name: "Browser job" }), "Started.",
      ],
    }, ctx);
    const { workspace } = await server.host.root(async c => makeWorkspace(await c.get(Things, {}), SessionWorkspace, {
      workspace: pi, name: "Jobs test", by: { kind: "person", person: principal.person },
      input: { model: { provider, model: "faux-1" as ModelId, thinking: "off" }, location: { kind: "folder", location: { machine, folder } } },
    }, c), ctx);
    await page.open(`/w/${pi}/${workspace}`);
    const field = "[data-composer-field] [data-message][contenteditable=true]";
    const panel = "[data-async-jobs-panel]";
    const node = `document.querySelector('${panel}')`;
    await browser.wait(`document.querySelector('${field}')`);
    assert.equal(await browser.evaluate(node), null);
    await browser.type(field, "Start the background job.");
    await browser.enter();
    await browser.wait(`${node}?.querySelector('[data-status=running]')?.innerText.includes('Browser job')`);
    assert.match(await browser.evaluate<string>(`${node}.innerText`), /Jobs \(1\)/);
    await browser.click(panel + " button");
    await browser.wait(`${node}?.querySelector('button').getAttribute('aria-expanded') === 'false'`);
    assert.equal(await browser.evaluate(`${node}.querySelector('ul')`), null);
    await browser.click(panel + " button");
    await browser.wait(`${node}?.querySelector('li')`);
    await writeFile(join(folder, "release"), "");
    await browser.wait(`!${node}`);
    assert.deepEqual(browser.errors, []);
    assert.deepEqual(server.errors, []);
  } finally {
    await writeFile(join(folder, "release"), "");
    await page.close(ctx);
  }
});
