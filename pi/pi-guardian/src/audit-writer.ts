import { Worker } from "node:worker_threads";

type RecordToWrite = { path: string; line: string; maxBytes: number; bytes: number; settled?: (written: boolean) => void };
const QUEUE_LIMIT = 128;
const BYTE_LIMIT = 512 * 1024;
const FLUSH_MS = 5500;

/** One ordered writer per extension instance. Only redacted telemetry belongs here. */
export class AuditWriter {
	private worker: Worker | undefined;
	private readonly queued: RecordToWrite[] = [];
	private pending: RecordToWrite | undefined;
	private bytes = 0;
	private closed = false;
	private readonly waiters = new Set<() => void>();

	constructor(private readonly onFailure: (reason: string) => void, private readonly onSuccess?: () => void) {}

	enqueue(path: string, line: string, maxBytes: number, settled?: (written: boolean) => void): void {
		if (this.closed) { settled?.(false); return; }
		const bytes = Buffer.byteLength(line) + 1;
		if (this.queued.length + Number(Boolean(this.pending)) >= QUEUE_LIMIT || this.bytes + bytes > BYTE_LIMIT) {
			this.onFailure("audit queue full");
			settled?.(false);
			return;
		}
		this.queued.push({ path, line, maxBytes, bytes, settled });
		this.bytes += bytes;
		if (!this.pending) this.sendNext();
	}

	private sendNext(): void {
		const next = this.queued.shift();
		if (!next) {
			this.worker?.unref();
			for (const resolve of this.waiters) resolve();
			return;
		}
		this.pending = next;
		try {
			const worker = this.worker ??= this.startWorker();
			worker.ref();
			// The observer is local-only; workers receive only the existing record.
			const { settled: _settled, ...record } = next;
			worker.postMessage(record);
		} catch {
			this.discard("worker could not start");
		}
	}

	private startWorker(): Worker {
		const worker = new Worker(new URL("./audit-worker.mjs", import.meta.url), {
			argv: [],
			execArgv: [],
			env: {},
		});
		worker.on("message", (written: boolean) => {
			if (this.worker !== worker || !this.pending) return;
			const record = this.pending;
			this.bytes -= record.bytes;
			this.pending = undefined;
			record.settled?.(written);
			if (!written) this.onFailure("write failed");
			else this.onSuccess?.();
			this.sendNext();
		});
		worker.on("error", () => {
			if (this.worker === worker) this.discard("worker failed");
		});
		worker.on("exit", () => {
			if (this.worker === worker) this.discard("worker exited");
		});
		return worker;
	}

	private discard(reason: string): void {
		if (this.pending || this.queued.length) this.onFailure(reason);
		this.pending?.settled?.(false);
		for (const record of this.queued) record.settled?.(false);
		this.pending = undefined;
		this.queued.length = 0;
		this.bytes = 0;
		const worker = this.worker;
		this.worker = undefined;
		void worker?.terminate().catch(() => {});
		for (const resolve of this.waiters) resolve();
	}

	async flush(): Promise<boolean> {
		if (!this.pending) return true;
		return new Promise((resolve) => {
			const done = () => {
				clearTimeout(timer);
				this.waiters.delete(done);
				resolve(true);
			};
			const timer = setTimeout(() => {
				this.waiters.delete(done);
				resolve(false);
			}, FLUSH_MS);
			this.waiters.add(done);
		});
	}

	async close(): Promise<void> {
		this.closed = true;
		if (!await this.flush()) this.discard("audit flush timed out");
		const worker = this.worker;
		this.worker = undefined;
		await worker?.terminate().catch(() => {});
	}
}
