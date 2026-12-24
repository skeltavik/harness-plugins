import type { McpStatus } from "@earendil-works/pi-roam/v1/mcp";

type Server = {
  readonly name: string;
  readonly status: Pick<McpStatus, "kind">;
};

export function mcpSummary(servers: readonly Server[], names: readonly string[]) {
  // File names repeat across locations. Prefer a managed status for an exact
  // match without collapsing distinct managed connections with the same name.
  const files = new Set(names);
  let connected = 0;
  let failed = false;
  for (const { name, status } of servers) {
    files.delete(name);
    if (status.kind === "connected") connected++;
    if (status.kind === "failed") failed = true;
  }
  // The file hook lists names, not health: don't imply 0/0 or all green.
  const count = servers.length + files.size;
  const tone = failed
    ? "low"
    : connected < servers.length
      ? "warn"
      : files.size || !count
        ? undefined
        : "ok";
  return {
    files: [...files],
    count,
    tone,
    trigger: files.size || !count ? "MCP" : `${connected}/${count}`,
  };
}
