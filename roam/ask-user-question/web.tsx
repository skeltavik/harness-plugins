import { Button, Card, Heading, IconButton, KeyboardKey, Stack, TextArea } from "@earendil-works/elanor-react";
import { Markdown, imageLinks } from "@earendil-works/elanor-markdown/react";
import { defineFacet, type SessionId, Translations } from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import {
  CheckIcon, ChevronLeftIcon, ChevronRightIcon, ExpandLessIcon, ExpandMoreIcon, plugin, useAction, useHeld, useMessages, usePageSlot,
} from "@earendil-works/pi-roam/v1/web";
import { composerPart, type ComposerButtonProps, toolCard } from "@earendil-works/pi-roam/v1/web/transcript";
import { type KeyboardEvent, useId, useLayoutEffect, useRef } from "react";
import { Questionnaire, type Pending, type Response, type Submission } from "./contract.ts";
import { messages } from "./messages.ts";
import { questions } from "./plugin.ts";
import css from "./panel.module.css";

export default defineFacet((_host, self) => {
  self.contribute(Translations, messages.translations);
  composerPart(self, { slot: "below", part: questions.id("panel"), component: Indicator });
  toolCard(self, "ask_user_question", {
    describe: () => ({ kind: "tool", verb: messages.message("ask") }),
    summary: count => ({ message: messages.message("title"), count }),
  });
});

function Indicator({ where: { session, conversation } }: ComposerButtonProps) {
  return session && conversation
    ? <Watch key={session + "/" + conversation} session={session} conversation={conversation} />
    : null;
}

type Draft = Response & { writing: boolean; noting: boolean };
type Form = { task: number; drafts: Draft[]; index: number; collapsed: boolean };
// The host remounts its composer when switching between desktop and phone.
// Keep drafts on this page only, never in the worker or browser storage.
const Drafts = plugin(questions.name).pageSlot<Form | null>("drafts", { initial: null });

function Watch(target: { session: SessionId; conversation: ConversationKey }) {
  const state = useHeld(Questionnaire, target, ["current"]);
  const sender = state.kind === "ready" ? state.held.can.send : undefined;
  const pending = state.kind === "ready" && state.held.data.current?.pending;
  const action = useAction(sender);
  const [saved, save] = usePageSlot(Drafts, target.session + "/" + target.conversation);
  useLayoutEffect(() => {
    if (pending === null && saved) save(null);
  }, [pending, saved, save]);
  if (!sender || !pending) return null;
  // A page slot from the previous UI can still point at its removed review step.
  const form = saved?.task === pending.task ? { ...saved, index: Math.min(saved.index, pending.questions.length - 1) } : {
    task: pending.task, collapsed: false, index: 0,
    drafts: pending.questions.map(() => ({ picks: [], notes: "", custom: "", writing: false, noting: false })),
  };
  return <Panel key={pending.task} {...pending} busy={action.pending} error={action.error}
    form={form} update={change => save({ ...form, ...change })}
    send={input => void action.run(ctx => sender.respond(input, ctx))} />;
}

const hasAnswer = (d: Draft) => !!(d.picks.length || (d.writing && d.custom.trim()) || d.notes.trim());

