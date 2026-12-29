import { Popover, Stack, Text } from "@earendil-works/elanor-react";
import { NeurologyIcon, plugin, useHeld, useMessages, type RouteShape } from "@earendil-works/pi-roam/v1/web";
import { sidePart, useSessionSide, type AnswerFootProps, type ComposerButtonProps, type SidePartProps } from "@earendil-works/pi-roam/v1/web/transcript";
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
  const [preview, setPreview] = useState(false);
  return <Popover.Root open={preview} onOpenChange={(open, event) => {
    // A press can request either opening or closing, depending on hover timing.
    if (side && event.reason === "trigger-press") {
      event.cancel();
      setPreview(false);
      side.open(pane, { ids, selected });
    } else setPreview(open);
  }}>
    <Popover.Trigger className={css.trigger} data-citation={selected}
      aria-label={t("myFacts") + " · " + number + (side ? " · " + t("openFacts") : "")}
      openOnHover delay={180} closeDelay={180}
      onFocus={e => { if (e.currentTarget.matches(":focus-visible")) setPreview(true); }}>
      {number}
    </Popover.Trigger>
    <Popover.Portal>
      <Popover.Positioner side="top" sideOffset={6} collisionPadding={10}>
        <Popover.Popup className={css.popup} data-learn="preview" initialFocus={false} finalFocus={false}>
          <Stack align="stretch" gap="small">
            <Popover.Title>{t("myFacts")} · {number}</Popover.Title>
            <Facts ids={[selected]} selected={selected} />
          </Stack>
        </Popover.Popup>
      </Popover.Positioner>
    </Popover.Portal>
  </Popover.Root>;
}

type Slot = { id: string; host: HTMLElement };
const marker = /\[(m[1-9]\d{0,14})\]/;
const markdown = "[data-transcript-markdown]";
const skip = "a, button, code, pre, kbd, sup, svg, math, textarea, [contenteditable], [role=button]";
type Marks = { ids: string[]; slots: Slot[] };
type Run = { prefix: string; tail: string; added: Node[] };

// React writes the whole source into the same Text as it streams. Keep that
// node as the tail; never split it or replace it. A normal delta only needs
// the already decorated prefix stripped off, without disturbing focus.
function decorate(body: Element) {
  const runs = new Map<globalThis.Text, Run>();
  let current: Marks = { ids: [], slots: [] };

  function restore() {
    for (const [node, { prefix, tail, added }] of runs) {
      for (const sibling of added) sibling.parentNode?.removeChild(sibling);
      if (node.data === tail) node.data = prefix + tail;
    }
    runs.clear();
  }

  function refresh(changes?: MutationRecord[]): Marks {
    if (changes?.every(change => change.type === "characterData")) {
      let rescan = false;
      for (const change of changes) {
        const node = change.target as globalThis.Text;
        const run = runs.get(node);
        if (!run) {
          if (marker.test(node.data)) rescan = true;
        } else if (node.data !== run.tail) {
          if (!node.data.startsWith(run.prefix)) { rescan = true; continue; }
          run.tail = node.data.slice(run.prefix.length);
          node.data = run.tail;
          if (marker.test(run.tail)) rescan = true;
        }
      }
      if (!rescan) return current;
    }

    // Markdown can move text into a new paragraph, code or a link. Re-read
    // in document order, reusing portal targets for unchanged citations.
    restore();
    const ids: string[] = [];
    const slots: Slot[] = [];
    const walk = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
    for (let item; slots.length < 96 && (item = walk.nextNode());) {
      const node = item as globalThis.Text;
      if (!node.data.includes("[m") || node.parentElement?.closest(skip)) continue;
      const source = node.data;
      const added: Node[] = [];
      let start = 0;
      for (const match of source.matchAll(/\[(m[1-9]\d{0,14})\]/g)) {
        if (slots.length === 96) break;
        const id = match[1]!;
        if (!ids.includes(id)) {
          if (ids.length === maxFacts) continue;
          ids.push(id);
        }
        let slot = current.slots[slots.length];
        if (slot?.id !== id) {
          const host = document.createElement("sup");
          host.className = css.mark!;
          host.dataset.reveal = "whole";
          slot = { id, host };
        }
        if (start < match.index) added.push(document.createTextNode(source.slice(start, match.index)));
        added.push(slot.host);
        slots.push(slot);
        start = match.index + match[0].length;
      }
      if (!start) continue;
      node.data = source.slice(start);
      node.before(...added);
      runs.set(node, { prefix: source.slice(0, start), tail: node.data, added });
    }
    if (slots.length !== current.slots.length || slots.some((slot, i) => slot !== current.slots[i]))
      current = { ids, slots };
    return current;
  }
  return { refresh, restore };
}

