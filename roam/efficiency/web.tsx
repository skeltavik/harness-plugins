import { Composer, IconButton } from "@earendil-works/elanor-react";
import { defineFacet, type SessionId, Translations } from "@earendil-works/pi-roam/v1";
import type { ConversationKey, ModelChoice } from "@earendil-works/pi-roam/v1/harness";
import { AgentConversation, ConversationChoice } from "@earendil-works/pi-roam/v1/sessions";
import {
  BoltIcon, CheckRow, ConfirmPopover, type ConversationView, type LiveState, useHeld, useMessages,
} from "@earendil-works/pi-roam/v1/web";
import { switchesPage } from "@earendil-works/pi-roam/v1/web/harness";
import {
  PreferenceChoice, type PreferenceControlProps, preferenceView, usePreference,
} from "@earendil-works/pi-roam/v1/web/preferences";
import { useSessionModels } from "@earendil-works/pi-roam/v1/web/providers";
import { useSessionAgent } from "@earendil-works/pi-roam/v1/web/sessions";
import { type ComposerButtonProps, composerPart } from "@earendil-works/pi-roam/v1/web/transcript";
import { useState } from "react";
import { type History, recommend, simple } from "./advice.ts";
import { Advice, messages, switches, Tools } from "./contract.ts";
import { efficiency } from "./plugin.ts";

export default defineFacet((_host, self) => {
  self.contribute(Translations, messages.translations);
  switchesPage(self, Tools, {
    switches, makeRow: CheckRow, icon: BoltIcon,
    title: messages.message("title"), note: messages.message("note"), hiddenLine: messages.message("hidden"),
    labels: {
      fold: { label: messages.message("fold") },
      scan: { label: messages.message("scan"), line: messages.message("line") },
    },
  });
  preferenceView(self, {
    preference: Advice, component: Picker, title: messages.message("advice"),
    group: messages.message("group"), description: messages.message("explain"),
  });
  composerPart(self, { slot: "controls", part: efficiency.id("tip"), component: Tip });
});

function Picker(props: PreferenceControlProps) {
  const { t } = useMessages(messages);
  const [mode, set] = usePreference(Advice);
  return <PreferenceChoice {...props} value={mode} onPick={set}
    options={[{ value: "off", label: t("off") }, { value: "suggest", label: t("suggest") }]} />;
}

type Target = { session: SessionId; conversation: ConversationKey };

function Tip({ where: { session, conversation } }: ComposerButtonProps) {
  const [mode] = usePreference(Advice);
  if (mode !== "suggest" || !session || !conversation) return null;
  return <Draft key={session + "/" + conversation} session={session} conversation={conversation} />;
}

function Draft(target: Target) {
  const { disabled, readOnly } = Composer.useStatus();
  const qualifies = Composer.useValue(simple);
  return qualifies && !disabled && !readOnly ? <Offer {...target} /> : null;
}

function history(view: ConversationView): History {
  const last = view.entries.at(-1);
  if (!last) return view.before === undefined ? "empty" : undefined;
  if (last.kind !== "pi.assistant") return;
  const message = last.model?.at(-1);
  return message?.role === "assistant" && message.stopReason === "stop" ? message.usage.totalTokens : undefined;
}

const label = (choice: ModelChoice) => choice.model + " · " + choice.thinking;

function Offer(target: Target) {
  const { t } = useMessages(messages);
  const [taken, setTaken] = useState(false);
  const { session, conversation } = target;
  const agent = useSessionAgent(session, ["main"]);
  const choice = useHeld(ConversationChoice, target, ["model"]);
  const feed = useHeld(AgentConversation, target, ["view"]);
  const catalog = useSessionModels(session, "own");
  const actions = Composer.useActions();
  if (taken || agent.kind !== "ready" || agent.held.data.main !== conversation ||
      feed.kind !== "ready" || !feed.held.can.send || choice.kind !== "ready" || catalog.kind !== "ready") return null;
  const configure = agent.held.can.configure;
  const view = feed.held.data.view as ConversationView | null;
  const live = view?.docs["pi.live"] as LiveState | undefined;
  const current = choice.held.data.model;
  if (!view || live?.run || live?.runFailure || !current || !configure) return null;
  const next = recommend(current, catalog.rows, history(view));
  if (!next) return null;

  // Key the native confirmation by both choices. A server-side choice change
  // must dismiss the old question, not silently retarget its confirm button.
  const title = t("offer", label(next));
  return <ConfirmPopover key={JSON.stringify([current, next])}
    title={t("question", label(next))} act={t("apply")}
    text={<>{t(next.model === current.model ? "level" : "model")} {t("scope", label(current))}</>}
    trigger={<IconButton type="button" hierarchy="tertiary" data-efficiency-tip="" aria-label={title} title={title}>
      <BoltIcon />
    </IconButton>}
    onConfirm={async ctx => {
      if (!simple(actions.getValue())) return;
      await configure.setModel({ conversation, model: next }, ctx);
      setTaken(true);
    }} />;
}
