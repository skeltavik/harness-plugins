import type { SessionId } from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { useHeld, useMessages } from "@earendil-works/pi-roam/v1/web";
import type { ComposerButtonProps } from "@earendil-works/pi-roam/v1/web/transcript";
import { useId, useLayoutEffect, useRef, useState } from "react";
import { Checklist, type List } from "./contract.ts";
import { messages } from "./messages.ts";
import css from "./todos.module.css";

export type Target = { session: SessionId; conversation: ConversationKey };

export function ChecklistLine({ where: { session, conversation } }: ComposerButtonProps) {
  return session && conversation
    ? <Tasks key={session + "/" + conversation} target={{ session, conversation }} />
    : null;
}

export function Tasks({ target, embedded = false }: { target: Target; embedded?: boolean }) {
  const state = useHeld(Checklist, target, ["list"]);
  const list = state.kind === "ready" ? state.held.data.list : null;
  return list?.items.length ? <Panel items={list.items} embedded={embedded} /> : null;
}

function Panel({ items, embedded }: List & { embedded: boolean }) {
  const { t, locale } = useMessages(messages);
  const [expanded, setExpanded] = useState(!embedded);
  const listId = useId();
  const list = useRef<HTMLUListElement>(null);
  const done = items.filter(item => item.status === "completed").length;
  const active = items.findIndex(item => item.status === "in_progress");
  const focus = active >= 0 ? active : items.findIndex(item => item.status === "pending");

  // Scroll only the checklist, never the transcript or its enclosing pane.
  useLayoutEffect(() => {
    const node = list.current;
    const row = node?.children[focus];
    if (!expanded || !node || !row) return;
    const box = node.getBoundingClientRect();
    const target = row.getBoundingClientRect();
    if (target.top < box.top || target.bottom > box.bottom) {
      node.scrollTop += target.top - box.top - box.height / 3;
    }
  }, [expanded, focus]);

  return (
    <section className={css.panel} data-todos-panel={embedded ? "goal" : "composer"} data-complete={done === items.length || undefined}>
      <button type="button" className={css.heading} aria-expanded={expanded} aria-controls={listId}
        onClick={() => setExpanded(value => !value)}>
        <span className={css.dot} aria-hidden="true" />
        <span className={css.count}>{t("tasks", done.toLocaleString(locale), items.length.toLocaleString(locale))}</span>
        {!expanded && active >= 0 && <span className={css.hint} dir="auto">{items[active]!.text}</span>}
        <svg aria-hidden="true" viewBox="0 0 16 16" stroke="currentColor" fill="none"
          strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
          <path d="m3 6 5 5 5-5" />
        </svg>
      </button>
      <ul id={listId} ref={list} hidden={!expanded}>
        {items.map(({ text, status }, index) => (
          <li key={index} data-status={status}>
            <svg role="img" aria-label={t(status)} viewBox="0 0 16 16" fill="none"
              stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
              {status === "completed" ? <path d="m2 8 4 4 8-8" /> : <>
                <circle cx="8" cy="8" r="5.5" />
                {status === "in_progress" && <path d="M8 2.5a5.5 5.5 0 0 0 0 11Z" fill="currentColor" />}
              </>}
            </svg>
            <span dir="auto" title={text}>{text}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}
