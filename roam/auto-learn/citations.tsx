import { Button, Popover, Stack, Text } from "@earendil-works/elanor-react";
import { NeurologyIcon, plugin, useHeld, useMessages, type RouteShape } from "@earendil-works/pi-roam/v1/web";
import { sidePart, useSessionSide, type AnswerFootProps, type SidePartProps } from "@earendil-works/pi-roam/v1/web/transcript";
import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Brain, type Snapshot } from "./contract.ts";
import { messages } from "./messages.ts";
import css from "./citations.module.css";

const maxFacts = 32;
const idPattern = /^m[1-9]\d{0,14}$/;
type Selection = { ids: string[]; selected: string };
const pane = plugin("skeltavik.auto-learn").sidePart<Selection | undefined>("facts");
// Only the answer's public markers travel through navigation. Never put note text in a route.
const route: RouteShape<Selection | undefined> = {
  format: value => value ? [value.selected, ...value.ids] : [],
  parse: ([selected, ...ids]) => {
    if (!selected) return { value: undefined, inner: [] };
    if (ids.length > maxFacts || !ids.includes(selected) || !ids.every(id => idPattern.test(id)) ||
        new Set(ids).size !== ids.length) return undefined;
    return { value: { selected, ids }, inner: [] };
  },
};

export const factsPart = sidePart({
  token: pane, title: messages.message("facts"), icon: NeurologyIcon, route,
  opens: "open", placement: "beside", component: FactsPane,
});

function FactsPane({ route }: SidePartProps<Selection | undefined>) {
  const { t } = useMessages(messages);
  const value = route.value;
  return <section className={css.pane} data-learn="facts">
    <Stack align="stretch" gap="medium">
      <Text>{t("myFacts")}</Text>
      {value ? <Facts {...value} /> : <Text>{t("missingFact")}</Text>}
    </Stack>
  </section>;
}

// Read only while a card or pane is visible. Brain admission is per viewer, not per session.
// A marker isn't proof of origin: identify these as matches in *your* current library.
const read = ["snapshot"] as const;
function Facts({ ids, selected }: Selection) {
  const { t } = useMessages(messages);
  const state = useHeld(Brain, {}, read);
  const reveal = useCallback((node: HTMLDivElement | null) => {
    if (node) node.scrollIntoView({ block: "nearest" });
  }, []);
  if (state.kind === "loading") return <Text>{t("loading")}</Text>;
  if (state.kind !== "ready" || !state.held.can.review || !state.held.data.snapshot.enabled)
    return <Text>{t("missingFact")}</Text>;
  const snapshot: Snapshot = state.held.data.snapshot;
  return <>{ids.map((id, index) => {
    const note = snapshot.nodes.find(n => n.id === id && n.status === "approved");
    return <div key={id} className={css.fact} data-fact={id} data-selected={id === selected}
      ref={id === selected && ids.length > 1 ? reveal : undefined}>
      <div className={css.meta}>{ids.length > 1 && <strong>{index + 1} · </strong>}{id}
        {note && <> · {t(note.source)}</>}</div>
      <Text>{note?.text ?? t("missingFact")}</Text>
    </div>;
  })}</>;
}

function Citation({ ids, selected }: Selection) {
  const { t } = useMessages(messages);
  const side = useSessionSide();
  const number = ids.indexOf(selected) + 1;
  const [mode, setMode] = useState<"closed" | "preview" | "pinned">("closed");
  return <Popover.Root open={mode !== "closed"} onOpenChange={(open, event) => {
    if (event.reason === "trigger-hover" && mode === "pinned") {
      event.cancel();
      return;
    }
    if (event.reason === "trigger-press") setMode(mode === "pinned" ? "closed" : "pinned");
    else setMode(open ? "preview" : "closed");
  }}>
    <Popover.Trigger className={css.trigger} data-citation={selected} aria-label={t("myFacts") + " · " + number}
      openOnHover delay={180} closeDelay={180}
      onFocus={e => { if (e.currentTarget.matches(":focus-visible") && mode === "closed") setMode("preview"); }}>
      {number}
    </Popover.Trigger>
    <Popover.Portal>
      <Popover.Positioner side="top" sideOffset={6} collisionPadding={10}>
        <Popover.Popup className={css.popup} data-learn="preview" initialFocus={false} finalFocus={false}>
          <Stack align="stretch" gap="small">
            <Popover.Title>{t("myFacts")} · {number}</Popover.Title>
            <Facts ids={[selected]} selected={selected} />
            {side && <Button hierarchy="secondary" data-learn="open-facts" onClick={() => {
              setMode("closed");
              side.open(pane, { ids, selected });
            }}>{t("openFacts")}</Button>}
          </Stack>
        </Popover.Popup>
      </Popover.Positioner>
    </Popover.Portal>
  </Popover.Root>;
}

type Slot = { id: string; host: HTMLElement };
// Pi exposes the finished answer footer, but no inline Markdown extension point.
// Work only in this footer's settled answer. Preserve React's Text nodes and the original
// Markdown (copy/quote); undo inserted siblings on unmount. No global document observer.
function decorate(body: Element) {
  const ids: string[] = [];
  const slots: Slot[] = [];
  const undo: (() => void)[] = [];
  const walk = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
  const nodes: globalThis.Text[] = [];
  for (let node; (node = walk.nextNode());) {
    if (!node.parentElement?.closest("a, button, code, pre, kbd, sup, svg, math, textarea, [contenteditable], [role=button]"))
      nodes.push(node as globalThis.Text);
  }
  for (const node of nodes) {
    if (slots.length >= 96) break;
    const original = node.data;
    const added: Node[] = [];
    let start = 0;
    for (const match of original.matchAll(/\[(m[1-9]\d{0,14})\]/g)) {
      if (slots.length === 96) break;
      const id = match[1]!;
      if (!ids.includes(id)) {
        if (ids.length === maxFacts) continue;
        ids.push(id);
      }
      const host = document.createElement("sup");
      host.className = css.mark!;
      if (start < match.index) added.push(document.createTextNode(original.slice(start, match.index)));
      added.push(host);
      slots.push({ id, host });
      start = match.index + match[0].length;
    }
    if (!added.length) continue;
    node.data = original.slice(start);
    node.before(...added);
    undo.push(() => {
      for (const sibling of added) sibling.parentNode?.removeChild(sibling);
      if (node.data === original.slice(start)) node.data = original;
    });
  }
  return { ids, slots, restore: () => undo.forEach(f => f()) };
}

function Markers() {
  const anchor = useRef<HTMLSpanElement>(null);
  const [marks, setMarks] = useState<ReturnType<typeof decorate>>();
  useLayoutEffect(() => {
    const body = anchor.current?.closest("[data-transcript-answer=final]")?.querySelector("[data-transcript-markdown]");
    if (!body) return;
    const next = decorate(body);
    setMarks(next);
    return next.restore;
  }, []);
  return <>
    <span hidden ref={anchor} />
    {marks?.slots.map(({ id, host }, i) => createPortal(<Citation ids={marks.ids} selected={id} />, host, String(i)))}
  </>;
}

export function CitationFoot(props: AnswerFootProps) {
  return <>
    <props.BuiltIn {...props} />
    {/\[m[1-9]\d{0,14}\]/.test(props.answer.markdown) && <Markers key={props.answer.key} />}
  </>;
}
