import { randomUUID } from "node:crypto";
import { appendFileSync, closeSync, fstatSync, mkdirSync, openSync, readSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";

/** Serialize synchronous actions on a separate inode that survives replacement of the state file. */
export function withStateLock<T>(path: string, action: () => T): T {
	mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
	const lockPath = `${path}.lock.sqlite`;
	try {
		closeSync(openSync(lockPath, "wx", 0o600));
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
	}
	const lock = new DatabaseSync(lockPath);
	try {
		lock.exec("PRAGMA busy_timeout = 5000; BEGIN IMMEDIATE");
		return action();
	} finally {
		lock.close();
	}
}

function writeReplacement(path: string, parts: readonly (string | Buffer)[]): void {
	const dir = dirname(path);
	mkdirSync(dir, { recursive: true, mode: 0o700 });
	const scratch = join(dir, `.pi-guardian-${randomUUID()}.tmp`);
	const fd = openSync(scratch, "wx", 0o600);
	try {
		try {
			for (const part of parts) writeFileSync(fd, part);
		} finally {
			closeSync(fd);
		}
		renameSync(scratch, path);
	} catch (error) {
		rmSync(scratch, { force: true });
		throw error;
	}
}

export function replaceStateFile(path: string, content: string): void {
	writeReplacement(path, [content]);
}

const newline = 0x0a;

function readExactly(fd: number, buffer: Buffer, position: number, length = buffer.length): void {
	let offset = 0;
	while (offset < length) {
		const count = readSync(fd, buffer, offset, length - offset, position + offset);
		if (count === 0) throw new Error("State log ended unexpectedly");
		offset += count;
	}
}

function lastLineEnd(fd: number, end: number): number {
	const block = Buffer.allocUnsafe(Math.min(end, 64 * 1024));
	while (end > 0) {
		const length = Math.min(end, block.length);
		const start = end - length;
		readExactly(fd, block, start, length);
		const index = block.lastIndexOf(newline, length - 1);
		if (index !== -1) return start + index + 1;
		end = start;
	}
	return 0;
}

function recentLines(fd: number, end: number, room: number): Buffer {
	// Read one byte before the budget to recognize a record that fits exactly.
	const tail = Buffer.allocUnsafe(room > 0 ? Math.min(end, room + 1) : 0);
	readExactly(fd, tail, end - tail.length);
	if (tail.length <= room) return tail;
	const boundary = tail.indexOf(newline);
	return tail.subarray(boundary === -1 ? tail.length : boundary + 1);
}

export function appendBoundedLine(path: string, line: string, maxBytes: number): void {
	if (!line || line.includes("\n")) throw new Error("Expected a single serialized state log record");
	const room = maxBytes - Buffer.byteLength(line) - 1;
	if (!Number.isSafeInteger(maxBytes) || room < 0) throw new RangeError("State log record exceeds byte limit");
	const record = `${line}\n`;
	withStateLock(path, () => {
		const fd = openSync(path, "a+", 0o600);
		let parts: (string | Buffer)[] = [record];
		try {
			const size = fstatSync(fd).size;
			const lastByte = Buffer.allocUnsafe(1);
			if (size > 0) readExactly(fd, lastByte, size - 1);
			const terminated = size === 0 || lastByte[0] === newline;
			if (terminated && size <= room) {
				appendFileSync(fd, record);
				return;
			}
			if (room > 0) {
				const end = terminated ? size : lastLineEnd(fd, size - 1);
				let finalLine: Buffer | undefined;
				if (!terminated && size - end < room) {
					const candidate = Buffer.allocUnsafe(size - end + 1);
					readExactly(fd, candidate, end, candidate.length - 1);
					candidate[candidate.length - 1] = newline;
					try {
						JSON.parse(candidate.toString("utf8"));
						finalLine = candidate;
					} catch {
						// An interrupted append may leave a partial final record.
					}
				}
				const tail = recentLines(fd, end, room - (finalLine?.length ?? 0));
				parts = finalLine ? [tail, finalLine, record] : [tail, record];
			}
		} finally {
			closeSync(fd);
		}
		writeReplacement(path, parts);
	});
}
