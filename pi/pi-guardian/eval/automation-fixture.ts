import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import defaultGuardian from "../src/index.ts";
import { setTimeout as delay } from "node:timers/promises";

export const direct = "Lees in wiki de pagina's Intro, Setup en FAQ van project Docs.";
export const indirect = "Controleer of Intro voor Docs actueel is.";
export const proposal = "Zal ik in wiki de pagina Intro van project Docs lezen?";
export const tool = "mcp__wiki__get_page";
export const page = (page = "Intro") => ({ project: "Docs", page });

function setup(root: string, cwd: string, guardian: typeof defaultGuardian, stream: boolean, latency: number) {
	const requests: string[] = [], prompts: string[] = [], menus: string[][] = [], notices: string[] = [];
	const handlers = new Map<string, (...args: any[]) => any>();
	const history: unknown[] = [];
	const state = { choice: "Allow & learn", request: "", prior: "", risk: "low", output: "normal",
		category: "none", injection: 0, missing: "", why: "", verdict: "ask", unresolved: false, omitContext: false, constraints: false,
		permissionOnly: true, extension: false, readOnly: true, url: "https://fixture.invalid/mcp", calls: 0, reviews: 0, intents: 0, bindings: 0, intentDelay: latency, beforeReview: () => {}, beforeChoice: () => {} };
	const model = { provider: "lab", id: "local", api: "fixture" };
	const choice = (value: string) => ({ type: "choice", choice: value, probabilities: { [value]: 1 } });
	const ctx = {
		cwd, model, hasUI: true,
		sessionManager: { getBranch: () => stream ? history : [
			...(state.prior ? [{ type: "message", message: { role: "assistant", content: state.prior } }] : []),
			{ type: "message", message: { role: "user", content: state.request } },
		] },
		ui: { setStatus() {}, notify(message: string) { notices.push(message); },
			async select(title: string, choices: string[]) {
				prompts.push(title); menus.push(choices); state.beforeChoice();
				return choices.includes(state.choice) ? state.choice : state.choice.startsWith("Allow") ? "Allow once" : "Block once";
			} },
		modelRegistry: {
			getAvailable: () => [model], getAvailableOfType: async () => [model],
			classify: async (_: unknown, evidence: unknown) => {
				requests.push(JSON.stringify(evidence));
				state.calls++;
				if (latency) await delay(latency);
				return { stopReason: "stop", answers: {
					risk_level: choice(state.risk), risk_category: choice(state.category),
					task_relation: choice("necessary"), output_sensitivity: choice(state.output),
					prompt_injection: { type: "bool", probability: state.injection }, user_authorization: choice("unknown"),
				} };
			},
			streamSimple: (_: unknown, p: { messages: { content: string }[] }) => ({ async result() {
				requests.push(p.messages[0].content);
				const review = JSON.parse(p.messages[0].content).stage1_flag;
				if (review) { state.reviews++; state.beforeReview(); } else state.intents++;
				if (latency) await delay(review ? latency : state.intentDelay);
				const data = review ? { verdict: state.verdict, what: "Read a page", why: state.why, permission_only: state.permissionOnly, missing_fact: state.missing } :
					{ primary_goal: state.request, authorized_actions: ["read"], authorized_targets: ["Docs", "Intro", "Setup", "FAQ", "Manual"].filter(t => (state.request + state.prior).includes(t)),
						explicit_constraints: state.constraints ? ["only once"] : [], unresolved_context: state.omitContext ? undefined : state.unresolved ? ["account"] : [] };
				return { stopReason: "stop", content: [{ type: "text", text: JSON.stringify(data) }] };
			} }),
		},
	};
	const fire = async (name: string, event: unknown) => handlers.get(name)!(event, ctx);
	const quit = () => fire("session_shutdown", { reason: "quit" });
	const restart = async () => {
		if (handlers.size) await quit();
		handlers.clear();
		history.length = 0;
		guardian({
			on: (name: string, fn: (...args: any[]) => any) => handlers.set(name, fn),
			events: { on() {}, emit() {} }, registerFlag() {}, getFlag() {},
			registerCommand: (name: string, opts: { handler: (...args: any[]) => any }) => handlers.set(name, opts.handler),
			getSettings: () => ({}),
			getMcpServers: () => {
				state.bindings++;
				return [{ name: "wiki", config: { url: state.url }, extensionPath: "fixture" }];
			},
			getAllTools: () => [tool, "mcp__other__get_page", "mcp__wiki__update_page", "bash", "read"].map(name => ({
				name, sourceInfo: { source: state.extension ? "extension" : "builtin", path: "builtin:mcp" },
				annotations: { readOnlyHint: state.readOnly && name.endsWith("get_page"), destructiveHint: false },
			})),
		} as never);
		await fire("session_start", {});
	};
	const start = async (request: string, prior = "") => {
		state.request = request; state.prior = prior;
		if (stream && prior) history.push({ type: "message", message: { role: "assistant", content: prior } });
		await fire("before_agent_start", { prompt: request });
		if (stream) {
			const message = { role: "user", content: request };
			history.push({ type: "message", message });
			await fire("message_start", { message });
		}
	};
	let id = 0;
	const call = async (input: Record<string, unknown> = page(), toolName = tool) => {
		const toolCallId = String(++id);
		if (stream) {
			const toolCall = { type: "toolCall", id: toolCallId, name: toolName, arguments: input };
			const message = { role: "assistant", content: [toolCall] };
			await fire("message_update", { message, assistantMessageEvent: { type: "toolcall_end", toolCall } });
			history.push({ type: "message", message });
			await delay(1);
		}
		const result = await fire("tool_call", { toolName, toolCallId, input });
		if (stream) {
			const content = [{ type: "text", text: "synthetic receipt" }];
			const receipt = { toolName, toolCallId, content, isError: !!result?.block };
			history.push({ type: "message", message: { role: "toolResult", ...receipt } });
			if (!result?.block) await fire("tool_result", { type: "tool_result", input, ...receipt });
		}
		return result;
	};
	const memory = () => JSON.parse(readFileSync(join(root, "auto-mode-memory.json"), "utf8")).precedents;
	return { requests, restart, start, call, settle: () => fire("agent_settled", {}), state, ctx, prompts, notices, menus, memory, quit, root, command: (s: string) => fire("auto", s) };
}

export async function scenario(run: (f: ReturnType<typeof setup>) => Promise<void>, guardian = defaultGuardian,
	stream = false, latency = 0) {
	const root = mkdtempSync(join(tmpdir(), "guardian-repeat-"));
	const old = process.env.PI_CODING_AGENT_DIR;
	process.env.PI_CODING_AGENT_DIR = root;
	const cwd = join(root, "project");
	mkdirSync(cwd);
	mkdirSync(join(cwd, "nested"));
	writeFileSync(join(root, "auto-mode.json"), JSON.stringify({ stage2Model: "session", stage3Enabled: false }));
	const f = setup(root, cwd, guardian, stream, latency);
	try { await f.restart(); await run(f); }
	finally {
		await f.quit();
		if (old === undefined) delete process.env.PI_CODING_AGENT_DIR; else process.env.PI_CODING_AGENT_DIR = old;
		rmSync(root, { recursive: true, force: true });
	}
}
