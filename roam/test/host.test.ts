import assert from "node:assert/strict";
import { test } from "node:test";
import { BACKGROUND_CONTEXT as ctx, until } from "@earendil-works/pi-roam/v1";
import { builtInPlugin, owner, testHarness, TEST_MODEL_PROVIDER, testServer, within } from "@earendil-works/pi-roam/v1/testing";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-roam/v1/worker";
import { SessionSettings } from "@earendil-works/pi-roam/v1/worker/harness";
import { MyPreferences } from "@earendil-works/pi-roam/v1/preferences";
import { AgentConversation } from "@earendil-works/pi-roam/v1/sessions";
import type { ConversationView, LiveState } from "@earendil-works/pi-roam/v1/web";
import { PREDICTION_DELAY_MS } from "../../pi/next-prompt/src/suggestion.ts";
import { Mode, Suggestions } from "../next-prompt/contract.ts";
import { AccountLimits } from "../nerd-footer/contract.ts";
import { catalog } from "./catalog.ts";

test("Roam catalog: provider access and opt-in predictions", async testCase => {
  const { repo, plugins: paths } = await catalog(testCase);
  const plugins = [
    ...paths,
    ...["environments", "prompt", "tools", "mentions"].map(builtInPlugin),
  ];
  const t = await testServer({ plugins: [repo, TEST_MODEL_PROVIDER] }, ctx);
  let closed = false;
  try {
    const h = await testHarness(t, { plugins, settings: "agent thing" }, ctx);
    try {
      const principal = await owner(t, ctx);
      h.respond([
        fauxAssistantMessage([fauxToolCall("web_search", { query: "Pi Roam" })], { stopReason: "toolUse" }),
        fauxAssistantMessage([fauxText("No connection.")]),
      ]);
      await h.ask("Search the public web.", ctx);
      assert.match(h.results().at(-1)!.text, /Use of an OpenAI Codex model provider/);
      const settings = (await h.host.registry(SessionSettings, ctx)).value;
      assert.ok(settings?.known);
      const { main: conversation, model } = settings;
      assert.ok(model);
      // Finish the in-process harness before routing to this session's server-managed worker.
      // The test provider still belongs to the session; its default scripted reply is "ok".
      assert.deepEqual(h.errors, []);
      await h.close(ctx);
      closed = true;
      await t.host.root(async scope => {
        const session = h.session;
        const limits = await scope.get(AccountLimits, { session });
        const usage = await limits.read({ provider: model.provider }, scope);
        assert.notEqual(usage.status, "ready");
        assert.deepEqual(usage.meters, []);
        assert.equal(usage.offer, undefined);
        const pref = await scope.get(MyPreferences, { key: Mode.name });
        assert.equal(pref.current.value.value, "off");
        const target = { session, conversation };
        const predictions = await scope.get(Suggestions, target);
        const agent = await scope.get(AgentConversation, target);
        await agent.submit!({ parts: ["Add tests."], whenBusy: "followUp", requestId: "ask" }, scope);
        const view = await until(agent.view!, value => {
          const feed = value as ConversationView | null;
          return !!feed && !(feed.docs["pi.live"] as LiveState)?.run && feed.entries.at(-1)?.kind === "pi.assistant";
        }, within("model answer", scope)) as ConversationView;
        const request = { answer: view.entries.at(-1)!.id, model };
        assert.equal(await predictions.predict(request, scope), null);
        await pref.set({ version: Mode.version, value: "session" }, scope);
        await new Promise(resolve => setTimeout(resolve, PREDICTION_DELAY_MS));
        assert.equal(await predictions.predict(request, scope), "ok");
        assert.equal(await predictions.predict(request, scope), null);
      }, ctx, { principal });

      assert.deepEqual(t.errors, []);
    } finally {
      if (!closed) await h.close(ctx);
    }
  } finally { await t.close(ctx); }
});
