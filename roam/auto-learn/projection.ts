import type { Edge } from "./contract.ts";

export type Point = { x: number; y: number };
export type Vertex = Point & { id: string; z: number; neighbors: Set<string> };
export type Camera = Point & { zoom: number; yaw: number; pitch: number };
export const home: Camera = { x: 0, y: 0, zoom: 1, yaw: 0, pitch: 0 };

// A bounded solve on topology changes only. Seed a sunflower in stable id order,
// so selection, activity and the order of the memory list don't shake the graph.
export function layout(ids: readonly string[], edges: readonly Edge[]): Vertex[] {
  if (!ids.length) return [];
  const points = ids.toSorted().map((id, i) => {
    const angle = i * 2.4;
    return {
      id, x: Math.sqrt(i) * Math.cos(angle), y: Math.sqrt(i) * Math.sin(angle),
      z: Math.sin(angle * 2.3), neighbors: new Set<string>(), vx: 0, vy: 0,
    };
  });
  const byId = new Map(points.map(p => [p.id, p]));
  const links = edges.flatMap(({ a, b, weight }) => {
    const u = byId.get(a), v = byId.get(b);
    if (!u || !v || u === v) return [];
    u.neighbors.add(b);
    v.neighbors.add(a);
    return [{ u, v, length: 1.15 - 0.06 * weight }];
  });
  // Start disconnected components apart; otherwise two chains can settle crossed.
  const seen = new Set<string>();
  let cluster = 0;
  for (const root of points) {
    if (seen.has(root.id)) continue;
    const group = new Set([root.id]);
    for (const id of group) {
      seen.add(id);
      const p = byId.get(id)!;
      for (const neighbor of p.neighbors) group.add(neighbor);
      p.x = Math.sqrt(cluster) * Math.cos(cluster * 2.4) * 2 + p.x / Math.sqrt(ids.length);
      p.y = Math.sqrt(cluster) * Math.sin(cluster * 2.4) * 2 + p.y / Math.sqrt(ids.length);
    }
    cluster++;
  }
  for (let step = 0; step < 100; step++) {
    for (let i = 0; i < points.length; i++) {
      const p = points[i];
      for (let j = 0; j < i; j++) {
        const q = points[j];
        const x = p.x - q.x, y = p.y - q.y;
        const d2 = x * x + y * y + 0.01;
        const f = 0.17 / (d2 * Math.sqrt(d2));
        p.vx += x * f; q.vx -= x * f;
        p.vy += y * f; q.vy -= y * f;
      }
    }
    for (const { u, v, length } of links) {
      const x = u.x - v.x, y = u.y - v.y;
      const f = 0.22 * (1 - length / Math.max(0.01, Math.hypot(x, y)));
      u.vx -= x * f; v.vx += x * f;
      u.vy -= y * f; v.vy += y * f;
    }
    for (const p of points) {
      p.vx = (p.vx - p.x * 0.014) * 0.68;
      p.vy = (p.vy - p.y * 0.022) * 0.68;
      p.x += p.vx;
      p.y += p.vy;
    }
  }
  // Fit once in world space. Keep the default projection flat; in orbit mode
  // linked memories share some depth, without inventing links.
  const bounds = (axis: "x" | "y") => {
    const values = points.map(p => p[axis]);
    const min = Math.min(...values), max = Math.max(...values);
    return { center: (min + max) / 2, span: (max - min) / 2 };
  };
  const x = bounds("x"), y = bounds("y");
  const radius = Math.max(x.span, y.span, 1.65);
  return points.map(p => {
    let depth = p.z;
    for (const id of p.neighbors) depth += byId.get(id)!.z * 0.5;
    return {
      id: p.id, neighbors: p.neighbors,
      x: (p.x - x.center) / Math.max(x.span, radius * 0.7),
      y: (p.y - y.center) / Math.max(y.span, radius * 0.7),
      z: depth * 0.6 / (1 + p.neighbors.size * 0.5),
    };
  });
}

export function project(points: Vertex[], view: Camera, width: number, height: number) {
  const { pitch, yaw, zoom } = view;
  const w = Math.max(1, width / 2 - Math.min(width * 0.18, 88));
  const h = Math.max(1, height / 2 - 44);
  return points.map(p => {
    const x = p.x * Math.cos(yaw) - p.z * Math.sin(yaw);
    const z = p.x * Math.sin(yaw) + p.z * Math.cos(yaw);
    const y = p.y * Math.cos(pitch) - z * Math.sin(pitch);
    const depth = p.y * Math.sin(pitch) + z * Math.cos(pitch);
    return {
      ...p, z: depth,
      x: width / 2 + view.x + x * Math.min(w, h * 2) * zoom,
      y: height / 2 + view.y + y * Math.min(h, w * 1.5) * zoom,
    };
  });
}

// Cursor or previous pinch midpoint, relative to the center of the viewport.
export function magnify(view: Camera, factor: number, at: Point = home): Camera {
  const zoom = Math.min(6, Math.max(0.5, view.zoom * factor));
  return { ...view, zoom,
    x: at.x + (view.x - at.x) * zoom / view.zoom,
    y: at.y + (view.y - at.y) * zoom / view.zoom,
  };
}
