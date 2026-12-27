import {
  Button, Card, Chip, Dropdown, Field, Heading, IconButton, KeyValue, Notice,
  Search, SegmentedControl, Stack, Text, TextArea,
} from "@earendil-works/elanor-react";
import {
  AddIcon, ChevronLeftIcon, ChevronRightIcon, CloseIcon, ErrorLine, NeurologyIcon, SettingsIcon, type Held, useAction, useMessages, usePopup,
} from "@earendil-works/pi-roam/v1/web";
import { useMemo, useState } from "react";
import css from "./brain.module.css";
import type { Activity, Brain, Change, DreamAction, DreamStatus, Memory, Snapshot } from "./contract.ts";
import { MAX_NODES, MAX_TEXT, nextNoteId, sharedTerms, snapshotAt } from "./engine.ts";
import { contextFor, type Facet, facets } from "./context.ts";
import { messages } from "./messages.ts";
import { DefensePanel } from "./defense-panel.tsx";
import { About, Navigation, Recent, type Section } from "./overview.tsx";
import { AtlasPanel, Tools, type Tab } from "./atlas-panel.tsx";
import { Scene } from "./scene.tsx";

type Filter = "all" | Memory["status"];
type Write = (change: Omit<Change, "revision">) => Promise<boolean>;
const filters = ["all", "pending", "approved"] as const;

