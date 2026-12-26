import { Button, Card, Field, Heading, Search, Stack, Text, TextArea } from "@earendil-works/elanor-react";
import { ErrorLine, type Held, useAction, useMessages } from "@earendil-works/pi-roam/v1/web";
import { useEffect, useMemo, useRef, useState } from "react";
import { Scene } from "./scene.tsx";
import type { Brain, Command, Predicate, Result, Memory, RecordView } from "./contract.ts";
import { messages } from "./messages.ts";
import css from "./brain.module.css";

export type Personal = Held<typeof Brain, readonly ["snapshot", "dreaming", "protection", "thoughts"]>;
const tabs = ["brain", "entities", "relations", "observations", "models", "pages", "timeline", "reflect", "documents", "analytics"] as const;
export type Tab = typeof tabs[number];
export function Navigation({ tab, pick, disabled }: { tab: Tab; pick: (tab: Tab) => void; disabled: boolean }) {
  const { t } = useMessages(messages);
  return <Stack direction="row" gap="xxSmall" wrap="wrap" align="center">
    {tabs.map(key => <Button key={key} hierarchy={key === tab ? "secondary" : "tertiary"}
      data-atlas={key} aria-pressed={key === tab} onClick={() => pick(key)} disabled={disabled}>{t(key)}</Button>)}
  </Stack>;
}
const kinds: Predicate[] = ["depends_on", "uses", "created_by", "caused_by", "resolved_by", "contradicts", "replaces", "supports", "prefers", "contains"];
const translated = [...kinds, "derived", "entity", "page", "model", "conflict", "pattern", "automatic", "custom", "extracted", "explicit", "retired", "active", "document", "related", "semantic", "temporal", "graph",
  "personalModel", "communication", "design", "engineering", "infrastructure", "projects", "solutions", "lessons", "architecture",
  "approved", "recalls", "matched", "checks", "selected", "reviewed", "units", "metered", "inputTokens", "outputTokens", "costMicros",
  "usedNote", "outdated", "documents", "observations", "agent", "manual", "remember", "correction"] as const;
const help = { timeline: "archiveHelp", observations: "obsHelp", models: "modelHelp", pages: "pageHelp", documents: "refHelp",
  reflect: "reflectHelp", entities: "graphHelp", relations: "graphHelp", analytics: "meterHelp" } as const;

// Project only source-backed triples from this page. Entity and note namespaces stay separate.
function RelationshipMap({ rows, open }: { rows: RecordView[]; open: (id: string) => void }) {
  const { t, locale } = useMessages(messages);
  const [picked, pick] = useState<string | null>(null);
  const { nodes, edges, refs } = useMemo(() => {
    const vertices = new Map<string, Memory>(), refs = new Map<string, Set<string>>();
    const edges = rows.map(r => {
      const explicit = r.tags.includes("explicit");
      function vertex(name: string) {
        const id = (explicit ? "note:" : "entity:") + name;
        if (!vertices.has(id)) {
          vertices.set(id, { id, text: name, created: r.at, updated: r.at, source: "manual", hits: 0, lastHit: 0, status: "approved" });
          refs.set(id, new Set());
        }
        for (const ref of explicit ? [name] : r.refs) refs.get(id)!.add(ref);
        return id;
      }
      return { a: vertex(r.title), b: vertex(r.body), label: t(r.tags[0] as Predicate), weight: 5 };
    });
    return { nodes: [...vertices.values()], edges, refs };
  }, [rows, t]);
  return <>
    <Card className={css.scene} padded={false}>
      <Scene nodes={nodes} edges={edges} active={[]} selected={picked} onSelect={pick} locale={locale ?? "en"} />
    </Card>
    {picked && refs.has(picked) && <Stack direction="row" gap="small" wrap="wrap" align="center">
      <Text>{t("sources")}</Text>
      {[...refs.get(picked)!].map(id => <Button hierarchy="secondary" key={id} onClick={() => open(id)}>{id}</Button>)}
    </Stack>}
  </>;
}

function download(body: string) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([body], { type: "text/markdown" }));
  link.download = "auto-learn.md";
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 2000);
}