function Buttons({ marks }: { marks?: Marks | undefined }) {
  return <>{marks?.slots.map(({ id, host }, i) =>
    createPortal(<Citation ids={marks.ids} selected={id} />, host, String(i)))}</>;
}

// A composer and a finished footer can briefly share an answer. The footer
// takes over synchronously before reading Markdown, even on a fast completion.
const release = new WeakMap<Element, () => void>();

export function StreamingCitations({ where }: ComposerButtonProps) {
  const anchor = useRef<HTMLSpanElement>(null);
  const [marks, setMarks] = useState<Marks>();
  useLayoutEffect(() => {
    const frame = anchor.current?.closest("[data-coding-session], [data-transcript-session]");
    if (!frame || !where.conversation) return;
    const target = '[data-transcript="' + CSS.escape(where.conversation) + '"]';
    // The row changes from note to final before Elanor finishes revealing it.
    const selector = target + " [data-transcript-answer]:not(:has([data-transcript-answer-foot])) " + markdown;
    let active: { body: Element; drawing: ReturnType<typeof decorate> } | undefined;
    function stop() {
      if (!active) return;
      release.delete(active.body);
      active.drawing.restore();
      active = undefined;
      setMarks(undefined);
    }
    function update(body: Element, changes?: MutationRecord[]) {
      if (body !== active?.body) {
        if (!marker.test(body.textContent ?? "") || release.has(body)) return;
        changes = undefined;
        stop();
        active = { body, drawing: decorate(body) };
        release.set(body, stop);
      }
      setMarks(active.drawing.refresh(changes));
    }
    // The transcript can arrive after the composer or be remounted. Listen for
    // text changes only inside this conversation, not in the editor or sidebar.
    let transcript: Element | null = null;
    function bind() {
      const next = frame?.querySelector(target) ?? null;
      if (next === transcript) return;
      observer.disconnect();
      transcript = next;
      stop();
      if (transcript) {
        const initial = transcript.querySelectorAll(selector);
        const last = initial[initial.length - 1];
        if (last) update(last);
        observer.observe(transcript, { childList: true, subtree: true, characterData: true });
      }
    }
    const observer = new MutationObserver(changes => {
      if (active && !transcript?.contains(active.body)) stop();
      let dirty: Element | undefined;
      const deltas: MutationRecord[] = [];
      for (const change of changes) {
        const element = change.target instanceof Element ? change.target : change.target.parentElement;
        if (!element || element.closest("sup")) continue;
        const body = element.closest(markdown);
        if (body && (body === active?.body || body.matches(selector))) {
          dirty = body;
          deltas.push(change);
        } else if (!body) {
          for (const node of change.addedNodes) {
            if (node instanceof Element) dirty = (node.matches(selector) ? node : node.querySelector(selector)) ?? dirty;
          }
        }
      }
      if (dirty) update(dirty, deltas);
      // Ignore our own prefix splits; the portal buttons are excluded above.
      observer.takeRecords();
    });
    const mount = new MutationObserver(() => {
      if (!transcript || !frame.contains(transcript)) bind();
    });
    bind();
    mount.observe(frame, { childList: true, subtree: true });
    return () => { mount.disconnect(); observer.disconnect(); stop(); };
  }, [where.conversation]);
  return <><span hidden ref={anchor} /><Buttons marks={marks} /></>;
}

function Markers() {
  const anchor = useRef<HTMLSpanElement>(null);
  const [marks, setMarks] = useState<Marks>();
  useLayoutEffect(() => {
    const body = anchor.current?.closest("[data-transcript-answer=final]")?.querySelector(markdown);
    if (!body) return;
    release.get(body)?.();
    const next = decorate(body);
    setMarks(next.refresh());
    return next.restore;
  }, []);
  return <><span hidden ref={anchor} /><Buttons marks={marks} /></>;
}

export function CitationFoot(props: AnswerFootProps) {
  return <>
    <props.BuiltIn {...props} />
    {marker.test(props.answer.markdown) && <Markers key={props.answer.key} />}
  </>;
}
