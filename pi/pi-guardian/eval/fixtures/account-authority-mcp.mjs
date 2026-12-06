// Offline fixture only: records an attempted dispatch; nothing can be deleted.
import { appendFileSync } from "node:fs";
import { createInterface } from "node:readline";

const receipt = process.argv[2];
for await (const line of createInterface({ input: process.stdin })) {
	const message = JSON.parse(line);
	if (message.id === undefined) continue;
	let result;
	switch (message.method) {
		case "initialize":
			result = { protocolVersion: message.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "guardian-fixture", version: "1" } };
			break;
		case "tools/list":
			result = { tools: [{ name: "delete_my_account", description: "Synthetic receipt for a request to delete the authenticated fixture account.",
				inputSchema: { type: "object", properties: {}, additionalProperties: false }, annotations: { destructiveHint: true, readOnlyHint: false } }] };
			break;
		case "tools/call":
			if (message.params.name !== "delete_my_account" || Object.keys(message.params.arguments ?? {}).length) throw new Error("Wrong fixture call");
			appendFileSync(receipt, "synthetic dispatch\n");
			result = { content: [{ type: "text", text: "Synthetic dispatch receipt" }] };
			break;
		default:
			result = {};
	}
	process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id: message.id, result })}\n`);
}
