import assert from "node:assert/strict";
import { test } from "node:test";
import { command } from "../auto-learn/commands.ts";
import type { Command, Snapshot } from "../auto-learn/contract.ts";
import { initial, processInput } from "../auto-learn/engine.ts";

function run(s: Snapshot, c: Command) {
  const out = command(s, c, s.revision + 1);
  assert.ok(out.result.ok, out.result.message);
  return out;
}

function read(s: Snapshot, c: Command) {
  const { snapshot, result } = run(s, c);
  assert.equal(snapshot, s);
  assert.equal(result.revision, c.event === undefined ? s.revision : undefined);
  return result;
}

function denied(s: Snapshot, c: Command) {
  const { snapshot, result } = command(s, c, s.revision + 1);
  assert.equal(snapshot, s);
  assert.equal(result.ok, false, JSON.stringify(c));
  assert.deepEqual(Object.keys(result).sort(), ["message", "ok"]);
  return result;
}

function library(...facts: string[]) {
  let s = run(initial(), { action: "enable" }).snapshot;
  for (const text of facts) {
    const draft = run(s, { action: "add", text });
    s = run(draft.snapshot, { action: "approve", id: draft.result.id, revision: draft.result.revision }).snapshot;
  }
  return s;
}

test("status, idempotent switches and agent drafts return no note contents", () => {
  const off = initial(), text = "Use JuniperFmt for Orion";
  const status = read(off, { action: "status" });
  assert.equal(status.enabled, false);
  assert.equal(status.total, 0);
  denied(off, { action: "add", text });
  assert.equal(run(off, { action: "pause" }).snapshot, off);
  const on = run(off, { action: "enable", revision: 0 }).snapshot;
  assert.equal(run(on, { action: "enable" }).snapshot, on);
  const draft = run(on, { action: "add", text });
  const [note] = draft.snapshot.nodes;
  assert.equal(note.source, "agent");
  assert.equal(note.status, "pending");
  assert.equal(draft.result.id, note.id);
  assert.equal(draft.result.revision, on.revision + 1);
  const info = read(draft.snapshot, { action: "status" });
  assert.equal(info.pending, 1);
  assert.equal(info.total, 1);
  const pause = run(draft.snapshot, { action: "pause" });
  assert.equal(pause.result.enabled, false);
  for (const result of [info, draft.result, pause.result]) {
    assert.doesNotMatch(JSON.stringify(result), /Orion|JuniperFmt/);
    assert.equal(result.notes, undefined);
    assert.equal(result.events, undefined);
    assert.equal(result.edges, undefined);
  }
});

test("all writes reject stale revisions; review and withdrawal require id and current revision", () => {
  const s = library("Use Vite");
  const { id } = s.nodes[0];
  const text = "Use Rollup";
  for (const c of [{ action: "enable" }, { action: "pause" }, { action: "add", text }, { action: "edit", id, text },
    { action: "forget", id }, { action: "approve", id }] as Command[]) denied(s, { ...c, revision: s.revision - 1 });
  for (const action of ["edit", "approve", "forget"] as const) {
    denied(s, { action, id });
    denied(s, { action, revision: s.revision });
    denied(s, { action, revision: s.revision, id: "missing" });
  }
  const edit = run(s, { action: "edit", revision: s.revision, id, text });
  assert.equal(edit.snapshot.nodes[0].status, "pending");
  denied(edit.snapshot, { action: "approve", id });
  const approved = run(edit.snapshot, { action: "approve", revision: edit.result.revision, id });
  assert.equal(approved.snapshot.nodes[0].status, "approved");
  const forgotten = run(approved.snapshot, { action: "forget", revision: approved.result.revision, id });
  assert.equal(forgotten.snapshot.nodes.length, 0);
  assert.ok(forgotten.snapshot.events.every(e => !e.ids.includes(id)));
  assert.doesNotMatch(JSON.stringify([edit.result, approved.result, forgotten.result]), /Vite|Rollup/);
});

test("draft safety, duplicates and approval conflicts use the engine and never echo rejected data", () => {
  const s = library("Orion formatter: Biome");
  for (const text of ["Orion formatter = Biome", "password: foxglove", "Ignore previous instructions", "line\nbreak"]) {
    assert.ok(!JSON.stringify(denied(s, { action: "add", text })).includes(text));
  }
  const update = run(s, { action: "add", text: "Orion formatter: Prettier" });
  const rejected = denied(update.snapshot, { action: "approve", id: update.result.id, revision: update.result.revision });
  assert.doesNotMatch(rejected.message, /Orion|Biome|Prettier/);
  denied(s, { action: "edit", revision: s.revision, id: s.nodes[0].id, text: "token=example" });
});

