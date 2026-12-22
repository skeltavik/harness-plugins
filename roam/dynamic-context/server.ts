import { defineFacet } from "@earendil-works/pi-roam/v1";
import { switchesValue } from "@earendil-works/pi-roam/v1/harness";
import { serveToolSwitches } from "@earendil-works/pi-roam/v1/server/harness";
import { switches, Tools } from "./contract.ts";
import { dynamic } from "./plugin.ts";

const settings = dynamic.thingValue(Tools, "switches", switchesValue(switches));
export default defineFacet(host => {
  serveToolSwitches(host, Tools, switches, settings);
});
