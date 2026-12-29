import { arr, opt, int, method, nul, obj, oneOf, Session, SessionId, type Static, str, union } from "@earendil-works/pi-roam/v1";
import { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { goal } from "./plugin.ts";

export const GuardMode = oneOf("off","warn","pause");
export const Milestones = arr(str({ min: 1, max: 120 }), { min: 1, max: 20 });
const Meter = obj({
  milestone: opt(str()),
  guard:opt(GuardMode), warning:opt(oneOf("repetition","failures","no-result")),
  objective: str(), status: oneOf("active", "paused", "blocked", "complete", "budget"),
  used: int(), budget: union([nul(), int()]), rounds: int(),
});
export type Meter = Static<typeof Meter>;

const fields = { meter: Meter, elapsedMs: int(),
  coverage:obj({scope:oneOf("main-answers"),missingAnswers:int(),reportedToolTokens:int(),
    unreportedTools:int(),overrun:int(),otherRequests:oneOf("unattributed")}),
};
export const Reading = obj(fields);
export type Reading = Static<typeof Reading>;

// Only the footer receives the whole plan, never the tool or reminder.
const Inspection = obj({ ...fields, plan: opt(obj({ titles: Milestones, ends: arr(int()) })) });
export type Inspection = Static<typeof Inspection>;

export const GoalStatus = goal.remote("status", {
  version: 6,
  params: { session: SessionId, conversation: ConversationKey },
  hostAddress: ({ session }) => Session({ session }),
  admission: obj({}),
  methods: { inspect: method(obj({}), union([nul(), Inspection])) },
  ticks: { read: { gives: ["inspect"] } },
});

export const Items = arr(obj({
  text: str({ min: 1, max: 240 }),
  status: oneOf("pending", "in_progress", "completed"),
}), { max: 80 });
export type List = { items: Static<typeof Items> };

export const Checklist = goal.remote("list", {
  version: 1,
  params: { session: SessionId, conversation: ConversationKey },
  hostAddress: ({ session }) => Session({ session }),
  admission: obj({}),
  state: { list: obj({ items: Items }) },
  ticks: { read: { gives: ["list"] } },
});
