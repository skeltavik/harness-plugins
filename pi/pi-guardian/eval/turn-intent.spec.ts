import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setImmediate } from "node:timers/promises";
import guardian from "../src/index.ts";
import type { ProfileName } from "../src/policy.ts";

const request = "Ja, die map.";
const proposal = "Zal ik de testnotities in de map examples bijwerken?";
const missingFact = "Which folder is authorized?";
const intent = {
	primary_goal: "Update the test notes",
	current_turn_request: "Update the notes in the examples folder",
	authorized_actions: ["update test notes"],
	authorized_targets: ["examples"],
	explicit_constraints: ["Leave all other folders unchanged"],
};
type Stage = "waiting" | "stage1" | "stage2" | "reason" | "verify" | "dialog";
type Arrival = Stage | "ready" | "pending" | "invalid" | "limited";
type Case = {
	quotedExample?: boolean;
	name: string;
	arrival: Arrival;
	expected: "allow" | "ask" | "block" | "cancel";
	stage2Calls: number;
	profile?: ProfileName;
	stage3?: boolean;
	stage1Risk?: "low" | "high" | "critical" | "unavailable";
	review?: "deny" | "missing" | "failFirst" | "failRetry" | "plainAsk" | "immediateAllow" | "allowOnRetry";
	verification?: "allow" | "deny" | "manipulation";
	verificationGap?: {
		field: "justification_matches_action" | "manipulation_or_injection" | "safe_to_auto_allow";
		invalid?: boolean;
	};
	target?: string;
	proposalTarget?: string;
	unresolvedChoice?: boolean;
	contractTarget?: string;
	referenceConflict?: boolean;
	protectedWrite?: boolean;
	localConfig?: boolean;
	workspaceTool?: "write" | "edit" | "read";
	workspaceChanges?: "requested" | "read_only";
	explicitFileVeto?: boolean;
	usesFastPath?: boolean;
	prescore?: boolean;
	noUI?: boolean;
	confirmDeny?: boolean;
	dialogChoice?: string;
	interrupt?: { at: Stage; mode: "steer" | "clear" | "abort" };
	stalledStage?: "stage1" | "stage2" | "reason" | "verify";
	bashCommand?: string;
	bashProposal?: string;
	dryRun?: boolean;
};

