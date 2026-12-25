import assert from "node:assert/strict";
import { test } from "node:test";
import { BACKGROUND_CONTEXT as ctx, sessionOf, until, Workspace } from "@earendil-works/pi-roam/v1";
import { MyPreferences } from "@earendil-works/pi-roam/v1/preferences";
import type { ModelId } from "@earendil-works/pi-roam/v1/providers";
import { makeWorkspace, Things } from "@earendil-works/pi-roam/v1/server";
import { SessionControl, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { owner, testModelProvider, TEST_MODEL_PROVIDER, testServer, within } from "@earendil-works/pi-roam/v1/testing";
import { Generation, Mode, Naming } from "../auto-title/contract.ts";
import { catalog } from "./catalog.ts";

test("a new auto-named session gets a title without a browser or another transcript turn", async t => {
  const { repo } = await catalog(t);
  const server = await testServer({ plugins: [repo, TEST_MODEL_PROVIDER] }, ctx);
  try {
    const principal = await owner(server, ctx);
    const pi = await server.host.root(async c => (await c.get(Things, {})).pi({}, c), ctx);
    const title = "Zoeken in documenten";
    const provider = await testModelProvider(server, { workspace: pi, by: principal, script: [title] }, ctx);
    await server.host.root(async c => {
      const by = { kind: "person", person: principal.person } as const;
      const text = "Hoe zoek ik in mijn documenten?";
      async function start(nameFromFirstMessage: boolean) {
        const { workspace } = await makeWorkspace(await c.get(Things, {}), SessionWorkspace, {
          workspace: pi, name: nameFromFirstMessage ? "Session" : text, by,
          input: { nameFromFirstMessage, model: { provider, model: "faux-1" as ModelId, thinking: "off" }, location: null },
        }, c);
        const place = await c.get(Workspace, { workspace });
        const session = sessionOf(workspace);
        const agent = await c.get(SessionControl, { session });
        await agent.send({ author: { ...by, name: principal.name }, text, requestId: "first" }, c);
        return { agent, place, session };
      }
      const disabled = await start(true);
      await until(disabled.place.info, info => info.name === text, within("ordinary title", c));
      await server.host.root(async person => {
        const pref = await person.get(MyPreferences, { key: Mode.name });
        assert.equal(pref.current.value.value, "off");
        // Even the owner may not invoke either internal method directly.
        await assert.rejects(person.get(Naming, { session: disabled.session }));
        await assert.rejects(person.get(Generation, { session: disabled.session }));
        const end = Date.now() + 5000;
        while ((await disabled.agent.answer({ entries: 10 }, c)).answers.length === 0) {
          assert.ok(Date.now() < end, "first answer timed out");
          await new Promise(resolve => setTimeout(resolve, 20));
        }
        await pref.set({ version: Mode.version, value: "session" }, person);
      }, c, { principal });
      const manual = await start(false);
      const { agent, place } = await start(true);
      await until(place.info, info => info.name === title, within("AI title", c));
      const answer = await agent.answer({ entries: 10 }, c);
      assert.equal(answer.state, "idle");
      assert.equal(answer.answers.length, 1);
      assert.equal((await manual.agent.answer({ entries: 10 }, c)).answers.length, 1);
      assert.equal(manual.place.info.value.name, text);
      assert.equal(disabled.place.info.value.name, text);
    }, ctx);
    assert.deepEqual(server.errors, []);
  } finally {
    await server.close(ctx);
  }
});
