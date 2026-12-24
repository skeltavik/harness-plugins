import { toolSwitches } from "@earendil-works/pi-roam/v1/harness";
import { search } from "./plugin.ts";

export const switches = ["web_search"] as const;
export const Tools = search.thing("tools", toolSwitches(switches, "Codex Web Search"));
export const messages = search.messages({
  en: {
    title: "Codex Web Search",
    note: "Agents can send public queries to OpenAI using a personal Codex login. Searches count toward its quota.",
    hidden: "Disabled here: agents here and below cannot use Codex Web Search.",
    search: "Search the web",
    call: "Web search",
  },
  nl: {
    title: "Codex Web Search",
    note: "Agents kunnen openbare zoekopdrachten naar OpenAI sturen met een persoonlijk Codex-account. Dit verbruikt het quotum van dat account.",
    hidden: "Hier uitgeschakeld: agents hier en hieronder kunnen Codex Web Search niet gebruiken.",
    search: "Op internet zoeken",
    call: "Web search",
  },
});
