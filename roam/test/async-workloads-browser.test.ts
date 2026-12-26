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
  BROWSER_SKIP, callAnswer, DESKTOP, PHONE, openPage, owner, testModelProvider, TEST_MODEL_PROVIDER, within,
} from "@earendil-works/pi-roam/v1/testing";
import { catalog } from "./catalog.ts";

test("Jobs hides after 10 seconds and restores recent output with the next job", { skip: BROWSER_SKIP }, async t => {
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
    const command = 'printf "Initial line\\n"; i=0; while [ ! -f release ] && [ "$i" -lt 300 ]; do sleep 0.1; i=$((i+1)); done; printf "Final <b>text</b>"';
    const provider = await testModelProvider(server, {
      workspace: pi, by: principal, script: [
        callAnswer("todo", { items: Array.from({ length: 6 }, (_, index) => ({
          text: `Step ${index + 1}`, status: "completed",
        })) }), "Ready.",
        callAnswer("async_workload", { action: "shell", command, name: "Browser job" }), "Started.",
        callAnswer("async_workload", { action: "shell", command: "printf second; exit 7", name: "Second job" }), "Second.",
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
    await browser.type(field, "Prepare a checklist.");
    await browser.enter();
    await browser.wait(`document.querySelector('[data-todos-panel] li') && document.body.innerText.includes('Ready.')`);
    await browser.type(field, "Start the background job.");
    await browser.enter();
    await browser.wait(`${node}?.querySelector('[data-status=running]')?.innerText.includes('Browser job')`);
    assert.match(await browser.evaluate<string>(`${node}.innerText`), /\d+:\d{2}/);
    assert.equal(await browser.evaluate(`${node}.querySelector('[data-job-id]')`), null);
    // A mounted panel may still be hidden behind another surface or pushed
    // away from the field by an existing checklist. Check the actual hit target.
    const visible = `(() => {
      const panel = ${node};
      const todos = document.querySelector('[data-todos-panel]');
      const field = document.querySelector('[data-composer-field]');
      if (!panel || !todos || !field) return false;
      const rect = panel.getBoundingClientRect();
      const gap = field.getBoundingClientRect().top - rect.bottom;
      const button = panel.querySelector('button');
      const { x, y, width, height } = button.getBoundingClientRect();
      const todoButton = todos.querySelector('button');
      const todo = todoButton.getBoundingClientRect();
      const dot = todoButton.firstElementChild.getBoundingClientRect();
      const mark = button.firstElementChild.getBoundingClientRect();
      const labelX = el => el.children[1].getBoundingClientRect().left;
      const arrowX = el => el.lastElementChild.getBoundingClientRect().right;
      return Math.abs(x - todo.x) < 1 && Math.abs(width - todo.width) < 1 && Math.abs(height - todo.height) < 1 &&
        Math.abs(dot.x + dot.width / 2 - mark.x - mark.width / 2) < 1 &&
        Math.abs(labelX(todoButton) - labelX(button)) < 1 && Math.abs(arrowX(todoButton) - arrowX(button)) < 1 &&
        todos.getBoundingClientRect().bottom <= rect.top && gap >= 0 && gap < 32 &&
        rect.top >= 0 && rect.bottom <= innerHeight && rect.width > 0 &&
        button.contains(document.elementFromPoint(x + width / 2, y + height / 2));
    })()`;
    assert.equal(await browser.evaluate(visible), true, "Jobs should sit between Todos and the input");
    const hover = async (selector: string) => {
      const { x, y, width, height } = await browser.box(selector);
      await browser.call("Input.dispatchMouseEvent", { type: "mouseMoved", x: x + width - 36, y: y + height / 2 });
      await browser.wait(`document.querySelector('${selector}').matches(':hover')`);
      return browser.evaluate<string>(`getComputedStyle(document.querySelector('${selector}')).backgroundColor`);
    };
    const jobsHover = await hover(panel + " > button");
    assert.notEqual(jobsHover, "rgba(0, 0, 0, 0)");
    assert.equal(await hover("[data-todos-panel] > button"), jobsHover);
    await browser.size(PHONE);
    await browser.wait(visible);
    await browser.reload();
    await browser.wait(visible);
    const toggle = panel + " > button";
    await browser.click(toggle);
    await browser.wait(`${node}?.querySelector('pre')?.textContent.includes('Initial line')`);
    assert.equal(await browser.evaluate(`${node}.querySelector('[aria-label="Refresh output"]').disabled`), false);
    const released = Date.now();
    await writeFile(join(folder, "release"), "");
    await browser.wait(`${node}?.querySelector('pre')?.textContent.includes('Final <b>text</b>')`);
    assert.equal(await browser.evaluate(`${node}.querySelector('pre b')`), null);
    await browser.click(panel + ' [aria-label="Collapse jobs"]');
    await browser.wait(`${node}?.querySelector('button').getAttribute('aria-expanded') === 'false'`);
    assert.equal(await browser.evaluate(`${node}.querySelector('[data-job-id]')`), null);
    assert.match(await browser.evaluate<string>(`${node}.innerText`), /Recent jobs/);
    assert.equal(await browser.evaluate(visible), true, "Todos and Recent jobs share the same columns");
    await browser.wait(`!${node}`);
    assert.ok(Date.now() - released >= 9900, "The final status should stay visible for ten seconds");
    // The hidden panel still follows the session. A new job brings back the
    // previous result without requiring a page reload or another agent call.
    await browser.type(field, "Start a second job.");
    await browser.click("[data-composer-send]");
    await browser.wait(`${node}?.querySelector('[data-status=failed]')?.innerText.includes('Second job')`);
    await browser.reload();
    await browser.wait(visible);
    await browser.click(toggle);
    await browser.wait(`${node}?.querySelectorAll('[data-job-id]').length === 2`);
    await browser.click(panel + " [data-job-id][data-status=failed]");
    await browser.wait(`${node}?.querySelector('pre')?.textContent === 'second'`);
    assert.match(await browser.evaluate<string>(`${node}.innerText`), /exit 7/);
    await browser.click(panel + ' [aria-label="Back to jobs"]');
    await browser.click(panel + " [data-job-id][data-status=done]");
    await browser.wait(`${node}?.querySelector('pre')?.textContent.includes('Final <b>text</b>')`);
    assert.equal(await browser.evaluate(`${node}.scrollWidth <= ${node}.clientWidth`), true);
    assert.deepEqual(browser.errors, []);
    assert.deepEqual(server.errors, []);
  } finally {
    await writeFile(join(folder, "release"), "");
    await page.close(ctx);
  }
});
