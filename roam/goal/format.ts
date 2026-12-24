export function elapsed(ms: number) {
  const seconds = Math.floor(ms / 1000);
  if (seconds < 60) return seconds + "s";
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return minutes + "m";
  return Math.floor(minutes / 60) + "h" + (minutes % 60 ? " " + minutes % 60 + "m" : "");
}

export function tokens(n: number) {
  if (n >= 1_000_000) return Math.round(n / 100_000) / 10 + "M";
  if (n >= 1_000) return Math.round(n / 100) / 10 + "K";
  return String(n);
}
