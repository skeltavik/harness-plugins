import assert from "node:assert/strict";
import { test } from "node:test";
import { BACKGROUND_CONTEXT as ctx, withTicks } from "@earendil-works/pi-roam/v1";
import { makeWorkspace, Things } from "@earendil-works/pi-roam/v1/server";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { callAnswer, ids, testModelProvider, TEST_MODEL_PROVIDER, BROWSER_SKIP, DESKTOP, openPage, owner, PHONE } from "@earendil-works/pi-roam/v1/testing";
import { Brain } from "../auto-learn/contract.ts";
import { catalog } from "./catalog.ts";

test("Auto-Learn: the Elanor app follows live personal notes, real edges, history and deletion", { skip: BROWSER_SKIP }, async t => {
  const { repo } = await catalog(t);
  const page = await openPage({ as: owner, viewport: DESKTOP, plugins: [repo] }, ctx);
  const { server, as: principal, browser } = page;
  const click = (id: string) => browser.click(`[data-learn="${id}"]`);
  const count = (selector: string, n: number) => browser.wait(`document.querySelectorAll('${selector}').length === ${n}`);
  const nodes = "svg[role=listbox] g[role=option]";
  const links = "svg[role=listbox] line";
  try {
    await page.open("/?app=skeltavik.auto-learn.app");
    await click("enable");
    await count("[data-learn=pause]", 1);
    await count(nodes, 0);
    await click("thought-switch");
    await click("thought-confirm");
    await browser.wait('document.body.innerText.includes("Stop Thoughts")');
    await click("thought-switch");
    await browser.wait('document.body.innerText.includes("Enable Thoughts")');
    await click("defense");
    await browser.click('[data-defense="sensitive_data-block"]');
    await browser.click('[data-defense="credit_card"]');
    await click("defense-save");
    await count("[data-learn=defense-save]", 0);
    await server.host.root(async c => {
      const me = withTicks(await c.get(Brain, {}), "review")!;
      assert.equal(me.protection.value.policy.sensitive_data, "block");
      assert.deepEqual(me.protection.value.policy.exclude, ["credit_card"]);
    }, ctx, { principal });
    await click("dream-switch");
    await click("dream-confirm");
    await count('[data-learn="dream-now"]', 1);
    await click("dream-switch");
    await count('[data-learn="dream-now"]', 0);
    await click("add");
    await browser.type("[data-learn=text]", "Orion uses JuniperFmt.");
    await click("save");
    await count(nodes, 1);
    await browser.click("[data-memory]");
    await click("approve");
    await count("[data-learn=approve]", 0);

    // Another view of this person's library updates the graph without navigation.
    await server.host.root(async c => {
      const me = withTicks(await c.get(Brain, {}), "review")!;
      const rev = me.snapshot.value.revision;
      assert.ok(await me.change({ action: "add", text: "Orion builds with Bun.", revision: rev }, c));
      await count(nodes, 2);
      await count(links, 0);
      assert.ok(await me.change({ action: "approve", id: me.snapshot.value.nodes[1].id, revision: rev + 1 }, c));
    }, ctx, { principal });
    await count(links, 1);
    await browser.click("[data-neighbor]");
    await browser.wait('document.querySelector("[data-learn=inspector]")?.textContent.includes("Orion builds")');
    await browser.click('[aria-label="Rotate in 3D"]');
    await browser.click('[aria-label="Zoom in"]');
    await browser.click('[aria-label="Reset view"]');
    await click("timeline");
    await browser.click('[data-event="0"]');
    await count(nodes, 0);
    await click("live");
    await count(nodes, 2);
    await browser.size(PHONE);
    await click("defense");
    await count("[data-learn=defense-save]", 1);
    await browser.wait('document.querySelector("[data-learn=app]").scrollWidth <= innerWidth');
    await click("defense");
    await browser.wait('document.querySelector("[data-learn=app]").scrollWidth <= innerWidth');
    await browser.click('[data-memory]');
    await click("forget");
    await click("confirm-forget");
    await count(nodes, 1);
    await count(links, 0);
    await click("pause");
    await count("[data-learn=enable]", 1);
    assert.deepEqual(browser.errors, []);
    assert.deepEqual(server.errors, []);
  } finally {
    await page.close(ctx);
  }
});

