import { Button, Composer, IconButton } from "@earendil-works/elanor-react";
import { defineFacet, type SessionId, Translations, withAbortSignal } from "@earendil-works/pi-roam/v1";
import type { ConversationKey, ModelChoice } from "@earendil-works/pi-roam/v1/harness";
import { AgentConversation, ConversationChoice } from "@earendil-works/pi-roam/v1/sessions";
import {
  CloseIcon, type ConversationView, type LiveState, useAction, useHeld, useMessages,
} from "@earendil-works/pi-roam/v1/web";
import {
  PreferenceChoice, type PreferenceControlProps, preferenceView, usePreference,
} from "@earendil-works/pi-roam/v1/web/preferences";
import { useMainConversation } from "@earendil-works/pi-roam/v1/web/sessions";
import { type ComposerButtonProps, composerPart } from "@earendil-works/pi-roam/v1/web/transcript";
import { useEffect, useState } from "react";
import { PREDICTION_DELAY_MS } from "../../pi/next-prompt/src/suggestion.ts";
import { accept } from "./composer.ts";
import { messages, Mode, Suggestions } from "./contract.ts";
import { next } from "./plugin.ts";

export default defineFacet((_host, self) => {
  self.contribute(Translations, messages.translations);
  preferenceView(self, {
    preference: Mode, component: Picker, title: messages.message("title"),
    group: messages.message("group"), description: messages.message("note"),
  });
  composerPart(self, { slot: "below", part: next.id("suggestion"), component: FollowUp });
});

function Picker(props: PreferenceControlProps) {
  const { t } = useMessages(messages);
  const [mode, set] = usePreference(Mode);
  return <PreferenceChoice {...props} value={mode} onPick={set}
    options={[{ value: "off", label: t("off") }, { value: "session", label: t("session") }]} />;
}

type Target = { session: SessionId; conversation: ConversationKey };

function FollowUp(props: ComposerButtonProps) {
  const [mode] = usePreference(Mode);
  const { empty, disabled, readOnly } = Composer.useStatus();
  const { session, conversation } = props.where;
  if (mode === "off" || !session || !conversation || !empty || disabled || readOnly) return null;
  return <Watch key={session + "/" + conversation} target={{ session, conversation }} composer={props} />;
}

function Watch({ target, composer }: { target: Target; composer: ComposerButtonProps }) {
  const main = useMainConversation(target.session);
  const feed = useHeld(AgentConversation, target, ["view"]);
  const choice = useHeld(ConversationChoice, target, ["model"]);
  const model = choice.kind === "ready" && choice.held.data.model;
  if (!model || main.kind !== "ready" || main.main !== target.conversation ||
      feed.kind !== "ready" || !feed.held.can.send) return null;
  const view = feed.held.data.view as ConversationView | null;
  if (!view) return null;
  const live = view.docs["pi.live"] as LiveState | undefined;
  const last = view.entries.at(-1);
  const answer = !live?.run && !live?.runFailure && last?.kind === "pi.assistant" ? last.id : undefined;
  return <AfterReply key={JSON.stringify([model.provider, model.model])}
    target={target} model={model} answer={answer} composer={composer} />;
}

function AfterReply({ target, composer, model, answer }: {
  target: Target; composer: ComposerButtonProps; model: ModelChoice; answer: number | undefined;
}) {
  // Opening a session, enabling the preference or clearing a draft must not
  // predict for an already visible reply.
  const [initial] = useState(answer);
  if (!answer || answer === initial) return null;
  return <Suggestion key={answer} target={target} composer={composer} model={model} answer={answer} />;
}

function Suggestion({ target, composer, model, answer }: {
  target: Target; composer: ComposerButtonProps; model: ModelChoice; answer: number;
}) {
  const { t } = useMessages(messages);
  const actions = Composer.useActions();
  const hold = useHeld(Suggestions, target, []);
  const remote = hold.kind === "ready" ? hold.held.plain : undefined;
  const { run } = useAction(remote);
  const [text, show] = useState<string | null>(null);
  useEffect(() => {
    if (!remote || document.hidden) return;
    const controller = new AbortController();
    const { signal } = controller;
    const cancel = () => controller.abort();
    document.addEventListener("visibilitychange", cancel, { signal });
    const timer = setTimeout(async () => {
      if (signal.aborted || actions.getValue().length) return;
      const result = await run(ctx => remote.predict({ answer, model }, withAbortSignal(signal, ctx)));
      if (!signal.aborted && result.kind === "done" && !actions.getValue().length) show(result.value);
    }, PREDICTION_DELAY_MS);
    return () => { clearTimeout(timer); cancel(); };
  }, [actions, answer, model, remote, run]);
  if (!text) return null;
  return <>
    <Button type="button" hierarchy="tertiary" density="compact" aria-label={t("insert", text)}
      onClick={() => { show(null); accept(composer, () => actions.getValue(), text); }}>
      <span style={{ whiteSpace: "normal", overflowWrap: "anywhere" }}>{text}</span>
    </Button>
    <IconButton type="button" hierarchy="tertiary" aria-label={t("dismiss")} onClick={() => show(null)}>
      <CloseIcon />
    </IconButton>
  </>;
}
