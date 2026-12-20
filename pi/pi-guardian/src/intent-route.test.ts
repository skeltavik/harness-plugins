import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { registerAutoCommand } from "./commands.ts";
import { createGuardianRuntime } from "./runtime.ts";
import { loadSettings } from "./settings.ts";

function fixture() {
	const home = mkdtempSync(join(tmpdir(), "guardian-intent-route-"));
	const previous = process.env.PI_CODING_AGENT_DIR;
	process.env.PI_CODING_AGENT_DIR = home;
	const path = join(home, "auto-mode.json");
	writeFileSync(path, JSON.stringify({ stage2Model: "session", classifier: "fixture/decision" }));
	const chat = (id: string) => ({ provider: "fixture", id });
	const calls: string[] = [], notes: string[] = [];
	let handler: (args: string, context: unknown) => Promise<void>;
	let stall = false;
	const pi = {
		on() {}, registerFlag() {}, events: { on() {}, emit() {} },
		registerCommand(_name: string, command: { handler: typeof handler }) { handler = command.handler; },
	} as never;
	const ctx = {
		cwd: home, model: chat("active"), ui: { notify: (message: string) => notes.push(message) },
		sessionManager: { getBranch: () => [{ type: "message", message: { role: "user", content: "Explain the fixture." } }] },
		modelRegistry: {
			getAvailable: () => [chat("small"), chat("active")],
			getAvailableOfType: async () => [chat("decision")],
			streamSimple: ({ id }: { id: string }) => ({ async result() {
				calls.push(id);
				if (stall && id === "small") return new Promise<never>(() => {});
				return { stopReason: "stop", content: [{ type: "text", text: '{"primary_goal":"Explain the fixture"}' }] };
			} }),
		},
	};
	const runtime = createGuardianRuntime(pi);
	registerAutoCommand(pi, runtime);
	return {
		path, calls, notes, runtime, command: (args: string) => handler(args, ctx),
		stallPrimary: () => { stall = true; },
		async close() {
			runtime.clearSessionIntent();
			await runtime.auditWriter.close();
			if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
			else process.env.PI_CODING_AGENT_DIR = previous;
			rmSync(home, { recursive: true, force: true });
		},
	};
}

test("intent route is opt-in, validated, independent of Stage 2 and reversible", async () => {
	const f = fixture();
	try {
		await f.command("intent refresh");
		expect(f.calls).toEqual(["active"]);
		await f.command("intent route fixture/small session");
		expect(f.runtime.currentSessionIntent).toBeNull();
		await f.command("intent timeout 8000");
		for (const invalid of ["route", "route small", "timeout 0", "timeout 30001", "timeout 1000.5", "timeout 8000 extra"]) {
			await f.command(`intent ${invalid}`);
			expect(f.notes.at(-1)).toContain("Usage:");
		}
		expect(loadSettings(f.path)).toMatchObject({
			intentRoute: ["fixture/small", "session"], intentTimeoutMs: 8000,
			stage2Model: "session", classifier: "fixture/decision",
		});
		await f.command("status");
		expect(f.notes.at(-1)).toContain("Intent: fixture/small → fixture/active · 8000ms per model");
		await f.command("intent refresh");
		expect(f.calls).toEqual(["active", "small"]);
		await f.command("intent route fixture/missing");
		await f.command("intent refresh");
		expect(f.runtime.currentIntentError).toBe("no_model");
		expect(f.calls).toEqual(["active", "small"]);
		await f.command("intent route default");
		await f.command("intent timeout default");
		expect(loadSettings(f.path).intentRoute).toBeUndefined();
		expect(loadSettings(f.path).intentTimeoutMs).toBe(6000);
		writeFileSync(f.path, JSON.stringify({ intentRoute: ["bad", "session"], intentTimeoutMs: -1 }));
		expect(loadSettings(f.path)).toMatchObject({ intentRoute: [], intentTimeoutMs: 6000 });
	} finally { await f.close(); }
});

test("a stalled intent model falls back once; changing settings cancels the old route", async () => {
	const f = fixture();
	try {
		await f.command("intent route fixture/small fixture/small session");
		await f.command("intent timeout 1000");
		f.stallPrimary();
		await f.command("intent refresh");
		expect(f.calls).toEqual(["small", "active"]);
		expect(f.notes.at(-1)).toContain("Session Intent Contract (fixture/active,");
		expect(f.runtime.currentIntentError).toBeUndefined();
		const pending = f.command("intent refresh");
		await new Promise(resolve => setImmediate(resolve));
		await f.command("intent timeout 2000");
		await pending;
		expect(f.calls).toEqual(["small", "active", "small"]);
		expect(f.runtime.currentSessionIntent).toBeNull();
	} finally { await f.close(); }
});
