import { defineFacet, type SessionId, Translations } from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { useAction, useHeld, useMessages } from "@earendil-works/pi-roam/v1/web";
import { useMainConversation } from "@earendil-works/pi-roam/v1/web/sessions";
import { composerPart, type ComposerButtonProps } from "@earendil-works/pi-roam/v1/web/transcript";
import { useEffect, useState } from "react";
import { Jobs, type JobView } from "./contract.ts";
import { asyncWorkloads } from "./plugin.ts";
import css from "./async-workloads.module.css";

const messages = asyncWorkloads.messages({
  en: {
    title: "Jobs",
    queued: "queued",
    running: "running",
    done: "done",
    failed: "failed",
    cancelled: "cancelled",
    interrupted: "interrupted",
    tool: "Tool",
    shell: "Shell",
    agent: "Agent",
  },
  nl: {
    title: "Jobs",
    queued: "wacht",
    running: "bezig",
    done: "klaar",
    failed: "mislukt",
    cancelled: "geannuleerd",
    interrupted: "onderbroken",
    tool: "Tool",
    shell: "Shell",
    agent: "Agent",
  },
});

const NONE = [] as const;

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
  const { t } = useMessages(messages);
  const hold = useHeld(Jobs, { session }, NONE);
  const held = hold.kind === "ready" ? hold.held : undefined;
  const api = held?.plain;
  const { overlap } = useAction(held);
  const [jobs, setJobs] = useState<JobView[]>([]);
  const [expanded, setExpanded] = useState(true);
  const isMain = main.kind === "ready" && main.main === conversation;

  useEffect(() => {
    if (!api || !isMain) {
      setJobs([]);
      return;
    }
    let disposed = false;
    let timer: number | undefined;
    let pending = false;
    async function refresh() {
      if (disposed || pending || document.hidden || !api) return;
      pending = true;
      try {
        const result = await overlap((ctx) => api.list({}, ctx));
        if (!disposed && result.kind === "done") setJobs(result.value);
      } finally {
        pending = false;
        if (!disposed) timer = window.setTimeout(() => void refresh(), 1000);
      }
    }
    void refresh();
    const visible = () => {
      if (document.hidden) window.clearTimeout(timer);
      else void refresh();
    };
    document.addEventListener("visibilitychange", visible);
    return () => {
      disposed = true;
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", visible);
    };
  }, [api, isMain, overlap]);

  const active = jobs.filter((job) => job.status === "queued" || job.status === "running");
  if (!isMain || !active.length) return null;
  return (
    <section className={css.panel} data-async-jobs-panel="">
      <button
        type="button"
        className={css.heading}
        aria-expanded={expanded}
        onClick={() => setExpanded((value) => !value)}
      >
        <span className={css.dot} aria-hidden="true" />
        <span>
          {t("title")} ({active.length})
        </span>
        <svg aria-hidden="true" viewBox="0 0 16 16" stroke="currentColor" fill="none"
          strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
          <path d="m3 5 5 5 5-5" />
        </svg>
      </button>
      {expanded && (
        <ul className={css.list}>
          {active.map((job) => (
            <li key={job.id} data-status={job.status}>
              <span className={css.kind}>{t(job.kind)}</span>
              <span className={css.label} title={job.label}>{job.label}</span>
              <span className={css.status}>{t(job.status)}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
