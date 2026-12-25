import {
  arr, bool, int, method, nul, obj, oneOf, opt, Session, SessionId, type Static, str, union,
} from "@earendil-works/pi-roam/v1";
import { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { questions } from "./plugin.ts";

const Option = obj({
  label: str({ min: 1, max: 60 }), description: str({ min: 1, max: 500 }), preview: opt(str({ max: 4000 })),
});
const Question = obj({
  question: str({ min: 1, max: 500 }), header: str({ min: 1, max: 16 }),
  options: arr(Option, { min: 2, max: 4 }), multiSelect: opt(bool()),
});
export const Questions = arr(Question, { min: 1, max: 4 });
export type Questions = Static<typeof Questions>;
const Text = str({ max: 2000 });
const Response = obj({ picks: arr(int({ min: 0, max: 3 }), { max: 4 }), custom: Text, notes: Text });
export type Response = Static<typeof Response>;
export const Submission = obj({
  task: int({ min: 1 }), cancelled: bool(), responses: arr(Response, { max: 4 }), globalNote: Text,
});
export type Submission = Static<typeof Submission>;
const Answer = obj({
  questionIndex: int(), question: str(), kind: oneOf("option", "multi", "custom"),
  answer: union([str(), nul()]), selected: opt(arr(str())), notes: opt(str()), preview: opt(str()),
});
export const Result = obj({
  cancelled: bool(), answers: arr(Answer), globalNote: opt(str()), unanswered: opt(arr(int())),
});
export type Result = Static<typeof Result>;
const Pending = obj({ task: int(), questions: Questions });
export type Pending = Static<typeof Pending>;
export const State = obj({ pending: union([Pending, nul()]) });
export type State = Static<typeof State>;

export const Questionnaire = questions.remote("questionnaire", {
  version: 1, params: { session: SessionId, conversation: ConversationKey },
  hostAddress: ({ session }) => Session({ session }), admission: obj({}),
  state: { current: State }, methods: { respond: method(Submission) },
  ticks: { read: { gives: ["current"] }, send: { gives: ["respond"] } },
});
