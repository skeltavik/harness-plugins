import {
  bool, int, method, nul, obj, oneOf, Server, Session, SessionId, str, union,
} from "@earendil-works/pi-roam/v1";
import { ConversationKey, ModelChoice } from "@earendil-works/pi-roam/v1/harness";
import { PresentPerson } from "@earendil-works/pi-roam/v1/sessions";
import { titles } from "./plugin.ts";

export const Mode = titles.preference<"off" | "session">("mode", {
  version: 1, schema: oneOf("off", "session"), default: "off",
});

export const messages = titles.messages({
  en: {
    title: "Auto Title", group: "Sessions", off: "Off", session: "Session model",
    note: "After the first reply, use an excerpt of your opening message to name the session. One extra model request may cost money.",
  },
  nl: {
    title: "Auto Title", group: "Sessies", off: "Uit", session: "Sessiemodel",
    note: "Maak na het eerste antwoord een sessietitel op basis van een fragment van je eerste bericht. Eén extra modelaanvraag kan geld kosten.",
  },
});

const params = { session: SessionId };
const turn = { conversation: ConversationKey, answer: int({ min: 1 }), model: ModelChoice, author: PresentPerson };

// Only the session's worker can report its committed opening turn. No page RPC.
export const Naming = titles.remote("naming", {
  version: 1, params, hostAddress: () => Server(), admission: obj({}),
  methods: {
    // Snapshot opt-in for the original human before the answer is generated.
    eligible: method(obj({ author: PresentPerson }), bool()),
    request: method(obj({ ...turn, expected: str({ max: 100 }) })),
  },
});

// The server authorizes one matching live turn. The excerpt stays on the worker.
export const Generation = titles.remote("generation", {
  version: 1, params, hostAddress: ({ session }) => Session({ session }), admission: obj({}),
  methods: { generate: method(obj(turn), union([nul(), str({ max: 64 })])) },
});