export function AtlasPanel({ held, tab, open }: { held: Personal; tab: Exclude<Tab, "brain">; open: (id: string) => void }) {
  const { t, locale } = useMessages(messages);
  const local = (s: string) => {
    const key = translated.find(k => k === s);
    return key ? t(key) : s;
  };
  const date = (n: number) => new Date(n).toLocaleString(locale);
  const { revision, nodes } = held.data.snapshot;
  const read = useAction(held), write = useAction(held);
  const [values, set] = useState<Record<string, string>>({});
  const [edit, toggle] = useState(false);
  const [relation, choose] = useState<Predicate>("uses");
  const [request, load] = useState<Command>({ action: tab });
  const [response, show] = useState<{ revision: number; request: Command; data: Result }>();
  const [warn, warning] = useState("");
  const [confirm, ask] = useState("");
  const refresh = useRef(0);
  const review = held.can.review;
  const data = response?.revision === revision && response.request === request ? response.data : undefined;
  const query = values.query?.trim(), bank = values.bank?.trim();
  const valid = request.action !== "reflect" || !!request.query;
  useEffect(() => {
    if (!review || !valid) return;
    const seq = ++refresh.current;
    let active = true;
    void read.overlap(ctx => review.explore({ limit: 12, ...request, revision }, ctx)).then(result => {
      if (active && seq === refresh.current && result.kind === "done") show({ revision, request, data: result.value });
    });
    return () => { active = false; };
  }, [revision, request, valid, read.overlap, !!review]);
  const mutate = async (input: Command) => {
    if (!review) return;
    warning("");
    const result = await write.run(ctx => review.explore({ ...input, revision }, ctx));
    if (result.kind !== "done") return;
    if (!result.value.ok) { warning(t("refused")); return; }
    set({}); toggle(false); ask(""); load({ action: tab });
  };
  const change = (key: string, value: string) => set(prev => ({ ...prev, [key]: value }));
  const field = (key: string, title: string, max = 100) => <Field.Root>
    <Field.Label>{title}</Field.Label>
    <TextArea rows={key === "passage" ? 6 : 1} data-field={key} maxLength={max} value={values[key] ?? ""}
      onValueChange={v => change(key, v)} disabled={write.pending} />
  </Field.Root>;
  const submit = () => {
    const { id, title, text, target, passage } = values;
    if (tab === "documents") return mutate({ action: "document_add", bank, title, passage });
    if (tab === "entities") return mutate({ action: "alias", id, title, text });
    if (tab === "relations") return mutate({ action: "link", id, target, relation });
    if (tab === "timeline") return mutate({ action: "supersede", id, target });
    return mutate({ action: tab === "models" ? "model_save" : "page_save", query, title });
  };
  const editor = tab === "documents" ? "document_add" : tab === "models" || tab === "pages" ? "newView" :
    tab === "entities" ? "alias" : tab === "relations" ? "link" : tab === "timeline" ? "supersede" : undefined;
  const search = () => {
    const action = tab === "documents" && query ? "knowledge" : tab;
    load({ action, ...(query ? { query } : {}), ...(bank ? { bank } : {}) });
    warning(""); ask("");
  };
  const file = useRef<HTMLInputElement>(null);
  const previous = request.offset ?? 0;
  const blocked = write.pending || read.pending;
  return <Stack gap="medium" align="stretch" className={css.side} data-panel={tab}>
    <Stack direction="row" gap="auto" align="center" wrap="wrap">
      <Heading level={2} size={4}>{t(tab)}{data?.total !== undefined ? " · " + data.total : ""}</Heading>
      {editor && <Button hierarchy="secondary" data-atlas="create" onClick={() => { toggle(!edit); warning(""); }}>
        {t(edit ? "cancel" : editor)}</Button>}
    </Stack>
    <Text className={css.meta}>{t(help[tab])}</Text>
    {edit ? <Card><Stack align="stretch" gap="small">
      {(tab === "entities" || tab === "relations" || tab === "timeline") && field("id", t("sourceId"))}
      {tab !== "relations" && tab !== "timeline" && field("title", t(tab === "entities" ? "entityName" : "viewTitle"))}
      {tab === "entities" && field("text", t("aliasName"), 64)}
      {(tab === "relations" || tab === "timeline") && field("target", t(tab === "timeline" ? "newNote" : "targetId"))}
      {tab === "relations" && <Stack direction="row" gap="xxSmall" wrap="wrap">
        {kinds.map(k => <Button key={k} aria-pressed={relation === k} hierarchy={relation === k ? "primary" : "tertiary"}
          onClick={() => choose(k)}>{t(k)}</Button>)}
      </Stack>}
      {tab === "documents" && <>
        {field("bank", t("bankLabel"), 64)}
        <input hidden ref={file} type="file" accept=".md,.txt,.markdown" onChange={async event => {
          const selected = event.target.files?.[0];
          if (!selected) return;
          event.target.value = "";
          try {
            if (selected.size > 64000) throw Error();
            const content = await selected.text();
            if (content.length > 16000 || /[\0\ufffd]/.test(content)) throw Error();
            warning(""); change("passage", content); change("title", selected.name.slice(0, 100));
          } catch { warning(t("readError")); }
        }} />
        <Button hierarchy="secondary" onClick={() => file.current?.click()}>{t("textFile")}</Button>
        {field("passage", t("passage"), 16000)}
      </>}
      {(tab === "models" || tab === "pages") && field("query", t("queryLabel"), 240)}
      <Button data-atlas="save" pending={write.pending} onClick={submit}>{t("save")}</Button>
    </Stack></Card> : <Stack direction="row" gap="small" wrap="wrap" align="center">
      {tab !== "analytics" && <Search aria-label={t("queryLabel")} placeholder={t("queryLabel")} value={values.query ?? ""}
        data-atlas="query" rootClassName={css.search} onValueChange={q => change("query", q.slice(0, 240))} />}
      {(tab === "reflect" || tab === "documents") && <Search aria-label={t("bankLabel")} placeholder={t("bankLabel")}
        value={values.bank ?? ""} rootClassName={css.search} onValueChange={q => change("bank", q.slice(0, 64))} />}
      <Button hierarchy="secondary" data-atlas="search" disabled={write.pending || (tab === "reflect" && !query)}
        onClick={search}>{t(tab === "analytics" ? "refresh" : "runQuery")}</Button>
    </Stack>}
    <ErrorLine text={warn || write.error || read.error || (data && !data.ok ? t("refused") : undefined)} />
    {data?.ok && !data.total && <Text>{t("noResults")}</Text>}
    {tab === "relations" && !!data?.records?.length && <RelationshipMap rows={data.records} open={open} />}
    <div className={tab === "analytics" ? css.metrics : css.records}>
      {data?.records?.map((r, i) => {
        const metric = tab === "analytics";
        const title = (tab === "models" || tab === "pages") && r.tags.includes("automatic") ? local(r.title === "personal" ? "personalModel" : r.title)
          : metric || tab === "timeline" ? local(r.title) : r.title;
        const id = r.id;
        const active = nodes.some(n => n.id === id);
        const canManage = tab === "timeline" && (!active || r.tags.includes("active"));
        const destructive = tab === "documents" && request.action === "documents" ? "document_remove" :
          tab === "timeline" && !active ? "purge" : (tab === "models" || tab === "pages") && r.tags.includes("custom") ? "view_remove" : undefined;
        return <Card key={id + ":" + i} data-record={id}><Stack align="stretch" gap="small">
          <Text className={css.meta}>{title}{!metric && " · " + id}</Text>
          {metric ? <Heading level={3} size={4}>{id === "costMicros" ? ((r.count ?? 0) / 1e6).toFixed(6) : r.count}</Heading> : <>
            {r.body && <Text className={css.body}>{tab === "relations" ? t(r.tags[0] as Predicate) + " → " : ""}{r.body}</Text>}
            <Text className={css.meta}>{[r.at ? date(r.at) : "", r.until ? "→ " + date(r.until) : "", r.target ? "→ " + r.target : "",
              r.confirmed ? t("confirmedAt") + " " + date(r.confirmed) : "",
              ...(r.prior ?? []).map(ref => t("replaces") + " " + ref),
              ...r.tags.map(local), r.score !== undefined ? t("score") + " " + r.score : "",
              r.count !== undefined ? t("countLabel") + " " + r.count : ""].filter(Boolean).join(" · ")}</Text>
            {r.history && r.history.length > 1 && <Text className={css.meta}>{r.history.map(date).join(" → ")}</Text>}
            <Stack direction="row" wrap="wrap" gap="xxSmall">
              {r.refs.filter(ref => nodes.some(n => n.id === ref)).slice(0, 12).map(ref =>
                <Button hierarchy="tertiary" key={ref} title={t("openNote")} onClick={() => open(ref)}>{ref}</Button>)}
              {canManage && <Button hierarchy="secondary" disabled={blocked} data-atlas={active ? "retire" : "restore"}
                onClick={() => mutate({ action: active ? "retire" : "restore", id })}>{t(active ? "retire" : "restore")}</Button>}
              {tab === "pages" && <Button hierarchy="secondary" onClick={() => download(r.body)}>{t("download")}</Button>}
              {tab === "relations" && r.tags.includes("explicit") && <Button hierarchy="secondary" disabled={blocked}
                onClick={() => mutate({ action: "unlink", id: r.title, target: r.body, relation: r.tags[0] as Predicate })}>{t("unlink")}</Button>}
              {request.action === "documents" && <Button hierarchy="secondary" data-atlas="open-document"
                onClick={() => load({ action: "knowledge", id })}>{t("readRef")}</Button>}
              {destructive && <Button hierarchy="tertiary" semantic="negative" disabled={blocked} data-atlas={destructive}
                onClick={() => confirm === id ? mutate({ action: destructive, id }) : ask(id)}>
                {t(confirm === id ? "confirmDelete" : destructive)}</Button>}
            </Stack>
          </>}
        </Stack></Card>;
      })}
    </div>
    {(!!previous || !!data?.next) && <Stack direction="row" align="center" gap="small">
      <Button disabled={!previous || blocked} onClick={() => load({ ...request, offset: Math.max(0, previous - 12) })}>{t("previous")}</Button>
      <Button disabled={!data?.next || blocked} onClick={() => load({ ...request, offset: data?.next })}>{t("more")}</Button>
    </Stack>}
  </Stack>;
}
