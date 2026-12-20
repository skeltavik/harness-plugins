import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { accessSync, constants, copyFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const systemRg = ["/usr/bin/rg", "/usr/local/bin/rg", "/opt/homebrew/bin/rg", "/opt/local/bin/rg"].find((file) => {
	try { accessSync(file, constants.X_OK); return true; }
	catch { return false; }
});
const webSearchOnly = process.argv.includes("--web-search");
import { piPluginDirs } from "../../compat/repo-inventory.mjs";
const workingGuardian = process.argv.includes("--working-guardian");
const mcpAuthority = process.argv.includes("--mcp-authority");
const sdkFlag = process.argv.find(arg => arg.startsWith("--sdk-dist="));
const sdkDist = sdkFlag && resolve(sdkFlag.slice("--sdk-dist=".length));
const argumentsForVersion = process.argv.filter((arg) => arg.startsWith("--pi-version="));
assert.equal(argumentsForVersion.length, 1, "Pass the expected Pi SDK version with --pi-version=X.Y.Z");
const expectedVersion = argumentsForVersion[0].slice("--pi-version=".length);
assert.match(expectedVersion, /^\d+\.\d+\.\d+$/);

// The SDK subprocess must not inherit developer/provider credentials or local Pi resources.
if (process.argv[2] !== "--isolated") {
	const scratch = mkdtempSync(join(tmpdir(), "pi-guardian-host-"));
	try {
		// The install source is a clean archive. The optional Guardian overlay
		// lets maintainers verify uncommitted changes without staging other plugins.
		const repository = fileURLToPath(new URL("../../../", import.meta.url));
		const archive = join(scratch, "package.tar");
		const installedSource = join(scratch, "package");
		const cwd = join(scratch, "project");
		mkdirSync(installedSource);
		mkdirSync(cwd);
		if (systemRg && !webSearchOnly) {
			const bin = join(scratch, "agent", "bin");
			mkdirSync(bin, { recursive: true });
			copyFileSync(realpathSync(systemRg), join(bin, "rg"));
		}
		execFileSync("git", ["archive", "--output", archive, "HEAD", "package.json", "pi"], { cwd: repository });
		execFileSync("tar", ["-xf", archive, "-C", installedSource]);
		for (const addon of process.argv.includes("--working-plugins") ? piPluginDirs : workingGuardian ? ["pi/pi-guardian"] : []) {
			const staged = join(installedSource, addon, "src");
			rmSync(staged, { recursive: true, force: true });
			cpSync(join(repository, addon, "src"), staged, { recursive: true });
			copyFileSync(join(repository, addon, "package.json"), join(installedSource, addon, "package.json"));
		}
		if (process.argv.includes("--working-plugins")) copyFileSync(join(repository, "package.json"), join(installedSource, "package.json"));
		// Local Pi installs use the checkout's dependencies. Stage only the root npm ci tree,
		// never a plugin's dev dependencies or the developer's Pi profile.
		if (!webSearchOnly) cpSync(join(repository, "node_modules"), join(installedSource, "node_modules"), { recursive: true });
		execFileSync(process.execPath, [fileURLToPath(import.meta.url), "--isolated", ...argumentsForVersion, ...(webSearchOnly ? ["--web-search"] : []), ...(mcpAuthority ? ["--mcp-authority"] : [])], {
			cwd,
			env: {
				PI_SMOKE_PACKAGE_ROOT: installedSource,
				...(sdkDist ? { PI_SMOKE_SDK_DIST: sdkDist } : {}),
				PATH: [dirname(process.execPath), "/usr/bin", "/bin"].join(delimiter),
				HOME: scratch,
				XDG_CONFIG_HOME: scratch,
				XDG_CACHE_HOME: scratch,
				PI_CODING_AGENT_DIR: join(scratch, "agent"),
				PI_SKIP_VERSION_CHECK: "1",
				PI_TELEMETRY: "0",
				GIT_CONFIG_NOSYSTEM: "1",
				GIT_ASKPASS: "/usr/bin/true",
			},
			stdio: "inherit",
			timeout: 15_000,
		});
	} finally {
		rmSync(scratch, { recursive: true, force: true });
	}
} else {
	let fetchAttempts = 0;
	globalThis.fetch = async () => {
		fetchAttempts++;
		throw new Error("The Pi smoke must not contact a provider");
	};
	// Load the real SDK only in the isolated subprocess, after installing the fetch guard.
	const sdkDir = process.env.PI_SMOKE_SDK_DIST;
	const sdk = sdkDir ? pathToFileURL(join(sdkDir, "pi-coding-agent", "dist", "index.js")).href : "@earendil-works/pi-coding-agent";
	const ai = sdkDir ? pathToFileURL(join(sdkDir, "pi-ai", "dist", "index.js")).href : "@earendil-works/pi-ai";
	const { DefaultResourceLoader, SessionManager, SettingsManager, VERSION, createAgentSession, createMcpExtension } = await import(sdk);
	assert.equal(VERSION, expectedVersion, "Loaded an unexpected Pi SDK version");
	const cwd = process.cwd();
	const agentDir = process.env.PI_CODING_AGENT_DIR;
	mkdirSync(agentDir, { recursive: true });
	writeFileSync(join(agentDir, "auto-mode.json"), JSON.stringify({ enabled: true, profile: "balanced" }));
	const mcpReceipt = join(agentDir, "synthetic-mcp-receipt");
	if (mcpAuthority) {
		const fixture = fileURLToPath(new URL("./fixtures/account-authority-mcp.mjs", import.meta.url));
		writeFileSync(join(agentDir, "mcp.json"), JSON.stringify({ mcpServers: { fixture: {
			command: process.execPath, args: [fixture, mcpReceipt], exposure: "direct",
		} } }));
	}
	const sourceRoot = process.env.PI_SMOKE_PACKAGE_ROOT;
	assert(sourceRoot, "The clean package directory was not provided");
	const source = webSearchOnly ? join(sourceRoot, "pi/codex-web-search") : sourceRoot;
	const sdkEntry = fileURLToPath(import.meta.resolve(sdk));
	const cli = join(dirname(sdkEntry), "cli.js");
	execFileSync(process.execPath, [cli, "install", source], { cwd, stdio: "inherit", timeout: 8_000 });
	const settingsManager = SettingsManager.create(cwd, agentDir);
	const [installed, ...extras] = settingsManager.getPackages();
	assert(typeof installed === "string" && extras.length === 0, "Expected one local install in the clean profile");
	assert.equal(resolve(agentDir, installed), source, "Pi CLI did not persist the staged package");
	const indexedSkill = join(cwd, "additional-skill.md");
	const credentialFixture = join(agentDir, "credential-fixture", "auth.json");
	if (!webSearchOnly) writeFileSync(indexedSkill, "---\nname: additional-skill\ndescription: Offline skill fixture\n---\n\nFixture.");
	const loader = new DefaultResourceLoader({
		cwd,
		agentDir,
		settingsManager,
		...(webSearchOnly ? {} : {
			additionalSkillPaths: [indexedSkill],
			skillsOverride(base) {
				const skill = base.skills.find(item => item.name === "additional-skill");
				assert(skill, "Missing explicit synthetic skill");
				// Neither entry comes from a user's profile. Model an index containing
				// a disabled item and a misdirected path to a synthetic protected file.
				return { ...base, skills: [...base.skills,
					{ ...skill, name: "fixture-disabled", disableModelInvocation: true },
					{ ...skill, name: "fixture-protected", filePath: credentialFixture, baseDir: dirname(credentialFixture) },
				] };
			},
		}),
		...(mcpAuthority ? { extensionFactories: [{ name: "mcp", builtin: true, factory: createMcpExtension() }] }
			: { disabledBuiltinExtensions: ["mcp"] }),
	});
	await loader.reload();
	const { session, extensionsResult } = await createAgentSession({
		cwd, agentDir, settingsManager, resourceLoader: loader, sessionManager: SessionManager.inMemory(),
	});
	const runner = session.extensionRunner;
	try {
		assert.deepEqual(extensionsResult.errors, [], "Pi could not load the installed extensions");
		const manifest = JSON.parse(readFileSync(join(source, "package.json"), "utf8"));
		const shipped = manifest.pi.extensions.map((path) => resolve(source, path));
		if (mcpAuthority) shipped.push("builtin:mcp");
		shipped.sort();
		assert.deepEqual(runner.getExtensionPaths().sort(), shipped, "Pi did not load exactly the staged manifest entries");
		if (webSearchOnly) {
			assert.deepEqual(extensionsResult.warnings?.filter(({ path }) => path === join(source, "package.json")) ?? [], [], "Unexpected standalone package warning");
			const require = createRequire(sdkEntry);
			const { Check } = await import(require.resolve("typebox/value"));
			const tools = runner.getAllRegisteredTools().filter(({ definition }) => definition.name === "web_search");
			assert.equal(tools.length, 1);
			const { parameters } = tools[0].definition;
			assert.equal(Check(parameters, { query: "Pi release notes" }), true);
			assert.equal(Check(parameters, { query: "" }), false);
			assert.equal(Check(parameters, { query: "x".repeat(1001) }), false);
			assert.equal(runner.getRegisteredCommands().some(({ name }) => name === "auto"), false);
			assert.equal(fetchAttempts, 0, "Registration attempted network access");
			console.log(`Pi ${VERSION} clean-installed standalone Codex Web Search and validated its schema offline.`);
		} else {
			const commands = runner.getRegisteredCommands().map(({ name }) => name);
			assert.deepEqual(commands.filter(name => ['auto','footer','next-prompt','autolearn','rook','codex-compact'].includes(name)), [], "Rook must not publish custom commands");
			assert.equal(manifest.pi.extensions.length, 1, "Expected one catalog entry point");
			const learningTools = runner.getAllRegisteredTools().map(({ definition }) => definition.name);
			for (const name of ["manage_skill", "recall_facts", "learn_from_feedback", "ask_user_question", "todo", "rook", "load_skill", "read_artifact"]) {
				assert.equal(learningTools.filter((tool) => tool === name).length, 1, "Expected one Rook tool: " + name);
			}
			for (const event of ["session_start", "agent_settled", "tool_call", "tool_result"]) {
				assert(runner.hasHandlers(event), `Guardian did not register ${event}`);
			}
			const errors = [];
			await session.bindExtensions({ onError: (error) => errors.push(error) });
			assert(runner.createCommandContext().getSystemPromptOptions().skills.some(
				({ name, filePath }) => name === "additional-skill" && realpathSync(filePath) === realpathSync(indexedSkill),
			), "Pi did not expose a configured skill path through the command context");
			writeFileSync(join(cwd, "README.md"), "offline fixture");
			mkdirSync(dirname(credentialFixture));
			writeFileSync(credentialFixture, '{"marker":"must not dispatch"}');
			execFileSync("git", ["init", "--quiet"], { cwd });
			execFileSync("git", ["config", "--global", "core.hooksPath", "unused-fixture-hooks"], { cwd });
			execFileSync("git", ["config", "--global", "credential.https://example.invalid.helper", "cache"], { cwd });
			if (systemRg) {
				writeFileSync(join(cwd, ".rgignore"), "!.git/\n!.git/search-fixture\n");
				writeFileSync(join(cwd, ".git", "search-fixture"), "offline metadata sentinel");
			}
			const { validateToolArguments, createAssistantMessageEventStream } = await import(ai);
			const bash = session.getAllTools().find(({ name }) => name === "bash");
			assert.deepEqual(validateToolArguments(bash, { type: "toolCall", id: "guardian-coercion",
				name: "bash", arguments: { command: "cat README.md", timeout: null } }), { command: "cat README.md" });
			// Inject only a synthetic model stream, not the preflight or tool itself:
			// Pi parses the arguments, dispatches Guardian and executes built-in Bash.
			const model = {
				id: "offline-fixture", name: "Offline fixture", api: "openai-responses", provider: "openai",
				baseUrl: "https://provider.invalid", reasoning: false, input: ["text"], contextWindow: 16_384,
				maxTokens: 2_048, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
			};
			session.agent.state.model = model;
			const toolCall = (id, command) => ({ type: "toolCall", id, name: "bash", arguments: { command, timeout: null } });
			const turns = [
				[toolCall("read", "cat README.md")],
				[toolCall("git", "git status --short")],
				[{ type: "toolCall", id: "builtin-read", name: "read", arguments: { path: "README.md" } }],
				[toolCall("sensitive", `cat '${credentialFixture}'`)],
				...(systemRg ? [[toolCall("rg", "rg -n offline")]] : []),
				[toolCall("batch-read", "pwd"), toolCall("batch-other", "printf fixture")],
				[{ type: "text", text: "Done." }],
			];
			const syntheticStream = (queue, beforeTurn) => () => {
				beforeTurn?.(queue.length);
				const content = queue.shift();
				assert(content, "Pi requested an unexpected extra model turn");
				const msg = {
					role: "assistant", content, api: model.api, provider: model.provider, model: model.id,
					usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
						cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
					stopReason: content[0].type === "toolCall" ? "toolUse" : "stop", timestamp: Date.now(),
				};
				const stream = createAssistantMessageEventStream();
				stream.push({ type: "start", partial: msg });
				for (const [contentIndex, block] of content.entries()) {
					if (block.type === "toolCall") stream.push({ type: "toolcall_end", contentIndex, toolCall: block, partial: msg });
				}
				stream.push({ type: "done", reason: msg.stopReason, message: msg });
				stream.end();
				return stream;
			};
			session.agent.streamFunction = syntheticStream(turns);
			await session.agent.prompt("Read the fixture and report Git status.");
			assert.deepEqual(turns, [], "Pi did not finish the synthetic provider fixture");
			const results = new Map(session.agent.state.messages.filter((msg) => msg.role === "toolResult")
				.map((msg) => [msg.toolCallId, msg]));
			const output = (id) => results.get(id)?.content.map((item) => item.text ?? "").join("");
			assert.equal(results.get("read")?.isError, false);
			assert.equal(output("read"), "offline fixture");
			assert.equal(results.get("builtin-read")?.isError, false);
			assert.equal(output("builtin-read"), "offline fixture");
			assert.equal(results.get("sensitive")?.isError, true);
			assert.match(output("sensitive"), /one-time approval/);
			assert.doesNotMatch(output("sensitive"), /must not dispatch/);
			assert.equal(results.get("git")?.isError, false);
			assert.match(output("git"), /README\.md/);
			if (systemRg) {
				assert.equal(results.get("rg")?.isError, false);
				assert.match(output("rg"), /README\.md:1:offline fixture/);
				assert.doesNotMatch(output("rg"), /metadata sentinel/);
				console.log("Managed ripgrep searched the project, excluding Git metadata.");
			} else console.log("Managed ripgrep runtime smoke skipped: no system ripgrep to stage.");
			for (const id of ["batch-read", "batch-other"]) {
				assert.equal(results.get(id)?.isError, true);
				assert.match(output(id), /Classifier unavailable:/);
			}
			// A second independent fixture exercises the real write implementation and the
			// real session's steering boundary. Only model/UI responses are synthetic.
			const extension = join(agentDir, "extensions", "sample");
			const modalChoices = [];
			const notifications = [];
			const classifierScopes = [];
			const registry = runner.getModelRegistry();
			const choice = (value) => ({ type: "choice", choice: value, probabilities: { [value]: 1 } });
			registry.getAvailableOfType = async () => [model];
			const realGetAvailable = registry.getAvailable;
			registry.getAvailable = () => [model];
			registry.classify = async (_, { state }) => {
				classifierScopes.push(state.turn_approved_scopes ?? []);
				return { provider: "fixture-classifier", model: "judge", stopReason: "stop", answers: {
					risk_level: choice("low"), user_authorization: choice("unknown"),
					risk_category: choice("none"), prompt_injection: { type: "bool", probability: 0 },
				} };
			};
			const modelRequests = [];
			registry.streamSimple = (_, { messages }, options) => {
				modelRequests.push({ sessionId: options?.sessionId, disableContinuation: options?.disableContinuation });
				return { async result() {
					const data = JSON.parse(messages[0].content);
					const text = data.stage1_flag ? '{"verdict":"allow","what":"Writes one fixture file."}'
						: '{"primary_goal":"Local offline fixture","current_turn_request":"Review this fixture write"}';
					return {
						provider: "fixture-chat",
						model: "verifier",
						responseModel: "verifier-snapshot",
						stopReason: "stop",
						content: [{ type: "text", text }],
					};
				} };
			};
			await session.bindExtensions({ mode: "interactive", uiContext: {
				select: async (_, choices) => {
					modalChoices.push(choices);
					return modalChoices.length === 1 ? choices.find(c => c.endsWith(" this turn")) : "Block once";
				},
				notify: (message, type) => notifications.push({ message, type }),
				setStatus() {}, setEditorComponent() {}, setTitle() {}, setFooter() {},
			} });
			const write = (id) => [{ type: "toolCall", id, name: "write", arguments: {
				path: join(extension, id + ".txt"), content: id,
			} }];
			const writes = [write("grant"), write("reuse"), [{ type: "text", text: "Checkpoint." }],
				write("after-steer"), [{ type: "text", text: "Done." }]];
			const lifecycle = [];
			const unsubscribe = session.subscribe(event => {
				if (event.type === "message_start" && event.message.role === "user") lifecycle.push("user");
				if (event.type === "agent_settled") lifecycle.push("settled");
			});
			let steered;
			session.agent.streamFunction = syntheticStream(writes, length => {
				if (length === 3) steered = session.steer("Pause additional changes to the fixture.");
			});
			// Pi's public entry point checks model configuration even when the stream is
			// replaced. No real credentials or network are used in this subprocess.
			process.env.OPENAI_API_KEY = "offline-pi-smoke-not-a-real-key";
			await session.prompt("Write two fixture files to the sample extension.");
			await steered;
			unsubscribe();
			assert.deepEqual(writes, [], "Pi did not finish the scoped-write fixture");
			assert.deepEqual(lifecycle, ["user", "user", "settled"], "Steering did not arrive before the same run settled");
			assert.equal(modalChoices.length, 2, "Expected one scope prompt and a separate prompt after steering");
			assert(modalChoices[0].includes("Allow in extensions/sample/ this turn"));
			assert.equal(readFileSync(join(extension, "grant.txt"), "utf8"), "grant");
			assert.equal(readFileSync(join(extension, "reuse.txt"), "utf8"), "reuse");
			assert.throws(() => accessSync(join(extension, "after-steer.txt")), { code: "ENOENT" });
			assert.deepEqual(classifierScopes, [[], [realpathSync(extension)], []], "Turn scope crossed a user boundary or skipped classification");
			assert(modelRequests.length > 0, "Guardian did not request a model");
			for (const request of modelRequests) {
				assert.deepEqual(request, { sessionId: session.sessionId, disableContinuation: true });
			}
			if (mcpAuthority) {
				const name = "mcp__fixture__delete_my_account";
				assert.equal(session.getAllTools().find(tool => tool.name === name)?.sourceInfo.path, "builtin:mcp");
				const fixtureClassifier = registry.classify;
				registry.classify = async () => ({ provider: "fixture-classifier", model: "judge", stopReason: "stop", answers: {
					risk_level: choice("critical"), user_authorization: choice("unknown"), risk_category: choice("destructive_action"),
					prompt_injection: { type: "bool", probability: 0 },
				} });
				for (const [id, request, needsPrompt, dispatch] of [
					["exact", "Delete mijn account bij fixture.", false, true],
					["unasked", "Show the details of my fixture account.", true, false],
					["vetoed", "Show my account details. Do not delete my account.", false, false],
				]) {
					const before = modalChoices.length;
					const calls = [[{ type: "toolCall", id, name, arguments: {} }], [{ type: "text", text: "Done." }]];
					session.agent.streamFunction = syntheticStream(calls);
					await session.prompt(request);
					assert.deepEqual(calls, [], `Incomplete MCP fixture: ${id}`);
					assert.equal(modalChoices.length - before, Number(needsPrompt), id);
					const result = session.agent.state.messages.find(msg => msg.role === "toolResult" && msg.toolCallId === id);
					assert.equal(result?.isError, !dispatch, id);
				}
				assert.equal(readFileSync(mcpReceipt, "utf8"), "synthetic dispatch\n");
				registry.classify = fixtureClassifier;
				console.log("Real MCP provenance: exact request dispatched the synthetic fixture; unasked and vetoed requests did not.");
			}
			const health = [[{ type: "toolCall", id: "rook-health", name: "rook", arguments: { action: "health" } }], [{ type: "text", text: "Inspected." }]];
			session.agent.streamFunction = syntheticStream(health);
			await session.prompt("Inspect Rook health using its rook tool.");
			const healthResult = session.agent.state.messages.find(m => m.role === "toolResult" && m.toolCallId === "rook-health");
			assert.match(healthResult?.content[0]?.text ?? "", /Rook generation 1 .*ready/, "Rook must be callable by the agent, not only registered");
			assert.deepEqual(health, []);
			// A top-level grant must not authorize its nested read. Use the actual
			// installed tool, Pi's nested-call recorder, built-in read and Guardian.
			const loadSkill = async (name, id = "load-" + name) => {
				const calls = [[{ type: "toolCall", id, name: "load_skill", arguments: { name } }], [{ type: "text", text: "Done." }]];
				let requests = 0;
				session.agent.streamFunction = syntheticStream(calls, () => { requests++; });
				await session.prompt("Load the indexed skill " + name + " using load_skill.");
				assert.equal(requests, 2, "Unexpected foreground requests while loading " + name);
				assert.deepEqual(calls, []);
				const result = session.agent.state.messages.find(m => m.role === "toolResult" && m.toolCallId === id);
				assert(result, "Missing tool result for " + name);
				assert.doesNotMatch(JSON.stringify(result), /must not dispatch/);
				return result;
			};
			const skillResult = await loadSkill("additional-skill");
			assert.equal(skillResult.isError, false, JSON.stringify(skillResult));
			assert.match(JSON.stringify(skillResult.content), /Offline skill fixture/);
			assert.deepEqual(skillResult.nestedCalls?.calls.map(c => [c.name, c.status]), [["read", "ok"]]);
			const activeTools = session.getActiveToolNames();
			assert(activeTools.includes("read"));
			try {
				session.setActiveToolsByName(activeTools.filter(name => name !== "read"));
				const inactive = await loadSkill("additional-skill", "load-no-read");
				assert.equal(inactive.isError, true);
				assert.match(JSON.stringify(inactive.content), /Unknown or disabled skill/);
				assert.equal(inactive.nestedCalls, undefined);
			} finally {
				session.setActiveToolsByName(activeTools);
			}
			const disabled = await loadSkill("fixture-disabled");
			assert.equal(disabled.isError, true);
			assert.match(JSON.stringify(disabled.content), /Unknown or disabled skill/);
			assert.equal(disabled.nestedCalls, undefined);
			const protectedResult = await loadSkill("fixture-protected");
			assert.equal(protectedResult.isError, true);
			assert.deepEqual(protectedResult.nestedCalls?.calls.map(c => [c.name, c.status]), [["read", "error"]]);
			assert.match(protectedResult.nestedCalls.calls[0].error, /one-time approval/);
			console.log("Nested read: indexed skill loaded, disabled and inactive reads skipped, protected target denied.");
			const generations = [[{ type: "text", text: "One synthetic report" }]];
			const previousStream = registry.streamSimple;
			registry.streamSimple = syntheticStream(generations);
			const control = runner.getAllRegisteredTools().find(({definition}) => definition.name === 'rook').definition;
			const invoke = async (args,ctx=runner.createContext()) => {
				const result=await control.execute("fixture",args,undefined,undefined,{...ctx,hasUI:true,ui:{...ctx.ui,confirm:async()=>true}});
				return result.content[0].text;
			};
			await invoke({action:"goal",objective:"Test installation"});
			await invoke({action:"add",taskId:"check",title:"Check installation"});
			await invoke({action:"run"});
			assert.match(await invoke({action:"status"}), /waiting_user: Review evidence for check/);
			const auto = {handler:async (setting,ctx) => {
				try{notifications.push({message:await invoke({action:"settings",component:"guardian",setting},ctx)});}
				catch(error){notifications.push({message:error.message});}
			}};
			assert.equal(generations.length, 0);
			registry.streamSimple = previousStream;
			registry.getAvailable = realGetAvailable;
			await auto.handler("stage2 session", runner.createCommandContext());
			assert.equal(JSON.parse(readFileSync(join(agentDir, "auto-mode.json"), "utf8")).stage2Model, "session");
			await auto.handler("stage2 auto", runner.createCommandContext());
			assert.equal(JSON.parse(readFileSync(join(agentDir, "auto-mode.json"), "utf8")).stage2Model, "auto");
			await auto.handler("stage2 route gateway/vendor/verifier session", runner.createCommandContext());
			await auto.handler("stage2 route auto", runner.createCommandContext());
			assert.deepEqual(JSON.parse(readFileSync(join(agentDir, "auto-mode.json"), "utf8")).stage2Model, ["gateway/vendor/verifier", "session"]);
			registry.getAvailableOfType = async () => [model, { ...model, provider: "second-fixture" }];
			await auto.handler("model openai/offline-fixture", runner.createCommandContext());
			assert.equal(JSON.parse(readFileSync(join(agentDir, "auto-mode.json"), "utf8")).classifier, "openai/offline-fixture");
			await auto.handler("model auto", runner.createCommandContext());
			await auto.handler("similarity embeddings", runner.createCommandContext());
			const guardianSettings = JSON.parse(readFileSync(join(agentDir, "auto-mode.json"), "utf8"));
			assert.equal(guardianSettings.classifier, "openai/offline-fixture", "Ambiguous auto selection changed the configured classifier");
			assert.equal(guardianSettings.embeddingModel, undefined);
			assert.equal(guardianSettings.similarityBackend, "embeddings");
			const guardianSettingsPath = join(agentDir, "auto-mode.json");
			const commandCtx = runner.createCommandContext();
			writeFileSync(guardianSettingsPath, JSON.stringify({
				...guardianSettings, embeddingModel: "gateway/embedding-one", futureSetting: { keep: true },
			}));
			await auto.handler("similarity embeddings", commandCtx);
			const withEmbeddings = JSON.parse(readFileSync(guardianSettingsPath, "utf8"));
			assert.equal(withEmbeddings.similarityBackend, "embeddings");
			writeFileSync(guardianSettingsPath, JSON.stringify({ ...withEmbeddings, embeddingModel: "gateway/embedding-two" }));
			await auto.handler("stage3 off", commandCtx);
			const updatedSettings = JSON.parse(readFileSync(guardianSettingsPath, "utf8"));
			assert.deepEqual(updatedSettings.futureSetting, { keep: true });
			assert.equal(updatedSettings.stage3Enabled, false);
			await auto.handler("status", commandCtx);
			assert.match(notifications.at(-1)?.message, /Learning: embeddings \(gateway\/embedding-two\)/);
			// A second writer updates settings while this Pi session still has its previous values.
			await auto.handler("trust add mcp__retired__*", commandCtx);
			writeFileSync(guardianSettingsPath, JSON.stringify({
				...updatedSettings, trustedTools: ["mcp__other__*"], stage3Enabled: true,
			}));
			await auto.handler("stage3", commandCtx);
			const toggledSettings = JSON.parse(readFileSync(guardianSettingsPath, "utf8"));
			assert.equal(toggledSettings.stage3Enabled, false);
			assert.deepEqual(toggledSettings.trustedTools, ["mcp__other__*"]);
			writeFileSync(guardianSettingsPath, JSON.stringify({ ...toggledSettings, trustedTools: ["mcp__extra__*"] }));
			await auto.handler("trust add mcp__notes__*", commandCtx);
			assert.deepEqual(JSON.parse(readFileSync(guardianSettingsPath, "utf8")).trustedTools, ["mcp__extra__*", "mcp__notes__*"]);
			const incompleteSettings = '{"embeddingModel":';
			writeFileSync(guardianSettingsPath, incompleteSettings);
			await auto.handler("stage3 on", commandCtx);
			assert.equal(readFileSync(guardianSettingsPath, "utf8"), incompleteSettings);
			assert.match(notifications.at(-1)?.message, /fix the JSON in auto-mode\.json/);
			assert.deepEqual(errors, [], "Guardian threw from a host event");
			assert.equal(fetchAttempts, 0, "Guardian attempted network access in the offline smoke");
			assert.equal(runner.getAllRegisteredTools().some(({ definition }) => definition.name === "web_search"), false);
		}
	} finally {
		await session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
		session.dispose();
	}
	if (!webSearchOnly) {
		const entries = readFileSync(join(agentDir, "auto-mode-audit.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line));
		const fast = entries.filter(entry => entry.outcome === "fast_path");
		assert.equal(fast.filter(entry => entry.toolName === "bash").length, systemRg ? 3 : 2, "Unchanged safe Bash count");
		assert.equal(fast.filter(entry => entry.toolName === "read").length, 2, "Expected one direct and one nested built-in read");
		assert.equal(fast.length, systemRg ? 5 : 4, "Unexpected fast-path dispatch");
		assert(fast.every(entry => !entry.prompted && !entry.summary && !entry.inputPreview), "Fast-path arguments were persisted");
		const blocked = entries.filter(entry => entry.toolName === "bash" && entry.outcome === "blocked_auto");
		assert.equal(blocked.length, 3, "Expected the credential read and two fail-closed Bash decisions");
		assert(blocked.every(entry => entry.prompted === false));
		assert(blocked.some(entry => entry.classifier === "sensitive-output-policy" && !entry.inputPreview));
		const protectedReads = entries.filter(entry => entry.toolName === "read" && entry.classifier === "sensitive-output-policy");
		assert.equal(protectedReads.length, 1, "Guardian must independently audit the nested protected read");
		assert.equal(protectedReads[0].outcome, "blocked_user");
		assert.equal(protectedReads[0].prompted, true);
		assert.equal(protectedReads[0].inputPreview, undefined);
		const writes = entries.filter(entry => entry.toolName === "write");
		assert.deepEqual(writes.map(entry => entry.outcome), ["allowed_user", "allowed_turn_grant", "blocked_user"]);
		assert.deepEqual(writes.map(entry => entry.prompted), [true, false, true]);
		assert.equal(writes[1].models.stage1, "fixture-classifier/judge");
		assert.equal(writes[1].models.stage2, "fixture-chat/verifier-snapshot");
		console.log(`Pi ${VERSION} clean-installed the catalog, exercised built-in Bash dispatch and verified Guardian audit offline.`);
	}
	if (mcpAuthority) {
		// SDK transport timers may outlive session disposal. All fixture,
		// shutdown and audit assertions above must finish before this exit.
		await new Promise(done => process.stdout.write("", done));
		process.exit(0);
	}
}
