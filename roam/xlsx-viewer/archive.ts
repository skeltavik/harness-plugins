// A Git catalog is loaded without node_modules. Only open the XML parts needed
// by the viewer, using the browser's DEFLATE implementation (no workers/CDN).
export const maxBytes = 16 * 1024 * 1024;
export class SizeLimit extends Error {}

async function inflate(data: Uint8Array, size: number) {
	const reader = new Blob([new Uint8Array(data)])
		.stream()
		.pipeThrough(new DecompressionStream("deflate-raw"))
		.getReader();
	const output = new Uint8Array(size);
	let offset = 0;
	try {
		for (;;) {
			const { done, value } = await reader.read();
			if (done) break;
			if (offset + value.length > size) throw new SizeLimit();
			output.set(value, offset);
			offset += value.length;
		}
		if (offset !== size) throw Error("Incomplete ZIP member");
		return output;
	} finally {
		await reader.cancel();
	}
}

// Standard single-disk XLSX (ZIP32). The central directory also covers writers
// that emit the size after the compressed bytes in a data descriptor.
export async function partsOf(bytes: Uint8Array) {
	if (bytes.length > maxBytes) throw new SizeLimit();
	const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const u16 = (i: number) => data.getUint16(i, true),
		u32 = (i: number) => data.getUint32(i, true);
	let end = bytes.length - 22;
	const min = Math.max(0, end - 65535);
	while (end >= min && (u32(end) !== 0x06054b50 || end + 22 + u16(end + 20) !== bytes.length)) end--;
	if (end < min || u32(end + 4) !== 0) throw Error("Invalid ZIP");
	const count = u16(end + 10);
	let pos = u32(end + 16),
		total = 0,
		files = 0;
	if (count > 10000) throw new SizeLimit();
	const xml: Record<string, Uint8Array> = Object.create(null),
		decoder = new TextDecoder();
	for (let i = 0; i < count; i++) {
		if (pos + 46 > end || u32(pos) !== 0x02014b50) throw Error("Directory");
		const entry = pos,
			len = u16(pos + 28);
		pos += 46 + len + u16(entry + 30) + u16(entry + 32);
		if (pos > end) throw Error("Name");
		const name = decoder.decode(bytes.subarray(entry + 46, entry + 46 + len));
		if (
			!/^xl\/(?:workbook\.xml|_rels\/workbook\.xml\.rels|sharedStrings\.xml|styles\.xml|worksheets\/[^/]+\.xml)$/.test(
				name,
			)
		)
			continue;
		const method = u16(entry + 10),
			compressed = u32(entry + 20),
			size = u32(entry + 24),
			local = u32(entry + 42);
		total += size;
		if (total > 48 * 1024 * 1024 || size > maxBytes || ++files > 512) throw new SizeLimit();
		if (xml[name] || u16(entry + 8) & 1 || u32(local) !== 0x04034b50) throw Error("Invalid member");
		const offset = local + 30 + u16(local + 26) + u16(local + 28);
		if (offset + compressed > u32(end + 16)) throw Error("Truncated");
		const raw = bytes.subarray(offset, offset + compressed);
		if (method === 0 && compressed === size) xml[name] = raw;
		else if (method === 8) xml[name] = await inflate(raw, size);
		else throw Error("Unsupported compression");
	}
	return xml;
}
