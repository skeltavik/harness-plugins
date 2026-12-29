import { Container, Text } from "@earendil-works/elanor-react";
import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { appView, Components, componentOf, ErrorLine, homePath, NeurologyIcon, useHeld, useMessages } from "@earendil-works/pi-roam/v1/web";
import { homePart, type HomeTileProps, type PixelGlyph } from "@earendil-works/pi-roam/v1/web/home";
import { AnswerFoot, composerPart, SessionParts, toolCard } from "@earendil-works/pi-roam/v1/web/transcript";
import { useLayoutEffect } from "react";
import css from "./brain.module.css";
import { CitationFoot, factsPart, StreamingCitations } from "./citations.tsx";
import { Brain } from "./contract.ts";
import { messages } from "./messages.ts";
import { PermissionPrompt } from "./permission.tsx";
import { learn } from "./plugin.ts";
import { Studio } from "./studio.tsx";

const app = learn.app("app");
const read = ["snapshot", "dreaming", "protection", "thoughts", "anchor"] as const;
const glyph: PixelGlyph = {
  columns: 5,
  cells: [
    [0, 0, "blue"], [0, 4, "cyan"], [1, 1, "blue"], [1, 3, "cyan"], [2, 2, "yellow"],
    [3, 1, "cyan"], [3, 3, "coral"], [4, 0, "cyan"], [4, 4, "coral"],
  ],
};

export default defineFacet((_host, self) => {
  self.contribute(Translations, messages.translations);
  self.contribute(Components, [componentOf(AnswerFoot, CitationFoot, { replaces: true })]);
  self.contribute(SessionParts, [factsPart]);
  const title = messages.message("title");
  appView(self, { id: app, title, icon: NeurologyIcon, component: App });
  homePart(self, { slot: "tile", part: learn.id("tile"), component: Tile });
  composerPart(self, { slot: "below", part: learn.id("citations"), component: StreamingCitations });
  composerPart(self, { slot: "below", part: learn.id("permission"), component: PermissionPrompt });
  toolCard(self, "auto_learn", {
    describe: () => ({ kind: "tool", verb: messages.message("used") }),
    running: () => ({ kind: "tool", verb: messages.message("using") }),
    summary: count => ({ message: title, count }),
  });
});

function Tile({ onTile }: HomeTileProps) {
  const { t } = useMessages(messages);
  const title = t("title");
  useLayoutEffect(() => onTile({ title, glyph, path: homePath([], app) }), [onTile, title]);
  return null;
}

function App() {
  const hold = useHeld(Brain, {}, read);
  const { t } = useMessages(messages);
  return (
    <div className={css.page} data-learn="app">
      <Container>
        {hold.kind === "failed" ? <ErrorLine text={hold.error} />
          : hold.kind === "loading" ? <Text>{t("loading")}</Text>
          : hold.kind === "unavailable" || !hold.held.can.review ? <Text>{t("denied")}</Text>
          : <Studio held={hold.held} />}
      </Container>
    </div>
  );
}