function Panel({ task, questions: list, busy, error, send, form, update }: Pending & {
  busy: boolean; error?: string; send: (input: Submission) => void;
  form: Form; update: (change: Partial<Form>) => void;
}) {
  const { t, locale } = useMessages(messages);
  const { collapsed, index, drafts } = form;
  const go = (index: number) => update({ index });
  const collapse = (collapsed: boolean) => update({ collapsed });
  const group = useId();
  const body = useRef<HTMLDivElement>(null);
  const custom = useRef<HTMLTextAreaElement>(null);
  const notes = useRef<HTMLTextAreaElement>(null);
  const fold = useRef<HTMLButtonElement>(null);
  const q = list[index]!;
  const d = drafts[index]!;
  const last = index === list.length - 1;
  const ready = drafts.some(hasAnswer);
  const free = q.options.length;
  const number = (n: number) => n.toLocaleString(locale);
  const advance = () => last ? submit(false) : go(index + 1);
  const option = (i: number) => body.current?.querySelector<HTMLButtonElement>(`[data-row="${i}"]`);
  function patch(change: Partial<Draft>) {
    update({ drafts: drafts.map((item, i) => i === index ? { ...item, ...change } : item) });
  }
  function choose(i: number) {
    if (busy) return;
    if (i === free) {
      if (d.writing && !q.multiSelect) return custom.current?.focus();
      patch({ writing: !d.writing, picks: q.multiSelect ? d.picks : [] });
    } else if (q.multiSelect) {
      patch({ picks: d.picks.includes(i) ? d.picks.filter(n => n !== i) : [...d.picks, i] });
    } else patch({ picks: [i], writing: false });
  }
  function submit(cancelled: boolean) {
    if (busy || (!cancelled && !ready)) return;
    send({ task, cancelled, globalNote: "",
      responses: cancelled ? [] : drafts.map(row => ({
        picks: row.picks, custom: row.writing ? row.custom : "", notes: row.notes,
      })) });
  }
  function keys(e: KeyboardEvent<HTMLElement>) {
    if (e.nativeEvent.isComposing || e.defaultPrevented || busy) return;
    const target = e.target as HTMLElement;
    const handled = () => { e.preventDefault(); e.stopPropagation(); };
    if (e.key === "Escape" && !collapsed) { handled(); collapse(true); return; }
    if (collapsed) return;
    if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { handled(); if (!e.repeat) advance(); return; }
    if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey || target.closest("textarea,input,[contenteditable],summary,a")) return;
    const row = target.closest<HTMLElement>("[data-row]");
    if (/^[1-5]$/.test(e.key) && Number(e.key) <= free + 1) {
      handled();
      if (e.repeat) return;
      const i = Number(e.key) - 1;
      option(i)?.focus();
      choose(i);
    } else if (row && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
      handled();
      const i = (Number(row.dataset.row) + (e.key === "ArrowUp" ? free : 1)) % (free + 1);
      option(i)?.focus();
      if (!q.multiSelect && i !== free) choose(i);
    } else if (row && e.key === "Enter") {
      handled();
      if (e.repeat) return;
      const i = Number(row.dataset.row);
      if (i === free) custom.current ? custom.current.focus() : choose(i);
      else if (q.multiSelect ? hasAnswer(d) : d.picks.includes(i)) advance();
      else choose(i);
    }
  }
  useLayoutEffect(() => {
    if (collapsed) { fold.current?.focus({ preventScroll: true }); return; }
    const region = body.current;
    if (!region) return;
    region.scrollTop = 0;
    // Never intercept typing in another pane or steal a non-empty chat draft.
    const active = document.activeElement;
    const local = region.closest("[data-questionnaire]");
    const field = local?.closest("[data-composer-below]")?.previousElementSibling;
    if (active && active !== document.body && !local?.contains(active) &&
      !(field?.contains(active) && active.matches('[contenteditable=true]') && !active.textContent?.trim())) return;
    region.querySelector<HTMLButtonElement>('[data-row][aria-pressed=true]')
      ?.focus({ preventScroll: true });
    if (!region.contains(document.activeElement)) option(0)?.focus({ preventScroll: true });
  }, [index, collapsed]);
  useLayoutEffect(() => { if (d.writing) custom.current?.focus(); }, [d.writing]);
  useLayoutEffect(() => { if (d.noting) notes.current?.focus(); }, [d.noting]);

  return (
    <Card render={<section />} padded={false} className={css.panel} data-questionnaire="" aria-label={t("title")}
      onKeyDown={keys} onMouseDown={e => e.stopPropagation()}>
      <header className={css.head}>
        {collapsed ? <Button density="compact" hierarchy="tertiary" onClick={() => collapse(false)}>
          {t("wait", number(drafts.filter(hasAnswer).length), number(list.length))}
        </Button> : <>
          <Heading level={3} size={6} id={group} aria-live="polite">{q.question}</Heading>
          {list.length > 1 && <Stack direction="row" gap="xxSmall" align="center" className={css.pages}>
            <IconButton hierarchy="tertiary" aria-label={t("back")} disabled={!index} data-question-tab={index - 1}
              onClick={() => go(index - 1)}><ChevronLeftIcon /></IconButton>
            <span title={q.header}>{t("page", number(index + 1), number(list.length))}</span>
            <IconButton hierarchy="tertiary" aria-label={t("next")} disabled={last} data-question-tab={index + 1}
              onClick={() => go(index + 1)}><ChevronRightIcon /></IconButton>
          </Stack>}
        </>}
        <IconButton ref={fold} hierarchy="tertiary" aria-expanded={!collapsed}
          aria-label={collapsed ? t("expand") : t("collapse")} onClick={() => collapse(!collapsed)}>
          {collapsed ? <ExpandMoreIcon /> : <ExpandLessIcon />}
        </IconButton>
      </header>
      {!collapsed && <>
        <div className={css.body} ref={body} key={index} role="group" aria-labelledby={group}>
          {q.multiSelect && <div className={css.hint}>{t("many")}</div>}
          {[...q.options, null].map((item, i) => {
            const selected = item ? d.picks.includes(i) : d.writing;
            return <div key={i}>
              <Button hierarchy="tertiary" density="compact" className={css.choice} data-row={i}
                data-question-choice={item ? i : undefined} data-question-custom={!item ? "" : undefined}
                aria-pressed={selected} aria-keyshortcuts={String(i + 1)}
                onClick={e => { e.currentTarget.focus({ preventScroll: true }); choose(i); }}>
                <KeyboardKey aria-hidden="true">{number(i + 1)}</KeyboardKey>
                <span className={css.copy}>
                  <span>{item ? item.label : t("custom")}</span>
                  {item && <span className={css.description}>{item.description}</span>}
                </span>
                {selected && <CheckIcon aria-hidden="true" />}
              </Button>
              {item?.preview && <details className={css.preview}>
                <summary>{t("preview")}</summary>
                <Markdown text={item.preview} components={imageLinks} breaks />
              </details>}
            </div>;
          })}
          {d.writing && <TextArea ref={custom} aria-label={t("custom")} data-custom-text="" placeholder={t("custom")}
            rows={2} maxLength={2000} value={d.custom} onValueChange={custom => patch({ custom })} />}
          {d.noting && <TextArea ref={notes} data-question-notes="" rows={2} maxLength={2000} value={d.notes}
            aria-label={t("noteHint")} placeholder={t("noteHint")} onValueChange={notes => patch({ notes })} />}
          {error && <div role="alert">{error}</div>}
        </div>
        <Stack direction="row" wrap="wrap" gap="xSmall" align="center" className={css.actions}>
          <Button density="compact" hierarchy="tertiary" disabled={busy} data-question-cancel="" onClick={() => submit(true)}>{t("cancel")}</Button>
          <Button density="compact" hierarchy="tertiary" data-add-note="" aria-expanded={d.noting}
            onClick={() => patch({ noting: !d.noting })}>{t(d.notes.trim() ? "editNote" : "note")}</Button>
          <Button density="compact" data-question-next="" title={t("shared")} disabled={busy || (last && !ready)}
            onClick={advance}>
            {last ? t("submit") : hasAnswer(d) ? t("next") : t("skip")}
            <span className={css.enter} aria-hidden="true">↵</span>
          </Button>
        </Stack>
      </>}
    </Card>
  );
}
