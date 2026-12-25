import assert from "node:assert/strict";
import { test } from "node:test";
import { chmod, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/pi-roam/v1";
import type { ModelId } from "@earendil-works/pi-roam/v1/providers";
import { makeWorkspace, Things } from "@earendil-works/pi-roam/v1/server";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
  BROWSER_SKIP, callAnswer, DESKTOP, openPage, owner, testModelProvider, TEST_MODEL_PROVIDER,
} from "@earendil-works/pi-roam/v1/testing";
import { catalog } from "./catalog.ts";

test("Proton Pass prompts: owner input, choose and review above the composer", { skip: BROWSER_SKIP }, async t => {
  const { repo } = await catalog(t);
  const page = await openPage({ as: owner, viewport: DESKTOP, plugins: [repo, TEST_MODEL_PROVIDER] }, ctx);
  const { server, as: principal, browser } = page;
  try {
    // A valid private config and an executable CLI are enough for the
    // generate_login review: the bridge refuses before any vault access.
    await writeFile(join(server.dataDir, "proton-pass.json"), JSON.stringify({ vault: "Test Vault", pins: [] }),
      { mode: 0o600 });
    const bin = join(server.home, ".local", "bin");
    await mkdir(bin, { recursive: true });
    await writeFile(join(bin, "pass-cli"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
    await chmod(join(bin, "pass-cli"), 0o755);

    const pi = await server.host.root(async c => (await c.get(Things, {})).pi({}, c), ctx);
    const provider = await testModelProvider(server, {
      workspace: pi, by: principal,
      script: [
        callAnswer("proton_pass", { action: "create" }), "First cancelled.",
        callAnswer("proton_pass", { action: "ssh", destination: "user@example.test:22" }), "Second cancelled.",
        callAnswer("proton_pass", { action: "generate_login", title: "Backup", username: "ops" }),
        "Third cancelled.",
      ],
    }, ctx);
    const { workspace } = await server.host.root(async c => makeWorkspace(await c.get(Things, {}), SessionWorkspace, {
      workspace: pi, name: "Test", by: { kind: "person", person: principal.person },
      input: { model: { provider, model: "faux-1" as ModelId, thinking: "off" }, location: null },
    }, c), ctx);
    await page.open(`/w/${pi}/${workspace}`);
    const field = "[data-composer-field] [data-message][contenteditable=true]";
    await browser.wait(`document.querySelector('${field}')`);
    async function say(text: string) {
      await browser.type(field, text);
      await browser.click("[data-composer-send]");
    }

    const aligned = `(() => {
      const field = document.querySelector("[data-composer-field]").getBoundingClientRect();
      const panel = document.querySelector("[data-protonpass]").getBoundingClientRect();
      return Math.abs(panel.left - field.left) < 1 && Math.abs(panel.right - field.right) < 1 &&
        Math.abs(panel.bottom - field.top) < 1 && panel.height < innerHeight * 0.32;
    })()`;
    await say("Create a key.");
    await browser.wait("document.querySelector('[data-protonpass=input]')");
    assert.equal(await browser.evaluate(aligned), true);
    assert.match(await browser.evaluate<string>("document.querySelector('[data-protonpass=input]').innerText"),
      /Create an Ed25519 key/);
    await browser.reload();
    await browser.wait("document.querySelector('[data-protonpass=input]')");
    assert.match(await browser.evaluate<string>("document.querySelector('[data-protonpass=input]').innerText"),
      /Create an Ed25519 key/);
    await browser.click("[data-protonpass-cancel]");
    await browser.wait("!document.querySelector('[data-protonpass]') && document.body.innerText.includes('First cancelled.')");

    await say("Connect somewhere.");
    await browser.wait("document.querySelector('[data-protonpass=choose]')");
    assert.match(await browser.evaluate<string>("document.querySelector('[data-protonpass=choose]').innerText"),
      /user@example\.test[\s\S]*Cancel/);
    await browser.click("[data-protonpass=choose] [data-protonpass-choice=\"1\"]");
    await browser.wait("!document.querySelector('[data-protonpass]') && document.body.innerText.includes('Second cancelled.')");

    await say("Generate a password.");
    await browser.wait("document.querySelector('[data-protonpass=approve]')");
    const review = await browser.evaluate<string>("document.querySelector('[data-protonpass=approve]').innerText");
    assert.match(review, /Backup/);
    assert.match(review, /ops/);
    assert.match(review, /Test Vault/);
    await browser.click("[data-protonpass-cancel]");
    await browser.wait("!document.querySelector('[data-protonpass]') && document.body.innerText.includes('Third cancelled.')");

    assert.deepEqual(browser.errors, []);
    assert.deepEqual(server.errors, []);
  } finally {
    await page.close(ctx);
  }
});
