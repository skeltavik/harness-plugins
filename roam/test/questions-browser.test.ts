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

test("Questions survive reload alongside Todos; edit, submit and cancel on desktop and phone", { skip: BROWSER_SKIP }, async t => {
  const { repo } = await catalog(t);
  const page = await openPage({ as: owner, viewport: DESKTOP, plugins: [repo, TEST_MODEL_PROVIDER] }, ctx);
  const { server, as: principal, browser } = page;
  try {
    const pi = await server.host.root(async c => (await c.get(Things, {})).pi({}, c), ctx);
    const items = [{ text: "Confirm platforms", status: "in_progress" }];
    const options: { label: string; description: string; preview?: string }[] = [
      { label: "Desktop", description: "Keyboard and mouse", preview: "`Test` Tab order" },
      { label: "Mobile", description: "Touch and small screens" },
    ];
    const ask = callAnswer("ask_user_question", { questions: [
      { header: "Priority", question: "Which platform should we prioritize?", options },
      { header: "Testing", question: "Which platforms should we test?", options, multiSelect: true },
    ] });
    const single = callAnswer("ask_user_question", { questions: [
      { header: "Choice", question: "Which layout do you prefer?", options: [
        { label: "Compact", description: "More space for the conversation" },
        { label: "Roomy", description: "More space between options" },
      ] },
    ] });
    const provider = await testModelProvider(server, {
      workspace: pi, by: principal, script: [callAnswer("todo", { items }), ask, "Thanks.", callAnswer("todo", { items: [] }), single, "Cancelled.", single, "Sent."],
    }, ctx);
    const { workspace } = await server.host.root(async c => makeWorkspace(await c.get(Things, {}), SessionWorkspace, {
      workspace: pi, name: "Test", by: { kind: "person", person: principal.person },
      input: { model: { provider, model: "faux-1" as ModelId, thinking: "off" }, location: null },
    }, c), ctx);
    await page.open(`/w/${pi}/${workspace}`);
    const field = "[data-composer-field] [data-message][contenteditable=true]";
    await browser.wait(`document.querySelector('${field}')`);
    const node = "document.querySelector('[data-questionnaire]')";
    const aligned = `(() => {
      const field = document.querySelector("[data-composer-field]").getBoundingClientRect();
      const p = ${node}.getBoundingClientRect();
      const todos = document.querySelector("[data-todos-panel]")?.getBoundingClientRect();
      return (!todos || todos.bottom <= p.top) && p.top >= 0 && p.bottom <= field.top && field.top - p.bottom < 32 &&
        p.height < innerHeight * 0.52 && Math.abs(p.left-field.left) < 1 &&
        Math.abs(p.right-field.right) < 1 && ${node}.scrollWidth <= ${node}.clientWidth;
    })()`;
    async function key(key: string, code: string, windowsVirtualKeyCode: number) {
      for (const type of ["keyDown", "keyUp"]) {
        await browser.call("Input.dispatchKeyEvent", { type, key, code, windowsVirtualKeyCode,
          ...(type === "keyDown" && key.length === 1 ? { text: key } : {}) });
      }
    }
    const next = "[data-question-next]";
    const fold = "[data-questionnaire] header button[aria-expanded]";
    await browser.type(field, "Choose platforms.");
    await browser.enter();
    await browser.wait(node);
    await browser.reload();
    await browser.wait(node + " && document.querySelector('[data-todos-panel]')");
    await browser.click("[data-questionnaire] summary");
    await browser.wait(node + ".querySelector('details code')?.innerText === 'Test'");
    await browser.click('[data-question-choice="0"]');
    assert.equal(await browser.evaluate(aligned), true);
    await browser.click("[data-add-note]");
    await browser.type("[data-question-notes]", "Keyboard first");
    await browser.click(next);
    await browser.wait(node + ".innerText.includes('Which platforms')");
    await browser.size(PHONE);
    await browser.click('[data-question-choice="1"]');
    await browser.click("[data-question-custom]");
    await browser.type("[data-custom-text]", "Tablet\nPortrait");
    await browser.click(fold);
    await browser.wait("!" + node + ".querySelector('textarea')");
    assert.equal(await browser.evaluate(node + ".innerText.includes('2/2')"), true);
    await browser.click(fold);
    await browser.wait(node + ".querySelector('textarea')?.value.includes('Portrait')");
    assert.equal(await browser.evaluate(aligned), true);
    await browser.click('[data-question-tab="0"]');
    await browser.wait(node + ".querySelector('[data-question-notes]')?.value === 'Keyboard first'");
    await browser.click(next);
    await browser.wait(node + ".querySelector('[data-custom-text]')?.value.includes('Portrait')");
    assert.equal(await browser.evaluate(node + ".querySelector('[data-global-note]')"), null);
    await browser.click(next);
    await browser.wait("!" + node + " && document.body.innerText.includes('Thanks.')");
    await browser.type(field, "Ask again.");
    await browser.click("[data-composer-send]");
    await browser.wait(node + "?.innerText.includes('Which layout') && !document.querySelector('[data-todos-panel]')");
    assert.equal(await browser.evaluate(node + ".querySelector('[data-question-tab]')"), null);
    assert.equal(await browser.evaluate(aligned), true);
    await browser.click(fold);
    await browser.wait(node + ".getBoundingClientRect().height < 48");
    assert.equal(await browser.evaluate(aligned), true);
    await browser.click(fold);
    assert.equal(await browser.evaluate(node + ".querySelector('[data-question-next]').disabled"), true);
    await browser.click("[data-question-custom]");
    await browser.type("[data-custom-text]", "In between");
    await key("2", "Digit2", 50);
    await browser.wait(node + ".querySelector('[data-custom-text]')?.value.includes('2')");
    await browser.wait(node + ".querySelector('[data-question-next]').innerText.includes('Send')");
    await browser.click("[data-question-cancel]");
    await browser.wait("!" + node + " && document.body.innerText.includes('Cancelled.')");
    await browser.type(field, "One last choice.");
    await browser.click("[data-composer-send]");
    await browser.wait(node);
    await browser.click('[data-question-choice="0"]');
    await key("ArrowDown", "ArrowDown", 40);
    await browser.wait(node + ".querySelector('[data-row=\"1\"][aria-pressed=true]')");
    await key("1", "Digit1", 49);
    await browser.wait(node + ".querySelector('[data-row=\"0\"][aria-pressed=true]')");
    await browser.enter();
    await browser.wait("!" + node + " && document.body.innerText.includes('Sent.')");
    assert.deepEqual(browser.errors, []);
    assert.deepEqual(server.errors, []);
  } finally { await page.close(ctx); }
});
