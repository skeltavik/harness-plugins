import { Button, Checkbox, IconButton, Radio, SelectionControlAndLabel, TextArea } from "@earendil-works/elanor-react";
import { Markdown, imageLinks } from "@earendil-works/elanor-markdown/react";
import { defineFacet, type SessionId, Translations } from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import {
  CheckIcon, ExpandLessIcon, ExpandMoreIcon, plugin, useAction, useHeld, useMessages, usePageSlot,
} from "@earendil-works/pi-roam/v1/web";
import { composerPart, type ComposerButtonProps, toolCard } from "@earendil-works/pi-roam/v1/web/transcript";
import { useId, useLayoutEffect, useRef } from "react";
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
type Form = { task: number; drafts: Draft[]; index: number; collapsed: boolean; globalNote: string };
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
  const form = saved?.task === pending.task ? saved : {
    task: pending.task, collapsed: false, index: 0, globalNote: "",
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
  const { t } = useMessages(messages);
  const { collapsed, index, globalNote, drafts } = form;
  const go = (index: number) => update({ index });
  const collapse = (collapsed: boolean) => update({ collapsed });
  const group = useId();
  const body = useRef<HTMLDivElement>(null);
  const tabs = useRef<HTMLDivElement>(null);
  const custom = useRef<HTMLTextAreaElement>(null);
  const notes = useRef<HTMLTextAreaElement>(null);
  const q = list[index];
  const d = drafts[index];
  const review = index === list.length;
  const single = list.length === 1;
  const heading = <h3 id={group}>{q ? q.question : t("review")}
    {q?.multiSelect && <span className={css.hint}> {t("many")}</span>}
  </h3>;
  const ready = drafts.some(hasAnswer) || !!globalNote.trim();
  function patch(change: Partial<Draft>) {
    update({ drafts: drafts.map((item, i) => i === index ? { ...item, ...change } : item) });
  }
  function submit(cancelled: boolean) {
    if (busy || (!cancelled && !ready)) return;
    send({ task, cancelled, globalNote: cancelled ? "" : globalNote,
      responses: cancelled ? [] : drafts.map(row => ({
        picks: row.picks, custom: row.writing ? row.custom : "", notes: row.notes,
      })) });
  }
  useLayoutEffect(() => {
    if (body.current) body.current.scrollTop = 0;
    const strip = tabs.current;
    const tab = strip?.children[index] as HTMLElement | undefined;
    if (strip && tab) strip.scrollLeft = tab.offsetLeft - (strip.clientWidth - tab.offsetWidth) / 2;
  }, [index, collapsed]);
  useLayoutEffect(() => {
    if (d?.writing) custom.current?.focus();
  }, [d?.writing]);
  useLayoutEffect(() => {
    if (d?.noting) notes.current?.focus();
  }, [d?.noting]);

  return (
    <section className={css.panel} data-questionnaire="" aria-label={t("title")}
      onKeyDown={e => {
        if (e.nativeEvent.isComposing || e.defaultPrevented) return;
        if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); collapse(true); }
        if (!collapsed && e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
          e.preventDefault();
          if (review) submit(false);
          else go(index + 1);
        }
      }}>
      <header className={css.head}>
        {collapsed ? <button type="button" className={css.folded} onClick={() => collapse(false)}>
          {t("wait")} · {drafts.filter(hasAnswer).length}/{list.length}
        </button> : single ? heading : <div className={css.tabs} ref={tabs}>
          {[...list.map(item => item.header), t("review")].map((label, i) => (
            <button type="button" key={i} data-question-tab={i} aria-current={index === i ? "step" : undefined}
              onClick={() => go(i)}>
              {i < list.length && <span>{hasAnswer(drafts[i]!) ? <CheckIcon /> : i + 1}</span>}{label}
            </button>
          ))}
        </div>}
        <IconButton hierarchy="tertiary" className={css.fold} aria-expanded={!collapsed}
          aria-label={collapsed ? t("expand") : t("collapse")} onClick={() => collapse(!collapsed)}>
          {collapsed ? <ExpandMoreIcon /> : <ExpandLessIcon />}
        </IconButton>
      </header>
      {!collapsed && <>
        <div className={css.body} ref={body} key={index}>
          {q && d ? <>
            {!single && heading}
            <Choices question={q} draft={d} patch={patch} labelledBy={group} />
            {d.writing && <TextArea ref={custom} aria-label={t("custom")} data-custom-text=""
              rows={2} maxLength={2000} value={d.custom} onValueChange={custom => patch({ custom })} />}
            {d.noting && <TextArea ref={notes} data-question-notes="" rows={2} maxLength={2000} value={d.notes}
              aria-label={t("noteHint")} placeholder={t("noteHint")} onValueChange={notes => patch({ notes })} />}
          </> : <>
            {list.map((question, i) => {
              const row = drafts[i]!;
              const values = row.picks.map(n => question.options[n]!.label);
              if (row.writing && row.custom.trim()) values.push(row.custom.trim());
              return <button type="button" className={css.answer} key={i} onClick={() => go(i)}>
                <span>{question.question}</span>{" "}
                <strong>{values.join(" · ") || (row.notes.trim() ? t("noteHint") : t("empty"))}</strong>
                {row.notes.trim() && <span className={css.hint}>{row.notes}</span>}
              </button>;
            })}
            <TextArea data-global-note="" rows={1} maxLength={2000} value={globalNote}
              aria-label={t("global")} placeholder={t("global")} onValueChange={globalNote => update({ globalNote })} />
            <div className={css.hint}>{t("shared")}</div>
          </>}
          {error && <div role="alert">{error}</div>}
        </div>
        <footer className={css.actions}>
          <Button density="compact" hierarchy="tertiary" disabled={busy} data-question-cancel="" onClick={() => submit(true)}>{t("cancel")}</Button>
          {d && <Button density="compact" hierarchy="tertiary" data-add-note="" aria-expanded={d.noting}
            onClick={() => patch({ noting: !d.noting })}>{t("note")}{d.notes.trim() ? " •" : ""}</Button>}
          {index > 0 && <Button density="compact" hierarchy="tertiary" onClick={() => go(index - 1)}>{t("back")}</Button>}
          <Button density="compact" data-question-next="" disabled={busy || (review && !ready)}
            onClick={() => review ? submit(false) : go(index + 1)}>
            {review ? t("submit") : d && !hasAnswer(d) ? t("skip") : index === list.length - 1 ? t("review") : t("next")}
          </Button>
        </footer>
      </>}
    </section>
  );
}

