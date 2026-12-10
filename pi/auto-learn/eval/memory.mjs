import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { fixtureHost } from "./fixture-host.mjs";

// Project jargon is deliberately absent from the useful fact. An unrelated reviewed
// fact shares the jargon, so ordinary text retrieval can return a plausible distractor.
export async function memoryTrial() {
  const dir = mkdtempSync(join(tmpdir(), "autolearn-memory-"));
  const host = fixtureHost(dir), project = host.context("example"), other = host.context("neighbor");
  const store = host.openStore();
  const fact = "Route the nightly export through queue seven.";
  const distractor = "Copper dispatch and violet staging appear in the catalog glossary.";
  const positive = "copper midnight rail dispatch";
  const negative = "violet staging chart review";
  const observe = query => project.prepare(query)["auto-learn-facts"] ?? "";
  const queries = [
    [positive + " release", fact], ["rail copper dispatch midnight rotation", fact],
    [negative + " release", ""], ["chart staging violet review rotation", ""],
    ["catalog glossary", distractor], ["unrelated weather forecast", ""],
  ];
  const score = () => queries.filter(([query, expected]) => {
    const observed = observe(query);
    return expected ? observed.endsWith("- " + expected) : !observed;
  }).length;
  try {
    project.start();
    await project.command("on");
    store.addFact({ scope: project.scope, content: fact, source: "fixture:reviewed" });
    store.addFact({ scope: project.scope, content: distractor, source: "fixture:reviewed" });
    const baseline = score();
    await project.command("memory observe on");
    for (const suffix of ["alpha", "beta", "gamma"]) {
      const question=positive+" "+suffix+"?";
      project.input(question);
      project.answered(question,"Use the catalog.");
      project.input("Nee, "+fact);
      await project.command("memory teach none " + negative + " " + suffix);
    }
    const learned = score();
    const model = store.get("recall-model:" + project.scope, null);
    const recalled = await project.invoke("recall_facts", { query: positive + " release" });
    const isolated = !other.prepare(positive + " release")["auto-learn-facts"];
    // Introduce a conflicting judgment after deployment. No test query is a training input.
    await project.command("memory teach none " + positive + " delta");
    const withdrawn = !observe(positive + " release").includes(fact);
    await project.command("memory reset");
    return { trials: queries.length, baseline, learned, model, isolated, withdrawn,
      restored: score() === baseline, toolFacts: JSON.parse(recalled.content[0].text) };
  } finally {
    project.stop();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  console.log(JSON.stringify(await memoryTrial(), null, 2));
}
