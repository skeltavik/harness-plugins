import {
  arr,
  int,
  method,
  opt,
  obj,
  oneOf,
  Session,
  SessionId,
  type Static,
  str,
} from "@earendil-works/pi-roam/v1";
import { asyncWorkloads } from "./plugin.ts";

export const JobView = obj({
  id: str(),
  kind: oneOf("shell", "tool", "agent"),
  status: oneOf("queued", "running", "done", "failed", "cancelled", "interrupted"),
  label: str(),
  start: int(),
  end: opt(int()),
  exitCode: opt(int()),
});
export type JobView = Static<typeof JobView>;

export const Jobs = asyncWorkloads.remote("jobs", {
  version: 3,
  params: { session: SessionId },
  hostAddress: ({ session }) => Session({ session }),
  admission: obj({}),
  state: { items: arr(JobView) },
  methods: { output: method(str({ pattern: "^[a-f0-9]{10}$" }), str()) },
  // Output need not be in the transcript. Only someone who can ask the
  // agent to show it can fetch it directly, never a read-only spectator.
  ticks: { read: { gives: ["items"] }, send: { gives: ["output"] } },
});
