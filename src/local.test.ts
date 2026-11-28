import { expect, test } from "bun:test";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { __test } from "./index.ts";

test("Stage 1 resolves Pi classifiers only, without silently switching an explicit model", async () => {
  const ctx = {
    modelRegistry: {
      getAvailableOfType: async (type: string) => {
        expect(type).toBe("classifier");
        return [
          { provider: "openrouter", id: "vendor/judge", api: "systemone" },
          { provider: "openai", id: "gpt-6-luna", api: "openai-decisions" },
        ];
      },
    },
  } as unknown as ExtensionContext;
  await expect(__test.resolveActiveClassifier(ctx, "openrouter/vendor/judge")).resolves.toMatchObject({
    kind: "registry", spec: "openrouter/vendor/judge",
  });
  await expect(__test.resolveActiveClassifier(ctx, "auto")).resolves.toMatchObject({ kind: "registry" });
  await expect(__test.resolveActiveClassifier(ctx, "missing/judge")).rejects.toThrow("Classifier unavailable in Pi");
});
