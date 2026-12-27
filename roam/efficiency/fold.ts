import type { Message, ToolResultMessage } from "@earendil-works/pi-roam/v1/worker";

const MIN_TEXT = 1024;
const MAX_INDEX = 128;
const MAX_ANCHORS = 8192;
const MARK = "[Identical ";

type Source = { ordinal: number; lines: string[]; start: number };
type Index = { bodies: Map<string, number>; anchors: Map<string, Source> };

// Only exact whole lines. Bound both the split and comparisons (e.g. repetitive
// logs). Sources are always unmodified bodies, never a chain of references.
function overlap(lines: string[], anchors: Index["anchors"], ordinal: number, tool: string) {
  if (lines.length < 3 || !anchors.size) return;
  let fuel = lines.length * 3;
  let edits = 0;
  let from = 0;
  const out: string[] = [];
  for (let i = 0; i < lines.length && fuel > 0 && edits < 8; i++) {
    const source = anchors.get(lines[i]!);
    if (!source) continue;
    const { lines: old, start } = source;
    let end = i, chars = 0;
    while (end < lines.length && fuel-- > 0 && old[start + end - i] === lines[end]) {
      const line = lines[end]!;
      if (line.startsWith("==> text ")) break;
      chars += line.length + 1;
      end++;
    }
    // Leave the first matching line as a search anchor. Keep the whole
    // passage if replacing the remaining lines would save little.
    if (end - i < 3 || chars - lines[i]!.length - 1 < 512) continue;
    const back = ordinal - source.ordinal;
    out.push(...lines.slice(from, i + 1),
      `${MARK}${tool} lines: see ${back} tool result(s) back, output lines ${start + 2}–${start + end - i}.]`);
    edits++;
    from = end;
    i = end - 1;
  }
  if (edits) return out.concat(lines.slice(from)).join("\n");
}

// Only successful text from common inspection tools. Never fold signatures,
// media, diagnostics, failed child calls, interactive tools or arbitrary MCP results.
function eligible(m: ToolResultMessage) {
  if (m.toolName !== "read" && m.toolName !== "bash" && m.toolName !== "codemode") return;
  if (m.isError) return;
  if (m.nestedCalls && (!m.nestedCalls.complete || m.nestedCalls.calls.some(c => c.status !== "ok"))) return;
  // Durable stores a separate timing header and details.calls for Code Mode.
  // Leave the actual time in place. Don't fold a caught child failure or a spill.
  if (m.toolName === "codemode") {
    const header = m.content[0];
    const d = m.details;
    if (m.content.length !== 2 || header?.type !== "text" || header.textSignature !== undefined ||
        !/^Script completed\nWall time \d+\.\d seconds\nOutput:\n$/.test(header.text) ||
        !d || typeof d !== "object" || !("calls" in d) || "fullOutputPath" in d ||
        !Array.isArray(d.calls) || !d.calls.every(call => call && typeof call === "object" &&
          "status" in call && call.status === "ok" && "name" in call && (call.name === "read" || call.name === "bash"))) return;
  } else if (m.content.length !== 1) {
    // A user-limited read may end with the host's continuation notice.
    // Keep that notice in place, never reuse the other range's offset.
    const extra = m.content[1];
    if (m.toolName !== "read" || m.content.length !== 2 || extra?.type !== "text" ||
        extra.textSignature !== undefined ||
        !/^<harness>\n\[info\] \d+ more lines in file\. Use offset=\d+ to continue\.\n<\/harness>$/.test(extra.text)) return;
  }
  const block = m.content[m.toolName === "codemode" ? 1 : 0];
  if (block?.type !== "text" || block.textSignature !== undefined) return;
  const { text } = block;
  if (text.length < MIN_TEXT || text.includes("<harness>") || text.includes(MARK)) return;
  return text;
}

// A fresh index for each request. Keeping the *first* copy makes the projection
// prefix-stable as messages are appended. A user/system boundary (including a
// handoff) prevents a reference into a prefix a provider might compact away.
export function fold(messages: readonly Message[]): readonly Message[] {
  let index: Map<string, Index> | undefined;
  let output: Message[] | undefined;
  let ordinal = 0;
  let size = 0, anchors = 0;
  for (let i = 0; i < messages.length; i++) {
    const m = messages[i]!;
    if (m.role === "user" || m.role === "system") {
      index = undefined;
      ordinal = size = anchors = 0;
      continue;
    }
    if (m.role !== "toolResult") continue;
    ordinal++;
    const text = eligible(m);
    if (!text) continue;
    // String keys compare the whole text, not a possibly colliding digest.
    index ??= new Map();
    const seen: Index = index.get(m.toolName) ?? { bodies: new Map(), anchors: new Map() };
    const prior = seen.bodies.get(text);
    let note: string | undefined;
    if (prior !== undefined) {
      note = `${MARK}${m.toolName} output: see ${ordinal - prior} tool result(s) back, counting all tools.]`;
    } else {
      const lines = text.length <= 65536 && text.includes("\n") ? text.split("\n", 2049) : [];
      if (lines.length <= 2048) note = overlap(lines, seen.anchors, ordinal, m.toolName);
      if (note === undefined && size < MAX_INDEX) {
        seen.bodies.set(text, ordinal);
        index.set(m.toolName, seen);
        size++;
        if (lines.length <= 2048) {
          for (let start = 0; start < lines.length - 2 && anchors < MAX_ANCHORS; start++) {
            const line = lines[start]!;
            if (line.length < 16 || line.length > 1024 || line.startsWith("==> text ")) continue;
            if (!seen.anchors.has(line)) anchors++;
            seen.anchors.set(line, { ordinal, lines, start });
          }
        }
      }
    }
    if (note === undefined) continue;
    output ??= messages.slice();
    output[i] = { ...m, content: m.content.with(m.toolName === "codemode" ? 1 : 0, { type: "text", text: note }) };
  }
  return output ?? messages;
}
