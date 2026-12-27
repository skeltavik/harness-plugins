import { defineFacet } from "@earendil-works/pi-roam/v1";
import { switchesValue } from "@earendil-works/pi-roam/v1/harness";
import { serveToolSwitches } from "@earendil-works/pi-roam/v1/server/harness";
import { Preferences } from "@earendil-works/pi-roam/v1/server/preferences";
import { Advice, switches, Tools } from "./contract.ts";
import { efficiency } from "./plugin.ts";

const settings = efficiency.thingValue(Tools, "switches", switchesValue(switches));
export default defineFacet((host, self) => {
  self.contribute(Preferences, [Advice]);
  serveToolSwitches(host, Tools, switches, settings);
});
