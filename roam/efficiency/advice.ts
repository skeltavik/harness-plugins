import type { ModelChoice, ThinkingLevel } from "@earendil-works/pi-roam/v1/harness";
import type { ModelInfo, ProviderRows } from "@earendil-works/pi-roam/v1/providers";

// A narrow allowlist rather than "short means easy". No draft storage,
// inference call, clipboard access, or inspection of attachments.
export function simple(draft: readonly unknown[]): boolean {
  const value = draft[0];
  if (draft.length !== 1 || typeof value !== "string" || value.length > 240) return false;
  const text = value.trim();
  if (/[\r\n`{}<>;@]|:\/\/|\b(?:security|beveiliging|password|wachtwoord|medical|medisch|legal|juridisch|deploy|audit|code|script|analyse|analy[sz]e|debug|test|max|high|model)\b/i.test(text)) return false;
  return /^(?:(?:what is|wat is|bereken|calculate) )?\d{1,8} ?[-+*/×] ?\d{1,8}\??$/i.test(text) ||
    /^(?:(?:translate (?:to|into)|vertaal (?:naar|in)) [\p{L}-]{2,20}|fix spelling|correct spelling|verbeter (?:de )?spelling|corrigeer spelling):\s*\S.{2,}$/iu.test(text);
}

function reliable(model: ModelInfo) {
  const { input, output, cacheRead, cacheWrite } = model.cost;
  return Number.isSafeInteger(model.contextWindow) && model.contextWindow > 0 &&
    input > 0 && output > 0 && [input, output, cacheRead, cacheWrite].every(n => Number.isFinite(n) && n >= 0);
}

function dominates(a: ModelInfo, b: ModelInfo) {
  return a.model !== b.model && reliable(a) && a.contextWindow >= b.contextWindow &&
    a.reasoning === b.reasoning && a.cost.input < b.cost.input && a.cost.output < b.cost.output &&
    a.cost.cacheRead <= b.cost.cacheRead && a.cost.cacheWrite <= b.cost.cacheWrite;
}

export type History = "empty" | number | undefined;

// Only called for whitelisted drafts. Prefer preserving the model, especially
// after the first request (switching can forfeit cache and tool continuity).
export function recommend(choice: ModelChoice, providers: readonly ProviderRows[], history: History): ModelChoice | undefined {
  const models = providers.find(p => p.provider === choice.provider)?.models;
  const current = models?.find(m => m.model === choice.model);
  if (!models || !current || !current.thinkingLevels.includes(choice.thinking)) return;
  if (history === undefined || (history !== "empty" &&
    (!Number.isSafeInteger(history) || history <= 0 || !(history <= Math.min(32000, current.contextWindow / 4))))) return;
  const lighter: ThinkingLevel | undefined = choice.thinking === "max" || choice.thinking === "xhigh" ? "high"
    : choice.thinking === "high" ? "medium" : undefined;
  if (lighter && current.reasoning && current.thinkingLevels.includes(lighter)) return { ...choice, thinking: lighter };
  if (history !== "empty" || !reliable(current)) return;
  const candidates = models.filter(m => dominates(m, current) && m.thinkingLevels.includes(choice.thinking));
  const next = candidates.sort((a, b) => a.cost.input - b.cost.input || a.cost.output - b.cost.output ||
    a.model.localeCompare(b.model))[0];
  return next ? { ...choice, model: next.model } : undefined;
}
