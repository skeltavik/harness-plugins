import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import type { Ctx, PiRoamPrincipal, SessionId } from "@earendil-works/pi-roam/v1";
import type { Dialog, DialogResponse } from "../proton-pass/contract.ts";
import { bridgePrompt, encodeBridge, safeText, validateResponse } from "../proton-pass/prompts.ts";
import { workflow, type WorkflowUi } from "../../pi/proton-pass/workflow.ts";
import { createService } from "../proton-pass/service.ts";
import { sessionBridge } from "../proton-pass/session-bridge.ts";

test("bridge prompts keep public metadata and validate private answers", () => {
  const approved = bridgePrompt({
    kind: "approve",
    message: "Send saved password ONCE to this trusted login prompt?\nSSH account: ops@host:22",
  });
  assert.equal(approved.kind, "approve");
  assert.deepEqual(approved.lines, [
    "Send saved password ONCE to this trusted login prompt?",
    "SSH account: ops@host:22",
  ]);

  const viewer = bridgePrompt({ kind: "viewer", vault: "AI Agent" });
  assert.equal(viewer.kind, "form");
  assert.equal(viewer.title, "Viewer token");
  assert.equal(viewer.remember, false);
  assert.deepEqual(viewer.fields, [{ label: "Token", secret: true }]);
  const dialog = { ...viewer, id: "one" } as Dialog;
  const good: DialogResponse = { id: "one", cancelled: false, values: ["pst_a::b"], remember: false };
  validateResponse(dialog, good);
  const encoded = encodeBridge({ kind: "viewer", vault: "AI Agent" }, good);
  assert.equal(encoded?.toString("utf8"), "pst_a::b");
  for (const bad of [
    { ...good, id: "two" },
    { ...good, values: [""] },
    { ...good, values: ["a\u001fb"] },
    { ...good, values: ["a\nb"] },
    { ...good, values: [] },
  ]) assert.throws(() => validateResponse(dialog, bad as DialogResponse));

  const editor = bridgePrompt({ kind: "editor", vault: "AI Agent" });
  assert.equal(editor.kind, "form");
  assert.equal(editor.remember, true);
  const editorDialog = { ...editor, id: "two" } as Dialog;
  const remembered: DialogResponse = { id: "two", cancelled: false, values: ["pst_e::f"], remember: true };
  validateResponse(editorDialog, remembered);
  assert.equal(encodeBridge({ kind: "editor", vault: "AI Agent" }, remembered)?.toString("utf8"), "pst_e::f\x1fRemember");
  assert.equal(encodeBridge({ kind: "editor", vault: "AI Agent" }, { ...remembered, remember: false })?.toString("utf8"),
    "pst_e::f\x1fSession only");

  const login = bridgePrompt({ kind: "save_login", vault: "AI Agent" });
  assert.equal(login.kind, "form");
  assert.deepEqual(login.fields.map(field => field.label), ["Title", "Username", "Website", "Password"]);
  assert.deepEqual(login.fields.map(field => field.optional === true), [false, true, true, false]);
  const loginDialog = { ...login, id: "three" } as Dialog;
  const loginResponse: DialogResponse = {
    id: "three", cancelled: false, values: ["Backup", "", "https://example.test/", "secret"],
  };
  validateResponse(loginDialog, loginResponse);
  assert.equal(encodeBridge({ kind: "save_login", vault: "AI Agent" }, loginResponse)?.toString("utf8"),
    "Backup\x1f\x1fhttps://example.test/\x1fsecret");
  assert.throws(() => validateResponse(loginDialog, { ...loginResponse, values: ["", "", "", "secret"] }));
  assert.throws(() => validateResponse(loginDialog, { ...loginResponse, values: ["T", "u", "w"] }));

  const note = bridgePrompt({ kind: "save_note", vault: "AI Agent" });
  assert.equal(note.kind, "form");
  assert.equal(note.fields[1]?.multiline, true);
  const noteDialog = { ...note, id: "four" } as Dialog;
  const noteResponse: DialogResponse = { id: "four", cancelled: false, values: ["N", "line one\nline two"] };
  validateResponse(noteDialog, noteResponse);
  assert.equal(encodeBridge({ kind: "save_note", vault: "AI Agent" }, noteResponse)?.toString("utf8"),
    "N\x1fline one\nline two");
  assert.throws(() => validateResponse(noteDialog, { ...noteResponse, values: ["N", "bad\r"] }));

  const chooseDialog = { id: "five", kind: "choose", title: "Pick", options: ["One", "Two"] } as Dialog;
  validateResponse(chooseDialog, { id: "five", cancelled: false, choice: 1 });
  assert.equal(encodeBridge({ kind: "approve", message: "x" }, { id: "five", cancelled: true }), undefined);
  for (const bad of [{ choice: -1 }, { choice: 2 }, {}]) {
    assert.throws(() => validateResponse(chooseDialog, { id: "five", cancelled: false, ...bad } as DialogResponse));
  }
  const inputDialog = { id: "six", kind: "input", title: "Input", placeholder: "user@host" } as Dialog;
  validateResponse(inputDialog, { id: "six", cancelled: false, text: "value" });
  assert.throws(() => validateResponse(inputDialog, { id: "six", cancelled: false, text: "bad\n" }));
  assert.equal(safeText("ok\u0007"), "ok\\u{7}");
});