export function Studio({ held }: { held: Held<typeof Brain, readonly ["snapshot", "dreaming", "protection", "thoughts", "anchor"]> }) {
  const { t, locale } = useMessages(messages);
  const [section, setSection] = useState<Section>("myBrain");
  const [tab, pickTab] = useState<Tab>();
  const [advanced, expand] = useState(false);
  const [offset, page] = useState(0);
  const live = held.data.snapshot;
  const dream = held.data.dreaming;
  const anchorNote = async (id: string | null) => {
    const review = held.can.review;
    if (!review || history) return;
    const result = await action.run(ctx => review.anchorNote({ id, revision: live.revision }, ctx));
    if (result.kind === "done") setRefused(!result.value);
  };
  const thoughts = held.data.thoughts;
  const [confirmThoughts, showThoughts] = useState(false);
  const think = async (on: boolean) => {
    const review = held.can.review;
    if (!review) return;
    showThoughts(false);
    const result = await action.run(ctx => review.think({ on, revision: live.revision }, ctx));
    if (result.kind === "done") setRefused(!result.value);
  };
  const [confirmDream, confirm] = useState(false);
  const schedule = async (choice: DreamAction) => {
    const review = held.can.review;
    if (!review || history) return;
    const result = await action.run(ctx => review.dream({ action: choice, revision: live.revision }, ctx));
    if (result.kind === "done") {
      setRefused(!result.value);
      if (result.value) confirm(false);
    }
  };
  const action = useAction(held);
  const [refused, setRefused] = useState(false);
  const [adding, add] = useState(false);
  const [selected, select] = useState<string | null>(null);
  const [query, search] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  // Event indices can shift on edits, removals and retention. Never replay a different event at the same index.
  const [cursor, jump] = useState<{ revision: number; index: number }>();
  const index = cursor?.revision === live.revision ? cursor.index : live.events.length;
  const history = index < live.events.length;
  const data = useMemo(() => history ? snapshotAt(live, index) : live, [live, history, index]);
  const { nodes, enabled } = data;
  const { visible, edges, start, size } = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const matches = data.nodes.filter(n => (filter === "all" || n.status === filter) && n.text.toLowerCase().includes(needle));
    const pos = selected ? matches.findIndex(n => n.id === selected) : -1;
    const start = pos >= 0 ? 120 * Math.floor(pos / 120) : offset < matches.length ? offset : 0;
    const visible = matches.slice(start, start + 120);
    const ids = new Set(visible.map(n => n.id));
    return { visible, size: matches.length, start, edges: data.edges.filter(e => ids.has(e.a) && ids.has(e.b)) };
  }, [data, query, filter, offset, selected]);
  const note = visible.find(n => n.id === selected);
  const active = data.events.at(-1)?.ids ?? [];
  const reset = () => { setFilter("all"); search(""); page(0); };
  const go = (next: number) => {
    setSection("myBrain");
    reset();
    jump({ revision: live.revision, index: next });
    select(live.events[next]?.ids[0] ?? null);
    setRefused(false);
  };
  const write: Write = async change => {
    const review = held.can.review;
    if (!review || history) return false;
    setRefused(false);
    const result = await action.run(ctx => review.change({ ...change, revision: live.revision }, ctx));
    if (result.kind !== "done") return false;
    setRefused(!result.value);
    if (result.value && (change.action === "add" || change.action === "edit")) {
      reset();
      // A checked add creates exactly one note; open that draft for review, even on a later page.
      if (change.action === "add") select(nextNoteId(live.revision));
    }
    return result.value;
  };
  const error = refused ? t("refused") : action.error;
  const locked = adding || action.pending;
  const firstVisit = !enabled && data.events.length === 0;
  const pick = (id: string) => { select(id === note?.id ? null : id); setRefused(false); };
  const navigate = (next: Section) => {
    reset();
    setSection(next);
    pickTab(undefined);
    expand(false);
    select(null);
    setRefused(false);
    confirm(false);
    showThoughts(false);
  };
  const open = (id: string) => { navigate("myBrain"); select(id); };
  const enable = <Stack align="stretch" gap="small">
    {!firstVisit && <Text>{t("pausedHelp")}</Text>}
    <Text className={css.meta}>{t("consent")}</Text>
    <Stack direction="row">
      <Button disabled={locked} data-learn="enable" onClick={() => write({ action: "enable" })}>{t("enable")}</Button>
    </Stack>
  </Stack>;
  const addButton = <Button hierarchy="secondary" disabled={locked || nodes.length >= MAX_NODES}
    data-learn="add" iconStart={<AddIcon />} onClick={() => { select(null); add(true); setRefused(false); }}>{t("manualAdd")}</Button>;
  return (
    <Stack align="stretch" gap="medium" className={css.studio}>
      <Stack direction="row" gap="auto" align="center" wrap="wrap">
        <Stack direction="row" gap="small" align="center" wrap="wrap">
          <Heading level={1} size={3}>{t("title")}</Heading>
          <Chip.Root variant="soft" semantic={live.enabled ? "positive" : "neutral"}>
            <Chip.Label>{t(live.enabled ? "enabled" : firstVisit ? "off" : "paused")}</Chip.Label>
          </Chip.Root>
        </Stack>
        {history ? <Button data-learn="live" onClick={() => go(live.events.length)}>{t("backLive")}</Button> :
          <Button data-view="settings" hierarchy={section === "settings" ? "secondary" : "tertiary"}
            aria-pressed={section === "settings"} aria-label={t("settings")} disabled={locked}
            onClick={() => navigate(section === "settings" ? "myBrain" : "settings")}>
            <SettingsIcon /><span className={css.wide}>{t("settings")}</span>
          </Button>}
      </Stack>
      {!history && <Navigation section={section} pick={navigate} disabled={locked} />}
      {section === "settings" ? tab ? <>
        <Stack direction="row">
          <Button hierarchy="tertiary" iconStart={<ChevronLeftIcon />} data-learn="back-settings"
            onClick={() => pickTab(undefined)}>{t("backSettings")}</Button>
        </Stack>
        <AtlasPanel key={tab} tab={tab} held={held} open={open} />
      </> : <Stack align="stretch" gap="large" data-learn="settings">
        <Heading level={2} size={4}>{t("settings")}</Heading>
        <ErrorLine text={error} />
        {enabled ? <Stack align="stretch" gap="small">
          <Stack direction="row" gap="auto" wrap="wrap" align="center">
            <Heading level={3} size={5}>{t("personal")}</Heading>
            <Button hierarchy="secondary" disabled={locked} data-learn="pause"
              onClick={() => write({ action: "pause" })}>{t("pause")}</Button>
          </Stack>
          <Text className={css.meta}>{t("pauseHint")}</Text>
          <Notice.Root live={false}>
            <Notice.Icon /><Notice.Trigger>{t("how")}</Notice.Trigger>
            <Notice.Detail>{t("consent")}</Notice.Detail>
          </Notice.Root>
        </Stack> : enable}
        {enabled && (
          <Stack align="stretch" gap="xSmall">
            <Stack direction="row" gap="auto" align="center" wrap="wrap">
              <Stack direction="row" gap="small" align="center" wrap="wrap">
                <Heading level={3} size={5}>{t("dream")}</Heading>
                <Chip.Root variant="soft" semantic={dream.on ? "positive" : "neutral"}>
                  <Chip.Label>{dream.on ? dream.running ? t("dreamBusy") : t("dreamQueue") + ": " + dream.queued : t("dreamDisabled")}</Chip.Label>
                </Chip.Root>
                {dream.on && !!dream.next && <Text className={css.meta}>{t("dreamTime")} · {new Date(dream.next).toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" })}</Text>}
              </Stack>
              <Stack direction="row" gap="small" wrap="wrap">
                {dream.on && <Button data-learn="dream-now" hierarchy="secondary" disabled={locked || dream.running || !dream.queued}
                  onClick={() => schedule("dream_now")}>{t("dreamNow")}</Button>}
                {(dream.on || !confirmDream) && <Button hierarchy="tertiary" data-learn="dream-switch" disabled={locked}
                  onClick={() => dream.on ? schedule("dream_off") : confirm(true)}>{t(dream.on ? "dreamOff" : "dreamOn")}</Button>}
              </Stack>
            </Stack>
            <Text className={css.meta}>{t("dreamHint")}</Text>
            {!dream.on && confirmDream && <Card>
              <Stack align="stretch" gap="small">
                <Text>{t("dreamScope")}</Text>
                <Stack direction="row" gap="small" wrap="wrap">
                  <Button data-learn="dream-confirm" disabled={locked} onClick={() => schedule("dream_on")}>{t("dreamOn")}</Button>
                  <Button hierarchy="tertiary" onClick={() => confirm(false)}>{t("cancel")}</Button>
                </Stack>
              </Stack>
            </Card>}
            {dream.on && <Notice.Root live={false}>
              <Notice.Icon /><Notice.Trigger>{t("dreamMore")}</Notice.Trigger>
              <Notice.Detail>{t("dreamScope")}</Notice.Detail>
            </Notice.Root>}
            {!!dream.last && <Text className={css.meta} data-learn="dream-result">
              {t("dreamLast")} · {new Date(dream.last).toLocaleString(locale)} · {t(dream.outcome === "model" ? "dreamModel" : dream.outcome === "local" ? "dreamLocal" : "dreamSkip")}
              {" · "}{t("dreamAdded")}: {dream.added} · {t("dreamMerged")}: {dream.merged} · {t("approved")}: {dream.approved}
              {!!dream.conflicts && " · " + t("dreamConflict") + ": " + dream.conflicts}
            </Text>}
          </Stack>
        )}
        {enabled && <Stack align="stretch" gap="small">
          <Stack direction="row" gap="auto" align="center" wrap="wrap">
            <Stack direction="row" gap="small" align="center">
              <Heading level={3} size={5}>{t("thoughtTitle")}</Heading>
              <Chip.Root variant="soft" semantic={thoughts.on ? "positive" : "neutral"}>
                <Chip.Label>{t(thoughts.on ? "onState" : "dreamDisabled")}</Chip.Label>
              </Chip.Root>
            </Stack>
            {(thoughts.on || !confirmThoughts) && <Button hierarchy="tertiary" data-learn="thought-switch" disabled={locked}
              onClick={() => thoughts.on ? think(false) : showThoughts(true)}>{t(thoughts.on ? "thoughtOff" : "thoughtOn")}</Button>}
          </Stack>
          <Text className={css.meta}>{t("thoughtHint")}</Text>
          {!thoughts.on && confirmThoughts && <Card><Stack align="stretch" gap="small">
            <Text>{t("thoughtScope")}</Text>
            <Stack direction="row" wrap="wrap" gap="small">
              <Button data-learn="thought-confirm" disabled={locked} onClick={() => think(true)}>{t("thoughtOn")}</Button>
              <Button hierarchy="tertiary" onClick={() => showThoughts(false)}>{t("cancel")}</Button>
            </Stack>
          </Stack></Card>}
          {thoughts.on && <Notice.Root live={false}>
            <Notice.Icon /><Notice.Trigger>{t("thoughtTitle")} · {t("auditTitle")}</Notice.Trigger>
            <Notice.Detail><Stack gap="small" align="stretch">
              <Text>{t("thoughtScope")}</Text>
              {thoughts.items.slice(-8).reverse().map(({ id, at, verdict }, i) => <Button key={i} className={css.row} hierarchy="tertiary"
                disabled={locked} onClick={() => open(id)}>{nodes.find(n => n.id === id)?.text} · {new Date(at).toLocaleDateString(locale)} · {
                  t(verdict === "used" ? "usedNote" : verdict ?? "unanswered")}</Button>)}
            </Stack></Notice.Detail>
          </Notice.Root>}
        </Stack>}
        {enabled && <DefensePanel value={held.data.protection} busy={locked} save={async policy => {
          const review = held.can.review;
          if (!review) return false;
          const result = await action.run(ctx => review.configure({ policy, revision: live.revision }, ctx));
          if (result.kind !== "done") return false;
          setRefused(!result.value);
          return result.value;
        }} />}
        <Button data-learn="advanced" hierarchy="secondary" aria-expanded={advanced}
          onClick={() => expand(!advanced)}>{t("advanced")}</Button>
        {advanced && <Stack align="stretch" gap="medium">
          <Text className={css.meta}>{t("moreHelp")}</Text>
          <Tools pick={pickTab} />
          {!!live.events.length && <Timeline key={live.revision} events={live.events} index={index} go={go} disabled={locked} />}
        </Stack>}
      </Stack> : section === "aboutMe" ? <About held={held} open={open} /> :
        section === "learned" ? <Recent data={live} open={open} /> : <>
      {history ? <>
        <Text className={css.meta}>{t("replay")}</Text>
        <Timeline events={live.events} index={index} go={go} disabled={locked} />
      </> : !enabled ? enable : null}
      {!history && !!nodes.length && !adding && !note && <Stack direction="row" gap="auto" align="center" wrap="wrap">
        <Text className={css.meta}>{t(enabled ? "learnHint" : "emptyMap")}</Text>
        {addButton}
      </Stack>}
      {adding && <Card><Editor write={write} busy={action.pending} close={() => { add(false); setRefused(false); }} /></Card>}
      {(!note || adding) && <ErrorLine text={error} />}
      {nodes.length === 0 ? (
        !adding && <Card className={css.start} data-learn="start">
          <Stack align="center" gap="medium">
            <span className={css.emblem} aria-hidden="true"><NeurologyIcon /></span>
            <Heading level={2} size={4}>{t(history ? "noHistory" : enabled ? "emptyTitle" : "empty")}</Heading>
            {!history && <>
              {enabled && <>
                <Text>{t("emptyGuide")}</Text>
                <Text className={css.example}>{t("exampleChat")}</Text>
              </>}
              <Text className={css.meta}>{t("emptyMap")}</Text>
              {addButton}
            </>}
          </Stack>
        </Card>
      ) : (
        <>
          {(nodes.length > 6 || query || filter !== "all") && <Stack direction="row" align="center" gap="small" wrap="wrap">
            <Search aria-label={t("search")} placeholder={t("search")} data-learn="search" value={query} rootClassName={css.search}
              onValueChange={value => { page(0); search(value); select(null); }} />
            <SegmentedControl.Root<Filter> density="compact" aria-label={t("filter")} value={[filter]}
              onValueChange={([next]) => { if (next) { page(0); setFilter(next); select(null); } }}>
              {filters.map(value => <SegmentedControl.Item value={value} key={value}>{t(value)}</SegmentedControl.Item>)}
            </SegmentedControl.Root>
          </Stack>}
          {size > 120 && <Stack direction="row" gap="small" align="center" wrap="wrap">
            <Button hierarchy="secondary" disabled={!start} onClick={() => { select(null); page(start - 120); }}>{t("previous")}</Button>
            <Text className={css.meta}>{start + 1}–{start + visible.length} / {size}</Text>
            <Button hierarchy="secondary" disabled={start + 120 >= size} onClick={() => { select(null); page(start + 120); }}>{t("more")}</Button>
          </Stack>}
          {visible.length === 0 ? (
            <Stack gap="small" align="start">
              <Text>{t("noResults")}</Text><Button hierarchy="secondary" onClick={reset}>{t("clear")}</Button>
            </Stack>
          ) : (
            <div className={note ? css.grid : css.solo}>
              <Stack align="stretch" gap="small">
                <Card className={css.scene} padded={false}>
                  <Scene nodes={visible} edges={edges} active={active} selected={note?.id ?? null} onSelect={pick} locale={locale ?? "en"} />
                </Card>
              </Stack>
              {note ? (
                <Inspector anchor={held.data.anchor.id} onAnchor={anchorNote} key={`${note.id}:${history}`} note={note} data={data} evidence={history ? undefined : dream.notes.find(n => n.id === note.id)} busy={locked} write={history ? undefined : write}
                  error={adding ? undefined : error} pick={id => { if (id !== note.id) reset(); pick(id); }} />
              ) : (
                <details className={css.disclosure}>
                  <summary data-learn="list">{t("everything")} · {size}</summary>
                  <Stack align="stretch" className={css.list} gap="xxSmall">
                    {visible.toSorted((a, b) => b.updated - a.updated).map(n => (
                      <Button key={n.id} data-memory={n.id} hierarchy="tertiary" className={css.row}
                        onClick={() => pick(n.id)} title={n.text}>
                        <span className={n.status === "pending" ? css.pending : css.approved} aria-label={t(n.status)} role="img" />
                        <span className={css.excerpt}>{n.text}</span>
                      </Button>
                    ))}
                  </Stack>
                </details>
              )}
            </div>
          )}
        </>
      )}
      </>}
    </Stack>
  );
}

function Editor({ note, write, busy, close }: { note?: Memory; write: Write; busy: boolean; close: () => void }) {
  const { t } = useMessages(messages);
  const [original] = useState(note);
  const [text, setText] = useState(note?.text ?? "");
  const stale = original?.text !== note?.text || original?.updated !== note?.updated;
  const save = async () => {
    if (await write(note ? { action: "edit", id: note.id, text } : { action: "add", text })) close();
  };
  return (
    <Stack align="stretch" gap="small">
      <Field.Root>
        <Field.Label>{t(note ? "editTitle" : "note")}</Field.Label>
        <TextArea autoFocus rows={3} data-learn="text" maxLength={MAX_TEXT} value={text} onValueChange={setText} disabled={busy} />
        <Field.Description>{t(note ? "editHelp" : "draftHelp")} · {text.length}/{MAX_TEXT}</Field.Description>
      </Field.Root>
      {stale && <ErrorLine text={t("changed")} />}
      <Stack direction="row" align="center" gap="small" wrap="wrap">
        <Button data-learn="save" pending={busy} disabled={stale || !text.trim() || text.trim() === original?.text} onClick={save}>{t("save")}</Button>
        <Button hierarchy="tertiary" disabled={busy} onClick={close}>{t("cancel")}</Button>
      </Stack>
    </Stack>
  );
}

function Inspector({ note, data, evidence, busy, write, pick, error, anchor, onAnchor }: {
  anchor: string | null; onAnchor: (id: string | null) => Promise<void>;
  evidence?: DreamStatus["notes"][number]; note: Memory; data: Snapshot; busy: boolean; write: Write | undefined; pick: (id: string) => void; error: string | undefined;
}) {
  const { t, locale } = useMessages(messages);
  const [mode, show] = useState<"edit" | "review" | "forget">("review");
  const [confirmAnchor, confirm] = useState<number>();
  const date = new Intl.DateTimeFormat(locale ?? "en", { dateStyle: "short", timeStyle: "short" });
  const { id } = note;
  const links = data.edges.filter(e => e.a === id || e.b === id);
  const related = contextFor(note, data.nodes);
  const kinds = facets(note.text);
  const summary = (kinds: Facet[]) => kinds.map(k => t(k)).join(" · ");
  return (
    <Stack align="stretch" gap="medium" className={css.side} data-learn="inspector">
      <Stack direction="row" gap="auto" align="center">
        <Heading level={2} size={5}>{t("detail")}</Heading>
        <IconButton aria-label={t("notes")} onClick={() => pick(id)}><CloseIcon /></IconButton>
      </Stack>
      <Chip.Root variant="soft" semantic={note.status === "pending" ? "warning" : "positive"} className={css.badge}>
        <Chip.Label>{t(note.status)}</Chip.Label>
      </Chip.Root>
      {mode === "edit" && write ? <Editor note={note} write={write} busy={busy} close={() => show("review")} /> : (
        <>
          {!!kinds.length && <Text className={css.meta}>{summary(kinds)}</Text>}
          <Text className={css.body}>{note.text}</Text>
          {write && mode === "review" && note.status === "approved" && (
            <Stack align="stretch" gap="small">
              {anchor === id ? (
                <Stack direction="row" align="center" gap="small" wrap="wrap">
                  <Text>{t("anchored")}</Text>
                  <Button data-learn="unpin" hierarchy="secondary" disabled={busy} onClick={() => onAnchor(null)}>{t("unpin")}</Button>
                </Stack>
              ) : confirmAnchor === data.revision ? (
                <>
                  <Text>{t(anchor ? "anchorReplace" : "anchorHelp")}</Text>
                  <Stack direction="row" gap="small" wrap="wrap">
                    <Button data-learn="confirm-pin" disabled={busy} onClick={async () => { confirm(undefined); await onAnchor(id); }}>{t("anchorConfirm")}</Button>
                    <Button hierarchy="tertiary" disabled={busy} onClick={() => confirm(undefined)}>{t("cancel")}</Button>
                  </Stack>
                </>
              ) : (
                <Button data-learn="pin" hierarchy="secondary" disabled={busy} onClick={() => confirm(data.revision)}>{t("anchor")}</Button>
              )}
            </Stack>
          )}
          {write && (mode === "forget" ? (
            <Stack align="stretch" gap="small">
              <Text>{t("remove")}</Text>
              <Stack direction="row" gap="small" wrap="wrap">
                <Button data-learn="confirm-forget" semantic="negative" pending={busy} onClick={() => write({ action: "forget", id })}>{t("confirm")}</Button>
                <Button hierarchy="tertiary" disabled={busy} onClick={() => show("review")}>{t("cancel")}</Button>
              </Stack>
            </Stack>
          ) : (
            <Stack direction="row" gap="xSmall" wrap="wrap">
              {note.status === "pending" && <Button data-learn="approve" disabled={busy} onClick={() => write({ action: "approve", id })}>{t("approve")}</Button>}
              <Button data-learn="edit" hierarchy="secondary" disabled={busy} onClick={() => show("edit")}>{t("edit")}</Button>
              <Button data-learn="forget" hierarchy="tertiary" semantic="negative" disabled={busy} onClick={() => show("forget")}>{t("forget")}</Button>
            </Stack>
          ))}
        </>
      )}
      <ErrorLine text={error} />
      {note.status === "pending" && <Text className={css.meta}>{t("reviewPending")}</Text>}
      {!!related.length && mode === "review" && (
        <Stack align="stretch" gap="small" data-learn="topic-context">
          <Heading level={3} size={6}>{t("topicContext")}</Heading>
          {related.slice(0, 12).map(row => (
            <Stack key={row.id} align="stretch" gap="xxSmall">
              <Text className={css.meta}>{summary(row.tags.slice(0, -1) as Facet[])} · {t(row.tags.includes("pending") ? "pending" : "approved")}</Text>
              <Button hierarchy="secondary" data-context-note={row.id} className={css.row} onClick={() => pick(row.id)}>
                <span className={css.body}>{row.body}</span>
              </Button>
            </Stack>
          ))}
        </Stack>
      )}
      <details className={css.disclosure}>
        <summary>{t("extraInfo")}</summary>
        <KeyValue.Grid>
          <KeyValue.Key>ID</KeyValue.Key><KeyValue.Value>{id}</KeyValue.Value>
        <KeyValue.Key>{t("source")}</KeyValue.Key><KeyValue.Value>{evidence ? t("dream") + " · " + t(evidence.origin === "model" ? "dreamModel" : "dreamLocal") : t(note.source)}</KeyValue.Value>
        {evidence && <><KeyValue.Key>{t("dreamSupport")}</KeyValue.Key><KeyValue.Value>{evidence.support}{evidence.conflict && " · " + t("dreamConflict")}</KeyValue.Value></>}
        <KeyValue.Key>{t("created")}</KeyValue.Key><KeyValue.Value>{date.format(note.created)}</KeyValue.Value>
        <KeyValue.Key>{t("hits")}</KeyValue.Key><KeyValue.Value>{note.hits}</KeyValue.Value>
        <KeyValue.Key>{t("lastHit")}</KeyValue.Key><KeyValue.Value>{note.lastHit ? date.format(note.lastHit) : t("never")}</KeyValue.Value>
        </KeyValue.Grid>
      </details>
      {links.length > 0 && (
        <Stack align="stretch" gap="small">
          <Heading level={3} size={6}>{t("connections")} · {links.length}</Heading>
          {links.map(({ a, b }) => {
            const other = data.nodes.find(n => n.id === (a === id ? b : a))!;
            return (
              <Stack align="stretch" gap="xxSmall" key={other.id}>
                <Button data-neighbor={other.id} hierarchy="secondary" className={css.row} onClick={() => pick(other.id)}>
                  <span className={css.excerpt}>{other.text}</span>
                </Button>
                <Text className={css.meta}>{sharedTerms(note.text, other.text).join(", ")}</Text>
              </Stack>
            );
          })}
        </Stack>
      )}
    </Stack>
  );
}

function Timeline({ events, index, go, disabled }: { events: Activity[]; index: number; go: (next: number) => void; disabled: boolean }) {
  const { t, locale } = useMessages(messages);
  const popup = usePopup();
  const items = useMemo(() => {
    const date = new Intl.DateTimeFormat(locale ?? "en", { dateStyle: "short", timeStyle: "medium" });
    const options = events.map((e, value) => ({ value, label: `${date.format(e.at)} · ${t(e.kind)}` }));
    return [{ value: events.length, label: t("live") }, ...options.reverse()];
  }, [events, locale, t]);
  return (
    <Stack direction="row" align="center" gap="xSmall" wrap="wrap">
      <Heading level={2} size={6}>{t("reviewActivity")}</Heading>
      <Stack direction="row" align="center" gap="xSmall" className={css.timeline}>
        <IconButton disabled={disabled || index === 0} aria-label={t("earlier")} onClick={() => go(index - 1)}><ChevronLeftIcon /></IconButton>
        <Dropdown.Root<number> value={index} items={items} open={popup.open} onOpenChange={popup.onOpenChange}
          onValueChange={next => { if (next !== null) go(next); }} disabled={disabled}>
          <Dropdown.Trigger aria-label={t("timeline")} density="compact" data-learn="timeline">
            <Dropdown.Value /><Dropdown.Icon />
          </Dropdown.Trigger>
          <Dropdown.Portal>
            <Dropdown.Positioner>
              <Dropdown.Popup>
                <Dropdown.List>
                  {items.map(({ value, label }) => (
                    <Dropdown.Item key={value} value={value} data-event={value}>
                      <Dropdown.ItemText>{label}</Dropdown.ItemText><Dropdown.ItemIndicator />
                    </Dropdown.Item>
                  ))}
                </Dropdown.List>
              </Dropdown.Popup>
            </Dropdown.Positioner>
          </Dropdown.Portal>
        </Dropdown.Root>
        <IconButton disabled={disabled || index === events.length} aria-label={t("later")} onClick={() => go(index + 1)}><ChevronRightIcon /></IconButton>
      </Stack>
      {index === events.length && <Text className={css.meta}>{items[1].label}</Text>}
    </Stack>
  );
}
