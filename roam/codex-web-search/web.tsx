import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { CheckRow, PublicIcon } from "@earendil-works/pi-roam/v1/web";
import { switchesPage } from "@earendil-works/pi-roam/v1/web/harness";
import { toolCard } from "@earendil-works/pi-roam/v1/web/transcript";
import { messages, switches, Tools } from "./contract.ts";

export default defineFacet((_host, self) => {
  self.contribute(Translations, messages.translations);
  toolCard(self, switches[0], {
    // The collapsed chat activity uses summary, not the Steps panel's describe.
    summary: (count) => ({ message: messages.message("activity", count), count }),
    describe({ args }) {
      const query = args.kind === "object" ? args.value.query : undefined;
      const object = typeof query === "string" && query.length <= 120 ? query.trim() : "";
      return { kind: "search", verb: messages.message("call"), ...(object ? { object } : {}) };
    },
  });
  switchesPage(self, Tools, {
    switches, makeRow: CheckRow, icon: PublicIcon,
    title: messages.message("title"), note: messages.message("note"),
    hiddenLine: messages.message("hidden"),
    labels: { web_search: { label: messages.message("search") } },
  });
});
