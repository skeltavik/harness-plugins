import { defineFacet, type SessionId, Translations } from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { AgentConversation } from "@earendil-works/pi-roam/v1/sessions";
import { type ConversationView, type LiveState, useAction, useHeld, useMessages } from "@earendil-works/pi-roam/v1/web";
import { useMainConversation } from "@earendil-works/pi-roam/v1/web/sessions";
import { composerPart, type ComposerButtonProps, type TextSourceProps } from "@earendil-works/pi-roam/v1/web/transcript";
import { useEffect, useEffectEvent, useState } from "react";
import { GoalStatus, type Meter } from "./contract.ts";
import { goal } from "./plugin.ts";

const messages = goal.messages({
  en: {
    title: "Goal", hint: "Set an objective · status, pause, resume, clear",
    active: "Active", paused: "Paused", blocked: "Blocked", complete: "Complete",
    budget: "Budget reached", unlimited: "no limit",
    more: "Automatic continuations", help: "Type /goal status, pause, resume or clear. Stop interrupts the current run.",
  },
  nl: {
    title: "Doel", hint: "Stel een doel in · status, pause, resume, clear",
    active: "Actief", paused: "Gepauzeerd", blocked: "Geblokkeerd", complete: "Voltooid",
    budget: "Budget bereikt", unlimited: "onbeperkt",
    more: "Automatische vervolgrondes", help: "Typ /goal status, pause, resume of clear. Stop onderbreekt de huidige run.",
  },
});

export default defineFacet((_host, self) => {
  self.contribute(Translations, messages.translations);
  composerPart(self, { slot: "below", part: goal.id("meter"), component: Indicator });
  composerPart(self, {
    slot: "suggestions", part: goal.id("command"), trigger: { character: "/", position: "start" },
    completes: { kind: "text", title: messages.message("title"), source: Suggestion },
  });
});

function Suggestion({ query, report }: TextSourceProps) {
  const { t } = useMessages(messages);
  const hint = t("hint");
  useEffect(() => {
    const item = { key: "goal", label: "goal", hint, score: 100, insert: "/goal " };
    report({ query, done: true, items: "goal".startsWith(query.toLowerCase()) ? [item] : [] });
  }, [query, report, hint]);
  return null;
}

function Indicator({ where: { session, conversation } }: ComposerButtonProps) {
  if (!session || !conversation) return null;
  return <Watch key={session + "/" + conversation} session={session} conversation={conversation} />;
}

function Watch(target: { session: SessionId; conversation: ConversationKey }) {
  const main = useMainConversation(target.session);
  if (main.kind !== "ready" || main.main !== target.conversation) return null;
  return <MeterLine {...target} />;
}

function MeterLine(target: { session: SessionId; conversation: ConversationKey }) {
  const { t } = useMessages(messages);
  const feed = useHeld(AgentConversation, target, ["view"]);
  const remote = useHeld(GoalStatus, target, []);
  const reader = remote.kind === "ready" ? remote.held.can.read : undefined;
  const view = feed.kind === "ready" ? feed.held.data.view as ConversationView | null : null;
  const last = view?.entries.at(-1)?.id;
  const busy = !!(view?.docs["pi.live"] as LiveState | undefined)?.run;
  const { overlap } = useAction(reader);
  const request = useEffectEvent(overlap);
  const [m, show] = useState<Meter | null>(null);
  useEffect(() => {
    if (!reader || !last) { show(null); return; }
    let current = true;
    void request(ctx => reader.inspect({}, ctx)).then(result => {
      if (current) show(result.kind === "done" ? result.value : null);
    });
    return () => { current = false; };
  }, [reader, last, busy]);
  if (!m || !reader) return null;
  const usage = m.budget === null
    ? m.used.toLocaleString() + " tokens · " + t("unlimited")
    : m.used.toLocaleString() + " / " + m.budget.toLocaleString() + " tokens";
  return <details style={{ maxWidth: "100%", minWidth: 0, fontSize: 12, lineHeight: 1.6 }}>
    <summary style={{ cursor: "pointer", overflow: "hidden", whiteSpace: "nowrap", textOverflow: "ellipsis" }}>
      <strong>{t("title")} · {t(m.status)}</strong> · {usage} · {m.objective}
    </summary>
    <div style={{ overflowWrap: "anywhere", whiteSpace: "pre-wrap" }}>{m.objective}</div>
    {m.budget !== null && <progress max={m.budget} value={Math.min(m.budget, m.used)} aria-label={usage} style={{ width: "100%", height: 6 }} />}
    <div>{t("more")}: {m.rounds} · {t("help")}</div>
  </details>;
}
