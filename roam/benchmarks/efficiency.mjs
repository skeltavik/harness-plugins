// Scripted requests to the SDK's faux model. Never use a real session.
// Keep both strong and naive baselines: a short purpose-built script may win.
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { BACKGROUND_CONTEXT as ctx, until } from "@earendil-works/pi-roam/v1";
import { ThisDevice } from "@earendil-works/pi-roam/v1/environments";
import { OneThing } from "@earendil-works/pi-roam/v1/server";
import {
  builtInPlugin, testHarness, TEST_MODEL_PROVIDER, testServer, within,
} from "@earendil-works/pi-roam/v1/testing";
import { fauxAssistantMessage as reply, fauxToolCall } from "@earendil-works/pi-roam/v1/worker";
import { catalog } from "../test/catalog.ts";

let finish;
const { repo, plugins } = await catalog({ after: f => { finish = f; } });
const samples = process.argv.includes("--full") ? 20 : 2;
const rows = {};
const text = m => m.content.map(p => p.type === "text" ? p.text : "").join("");
const size = blocks => blocks.reduce((n, item) => n + Buffer.byteLength(item), 0);
const run = async (server, location, task, enabled, steps, verify, warm) => {
  const name = task + (enabled ? "+efficiency" : "");
  const selected = plugins.filter(path => enabled || !path.endsWith("/efficiency"));
  const h = await testHarness(server, {
    plugins: [...selected, ...["environments", "prompt", "tools", "mentions"].map(builtInPlugin)],
    settings: "agent thing", location,
  }, ctx);
  try {
    let calls = 0, latest = [], results = [];
    const capture = answer => ({ messages }) => {
      latest = messages.filter(m => m.role === "toolResult").map(text);
      results.push(...latest);
      calls++;
      return answer;
    };
    h.respond([...steps.map(step => capture(reply(step, { stopReason: "toolUse" }))), capture(reply("Done."))]);
    const start = performance.now();
    const status = (await h.ask("Locate the RELEASE_TAG values.", ctx)).status;
    const ms = performance.now() - start;
    assert.equal(status, "done");
    assert.equal(calls, steps.length + 1);
    assert.deepEqual(h.errors, []);
    assert(!h.results().some(r => r.isError), name);
    verify(latest);
    if (warm) return;
    const row = rows[name] ??= { ms: [], calls, lastBytes: size(latest), cumulativeBytes: size(results),
      indexBytes: Buffer.byteLength(h.sections().get("codemode")), ...(process.argv.includes("--text")
        ? { last: latest, cumulative: results, index: h.sections().get("codemode") } : {}) };
    assert.equal(row.calls, calls);
    row.ms.push(ms);
  } finally { await h.close(ctx); }
};

try {
  const server = await testServer({ plugins: [repo, TEST_MODEL_PROVIDER] }, ctx);
  try {
    const machine = await server.host.root(async scope => {
      const one = await scope.get(OneThing, { kind: ThisDevice.name });
      return until(one.thing, id => id !== "", within("This device", scope));
    }, ctx);
    const folder = join(server.home, "files");
    await mkdir(folder);
    const files = [];
    const expected = [];
    for (let i = 0; i < 4; i++) {
      const path = join(folder, "module-" + i + ".ts");
      const lines = Array.from({ length: 240 }, (_, n) => `export const field${n} = "detail ${i}.${n}";`);
      const marker = `export const RELEASE_TAG = "build-${801 + i}";`;
      lines[42 + i * 36] = marker;
      await writeFile(path, lines.join("\n"));
      files.push({ path });
      expected.push("build-" + (801 + i));
    }
    const show = output => {
      const actual = output.join("\n").match(/build-\d+/g);
      assert.deepEqual(actual, expected);
    };
    const read = file => fauxToolCall("read", file);
    const script = code => [fauxToolCall("codemode", { code })];
    const args = JSON.stringify({ files, find: "RELEASE_TAG" });
    const batch = script("return await tools.bram__efficiency__tools__scan(" + args + ")");
    const custom = script("return await Promise.all(" + JSON.stringify(files) +
      ".map(async f => (await tools.read(f)).split('\\n').filter(line => line.includes('RELEASE_TAG'))))");
    const cases = [
      ["serial", false, files.map(file => [read(file)]), show],
      ["parallel", false, [files.map(read)], show],
      ["filtered", false, [custom], show],
      ["filtered", true, [custom], show],
      ["scan", true, [batch], show],
      ["discover+scan", true, [script('return await api("bram__efficiency__tools__scan")'), batch], show],
      ...[false, true].flatMap(enabled => [
        ["distinct", enabled, [files.slice(0, 2).map(read), files.slice(2).map(read)], show],
        ["overlap", enabled, [
          [fauxToolCall("read", { ...files[0], offset: 1, limit: 150 })],
          [fauxToolCall("read", { ...files[0], offset: 66 })],
        ], out => {
          assert.equal(out.length, 2);
          assert(out[0].includes(expected[0]) && out[1].includes("field239"));
          assert.equal(out[1].includes("Identical read lines"), enabled);
        }],
        ["repeat", enabled, files.map(() => [read(files[0])]), out => {
          assert.equal(out.length, 4);
          assert.equal(out.filter(s => s.includes(expected[0])).length, enabled ? 1 : 4);
          assert.equal(out.filter(s => s.includes("Identical read output")).length, enabled ? 3 : 0);
        }],
      ]),
    ];
    for (let i = -1; i < samples; i++) {
      for (const [task, enabled, steps, check] of i % 2 ? cases.toReversed() : cases)
        await run(server, { machine, folder }, task, enabled, steps, check, i < 0);
    }
    assert.deepEqual(server.errors, []);
  } finally { await server.close(ctx); }
} finally { await finish(); }
for (const row of Object.values(rows)) {
  const ms = row.ms.sort((a,b) => a - b);
  row.medMs = (ms[(samples >> 1) - 1] + ms[samples >> 1]) / 2;
  row.p95Ms = ms[Math.ceil(samples * .95) - 1];
  delete row.ms;
}
console.log(JSON.stringify({ node: process.version, samples, rows }, null, 2));
