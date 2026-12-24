import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { toolCard } from "@earendil-works/pi-roam/v1/web/transcript";
import { compact } from "./plugin.ts";

const messages = compact.messages({
  en: { title: "Codex Compact" },
  nl: { title: "Codex Compact" },
});

export default defineFacet((_host, self) => {
  self.contribute(Translations, messages.translations);
  toolCard(self, "codex_compact", {
    describe: () => ({ kind: "tool", verb: messages.message("title") }),
    summary: count => ({ message: messages.message("title"), count }),
  });
});
