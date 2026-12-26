import {
  arr,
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
});
export type JobView = Static<typeof JobView>;

export const Jobs = asyncWorkloads.remote("jobs", {
  version: 2,
  params: { session: SessionId },
  hostAddress: ({ session }) => Session({ session }),
  admission: obj({}),
  state: { active: arr(JobView) },
  ticks: { read: { gives: ["active"] } },
});
