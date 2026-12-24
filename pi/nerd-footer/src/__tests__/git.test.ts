import { expect, test } from "bun:test";
import { GitStatusProvider } from "../providers/git.ts";

const clean = "# branch.ab +0 -0\n";
const dirty = clean + "? new.txt\n";

function harness() {
	const calls: { cwd: string; done: (err: Error | null, stdout: string) => void }[] = [];
	const changes: unknown[] = [];
	const provider = new GitStatusProvider(
		() => changes.push(provider.getState()),
		60_000,
		(cwd, done) => calls.push({ cwd, done }),
	);
	return { provider, calls, changes };
}

test("a burst coalesces into one in-flight status and one trailing refresh", () => {
	const { provider, calls, changes } = harness();
	for (let i = 0; i < 100; i++) provider.refresh("/repo");
	expect(calls).toHaveLength(1);
	calls[0].done(null, clean);
	expect(calls).toHaveLength(2);
	calls[1].done(null, dirty);
	expect(calls).toHaveLength(2);
	expect(changes).toHaveLength(2);
	expect(provider.getState()?.untracked).toBe(1);
});

test("changes during the trailing refresh still trigger a fresh status", () => {
	const { provider, calls, changes } = harness();
	provider.refresh("/repo");
	provider.refresh("/repo");
	calls[0].done(null, clean);
	provider.refresh("/repo");
	calls[1].done(null, clean);
	expect(calls).toHaveLength(3);
	calls[2].done(null, dirty);
	expect(changes).toHaveLength(2);
});

test("a directory switch ignores the previous status and queries the latest directory", () => {
	const { provider, calls, changes } = harness();
	provider.refresh("/first");
	provider.refresh("/intermediate");
	provider.refresh("/last");
	calls[0].done(null, dirty);
	expect(changes).toHaveLength(0);
	expect(calls.map(c => c.cwd)).toEqual(["/first", "/last"]);
	calls[1].done(null, clean);
	expect(provider.getState()?.untracked).toBe(0);
});

test("clear invalidates a late result and cancels outstanding trailing refresh", () => {
	const { provider, calls, changes } = harness();
	provider.refresh("/repo");
	provider.refresh("/repo");
	provider.clear();
	calls[0].done(null, dirty);
	expect(calls).toHaveLength(1);
	expect(changes).toHaveLength(0);
	expect(provider.getState()).toBeNull();
});

test("stop waits for the current child without publishing it or starting a queued refresh", async () => {
	const { provider, calls, changes } = harness();
	provider.refresh("/repo");
	provider.refresh("/repo");
	let stopped = false;
	const stopping = Promise.resolve(provider.stop()).then(() => { stopped = true; });
	await Promise.resolve();
	expect(stopped).toBe(false);

	calls[0].done(null, dirty);
	await stopping;
	expect(stopped).toBe(true);
	expect(calls).toHaveLength(1);
	expect(changes).toHaveLength(0);
});

test("a synchronous launch failure cannot leave shutdown waiting for a callback", async () => {
	const provider = new GitStatusProvider(() => {}, 60_000, () => {
		throw new Error("launch failed");
	});
	expect(() => provider.refresh()).toThrow("launch failed");
	await provider.stop();
});

test("restart while a previous child is running ignores its result", () => {
	const { provider, calls, changes } = harness();
	try {
		provider.start("/repo");
		provider.start("/repo");
		calls[0].done(null, dirty);
		expect(changes).toHaveLength(0);
		expect(calls).toHaveLength(2);
		calls[1].done(null, clean);
		expect(provider.getState()?.untracked).toBe(0);
	} finally {
		provider.stop();
	}
});

test("an error clears the old state and does not lose a pending refresh", () => {
	const { provider, calls, changes } = harness();
	provider.refresh("/repo");
	calls[0].done(null, dirty);
	provider.refresh("/repo");
	provider.refresh("/repo");
	calls[1].done(new Error("timeout"), "");
	expect(provider.getState()).toBeNull();
	expect(calls).toHaveLength(3);
	calls[2].done(null, clean);
	expect(changes).toHaveLength(3);
	expect(provider.getState()?.untracked).toBe(0);
});
