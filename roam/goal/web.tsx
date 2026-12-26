import { defineFacet, type SessionId, Translations } from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { AgentConversation } from "@earendil-works/pi-roam/v1/sessions";
import { type ConversationView, type LiveState, Popover, usePopup, useAction, useHeld, useMessages } from "@earendil-works/pi-roam/v1/web";
import { useMainConversation } from "@earendil-works/pi-roam/v1/web/sessions";
import { composerPart, type ComposerButtonProps, toolCard } from "@earendil-works/pi-roam/v1/web/transcript";
import { useEffect, useEffectEvent, useState } from "react";
import { GoalStatus, type Inspection } from "./contract.ts";
import { elapsed, tokens } from "./format.ts";
import css from "./goal.module.css";
import { goal } from "./plugin.ts";

const messages = goal.messages({
  en: {
    scope:"Main answers only · other requests not attributed", missing:"Answers without usage", tools:"Tool tokens (separate)", unknown:"Tools without usage", excess:"Over budget",
    milestones: "Milestones", done: "Verified", current: "Current", pending: "Pending",
    title: "Goal", repetition:"Repeated answer", failures:"Repeated tool failure", "no-result":"No new tool result",
    active: "Pursuing goal", paused: "Goal paused", blocked: "Goal blocked", complete: "Goal achieved",
    budget: "Goal unmet", unlimited: "no limit",
    more: "Automatic continuations", help: "Ask the agent to pause, resume or clear the goal. Stop interrupts immediately.",
  },
  nl: {
    scope:"Alleen hoofdantwoorden · overige aanvragen niet toegerekend", missing:"Antwoorden zonder meting", tools:"Tooltokens (apart)", unknown:"Tools zonder meting", excess:"Boven budget",
    milestones: "Mijlpalen", done: "Geverifieerd", current: "Huidig", pending: "Gepland",
    title: "Doel", repetition:"Herhaald antwoord", failures:"Herhaalde toolfout", "no-result":"Geen nieuw toolresultaat",
    active: "Doel actief", paused: "Doel gepauzeerd", blocked: "Doel geblokkeerd", complete: "Doel bereikt",
    budget: "Budget bereikt", unlimited: "onbeperkt",
    more: "Automatische vervolgrondes", help: "Vraag de agent om het doel te pauzeren, hervatten of wissen. Stop onderbreekt meteen.",
  },
});

export default defineFacet((_host, self) => {
  self.contribute(Translations, messages.translations);
  composerPart(self, { slot: "footer", part: goal.id("meter"), component: Indicator });
  toolCard(self, "goal", {
    describe: () => ({ kind: "tool", verb: messages.message("title") }),
    summary: count => ({ message: messages.message("title"), count }),
  });
});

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
  const [sample, show] = useState<(Inspection & { at: number }) | null>(null);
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

function Badge({ meter: m, elapsedMs, at, coverage, plan }: Inspection & { at: number }) {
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
  const count = plan && `${plan.ends.length}/${plan.titles.length}`;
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
        aria-label={[label, count && `${t("milestones")} ${count}`, stat].filter(Boolean).join(" · ")} openOnHover delay={180} closeDelay={120}
      >
        <svg aria-hidden="true" viewBox="0 0 16 16" fill="currentColor">
          <path d="M2 1.5a.8.8 0 0 1 1.6 0v.4C7-.8 10 5 14 2v7c-4 3-7-2.8-10.4-.1v5.6a.8.8 0 0 1-1.6 0z" />
        </svg>
        <span data-goal-label="">{label}</span>
        {count && <span data-goal-label="">{count}</span>}
        <span className={css.stat}>{stat}</span>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner side="top" align="start" sideOffset={4}>
          <Popover.Popup>
            <section className={css.panel}>
              <Popover.Title>{label}</Popover.Title>
              <div className={css.objective}>{m.objective}</div>
              {plan && <>
                <div>{t("milestones")} · {count}</div>
                <progress max={plan.titles.length} value={plan.ends.length} aria-label={t("milestones")} />
                <ol className={css.plan}>
                  {plan.titles.map((title, i) => {
                    const state = i < plan.ends.length ? "done" : i === plan.ends.length ? "current" : "pending";
                    const spent = (plan.ends[i] ?? m.used) - (plan.ends[i - 1] ?? 0);
                    return <li key={i} data-milestone={state} aria-current={state === "current" ? "step" : undefined}>
                      <span role="img" aria-label={t(state)}>{state === "done" ? "✓" : state === "current" ? "◉" : "○"}</span>
                      <span>{title}</span>
                      {state !== "pending" && <small title={`${spent.toLocaleString(lang)} tokens`}>{tokens(spent)} tokens</small>}
                    </li>;
                  })}
                </ol>
              </>}
              {m.budget !== null && <progress max={m.budget} value={Math.min(m.budget, m.used)} aria-label={usage} />}
              <div>{usage}</div>
              <small>{t("scope")}</small>
              <div>{t("tools")}: {tokens(coverage.reportedToolTokens)} · {t("unknown")}: {coverage.unreportedTools}</div>
              <div>{t("missing")}: {coverage.missingAnswers}</div>
              {coverage.overrun>0 && <div>{t("excess")}: {coverage.overrun}</div>}
              {m.warning && <strong role="status">{t(m.warning)}</strong>}
              <div>{t("more")}: {m.rounds}</div>
              <div className={css.help}>{t("help")}</div>
            </section>
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}
