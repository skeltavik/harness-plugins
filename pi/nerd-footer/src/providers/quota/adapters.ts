import { codexUsage } from "./codex.ts";
import { copilotUsage } from "./copilot.ts";
import { kimiCodingUsage } from "./kimi-coding.ts";
import { openCodeGoUsage } from "./opencode-go.ts";
import type { ProviderUsageAdapter } from "./tracker.ts";

export const USAGE_ADAPTERS: readonly ProviderUsageAdapter[] = [copilotUsage, codexUsage, kimiCodingUsage, openCodeGoUsage];
