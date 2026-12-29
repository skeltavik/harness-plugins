import {
  arr,
  bool,
  int,
  method,
  obj,
  oneOf,
  opt,
  PersonId,
  Server,
  SessionId,
  type Static,
  str,
} from "@earendil-works/pi-roam/v1";
import { PresentPerson } from "@earendil-works/pi-roam/v1/sessions";
import { learn } from "./plugin.ts";

export const Mode = oneOf("off", "suggest", "auto");
export type Mode = Static<typeof Mode>;
const Kind = oneOf("memory", "skill", "reference");
const Key = str({ min: 1, max: 100 });
const Text = str({ min: 1, max: 6000 });
const Revision = int({ min: 0 });
export const Lesson = obj({
  id: str(),
  original: bool(),
  scope: str(),
  workspace: str(),
  kind: Kind,
  name: str(),
  description: str(),
  content: str(),
  reason: str(),
  version: int(),
  at: int(),
});
export type Lesson = Static<typeof Lesson>;
export const Library = obj({
  mode: Mode,
  revision: Revision,
  active: arr(Lesson),
  drafts: arr(Lesson),
  history: arr(Lesson),
});
export type Library = Static<typeof Library>;
export const Choice = obj({
  action: oneOf("mode", "accept", "dismiss", "undo", "forget", "import"),
  revision: Revision,
  mode: opt(Mode),
  id: opt(str()),
});
export type Choice = Static<typeof Choice>;
export const Outcome = oneOf(
  "saved",
  "draft",
  "unchanged",
  "conflict",
  "invalid",
  "limit",
  "blocked",
  "off",
  "denied",
  "ok",
);
export type Outcome = Static<typeof Outcome>;
export const Personal = learn.remote("personal", {
  version: 1,
  params: {},
  hostAddress: () => Server(),
  admission: obj({ person: PersonId }),
  state: { library: Library, legacy: int() },
  methods: { change: method(Choice, Outcome) },
  ticks: { review: { gives: ["library", "legacy", "change"] } },
});

export const Command = obj({
  action: oneOf("list", "read", "save"),
  name: opt(Key),
  kind: opt(Kind),
  version: opt(Revision),
  description: opt(str({ max: 160 })),
  content: opt(Text),
  reason: opt(str({ min: 1, max: 240 })),
});
export type Command = Static<typeof Command>;
export const Result = obj({ status: Outcome, text: opt(str()) });
export type Result = Static<typeof Result>;
export const Turn = learn.remote("turn", {
  version: 1,
  params: { session: SessionId },
  hostAddress: () => Server(),
  admission: obj({}),
  methods: { apply: method(obj({ author: PresentPerson, input: Command }), Result) },
});
