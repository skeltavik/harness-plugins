import { Composer, IconButton } from "@earendil-works/elanor-react";
import { defineFacet, type SessionId, Translations, withAbortSignal } from "@earendil-works/pi-roam/v1";
import type { ConversationKey, ModelChoice } from "@earendil-works/pi-roam/v1/harness";
import { AgentConversation, ConversationChoice } from "@earendil-works/pi-roam/v1/sessions";
import {
  CheckIcon, type ConversationView, type LiveState, useAction, useHeld, useMessages,
} from "@earendil-works/pi-roam/v1/web";
import {
  PreferenceChoice, type PreferenceControlProps, preferenceView, usePreference,
} from "@earendil-works/pi-roam/v1/web/preferences";
import { useMainConversation } from "@earendil-works/pi-roam/v1/web/sessions";
import { type ComposerButtonProps, composerPart } from "@earendil-works/pi-roam/v1/web/transcript";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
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
  composerPart(self, { slot: "controls", part: next.id("suggestion"), component: FollowUp });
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
  const button = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (!text || !button.current) return;
    // Composer parts get insert/focus, but no placeholder setter. Elanor draws
    // aria-placeholder in its native muted colour; do not touch the editable
    // children or put the suggestion in the draft until explicitly accepted.
    const group = button.current.closest("[data-composer-field]");
    const field = group?.querySelector<HTMLElement>("[data-message][contenteditable=true][data-empty]");
    const original = field?.getAttribute("aria-placeholder");
    const chat = group?.querySelector("[data-composer-chat-mode]");
    const chatting = () => chat?.getAttribute("data-composer-chat-mode") === "on";
    if (!field || original == null || actions.getValue().length || chatting()) {
      show(null);
      return;
    }
    field.setAttribute("aria-placeholder", text);
    const current = () => field.getAttribute("aria-placeholder") === text &&
      field.hasAttribute("data-empty") && !field.hasAttribute("data-composing") &&
      !field.hasAttribute("data-popup-open") && !chatting() && !actions.getValue().length;
    const insert = () => {
      if (!current()) return;
      show(null);
      accept(composer, () => actions.getValue(), text);
    };
    const key = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.repeat ||
          event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || !current()) return;
      if (event.key === "Escape") show(null);
      else if (event.key === "Tab" || event.key === "ArrowRight") insert();
      else return;
      event.preventDefault();
    };
    // Hand the placeholder back when Roam changes it (e.g. a chat-mode or
    // language change), and never restore stale words over a newer value.
    const changed = new MutationObserver(() => {
      if (!current()) show(null);
    });
    changed.observe(field, { attributes: true, attributeFilter: ["aria-placeholder", "data-composing"] });
    if (chat) changed.observe(chat, { attributes: true, attributeFilter: ["data-composer-chat-mode"] });
    const trigger = button.current;
    field.addEventListener("keydown", key);
    trigger.addEventListener("click", insert);
    return () => {
      changed.disconnect();
      field.removeEventListener("keydown", key);
      trigger.removeEventListener("click", insert);
      if (field.getAttribute("aria-placeholder") === text) field.setAttribute("aria-placeholder", original);
    };
  }, [actions, composer, text]);
  if (!text) return null;
  return <IconButton ref={button} type="button" hierarchy="tertiary" data-next-prompt=""
    aria-label={t("insert", text)} aria-keyshortcuts="Tab ArrowRight" title={t("insert", text) + " (Tab)"}>
    <CheckIcon />
  </IconButton>;
}
