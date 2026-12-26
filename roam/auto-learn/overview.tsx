import { Button, Card, Heading, Stack, Text } from "@earendil-works/elanor-react";
import { ErrorLine, HistoryIcon, NeurologyIcon, PersonIcon, useAction, useMessages } from "@earendil-works/pi-roam/v1/web";
import { useEffect, useState } from "react";
import type { Personal } from "./atlas-panel.tsx";
import type { Memory, Result, Snapshot } from "./contract.ts";
import { messages } from "./messages.ts";
import css from "./brain.module.css";

const sections = [
  ["myBrain", "myBrain", NeurologyIcon],
  ["aboutMe", "shortAbout", PersonIcon],
  ["learned", "shortRecent", HistoryIcon],
] as const;
export type Section = typeof sections[number][0] | "settings";
type Open = (id: string) => void;

export function Navigation({ section, pick, disabled }: { section: Section; pick: (key: Section) => void; disabled: boolean }) {
  const { t } = useMessages(messages);
  return <nav className={css.navigation} aria-label={t("title")}>
    {sections.map(([key, short, Icon]) => <Button key={key} data-view={key} aria-label={t(key)} aria-pressed={section === key}
      hierarchy={section === key ? "secondary" : "tertiary"} onClick={() => pick(key)} disabled={disabled}>
      <span className={css.wide}><Icon />{t(key)}</span><span className={css.compact}>{t(short)}</span>
    </Button>)}
  </nav>;
}

const subjects = ["communication", "design", "engineering", "infrastructure", "projects", "solutions", "lessons", "architecture"] as const;

// Reuse the server's screened projection. Never render generated Markdown, IDs or unapproved notes here.
export function About({ held, open }: { held: Personal; open: Open }) {
  const { t } = useMessages(messages);
  const { revision, nodes } = held.data.snapshot;
  const { overlap, error } = useAction(held);
  const [answer, set] = useState<{ revision: number; result: Result }>();
  const review = held.can.review;
  useEffect(() => {
    if (!review) return;
    let active = true;
    void overlap(ctx => review.explore({ action: "models", revision, limit: 10 }, ctx)).then(response => {
      if (active && response.kind === "done") set({ revision, result: response.value });
    });
    return () => { active = false; };
  }, [revision, overlap, !!review]);
  const result = answer?.revision === revision ? answer.result : undefined;
  if (error || result?.ok === false) return <ErrorLine text={error || t("profileIssue")} />;
  if (!result) return <Text>{t("loading")}</Text>;
  const available = new Map(nodes.filter(n => n.status === "approved").map(n => [n.id, n]));
  const groups = result.records?.filter(r => r.tags.includes("automatic")).flatMap(r => {
    const notes: Memory[] = [];
    for (const id of r.refs) {
      const note = available.get(id);
      if (!note) continue;
      notes.push(note);
      available.delete(id);
      if (notes.length === 3) break;
    }
    const label = subjects.find(key => key === r.title) ?? "profileOther";
    return notes.length ? [{ label, notes } as const] : [];
  });
  return <Stack align="stretch" gap="medium" data-learn="about">
    <Heading level={2} size={4}>{t("aboutMe")}</Heading>
    <Text className={css.meta}>{t(groups?.length ? "aboutHint" : "noAbout")}</Text>
    <div className={css.records}>
      {groups?.map(({ label, notes }) => <Card key={label}>
        <Stack align="stretch" gap="small">
          <Heading level={3} size={5}>{t(label)}</Heading>
          {notes.map(note => <Button className={css.row} hierarchy="tertiary" data-known={note.id}
            key={note.id} onClick={() => open(note.id)}>{note.text}</Button>)}
        </Stack>
      </Card>)}
    </div>
  </Stack>;
}

// Only current notes, newest first. Don't reconstruct erased text from the activity log.
export function Recent({ data, open }: { data: Snapshot; open: Open }) {
  const { t, locale } = useMessages(messages);
  const [limit, more] = useState(8);
  const date = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" });
  const sorted = data.nodes.toSorted((a, b) => b.updated - a.updated);
  const lookup = new Map(sorted.map(n => [n.id, n]));
  const related = new Map<string, Memory>();
  for (const { a, b } of data.edges) {
    const left = lookup.get(a), right = lookup.get(b);
    if (!left || !right) continue;
    if (!related.has(a)) related.set(a, right);
    if (!related.has(b)) related.set(b, left);
  }
  return <Stack align="stretch" gap="medium" data-learn="recent">
    <Heading level={2} size={4}>{t("learned")}</Heading>
    <Text className={css.meta}>{t(sorted.length ? "learnedHint" : "noMatchesYet")}</Text>
    {sorted.slice(0, limit).map(note => {
      const other = related.get(note.id);
      return <Card key={note.id}><Stack align="stretch" gap="xxSmall">
        <Text className={css.meta}>{date.format(note.updated)} · {t(note.status)}</Text>
        <Button className={css.row} hierarchy="tertiary" data-recent={note.id} onClick={() => open(note.id)}>{note.text}</Button>
        {other && <Button className={css.row} hierarchy="tertiary" data-related={other.id} onClick={() => open(other.id)}>
          <span className={css.meta}>{t("connectedTo")}: {other.text}</span>
        </Button>}
      </Stack></Card>;
    })}
    {sorted.length > limit && <Button hierarchy="secondary" onClick={() => more(limit + 8)}>{t("moreRecent")}</Button>}
  </Stack>;
}
