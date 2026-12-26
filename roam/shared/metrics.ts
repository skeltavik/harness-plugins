export const operations = ["goal.history","memory.recall","model.title","model.next","compact.history",
  "compact.maintenance","compact.reuse","goal.pause","jobs.wait","jobs.run"] as const;
type Operation = typeof operations[number];
const outcomes = ["ok","empty","cancelled","timeout","failed","fallback"] as const;
type Outcome = typeof outcomes[number];
type Row = { operation: Operation; outcome: Outcome; ms: number; count: number; tokens?: number; micros?: number };
export type Sink = (row: Row) => void;
export type Source = () => { dropped: number; rows: Row[] };
// An optional worker-local attachment, never a tool or a cross-plugin dependency.
// Symbols are shared across bundled facets of this worker, not across workers.
export const sampleKey = Symbol.for("harness-plugins.samples.v1");
export function sourceOf(ext: object): Source | undefined {
  return (ext as { [sampleKey]?: Source })[sampleKey];
}

const count = (n: number) => Number.isSafeInteger(n) && n >= 0 ? n : 0;
export function collector(capacity = 256) {
  const disabled = process.env.HARNESS_METRICS === "off" || capacity <= 0;
  const rows: Row[] = [];
  let dropped = 0;
  const sink: Sink = ({operation,outcome,ms,count:n,tokens,micros}) => {
    if (!operations.includes(operation) || !outcomes.includes(outcome)) return;
    if (rows.length >= capacity) { rows.shift(); dropped++; }
    // Never spread a caller-supplied object: no ids, notes, arbitrary strings or errors.
    rows.push({operation,outcome,ms:count(Math.round(ms)),count:count(n),
      ...(tokens !== undefined && count(tokens)===tokens ? {tokens} : {}),
      ...(micros !== undefined && count(micros)===micros ? {micros} : {})});
  };
  const read: Source = () => ({dropped,rows:rows.map(r=>({...r}))});
  return { sink: disabled ? undefined : sink, read };
}

type End = (outcome: Outcome, n?: number, usage?: { totalTokens?: number; cost?: { total?: number } }) => void;
const noop: End = () => {};

export function span(sink: Sink | undefined, operation: Operation, clock=()=>performance.now()): End {
  if (!sink) return noop;
  const start = clock();
  let closed = false;
  return (outcome, n=1, usage) => {
    if (closed) return;
    closed = true;
    try {
      const cost = usage?.cost?.total;
      sink({operation,outcome,ms:clock()-start,count:n,
        ...(usage?.totalTokens !== undefined ? {tokens:usage.totalTokens} : {}),
        ...(cost !== undefined ? {micros:Math.round(cost*1e6)} : {})});
    } catch { /* Optional observations never affect a tool or request. */ }
  };
}
