import { parentPort } from "node:worker_threads";
import { appendBoundedLine } from "./state-file.ts";

parentPort.on("message", ({ path, line, maxBytes }) => {
	try {
		appendBoundedLine(path, line, maxBytes);
		parentPort.postMessage(true);
	} catch {
		// Never include private audit data or a filesystem path in an error message.
		parentPort.postMessage(false);
	}
});
