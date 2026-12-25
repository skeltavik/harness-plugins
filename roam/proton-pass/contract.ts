import {
  arr, bool, int, lit, method, nul, obj, oneOf, opt, Server, SessionId, str, union, type Static,
} from "@earendil-works/pi-roam/v1";
import { protonPass } from "./plugin.ts";

/** One field of a private form: its public label and whether its value is secret or optional. */
export const DialogField = obj({
  label: str({ min: 1, max: 60 }),
  secret: bool(),
  multiline: opt(bool()),
  optional: opt(bool()),
});
export type DialogField = Static<typeof DialogField>;

/** What a form's submit button does. */
export const DialogSubmit = oneOf("signIn", "save");
export type DialogSubmit = Static<typeof DialogSubmit>;

/**
 * A prompt the owner answers in the session's composer. It carries only public
 * labels and fixed text; a response travels as the method's arguments and is
 * never stored in the dialog state or the transcript.
 */
export const Dialog = union([
  obj({
    id: str({ min: 1, max: 64 }),
    kind: lit("approve"),
    title: str({ max: 200 }),
    lines: arr(str({ max: 4096 }), { max: 64 }),
  }),
  obj({
    id: str({ min: 1, max: 64 }),
    kind: lit("form"),
    title: str({ max: 200 }),
    lines: arr(str({ max: 4096 }), { max: 16 }),
    fields: arr(DialogField, { min: 1, max: 8 }),
    remember: bool(),
    submit: DialogSubmit,
  }),
  obj({
    id: str({ min: 1, max: 64 }),
    kind: lit("choose"),
    title: str({ max: 500 }),
    options: arr(str({ max: 1024 }), { max: 200 }),
  }),
  obj({
    id: str({ min: 1, max: 64 }),
    kind: lit("input"),
    title: str({ max: 500 }),
    placeholder: str({ max: 500 }),
  }),
]);
export type Dialog = Static<typeof Dialog>;

/** The owner's answer to a pending dialog. */
export const DialogResponse = obj({
  id: str({ min: 1, max: 64 }),
  cancelled: bool(),
  confirmed: opt(bool()),
  choice: opt(int({ min: 0 })),
  text: opt(str({ max: 4096 })),
  values: opt(arr(str({ max: 65536 }), { max: 8 })),
  remember: opt(bool()),
});
export type DialogResponse = Static<typeof DialogResponse>;

/**
 * The pending prompt of one session, for the owner's page. Only the Pi's
 * owner is admitted; the state never holds a secret, only public labels.
 */
export const Dialogs = protonPass.remote("dialog", {
  version: 1,
  params: { session: SessionId },
  hostAddress: () => Server(),
  admission: obj({}),
  state: { pending: union([Dialog, nul()]) },
  methods: { respond: method(DialogResponse, nul()) },
});

/** The password policy of `generate_login`. */
export const LoginPolicy = obj({
  length: opt(int()),
  lowercase: opt(bool()),
  uppercase: opt(bool()),
  digits: opt(bool()),
  symbols: opt(bool()),
});
export type LoginPolicy = Static<typeof LoginPolicy>;

/** Public metadata for a generated login; the bridge validates it. */
export const LoginData = obj({
  title: opt(str()),
  username: opt(str()),
  website: opt(str()),
  policy: opt(LoginPolicy),
});
export type LoginData = Static<typeof LoginData>;

/** Public metadata for one login submission to a trusted interactive socket. */
export const UseData = obj({
  title: str(),
  username: str(),
  loginHost: str(),
  socketPath: str(),
});
export type UseData = Static<typeof UseData>;

/** One `proton_pass` tool request, forwarded by the session's worker. */
export const PerformRequest = obj({
  action: str(),
  destination: opt(str()),
  login: opt(LoginData),
  use: opt(UseData),
});
export type PerformRequest = Static<typeof PerformRequest>;

/** A fixed status code and, for an active SSH connection, its private profile path. */
export const PerformResult = obj({ code: str(), connected: bool(), profile: opt(str()) });
export type PerformResult = Static<typeof PerformResult>;

/**
 * The session worker's way to the Proton Pass runtime on the server. Admission
 * fills `session` from the calling worker's principal; a person cannot call it.
 */
export const Ops = protonPass.remote("ops", {
  version: 1,
  params: {},
  hostAddress: () => Server(),
  admission: obj({ session: SessionId }),
  methods: {
    perform: method(PerformRequest, PerformResult),
    shutdown: method(obj({}), nul()),
  },
});