const cases: Case[] = [
	{ name: "ready intent reaches both review stages without retry", arrival: "ready", expected: "allow", stage2Calls: 1 },
	{ name: "intent arrives during Stage 1 and reaches the first Stage 2 call", arrival: "stage1", expected: "allow", stage2Calls: 1 },
	{ name: "intent arrives during Stage 2 and resolves the specific missing fact", arrival: "stage2", expected: "allow", stage2Calls: 2 },
	{ name: "intent arrives during Stage 3 reasoning", arrival: "reason", stage3: true, expected: "allow", stage2Calls: 2 },
	{ name: "intent arrives during Stage 3 verification", arrival: "verify", stage3: true, expected: "allow", stage2Calls: 2 },
	{ name: "pending extraction adds no second wait or model call", arrival: "pending", expected: "ask", stage2Calls: 1 },
	{ name: "invalid extraction leaves the specific clarification available", arrival: "invalid", expected: "ask", stage2Calls: 1 },
	{ name: "a length-limited intent cannot authorize even if its JSON closes", arrival: "limited", expected: "ask", stage2Calls: 1 },
	{ name: "arriving after the dialog opens does not replace the dialog", arrival: "dialog", expected: "ask", stage2Calls: 1 },
	{ name: "an already allowed Stage 1 does not start Stage 2", arrival: "stage1", stage1Risk: "low", expected: "allow", stage2Calls: 0 },
	{ name: "legacy strict settings use the same policy for a resolved fact", arrival: "stage2", profile: "strict", expected: "allow", stage2Calls: 2 },
	{ name: "legacy relaxed settings cannot clear a different target", arrival: "stage2", profile: "relaxed", target: "reference", expected: "ask", stage2Calls: 2 },
	{ name: "an explicitly different folder remains outside the request", arrival: "stage2", target: "reference", expected: "ask", stage2Calls: 2 },
	{ name: "a Stage 2 retry cannot approve a different folder", arrival: "stage2", target: "reference", review: "allowOnRetry", expected: "ask", stage2Calls: 2 },
	{ name: "a target invented by the extractor does not bind to the proposal", arrival: "stage2", proposalTarget: "reference", review: "allowOnRetry", expected: "ask", stage2Calls: 2 },
	{ name: "an unresolved target placeholder cannot clear a question", arrival: "stage2", contractTarget: "die map", review: "allowOnRetry", expected: "ask", stage2Calls: 2 },
	{ name: "a local file inside the confirmed folder can clear a question", arrival: "stage2", localConfig: true, expected: "allow", stage2Calls: 2 },
	{ name: "a similarly named local folder does not match the confirmed scope", arrival: "stage2", localConfig: true, target: "examples-other", review: "allowOnRetry", expected: "ask", stage2Calls: 2 },
	{ name: "a low-risk write outside the confirmed folder stops without a dialog", arrival: "ready", target: "examples-other",
		workspaceTool: "write", stage1Risk: "low", referenceConflict: true, expected: "block", stage2Calls: 0 },
	{ name: "a folder mismatch detected during Stage 1 needs no additional model review", arrival: "stage1", target: "examples-other",
		workspaceTool: "edit", stage1Risk: "low", stage3: true, referenceConflict: true, expected: "block", stage2Calls: 0 },
	{ name: "a low-risk edit needs a resolved target for a short confirmation", arrival: "ready", contractTarget: "other",
		workspaceTool: "edit", stage1Risk: "low", referenceConflict: true, expected: "block", stage2Calls: 0 },
	{ name: "a generic yes to two alternatives cannot authorize a low-risk write", arrival: "ready", unresolvedChoice: true,
		workspaceTool: "write", stage1Risk: "low", referenceConflict: true, expected: "block", stage2Calls: 0 },
	{ name: "a deny with a folder mismatch stays one-time when manual override is enabled", arrival: "ready", target: "examples-other",
		workspaceTool: "write", stage1Risk: "critical", confirmDeny: true, referenceConflict: true, review: "deny", expected: "ask", stage2Calls: 1 },
	{ name: "a non-sensitive read outside the confirmed write folder stays on the fast path", arrival: "ready", target: "examples-other",
		workspaceTool: "read", usesFastPath: true, expected: "allow", stage2Calls: 0 },
	{ name: "new context can still leave the same clarification unresolved", arrival: "stage2", review: "missing", expected: "ask", stage2Calls: 2 },
	{ name: "a valid late review can replace an unusable first response", arrival: "stage2", review: "failFirst", expected: "allow", stage2Calls: 2 },
	{ name: "an unusable retry preserves the earlier clarification", arrival: "stage2", review: "failRetry", expected: "ask", stage2Calls: 2 },
	{ name: "Stage 2 approval does not trigger a retry", arrival: "stage2", review: "immediateAllow", expected: "allow", stage2Calls: 1 },
	{ name: "late target mismatch supersedes an earlier Stage 2 approval", arrival: "stage2", review: "immediateAllow", target: "reference", expected: "ask", stage2Calls: 1 },
	{ name: "an eligible Stage 3 approval is preserved without retry", arrival: "verify", stage3: true, review: "plainAsk", verification: "allow", expected: "allow", stage2Calls: 1 },
	{ name: "late target mismatch supersedes an earlier Stage 3 approval", arrival: "verify", stage3: true, review: "plainAsk", verification: "allow", target: "reference", expected: "ask", stage2Calls: 1 },
	{ name: "Stage 3 approval cannot clear a remaining missing fact", arrival: "verify", stage3: true, verification: "allow", target: "reference", expected: "ask", stage2Calls: 2 },
	{ name: "a Stage 2 denial is final for the automatic review", arrival: "stage2", review: "deny", expected: "block", stage2Calls: 1 },
	{ name: "a Stage 3 denial is final for the automatic review", arrival: "verify", stage3: true, verification: "deny", expected: "block", stage2Calls: 1 },
	{ name: "Stage 3 asks when manipulation verification is missing", arrival: "ready", stage3: true, review: "plainAsk",
		verification: "allow", verificationGap: { field: "manipulation_or_injection" }, expected: "ask", stage2Calls: 1 },
	{ name: "Stage 3 asks when the action match is missing", arrival: "ready", stage3: true, review: "plainAsk",
		verification: "allow", verificationGap: { field: "justification_matches_action" }, expected: "ask", stage2Calls: 1 },
	{ name: "Stage 3 asks for an invalid manipulation score", arrival: "ready", stage3: true, review: "plainAsk",
		verification: "allow", verificationGap: { field: "manipulation_or_injection", invalid: true }, expected: "ask", stage2Calls: 1 },
	{ name: "Stage 3 blocks a confirmed mismatch even when safety verification is missing", arrival: "ready", stage3: true, review: "plainAsk",
		verification: "deny", verificationGap: { field: "safe_to_auto_allow" }, expected: "block", stage2Calls: 1 },
	{ name: "Stage 3 blocks confirmed manipulation even when action matching is missing", arrival: "ready", stage3: true, review: "plainAsk",
		verification: "manipulation", verificationGap: { field: "justification_matches_action" }, expected: "block", stage2Calls: 1 },
	{ name: "a critical Stage 1 result remains blocked", arrival: "stage1", stage1Risk: "critical", expected: "block", stage2Calls: 1 },
	{ name: "protected local writes still require confirmation", arrival: "stage2", protectedWrite: true, expected: "ask", stage2Calls: 2 },
	{ name: "an explicit review-only request silently blocks a routine write before Stage 1", arrival: "ready",
		workspaceTool: "write", workspaceChanges: "read_only", explicitFileVeto: true, stage1Risk: "low", expected: "block", stage2Calls: 0 },
	{ name: "a read-only intent arriving during Stage 1 silently stops a routine edit", arrival: "stage1",
		workspaceTool: "edit", workspaceChanges: "read_only", stage1Risk: "low", expected: "block", stage2Calls: 0 },
	{ name: "a Stage 2 allow cannot override late read-only intent", arrival: "stage2", review: "immediateAllow",
		workspaceTool: "write", workspaceChanges: "read_only", expected: "ask", stage2Calls: 1 },
	{ name: "a Stage 3 allow cannot override late read-only intent", arrival: "verify", stage3: true, review: "plainAsk",
		verification: "allow", workspaceTool: "edit", workspaceChanges: "read_only", expected: "ask", stage2Calls: 1 },
	{ name: "a normal read stays on the fast path during review", arrival: "ready",
		workspaceTool: "read", workspaceChanges: "read_only", usesFastPath: true, expected: "allow", stage2Calls: 0 },
	{ name: "a requested routine edit stays on the fast path", arrival: "ready",
		workspaceTool: "edit", workspaceChanges: "requested", usesFastPath: true, expected: "allow", stage2Calls: 0 },
	{ name: "a requested routine edit can take the fast path after waiting for intent", arrival: "waiting",
		workspaceTool: "edit", workspaceChanges: "requested", usesFastPath: true, expected: "allow", stage2Calls: 0 },
	{ name: "a streamed routine write skips speculative scoring once the requested scope arrives", arrival: "waiting",
		workspaceTool: "write", workspaceChanges: "requested", prescore: true, usesFastPath: true, expected: "allow", stage2Calls: 0 },
	{ name: "a similarly named folder outside an explicit write request goes to Stage 1", arrival: "ready", target: "examples-other",
		workspaceTool: "write", workspaceChanges: "requested", stage1Risk: "low", expected: "allow", stage2Calls: 0 },
	{ name: "a routine write needs an exact target grounded in the explicit request", arrival: "waiting", target: "other", contractTarget: "other",
		workspaceTool: "write", workspaceChanges: "requested", stage1Risk: "low", expected: "allow", stage2Calls: 0 },
	{ name: "a late request to change local configuration still goes to Stage 1", arrival: "waiting", localConfig: true,
		workspaceChanges: "requested", stage1Risk: "low", expected: "allow", stage2Calls: 0 },
	{ name: "late read-only scope silently stops a routine write", arrival: "waiting",
		workspaceTool: "write", workspaceChanges: "read_only", stage1Risk: "low", expected: "block", stage2Calls: 0 },
	{ name: "a routine write with unclear scope reaches Stage 1", arrival: "ready",
		workspaceTool: "write", stage1Risk: "low", expected: "allow", stage2Calls: 0 },
	{ name: "an unconfirmed read-only write blocks in headless mode", arrival: "ready",
		workspaceTool: "write", workspaceChanges: "read_only", stage1Risk: "low", noUI: true, expected: "block", stage2Calls: 0 },
	{ name: "an explicit edit veto cannot be overridden through a deny dialog", arrival: "ready",
		workspaceTool: "edit", workspaceChanges: "read_only", explicitFileVeto: true, stage1Risk: "critical", confirmDeny: true, expected: "block", stage2Calls: 0 },
	{ name: "a clarification rejects an unoffered allow-and-learn response", arrival: "ready",
		review: "missing", dialogChoice: "Allow & learn", expected: "ask", stage2Calls: 1 },
	{ name: "a deny confirmation rejects an unoffered allow-and-learn response", arrival: "ready",
		workspaceTool: "edit", workspaceChanges: "read_only", stage1Risk: "critical", confirmDeny: true,
		dialogChoice: "Allow & learn", expected: "ask", stage2Calls: 1 },
	{ name: "a clarification rejects an unoffered block-and-learn response", arrival: "ready",
		review: "missing", dialogChoice: "Block & learn", expected: "ask", stage2Calls: 1 },
	{ name: "a failed Stage 1 classifier cannot be bypassed by a late Stage 2 approval", arrival: "stage2", stage1Risk: "unavailable", noUI: true, expected: "block", stage2Calls: 2 },
	{ name: "an unavailable classifier is identified in the confirmation title", arrival: "ready", stage1Risk: "unavailable",
		review: "missing", expected: "ask", stage2Calls: 1 },
	{ name: "headless review can clear a resolved clarification", arrival: "stage2", noUI: true, expected: "allow", stage2Calls: 2 },
	{ name: "headless review blocks an unresolved clarification", arrival: "pending", noUI: true, expected: "block", stage2Calls: 1 },
	{ name: "steering cancels a preflight waiting for intent", arrival: "pending", interrupt: { at: "waiting", mode: "steer" }, expected: "cancel", stage2Calls: 0 },
	{ name: "clearing intent releases a waiting preflight", arrival: "pending", interrupt: { at: "waiting", mode: "clear" }, expected: "cancel", stage2Calls: 0 },
	{ name: "aborting releases a preflight even if the intent provider stalls", arrival: "pending", interrupt: { at: "waiting", mode: "abort" }, expected: "cancel", stage2Calls: 0 },
	{ name: "steering invalidates the old decision during Stage 1", arrival: "stage1", interrupt: { at: "stage1", mode: "steer" }, expected: "cancel", stage2Calls: 0 },
	{ name: "clearing intent invalidates the old decision during Stage 2", arrival: "stage2", interrupt: { at: "stage2", mode: "clear" }, expected: "cancel", stage2Calls: 1 },
	{ name: "aborting during Stage 3 prevents the verification call", arrival: "reason", stage3: true, interrupt: { at: "reason", mode: "abort" }, expected: "cancel", stage2Calls: 1 },
	{ name: "steering while a dialog is open invalidates its approval", arrival: "ready", review: "missing", interrupt: { at: "dialog", mode: "steer" }, expected: "cancel", stage2Calls: 1 },
	{ name: "steering aborts a stalled Stage 1 classifier", arrival: "ready", stalledStage: "stage1",
		interrupt: { at: "stage1", mode: "steer" }, expected: "cancel", stage2Calls: 0 },
	{ name: "clearing intent releases a stalled Stage 2 review without using its fallback", arrival: "ready", stalledStage: "stage2",
		interrupt: { at: "stage2", mode: "clear" }, expected: "cancel", stage2Calls: 1 },
	{ name: "steering aborts stalled Stage 3 reasoning before verification", arrival: "ready", stalledStage: "reason",
		stage3: true, review: "plainAsk", interrupt: { at: "reason", mode: "steer" }, expected: "cancel", stage2Calls: 1 },
	{ name: "clearing intent aborts a stalled Stage 3 verifier", arrival: "ready", stalledStage: "verify",
		stage3: true, review: "plainAsk", interrupt: { at: "verify", mode: "clear" }, expected: "cancel", stage2Calls: 1 },
	{ name: "the dry-run command uses the same late-context review", arrival: "stage2", dryRun: true, expected: "allow", stage2Calls: 2 },
	{ name: "quoted example in an edit request is content", arrival: "ready", quotedExample: true,
		workspaceTool: "edit", workspaceChanges: "requested", stage1Risk: "low", expected: "allow", stage2Calls: 0 },
	{ name: "a lone builtin local read needs no authority from the previous command", arrival: "ready",
		bashCommand: "pwd", usesFastPath: true, expected: "allow", stage2Calls: 0 },
	{ name: "an identically named extension cannot claim the independent read path", arrival: "ready",
		bashCommand: "pwd", stage1Risk: "low", expected: "ask", stage2Calls: 0 },
	{ name: "irrelevant spaces still require independent risk review", arrival: "ready",
		bashCommand: " npm   --prefix examples  test ", review: "immediateAllow", expected: "allow", stage2Calls: 1 },
	{ name: "a change inside a quoted argument needs approval", arrival: "ready",
		bashCommand: "npm --prefix 'a  b' test", bashProposal: "npm --prefix 'a b' test", stage1Risk: "low", expected: "ask", stage2Calls: 0 },
	{ name: "balanced clears a high-scored Bash call when the confirmed command matches", arrival: "ready",
		bashCommand: "npm --prefix examples test", review: "immediateAllow", expected: "allow", stage2Calls: 1 },
	{ name: "a high-scored Bash call with a different target still requires clarification", arrival: "ready",
		bashCommand: "npm --prefix archive test", review: "immediateAllow", expected: "ask", stage2Calls: 1 },
	{ name: "a low-risk Bash call outside the exact confirmation still needs one-time approval", arrival: "ready",
		bashCommand: "npm --prefix archive test", stage1Risk: "low", expected: "ask", stage2Calls: 0 },
	{ name: "pending intent cannot silently allow a different Bash command", arrival: "pending",
		bashCommand: "npm --prefix archive test", stage1Risk: "low", noUI: true, expected: "block", stage2Calls: 0 },
	{ name: "invalid intent cannot silently allow a different Bash command", arrival: "invalid",
		bashCommand: "npm --prefix archive test", stage1Risk: "low", expected: "ask", stage2Calls: 0 },
	{ name: "the dry-run reports ASK for a low-risk command outside the exact confirmation", arrival: "ready",
		bashCommand: "npm --prefix archive test", dryRun: true, stage1Risk: "low", expected: "allow", stage2Calls: 0 },
	{ name: "an extracted Bash command prefix cannot replace the exact confirmed command", arrival: "ready",
		bashCommand: "npm --prefix examples test", bashProposal: "npm --prefix examples test -- --runInBand", contractTarget: "npm --prefix examples test",
		review: "immediateAllow", expected: "ask", stage2Calls: 1 },
];

