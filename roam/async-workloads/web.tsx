import { defineFacet, type SessionId, Translations, withAbortSignal } from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { useAction, useHeld, useMessages } from "@earendil-works/pi-roam/v1/web";
import { useMainConversation } from "@earendil-works/pi-roam/v1/web/sessions";
import { composerPart, type ComposerButtonProps } from "@earendil-works/pi-roam/v1/web/transcript";
import { useEffect, useEffectEvent, useId, useLayoutEffect, useRef, useState } from "react";
import { Jobs, type JobView } from "./contract.ts";
import { asyncWorkloads } from "./plugin.ts";
import css from "./async-workloads.module.css";

const RESULT_VISIBLE_MS = 10_000;

const messages = asyncWorkloads.messages({
  en: {
    title: "Jobs", active: "Active jobs", close: "Collapse jobs", recent: "Recent jobs", output: "Output", back: "Back to jobs",
    refresh: "Refresh output", loading: "Loading…", unavailable: "Output unavailable", empty: "No output",
    queued: "queued", running: "running", done: "done", failed: "failed", cancelled: "cancelled",
    interrupted: "interrupted", tool: "Tool", shell: "Shell", agent: "Agent", plugin: "Plugin",
  },
  nl: {
    title: "Jobs", active: "Actieve jobs", close: "Jobs inklappen", recent: "Recente jobs", output: "Uitvoer", back: "Terug naar jobs",
    refresh: "Uitvoer vernieuwen", loading: "Laden…", unavailable: "Uitvoer niet beschikbaar", empty: "Geen uitvoer",
    queued: "wacht", running: "bezig", done: "klaar", failed: "mislukt", cancelled: "geannuleerd",
    interrupted: "onderbroken", tool: "Tool", shell: "Shell", agent: "Agent", plugin: "Plugin",
  },
});

export default defineFacet((_host, self) => {
  self.contribute(Translations, messages.translations);
  composerPart(self, { slot: "below", part: asyncWorkloads.id("panel"), component: Indicator });
});

function Indicator({ where: { session, conversation } }: ComposerButtonProps) {
  return session && conversation ? (
    <Watch key={session + "/" + conversation} session={session} conversation={conversation} />
  ) : null;
}

function Watch({ session, conversation }: { session: SessionId; conversation: ConversationKey }) {
  const main = useMainConversation(session);
  if (main.kind !== "ready" || main.main !== conversation) return null;
  return <Panel session={session} />;
}

function duration(job: JobView, now: number) {
  const seconds = Math.max(0, Math.floor(((job.end ?? now) - job.start) / 1000));
  const pad = (n: number) => String(n).padStart(2, "0");
  const minutes = Math.floor(seconds / 60);
  return (minutes >= 60 ? Math.floor(minutes / 60) + ":" + pad(minutes % 60) : minutes) + ":" + pad(seconds % 60);
}

function live(job: JobView) {
  return job.status === "running" || job.status === "queued";
}

function Mark({ status }: { status: JobView["status"] }) {
  const path = {
    running: "M8 2a6 6 0 1 1-6 6", queued: "M8 4.5V8l2.5 1.5", done: "M3 8l3.5 3.5L13 5",
    failed: "M8 4.5v4M8 11.5v.1", cancelled: "M4 12l8-8", interrupted: "M6 6v4M10 6v4",
  }[status];
  return <svg className={css.mark} aria-hidden="true" viewBox="0 0 16 16">
    {status !== "done" && <circle cx="8" cy="8" r="6" />}
    <path d={path} />
  </svg>;
}