test("Auto-Learn: agent manages notes across requests after one activation", { skip: BROWSER_SKIP }, async t => {
  const { repo } = await catalog(t);
  const page = await openPage({ as: owner, viewport: DESKTOP, plugins: [repo, TEST_MODEL_PROVIDER] }, ctx);
  const { server, as: principal, browser } = page;
  try {
    const pi = await server.host.root(async c => (await c.get(Things, {})).pi({}, c), ctx);
    const provider = await testModelProvider(server, {
      workspace: pi, by: principal, script: [
        callAnswer("auto_learn", { action: "enable" }),
        callAnswer("auto_learn", { action: "add", text: "Tangent builds with Bun." }),
        callAnswer("auto_learn", { action: "list" }), "Draft ready.",
        callAnswer("auto_learn", { action: "approve", id: "m2", revision: 2 }), "Approval saved.",
        callAnswer("auto_learn", { action: "list" }),
        callAnswer("auto_learn", { action: "edit", id: "m2", revision: 3, text: "Tangent builds with Node." }),
        callAnswer("auto_learn", { action: "approve", id: "m2", revision: 4 }), "Changes saved.",
        callAnswer("auto_learn", { action: "forget", id: "m2", revision: 5 }), "Forgotten.",
        callAnswer("auto_learn", { action: "dream_on" }), "Declined.",
        callAnswer("auto_learn", { action: "dream_on" }), "Dream enabled.",
        callAnswer("auto_learn", { action: "dream_off" }), "Dream stopped.",
        callAnswer("auto_learn", { action: "defense_set", revision: 8, policy: {
          sensitive_data: "block", base64_decode: "block", detect_secrets: "redact", eu_pii: "redact", exclude: [],
        } }), "Policy updated.",
      ],
    }, ctx);
    const { workspace } = await server.host.root(async c => makeWorkspace(await c.get(Things, {}), SessionWorkspace, {
      workspace: pi, name: "Chat", by: { kind: "person", person: principal.person },
      input: { model: { provider, model: ids.model("faux-1"), thinking: "off" }, location: null },
    }, c), ctx);
    const send = async (text: string) => {
      await browser.type("[data-composer-field] [data-message][contenteditable=true]", text);
      await browser.click("[data-composer-send]");
    };
    const confirm = async (mode: string, button: string, done: string) => {
      await browser.click(`[data-learn-permission="${mode}"] [data-learn="${button}"]`);
      await browser.wait(`document.body.innerText.includes("${done}")`);
    };
    const snapshot = () => server.host.root(async c =>
      withTicks(await c.get(Brain, {}), "review")!.snapshot.value, ctx, { principal });
    await page.open(`/w/${pi}/${workspace}`);
    await send("Enable learning, add Tangent builds with Bun and list my notes.");
    await confirm("enable", "allow", "Draft ready.");
    const s = await snapshot();
    assert.equal(s.enabled, true);
    assert.equal(s.nodes[0].source, "agent");
    assert.equal(s.nodes[0].status, "pending");
    await send("Approve the draft.");
    await browser.wait('document.body.innerText.includes("Approval saved.")');
    assert.equal((await snapshot()).nodes[0].status, "approved");
    await send("Change the build note to use Node instead, and approve.");
    await browser.wait('document.body.innerText.includes("Changes saved.")');
    assert.equal((await snapshot()).nodes[0].text, "Tangent builds with Node.");
    await send("Forget the build note.");
    await browser.wait('document.body.innerText.includes("Forgotten.")');
    assert.equal((await snapshot()).nodes.length, 0);
    const dreaming = () => server.host.root(async c =>
      withTicks(await c.get(Brain, {}), "review")!.dreaming.value.on, ctx, { principal });
    await send("Enable Dreaming.");
    await confirm("dream_on", "deny", "Declined.");
    assert.equal(await dreaming(), false);
    await send("Start Dreaming again.");
    await confirm("dream_on", "allow", "Dream enabled.");
    assert.equal(await dreaming(), true);
    await send("Turn off Dreaming.");
    await browser.wait('document.body.innerText.includes("Dream stopped.")');
    assert.equal(await dreaming(), false);
    assert.equal((await snapshot()).revision, 8);
    await send("Block sensitive data in my memory.");
    await confirm("defense_set", "allow", "Policy updated.");
    assert.equal((await snapshot()).revision, 9);
    assert.equal(await browser.evaluate('document.querySelector("[data-learn-permission]")'), null);
    assert.deepEqual(browser.errors, []);
    assert.deepEqual(server.errors, []);
  } finally {
    await page.close(ctx);
  }
});

test("Auto-Learn atlas: live questions, evidence, reference isolation, archive, phone and analytics", { skip: BROWSER_SKIP }, async t => {
  const { repo } = await catalog(t);
  const page = await openPage({ as: owner, viewport: DESKTOP, plugins: [repo] }, ctx);
  const { server, as: principal, browser } = page;
  const click = (id: string) => browser.click('[data-atlas="' + id + '"]');
  const field = (name: string, value: string) => browser.type('[data-field="' + name + '"]', value);
  const wait = (text: string) => browser.wait('document.querySelector("[data-panel]")?.innerText.includes(' + JSON.stringify(text) + ')');
  try {
    await server.host.root(async c => {
      const me = withTicks(await c.get(Brain, {}), "review")!;
      const write = (action: "enable" | "approve" | "add", data = {}) =>
        me.change({ revision: me.snapshot.value.revision, action, ...data }, c);
      assert.ok(await write("enable"));
      for (const text of ["Orion uses JuniperFmt.", "Orion builds with Bun."]) {
        assert.ok(await write("add", { text }));
        assert.ok(await write("approve", { id: me.snapshot.value.nodes.at(-1)!.id }));
      }
    }, ctx, { principal });
    await page.open("/?app=skeltavik.auto-learn.app");
    await click("observations");
    await wait("JuniperFmt");
    await click("relations");
    await wait("JuniperFmt");
    await browser.wait('document.querySelectorAll("svg [data-predicate]").length >= 1');
    await click("entities");
    await wait("Orion");
    await click("pages");
    await click("create");
    await field("title", "Project atlas");
    await field("query", "Orion");
    await click("save");
    await wait("# Project atlas");
    await click("models");
    await wait("JuniperFmt");
    await click("documents");
    await click("create");
    await field("title", "Guidelines");
    await field("bank", "Manuals");
    await field("passage", "Special reference for Octopus.");
    await click("save");
    await wait("Guidelines");
    await click("open-document");
    await wait("Special reference");
    await click("timeline");
    await click("retire");
    await click("restore");
    await browser.wait('document.querySelectorAll("[data-atlas=retire]").length >= 2');
    await browser.size(PHONE);
    await click("analytics");
    await wait("Recall requests");
    await browser.wait('document.querySelector("[data-learn=app]").scrollWidth <= innerWidth');
    await click("brain");
    await browser.wait('document.querySelectorAll("[data-memory]").length === 2');
    assert.deepEqual(browser.errors, []);
    assert.deepEqual(server.errors, []);
  } finally { await page.close(ctx); }
});
