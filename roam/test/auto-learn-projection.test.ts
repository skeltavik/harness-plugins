import assert from "node:assert/strict";
import { test } from "node:test";
import { home, layout, magnify, type Point, project } from "../auto-learn/projection.ts";

const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);

test("knowledge graph keeps real components together and ignores filtered endpoints", () => {
  const ids = ["a", "b", "c", "d"];
  const edges = [{ a: "a", b: "c", weight: 2 }, { a: "b", b: "d", weight: 2 }, { a: "e", b: "a", weight: 7 }];
  const points = layout(ids, edges);
  assert.deepEqual(points, layout(ids.toReversed(), edges.slice(0, 2)));
  const [a, b, c, d] = points;
  assert.deepEqual([...a.neighbors], ["c"]);
  assert.ok(distance(a, c) < distance(a, b));
  assert.ok(distance(b, d) < distance(b, c));
});

test("fit shows every node and zoom keeps the pointed memory under the cursor", () => {
  for (const n of [0, 1, 200]) {
    const ids = Array.from({ length: n }, (_, i) => String(i));
    const world = layout(ids, ids.slice(1).map((b, i) => ({ a: ids[i], b, weight: 1 + i % 10 })));
    const points = project(world, home, 320, 260);
    assert.equal(points.length, n);
    assert.ok(points.every(p => p.x > 0 && p.x < 320 && p.y > 0 && p.y < 260));
    if (!n) continue;
    const view = { x: 10, y: -3, yaw: 1.1, pitch: -0.5, zoom: 1.5 };
    const p = project(world, view, 320, 260)[0];
    const zoomed = magnify(view, 1.3, { x: p.x - 160, y: p.y - 130 });
    assert.ok(distance(p, project(world, zoomed, 320, 260)[0]) < 1e-8);
  }
});
