import assert from "node:assert/strict";
import { test } from "node:test";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/pi-roam/v1";
import { MyPreferences } from "@earendil-works/pi-roam/v1/preferences";
import type { ModelId } from "@earendil-works/pi-roam/v1/providers";
import { makeWorkspace, Things } from "@earendil-works/pi-roam/v1/server";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
  BROWSER_SKIP, callAnswer, DESKTOP, openPage, owner, testModelProvider, TEST_MODEL_PROVIDER,
} from "@earendil-works/pi-roam/v1/testing";
import { FooterOptions, PreviousDisplay } from "../nerd-footer/options.ts";
import { catalog } from "./catalog.ts";

test("Nerd Footer keeps existing choices across its ID change", { skip: BROWSER_SKIP }, async testCase => {
  const { repo } = await catalog(testCase);
  const page = await openPage({ as: owner, viewport: DESKTOP, plugins: [repo] }, ctx);
  const { server, as: principal, browser } = page;
  const old = {
    ...PreviousDisplay.default, gitBranch: true, mcpStatus: true, contextBar: false,
    compact: true, vendorIcon: true, speedMeter: true,
  };
  try {
    assert.equal(FooterOptions.name, "skeltavik.nerdfooter.display");
    await server.host.root(async c => {
      const legacy = await c.get(MyPreferences, { key: PreviousDisplay.name });
      await legacy.set({ version: PreviousDisplay.version, value: old }, c);
    }, ctx, { principal });
    const read = (key: string) => server.host.root(async c => {
      const row = await c.get(MyPreferences, { key });
      return row.current.value.value;
    }, ctx, { principal });
    const settings = "/?modal=pi.chrome.me/nerd-footer";
    const switches = `[...document.querySelectorAll('[role=switch]')].map(e => e.getAttribute("aria-checked") === "true")`;
    await page.open(settings);
    await browser.wait(`${switches}.length === 8`);
    assert.deepEqual(await browser.evaluate(switches), [true, false, true, true, true, true, true, true]);
    assert.equal(await read(FooterOptions.name), null);

    // Flip just the thinking colours; carry all other choices, even the hidden fields.
    await browser.click("[role=switch]");
    await browser.wait(`${switches}[0] === false`);
    assert.deepEqual(await read(FooterOptions.name), { ...old, thinkingColor: false, goalStatus: true, layoutMigrated: true });
    assert.deepEqual(await read(PreviousDisplay.name), old);

    await browser.reload();
    await browser.wait(`${switches}.length === 8`);
    assert.deepEqual(await browser.evaluate(switches), [false, false, true, true, true, true, true, true]);
    assert.deepEqual(browser.errors, []);
    assert.deepEqual(server.errors, []);
  } finally {
    await page.close(ctx);
  }
});

test("Nerd Footer keeps its figures on the model's line and truncates a long picker", { skip: BROWSER_SKIP }, async testCase => {
  const { repo } = await catalog(testCase);
  const page = await openPage({ as: owner, viewport: DESKTOP, plugins: [repo, TEST_MODEL_PROVIDER] }, ctx);
  const { server, as: principal, browser } = page;
  try {
    const pi = await server.host.root(async c => (await c.get(Things, {})).pi({}, c), ctx);
    const provider = await testModelProvider(server, {
      workspace: pi,
      by: principal,
      name: "OpenCode Go · DeepSeek V4.1 Flash 1214 · a deliberately long provider label that must give way before the figures wrap",
      script: [
        callAnswer("goal", { action: "start", objective: "test the entire application" }),
        callAnswer("goal", { action: "complete" }),
        "Verified.",
      ],
    }, ctx);
    const { workspace } = await server.host.root(async c => makeWorkspace(await c.get(Things, {}), SessionWorkspace, {
      workspace: pi,
      name: "Test",
      by: { kind: "person", person: principal.person },
      input: { model: { provider, model: "faux-thinking" as ModelId, thinking: "max" }, location: null },
    }, c), ctx);
    await page.open(`/w/${pi}/${workspace}`);
    const field = "[data-composer-field] [data-message][contenteditable=true]";
    await browser.wait(`document.querySelector('${field}')`);
    await browser.type(field, "Test the entire application as a goal.");
    await browser.enter();
    await browser.wait(`document.querySelector("[data-composer-footer] [data-goal-status]")`);
    const layout = await browser.evaluate<{
      pickerTop: number; detailsTop: number; detailsRight: number; footerRight: number;
    }>(`(() => {
      const footer = document.querySelector("[data-composer-footer]");
      const pickers = footer.querySelector('[class*="_composer_footer_pickers"]');
      const details = footer.querySelector('[class*="_composer_footer_details"]');
      return {
        pickerTop: pickers.getBoundingClientRect().top,
        detailsTop: details.getBoundingClientRect().top,
        detailsRight: details.getBoundingClientRect().right,
        footerRight: footer.getBoundingClientRect().right,
      };
    })()`);
    assert.ok(Math.abs(layout.detailsTop - layout.pickerTop) < 3, JSON.stringify(layout));
    assert.ok(layout.detailsRight <= layout.footerRight + 1, JSON.stringify(layout));
    assert.deepEqual(browser.errors, []);
    assert.deepEqual(server.errors, []);
  } finally {
    await page.close(ctx);
  }
});

