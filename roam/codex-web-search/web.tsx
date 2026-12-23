import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { CheckRow, PublicIcon } from "@earendil-works/pi-roam/v1/web";
import { switchesPage } from "@earendil-works/pi-roam/v1/web/harness";
import { messages, switches, Tools } from "./contract.ts";

export default defineFacet((_host, self) => {
  self.contribute(Translations, messages.translations);
  switchesPage(self, Tools, {
    switches, makeRow: CheckRow, icon: PublicIcon,
    title: messages.message("title"), note: messages.message("note"),
    hiddenLine: messages.message("hidden"),
    labels: { web_search: { label: messages.message("search") } },
  });
});
