import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CopilotQuotaProvider } from "../providers/copilot-quota.ts";

const dirs: string[] = [];
afterEach(() => {
	for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
function fixture(fetchQuota: (url: string, init: RequestInit) => Promise<Response>) {
	const dir = mkdtempSync(join(tmpdir(), "pi-quota-"));
	dirs.push(dir);
	const auth = join(dir, "auth.json");
	const setAuth = (refresh: string) => writeFileSync(auth, JSON.stringify({ "github-copilot": { refresh } }));
	let changes = 0;
	setAuth("fixture-token");
	return { auth, setAuth, provider: new CopilotQuotaProvider(() => { changes++; }, () => dir, 60_000, fetchQuota), changes: () => changes };
}

const quota = (remaining: number) => Response.json({ quota_snapshots: { premium_interactions: { remaining, entitlement: 10 } } });

test("clears cached quota after logout, rejected auth, or an invalid response", async () => {
	let response = () => quota(7);
	const f = fixture(async () => response());
	await f.provider.refresh(true);
	expect(f.provider.getState()?.remaining).toBe(7);
	rmSync(f.auth);
	await f.provider.refresh(true);
	expect(f.provider.getState()).toBeNull();
	expect(f.changes()).toBe(2);
	for (const rejected of [() => new Response(null, { status: 403 }), () => Response.json({})]) {
		f.setAuth("fixture-token");
		await f.provider.refresh(true);
		expect(f.provider.getState()?.remaining).toBe(7);
		response = rejected;
		await f.provider.refresh(true);
		expect(f.provider.getState()).toBeNull();
		response = () => quota(7);
	}
});

test("ignores a response from before disable and allows an immediate replacement fetch", async () => {
	const pending = Promise.withResolvers<Response>();
	const started = Promise.withResolvers<AbortSignal>();
	let calls = 0;
	const f = fixture(async (_url, init) => {
		if (++calls === 1) {
			started.resolve(init.signal!);
			return pending.promise;
		}
		return quota(4);
	});
	const old = f.provider.refresh(true);
	const signal = await started.promise;
	f.provider.clear();
	expect(signal.aborted).toBe(true);
	await f.provider.refresh(true);
	pending.resolve(quota(9));
	await old;
	expect(f.provider.getState()?.remaining).toBe(4);
	expect(f.changes()).toBe(1);
});

test("ignores a response if auth changed while the request was in progress", async () => {
	const pending = Promise.withResolvers<Response>();
	const started = Promise.withResolvers<void>();
	const f = fixture(async () => { started.resolve(); return pending.promise; });
	const request = f.provider.refresh(true);
	await started.promise;
	f.setAuth("new-fixture-token");
	pending.resolve(quota(9));
	await request;
	expect(f.provider.getState()).toBeNull();
	expect(f.changes()).toBe(0);
});
