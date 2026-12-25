import { bytes, int, method, obj, Session, SessionId, str } from "@earendil-works/pi-roam/v1";
import { screenshots } from "./plugin.ts";

// A web client may request only a snapshot already shared in this session.
// Never let the transcript turn a path or a URL into a new file read.
export const Screenshots = screenshots.remote("images", {
  version: 1, params: { session: SessionId },
  hostAddress: ({ session }) => Session({ session }), admission: obj({}),
  methods: { load: method(int({ min: 1 }), obj({ caption: str(), mimeType: str(), data: bytes() })) },
  ticks: { read: { gives: ["load"] } },
});
