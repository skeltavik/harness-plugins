import { defineFacet, type SessionId, Translations } from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { AgentConversation } from "@earendil-works/pi-roam/v1/sessions";
import { type ConversationView, type LiveState, Popover, usePopup, useAction, useHeld, useMessages } from "@earendil-works/pi-roam/v1/web";
import { useMainConversation } from "@earendil-works/pi-roam/v1/web/sessions";
import { composerPart, type ComposerButtonProps, type TextSourceProps } from "@earendil-works/pi-roam/v1/web/transcript";
import { useEffect, useEffectEvent, useState } from "react";
import { GoalStatus, type Reading } from "./contract.ts";
import { elapsed, tokens } from "./format.ts";
import css from "./goal.module.css";
import { goal } from "./plugin.ts";

const messages = goal.messages({
  en: {
    title: "Goal", hint: "Set an objective · status, pause, resume, clear",
    active: "Pursuing goal", paused: "Goal paused", blocked: "Goal blocked", complete: "Goal achieved",
    budget: "Goal unmet", unlimited: "no limit",
    more: "Automatic continuations", help: "Type /goal status, pause, resume or clear. Stop interrupts the current run.",
  },
  nl: {
    title: "Doel", hint: "Stel een doel in · status, pause, resume, clear",
    active: "Doel actief", paused: "Doel gepauzeerd", blocked: "Doel geblokkeerd", complete: "Doel bereikt",
    budget: "Budget bereikt", unlimited: "onbeperkt",
    more: "Automatische vervolgrondes", help: "Typ /goal status, pause, resume of clear. Stop onderbreekt de huidige run.",
  },
});

export default defineFacet((_host, self) => {
  self.contribute(Translations, messages.translations);
  composerPart(self, { slot: "footer", part: goal.id("meter"), component: Indicator });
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
  const feed = useHeld(AgentConversation, target, ["view"]);
  const remote = useHeld(GoalStatus, target, []);
  const reader = remote.kind === "ready" ? remote.held.can.read : undefined;
  const view = feed.kind === "ready" ? feed.held.data.view as ConversationView | null : null;
  const last = view?.entries.at(-1)?.id;
  const busy = !!(view?.docs["pi.live"] as LiveState | undefined)?.run;
  const { overlap } = useAction(reader);
  const request = useEffectEvent(overlap);
  const [sample, show] = useState<(Reading & { at: number }) | null>(null);
  useEffect(() => {
    if (!reader || !last) { show(null); return; }
    let current = true;
    void request(ctx => reader.inspect({}, ctx)).then(result => {
      if (current) show(result.kind === "done" && result.value ? { ...result.value, at: Date.now() } : null);
    });
    return () => { current = false; };
  }, [reader, last, busy]);
  return sample && reader ? <Badge {...sample} /> : null;
}

function Badge({ meter: m, elapsedMs, at }: Reading & { at: number }) {
  const { t, locale } = useMessages(messages);
  const popup = usePopup();
  const [now, tick] = useState(at);
  const running = m.status === "active" && m.budget === null;
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => tick(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [running]);
  const label = t(m.status);
  const stat = m.budget === null
    ? elapsed(elapsedMs + (running ? Math.max(0, now - at) : 0))
    : tokens(m.used) + " / " + tokens(m.budget);
  const lang = locale ?? "en";
  const usage = m.budget === null
    ? m.used.toLocaleString(lang) + " tokens · " + t("unlimited")
    : m.used.toLocaleString(lang) + " / " + m.budget.toLocaleString(lang) + " tokens";
  return (
    <Popover.Root popup={popup}>
      <Popover.Trigger
        className={css.badge} data-goal-status={m.status}
        aria-label={label + " · " + stat} openOnHover delay={180} closeDelay={120}
      >
        <svg aria-hidden="true" viewBox="0 0 16 16" fill="currentColor">
          <path d="M2 1.5a.8.8 0 0 1 1.6 0v.4C7-.8 10 5 14 2v7c-4 3-7-2.8-10.4-.1v5.6a.8.8 0 0 1-1.6 0z" />
        </svg>
        <span data-goal-label="">{label}</span>
        <span className={css.stat}>{stat}</span>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner side="top" align="start" sideOffset={4}>
          <Popover.Popup>
            <section className={css.panel}>
              <Popover.Title>{label}</Popover.Title>
              <div className={css.objective}>{m.objective}</div>
              {m.budget !== null && <progress max={m.budget} value={Math.min(m.budget, m.used)} aria-label={usage} />}
              <div>{usage}</div>
              <div>{t("more")}: {m.rounds}</div>
              <div className={css.help}>{t("help")}</div>
            </section>
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}
