import { toolSwitches } from "@earendil-works/pi-roam/v1/harness";
import { dynamic } from "./plugin.ts";

export const switches = ["load_skill"] as const;
export const Tools = dynamic.thing("tools", toolSwitches(switches, "Dynamic Context"));
export const messages = dynamic.messages({
  en: {
    title: "Dynamic Context",
    note: "Use a compact skill index when agents can read files. Turn off to keep the original prompt.",
    hidden: "Disabled here: agents keep the original skill list.",
    load: "Load skills on demand",
  },
  nl: {
    title: "Dynamic Context",
    note: "Gebruik een korte skilllijst als agents bestanden mogen lezen. Zet uit om de originele prompt te behouden.",
    hidden: "Hier uitgeschakeld: agents behouden de originele skilllijst.",
    load: "Skills op aanvraag laden",
  },
});
