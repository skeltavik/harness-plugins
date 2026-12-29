// Read only the original v1 document in its original object. Never start the
// retired agent, graph processors or timers, and never write the legacy store.
import { arr, bool, type FacetHost, type PiRoamPrincipal, int, keyed, obj, str } from "@earendil-works/pi-roam/v1";
import { Snapshot } from "../auto-learn/contract.ts";
import { learn as former } from "../auto-learn/plugin.ts";

const Library = obj({
  since: int(),
  graph: Snapshot,
  receipts: arr(obj({ key: str(), ids: arr(str()), drafted: bool() })),
});
const Libraries = former.document("libraries", {
  schema: Library,
  version: 1,
  keyed: true,
  persist: true,
  checkpointWhen: () => true,
  initial: () => ({ since: 0, graph: { enabled: false, revision: 0, nodes: [], edges: [], events: [] }, receipts: [] }),
});
export const Legacy = former.local("store", {
  version: 8,
  params: {},
  members: { libraries: keyed(Library) },
});
export function serveLegacy(host: FacetHost<PiRoamPrincipal>) {
  host.serve(Legacy, (_params, self) => ({ libraries: self.document(Libraries) }));
}
