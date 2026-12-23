import type { Meter } from "./contract.ts";

function record(v: unknown): Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : {};
}
function positive(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v) && v > 0;
}
function resetTime(win: Record<string, unknown>, now: number) {
  const raw = win.reset_at ?? win.resets_at ?? win.resetAt ?? win.resetsAt;
  const time = positive(raw)
    ? raw * (raw < 1e11 ? 1000 : 1)
    : typeof raw === "string"
      ? Date.parse(raw)
      : positive(win.reset_after_seconds)
        ? now + 1000 * win.reset_after_seconds
        : NaN;
  return time > now && time < now + 366 * 86400000
    ? Math.round(time)
    : undefined;
}

export function parseUsage(
  id: string,
  payload: unknown,
  now = Date.now(),
): Meter[] {
  const meters: Meter[] = [];
  function add(row: unknown, fallback: Meter["period"], duration?: number) {
    const win = record(row);
    const used = id === "openai-codex" ? win.used_percent : win.percent;
    if (typeof used !== "number" || !Number.isFinite(used) || used < 0) return;
    const raw = win.limit_window_seconds;
    const seconds =
      positive(raw) && raw < 366 * 86400 ? Math.round(raw) : duration;
    const reset = resetTime(win, now);
    const period =
      seconds === 604800
        ? "week"
        : seconds && seconds < 86400
          ? "clock"
          : fallback;
    meters.push({
      period,
      left: Math.max(0, 100 - used),
      ...(seconds ? { seconds } : {}),
      ...(reset ? { reset } : {}),
    });
  }
  if (id === "openai-codex") {
    const limits = record(record(payload).rate_limit);
    add(limits.primary_window, "short");
    add(limits.secondary_window, "long");
  }
  if (id === "opencode-go") {
    const limits = record(record(payload).usage);
    add(limits.rolling, "clock", 18000);
    add(limits.weekly, "week", 604800);
    add(limits.monthly, "month");
  }
  return meters;
}