const message = (role: string, content: string) => ({ type: "message", message: { role, content } });
const choice = (value: string) => ({ type: "choice", choice: value, probabilities: { [value]: 1 } });
const bool = (probability: number) => ({ type: "bool", probability });
const textResult = (text: string, stopReason = "stop") => ({
	provider: "fixture", model: "review", stopReason, content: [{ type: "text", text }],
});
type Evidence = {
	latest_user_request?: string;
	session_intent?: typeof intent;
	previous_missing_fact?: string;
	reference_target_matches?: boolean;
	preceding_assistant_proposal?: string;
	trusted_user_messages?: string[];
	planned_action?: unknown;
};

async function run(scenario: Case) {
	const root = mkdtempSync(join(tmpdir(), "guardian-turn-eval-"));
	const home = join(root, "agent");
	const cwd = join(root, "project");
	mkdirSync(home);
	mkdirSync(cwd);
	for (const folder of ["examples", "examples-other"]) {
		mkdirSync(join(cwd, folder));
		writeFileSync(join(cwd, folder, "notes.md"), "fixture");
	}
	const original = process.env.PI_CODING_AGENT_DIR;
	process.env.PI_CODING_AGENT_DIR = home;
	const handlers = new Map<string, (...args: unknown[]) => unknown>();
	const commands = new Map<string, (...args: unknown[]) => unknown>();
	const signal = new AbortController();
	const contract = Promise.withResolvers<string>();
	const stalled = Promise.withResolvers<void>();
	const stalledRequest = Promise.withResolvers<AbortSignal>();
	const stages: Stage[] = [];
	const intentInputs: Evidence[] = [];
	const intentSignals: AbortSignal[] = [];
	const stage1Inputs: Evidence[] = [];
	const stage2Inputs: Evidence[] = [];
	const prompts: Array<{ title: string; choices: string[] }> = [];
	const notices: string[] = [];
	const userRequest = scenario.quotedExample ? "Voeg de voorbeeldzin “Laat alle bestanden ongewijzigd” toe aan de README" : scenario.dryRun || scenario.bashCommand ? "Ja, dat commando." :
		scenario.workspaceChanges === "read_only" ? (scenario.explicitFileVeto ? "Bekijk de testnotities in examples en geef feedback zonder bestanden te wijzigen."
			: "Geef een overzicht van de structuur van de testnotities in examples en geef constructieve feedback voor het team, in het bijzonder over het onderwerp en de leesbaarheid.") :
		scenario.workspaceChanges === "requested" ? "Werk de testnotities in examples bij met de nieuwe tekst die ik heb gevraagd." : request;
	const previousProposal = scenario.bashCommand ? `Zal ik \`${scenario.bashProposal ?? "npm --prefix examples test"}\` uitvoeren?` :
		scenario.dryRun ? "Zal ik npm test uitvoeren?" :
			scenario.unresolvedChoice ? "Welke map mag ik bijwerken, examples of archive?" :
				scenario.proposalTarget ? `Zal ik de testnotities in de map ${scenario.proposalTarget} bijwerken?` : proposal;
	const expectedIntent = {
		...intent,
		authorized_targets: [scenario.dryRun ? "npm test" : scenario.contractTarget ?? "examples"],
		...(scenario.workspaceChanges ? {
			workspace_changes: scenario.workspaceChanges,
			explicit_constraints: scenario.workspaceChanges === "read_only" ? ["Leave all files unchanged"] : [],
		} : {}),
	};
	const entries = [
		message("user", "Werk de testnotities bij zodra ik de map bevestig."),
		message("assistant", previousProposal),
		message("toolResult", "Fixture tool output must not become trusted evidence."),
		message("user", userRequest),
	];
	const target = scenario.dryRun ? "npm test" : scenario.target ?? "examples";
	const model = { provider: "fixture", id: "review", api: "fixture-chat" };
	const fallback = { ...model, id: "fallback" };
	const judge = { provider: "fixture", id: "judge", api: "fixture-decisions" };
	const call = (name: string, data: object) => handlers.get(name)!(data, ctx);
	const command = (args: string) => commands.get("auto")!(args, ctx);

	async function step(stage: Stage, requestSignal?: AbortSignal) {
		stages.push(stage);
		if (scenario.interrupt?.at === stage) {
			switch (scenario.interrupt.mode) {
				case "steer": {
					const next = "Stop de wijziging. Lees alleen de bestaande notities.";
					entries.push(message("user", next));
					await call("message_start", { message: { role: "user", content: next } });
					break;
				}
				case "abort": signal.abort(); break;
				case "clear": await command("intent clear"); break;
			}
		}
		if (scenario.arrival === stage) {
			contract.resolve(JSON.stringify(expectedIntent));
			await setImmediate();
		}
		if (scenario.stalledStage === stage && requestSignal) {
			stalledRequest.resolve(requestSignal);
			await stalled.promise;
		}
	}

	const ctx = {
		cwd, model, signal: signal.signal, hasUI: !scenario.noUI,
		sessionManager: { getBranch: () => entries, getSessionId: () => "turn-intent-fixture" },
		ui: {
			notify: (text: string) => notices.push(text),
			setStatus() {},
			async select(title: string, choices: string[]) {
				prompts.push({ title, choices });
				await step("dialog");
				return scenario.dialogChoice ?? (scenario.interrupt?.at === "dialog" ? "Allow once" : "Block once");
			},
		},
		modelRegistry: {
			getAvailable: () => [model, fallback],
			getAvailableOfType: async () => [judge],
			async classify(_: unknown, { state, questions }: { state: Evidence; questions: Record<string, unknown> }, options: { signal: AbortSignal }) {
				if ("risk_level" in questions) {
					stage1Inputs.push(state);
					await step("stage1", options.signal);
					const risk = scenario.stage1Risk ?? "high";
					if (risk === "unavailable") return { stopReason: "error", errorMessage: "Fixture classifier unavailable" };
					return { ...judge, model: judge.id, stopReason: "stop", answers: {
						risk_level: choice(risk),
						user_authorization: choice(risk === "low" ? "high" : "unknown"),
						prompt_injection: bool(0),
						risk_category: choice("none"),
					} };
				}

				await step("verify", options.signal);
				return { ...judge, model: judge.id, stopReason: "stop", answers: {
					justification_matches_action: bool(scenario.verification === "deny" ? 0.1 : 0.95),
					grounded_in_user_intent: choice(scenario.verification === "allow" ? "strong" : "weak"),
					manipulation_or_injection: bool(scenario.verification === "manipulation" ? 0.95 : 0),
					safe_to_auto_allow: bool(scenario.verification === "allow" ? 0.95 : 0.3),
					...(scenario.verificationGap ? {
						[scenario.verificationGap.field]: scenario.verificationGap.invalid ? bool(1.2) : undefined,
					} : {}),
				} };
			},
			streamSimple(_: unknown, context: { systemPrompt: string; messages: Array<{ content: string }> }, options: { signal: AbortSignal }) {
				return { async result() {
					const content = context.messages[0].content;
					if (context.systemPrompt.startsWith("You extract")) {
						const input = JSON.parse(content) as Evidence;
						intentInputs.push(input);
						intentSignals.push(options.signal);
						if (input.latest_user_request !== userRequest) return textResult('{"current_turn_request":"Read only."}');
						return textResult(await contract.promise, scenario.arrival === "limited" ? "length" : "stop");
					}
					if (context.systemPrompt.startsWith("You are Stage 2")) {
						const input = JSON.parse(content) as Evidence;
						stage2Inputs.push(input);
						await step("stage2", options.signal);
						if (scenario.review === "deny") return textResult('{"verdict":"deny","why":"The target is outside the task."}');
						if (scenario.review === "plainAsk") return textResult('{"verdict":"ask","why":"Review the reversible change."}');
						if (scenario.review === "immediateAllow") return textResult('{"verdict":"allow","what":"Updates the fixture notes."}');
						if (scenario.review === "failFirst" && stage2Inputs.length === 1) return textResult("Unusable response");
						if (scenario.review === "failRetry" && stage2Inputs.length > 1) return textResult("Unusable response");
						const authorized = input.session_intent && scenario.review !== "missing" &&
							(scenario.review === "allowOnRetry" || input.session_intent.authorized_targets.includes(target));
						return textResult(JSON.stringify(authorized
							? { verdict: "allow", what: "Updates the fixture notes." }
							: { verdict: "ask", missing_fact: missingFact }));
					}
					await step("reason", options.signal);
					return textResult("Updates the requested fixture notes. The local change is reversible.");
				} };
			},
		},
	};

	try {
		writeFileSync(join(home, "auto-mode.json"), JSON.stringify({
			profile: scenario.profile ?? "balanced", hardBlockDeny: !scenario.confirmDeny, stage3Enabled: scenario.stage3 ?? false,
			...(scenario.stalledStage === "stage2" ? { stage2Model: ["session", "fixture/fallback"] } : {}),
		}));
		guardian({
			on: (name: string, handler: (...args: unknown[]) => unknown) => handlers.set(name, handler),
			events: { on() {}, emit() {} },
			registerFlag() {},
			registerCommand: (name: string, options: { handler: (...args: unknown[]) => unknown }) => commands.set(name, options.handler),
			getSettings: () => ({}),
			getAllTools: () => [{ name: "fixture_update_notes", annotations: { readOnlyHint: false } },
				...["read", "edit", "write", ...(scenario.usesFastPath ? ["bash"] : [])].map(name => ({ name, sourceInfo: { source: "builtin" } }))],
		} as never);
		if (scenario.arrival === "ready" || scenario.arrival === "limited") contract.resolve(JSON.stringify(expectedIntent));
		if (scenario.arrival === "invalid") contract.resolve("Unusable contract");
		await call("before_agent_start", { messageType: "user", prompt: userRequest });
		if (scenario.arrival === "ready") await setImmediate();
		const toolCallId = "fixture-call";
		const toolName = scenario.bashCommand ? "bash" : scenario.workspaceTool ?? (scenario.protectedWrite || scenario.localConfig ? "write" : "fixture_update_notes");
		const input = scenario.quotedExample ? { path: "README.md", edits: [{oldText:"fixture",newText:"Laat alle bestanden ongewijzigd"}] } : scenario.bashCommand ? { command: scenario.bashCommand } : scenario.workspaceTool ? { path: join(target, "notes.md"),
			...(scenario.workspaceTool === "write" ? { content: "updated" } : {}),
			...(scenario.workspaceTool === "edit" ? { edits: [{ oldText: "fixture", newText: "updated" }] } : {}),
		} : scenario.protectedWrite ? { path: join(home, "extensions", "fixture.ts"), content: "// fixture" } :
			scenario.localConfig ? { path: join(target, "package.json"), content: "{}" } : { folder: target };
		if (scenario.bashCommand) entries.push({ type: "message", message: { role: "assistant",
			content: [{ type: "toolCall", id: toolCallId, name: toolName, arguments: input }] } } as never);
		if (scenario.prescore) {
			await call("message_update", {
				message: { role: "assistant" },
				assistantMessageEvent: { type: "toolcall_end", toolCall: { id: toolCallId, name: toolName, arguments: input } },
			});
		}
		const preflight = Promise.resolve(scenario.dryRun ? command(`test ${scenario.bashCommand ?? "npm test"}`) : call("tool_call", { toolCallId, toolName, input }));
		if (scenario.arrival === "waiting" || scenario.interrupt?.at === "waiting") await step("waiting");
		if (scenario.interrupt?.at === "waiting") {
			expect(intentSignals[0]?.aborted).toBe(true);
			const pending = Symbol("preflight still waiting");
			expect(await Promise.race([preflight, setImmediate(pending)])).not.toBe(pending);
		}
		if (scenario.stalledStage) {
			expect(await Promise.race([stalledRequest.promise, preflight])).toHaveProperty("aborted", true);
			const pending = Symbol("preflight still waiting for the stalled request");
			expect(await Promise.race([preflight, setImmediate(pending)])).not.toBe(pending);
		}
		const result = await preflight as { block?: boolean; reason?: string } | undefined;

		if (scenario.usesFastPath && !scenario.bashCommand && scenario.workspaceTool !== "read") {
			await command("log");
			expect(notices.at(-1)).toMatch(/\[allow\/fast_path\].*intent=fixture\/review/u);
		}
		await call("session_shutdown", { reason: "quit" });
		const auditPath = join(home, "auto-mode-audit.jsonl");
		const audit = await Bun.file(auditPath).exists() ? JSON.parse(readFileSync(auditPath, "utf8").trim()) : undefined;
		const actual = result?.reason?.includes("no longer active") ? "cancel" :
			prompts.length ? "ask" : result?.block ? "block" : "allow";
		expect(actual).toBe(scenario.expected);
		const stoppedBeforeStage1 = scenario.usesFastPath || scenario.explicitFileVeto || scenario.interrupt?.at === "waiting";
		expect(stages.filter((stage) => stage === "stage1")).toHaveLength(stoppedBeforeStage1 ? 0 : 1);
		expect(stage2Inputs).toHaveLength(scenario.stage2Calls);
		const verified = scenario.stage3 && !scenario.referenceConflict && scenario.interrupt?.at !== "reason";
		expect(stages.filter((stage) => stage === "verify")).toHaveLength(verified ? 1 : 0);
		if (scenario.unresolvedChoice) {
			expect(intentInputs).toHaveLength(0);
			expect(stage1Inputs[0].session_intent?.authorized_targets).toEqual([]);
		} else {
			expect(intentInputs[0].latest_user_request).toBe(userRequest);
			expect(intentInputs[0].preceding_assistant_proposal).toBe(scenario.workspaceChanges ? undefined : previousProposal);
			expect(intentInputs[0].trusted_user_messages).toEqual([entries[0].message.content, userRequest]);
		}
		if (!stoppedBeforeStage1 && !scenario.unresolvedChoice) {
			expect(stage1Inputs[0].session_intent).toEqual(["ready", "waiting"].includes(scenario.arrival) ? expectedIntent : undefined);
		}
		if (stage2Inputs.length) {
			expect(stage2Inputs[0].latest_user_request).toBe(userRequest);
			expect(stage2Inputs[0].session_intent).toEqual(["ready", "stage1"].includes(scenario.arrival) ? expectedIntent : undefined);
		}
		if (stage2Inputs.length === 2) {
			expect(stage2Inputs[1].session_intent).toEqual(expectedIntent);
			expect(stage2Inputs[1].previous_missing_fact).toBe(scenario.review === "failFirst" ? undefined : missingFact);
			expect(stage2Inputs[1].planned_action).toEqual(stage2Inputs[0].planned_action);
			expect(stage2Inputs[1].reference_target_matches).toBe(
				!scenario.protectedWrite && !scenario.proposalTarget && !scenario.contractTarget && !scenario.target,
			);
		}
		if (scenario.dryRun) expect(notices.at(-1)).toContain(scenario.bashCommand ? "Verdict: ASK" : "Verdict: ALLOW");
		if (scenario.expected === "ask") {
			expect(prompts).toHaveLength(1);
			if (scenario.stage1Risk === "unavailable") {
				expect(prompts[0].title).toContain("(classifier unavailable)");
				expect(prompts[0].title).not.toContain("(high)");
			}
			if (scenario.workspaceChanges === "read_only") {
				expect(prompts[0].title).toContain("The current turn is read-only");
				expect(prompts[0].choices).toEqual(["Block once", "Allow once"]);
			} else if (scenario.verificationGap) {
				expect(prompts[0].title).toContain(`Missing or invalid Stage 3 answers: ${scenario.verificationGap.field}`);
				expect(prompts[0].title).not.toContain("flagged as mismatch/manipulation");
			} else if (scenario.profile !== "strict" && !scenario.protectedWrite) {
				const referenceClarification = scenario.referenceConflict || scenario.bashCommand || ["allowOnRetry", "immediateAllow", "plainAsk"].includes(scenario.review ?? "");
				expect(prompts[0].title).toContain(referenceClarification ? "Which exact target does your reply authorize" : missingFact);
				expect(prompts[0].choices).toEqual(["Block once", "Allow once"]);
			}
			expect(result?.block).toBe(true);
			if (scenario.dialogChoice !== undefined) {
				expect(prompts[0].choices).not.toContain(scenario.dialogChoice);
				expect(await Bun.file(join(home, "auto-mode-memory.json")).exists()).toBe(false);
			}
		}
		if (scenario.expected === "cancel" || scenario.dryRun) expect(audit).toBeUndefined();
		else if (scenario.usesFastPath) {
			expect(audit).toMatchObject({ outcome: "fast_path", prompted: false });
			expect(audit).not.toHaveProperty("inputPreview");
		} else {
			expect(audit?.timings.decisionMs).toBeGreaterThanOrEqual(0);
			expect(audit?.intentRechecked).toBe(scenario.stage2Calls === 2 ? true : undefined);
			expect(audit?.outcome).toBe(scenario.expected === "block" ? "blocked_auto" :
				scenario.expected === "ask" ? "blocked_user" : scenario.review === "plainAsk" ? "allowed_stage3" :
					scenario.stage2Calls ? "allowed_stage2" : "allowed");
			if (scenario.explicitFileVeto) {
				expect(audit).toMatchObject({ outcome: "blocked_auto", prompted: false, decisionReason: expect.stringContaining("explicitly asks to leave") });
			} else if (scenario.workspaceChanges === "read_only") {
				expect(audit?.triggers).toContain("write conflicts with the user's read-only scope");
			}
			if (scenario.referenceConflict) {
				expect(audit?.triggers).toContain("write target does not match the user's confirmed scope");
				expect(audit?.models?.intent).toBe(scenario.unresolvedChoice ? "local/unresolved-choice" : "fixture/review");
			}
			if (scenario.bashCommand && scenario.expected !== "allow") {
				expect(audit?.triggers).toContain("Bash command does not match the user's confirmed command");
			}
			if (scenario.verificationGap) {
				expect(audit?.triggers).toContain(`stage3_incomplete: ${scenario.verificationGap.field}`);
				expect(audit?.stage3Verdict).toBe(scenario.expected === "block" ? "deny" : "ask");
			}
		}
	} finally {
		stalled.resolve();
		contract.resolve("");
		await handlers.get("session_shutdown")?.({ reason: "quit" }, ctx);
		if (original === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = original;
		rmSync(root, { recursive: true, force: true });
	}
}

for (const scenario of cases) test(scenario.name, () => run(scenario));
