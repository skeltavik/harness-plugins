import { int, method, nul, obj, oneOf, Session, SessionId, type Static, str, union } from "@earendil-works/pi-roam/v1";
import { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { goal } from "./plugin.ts";

const Meter = obj({
  objective: str(), status: oneOf("active", "paused", "blocked", "complete", "budget"),
  used: int(), budget: union([nul(), int()]), rounds: int(),
});
export type Meter = Static<typeof Meter>;

export const GoalStatus = goal.remote("status", {
  version: 2,
  params: { session: SessionId, conversation: ConversationKey },
  hostAddress: ({ session }) => Session({ session }),
  admission: obj({}),
  methods: { inspect: method(obj({}), union([nul(), Meter])) },
  ticks: { read: { gives: ["inspect"] } },
});
