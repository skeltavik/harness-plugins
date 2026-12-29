import { Button, Checkbox, Heading, IconButton, Radio, SegmentedControl, SelectionControlAndLabel, Stack, TextArea } from "@earendil-works/elanor-react";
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
  const tabs = useRef<HTMLDivElement>(null);
  const custom = useRef<HTMLTextAreaElement>(null);
  const notes = useRef<HTMLTextAreaElement>(null);
  const q = list[index]!;
  const d = drafts[index]!;
  const last = index === list.length - 1;
  const single = list.length === 1;
  const heading = <Heading level={3} size={6} id={group}>{q.question}
    {q.multiSelect && <span className={css.hint}> {t("many")}</span>}
  </Heading>;
  const ready = drafts.some(hasAnswer);
  function patch(change: Partial<Draft>) {
    update({ drafts: drafts.map((item, i) => i === index ? { ...item, ...change } : item) });
  }
  function submit(cancelled: boolean) {
    if (busy || (!cancelled && !ready)) return;
    send({ task, cancelled, globalNote: "",
      responses: cancelled ? [] : drafts.map(row => ({
        picks: row.picks, custom: row.writing ? row.custom : "", notes: row.notes,
      })) });
  }
  useLayoutEffect(() => {
    if (body.current) body.current.scrollTop = 0;
    const strip = tabs.current;
    const tab = strip?.querySelector<HTMLElement>(`[data-question-tab="${index}"]`);
    if (strip && tab) {
      const a = strip.getBoundingClientRect(), b = tab.getBoundingClientRect();
      strip.scrollLeft += (b.left + b.right - a.left - a.right) / 2;
    }
  }, [index, collapsed]);
  useLayoutEffect(() => {
    if (d.writing) custom.current?.focus();
  }, [d.writing, index]);
  useLayoutEffect(() => {
    if (d.noting) notes.current?.focus();
  }, [d.noting, index]);

  return (
    <section className={css.panel} data-questionnaire="" aria-label={t("title")}
      onKeyDown={e => {
        if (e.nativeEvent.isComposing || e.defaultPrevented) return;
        if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); collapse(true); }
        if (!collapsed && e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
          e.preventDefault();
          if (last) submit(false);
          else go(index + 1);
        }
      }}>
      <header className={css.head}>
        {collapsed ? <Button density="compact" hierarchy="tertiary" onClick={() => collapse(false)}>
          {t("wait", drafts.filter(hasAnswer).length.toLocaleString(locale), list.length.toLocaleString(locale))}
        </Button> : single ? heading : <div className={css.tabs} ref={tabs}>
          <SegmentedControl.Root density="compact" aria-label={t("title")} value={[String(index)]}
            onValueChange={([step]) => { if (step !== undefined) go(Number(step)); }}>
            {list.map((item, i) => (
              <SegmentedControl.Item key={i} value={String(i)} data-question-tab={i}>
                {hasAnswer(drafts[i]!) ? <CheckIcon /> : (i + 1).toLocaleString(locale)} {item.header}
              </SegmentedControl.Item>
            ))}
          </SegmentedControl.Root>
        </div>}
        <IconButton hierarchy="tertiary" className={css.fold} aria-expanded={!collapsed}
          aria-label={collapsed ? t("expand") : t("collapse")} onClick={() => collapse(!collapsed)}>
          {collapsed ? <ExpandMoreIcon /> : <ExpandLessIcon />}
        </IconButton>
      </header>
      {!collapsed && <>
        <div className={css.body} ref={body} key={index}>
          {!single && heading}
          <Choices question={q} draft={d} patch={patch} labelledBy={group} />
          {d.writing && <TextArea ref={custom} aria-label={t("custom")} data-custom-text=""
            rows={2} maxLength={2000} value={d.custom} onValueChange={custom => patch({ custom })} />}
          {d.noting && <TextArea ref={notes} data-question-notes="" rows={2} maxLength={2000} value={d.notes}
            aria-label={t("noteHint")} placeholder={t("noteHint")} onValueChange={notes => patch({ notes })} />}
          {error && <div role="alert">{error}</div>}
        </div>
        {last && <div className={css.hint}>{t("shared")}</div>}
        <Stack direction="row" wrap="wrap" gap="xSmall" align="center" className={css.actions}>
          <Button density="compact" hierarchy="tertiary" disabled={busy} data-question-cancel="" onClick={() => submit(true)}>{t("cancel")}</Button>
          <Button density="compact" hierarchy="tertiary" data-add-note="" aria-expanded={d.noting}
            onClick={() => patch({ noting: !d.noting })}>{t(d.notes.trim() ? "editNote" : "note")}</Button>
          {index > 0 && <Button density="compact" hierarchy="tertiary" onClick={() => go(index - 1)}>{t("back")}</Button>}
          <Button density="compact" data-question-next="" disabled={busy || (last && !ready)}
            onClick={() => last ? submit(false) : go(index + 1)}>
            {last ? t("submit") : hasAnswer(d) ? t("next") : t("skip")}
          </Button>
        </Stack>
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