function Panel({ session }: { session: SessionId }) {
  const { t } = useMessages(messages);
  const hold = useHeld(Jobs, { session }, ["items"]);
  const held = hold.kind === "ready" ? hold.held : undefined;
  const items = held?.data.items ?? [];
  const active = items.filter(live);
  const recent = items.filter(job => !live(job));
  const first = active.find(job => job.status === "running") ?? active[0];
  const [expanded, expand] = useState(false);
  const [selected, select] = useState<string>();
  const job = items.find(item => item.id === selected);
  const [now, tick] = useState(Date.now);
  const listId = useId();
  const ticking = !!first;
  useEffect(() => {
    if (!ticking) return;
    tick(Date.now());
    const timer = window.setInterval(() => tick(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [ticking]);
  // Use the last finish time, not the mount time: reloading or opening the
  // list must not restart the grace period. Keep the feed mounted for new jobs.
  const finished = first ? undefined : recent[0]?.end;
  const hideAt = finished === undefined ? 0 : finished + RESULT_VISIBLE_MS;
  useEffect(() => {
    if (!hideAt) return;
    const remaining = Math.min(RESULT_VISIBLE_MS, hideAt - Date.now());
    if (remaining <= 0) {
      tick(Date.now());
      return;
    }
    const timer = window.setTimeout(() => tick(hideAt), remaining);
    return () => window.clearTimeout(timer);
  }, [hideAt]);
  if (!items.length || (!first && !expanded && now >= hideAt)) return null;
  const canRead = !!held?.can.send;
  const summary = first ?? recent[0]!;
  const title = first ? `${t("active")} (${active.length})` : `${t("recent")} (${recent.length})`;
  function close() {
    expand(false);
    select(undefined);
  }
  if (expanded && job && canRead) {
    return <section className={css.panel} data-async-jobs-panel="" aria-label={t("title")}>
      <Output key={job.id} session={session} job={job} close={close}
        back={items.length > 1 ? () => select(undefined) : undefined} />
    </section>;
  }
  return (
    <section className={css.panel} data-async-jobs-panel="" aria-label={t("title")}>
      <button type="button" className={css.heading} data-status={summary.status}
        aria-expanded={expanded} aria-controls={expanded ? listId : undefined}
        aria-label={expanded ? t("close") : `${title} · ${summary.label} · ${t(summary.status)}`}
        onClick={() => {
          if (expanded) return close();
          expand(true);
          if (canRead && items.length === 1) select(summary.id);
        }}>
        {expanded ? <span className={css.label}>{title}</span> : <>
          <Mark status={summary.status} />
          {!first && <span className={css.recent}>{t("recent")}</span>}
          <span className={css.label} title={summary.label}>{summary.label}</span>
          {active.length > 1 && <span className={css.count}>+{active.length - 1}</span>}
          <span>{duration(summary, now)}</span>
        </>}
        <svg className={css.chevron} aria-hidden="true" viewBox="0 0 16 16"><path d="m3 6 5 5 5-5" /></svg>
      </button>
      {expanded && <div id={listId} className={css.list}>
        {[...active, ...recent].map(item => <div key={item.id}>
          {first && item === recent[0] && <div className={css.caption}>{t("recent")}</div>}
          <button type="button" className={css.row}
            disabled={!canRead} data-status={item.status} data-job-id={item.id}
            title={`${item.label} · ${t(item.kind)} · ${item.id}`} onClick={() => select(item.id)}>
            <Mark status={item.status} />
            <span className={css.label}>{item.label}</span>
            <span>{t(item.status)}</span>
            <span>{duration(item, now)}</span>
            {canRead && <svg aria-hidden="true" viewBox="0 0 16 16"><path d="m6 3 5 5-5 5" /></svg>}
          </button>
        </div>)}
      </div>}
    </section>
  );
}

// Only the selected row requests output. A status change (especially completion)
// fetches a fresh snapshot; the elapsed clock never makes a worker request.
function Output({ session, job, back, close }: {
  session: SessionId; job: JobView; back?: () => void; close: () => void;
}) {
  const { t } = useMessages(messages);
  const remote = useHeld(Jobs, { session }, []);
  const reader = remote.kind === "ready" ? remote.held.can.send : undefined;
  const { overlap, pending } = useAction(reader);
  const request = useEffectEvent(overlap);
  const [attempt, retry] = useState(0);
  const [text, show] = useState<string | null>();
  const pre = useRef<HTMLPreElement>(null);
  useEffect(() => {
    if (!reader) return;
    const controller = new AbortController();
    const { signal } = controller;
    void request(ctx => reader.output(job.id, withAbortSignal(signal, ctx))).then(result => {
      if (!signal.aborted) show(result.kind === "done" ? result.value : null);
    }).catch(() => { if (!signal.aborted) show(null); });
    return () => controller.abort();
  }, [reader, job.id, job.status, attempt]);
  useLayoutEffect(() => {
    if (pre.current) pre.current.scrollTop = pre.current.scrollHeight;
  }, [text]);
  return <div data-job-output="">
    <div className={css.toolbar} data-status={job.status}>
      {back ? <button type="button" onClick={back} aria-label={t("back")} title={t("back")}>
        <svg aria-hidden="true" viewBox="0 0 16 16"><path d="m10 3-5 5 5 5" /></svg>
      </button> : <Mark status={job.status} />}
      <span className={css.label} title={`${t(job.kind)} · ${job.label}`}>{job.label}</span>
      <span>{t(job.status)}{job.exitCode ? ` · exit ${job.exitCode}` : ""}</span>
      {(live(job) || text === null) && <button type="button" aria-label={t("refresh")} title={t("refresh")}
        disabled={pending} onClick={() => retry(n => n + 1)}>
        <svg aria-hidden="true" viewBox="0 0 16 16"><path d="M13 6a5.5 5.5 0 1 0 .2 3.5M13 2v4H9" /></svg>
      </button>}
      <button type="button" onClick={close} aria-label={t("close")} title={t("close")}>
        <svg aria-hidden="true" viewBox="0 0 16 16"><path d="m3 10 5-5 5 5" /></svg>
      </button>
    </div>
    <pre ref={pre} className={css.output} tabIndex={0} aria-label={t("output")}
      onMouseDown={event => event.stopPropagation()}>
      {!reader || text === undefined ? t("loading") : text === null ? t("unavailable") : text || t("empty")}
    </pre>
  </div>;
}
