import {
  arr,
  str,
  int,
  method,
  num,
  obj,
  oneOf,
  opt,
  Server,
  Session,
  SessionId,
  type Static,
} from "@earendil-works/pi-roam/v1";
import { ProviderId } from "@earendil-works/pi-roam/v1/providers";
import { nerdFooter } from "./plugin.ts";

const Meter = obj({
  period: oneOf("clock", "week", "month", "long", "short"),
  seconds: opt(int()),
  reset: opt(int()),
  left: num(),
});
export type Meter = Static<typeof Meter>;
const creditId = str({ min: 1, max: 512 });
const Snapshot = obj({
  status: oneOf("ready", "waiting", "unavailable", "signed-out", "unsupported"),
  at: int(),
  meters: arr(Meter),
  offer: opt(obj({ id: creditId, available: int(), expires: opt(int()) })),
});
export type Snapshot = Static<typeof Snapshot>;
const Redemption = oneOf("redeemed", "changed", "ineligible", "uncertain");
export type Redemption = Static<typeof Redemption>;
const read = method(obj({ provider: ProviderId }), Snapshot);
const selection = { provider: ProviderId, id: creditId };
const params = { session: SessionId };

export const AccountLimits = nerdFooter.remote("account-limits", {
  version: 2,
  params,
  hostAddress: () => Server(),
  admission: obj({}),
  methods: { read, redeem: method(obj(selection), Redemption) },
});
export const WorkerLimits = nerdFooter.remote("worker-limits", {
  version: 2,
  params,
  hostAddress: ({ session }) => Session({ session }),
  admission: obj({}),
  methods: {
    read,
    redeem: method(
      obj({ ...selection, attempt: str({ min: 36, max: 36 }) }),
      Redemption,
    ),
  },
});
