import { arr, obj, oneOf, Session, SessionId, type Static, str } from "@earendil-works/pi-roam/v1";
import { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { todos } from "./plugin.ts";

export const Items = arr(obj({
  text: str({ min: 1, max: 240 }),
  status: oneOf("pending", "in_progress", "completed"),
}), { max: 80 });
export type List = { items: Static<typeof Items> };

export const Checklist = todos.remote("list", {
  version: 1,
  params: { session: SessionId, conversation: ConversationKey },
  hostAddress: ({ session }) => Session({ session }),
  admission: obj({}),
  state: { list: obj({ items: Items }) },
  ticks: { read: { gives: ["list"] } },
});