function Choices({ question, draft, patch, labelledBy }: {
  question: Pending["questions"][number]; draft: Draft;
  patch: (change: Partial<Draft>) => void; labelledBy: string;
}) {
  const { t } = useMessages(messages);
  const { picks, writing } = draft;
  function control(index: number | "custom") {
    const marker = index === "custom" ? { "data-question-custom": "" } : { "data-question-choice": index };
    if (!question.multiSelect) return (
      <Radio.Root {...marker} value={index}><Radio.Indicator /></Radio.Root>
    );
    return (
      <Checkbox.Root {...marker} checked={index === "custom" ? writing : picks.includes(index)}
        onCheckedChange={checked => patch(index === "custom"
          ? { writing: checked }
          : { picks: checked ? [...picks, index] : picks.filter(n => n !== index) })}>
        <Checkbox.Indicator />
      </Checkbox.Root>
    );
  }
  const choices = <>
    {question.options.map((option, i) => (
      <div key={i}>
        <SelectionControlAndLabel className={css.choice} control={control(i)}>
          {option.label} <span className={css.hint}>{option.description}</span>
        </SelectionControlAndLabel>
        {option.preview && <details className={css.preview}>
          <summary>{t("preview")}</summary>
          <Markdown text={option.preview} components={imageLinks} breaks />
        </details>}
      </div>
    ))}
    <SelectionControlAndLabel className={css.choice} control={control("custom")}>
      {t("custom")}
    </SelectionControlAndLabel>
  </>;
  return question.multiSelect ? <div role="group" aria-labelledby={labelledBy}>{choices}</div> : (
    <Radio.Group<number | "custom"> aria-labelledby={labelledBy} value={writing ? "custom" : picks[0] ?? null}
      onValueChange={value => patch({ writing: value === "custom", picks: typeof value === "number" ? [value] : [] })}>
      {choices}
    </Radio.Group>
  );
}
