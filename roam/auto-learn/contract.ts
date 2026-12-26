import { arr, bool, PersonId, Server, Session, SessionId, nul, union, int, method, obj, oneOf, opt, type Static, str } from "@earendil-works/pi-roam/v1";
import { ConversationKey, ModelChoice } from "@earendil-works/pi-roam/v1/harness";
import { PresentPerson } from "@earendil-works/pi-roam/v1/sessions";
import { learn } from "./plugin.ts";

export const Memory = obj({
  id: str(), text: str(), source: oneOf("manual", "correction", "remember", "agent"),
  status: oneOf("pending", "approved"), created: int(), updated: int(), hits: int(), lastHit: int(),
});
export type Memory = Static<typeof Memory>;
export const Edge = obj({ a: str(), b: str(), weight: int() });
export type Edge = Static<typeof Edge>;
export const Activity = obj({
  at: int(), kind: oneOf("proposed", "approved", "edited", "recalled", "forgotten", "enabled", "paused"),
  ids: arr(str()),
});
export type Activity = Static<typeof Activity>;
export const Snapshot = obj({
  enabled: bool(), revision: int(), nodes: arr(Memory), edges: arr(Edge), events: arr(Activity),
});
export type Snapshot = Static<typeof Snapshot>;
export const Change = obj({
  revision: int(), action: oneOf("enable", "pause", "approve", "edit", "forget", "add"),
  id: opt(str({ max: 100 })), text: opt(str({ max: 2048 })),
});
export type Change = Static<typeof Change>;

export const DreamAction = oneOf("dream_on", "dream_off", "dream_now");
export type DreamAction = Static<typeof DreamAction>;
export const DreamNote = obj({
  id: str(), support: int(), origin: oneOf("local", "model"), conflict: bool(),
});
export const DreamStatus = obj({
  on: bool(), queued: int(), next: int(), running: bool(), last: int(), runs: int(),
  added: int(), merged: int(), approved: int(), conflicts: int(), calls: int(),
  outcome: oneOf("none", "local", "model", "skipped"), notes: arr(DreamNote),
});
export type DreamStatus = Static<typeof DreamStatus>;

// No target person in params. Only the authenticated person's graph is readable.
export const Brain = learn.remote("brain", {
  version: 2, params: {}, hostAddress: () => Server(), admission: obj({ person: PersonId }),
  state: { snapshot: Snapshot, dreaming: DreamStatus },
  methods: { change: method(Change, bool()), dream: method(obj({ action: DreamAction, revision: int() }), bool()) },
  ticks: { review: { gives: ["snapshot", "change", "dreaming", "dream"] } },
});

export const Command = obj({
  action: oneOf("status", "enable", "pause", "list", "search", "inspect", "graph", "history", "add", "edit", "approve", "forget", "dream_on", "dream_off", "dream_now"),
  id: opt(str({ max: 100 })), text: opt(str({ max: 240 })), query: opt(str({ max: 240 })),
  offset: opt(int({ min: 0 })), limit: opt(int({ min: 1, max: 20 })),
  event: opt(int({ min: 0 })), revision: opt(int({ min: 0 })), status: opt(oneOf("pending", "approved")),
});
export type Command = Static<typeof Command>;
export const Result = obj({
  ok: bool(), message: str(), enabled: opt(bool()), revision: opt(int()), notes: opt(arr(Memory)),
  edges: opt(arr(Edge)), events: opt(arr(Activity)), total: opt(int()), next: opt(int()), id: opt(str()), pending: opt(int()), dreaming: opt(DreamStatus),
});
export type Result = Static<typeof Result>;

export const Pending = obj({ task: int(), person: PersonId, dreaming: opt(bool()) });
export const PermissionState = obj({ pending: union([Pending, nul()]) });
export type PermissionState = Static<typeof PermissionState>;
export const Permission = learn.remote("permission", {
  version: 2, params: { session: SessionId, conversation: ConversationKey },
  hostAddress: ({ session }) => Session({ session }), admission: obj({}),
  state: { current: PermissionState }, methods: { respond: method(obj({ task: int(), allow: bool() })) },
  ticks: { read: { gives: ["current"] }, send: { gives: ["respond"] } },
});

export const Recall = obj({ facts: arr(str()), drafted: bool() });
export type Recall = Static<typeof Recall>;

// Durable references, not a second copy of the conversation.
export const DreamTurn = obj({ id: int({ min: 1 }), at: int() });
export type DreamTurn = Static<typeof DreamTurn>;
export const DreamRequest = obj({
  conversation: ConversationKey, author: PresentPerson, model: ModelChoice,
  turns: arr(DreamTurn), useModel: bool(),
});
export type DreamRequest = Static<typeof DreamRequest>;
export const Finding = obj({ text: str({ max: 240 }), turn: int(), origin: oneOf("local", "model") });
export type Finding = Static<typeof Finding>;
export const Review = obj({ findings: arr(Finding), model: bool(), busy: bool() });
export type Review = Static<typeof Review>;
export const Reflection = learn.remote("reflection", {
  version: 1, params: { session: SessionId }, hostAddress: ({ session }) => Session({ session }), admission: obj({}),
  methods: { review: method(DreamRequest, union([Review, nul()])) },
});

// Only the matching worker can report a human-authored input to the server.
export const Turn = learn.remote("turn", {
  version: 2, params: { session: SessionId }, hostAddress: () => Server(), admission: obj({}),
  methods: {
    agent: method(obj({ author: PresentPerson, command: Command }), Result),
    completed: method(obj({ author: PresentPerson, conversation: ConversationKey, model: ModelChoice, turn: DreamTurn })),
    eligible: method(obj({ person: PersonId, at: int() }), bool()),
    process: method(obj({
      author: PresentPerson, at: int(), text: str({ max: 2048 }), turn: str({ min: 1, max: 200 }),
    }), Recall),
  },
});
