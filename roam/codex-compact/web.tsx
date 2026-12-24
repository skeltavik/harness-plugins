import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { useMessages } from "@earendil-works/pi-roam/v1/web";
import { composerPart, type TextSourceProps } from "@earendil-works/pi-roam/v1/web/transcript";
import { useEffect } from "react";
import { compact } from "./plugin.ts";

const messages = compact.messages({
  en: { title: "Codex Compact", hint: "Remote V2 · status, on, off, v2, threshold, reset" },
  nl: { title: "Codex Compact", hint: "Remote V2 · status, on, off, v2, threshold, reset" },
});

function Suggestion({ query, report }: TextSourceProps) {
  const hint = useMessages(messages).t("hint");
  useEffect(() => {
    const key = "codex-compact";
    const item = { key, label: key, insert: "/" + key + " ", score: 100, hint };
    report({ query, items: key.startsWith(query.toLowerCase()) ? [item] : [], done: true });
  }, [query, report, hint]);
  return null;
}

export default defineFacet((_host, self) => {
  self.contribute(Translations, messages.translations);
  composerPart(self, {
    slot: "suggestions", part: compact.id("command"), trigger: { character: "/", position: "start" },
    completes: { kind: "text", title: messages.message("title"), source: Suggestion },
  });
});