test("Nerd Footer uses compact labels and a provider mark in the regular composer width", { skip: BROWSER_SKIP }, async testCase => {
  const { repo } = await catalog(testCase);
  const page = await openPage({ as: owner, viewport: DESKTOP, plugins: [repo, TEST_MODEL_PROVIDER] }, ctx);
  const { server, as: principal, browser } = page;
  try {
    const pi = await server.host.root(async c => (await c.get(Things, {})).pi({}, c), ctx);
    const provider = await testModelProvider(server, {
      workspace: pi,
      by: principal,
      name: "DeepSeek",
      script: [
        callAnswer("goal", { action: "start", objective: "test the entire application" }),
        callAnswer("goal", { action: "complete" }),
        "Verified.",
      ],
    }, ctx);
    const { workspace } = await server.host.root(async c => makeWorkspace(await c.get(Things, {}), SessionWorkspace, {
      workspace: pi,
      name: "Test",
      by: { kind: "person", person: principal.person },
      input: { model: { provider, model: "faux-thinking" as ModelId, thinking: "max" }, location: null },
    }, c), ctx);
    await page.open(`/w/${pi}/${workspace}`);
    const field = "[data-composer-field] [data-message][contenteditable=true]";
    await browser.wait(`document.querySelector('${field}')`);
    await browser.type(field, "Test the entire application as a goal.");
    await browser.enter();
    await browser.wait(`document.querySelector("[data-composer-footer] [data-goal-status]")`);
    await browser.wait(`document.querySelector("[data-provider-mark]")`);
    const layout = await browser.evaluate<{
      panelWidth: number; inputWidth: number; footerWidth: number;
      mark: string | null; providerDisplay: string; compact: boolean; capacityDisplay: string;
      detailsRight: number; footerRight: number;
      triggerLeft: number; triggerRight: number; iconLeft: number; iconRight: number;
    }>(`(() => {
      const footer = document.querySelector("[data-composer-footer]");
      const panel = footer.closest("[data-composer]");
      const input = panel.querySelector("[data-composer-field]");
      const mark = footer.querySelector("[data-provider-mark]");
      const provider = footer.querySelector('[class*="_model_picker_modelProvider"]');
      const figures = footer.querySelector('[class*="_footer_figures"][data-compact]');
      const capacity = footer.querySelector('[class*="_footer_capacity"]');
      const details = footer.querySelector('[class*="_composer_footer_details"]');
      const trigger = footer.querySelector("[data-providers-model-trigger]").getBoundingClientRect();
      const icon = footer.querySelector('[class*="_footer_providerIcon"]').getBoundingClientRect();
      return {
        panelWidth: panel.getBoundingClientRect().width,
        inputWidth: input.getBoundingClientRect().width,
        footerWidth: footer.getBoundingClientRect().width,
        mark: mark?.getAttribute("data-provider-mark") ?? null,
        providerDisplay: provider ? getComputedStyle(provider).display : "",
        compact: figures !== null,
        capacityDisplay: capacity ? getComputedStyle(capacity).display : "",
        detailsRight: details.getBoundingClientRect().right,
        footerRight: footer.getBoundingClientRect().right,
        triggerLeft: trigger.left, triggerRight: trigger.right,
        iconLeft: icon.left, iconRight: icon.right,
      };
    })()`);
    assert.ok(layout.panelWidth < 850, JSON.stringify(layout));
    assert.ok(layout.inputWidth < 850, JSON.stringify(layout));
    assert.ok(layout.footerWidth < 850, JSON.stringify(layout));
    assert.equal(layout.mark, "deepseek");
    assert.equal(layout.providerDisplay, "none");
    assert.equal(layout.compact, true);
    assert.equal(layout.capacityDisplay, "none");
    assert.ok(layout.detailsRight <= layout.footerRight + 1, JSON.stringify(layout));
    assert.ok(layout.iconLeft >= layout.triggerLeft && layout.iconRight <= layout.triggerRight, JSON.stringify(layout));
    assert.deepEqual(browser.errors, []);
    assert.deepEqual(server.errors, []);
  } finally {
    await page.close(ctx);
  }
});
