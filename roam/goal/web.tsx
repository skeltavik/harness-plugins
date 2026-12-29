import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { AgentConversation } from "@earendil-works/pi-roam/v1/sessions";
import { type ConversationView, type LiveState, Popover, usePopup, useAction, useHeld, useMessages } from "@earendil-works/pi-roam/v1/web";
import { useMainConversation } from "@earendil-works/pi-roam/v1/web/sessions";
import { composerPart, type ComposerButtonProps, toolCard } from "@earendil-works/pi-roam/v1/web/transcript";
import { useEffect, useEffectEvent, useState } from "react";
import { GoalStatus, type Inspection } from "./contract.ts";
import { elapsed, tokens } from "./format.ts";
import css from "./goal.module.css";
import { goal } from "./plugin.ts";
import { messages } from "./messages.ts";
import { ChecklistLine, Tasks, type Target } from "./tasks.tsx";

export default defineFacet((_host, self) => {
  self.contribute(Translations, messages.translations);
  composerPart(self, { slot: "footer", part: goal.id("meter"), component: Indicator });
  composerPart(self, { slot: "below", part: goal.id("panel"), component: ChecklistLine });
  toolCard(self, "todo", {
    describe({ args }) {
      const read = args.kind === "object" && args.value.items === undefined;
      return { kind: read ? "read" : "edit", verb: read ? messages.message("read") : messages.message("edit") };
    },
    summary: count => ({ message: messages.message("todos"), count }),
  });
  toolCard(self, "goal", {
    describe: () => ({ kind: "tool", verb: messages.message("title") }),
    summary: count => ({ message: messages.message("title"), count }),
  });
});

function Indicator({ where: { session, conversation } }: ComposerButtonProps) {
  if (!session || !conversation) return null;
  return <Watch key={session + "/" + conversation} session={session} conversation={conversation} />;
}

function Watch(target: Target) {
  const main = useMainConversation(target.session);
  if (main.kind !== "ready" || main.main !== target.conversation) return null;
  return <MeterLine {...target} />;
}

function MeterLine(target: Target) {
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
  return sample && reader ? <Badge target={target} {...sample} /> : null;
}

function Badge({ target, meter: m, elapsedMs, at, coverage, plan }: Inspection & { target: Target; at: number }) {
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
  const plurals = new Intl.PluralRules(locale);
  const number = (n: number) => n.toLocaleString(locale);
  const compact = (n: number) => tokens(n, locale);
  const count = plan && t("progress", number(plan.ends.length), number(plan.titles.length));
  const stat = m.budget === null
    ? elapsed(elapsedMs + (running ? Math.max(0, now - at) : 0), locale)
    : t("ratio", compact(m.used), compact(m.budget));
  const usage = m.budget === null
    ? t("unlimited", number(m.used), plurals.select(m.used))
    : t("budgetUsage", number(m.used), number(m.budget));
  return (
    <Popover.Root popup={popup}>
      <Popover.Trigger
        className={css.badge} data-goal-status={m.status}
        aria-label={count ? t("planLabel", label, count, stat) : t("label", label, stat)} openOnHover delay={180} closeDelay={120}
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
              <div className={css.objective} dir="auto">{m.objective}</div>
              <Tasks target={target} embedded />
              {plan && count && <>
                <div>{t("plan", count)}</div>
                <progress max={plan.titles.length} value={plan.ends.length} aria-label={t("milestones")} />
                <ol className={css.plan}>
                  {plan.titles.map((title, i) => {
                    const state = i < plan.ends.length ? "done" : i === plan.ends.length ? "current" : "pending";
                    const spent = (plan.ends[i] ?? m.used) - (plan.ends[i - 1] ?? 0);
                    return <li key={i} data-milestone={state} aria-current={state === "current" ? "step" : undefined}>
                      <span role="img" aria-label={t(state)}>{state === "done" ? "✓" : state === "current" ? "◉" : "○"}</span>
                      <span dir="auto">{title}</span>
                      {state !== "pending" && <small title={t("tokens", number(spent), plurals.select(spent))}>{t("tokens", compact(spent), plurals.select(spent))}</small>}
                    </li>;
                  })}
                </ol>
              </>}
              {m.budget !== null && <progress max={m.budget} value={Math.min(m.budget, m.used)} aria-label={usage} />}
              <div>{usage}</div>
              <small>{t("scope")}</small>
              <div>{t("tools", compact(coverage.reportedToolTokens), number(coverage.unreportedTools))}</div>
              <div>{t("missing", number(coverage.missingAnswers))}</div>
              {coverage.overrun>0 && <div>{t("excess", number(coverage.overrun))}</div>}
              {m.warning && <strong role="status">{t(m.warning)}</strong>}
              <div>{t("more", number(m.rounds))}</div>
              <div className={css.help}>{t("help")}</div>
            </section>
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}
