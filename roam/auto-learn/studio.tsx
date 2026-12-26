import {
  Button, Card, Chip, Dropdown, EmptyState, Field, Heading, IconButton, KeyValue, Notice,
  Search, SegmentedControl, Stack, Text, TextArea,
} from "@earendil-works/elanor-react";
import {
  AddIcon, ChevronLeftIcon, ChevronRightIcon, CloseIcon, ErrorLine, type Held, useAction, useMessages, usePopup,
} from "@earendil-works/pi-roam/v1/web";
import { useMemo, useState } from "react";
import css from "./brain.module.css";
import type { Activity, Brain, Change, DreamAction, DreamStatus, Memory, Snapshot } from "./contract.ts";
import { MAX_NODES, MAX_TEXT, sharedTerms, snapshotAt } from "./engine.ts";
import { messages } from "./messages.ts";
import { DefensePanel } from "./defense-panel.tsx";
import { AtlasPanel, Navigation, type Tab } from "./atlas-panel.tsx";
import { Scene } from "./scene.tsx";

type Filter = "all" | Memory["status"];
type Write = (change: Omit<Change, "revision">) => Promise<boolean>;
const filters = ["all", "pending", "approved"] as const;

export function Studio({ held }: { held: Held<typeof Brain, readonly ["snapshot", "dreaming", "protection", "thoughts"]> }) {
  const { t, locale } = useMessages(messages);
  const [tab, pickTab] = useState<Tab>("brain");
  const [offset, page] = useState(0);
  const live = held.data.snapshot;
  const dream = held.data.dreaming;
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
  const pending = visible.filter(n => n.status === "pending").length;
  const active = data.events.at(-1)?.ids ?? [];
  const reset = () => { setFilter("all"); search(""); page(0); };
  const go = (next: number) => {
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
    if (result.value && (change.action === "add" || change.action === "edit")) reset();
    return result.value;
  };
  const error = refused ? t("refused") : action.error;
  const locked = adding || action.pending;
  const firstVisit = !enabled && data.events.length === 0;
  const pick = (id: string) => { select(id === note?.id ? null : id); setRefused(false); };
  return (
    <Stack align="stretch" gap="medium" className={css.studio}>
      <Stack direction="row" gap="auto" align="center" wrap="wrap">
        <Stack align="stretch" gap="xxSmall">
          <Stack direction="row" gap="small" align="center" wrap="wrap">
            <Heading level={1} size={3}>{t("title")}</Heading>
            <Chip.Root variant="soft" semantic={enabled ? "positive" : "neutral"}>
              <Chip.Label>{t(enabled ? "enabled" : firstVisit ? "off" : "paused")}</Chip.Label>
            </Chip.Root>
          </Stack>
          <Text className={css.meta}>{t("personal")}</Text>
        </Stack>
        {history ? <Button data-learn="live" onClick={() => go(live.events.length)}>{t("backLive")}</Button> : (
          <Stack direction="row" align="center" gap="small" wrap="wrap">
            <Button hierarchy={enabled ? "secondary" : "primary"} disabled={locked} data-learn={enabled ? "pause" : "enable"}
              onClick={() => write({ action: enabled ? "pause" : "enable" })}>{t(enabled ? "pause" : "enable")}</Button>
            <Button hierarchy={enabled ? "primary" : "secondary"} disabled={locked || nodes.length >= MAX_NODES}
              data-learn="add" iconStart={<AddIcon />} onClick={() => { pickTab("brain"); select(null); add(true); setRefused(false); }}>{t("add")}</Button>
          </Stack>
        )}
      </Stack>
      {!history && <Navigation tab={tab} pick={key => { pickTab(key); setRefused(false); }} disabled={locked} />}
      {tab !== "brain" && !history ?
        <AtlasPanel key={tab} tab={tab} held={held} open={id => { reset(); select(id); pickTab("brain"); }} /> : <>
      {history ? <Text className={css.meta}>{t("replay")}</Text> : enabled ? (
        <Notice.Root live={false}>
          <Notice.Icon /><Notice.Trigger>{t("how")}</Notice.Trigger>
          <Notice.Detail>{t("consent")}</Notice.Detail>
        </Notice.Root>
      ) : (
        <Stack align="stretch" gap="xSmall">
          <Text>{t("consent")}</Text>
          {!firstVisit && <Text className={css.meta}>{t("pausedHelp")}</Text>}
        </Stack>
      )}
      {!history && enabled && (
        <Stack align="stretch" gap="xSmall">
          <Stack direction="row" gap="auto" align="center" wrap="wrap">
            <Stack direction="row" gap="small" align="center" wrap="wrap">
              <Text>{t("dream")}</Text>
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
      {!history && enabled && <Stack align="stretch" gap="small">
        <Stack direction="row" gap="auto" align="center" wrap="wrap">
          <Stack direction="row" gap="small" align="center">
            <Text>{t("thoughtTitle")}</Text>
            <Chip.Root variant="soft" semantic={thoughts.on ? "positive" : "neutral"}>
              <Chip.Label>{thoughts.on ? thoughts.items.length : t("dreamDisabled")}</Chip.Label>
            </Chip.Root>
          </Stack>
          {(thoughts.on || !confirmThoughts) && <Button hierarchy="tertiary" data-learn="thought-switch" disabled={locked}
            onClick={() => thoughts.on ? think(false) : showThoughts(true)}>{t(thoughts.on ? "thoughtOff" : "thoughtOn")}</Button>}
        </Stack>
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
            {thoughts.items.slice(-8).reverse().map(({ id, at, verdict }, i) => <Button key={i} hierarchy="tertiary"
              disabled={locked} onClick={() => { reset(); select(id); }}>{id} · {new Date(at).toLocaleDateString(locale)} · {
                t(verdict === "used" ? "usedNote" : verdict ?? "unanswered")}</Button>)}
          </Stack></Notice.Detail>
        </Notice.Root>}
      </Stack>}
      {!history && enabled && <DefensePanel value={held.data.protection} busy={locked} save={async policy => {
        const review = held.can.review;
        if (!review) return false;
        const result = await action.run(ctx => review.configure({ policy, revision: live.revision }, ctx));
        if (result.kind !== "done") return false;
        setRefused(!result.value);
        return result.value;
      }} />}
      {adding && <Card><Editor write={write} busy={action.pending} close={() => { add(false); setRefused(false); }} /></Card>}
      {(!note || adding) && <ErrorLine text={error} />}
      {live.events.length > 0 && <Timeline key={live.revision} events={live.events} index={index} go={go} disabled={locked} />}
      {nodes.length === 0 ? (
        <EmptyState.Root>
          <EmptyState.Body><EmptyState.Copy>
            <EmptyState.Title level={2}>{t(history ? "noHistory" : "empty")}</EmptyState.Title>
            {!history && <EmptyState.Description>{t(enabled ? "firstOn" : "first")}</EmptyState.Description>}
          </EmptyState.Copy></EmptyState.Body>
        </EmptyState.Root>
      ) : (
        <>
          <Stack direction="row" align="center" gap="small" wrap="wrap">
            <Search aria-label={t("search")} placeholder={t("search")} data-learn="search" value={query} rootClassName={css.search}
              onValueChange={value => { page(0); search(value); select(null); }} />
            <SegmentedControl.Root<Filter> density="compact" aria-label={t("filter")} value={[filter]}
              onValueChange={([next]) => { if (next) { page(0); setFilter(next); select(null); } }}>
              {filters.map(value => <SegmentedControl.Item value={value} key={value}>{t(value)}</SegmentedControl.Item>)}
            </SegmentedControl.Root>
          </Stack>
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
            <div className={css.grid}>
              <Stack align="stretch" gap="small">
                <Card className={css.scene} padded={false}>
                  <Scene nodes={visible} edges={edges} active={active} selected={note?.id ?? null} onSelect={pick} locale={locale ?? "en"} />
                </Card>
                <Stack direction="row" align="center" gap="medium" wrap="wrap" className={css.legend}>
                  <Text className={css.approved}>{visible.length - pending} · {t("approved")}</Text>
                  <Text className={css.pending}>{pending} · {t("pending")}</Text>
                  <Text>{edges.length} · {t("connections")}</Text>
                </Stack>
                <Text className={css.meta}>{t("linksHelp")}</Text>
              </Stack>
              {note ? (
                <Inspector key={`${note.id}:${history}`} note={note} data={data} evidence={history ? undefined : dream.notes.find(n => n.id === note.id)} busy={locked} write={history ? undefined : write}
                  error={adding ? undefined : error} pick={id => { if (id !== note.id) reset(); pick(id); }} />
              ) : (
                <Stack align="stretch" gap="small" className={css.side}>
                  <Heading level={2} size={5}>{t("notes")} · {size} / {MAX_NODES}</Heading>
                  <Stack align="stretch" className={css.list} gap="xxSmall">
                    {visible.toSorted((a, b) => b.updated - a.updated).map(n => (
                      <Button key={n.id} data-memory={n.id} hierarchy="tertiary" className={css.row}
                        onClick={() => pick(n.id)} title={n.text}>
                        <span className={n.status === "pending" ? css.pending : css.approved} aria-label={t(n.status)} role="img" />
                        <span className={css.excerpt}>{n.text}</span>
                      </Button>
                    ))}
                  </Stack>
                </Stack>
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

function Inspector({ note, data, evidence, busy, write, pick, error }: {
  evidence?: DreamStatus["notes"][number]; note: Memory; data: Snapshot; busy: boolean; write: Write | undefined; pick: (id: string) => void; error: string | undefined;
}) {
  const { t, locale } = useMessages(messages);
  const [mode, show] = useState<"edit" | "review" | "forget">("review");
  const date = new Intl.DateTimeFormat(locale ?? "en", { dateStyle: "short", timeStyle: "short" });
  const { id } = note;
  const links = data.edges.filter(e => e.a === id || e.b === id);
  return (
    <Stack align="stretch" gap="medium" className={css.side} data-learn="inspector">
      <Stack direction="row" gap="auto" align="center">
        <Heading level={2} size={5}>{t("detail")} · {note.id}</Heading>
        <IconButton aria-label={t("notes")} onClick={() => pick(id)}><CloseIcon /></IconButton>
      </Stack>
      <Chip.Root variant="soft" semantic={note.status === "pending" ? "warning" : "positive"} className={css.badge}>
        <Chip.Label>{t(note.status)}</Chip.Label>
      </Chip.Root>
      {mode === "edit" && write ? <Editor note={note} write={write} busy={busy} close={() => show("review")} /> : (
        <>
          <Text className={css.body}>{note.text}</Text>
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
      <KeyValue.Grid>
        <KeyValue.Key>{t("source")}</KeyValue.Key><KeyValue.Value>{evidence ? t("dream") + " · " + t(evidence.origin === "model" ? "dreamModel" : "dreamLocal") : t(note.source)}</KeyValue.Value>
        {evidence && <><KeyValue.Key>{t("dreamSupport")}</KeyValue.Key><KeyValue.Value>{evidence.support}{evidence.conflict && " · " + t("dreamConflict")}</KeyValue.Value></>}
        <KeyValue.Key>{t("created")}</KeyValue.Key><KeyValue.Value>{date.format(note.created)}</KeyValue.Value>
        <KeyValue.Key>{t("hits")}</KeyValue.Key><KeyValue.Value>{note.hits}</KeyValue.Value>
        <KeyValue.Key>{t("lastHit")}</KeyValue.Key><KeyValue.Value>{note.lastHit ? date.format(note.lastHit) : t("never")}</KeyValue.Value>
      </KeyValue.Grid>
      {links.length > 0 && (
        <Stack align="stretch" gap="small">
          <Heading level={3} size={6}>{t("connections")} · {links.length}</Heading>
          {links.map(({ a, b, weight }) => {
            const other = data.nodes.find(n => n.id === (a === id ? b : a))!;
            return (
              <Stack align="stretch" gap="xxSmall" key={other.id}>
                <Button data-neighbor={other.id} hierarchy="secondary" className={css.row} onClick={() => pick(other.id)}>
                  <span className={css.excerpt}>{other.text}</span>
                </Button>
                <Text className={css.meta}>{sharedTerms(note.text, other.text).join(", ")} · {t("strength")} {weight}/10</Text>
              </Stack>
            );
          })}
          <Text className={css.meta}>{t("weightHelp")}</Text>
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
      <Heading level={2} size={6}>{t("timeline")}</Heading>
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
