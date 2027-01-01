import assert from "node:assert/strict";
import { test } from "node:test";
import { cp, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { BACKGROUND_CONTEXT as ctx, arr, editor, obj, opt, plugin, str, sessionOf, withTicks } from "@earendil-works/pi-roam/v1";
import { ModelProvider } from "@earendil-works/pi-roam/v1/providers";
import { makeThing, makeWorkspace, Things } from "@earendil-works/pi-roam/v1/server";
import { SessionControl, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { callAnswer, ids, testModelProvider, TEST_MODEL_PROVIDER, BROWSER_SKIP, DESKTOP, openPage, owner, PHONE } from "@earendil-works/pi-roam/v1/testing";
import { Brain } from "../auto-learn/contract.ts";
import { catalog } from "./catalog.ts";

test("Auto-Learn: citations are interactive while Markdown streams and survive completion", { skip: BROWSER_SKIP }, async t => {
  const { repo } = await catalog(t, true);
  // Pace the disposable provider's real deltas, not the DOM or the installed SDK.
  const slow = join(repo, "paced-model");
  await cp(TEST_MODEL_PROVIDER, slow, { recursive: true });
  const name = "skeltavik.paced-model";
  const contract = join(slow, "contract.ts");
  await writeFile(contract, (await readFile(contract, "utf8")).replaceAll("pi.test-model-provider", name));
  await writeFile(join(slow, "plugin.json"), JSON.stringify({
    name, title: "Paced", version: "1.0.0", description: "Test-only paced model", requires: ["pi.providers", "pi.harness"],
  }));
  const paced = plugin(name).thing("faux", {
    implements: ModelProvider, version: 2, make: { atLeast: editor, for: "people" },
    ticks: {}, input: obj({ script: opt(arr(str({ max: 10_000 }))) }),
  });
  const worker = join(slow, "worker.ts");
  const source = await readFile(worker, "utf8");
  assert.match(source, /fauxProvider\(\{ provider:/);
  await writeFile(worker, source.replace("fauxProvider({ provider:", "fauxProvider({ tokensPerSecond: 14, tokenSize: { min: 1, max: 1 }, provider:"));
  const page = await openPage({ as: owner, viewport: DESKTOP, plugins: [repo, slow] }, ctx);
  const { server, as: principal, browser } = page;
  try {
    const pi = await server.host.root(async c => (await c.get(Things, {})).pi({}, c), ctx);
    await server.host.root(async c => {
      const me = withTicks(await c.get(Brain, {}), "review")!;
      assert.ok(await me.change({ revision: me.snapshot.value.revision, action: "enable" }, c));
    }, ctx, { principal });
    const answer = "First [m113] " + "more words ".repeat(11) + "again [m113] [m44].\n\nCode `[m3]` and [[m5]](https://example.org). Done.";
    const { thing: provider } = await server.host.root(async c => makeThing(await c.get(Things, {}), paced, {
      workspace: pi, by: { kind: "person", person: principal.person }, name: "Paced", input: { script: [answer] },
    }, c), ctx);
    const { workspace } = await server.host.root(async c => makeWorkspace(await c.get(Things, {}), SessionWorkspace, {
      workspace: pi, name: "Streaming", by: { kind: "person", person: principal.person },
      input: { model: { provider, model: ids.model("faux-1"), thinking: "off" }, location: null },
    }, c), ctx);
    await page.open(`/w/${pi}/${workspace}`);
    await browser.type("[data-composer-field] [data-message][contenteditable=true]", "Stream");
    await browser.click("[data-composer-send]");
    const live = "[data-transcript-answer=note] sup [data-citation=m113]";
    await browser.wait(`document.querySelector('${live}')?.innerText === "1" || document.querySelector('[data-transcript-answer-foot]')`);
    assert.equal(await browser.evaluate(`document.querySelector('${live}')?.innerText`), "1");
    await browser.evaluate(`window.firstCitation = document.querySelector('${live}'); true`);
    const box = await browser.box(live);
    await browser.call("Input.dispatchMouseEvent", { type: "mouseMoved", x: box.x + box.width/2, y: box.y + box.height/2 });
    await browser.wait("document.querySelector('[data-learn=preview] [data-fact=m113]')");
    assert.ok(await browser.evaluate("!document.querySelector('[data-transcript-answer-foot]')"));
    await browser.click(live);
    await browser.wait("document.querySelector('[data-fact=m113][data-selected=true]')");
    await browser.wait("document.querySelector('[data-citation=m44]')?.innerText === '2' || document.querySelector('[data-transcript-answer-foot]')");
    assert.ok(await browser.evaluate("!!document.querySelector('[data-transcript-answer=note] [data-citation=m44]')"));
    assert.ok(await browser.evaluate("window.firstCitation === document.querySelector('[data-citation=m113]')"));
    await browser.wait("document.querySelector('[data-transcript-answer-foot]')");
    assert.deepEqual(await browser.evaluate("Array.from(document.querySelectorAll('sup [data-citation]'), el=>el.innerText)"), ["1","1","2"]);
    const body = await browser.evaluate("document.querySelector('[data-transcript-markdown]').textContent");
    assert.equal(body, "First 1 " + "more words ".repeat(11) + "again 1 2.Code [m3] and [m5]. Done.");
    assert.deepEqual(browser.errors, []);
    assert.deepEqual(server.errors, []);
  } finally { await page.close(ctx); }
});

test("Auto-Learn: superscript previews and sidebar resolve only live approved personal facts", { skip: BROWSER_SKIP }, async t => {
  const { repo } = await catalog(t, true);
  const page = await openPage({ as: owner, viewport: DESKTOP, plugins: [repo, TEST_MODEL_PROVIDER] }, ctx);
  const { server, as: principal, browser } = page;
  const preview = "[data-learn=preview]";
  const sidebar = "[data-learn=facts]";
  const waitText = (selector: string, text: string) =>
    browser.wait(`document.querySelector('${selector}')?.innerText.includes('${text}')`);
  try {
    const pi = await server.host.root(async c => (await c.get(Things, {})).pi({}, c), ctx);
    await server.host.root(async c => {
      const me = withTicks(await c.get(Brain, {}), "review")!;
      const write = (action: "enable" | "approve" | "add", data = {}) =>
        me.change({ revision: me.snapshot.value.revision, action, ...data }, c);
      assert.ok(await write("enable"));
      assert.ok(await write("add", { text: "Orion uses JuniperFmt." }));
      assert.ok(await write("approve", { id: "m2" }));
      assert.ok(await write("add", { text: "Private unreviewed example." }));
    }, ctx, { principal });
    const provider = await testModelProvider(server, {
      workspace: pi, by: principal,
      script: ["First [m2] and repeated [m2]. Other [m4] [m999]. Literal `[m3]` and [[m5]](https://example.org)."],
    }, ctx);
    const { workspace } = await server.host.root(async c => makeWorkspace(await c.get(Things, {}), SessionWorkspace, {
      workspace: pi, name: "Chat", by: { kind: "person", person: principal.person },
      input: { model: { provider, model: ids.model("faux-1"), thinking: "off" }, location: null },
    }, c), ctx);
    await page.open(`/w/${pi}/${workspace}`);
    await browser.type("[data-composer-field] [data-message][contenteditable=true]", "Which format?");
    await browser.click("[data-composer-send]");
    const first = "[data-citation=m2]";
    await browser.wait("document.querySelectorAll('sup [data-citation]').length === 4");
    assert.deepEqual(await browser.evaluate("Array.from(document.querySelectorAll('[data-citation]'), el=>el.innerText)"), ["1","1","2","3"]);
    assert.equal(await browser.evaluate("document.querySelector('[data-transcript-markdown] code').textContent"), "[m3]");
    assert.equal(await browser.evaluate("document.querySelector('[data-transcript-markdown] a').textContent"), "[m5]");
    assert.equal(await browser.evaluate("document.querySelector('[data-learn=preview]')"), null);
    assert.ok(await browser.evaluate(`(() => {
      const button = document.querySelector('${first}');
      const probe = document.createElement('span');
      probe.style.color = 'var(--semantic-color-text-information)';
      button.parentElement.append(probe);
      const style = getComputedStyle(button);
      const themed = !!style.getPropertyValue('--semantic-color-text-information') && style.color === getComputedStyle(probe).color;
      probe.remove();
      return themed;
    })()`));
    await browser.evaluate("document.querySelector('[data-citation=m2]').focus()");
    for (const type of ["keyDown", "keyUp"])
      await browser.call("Input.dispatchKeyEvent", { type, key: "Tab", code: "Tab", windowsVirtualKeyCode: 9 });
    await waitText(preview, "JuniperFmt");
    await browser.escape();
    await browser.wait("!document.querySelector('[data-learn=preview]')");
    const box = await browser.box(first);
    await browser.call("Input.dispatchMouseEvent", { type: "mouseMoved", x: box.x + box.width/2, y: box.y + box.height/2 });
    await waitText(preview, "JuniperFmt");
    await browser.call("Input.dispatchMouseEvent", { type: "mouseMoved", x: 2, y: 2 });
    await browser.wait("!document.querySelector('[data-learn=preview]')");
    await browser.call("Input.dispatchMouseEvent", { type: "mouseMoved", x: box.x + box.width/2, y: box.y + box.height/2 });
    await waitText(preview, "JuniperFmt");
    assert.equal(await browser.evaluate("document.querySelector('[data-learn=preview] button, [data-learn=facts]')"), null);
    await browser.click(first);
    await browser.wait("!document.querySelector('[data-learn=preview]')");
    await waitText(sidebar, "JuniperFmt");
    await browser.wait("document.querySelector('[data-fact=m2][data-selected=true]')");
    await browser.evaluate("document.querySelector('[data-citation=m4]').focus()");
    await browser.enter();
    await browser.wait("document.querySelector('[data-fact=m4][data-selected=true]')");
    await browser.size(PHONE);
    await page.open(`/w/${pi}/${workspace}`);
    await browser.wait("document.querySelector('[data-citation=m2]')");
    const tap = await browser.box(first);
    await browser.call("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: tap.x + tap.width/2, y: tap.y + tap.height/2 }] });
    await browser.call("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await browser.wait("document.querySelector('[data-fact=m2][data-selected=true]')");
    await browser.wait("!document.querySelector('[data-learn=preview]')");
    await waitText(sidebar, "JuniperFmt");
    await waitText(sidebar + " [data-fact=m4]", "No active");
    await waitText(sidebar + " [data-fact=m999]", "No active");
    assert.equal(await browser.evaluate("document.body.innerText.includes('Private unreviewed')"), false);
    assert.equal(await browser.evaluate("location.href.includes('JuniperFmt')"), false);
    await server.host.root(async c => {
      const me = withTicks(await c.get(Brain, {}), "review")!;
      assert.ok(await me.change({ action: "forget", id: "m2", revision: me.snapshot.value.revision }, c));
    }, ctx, { principal });
    await waitText(sidebar + " [data-fact=m2]", "No active");
    assert.deepEqual(browser.errors, []);
    assert.deepEqual(server.errors, []);
  } finally { await page.close(ctx); }
});

test("Auto-Learn: the Elanor app follows live personal notes, real edges, history and deletion", { skip: BROWSER_SKIP }, async t => {
  const { repo } = await catalog(t, true);
  const page = await openPage({ as: owner, viewport: DESKTOP, plugins: [repo] }, ctx);
  const { server, as: principal, browser } = page;
  const click = (id: string) => browser.click(`[data-learn="${id}"]`);
  const count = (selector: string, n: number) => browser.wait(`document.querySelectorAll('${selector}').length === ${n}`);
  const view = (name: string) => browser.click(`[data-view="${name}"]`);
  const nodes = "svg[role=listbox] g[role=option]";
  const links = "svg[role=listbox] line";
  try {
    await page.open("/?app=skeltavik.auto-learn.app");
    await click("enable");
    await browser.wait('document.body.innerText.includes("Your first memory starts in chat")');
    await count("[data-view]", 4);
    await count("[data-atlas]", 0);
    await count("[data-learn=defense]", 0);
    await count("[data-learn=dream-switch]", 0);
    await view("settings");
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
    await view("myBrain");
    await click("add");
    await browser.type("[data-learn=text]", "Orion uses JuniperFmt.");
    await click("save");
    await count(nodes, 1);
    await count("[data-learn=approve]", 1);
    await view("aboutMe");
    await browser.wait('document.querySelector("[data-learn=about]")?.innerText.includes("No approved memories")');
    await count("[data-known]", 0);
    await view("learned");
    await browser.click("[data-recent]");
    await browser.wait('document.querySelector("[data-learn=inspector]")?.innerText.includes("draft")');
    await click("approve");
    await count("[data-learn=approve]", 0);

    await click("pin");
    await count("[data-learn=confirm-pin]", 1);
    await click("confirm-pin");
    await count("[data-learn=unpin]", 1);
    await click("unpin");
    await count("[data-learn=pin]", 1);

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
    await view("aboutMe");
    await browser.wait('document.querySelector("[data-learn=about]")?.innerText.includes("JuniperFmt")');
    await count("[data-known]", 2);
    await browser.click("[data-known]");
    await count("[data-learn=inspector]", 1);
    await view("learned");
    await count("[data-related]", 2);
    await view("settings");
    await click("advanced");
    await click("timeline");
    await browser.click('[data-event="0"]');
    await count(nodes, 0);
    await click("live");
    await count(nodes, 2);
    await browser.size(PHONE);
    await view("settings");
    await click("defense");
    await count("[data-learn=defense-save]", 1);
    await browser.wait('document.querySelector("[data-learn=app]").scrollWidth <= innerWidth');
    await click("defense");
    await browser.wait('document.querySelector("[data-learn=app]").scrollWidth <= innerWidth');
    await view("myBrain");
    await click("list");
    await browser.click('[data-memory]');
    await click("forget");
    await click("confirm-forget");
    await count(nodes, 1);
    await count(links, 0);
    await view("aboutMe");
    await count("[data-known]", 1);
    await view("learned");
    await count("[data-recent]", 1);
    await count("[data-related]", 0);
    await view("settings");
    await click("pause");
    await count("[data-learn=enable]", 1);
    assert.deepEqual(browser.errors, []);
    // The host chrome doesn't translate all keys into Dutch. Capture the structured
    // reports as well as the browser's opaque console strings; no plugin fallbacks allowed.
    await browser.evaluate(`(() => {
      const original = console.error;
      window.chromeFallbacks = 0;
      console.error = (...args) => {
        const report = args[1]?.report;
        if (args[0] === "chord page:" && args[1]?.kind === "messages" && report?.kind === "fallback"
          && report.namespace === "pi.chrome" && report.locale === "nl"
          && ["details", "stopped", "home", "more", "account"].includes(report.key)) window.chromeFallbacks++;
        original(...args);
      };
      Object.defineProperty(navigator, "languages", { value: ["nl-NL", "nl"] });
      window.dispatchEvent(new Event("languagechange"));
    })()`);
    await browser.wait('document.body.innerText.includes("Instellingen")');
    await view("myBrain");
    await browser.wait('document.body.innerText.includes("Mijn brein") && document.body.innerText.includes("Over mij")');
    await view("aboutMe");
    await browser.wait('document.body.innerText.includes("Wat Pi over mij weet")');
    await view("learned");
    await browser.wait('document.body.innerText.includes("Wat Pi geleerd heeft")');
    await browser.wait('document.querySelector("[data-learn=app]").scrollWidth <= innerWidth');
    const fallbackCount = await browser.evaluate<number>("window.chromeFallbacks");
    assert.deepEqual(browser.errors, Array(fallbackCount).fill("chord page: Object { kind: messages, report: Object }"));
    assert.deepEqual(server.errors, []);
  } finally {
    await page.close(ctx);
  }
});

test("Auto-Learn: agent manages notes across requests after one activation", { skip: BROWSER_SKIP }, async t => {
  const { repo } = await catalog(t, true);
  const page = await openPage({ as: owner, viewport: DESKTOP, plugins: [repo, TEST_MODEL_PROVIDER] }, ctx);
  const { server, as: principal, browser } = page;
  try {
    const pi = await server.host.root(async c => (await c.get(Things, {})).pi({}, c), ctx);
    const provider = await testModelProvider(server, {
      workspace: pi, by: principal, script: [
        // A fresh completion has no prior assistant turns, so faux returns script[0].
        '[{"kind":"project","topic":"Orion","refs":[0,1]}]',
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
        callAnswer("auto_learn", { action: "sweep" }), "Sweep complete.",
        callAnswer("auto_learn", { action: "deep_sweep" }), "AI declined.",
        callAnswer("auto_learn", { action: "deep_sweep" }), "AI done.",
        callAnswer("auto_learn", { action: "sweep" }), "Context done.",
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
    await send("Show example JSON.");
    await browser.wait('document.body.innerText.includes("Orion")');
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
    await send("Block sensitive data in my memory. I prefer compact charts.");
    await confirm("defense_set", "allow", "Policy updated.");
    assert.equal((await snapshot()).revision, 9);
    await send("Review my historical messages.");
    await confirm("sweep", "allow", "Sweep complete.");
    assert.deepEqual((await snapshot()).nodes.map(n => [n.text, n.status]), [["I prefer compact charts.", "pending"]]);
    await send("Compare earlier chats with AI.");
    await confirm("deep_sweep", "deny", "AI declined.");
    assert.equal((await snapshot()).nodes.length, 1);
    // The second supporting question exists only in another real session.
    await server.host.root(async c => {
      const by = { kind: "person", person: principal.person } as const;
      const { workspace: peer } = await makeWorkspace(await c.get(Things, {}), SessionWorkspace, {
        workspace: pi, name: "Other", by,
        input: { model: { provider, model: ids.model("faux-1"), thinking: "off" }, location: null },
      }, c);
      const agent = await c.get(SessionControl, { session: sessionOf(peer) });
      await agent.send({ author: { ...by, name: principal.name }, text: "How are Orion tests going?", requestId: "peer" }, c);
      for (let i = 0; ; i++) {
        const result = await agent.answer({ entries: 12 }, c);
        if (result.answers.length && result.state === "idle") break;
        if (i >= 200) throw new Error("Missing peer answer");
        await new Promise(resolve => setTimeout(resolve, 20));
      }
    }, ctx);
    await send("Could we also check Orion builds?");
    await confirm("deep_sweep", "allow", "AI done.");
    assert.deepEqual((await snapshot()).nodes.map(n => [n.text, n.status]),
      [["I prefer compact charts.", "pending"], ["Recurring project: Orion", "pending"]]);
    const decision = "I chose Orion because it works offline.";
    await send(decision);
    await confirm("sweep", "allow", "Context done.");
    const notes = (await snapshot()).nodes;
    assert.deepEqual(notes.slice(2).map(n => [n.text, n.status]), [[decision, "pending"]]);
    assert.equal(await browser.evaluate('document.querySelector("[data-learn-permission]")'), null);
    await page.open("/?app=skeltavik.auto-learn.app");
    await browser.click("[data-learn=list]");
    await browser.click(`[data-memory="${notes[1].id}"]`);
    await browser.wait('document.querySelector("[data-learn=topic-context]")?.innerText.includes("Decision · Reason")');
    await browser.size(PHONE);
    await browser.wait('document.querySelector("[data-learn=app]").scrollWidth <= innerWidth');
    await browser.click(`[data-context-note="${notes[2].id}"]`);
    await browser.wait('document.querySelector("[data-learn=inspector]")?.innerText.includes("works offline") && !document.querySelector("[data-learn=topic-context]")');
    assert.deepEqual(browser.errors, []);
    assert.deepEqual(server.errors, []);
  } finally {
    await page.close(ctx);
  }
});

test("English storage on a disposable profile: migrate, capture, edit, sweep and approve two technologies",
  { skip: BROWSER_SKIP || process.env.PI_ROAM_LOCAL_TRANSLATION !== "1", timeout: 120000 }, async t => {
  const { repo } = await catalog(t, true);
  const page = await openPage({ as: owner, viewport: DESKTOP, plugins: [repo, TEST_MODEL_PROVIDER] }, ctx);
  const { server, as: principal, browser } = page;
  try {
    const pi = await server.host.root(async c => (await c.get(Things, {})).pi({}, c), ctx);
    const provider = await testModelProvider(server, {
      workspace: pi, by: principal, script: [
        "Before activation.", callAnswer("auto_learn", { action: "english_on" }), "Declined.",
        callAnswer("auto_learn", { action: "english_on" }), "Language set.",
        callAnswer("auto_learn", { action: "add", text: "Ik gebruik Orion om formulieren te testen." }), "Agent added.",
        "Captured.", callAnswer("auto_learn", { action: "sweep" }), "Sweep done.",
      ],
    }, ctx);
    const { workspace } = await server.host.root(async c => makeWorkspace(await c.get(Things, {}), SessionWorkspace, {
      workspace: pi, name: "Chat", by: { kind: "person", person: principal.person },
      input: { model: { provider, model: ids.model("faux-1"), thinking: "off" }, location: null },
    }, c), ctx);
    const send = async (text: string, done: string, mode = "", allow = true) => {
      await browser.type("[data-composer-field] [data-message][contenteditable=true]", text);
      await browser.click("[data-composer-send]");
      if (mode) await browser.click(`[data-learn-permission="${mode}"] [data-learn="${allow ? "allow" : "deny"}"]`);
      await browser.wait(`document.body.innerText.includes("${done}")`);
    };
    await page.open(`/w/${pi}/${workspace}`);
    await send("Ik heb liever korte antwoorden.", "Before activation.");
    await server.host.root(async c => {
      const me = withTicks(await c.get(Brain, {}), "review")!;
      const write = (action: "enable" | "approve" | "add" | "edit", data = {}) =>
        me.change({ action, revision: me.snapshot.value.revision, ...data }, c);
      const notes = () => me.snapshot.value.nodes;
      assert.ok(await write("enable"));
      assert.ok(await write("add", { text: "Terugkerende techniek: codex compact" }));
      assert.ok(await write("approve", { id: notes()[0].id }));
      assert.ok(await write("add", { text: "Terugkerende techniek: safe-chain" }));
      assert.ok(await write("add", { text: "Ik wil groene knoppen." }));
      await send("English notes", "Declined.", "english_on", false);
      assert.equal(notes()[2].text, "Ik wil groene knoppen.");
      await send("English notes again", "Language set.", "english_on");
      assert.deepEqual(notes().map(n => n.status), ["approved", "pending", "pending"]);
      assert.equal(notes()[0].text, "Recurring technology: codex compact");
      assert.equal(notes()[1].text, "Recurring technology: safe-chain");
      assert.match(notes()[2].text, /green buttons/i);
      assert.ok(await write("approve", { id: notes()[1].id }));
      await send("Create note", "Agent added.");
      assert.match(notes()[3].text, /test forms/i);
      await send("Onthoud: Ik hou van rode bloemen.", "Captured.");
      assert.match(notes()[4].text, /red flowers/i);
      await send("Review history", "Sweep done.", "sweep");
      assert.ok(notes().some(n => /short answers/i.test(n.text)), JSON.stringify(notes()));
      assert.ok(await write("edit", { id: notes()[2].id, text: "Ik wil blauwe knoppen." }));
      assert.match(notes()[2].text, /blue buttons/i);
    }, ctx, { principal });
    assert.deepEqual(server.errors, []);
    assert.deepEqual(browser.errors, []);
  } finally { await page.close(ctx); }
});

test("Auto-Learn atlas: live questions, evidence, reference isolation, archive, phone and analytics", { skip: BROWSER_SKIP }, async t => {
  const { repo } = await catalog(t, true);
  const page = await openPage({ as: owner, viewport: DESKTOP, plugins: [repo] }, ctx);
  const { server, as: principal, browser } = page;
  const click = (id: string) => browser.click('[data-atlas="' + id + '"]');
  const tool = async (id: string) => {
    await browser.click("[data-learn=back-settings]");
    await click(id);
  };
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
    await browser.click("[data-view=settings]");
    await browser.click("[data-learn=advanced]");
    await click("observations");
    await wait("JuniperFmt");
    await tool("relations");
    await wait("JuniperFmt");
    await browser.wait('document.querySelectorAll("svg [data-predicate]").length >= 1');
    await tool("entities");
    await wait("Orion");
    await tool("pages");
    await click("create");
    await field("title", "Project atlas");
    await field("query", "Orion");
    await click("save");
    await wait("# Project atlas");
    await tool("models");
    await wait("JuniperFmt");
    await tool("documents");
    await click("create");
    await field("title", "Guidelines");
    await field("bank", "Manuals");
    await field("passage", "Special reference for Octopus.");
    await click("save");
    await wait("Guidelines");
    await click("open-document");
    await wait("Special reference");
    await tool("timeline");
    await click("retire");
    await click("restore");
    await browser.wait('document.querySelectorAll("[data-atlas=retire]").length >= 2');
    await browser.size(PHONE);
    await tool("analytics");
    await wait("Recall requests");
    await browser.wait('document.querySelector("[data-learn=app]").scrollWidth <= innerWidth');
    await browser.click("[data-view=myBrain]");
    await browser.wait('document.querySelectorAll("[data-memory]").length === 2');
    assert.deepEqual(browser.errors, []);
    assert.deepEqual(server.errors, []);
  } finally { await page.close(ctx); }
});
