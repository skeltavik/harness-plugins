import { defineFacet, type SessionId, Translations } from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { useHeld, useMessages } from "@earendil-works/pi-roam/v1/web";
import {
  composerPart, type ComposerButtonProps, toolCard,
} from "@earendil-works/pi-roam/v1/web/transcript";
import { useId, useLayoutEffect, useRef, useState } from "react";
import { Checklist, type List } from "./contract.ts";
import { todos } from "./plugin.ts";
import css from "./todos.module.css";

const messages = todos.messages({
  en: {
    title: "Todos",
    pending: "Pending", in_progress: "In progress", completed: "Completed",
    read: "Read todos", edit: "Update todos", summary: "Todos",
  },
  nl: {
    title: "Todos",
    pending: "Open", in_progress: "Bezig", completed: "Afgerond",
    read: "Todos lezen", edit: "Todos bijwerken", summary: "Todos",
  },
});

export default defineFacet((_host, self) => {
  self.contribute(Translations, messages.translations);
  composerPart(self, { slot: "below", part: todos.id("panel"), component: Indicator });
  toolCard(self, "todo", {
    describe({ args }) {
      const read = args.kind === "object" && args.value.items === undefined;
      return { kind: read ? "read" : "edit", verb: read ? messages.message("read") : messages.message("edit") };
    },
    summary: count => ({ message: messages.message("summary"), count }),
  });
});

function Indicator({ where: { session, conversation } }: ComposerButtonProps) {
  return session && conversation
    ? <Watch key={session + "/" + conversation} session={session} conversation={conversation} />
    : null;
}

function Watch(target: { session: SessionId; conversation: ConversationKey }) {
  const state = useHeld(Checklist, target, ["list"]);
  const list = state.kind === "ready" ? state.held.data.list : null;
  return list?.items.length ? <Panel items={list.items} /> : null;
}

function Panel({ items }: List) {
  const { t } = useMessages(messages);
  const [expanded, setExpanded] = useState(true);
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
    <section className={css.panel} data-todos-panel="" data-complete={done === items.length || undefined}>
      <button type="button" className={css.heading} aria-expanded={expanded} aria-controls={listId}
        onClick={() => setExpanded(value => !value)}>
        <span className={css.dot} aria-hidden="true" />
        <span className={css.count}>{t("title")} ({done}/{items.length})</span>
        {!expanded && active >= 0 && <span className={css.hint}>{items[active]!.text}</span>}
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
            <span title={text}>{text}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}
