import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { BACKGROUND_CONTEXT as ctx, type FolderPath, until } from "@earendil-works/pi-roam/v1";
import { ThisDevice, type MachineId } from "@earendil-works/pi-roam/v1/environments";
import { OneThing } from "@earendil-works/pi-roam/v1/server";
import {
  builtInPlugin, owner, testHarness, TEST_MODEL_PROVIDER, testServer, within,
} from "@earendil-works/pi-roam/v1/testing";
import { CodingToolsKind } from "@earendil-works/pi-roam/v1/tools";
import { fauxAssistantMessage as reply, fauxToolCall } from "@earendil-works/pi-roam/v1/worker";
import { HeldThings, type HeldThing } from "@earendil-works/pi-roam/v1/worker/harness";
import { Pictures } from "../inline-screenshots/worker.ts";
import { catalog } from "./catalog.ts";

const pixel = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

test("show_screenshot persists only shared images and respects read access", async t => {
  const { repo } = await catalog(t);
  const server = await testServer({ plugins: [repo, TEST_MODEL_PROVIDER] }, ctx);
  try {
    const machine = await server.host.root(async c => {
      const one = await c.get(OneThing, { kind: ThisDevice.name });
      return await until(one.thing, id => id !== "", within("This device", c)) as MachineId;
    }, ctx);
    const folder = server.home as FolderPath;
    const plugins = [join(repo, "roam/inline-screenshots"), builtInPlugin("tools"), builtInPlugin("environments")];
    const h = await testHarness(server, { plugins, settings: "agent thing", location: { machine, folder } }, ctx);
    try {
      const path = join(folder, "shot.png");
      await writeFile(path, Buffer.from(pixel, "base64"));
      const show = async (path: string) => {
        h.respond([reply([fauxToolCall("show_screenshot", { path, caption: "Preview" })],
          { stopReason: "toolUse" }), reply("Done.")]);
        assert.equal((await h.ask("Show a screenshot", ctx)).status, "done");
        return h.results().at(-1)!;
      };
      const result = await show(path);
      assert.equal(result.isError, false, result.text);
      const { screenshot } = JSON.parse(result.text);
      assert.ok(Number.isSafeInteger(screenshot));
      assert.deepEqual(JSON.parse(result.text), { screenshot });
      await writeFile(path, "plain text, not an image");
      await h.restart(ctx);
      const open = await h.harness(ctx);
      const saved = await open.durable.snapshot(Pictures, String(screenshot), ctx);
      assert.equal(saved?.caption, "Preview");
      assert.equal(saved?.mimeType, "image/png");
      assert.equal(saved?.data, pixel);
      for (const invalid of [path, "missing.png", "https://example.org/shot.png", "data:image/png;base64," + pixel]) {
        const failed = await show(invalid);
        assert.equal(failed.isError, true);
        assert.doesNotMatch(failed.text, /plain text/);
      }
      const holding = (await h.host.registry(HeldThings, ctx)).value!;
      const coding = holding.things.get(CodingToolsKind.name)!.at(-1) as unknown as HeldThing<typeof CodingToolsKind>;
      await server.host.root(async scope => {
        const ref = await scope.get(CodingToolsKind.contract, { workspace: h.workspace, thing: coding.thing });
        await ref.switchTool!({ tool: "read", on: false }, scope);
      }, ctx, { principal: await owner(server, ctx) });
      await until(coding.ref.disabled!, off => off.includes("read"), within("read switch", ctx));
      await writeFile(path, Buffer.from(pixel, "base64"));
      assert.equal((await show(path)).isError, true);
      assert.deepEqual(h.errors, []);
    } finally { await h.close(ctx); }
  } finally { await server.close(ctx); }
});
