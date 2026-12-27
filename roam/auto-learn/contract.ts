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

const Mode = oneOf("block", "redact");
export const Policy = obj({
  sensitive_data: Mode, detect_secrets: Mode, eu_pii: Mode, base64_decode: Mode,
  exclude: arr(oneOf("credit_card", "bsn")),
});
export type Policy = Static<typeof Policy>;
export const DefenseEvent = obj({
  at: int(), action: Mode, source: oneOf("agent", "app", "capture", "dream"),
  patterns: arr(str()),
});
export type DefenseEvent = Static<typeof DefenseEvent>;
export const Defense = obj({ policy: Policy, audit: arr(DefenseEvent) });
export type Defense = Static<typeof Defense>;

const Verdict = oneOf("used", "already_known", "all_clear", "outdated");
export const Thoughts = obj({
  on: bool(), since: int(),
  items: arr(obj({ session: SessionId, run: int(), id: str(), at: int(), verdict: opt(Verdict) })),
});
export type Thoughts = Static<typeof Thoughts>;
export const Cue = obj({ run: int(), last: int(), words: arr(str({ max: 40 })) });
export type Cue = Static<typeof Cue>;
export const Quote = obj({ id: str(), text: str(), source: str(), updated: int() });
export type Quote = Static<typeof Quote>;

// Companion to the immutable v1 library schema. Never store generated prose as new evidence.
export const Predicate = oneOf("depends_on", "uses", "created_by", "caused_by", "resolved_by", "contradicts", "replaces", "supports", "prefers", "contains");
export type Predicate = Static<typeof Predicate>;
const Period = obj({ id: str(), from: int(), until: int(), by: opt(str()) });
export const Atlas = obj({
  archived: arr(Memory), periods: arr(Period), aliases: arr(obj({ name: str(), alias: str(), id: str() })),
  links: arr(obj({ a: str(), b: str(), kind: Predicate, at: int() })),
  views: arr(obj({ id: str(), title: str(), query: str(), kind: oneOf("page", "model"), at: int() })),
  documents: arr(obj({ id: str(), title: str(), bank: str(), at: int(), lines: arr(str()) })),
  confirmations: arr(obj({ id: str(), at: int(), key: str() })),
  checks: int(), selected: int(), recalls: int(), matched: int(), reviewed: int(), units: int(), last: int(), inputTokens: int(), outputTokens: int(), costMicros: int(), metered: int(),
});
export type Atlas = Static<typeof Atlas>;
export const RecordView = obj({
  id: str(), title: str(), body: str(), refs: arr(str()), at: int(), tags: arr(str()),
  confirmed: opt(int()), first: opt(int()), history: opt(arr(int())), prior: opt(arr(str())),
  score: opt(int()), count: opt(int()), until: opt(int()), target: opt(str()),
});
export type RecordView = Static<typeof RecordView>;
export const features = ["recall", "reflect", "observations", "models", "pages", "model_save", "page_save",
  "view_remove", "timeline", "retire", "restore", "supersede", "purge", "entities", "relations", "alias",
  "unalias", "link", "unlink", "banks", "documents", "document_add", "document_remove", "knowledge", "analytics"] as const;
export type Feature = typeof features[number];
export const commandFields = {
  action: oneOf("status", "english_on", "english_off", "sweep", "deep_sweep", "enable", "pause", "list", "search", "inspect", "graph", "history", "add", "edit", "approve", "forget", "dream_on", "dream_off", "dream_now", "defense", "defense_set", "thoughts", "thoughts_on", "thoughts_off", "verdict", ...features),
  target: opt(str({ max: 100 })), relation: opt(Predicate), title: opt(str({ max: 100 })), bank: opt(str({ max: 64 })),
  passage: opt(str({ max: 16000 })), budget: opt(int({ min: 32, max: 1800 })), asOf: opt(int({ min: 0 })),
  verdict: opt(Verdict),
  policy: opt(Policy),
  id: opt(str({ max: 100 })), text: opt(str({ max: 240 })), query: opt(str({ max: 240 })),
  offset: opt(int({ min: 0 })), limit: opt(int({ min: 1, max: 20 })),
  event: opt(int({ min: 0 })), revision: opt(int({ min: 0 })), status: opt(oneOf("pending", "approved")),
};
export const Command = obj(commandFields);
export type Command = Static<typeof Command>;
export const Result = obj({
  ok: bool(), message: str(), english: opt(bool()), records: opt(arr(RecordView)), used: opt(int()), enabled: opt(bool()), revision: opt(int()), notes: opt(arr(Memory)),
  edges: opt(arr(Edge)), events: opt(arr(Activity)), total: opt(int()), next: opt(int()), id: opt(str()), pending: opt(int()), dreaming: opt(DreamStatus), protection: opt(Defense), thoughts: opt(Thoughts),
});
export type Result = Static<typeof Result>;

