import { opt, int, method, nul, obj, oneOf, Session, SessionId, type Static, str, union } from "@earendil-works/pi-roam/v1";
import { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { goal } from "./plugin.ts";

export const GuardMode = oneOf("off","warn","pause");
const Meter = obj({
  guard:opt(GuardMode), warning:opt(oneOf("repetition","failures","no-result")),
  objective: str(), status: oneOf("active", "paused", "blocked", "complete", "budget"),
  used: int(), budget: union([nul(), int()]), rounds: int(),
});
export type Meter = Static<typeof Meter>;

export const Reading = obj({ meter: Meter, elapsedMs: int(),
  coverage:obj({scope:oneOf("main-answers"),missingAnswers:int(),reportedToolTokens:int(),
    unreportedTools:int(),overrun:int(),otherRequests:oneOf("unattributed")}),
});
export type Reading = Static<typeof Reading>;

export const GoalStatus = goal.remote("status", {
  version: 5,
  params: { session: SessionId, conversation: ConversationKey },
  hostAddress: ({ session }) => Session({ session }),
  admission: obj({}),
  methods: { inspect: method(obj({}), union([nul(), Reading])) },
  ticks: { read: { gives: ["inspect"] } },
});
