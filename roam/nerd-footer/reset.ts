import type { Snapshot, Redemption } from "./contract.ts";
import { creditsURL } from "./endpoints.ts";

type Offer = NonNullable<Snapshot["offer"]>;
type Request = (url: string, body?: string) => Promise<Response>;

function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object"
    ? (value as Record<string, unknown>)
    : {};
}
function count(value: unknown) {
  const n = record(value).available_count;
  return typeof n === "number" && Number.isSafeInteger(n) && n > 0 ? n : 0;
}

// Only offer a named, saved Codex reset. No inferred credit, paid fallback, or raw provider metadata.
export function selectOffer(
  details: unknown,
  now = Date.now(),
): Offer | undefined {
  const { credits } = record(details);
  const available = count(details);
  if (!available || !Array.isArray(credits)) return;
  let best: Offer | undefined;
  for (const entry of credits) {
    const { id, reset_type, status, expires_at } = record(entry);
    if (
      reset_type !== "codex_rate_limits" ||
      status !== "available" ||
      typeof id !== "string" ||
      !id.trim() ||
      id.length > 512
    )
      continue;
    const expires =
      expires_at == null
        ? undefined
        : typeof expires_at === "string"
          ? Date.parse(expires_at)
          : NaN;
    if (expires !== undefined && !(expires > now)) continue;
    if (!best || (expires ?? Infinity) < (best.expires ?? Infinity))
      best = { id, available, ...(expires ? { expires } : {}) };
  }
  return best;
}

async function current(request: Request) {
  const response = await request(creditsURL);
  if (!response.ok) {
    await response.body?.cancel();
    throw Error("Reset details unavailable");
  }
  return selectOffer(await response.json());
}
export async function readOffer(usage: unknown, request: Request) {
  if (!count(record(usage).rate_limit_reset_credits)) return;
  // Detail failures must not hide valid usage windows.
  return current(request).catch(() => undefined);
}
// The same first-party codes as codex-rs/backend-client/src/client/rate_limit_resets.rs.
export async function redeem(
  request: Request,
  id: string,
  attempt: string,
): Promise<Redemption> {
  // Check again under the currently authorized account. Never substitute another reset.
  const offer = await current(request);
  if (offer?.id !== id) return "changed";
  const response = await request(
    creditsURL + "/consume",
    JSON.stringify({ credit_id: id, redeem_request_id: attempt }),
  );
  if (!response.ok) {
    await response.body?.cancel();
    return "uncertain";
  }
  switch (record(await response.json()).code) {
    case "reset":
    case "already_redeemed":
      return "redeemed";
    case "no_credit":
      return "changed";
    case "nothing_to_reset":
      return "ineligible";
    default:
      return "uncertain";
  }
}
