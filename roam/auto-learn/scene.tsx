import { Button, IconButton } from "@earendil-works/elanor-react";
import { RestartAltIcon } from "@earendil-works/pi-roam/v1/web";
import { type KeyboardEvent, type PointerEvent, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { Edge, Memory } from "./contract.ts";
import { home, layout, magnify, type Point, project, type Vertex } from "./projection.ts";
import css from "./scene.module.css";

type Props = {
  nodes: readonly Memory[]; edges: readonly (Edge & { label?: string })[]; selected: string | null;
  onSelect: (id: string) => void; active: readonly string[]; locale: string;
};

const en = {
  name: "Knowledge graph", pan: "Drag to pan", orbit: "Drag to rotate", rotate: "Rotate in 3D",
  keys: "Arrow keys browse memories. Enter selects. + and − zoom. 0 resets the view.",
  zoomIn: "Zoom in", zoomOut: "Zoom out", reset: "Reset view", pending: "Pending", approved: "Approved",
};
const nl = {
  name: "Kennisnetwerk", pan: "Sleep om te verschuiven", orbit: "Sleep om te draaien", rotate: "Draaien in 3D",
  keys: "Blader met de pijltjestoetsen. Selecteer met Enter. Zoom met + en −. Herstel de weergave met 0.",
  zoomIn: "Inzoomen", zoomOut: "Uitzoomen", reset: "Weergave herstellen", pending: "Open", approved: "Goedgekeurd",
};

type Dot = Vertex & { r: number; memory: Memory; priority: number };
type Caption = { text: string; width: number };

// Measure once per size/content change, not per frame. Elanor's actual UI font
// matters here, especially on narrow screens and for non-Latin memories.
function captions(nodes: readonly Memory[], font: string, width: number) {
  const context = document.createElement("canvas").getContext("2d")!;
  context.font = font;
  const limit = Math.min(width * (nodes.length <= 1 ? 0.9 : 0.53),
    context.measureText("m").width * (nodes.length > 30 ? 8 : nodes.length > 5 ? 15 : 23));
  return new Map(nodes.map(({ id, text }) => {
    const chars = Array.from(text.replace(/\s+/gu, " ").trim());
    let label = chars.join("");
    if (context.measureText(label).width > limit) {
      let low = 1, high = chars.length;
      while (high - low > 1) {
        const mid = Math.floor((high + low) / 2);
        if (context.measureText(chars.slice(0, mid).join("") + "…").width > limit) high = mid;
        else low = mid;
      }
      label = chars.slice(0, low).join("").trimEnd() + "…";
    }
    return [id, { text: label, width: context.measureText(label).width }];
  }));
}

// Prefer hubs, then let zoom reveal progressively more captions. Never hide
// the focused memory's label behind the edge of the pane or another label.
function placeLabels(dots: Dot[], labels: Map<string, Caption>, width: number, height: number, em: number) {
  const rows = new Map(dots.map(p => [p.id, p.y]));
  const boxes = dots.map(({ x, y, r }) => ({ x, y, w: r + 3, h: r + 3 }));
  const placed = new Map<string, Point>();
  for (const p of dots.toSorted((a, b) => b.priority - a.priority)) {
    if (p.x < 0 || p.x > width || p.y < 0 || p.y > height) continue;
    const w = labels.get(p.id)!.width / 2 + 5, h = em * 0.8;
    const x = Math.max(w, Math.min(width - w, p.x));
    const gap = p.r + 6;
    // Try the side facing away from most of this memory's links first.
    let direction = 0;
    for (const id of p.neighbors) direction += rows.get(id)! - p.y;
    const offset = direction > 0 ? -gap - h : gap + h;
    const choices = [
      { x, y: p.y + offset }, { x, y: p.y - offset },
      { x: p.x + gap + w, y: p.y }, { x: p.x - gap - w, y: p.y },
    ].filter(q => q.y > h && q.y < height - h && q.x >= w && q.x <= width - w);
    const best = choices.find(q => !boxes.some(b => Math.abs(b.x - q.x) < w + b.w && Math.abs(b.y - q.y) < h + b.h));
    const spot = best ?? (p.priority >= 100 ? choices[0] : undefined);
    if (spot) {
      placed.set(p.id, spot);
      boxes.push({ ...spot, w, h });
    }
  }
  return placed;
}

export function Scene({ nodes, edges, selected, active, onSelect, locale }: Props) {
  const t = locale.toLowerCase().startsWith("nl") ? nl : en;
  const base = useId();
  const svg = useRef<SVGSVGElement>(null);
  const [size, setSize] = useState({ width: 0, height: 0, font: "", em: 0 });
  const { width, height, font, em } = size;
  const [view, setView] = useState(home);
  const [orbit, setOrbit] = useState(false);
  const [hover, setHover] = useState<string | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const pointers = useRef(new Map<number, Point>());
  const tap = useRef<string | null>(null);
  const graph = useMemo(() => layout(nodes.map(n => n.id), edges), [nodes, edges]);
  const memories = useMemo(() => new Map(nodes.map(n => [n.id, n])), [nodes]);
  const labels = useMemo(() => captions(nodes, font, width), [nodes, font, width]);
  const focused = [cursor, hover, selected].find(id => id && memories.has(id));
  const adjacent = graph.find(p => p.id === focused)?.neighbors;
  const now = Date.now();
  const density = Math.min(1, Math.sqrt(width * height / (Math.max(1, nodes.length) * 4000)));
  const scale = Math.min(1.35, Math.sqrt(view.zoom) * density * (nodes.length < 6 ? 1.3 : 1));
  const dots = project(graph, view, width, height).map(p => {
    const memory = memories.get(p.id)!;
    const importance = p.neighbors.size + Math.min(Math.log2(1 + memory.hits), 4);
    const radius = 5 + importance * 0.95;
    const r = Math.max(2.5, radius * scale * (orbit ? 1 + p.z * 0.22 : 1));
    const priority = importance + (p.id === focused ? 200 : p.id === selected ? 100 : adjacent?.has(p.id) ? 50 : 0);
    return { ...p, memory, r, priority };
  }).sort((a, b) => a.priority - b.priority || a.z - b.z);
  const positions = new Map(dots.map(p => [p.id, p]));
  const placed = placeLabels(dots, labels, width, height, em);

  useLayoutEffect(() => {
    const element = svg.current!;
    const resize = new ResizeObserver(([{ contentRect }]) => {
      const style = getComputedStyle(element);
      setSize({ width: contentRect.width, height: contentRect.height, em: Number.parseFloat(style.fontSize),
        font: `${style.fontWeight} ${style.fontSize} ${style.fontFamily}` });
    });
    resize.observe(element);
    const wheel = (event: WheelEvent) => {
      event.preventDefault();
      const rect = element.getBoundingClientRect();
      const at = { x: event.clientX - rect.x - rect.width / 2, y: event.clientY - rect.y - rect.height / 2 };
      const amount = event.deltaY * (event.deltaMode ? 16 : 1);
      setView(v => magnify(v, Math.exp(-amount * (event.ctrlKey ? 0.01 : 0.002)), at));
    };
    element.addEventListener("wheel", wheel, { passive: false });
    return () => { resize.disconnect(); element.removeEventListener("wheel", wheel); };
  }, []);

  // A filter can remove every point in a zoomed viewport. Fit the new set.
  const ids = graph.map(p => p.id).join("\n");
  useLayoutEffect(() => {
    setView(v => ({ ...v, x: 0, y: 0, zoom: 1 }));
    setHover(null);
    setCursor(null);
  }, [ids]);

  // Selection can also come from the sidebar, even when panned far away.
  useLayoutEffect(() => {
    const target = cursor ?? selected;
    if (!target || !width) return;
    setView(v => {
      const p = project(graph, v, width, height).find(n => n.id === target);
      return p && (p.x < 24 || p.x > width - 24 || p.y < 40 || p.y > height - 40)
        ? { ...v, x: v.x + width / 2 - p.x, y: v.y + height / 2 - p.y } : v;
    });
  }, [cursor, selected, graph, width, height]);

  function reset() { setView(home); setOrbit(false); }
  function zoom(factor: number) {
    const p = focused && positions.get(focused);
    const anchor = p && p.x >= 0 && p.x <= width && p.y >= 0 && p.y <= height
      ? { x: p.x - width / 2, y: p.y - height / 2 } : home;
    setView(v => magnify(v, factor, anchor));
  }
  function keyDown(e: KeyboardEvent<SVGSVGElement>) {
    if (e.metaKey || e.ctrlKey || e.altKey || !nodes.length) return;
    const index = Math.max(0, nodes.findIndex(n => n.id === (cursor ?? selected)));
    switch (e.key) {
      case "ArrowUp": case "ArrowLeft": setCursor(nodes[(index + nodes.length - 1) % nodes.length].id); break;
      case "ArrowDown": case "ArrowRight": setCursor(nodes[(index + 1) % nodes.length].id); break;
      case "Home": setCursor(nodes[0].id); break;
      case "End": setCursor(nodes[nodes.length - 1].id); break;
      case "Enter": case " ": onSelect(nodes[index].id); break;
      case "+": case "=": zoom(1.25); break;
      case "-": zoom(0.8); break;
      case "0": reset(); break;
      default: return;
    }
    e.preventDefault();
    e.stopPropagation();
  }

  function move(e: PointerEvent<SVGSVGElement>) {
    const from = pointers.current.get(e.pointerId);
    if (!from) return;
    const dx = e.clientX - from.x, dy = e.clientY - from.y;
    if (tap.current && Math.hypot(dx, dy) < 4) return;
    tap.current = null;
    setHover(null);
    const other = [...pointers.current.values()].find(p => p !== from);
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (other) {
      const rect = e.currentTarget.getBoundingClientRect();
      const at = { x: (from.x + other.x - rect.width) / 2 - rect.x, y: (from.y + other.y - rect.height) / 2 - rect.y };
      const ratio = Math.hypot(e.clientX - other.x, e.clientY - other.y) / Math.max(1, Math.hypot(from.x - other.x, from.y - other.y));
      setView(v => {
        const next = magnify(v, ratio, at);
        return { ...next, x: next.x + dx / 2, y: next.y + dy / 2 };
      });
    } else if (orbit && !e.shiftKey) {
      setView(v => ({ ...v, yaw: v.yaw - dx * 0.01, pitch: v.pitch - dy * 0.01 }));
    } else setView(v => ({ ...v, x: v.x + dx, y: v.y + dy }));
  }

  return <div className={css.scene}>
    <svg ref={svg} className={css.graph} tabIndex={0} role="listbox" aria-label={t.name} aria-description={t.keys}
      aria-activedescendant={cursor && memories.has(cursor) ? `${base}-${cursor}` : undefined}
      onKeyDown={keyDown} onBlur={() => setCursor(null)} onFocus={e => {
        if (e.currentTarget.matches(":focus-visible")) setCursor(selected ?? nodes[0]?.id ?? null);
      }}
      onPointerDown={e => {
        if (e.button !== 0) return;
        setCursor(null);
        const node = (e.target as Element).closest("[data-node]");
        tap.current = pointers.current.size ? null : node?.getAttribute("data-node") ?? null;
        pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
        // Capture on the viewport: zoom can unmount the caption under a finger.
        e.currentTarget.setPointerCapture(e.pointerId);
      }} onPointerMove={move} onPointerUp={e => {
        if (pointers.current.delete(e.pointerId) && tap.current) onSelect(tap.current);
        tap.current = null;
      }} onLostPointerCapture={e => pointers.current.delete(e.pointerId)}>
      <defs><marker id={base + "-arrow"} viewBox="0 0 8 8" refX="8" refY="4" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
        <path d="M0 0 L8 4 L0 8 Z" fill="currentColor" />
      </marker></defs>
      {edges.map(({ a, b, weight, label }, i) => {
        const u = positions.get(a), v = positions.get(b);
        if (!u || !v) return null;
        const lit = a === focused || b === focused;
        if (label) {
          const distance = Math.max(1, Math.hypot(u.x - v.x, u.y - v.y));
          const ratio = Math.min(0.45, (v.r + 4) / distance);
          const x = v.x + (u.x - v.x) * ratio, y = v.y + (u.y - v.y) * ratio;
          return <g key={i} data-predicate={label}>
            <line x1={u.x} y1={u.y} x2={x} y2={y} markerEnd={"url(#" + base + "-arrow)"}
              className={lit ? css.linked : css.edge} strokeWidth={lit ? 2 : 1.5}><title>{label}</title></line>
            {(edges.length <= 6 || lit) && <text x={(u.x + v.x) / 2} y={(u.y + v.y) / 2} className={css.label}
              textAnchor="middle" dominantBaseline="central">{label}</text>}
          </g>;
        }
        return <line key={`${a}:${b}`} x1={u.x} y1={u.y} x2={v.x} y2={v.y}
          className={lit ? css.linked : css.edge} strokeWidth={0.85 + weight * 0.21 + (lit ? 0.6 : 0)}
          opacity={lit ? 0.9 : focused ? 0.17 : 0.58} />;
      })}
      {dots.map(({ id, memory, x, y, r }) => {
        const label = placed.get(id);
        const dim = focused && id !== focused && !adjacent?.has(id) && selected !== id;
        const age = Math.max(0, now - Math.max(memory.updated, memory.lastHit)) / 86400000;
        return <g key={id} id={`${base}-${id}`} role="option" aria-selected={id === selected}
          aria-label={`${memory.text} · ${t[memory.status]}`} className={css.node} data-node={id} data-status={memory.status}
          opacity={dim ? 0.32 : 1}
          onPointerEnter={e => { if (!e.buttons && e.pointerType === "mouse") setHover(id); }}
          onPointerLeave={() => setHover(null)} onClick={e => { if (!e.detail) onSelect(id); }}>
          <title>{memory.text}</title>
          <circle cx={x} cy={y} r={Math.max(r + 5, 12)} fill="transparent" />
          {active.includes(id) && <circle key={memory.lastHit || memory.updated} cx={x} cy={y} r={r + 4} className={css.pulse} />}
          <circle cx={x} cy={y} r={r} className={css.dot} opacity={focused === id ? 1 : 0.68 + 0.32 / (1 + age / 30)} />
          {(selected === id || focused === id) && <circle cx={x} cy={y} r={r + 4} className={css.ring} />}
          {label && <text x={label.x} y={label.y} className={id === focused ? css.highlight : css.label}
            textAnchor="middle" dominantBaseline="central">{labels.get(id)!.text}</text>}
        </g>;
      })}
    </svg>
    <div className={css.controls}>
      <span className={css.hint}>{orbit ? t.orbit : t.pan}</span>
      <Button hierarchy={orbit ? "secondary" : "tertiary"} aria-label={t.rotate} title={t.rotate} aria-pressed={orbit}
        onClick={() => {
          setOrbit(!orbit);
          setView(v => ({ ...v, yaw: orbit ? 0 : -0.42, pitch: orbit ? 0 : 0.24 }));
        }}>3D</Button>
      <Button hierarchy="tertiary" aria-label={t.zoomOut} title={t.zoomOut} disabled={view.zoom <= 0.5} onClick={() => zoom(0.8)}>−</Button>
      <span className={css.zoom}>{Math.round(view.zoom * 100)}%</span>
      <Button hierarchy="tertiary" aria-label={t.zoomIn} title={t.zoomIn} disabled={view.zoom >= 6} onClick={() => zoom(1.25)}>+</Button>
      <IconButton hierarchy="tertiary" aria-label={t.reset} title={t.reset} onClick={reset}><RestartAltIcon /></IconButton>
    </div>
  </div>;
}
