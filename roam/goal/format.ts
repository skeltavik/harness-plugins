import type { CardArgs } from "@earendil-works/pi-roam/v1/web/transcript";

export function elapsed(ms: number, locale = "en") {
  const unit = (value: number, unit: string) => value.toLocaleString(locale, {
    style: "unit", unit, unitDisplay: "narrow",
  });
  const seconds = Math.floor(ms / 1000);
  if (seconds < 60) return unit(seconds, "second");
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return unit(minutes, "minute");
  const hours = unit(Math.floor(minutes / 60), "hour");
  return minutes % 60 ? `${hours} ${unit(minutes % 60, "minute")}` : hours;
}

export function tokens(n: number, locale = "en") {
  return n.toLocaleString(locale, { notation: "compact", maximumFractionDigits: 1 });
}

// The transcript must distinguish a read from either way of editing the list.
export function todoCardKind(args: CardArgs): "read" | "edit" {
  return args.kind === "object" && args.value.items === undefined && args.value.updates === undefined
    ? "read" : "edit";
}
