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
export const maxAliases = 12;
export const indexLimit = 3;
const fields = {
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
  aliases: opt(arr(Key, { max: maxAliases })),
};
// A pending merge or the pre-merge history record holds one flat source.
// Its own prior history stays in the same bounded revision list, never nested.
export const Lesson = obj({ ...fields, absorbed: opt(obj(fields)) });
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
  version: 2,
  params: {},
  hostAddress: () => Server(),
  admission: obj({ person: PersonId }),
  state: { library: Library, legacy: int() },
  methods: { change: method(Choice, Outcome) },
  ticks: { review: { gives: ["library", "legacy", "change"] } },
});

export const commandFields = {
  other: opt(Key),
  otherVersion: opt(Revision),
  name: opt(Key),
  kind: opt(Kind),
  version: opt(Revision),
  description: opt(str({ max: 160 })),
  content: opt(Text),
  reason: opt(str({ min: 1, max: 240 })),
};
export const Command = obj({
  action: oneOf("list", "read", "compare", "save", "merge", "check"),
  ...commandFields,
});
export type Command = Static<typeof Command>;
export const Result = obj({ status: Outcome, text: opt(str()) });
export type Result = Static<typeof Result>;
// Only worker/server prompt traffic carries a validator. It is not a tool parameter.
export const PromptResult = obj({ status: Outcome, text: opt(str()), token: opt(str()) });
export const Focus = arr(str({ max: 48 }), { max: 32 });
export const Turn = learn.remote("turn", {
  version: 4,
  params: { session: SessionId },
  hostAddress: () => Server(),
  admission: obj({}),
  state: { semantic: bool() },
  methods: {
    apply: method(
      obj({
        author: PresentPerson,
        input: Command,
        focus: opt(Focus),
        query: opt(str({ max: 512 })),
        known: opt(str()),
        project: bool(),
      }),
      PromptResult,
    ),
  },
});
