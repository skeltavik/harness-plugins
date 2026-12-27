import assert from "node:assert/strict";
import { test } from "node:test";
import { Index, tokens } from "../auto-learn/retrieval.ts";
import { designFollowUp, priority } from "../auto-learn/priority.ts";
import { requestFacts } from "../auto-learn/worker.ts";

const opts = { automatic: true, limit: 3, now: 100, budget: 240 };
const ui = "I prefer Elanor components across all Pi Roam plugins.";
const row = (text: string, id: number) => ({ text, id: String(id), updated: 20 });

test("two signals, including Dutch UI terms, retrieve verified design preferences without naming the library", () => {
  const index = new Index([ui, "Possible preference: Elanor", "Pi Roam plugins use Elanor.",
    "Auto Learn sync", "Auto Learn docs", "Auto Learn persistence", "Auto Learn inference"].map(row));
  for (const query of ["Mooiere visualisaties voor auto learn?", "Build a dashboard for Pi Roam", "Autolearn widget"]) {
    const hits = index.rank(query, opts);
    assert.ok(hits.some(h => h.id === "0" && h.via.includes("design-context")), query);
    assert.ok(hits.length <= 3);
  }
  for (const query of ["Build an unrelated demo website", "Auto-Learn storage timeout", "yesterday Auto-Learn widget"]) {
    assert.ok(!index.rank(query, { ...opts, now: 3 * 86400000 }).some(h => h.id === "0"), query);
  }
  assert.equal(priority("Voor alle Pi Roam plugins wil ik Elanor en het actieve thema.").conventionForUI, true);
  assert.equal(designFollowUp("ja"), false);
  assert.equal(designFollowUp("deze andere demo"), false);
  assert.equal(designFollowUp("maak die conceptdemo"), true);
  assert.equal(index.rank("Auto-Learn demo", { ...opts, budget: 5 }).length, 0);
});

test("correction and decision outrank weak collisions; a tie only discards ambiguous slots", () => {
  const items = ["Orion invoice colors", "Orion invoice shades", "Orion invoice fields", "Orion invoice boxes"].map(row);
  const index = new Index([{ ...row("Orion invoice format", 4), source: "correction" }, ...items]);
  assert.deepEqual(index.rank("Orion invoice", opts).map(h => h.id), ["4"]);
  assert.deepEqual(new Index(items).rank("Orion invoice", opts), []);
  const decisions = new Index([row("I chose Orion invoice templates", 5), ...items]);
  assert.equal(decisions.rank("Orion invoice", opts)[0].via.includes("decision"), true);
  assert.equal(index.rank("Orion", opts).length, 0);
});

test("request-wide selection deduplicates anchor, counts UTF-8 bytes and reserves a Thoughts slot", () => {
  const rows = [{ always: ui, facts: [ui, "other"], drafted: false }, { always: ui, facts: ["latest", "more"], drafted: false }];
  assert.deepEqual(requestFacts(rows, true), [ui, "latest"]);
  assert.deepEqual(requestFacts(rows, false), [ui, "latest", "more"]);
  assert.deepEqual(requestFacts([{ always: ui, facts: [], drafted: false }, { facts: [], drafted: false }], false), []);
  const result = requestFacts([{ always: ui, facts: ["文".repeat(220), ui, "ok"], drafted: false }], false);
  assert.deepEqual(result, [ui, "ok"]);
  assert.ok(result.reduce((n, text) => n + tokens(text), 0) <= 240);
});
