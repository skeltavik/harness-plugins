import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { BACKGROUND_CONTEXT as ctx, type FolderPath, until } from "@earendil-works/pi-roam/v1";
import { type MachineId, ThisDevice } from "@earendil-works/pi-roam/v1/environments";
import { OneThing } from "@earendil-works/pi-roam/v1/server";
import {
  builtInPlugin, owner, testHarness, TEST_MODEL_PROVIDER, testServer, within,
} from "@earendil-works/pi-roam/v1/testing";
import { CodingToolsKind } from "@earendil-works/pi-roam/v1/tools";
import { fauxAssistantMessage as reply, fauxToolCall } from "@earendil-works/pi-roam/v1/worker";
import { type HeldThing, HeldThings } from "@earendil-works/pi-roam/v1/worker/harness";
import { Tools } from "../efficiency/contract.ts";
import { catalog } from "./catalog.ts";

test("Efficiency: request-only folding, nested scan, restart and live switches in the complete catalog", async t => {
  const { repo, plugins: paths } = await catalog(t);
  const plugins = [...paths, ...["environments", "prompt", "tools", "mentions"].map(builtInPlugin)];
  const server = await testServer({ plugins: [repo, TEST_MODEL_PROVIDER] }, ctx);
  try {
    const machine = await server.host.root(async scope => {
      const one = await scope.get(OneThing, { kind: ThisDevice.name });
      return await until(one.thing, id => id !== "", within("This device", scope)) as MachineId;
    }, ctx);
    const folder = join(server.home, "efficiency") as FolderPath;
    await mkdir(folder);
    const path = join(folder, "sample.txt");
    const body = "start\n" + "unchanged detail\n".repeat(340) + "marker 42\nend";
    await writeFile(path, body);
    const h = await testHarness(server, { plugins, settings: "agent thing", location: { machine, folder } }, ctx);
    try {
      const ask = async (name: string, args: Record<string, string>, times = 1) => {
        h.respond([...Array.from({ length: times }, () =>
          reply([fauxToolCall(name, args)], { stopReason: "toolUse" })), reply("Done.")]);
        assert.equal((await h.ask("Inspect.", ctx)).status, "done");
        return h.results().slice(-times);
      };
      const [first, second] = await ask("read", { path }, 2);
      assert.equal(first!.text, body);
      assert.match(second!.text, /Identical read output/);
      const agent = await (await (await h.harness(ctx)).durable.root(ctx)).agent(ctx);
      const name = "bram__efficiency__tools__scan";
      assert(!agent.tools.some(x => x.name === name));
      assert(agent.callable.some(x => x.name === name));
      assert.match(h.sections().get("codemode")!, /bram__efficiency__tools/);
      const inspect = { code: "return await tools.read(" + JSON.stringify({ path }) + ")" };
      const [one, two] = await ask("codemode", inspect, 2);
      assert(one!.text.includes("marker 42"));
      assert.match(two!.text, /Identical codemode output/);
      // A new input restores the first occurrence; the older results are still projected.
      assert.equal((await ask("read", { path }))[0]!.text, body);
      const root = await (await h.harness(ctx)).durable.root(ctx);
      const saved = (await root.entries({}, 100, undefined, ctx)).items
        .flatMap(row => row.model ?? []).filter(m => m.role === "toolResult" && m.toolName === "read");
      assert.equal(saved.length, 3);
      assert(saved.every(m => Array.isArray(m.content) && m.content[0]?.type === "text" && m.content[0].text === body));

      const scan = { code: "return await tools." + name + "(" + JSON.stringify({
        files: [{ path }, { path: path + ".missing" }, { path, offset: 342, limit: 1 }], find: "marker",
      }) + ")" };
      const result = (await ask("codemode", scan))[0]!;
      assert(!result.isError, result.text);
      assert.match(result.text, /342: marker 42/);
      assert.match(result.text, /"status":\s*"error"/);
      assert.match(result.text, /"notes":\s*\[\s*"info:/);
      assert(!result.text.includes("start"));
      // Compact mid-history. A stored result is always complete, even when
      // its original request referred to a result on the other side of a cut.
      const { durable } = await h.harness(ctx);
      await root.configure({ compaction: { keepRecentTokens: 1 } }, ctx);
      h.respond([reply("A short summary.")]);
      const task = await root.compact(undefined, ctx);
      const { outcome } = (await durable.waitForTask(task, ctx)).state;
      assert(outcome.status === "completed" && (outcome.result.entryId || outcome.result.submissionId));
      await durable.waitForIdle(ctx);
      await h.restart(ctx);
      const after = await ask("read", { path }, 2);
      assert.equal(after[0]!.text, body);
      assert.match(after[1]!.text, /Identical read output/);

      const principal = await owner(server, ctx);
      const holding = (await h.host.registry(HeldThings, ctx)).value!;
      const held = holding.things.get(Tools.name)!.at(-1) as unknown as HeldThing<typeof Tools>;
      const coding = holding.things.get(CodingToolsKind.name)!.at(-1) as unknown as HeldThing<typeof CodingToolsKind>;
      async function change(tool: "scan" | "fold", on: boolean) {
        await server.host.root(async scope => {
          const ref = await scope.get(Tools.contract, { workspace: h.workspace, thing: held.thing });
          await ref.switchTool!({ tool, on }, scope);
        }, ctx, { principal });
        await until(held.ref.disabled!, off => off.includes(tool) !== on, within("efficiency", ctx));
      }
      await change("fold", false);
      assert.equal((await ask("read", { path }, 2))[1]!.text, body);
      await change("scan", false);
      assert.equal((await ask("codemode", scan))[0]!.isError, true);
      await change("scan", true);
      assert.match((await ask("codemode", scan))[0]!.text, /342: marker 42/);
      await server.host.root(async scope => {
        const ref = await scope.get(CodingToolsKind.contract, { workspace: h.workspace, thing: coding.thing });
        await ref.switchTool!({ tool: "read", on: false }, scope);
      }, ctx, { principal });
      await until(coding.ref.disabled!, off => off.includes("read"), within("read", ctx));
      const denied = (await ask("codemode", scan))[0]!;
      assert(denied.isError);
      assert(!denied.text.includes("marker 42"));
      assert.deepEqual(h.errors, []);
      assert.deepEqual(server.errors, []);
    } finally { await h.close(ctx); }
  } finally { await server.close(ctx); }
});