test("a Roam page adapter can drive the shared workflow", async () => {
  const asked: string[] = [];
  const answers: string[] = ["newuser"];
  const calls: { action: string; [key: string]: unknown }[] = [];
  const ui: WorkflowUi = {
    async pick(title, items) {
      asked.push("pick:" + title);
      return items[0];
    },
    async input(title) {
      asked.push("input:" + title);
      return answers.shift();
    },
    notify() {},
  };
  const runner = workflow<unknown>(async request => {
    calls.push(request);
    if (request.action === "list") {
      return { code: "listed", keys: [{ fp: "SHA256:" + "A".repeat(43), label: "Key", kind: "ssh-ed25519" }] };
    }
    if (request.action === "ssh") return { code: "connected" };
    if (request.action === "status") return { code: "session" };
    if (request.action === "resume") return { code: "missing" };
    return { code: "ready" };
  }, () => false, undefined, () => ui);
  assert.equal(await runner.perform("ssh", {}, undefined, "example.test:2222"), "connected");
  assert.deepEqual(asked, [
    "input:SSH username for example.test:2222 (full account access until disconnect)",
    "pick:Proton Pass | Viewer token in the masked Pi overlay, never in chat.",
  ]);
  assert.ok(calls.some(call => call.action === "list" && call.target === "newuser@example.test" && call.port === 2222));
  assert.ok(calls.some(call => call.action === "ssh"));
});

test("the service parks a public dialog, validates responses and clears it on cancel", async t => {
  const dir = await mkdtemp(join(tmpdir(), "proton-pass-service-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const published: (Dialog | null)[] = [];
  const service = createService({
    dataDir: dir,
    home: dir,
    helper: () => "/nonexistent-bridge",
    node: () => process.execPath,
    setPending: async (_session, dialog) => {
      published.push(dialog);
    },
  });
  try {
    const context = { abortSignal: undefined } as unknown as Ctx<PiRoamPrincipal>;
    const session = "session-1" as SessionId;
    const asking = service.perform(session, { action: "create" }, context);
    let dialog: Dialog | null | undefined;
    for (let i = 0; i < 100; i++) {
      dialog = published.at(-1);
      if (dialog) break;
      await delay(5);
    }
    assert.equal(dialog?.kind, "input");
    if (dialog?.kind !== "input") throw new Error("expected an input dialog");
    assert.match(dialog.title, /Create an Ed25519 key/);
    assert.equal("values" in dialog, false);

    await assert.rejects(service.respond(session, { id: "wrong", cancelled: true }));
    await assert.rejects(service.respond(session, { id: dialog.id, cancelled: false, text: "bad\n" }));
    await service.respond(session, { id: dialog.id, cancelled: true });
    assert.deepEqual(await asking, { code: "cancelled", connected: false });
    await delay(10);
    assert.equal(published.at(-1), null);
    await assert.rejects(service.respond(session, { id: dialog.id, cancelled: true }));
  } finally {
    await service.dispose();
  }
});

test("the server bridge runs in a private Node process and refuses a missing config", { skip: process.platform === "win32" }, async t => {
  const dir = await mkdtemp(join(tmpdir(), "proton-pass-bridge-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const helper = fileURLToPath(new URL("../../pi/proton-pass/bridge.ts", import.meta.url));
  const bridge = sessionBridge({
    node: process.execPath,
    helper,
    configPath: join(dir, "proton-pass.json"),
    home: dir,
    show: async () => undefined,
  });
  assert.deepEqual(await bridge.call({ action: "status" }), { code: "config" });
});

test("API picker returns only an owner-selected profile over the private dialog channel", () => {
  const picker = { kind: "api_profile" as const, options: ["home", "office"] };
  const dialog = { ...bridgePrompt(picker), id: "profile" } as Dialog;
  assert.equal(dialog.kind, "choose");
  const answer = { id: "profile", cancelled: false, choice: 1 };
  validateResponse(dialog, answer);
  assert.equal(encodeBridge(picker, answer)?.toString(), "office");
  assert.throws(() => validateResponse(dialog, { ...answer, choice: 2 }));
  assert.equal(encodeBridge(picker, { ...answer, cancelled: true }), undefined);
});

test("metadata-only item type review needs explicit confirmation, not a picker value", () => {
  const request = { kind: "api_item_type" as const, vault: "Demo", title: "Example", profile: "test" };
  const dialog = { ...bridgePrompt(request), id: "metadata" } as Dialog;
  assert.equal(dialog.kind, "approve");
  assert.equal(dialog.title, "api_item_type");
  assert.deepEqual(dialog.lines.slice(1, 4), ["Demo", "Example", "test"]);
  const answer = { id: "metadata", cancelled: false, confirmed: true };
  assert.throws(() => validateResponse(dialog, { ...answer, confirmed: false, choice: 0 }));
  assert.equal(encodeBridge(request, { ...answer, cancelled: true }), undefined);
  assert.equal(encodeBridge(request, { ...answer, confirmed: false }), undefined);
  validateResponse(dialog, answer);
  assert.deepEqual(encodeBridge(request, answer), Buffer.alloc(0));
});