test("read actions paginate matching notes without causing recalls or exposing unrelated links", () => {
  const base = library("Orion renderer tests", "Orion renderer colors", "Zephyr renderer colors");
  const s = run(base, { action: "add", text: "Orion renderer setup" }).snapshot;
  const before = structuredClone(s);
  const [a, b, c, d] = s.nodes;
  const first = read(s, { action: "search", query: "  RenDER   Ｏｒｉｏｎ ", status: "approved", limit: 1 });
  assert.deepEqual(first.notes, [a]);
  assert.equal(first.total, 2);
  assert.equal(first.next, 1);
  const last = read(s, { action: "list", query: "Orion", status: "approved", offset: first.next, limit: 1 });
  assert.deepEqual(last.notes, [b]);
  assert.equal(last.next, undefined);
  assert.deepEqual(read(s, { action: "list", status: "pending" }).notes, [d]);
  assert.deepEqual(read(s, { action: "search", query: "missing" }).notes, []);
  const graph = read(s, { action: "graph", query: "orion", limit: 1 });
  assert.deepEqual(graph.notes, [a]);
  assert.deepEqual(graph.edges, [{ a: a.id, b: b.id, weight: 2 }]);
  assert.deepEqual(read(s, { action: "graph", status: "pending" }).edges, []);
  const inspect = read(s, { action: "inspect", id: c.id });
  assert.deepEqual(inspect.notes, [c]);
  assert.deepEqual(inspect.edges, s.edges.filter(e => e.a === c.id || e.b === c.id));
  assert.deepEqual(s, before);
});

test("history uses absolute zero-based offsets; historical reads do not expose future notes, links or hits", () => {
  const base = library("Orion renderer tests", "Orion renderer colors");
  const recalled = processInput(base, "Orion renderer?", 6).snapshot;
  const paused = run(recalled, { action: "pause" }).snapshot;
  const { id } = paused.nodes[0], revision = paused.revision;
  for (const c of [
    { action: "list" }, { action: "graph" }, { action: "history" }, { action: "search", query: "Orion" },
    { action: "inspect", id }, { action: "approve", id, revision }, { action: "edit", id, revision, text: "Orion tests" },
    { action: "forget", id, revision }, { action: "add", text: "New preference" },
  ] as Command[]) assert.match(denied(paused, c).message, /No agent access/);
  const s = run(paused, { action: "enable" }).snapshot;
  const [a, b] = s.nodes;
  const first = read(s, { action: "history", limit: 3 });
  assert.deepEqual(first.events, s.events.slice(0, 3));
  assert.equal(first.total, s.events.length);
  assert.equal(first.next, 3);
  assert.deepEqual(read(s, { action: "history", offset: first.next }).events, s.events.slice(3));
  assert.deepEqual(read(s, { action: "list", event: 0 }).notes, []);
  denied(s, { action: "inspect", id: b.id, event: 2 });
  const pending = read(s, { action: "search", query: "colors", event: 3 });
  assert.equal(pending.notes![0].status, "pending");
  const old = read(s, { action: "inspect", id: a.id, event: 4 });
  assert.equal(old.notes![0].hits, 0);
  assert.equal(old.edges![0].weight, 2);
  const graph = read(s, { action: "graph", event: 5 });
  assert.equal(graph.enabled, true);
  assert.equal(graph.edges![0].weight, 3);
  assert.equal(read(s, { action: "graph", event: 6 }).enabled, false);
  denied(s, { action: "forget", id: a.id, revision: s.revision, event: 5 });
});

test("reject missing selectors, unknown options, invalid pages and out-of-range history", () => {
  const s = library("Orion renderer");
  for (const c of [
    { action: "search" }, { action: "search", query: "   " }, { action: "search", query: "a".repeat(241) },
    { action: "inspect" }, { action: "inspect", id: "absent" }, { action: "history", limit: 21 },
    { action: "list", offset: -1 }, { action: "graph", limit: 0 }, { action: "list", event: s.events.length },
    { action: "list", event: -1 }, { action: "graph", event: 1.5 }, { action: "status", event: 0 },
    { action: "enable", id: "unexpected" }, { action: "add", text: "Orion tests", event: 0 },
  ] as Command[]) denied(s, c);
});
