import { createHash } from "node:crypto";
import type { Library } from "./contract.ts";
import type { Encode } from "./encoder.ts";

// One cache per person, not per model. Never persist text or vectors. The
// library gives each published version a distinct number, including on undo.
export class SemanticIndex {
  private vectors = new Map<number, Float32Array>();
  private last?: { key: string; vector: Float32Array };

  async search(book: Library, scope: string, project: boolean, text: string, encode: Encode, signal?: AbortSignal) {
    if (!text || book.mode === "off" || signal?.aborted) return;
    const allowed = book.active.filter((l) => !l.scope || (project && l.scope === scope));
    if (!allowed.length) return;
    const live = new Set(book.active.map((l) => l.version));
    for (const id of this.vectors.keys()) if (!live.has(id)) this.vectors.delete(id);
    const key = createHash("sha256").update(text).digest("hex");
    const missing = allowed.filter((l) => !this.vectors.has(l.version));
    // Limit cold work on large imports. Finish indexing across requests,
    // falling back to lexical recall rather than ranking a partial library.
    for (let i = 0; i < Math.min(32, missing.length); i += 16) {
      const batch = missing.slice(i, i + 16);
      const vectors = await encode(
        batch.map((l) => l.description),
        signal,
      );
      if (!vectors || signal?.aborted) return;
      batch.forEach((l, j) => this.vectors.set(l.version, vectors[j]));
    }
    if (missing.length > 32) return;
    const query = this.last?.key === key ? this.last.vector : (await encode([text], signal))?.[0];
    if (!query || signal?.aborted) return;
    this.last = { key, vector: query };
    const scores = new Map<number, number>();
    for (const lesson of allowed) {
      const v = this.vectors.get(lesson.version);
      if (!v) return;
      let score = 0;
      for (let j = 0; j < v.length; j++) score += v[j] * query[j];
      scores.set(lesson.version, score);
    }
    return { key, scores };
  }
}
