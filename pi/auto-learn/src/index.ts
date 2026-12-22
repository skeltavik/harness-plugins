import { createRequire } from "node:module";
import { getAgentDir, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import type { EmbeddingAdapters } from "./pi-embeddings.ts";
import type { FeedbackBindings } from "./pi-feedback.ts";

// Pi supplies a synchronous, reload-scoped resolver. Its async loader instead
// delegates .mjs imports to the process-wide ESM cache. Keep the whole graph
// behind this boundary so even transitive helpers reload with the adapter.
// Native Node tests and evaluations have no injected require.
const load = typeof require === "function" ? require : createRequire(import.meta.url);
const extension: typeof import("./extension.ts") = load("./extension.ts");

// Keep SDK and schema imports on Pi's normal host-module resolution path.
export default function autoLearn(
  pi: ExtensionAPI, agentDir = getAgentDir(), embeddings?: EmbeddingAdapters,
  feedbackBindings?: FeedbackBindings, promotionProjects?: readonly string[],
) {
  return extension.register(Type, pi, agentDir, embeddings, feedbackBindings, promotionProjects);
}
