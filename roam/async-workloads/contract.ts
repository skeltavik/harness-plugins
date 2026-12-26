import {
  arr,
  bool,
  int,
  method,
  obj,
  oneOf,
  opt,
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
  wake: bool(),
  created: int(),
  started: opt(int()),
  finished: opt(int()),
  exitCode: opt(int()),
});
export type JobView = Static<typeof JobView>;

export const Jobs = asyncWorkloads.remote("jobs", {
  version: 1,
  params: { session: SessionId },
  hostAddress: ({ session }) => Session({ session }),
  admission: obj({}),
  methods: { list: method(obj({}), arr(JobView)) },
});
