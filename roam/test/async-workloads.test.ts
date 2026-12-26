import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { BACKGROUND_CONTEXT as ctx, until } from "@earendil-works/pi-roam/v1";
import { type MachineId, ThisDevice } from "@earendil-works/pi-roam/v1/environments";
import { INPUT_ENTRY, type Location } from "@earendil-works/pi-roam/v1/harness";
import { OneThing } from "@earendil-works/pi-roam/v1/server";
import { fauxAssistantMessage as reply, fauxToolCall } from "@earendil-works/pi-roam/v1/worker";
import { builtInPlugin, testHarness, testServer, TEST_MODEL_PROVIDER, within } from "@earendil-works/pi-roam/v1/testing";
import { catalog } from "./catalog.ts";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

test("background shell jobs stay in the worker: list, show output, cancel, wake and restart", async testCase => {
  const { repo } = await catalog(testCase);
  const server = await testServer({ plugins: [repo, TEST_MODEL_PROVIDER] }, ctx);
  const dir = await realpath(await mkdtemp(join(tmpdir(), "async-workloads-")));
  try {
    const device = await server.host.root(async c => {
      const one = await c.get(OneThing, { kind: ThisDevice.name });
      return (await until(one.thing, (thing) => thing !== "", within("This device", c))) as MachineId;
    }, ctx);
    const h = await testHarness(server, {
      plugins: [join(repo, "roam/async-workloads"), join(repo, "roam/todos"), builtInPlugin("environments"), builtInPlugin("tools")],
      settings: "agent thing",
      location: { machine: device, folder: dir } as Location,
    }, ctx);
    try {
      const call = async (args: Record<string, unknown>) => {
        h.respond([reply([fauxToolCall("async_workload", args as never)], { stopReason: "toolUse" }), reply("Done.")]);
        assert.equal((await h.ask("Async workload test", ctx)).status, "done");
        return h.results().at(-1)!;
      };

      const finished = async (id: string) => {
        const deadline = Date.now() + 5000;
        for (;;) {
          const result = await call({ action: "show", id });
          assert.equal(result.isError, false, result.text);
          if (!/^[a-f0-9]{10} +(?:queued|running) /.test(result.text)) return result;
          assert.ok(Date.now() < deadline, result.text);
          await sleep(50);
        }
      };
      for (const tool of ["async_workload", "codemode", "ask_user_question", "missing"]) {
        const denied = await call({ action: "tool", tool });
        assert.equal(denied.isError, true, denied.text);
        assert.match(denied.text, /direct tool/);
      }
      for (const args of [null, [], "invalid"]) {
        const denied = await call({ action: "tool", tool: "todo", args });
        assert.equal(denied.isError, true, denied.text);
      }
      assert.match((await call({ action: "list" })).text, /No matching/);

      // Start, then read the captured output by its id.
      const started = await call({
        action: "shell",
        command: "printf 'hello'; sleep 0.15; printf ' world'",
        name: "greeting",
      });
      assert.equal(started.isError, false, started.text);
      const id = /^([a-f0-9]{10})\s/m.exec(started.text)?.[1];
      assert.ok(id, started.text);
      const shown = await finished(id);
      assert.equal(shown.isError, false, shown.text);
      assert.match(shown.text, /done/);
      assert.match(shown.text, /hello world/);
      const listed = await call({ action: "list", name: "greet" });
      assert.match(listed.text, new RegExp(id!));
      assert.match(listed.text, /done/);

      // Cancel a queued or running job by its unique name.
      const sleeper = await call({ action: "shell", command: "sleep 5", name: "sleeper" });
      assert.equal(sleeper.isError, false, sleeper.text);
      const cancel = await call({ action: "cancel", name: "sleeper" });
      assert.equal(cancel.isError, false, cancel.text);
      assert.match(cancel.text, /Cancellation requested|Cancelled/);
      const cancelDeadline = Date.now() + 3000;
      let afterCancel = await call({ action: "list", name: "sleeper" });
      while (/queued|running/.test(afterCancel.text) && Date.now() < cancelDeadline) {
        await sleep(100);
        afterCancel = await call({ action: "list", name: "sleeper" });
      }
      assert.match(afterCancel.text, /cancelled/);

      // A tool workload runs an active direct tool with exact arguments through Durable's ToolTask.
      const toolStarted = await call({
        action: "tool", tool: "todo", name: "checklist-tool",
        args: { items: [{ text: "from async tool", status: "in_progress" }] },
      });
      assert.equal(toolStarted.isError, false, toolStarted.text);
      const toolId = /^([a-f0-9]{10})\s/m.exec(toolStarted.text)?.[1];
      assert.ok(toolId, toolStarted.text);
      const toolShown = await finished(toolId);
      assert.equal(toolShown.isError, false, toolShown.text);
      assert.match(toolShown.text, /done/);
      assert.match(toolShown.text, /from async tool/);

      // An agent workload runs a hidden conversation on the current model and tools.
      h.respond([
        reply([fauxToolCall("async_workload", { action: "agent", task: "Reply with: agent answer", name: "agent-job" })], { stopReason: "toolUse" }),
        reply("agent answer"),
        reply("agent answer"),
      ]);
      assert.equal((await h.ask("Let an agent check", ctx)).status, "done");
      const agentStarted = h.results().at(-1)!;
      assert.equal(agentStarted.isError, false, agentStarted.text);
      const agentId = /^([a-f0-9]{10})\s/m.exec(agentStarted.text)?.[1];
      assert.ok(agentId, agentStarted.text);
      const agentShown = await finished(agentId);
      assert.equal(agentShown.isError, false, agentShown.text);
      assert.match(agentShown.text, /done/);
      assert.match(agentShown.text, /agent answer/);

      // Never pass off an earlier tool round as the final answer when the closing turn is empty.
      const closing = Promise.withResolvers<void>();
      const respond = ({ messages }: { messages: { role: string; toolName?: string }[] }) => {
        const last = messages.at(-1);
        if (last?.toolName === "async_workload") return reply("Started.");
        if (last?.toolName === "todo") {
          closing.resolve();
          return reply("   ");
        }
        return reply([{ type: "text", text: "Partial progress" }, fauxToolCall("todo", {})], { stopReason: "toolUse" });
      };
      h.respond([
        reply([fauxToolCall("async_workload", { action: "agent", task: "Check the list", name: "empty-answer" })], { stopReason: "toolUse" }),
        respond, respond, respond,
      ]);
      assert.equal((await h.ask("Check closing turn", ctx)).status, "done");
      const empty = h.results().at(-1)!;
      assert.equal(empty.isError, false, empty.text);
      await closing.promise;
      const result = await finished(empty.text.slice(0, 10));
      assert.match(result.text, /failed/);
      assert.doesNotMatch(result.text, /Partial progress/);

      // Wake asks the conversation to continue when the job finishes.
      h.respond([
        reply([fauxToolCall("async_workload", { action: "shell", command: "sleep 0.15; printf 'woke'", name: "waker", wake: true })], { stopReason: "toolUse" }),
        reply("Started."),
        reply("Reported."),
      ]);
      assert.equal((await h.ask("Wake me when ready", ctx)).status, "done");
      const open = await h.harness(ctx);
      const root = await open.durable.root(ctx);
      let woke = false;
      for (let n = 0; n < 100 && !woke; n++) {
        await sleep(50);
        const entries = (await root.entries({ order: "descending" }, 100, undefined, ctx)).items;
        woke = entries.some(entry => entry.kind === INPUT_ENTRY &&
          (entry.data as { author?: { kind?: string; plugin?: string } })?.author?.kind === "plugin" &&
          (entry.data as { author?: { plugin?: string } }).author?.plugin === "skeltavik.asyncworkloads");
      }
      assert.equal(woke, true);
      assert.equal(h.results().at(-1)?.isError, false);

      // A detached shell job survives a worker restart and finishes while the new worker reattaches.
      const long = await call({ action: "shell", command: "sleep 0.4; printf survived", name: "surviving" });
      assert.equal(long.isError, false, long.text);
      const restartId = /^([a-f0-9]{10})\s/m.exec(long.text)?.[1];
      assert.ok(restartId, long.text);
      await h.restart(ctx);
      const survived = await finished(restartId);
      assert.equal(survived.isError, false, survived.text);
      assert.match(survived.text, /done/);
      assert.match(survived.text, /survived/);

      assert.deepEqual(h.errors, []);
    } finally {
      await h.close(ctx);
    }
  } finally {
    await server.close(ctx);
    await rm(dir, { recursive: true, force: true });
  }
});
