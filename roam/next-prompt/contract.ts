import {
  int, method, nul, obj, oneOf, PersonId, Server, Session, SessionId, type Static, str, union,
} from "@earendil-works/pi-roam/v1";
import { ConversationKey, ModelChoice } from "@earendil-works/pi-roam/v1/harness";
import { next } from "./plugin.ts";

export const Mode = next.preference<"off" | "session">("mode", {
  version: 1, schema: oneOf("off", "session"), default: "off",
});

export const messages = next.messages({
  en: {
    title: "Next Prompt",
    group: "Composer",
    note: "After replies to you, send excerpts to the same session model for a suggestion. Extra requests may cost money. Click to insert, not send.",
    off: "Off",
    session: "Session model",
    insert: (text: string) => `Insert suggestion: ${text}`,
    dismiss: "Dismiss suggestion",
  },
  nl: {
    title: "Next Prompt",
    group: "Berichtveld",
    note: "Stuur na antwoorden op je berichten fragmenten naar hetzelfde sessiemodel voor een suggestie. Extra aanvragen kunnen geld kosten. Klik om in te voegen, niet om te verzenden.",
    off: "Uit",
    session: "Sessiemodel",
    insert: (text: string) => `Suggestie invoegen: ${text}`,
    dismiss: "Suggestie sluiten",
  },
});

const params = { session: SessionId, conversation: ConversationKey };
const request = { answer: int({ min: 1 }), model: ModelChoice };
const result = union([nul(), str({ max: 250 })]);

// The browser can identify a reply, never supply history, a prompt or a caller.
export const Suggestions = next.remote("suggestions", {
  version: 1, params, hostAddress: () => Server(),
  methods: { predict: method(obj(request), result) },
});

const Authorized = obj({ ...request, person: PersonId });
export type Authorized = Static<typeof Authorized>;
export const Prediction = next.remote("prediction", {
  version: 1, params, hostAddress: ({ session }) => Session({ session }), admission: obj({}),
  methods: { predict: method(Authorized, result) },
});
