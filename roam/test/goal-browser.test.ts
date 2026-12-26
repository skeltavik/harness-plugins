import assert from "node:assert/strict";
import { test } from "node:test";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/pi-roam/v1";
import type { ModelId } from "@earendil-works/pi-roam/v1/providers";
import { makeWorkspace, Things } from "@earendil-works/pi-roam/v1/server";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
  BROWSER_SKIP, callAnswer, PHONE, DESKTOP, openPage, owner, testModelProvider, TEST_MODEL_PROVIDER,
} from "@earendil-works/pi-roam/v1/testing";
import { MyPreferences } from "@earendil-works/pi-roam/v1/preferences";
import { FooterOptions, PreviousDisplay } from "../nerd-footer/options.ts";
import { catalog } from "./catalog.ts";

test("Goal flag lives in the footer and keeps the objective in a popover", { skip: BROWSER_SKIP }, async t => {
  const { repo } = await catalog(t);
  const page = await openPage({ as: owner, viewport: DESKTOP, plugins: [repo, TEST_MODEL_PROVIDER] }, ctx);
  const { server, as: principal, browser } = page;
  try {
    const pi = await server.host.root(async c => (await c.get(Things, {})).pi({}, c), ctx);
    const provider = await testModelProvider(server, {
      workspace: pi, by: principal, script: [
        callAnswer("goal", { action: "start", tokens: 50000, objective: "test the entire application",
          milestones: ["Build succeeds", "Tests pass", "Smoke check"] }),
        callAnswer("goal", { action: "complete", milestone: 1 }), callAnswer("goal", { action: "pause" }), "Paused.",
        callAnswer("goal", { action: "resume" }), callAnswer("goal", { action: "complete", milestone: 2 }),
        callAnswer("goal", { action: "complete", milestone: 3 }), "Verified.", callAnswer("goal", { action: "clear" }), "Cleared.",
      ],
    }, ctx);
    const { workspace } = await server.host.root(async c => makeWorkspace(await c.get(Things, {}), SessionWorkspace, {
      workspace: pi, name: "Test", by: { kind: "person", person: principal.person },
      input: { model: { provider, model: "faux-1" as ModelId, thinking: "off" }, location: null },
    }, c), ctx);
    await page.open(`/w/${pi}/${workspace}`);
    const field = "[data-composer-field] [data-message][contenteditable=true]";
    await browser.wait(`document.querySelector('${field}')`);
    const badge = "[data-composer-footer] [data-goal-status]";
    const node = `document.querySelector('${badge}')`;
    assert.equal(await browser.evaluate(node), null);
    await browser.type(field, "Test the entire application as a goal.");
    await browser.enter();
    await browser.wait(`${node}?.dataset.goalStatus === "paused"`);
    assert.match(await browser.evaluate<string>(`${node}.textContent`), /1\/3/);
    await browser.click(badge);
    await browser.wait('document.querySelector("[data-milestone=current]")');
    assert.deepEqual(await browser.evaluate('Array.from(document.querySelectorAll("[data-milestone]"), e => e.dataset.milestone)'),
      ["done", "current", "pending"]);
    assert.match(await browser.evaluate<string>('document.querySelector("[aria-current=step]").textContent'), /Tests pass.*tokens/);
    await browser.escape();
    await browser.type(field, "Resume");
    await browser.enter();
    await browser.wait(`${node}?.dataset.goalStatus === "complete"`);
    assert.match(await browser.evaluate<string>(`${node}.textContent`), /3\/3/);
    assert.match(await browser.evaluate<string>(`${node}.textContent`), /50K/);
    assert.doesNotMatch(await browser.evaluate<string>(`${node}.textContent`), /entire application/);
    assert.equal(await browser.evaluate('document.querySelector("[data-composer-below] [data-goal-status]")'), null);
    const setFlag = (goalStatus: boolean) => server.host.root(async c => {
      const row = await c.get(MyPreferences, { key: FooterOptions.name });
      await row.set({ version: FooterOptions.version, value: { ...PreviousDisplay.default, goalStatus } }, c);
    }, ctx, { principal });
    await setFlag(false);
    await browser.wait(`${node}?.offsetWidth === 0`);
    await setFlag(true);
    await browser.wait(`${node}?.offsetWidth > 45`);
    await browser.click(badge);
    await browser.wait('document.body.innerText.includes("Automatic continuations")');
    assert.match(await browser.evaluate<string>('document.querySelector("progress")?.parentElement?.innerText'), /test the entire application/);
    await browser.escape();
    const trigger="[data-diagnostics]";
    await browser.click(trigger);
    await browser.wait('document.querySelector("[data-diagnostics-state]")');
    const data=await browser.evaluate<string>('document.querySelector("[data-diagnostics-state] a")?.getAttribute("href")');
    assert.match(decodeURIComponent(data),/goal.history/);
    assert.doesNotMatch(decodeURIComponent(data),/entire application|memory.recall/);
    await browser.escape();
    await browser.size(PHONE);
    await browser.wait(`${node}?.offsetWidth > 0 && ${node}.offsetWidth < 45`);
    await browser.evaluate('document.querySelector("[data-diagnostics]").focus()');
    await browser.enter();
    await browser.wait('document.querySelector("[data-diagnostics-state]")?.offsetWidth>0');
    assert.ok(await browser.evaluate('document.querySelector("[data-diagnostics-state]").getBoundingClientRect().right<=innerWidth'));
    await browser.escape();
    await browser.type(field, "Clear my goal.");
    await browser.click("[data-composer-send]");
    await browser.wait(`!${node}`);
    assert.deepEqual(browser.errors, []);
    assert.deepEqual(server.errors, []);
  } finally {
    await page.close(ctx);
  }
});