// No target person in params. Only the authenticated person's graph is readable.
export const Anchor = obj({ id: union([str(), nul()]) });
export const Brain = learn.remote("brain", {
  version: 8, params: {}, hostAddress: () => Server(), admission: obj({ person: PersonId }),
  state: { anchor: Anchor, snapshot: Snapshot, dreaming: DreamStatus, protection: Defense, thoughts: Thoughts },
  methods: {
    anchorNote: method(obj({ id: union([str({ max: 100 }), nul()]), revision: int() }), bool()),
    explore: method(Command, Result),
    think: method(obj({ on: bool(), revision: int() }), bool()),
    configure: method(obj({ policy: Policy, revision: int() }), bool()),
    change: method(Change, bool()),
    dream: method(obj({ action: DreamAction, revision: int() }), bool()),
  },
  ticks: { review: { gives: ["anchor", "anchorNote", "explore", "snapshot", "change", "dreaming", "dream", "protection", "configure", "thoughts", "think"] } },
});

export const Pending = obj({ task: int(), person: PersonId, english: opt(bool()), deep: opt(ModelChoice), sweep: opt(bool()), dreaming: opt(bool()), thinking: opt(bool()), policy: opt(Policy) });
export const PermissionState = obj({ pending: union([Pending, nul()]) });
export type PermissionState = Static<typeof PermissionState>;
export const Permission = learn.remote("permission", {
  version: 6, params: { session: SessionId, conversation: ConversationKey },
  hostAddress: ({ session }) => Session({ session }), admission: obj({}),
  state: { current: PermissionState }, methods: { respond: method(obj({ task: int(), allow: bool() })) },
  ticks: { read: { gives: ["current"] }, send: { gives: ["respond"] } },
});

export const Recall = obj({ facts: arr(str()), always: opt(str()), drafted: bool(), proactive: opt(bool()) });
export type Recall = Static<typeof Recall>;

// Durable references, not a second copy of the conversation.
export const DreamTurn = obj({ id: int({ min: 1 }), at: int() });
export type DreamTurn = Static<typeof DreamTurn>;
export const DreamRequest = obj({
  conversation: ConversationKey, author: PresentPerson, model: ModelChoice,
  turns: arr(DreamTurn), useModel: bool(),
});
export type DreamRequest = Static<typeof DreamRequest>;
export const Finding = obj({ text: str({ max: 240 }), turn: int(), vetoOnly: opt(bool()), origin: oneOf("local", "model") });
export type Finding = Static<typeof Finding>;
export const Review = obj({ findings: arr(Finding), model: bool(), busy: bool(), usage: opt(obj({ input: int(), output: int(), costMicros: int() })) });
export type Review = Static<typeof Review>;
export const Reflection = learn.remote("reflection", {
  version: 3, params: { session: SessionId }, hostAddress: ({ session }) => Session({ session }), admission: obj({}),
  methods: { review: method(DreamRequest, union([Review, nul()])) },
});

// No prompt or transcript in the tool arguments, receipts or return value.
export const Deep = obj({ conversation: ConversationKey, model: ModelChoice, task: int() });
export type Deep = Static<typeof Deep>;
export const DeepResult = obj({
  json: str({ max: 8192 }), usage: opt(obj({ input: int(), output: int(), costMicros: int() })),
});
export type DeepResult = Static<typeof DeepResult>;
export const Analysis = learn.remote("analysis", {
  version: 1, params: { session: SessionId }, hostAddress: ({ session }) => Session({ session }), admission: obj({}),
  methods: { analyze: method(obj({ deep: Deep, rows: arr(str({ max: 240 })) }), union([DeepResult, nul()])) },
});

// Server-only. No transcript API: only screened candidates from one person's own inputs.
export const Harvest = obj({ inputs: int(), omitted: int(), details: opt(arr(str({ max: 240 }))), candidates: arr(str({ max: 240 })) });
export type Harvest = Static<typeof Harvest>;
export const Historical = learn.remote("historical", {
  version: 3, params: { session: SessionId }, hostAddress: ({ session }) => Session({ session }), admission: obj({}),
  methods: { scan: method(obj({ person: PersonId, after: int(), before: int(), policy: Policy, deep: opt(bool()) }), union([Harvest, nul()])) },
});

// Only the matching worker can report a human-authored input to the server.
export const Turn = learn.remote("turn", {
  version: 8, params: { session: SessionId }, hostAddress: () => Server(), admission: obj({}),
  methods: {
    suggest: method(obj({ author: PresentPerson, cue: Cue }), union([Quote, nul()])),
    agent: method(obj({ author: PresentPerson, command: Command }), Result),
    deep: method(obj({ author: PresentPerson, deep: Deep, revision: int() }), Result),
    completed: method(obj({ author: PresentPerson, conversation: ConversationKey, model: ModelChoice, turn: DreamTurn })),
    eligible: method(obj({ person: PersonId, at: int() }), bool()),
    process: method(obj({
      author: PresentPerson, at: int(), text: str({ max: 2048 }), turn: str({ min: 1, max: 200 }),
    }), Recall),
  },
});
