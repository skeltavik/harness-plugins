import { realpathSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { fixtureHost } from "./fixture-host.mjs";

const tasks = [
  { project: "atlas", key: "Atlas runtime profile", fallback: "standard", expected: "edge", approved: "edge" },
  { project: "atlas", key: "Orion archive format", fallback: "zip", expected: "tar", approved: "tar" },
  { project: "atlas", key: "Vega build target", fallback: "amd64", expected: "arm64", approved: "arm64" },
  { project: "other", key: "Atlas runtime profile", fallback: "standard", expected: "standard" },
  { project: "atlas", key: "Rigel cache location", fallback: "local", expected: "local", approved: "shared", expired: true },
  { project: "atlas", key: "Nova output format", fallback: "text", expected: "text" },
];
const evidence = [
  { text: "= durable project rule: IO jobs use the batch queue.", expected: "IO jobs use the batch queue." },
  { text: "= only for this run, use the batch queue." },
  { text: "Which queue did this job use?" },
  { text: "This issue quotes a note: durable project rule: Switch queues." },
  { text: "= durable project rule: Atlas fixtures run on Tuesdays.", expected: "Atlas fixtures run on Tuesdays." },
];

function answer(task, observations) {
  const prefix = "- " + task.key + ": ";
  const matching = observations.split("\n").filter(line => line.startsWith(prefix));
  return matching.length === 1 ? matching[0].slice(prefix.length) : task.fallback;
}

function scoreTasks(tasks, projects, retrieve) {
  let success = 0, corrections = 0, repeatedCorrections = 0;
  for (const task of tasks) {
    let corrected = false;
    for (let attempt = 0; attempt < 2; attempt++) {
      const sections = projects[task.project].prepare("What is the " + task.key + "?");
      const observed = retrieve ? sections["auto-learn-facts"] ?? "" : "";
      if (answer(task, observed) === task.expected) {
        success++;
      } else {
        corrections++;
        if (corrected) repeatedCorrections++;
        corrected = true;
      }
    }
  }
  return { attempts: tasks.length * 2, success, corrections, repeatedCorrections };
}

export async function replay() {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), "autolearn-replay-"));
  const host = fixtureHost(dir, {
    write({ evidence }) {
      const match = /^= durable project rule: (.+)$/.exec(evidence.at(-1)?.text ?? "");
      return match ? { action: "fact", content: match[1] } : { action: "none" };
    },
  });
  const projects = { atlas: host.context("atlas"), other: host.context("other") };
  const store = host.openStore();
  try {
    projects.atlas.start();
    await projects.atlas.command("on");
    await projects.other.command("on");
    for (const task of tasks.filter(task => task.approved)) {
      const id = store.addFact({
        content: task.key + ": " + task.approved,
        scope: projects[task.project].scope,
        source: "fixture:reviewed",
      });
      if (task.expired) store.db.prepare("UPDATE facts SET expires_at=0 WHERE id=?").run(id);
    }
    const baseline = scoreTasks(tasks, projects, false);
    const retrieved = scoreTasks(tasks, projects, true);

    await projects.atlas.command("model fixture/writer");
    await projects.atlas.command("classifier fixture/classifier");
    const proposals = { trials: evidence.length, expected: 0, correct: 0, unexpected: 0, missed: 0 };
    for (const trial of evidence) {
      projects.atlas.setEvidence(trial.text);
      await projects.atlas.command("now");
      const rows = store.proposals(projects.atlas.scope);
      const matched = rows.filter(row => row.kind === "fact" && row.payload.content === trial.expected);
      if (trial.expected) proposals.expected++;
      proposals.correct += Math.min(matched.length, 1);
      proposals.unexpected += rows.length - Math.min(matched.length, 1);
      if (trial.expected && !matched.length) proposals.missed++;
      for (const { id } of rows) store.discard(id);
    }
    return { baseline, retrieved, proposals, writerRequests: host.requests.length };
  } finally {
    projects.atlas.stop();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const { baseline, retrieved, proposals, writerRequests } = await replay();
  console.table({ baseline, retrieved });
  console.log("Synthetic proposal evaluation", { ...proposals, writerRequests });
}
