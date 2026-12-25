import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { useMessages } from "@earendil-works/pi-roam/v1/web";
import {
  PreferenceChoice, type PreferenceControlProps, preferenceView, usePreference,
} from "@earendil-works/pi-roam/v1/web/preferences";
import { messages, Mode } from "./contract.ts";

export default defineFacet((_host, self) => {
  self.contribute(Translations, messages.translations);
  preferenceView(self, {
    preference: Mode, component: Picker, title: messages.message("title"),
    group: messages.message("group"), description: messages.message("note"),
  });
});

function Picker(props: PreferenceControlProps) {
  const { t } = useMessages(messages);
  const [mode, set] = usePreference(Mode);
  return <PreferenceChoice {...props} value={mode} onPick={set}
    options={[{ value: "off", label: t("off") }, { value: "session", label: t("session") }]} />;
}
