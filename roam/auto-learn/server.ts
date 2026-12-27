import {
  allow, arr, bool, constant, contribute, defineFacet, deny, int, keyed, method,
  obj, nul, union, opt, type Context, PersonId, SessionId, type Static, str, sleep, until, withAbortSignal, withCancel,
} from "@earendil-works/pi-roam/v1";
import { PI_WORKSPACE, RolePlaces, sessionOf } from "@earendil-works/pi-roam/v1";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { grounded, sample } from "./deep.ts";
import { Analysis, Deep, type DeepResult, type Harvest, Historical } from "./contract.ts";
import { barrier, importDrafts, detailCandidates, matchDetails } from "./sweep.ts";
import { PersonsRemoved, ServerRuntime, SessionAccess, callerKey } from "@earendil-works/pi-roam/v1/server";
import { audit, defaults, screen, validPolicy } from "./defense.ts";
import { ConversationChoice, PresentPerson } from "@earendil-works/pi-roam/v1/sessions";
import { migrateEnglish, translateNotes, type Translations, validEnglish } from "./english.ts";
import { command } from "./commands.ts";
import { ConversationKey, ModelChoice } from "@earendil-works/pi-roam/v1/harness";
import { Book, conflicts, consolidate, control, DAY, equivalent, emptyBook, enqueue, IDLE, report, reset, take } from "./dream.ts";
import { Anchor, Atlas, features, Brain, Change, Command, Cue, Defense, DreamTurn, Quote, Thoughts, Recall, Reflection, type Review, Result, Snapshot, Turn } from "./contract.ts";
import { change, initial, marker, MAX_TEXT, processInput } from "./engine.ts";
import { silent, suggest } from "./thoughts.ts";
import { Catalog, explore } from "./atlas.ts";
import { curate, detach, emptyAtlas, mutations } from "./curation.ts";
import { designFollowUp, priority } from "./priority.ts";
import { tokens } from "./retrieval.ts";
import { learn } from "./plugin.ts";

// One local document per person; the page never sees the worker's receipts.
// A new checkpoint on each commit avoids a replay log of deleted notes.
const Library = obj({
  since: int(), graph: Snapshot, receipts: arr(obj({ key: str(), ids: arr(str()), drafted: bool() })),
});
type Library = Static<typeof Library>;
const Libraries = learn.document("libraries", {
  schema: Library, version: 1, keyed: true, persist: true, checkpointWhen: () => true,
  initial: () => ({ since: 0, graph: initial(), receipts: [] }),
});
// Separate from the v1 library. No graph migration or duplicate transcript.
const Books = learn.document("dreams", {
  schema: Book, version: 1, keyed: true, persist: true, checkpointWhen: () => true, initial: emptyBook,
});
const Protections = learn.document("protections", {
  schema: Defense, version: 1, keyed: true, persist: true, checkpointWhen: () => true, initial: defaults,
});
const Reminders = learn.document("reminders", {
  schema: Thoughts, version: 1, keyed: true, persist: true, checkpointWhen: () => true, initial: silent,
});
const Atlases = learn.document("atlas", {
  schema: Atlas, version: 1, keyed: true, persist: true, checkpointWhen: () => true, initial: emptyAtlas,
});
const Languages = learn.document("storage-language", {
  schema: obj({ english: bool() }), version: 1, keyed: true, persist: true,
  checkpointWhen: () => true, initial: () => ({ english: false }),
});
// App-only opt-in. Never add a second copy of the memory or change the v1 library schema.
const Anchors = learn.document("always-recall", {
  schema: Anchor, version: 1, keyed: true, persist: true,
  checkpointWhen: () => true, initial: () => ({ id: null }),
});
const Store = learn.local("store", {
  version: 8, params: {}, members: {
    anchors: keyed(Anchor),
    anchorNote: method(obj({ person: PersonId, id: union([str(), nul()]), revision: int() }), bool()),
    sweep: method(obj({ author: PresentPerson, session: SessionId, revision: int(), deep: opt(Deep) }), Result),
    atlases: keyed(Atlas), libraries: keyed(Library), books: keyed(Book), protections: keyed(Defense), reminders: keyed(Thoughts),
    completed: method(obj({ session: SessionId, author: PresentPerson, conversation: ConversationKey, model: ModelChoice, turn: DreamTurn })),
    remove: method(obj({ person: PersonId })),
    suggest: method(obj({ person: PersonId, session: SessionId, cue: Cue }), union([Quote, nul()])),
    agent: method(obj({ person: PersonId, session: opt(SessionId), input: Command }), Result),
    change: method(obj({ person: PersonId, input: Change }), bool()),
    process: method(obj({ person: PersonId, key: str(), at: int(), text: str() }), Recall),
  },
});

const skipped: Recall = { facts: [], drafted: false };

// All explicit writes pass through this boundary before any draft, event or graph is built.
// Existing notes require an explicit edit if they no longer pass the active policy.
function screened<T extends Change | Command>(s: Snapshot, d: Defense, input: T, source: "agent" | "app", now: number) {
  const approving = input.action === "approve";
  const text = approving ? s.nodes.find(n => n.id === input.id)?.text : input.text;
  if (text === undefined || (input.action !== "add" && input.action !== "edit" && !approving)) return input;
  const decision = screen(text, d.policy);
  if (approving && decision.action === "redact") decision.action = "block";
  audit(d, source, decision, now);
  if (decision.action === "block") return null;
  return decision.action === "allow" ? input : { ...input, text: decision.text };
}

// Never cache question or answer text. Resolve an already counted hit against
// the current library on retries and later tool rounds, respecting edits.
function inLanguage<T extends Change | Command>(input: T, english: boolean, prepared: Translations, d: Defense): T | null {
  if (!english || !input.text || (input.action !== "add" && input.action !== "edit")) return input;
  const text = prepared.get(input.text);
  return text && validEnglish(text, d.policy) ? { ...input, text } : null;
}

function processTurn(catalog: Catalog, person: string, a: Atlas, store: Library, d: Defense, thoughts: Thoughts, anchor: string | null, key: string, text: string, at: number, english: boolean, prepared: Translations): Recall {
  if (!store.graph.enabled || at < store.since) return skipped;
  const outdated = new Set(thoughts.items.filter(row => row.verdict === "outdated" && key.startsWith(row.session + "/")).map(row => row.id));
  const allowed = (note: Snapshot["nodes"][number]) => !outdated.has(note.id) && screen(note.text, d.policy).action === "allow";
  const proactive = thoughts.on && at > thoughts.since;
  // Recheck on every request, including tool rounds. An anchor is not a topical
  // match: do not reinforce the graph or record a hit just because it is pinned.
  const pinned = anchor && store.graph.nodes.find(n => n.id === anchor && n.status === "approved");
  const always = pinned && allowed(pinned) && !marker.test(text.trimStart()) && screen(text, d.policy, 2048).action === "allow"
    ? { always: pinned.text } : {};
  const seen = store.receipts.find(row => row.key === key);
  if (seen) {
    const facts = seen.ids.flatMap(id => {
      const node = store.graph.nodes.find(n => n.id === id && n.status === "approved");
      return node && allowed(node) ? [node.text] : [];
    });
    return { facts, drafted: seen.drafted, proactive, ...always };
  }
  const line = text.trimStart();
  const prefix = marker.exec(line)?.[0];
  const body = prefix ? line.slice(prefix.length) : text;
  const decision = screen(body, d.policy, prefix ? MAX_TEXT : 2048);
  if (prefix) audit(d, "capture", decision, Date.now());
  const safe = decision.action === "allow" || (prefix && decision.action === "redact");
  const now = Date.now();
  const stored = english && prefix ? prepared.get(decision.text) : decision.text;
  // Only the last receipt for this person and session can bridge a short follow-up.
  // Never read a previous chat message, another user's text, a filename or tool output.
  let continuation: string | undefined;
  if (safe && !prefix && designFollowUp(text)) {
    const session = key.slice(0, key.lastIndexOf("/") + 1);
    const previous = store.receipts.findLast(row => row.key.startsWith(session));
    continuation = previous?.ids.find(id => {
      const n = store.graph.nodes.find(node => node.id === id);
      // lastHit is global to this person's note. A later hit in another session
      // must not refresh this session's window, even after a restart.
      return n?.status === "approved" && store.receipts.findLast(row => row.ids.includes(id))?.key === previous.key &&
        n.lastHit >= store.since && now >= n.lastHit && now - n.lastHit <= 15 * 60_000 &&
        allowed(n) && priority(n.text, n.source).conventionForUI;
    });
  }
  const result = safe && stored && (!prefix || !english || validEnglish(stored, d.policy))
    ? processInput(store.graph, text.slice(0, text.length - body.length) + stored, now, allowed,
    () => catalog.get(person, store.graph, a, d.policy, now).index, continuation)
    : { snapshot: store.graph, facts: [] };
  const drafted = result.snapshot.nodes.length > store.graph.nodes.length;
  if (drafted) {
    a.confirmations = [...a.confirmations.slice(-4095), { key, at, id: result.snapshot.nodes.at(-1)!.id }];
  } else if (safe && !prefix) {
    a.recalls++;
    if (result.facts.length) a.matched++;
    a.units += result.facts.reduce((sum, fact) => sum + tokens(fact), 0);
  }
  a.last = now;
  store.graph = result.snapshot;
  const ids = result.facts.map(text => store.graph.nodes.find(n => n.text === text)!.id);
  store.receipts = [...store.receipts.slice(-127), { key, ids, drafted }];
  return { facts: result.facts, drafted, proactive, ...always };
}

function scrubThoughts(thoughts: Thoughts, input: Change | Command) {
  if (input.action === "pause") Object.assign(thoughts, silent());
  if (input.action === "edit" || input.action === "forget") thoughts.items = thoughts.items.filter(i => i.id !== input.id);
}

function replace(atlas: Atlas, store: Library, book: Book, next: Snapshot, input: Change | Command, now: number, anchor: { id: string | null }) {
  if (next.enabled && !store.graph.enabled) store.since = now;
  if (input.action === "edit" || input.action === "forget") {
    if (anchor.id === input.id) anchor.id = null;
    detach(atlas, input.id!);
    for (const receipt of store.receipts) receipt.ids = receipt.ids.filter(id => id !== input.id);
  }
  if (input.action === "pause" || input.action === "edit" || input.action === "forget")
    reset(book, now, next.enabled && book.on, input.id);
  if (book.notes.length && input.action !== "pause" && input.action !== "enable") conflicts(next, book);
  store.graph = next;
}

export default defineFacet(host => {
  host.serve(Store, (_params, self) => {
    const catalog = new Catalog();
    const atlases = self.document(Atlases);
    const anchors = self.document(Anchors);
    const libraries = self.document(Libraries);
    const books = self.document(Books);
    const protections = self.document(Protections);
    const reminders = self.document(Reminders);
    const languages = self.document(Languages);
    // Translate outside Chord transactions. The committing transaction always checks
    // the current mode, revision where applicable, and both sides of Memory Defense.
    async function prepare(person: string, texts: string[], ctx: Context, force = false, app = false): Promise<Translations> {
      if (!texts.length || (!app && !(await libraries.get(person, ctx))?.graph.enabled) ||
          (!force && !(await languages.get(person, ctx))?.english)) return new Map();
      const policy = (await protections.get(person, ctx) ?? defaults()).policy;
      const clean = texts.flatMap(text => {
        const d = screen(text, policy);
        return d.action === "block" ? [] : [d.text];
      });
      return translateNotes(clean, policy, ctx.abortSignal);
    }
    const writes = (input: Change | Command) =>
      (input.action === "add" || input.action === "edit") && input.text ? [input.text] : [];
    const runtime = self.registry(ServerRuntime);
    let wake = () => {};
    const analyzing = new Map<string, AbortController>();
    const running = new Map<string, AbortController>();

    async function run(person: string, ctx: Context) {
      const job = await self.tx(async tx => {
        const book = await tx.draft(books, person);
        const item = take(book, Date.now());
        if (!item) return;
        // Never keep a transaction draft across the model call.
        return JSON.parse(JSON.stringify(item)) as typeof item;
      }, ctx);
      if (!job) return;
      const { batch, useModel, epoch } = job;
      const { session, author, conversation, model, turns } = batch;
      const stop = new AbortController();
      running.set(person, stop);
      const signal = AbortSignal.any([stop.signal, AbortSignal.timeout(40_000), ...(ctx.abortSignal ? [ctx.abortSignal] : [])]);
      const call = withAbortSignal(signal, ctx);
      let result: Review | null = null;
      try {
        const { host } = runtime.value;
        const principal = { kind: "person", ...author } as const;
        result = await host.root(async scope => {
          const access = await scope.get(SessionAccess, { session, callerKey: callerKey(principal) });
          const choice = await scope.get(ConversationChoice, { session, conversation });
          const allowed = () => {
            const ticks = access.answer.value?.ticks;
            const target = choice.model.value;
            return !signal.aborted && ticks?.includes("read") && ticks.includes("send") &&
              target?.provider === model.provider && target.model === model.model;
          };
          const current = await books.get(person, call);
          if (!allowed() || !current?.on || current.epoch !== epoch || author.person !== person) return null;
          const cancel = () => stop.abort();
          void until(access.answer, () => !allowed(), scope).then(cancel, cancel);
          void until(choice.model, () => !allowed(), scope).then(cancel, cancel);
          const review = await host.root(async root => {
            const worker = await root.get(Reflection, { session });
            return allowed() ? worker.review({ author, conversation, model, turns, useModel }, root) : null;
          }, call);
          return allowed() ? review : null;
        }, call, { principal });
      } catch { /* Unavailable session, cancellation or deadline. Do not retry a possibly paid call. */ }
      finally { stop.abort(); running.delete(person); }
      if (ctx.abortSignal?.aborted || !(await books.get(person, ctx))?.on) return;
      const prepared = await prepare(person, result?.findings.map(f => f.text) ?? [], ctx);
      await self.tx(async tx => {
        const book = await tx.draft(books, person);
        if (!book.on || book.epoch !== epoch) return;
        const library = await tx.draft(libraries, person);
        if (!library.graph.enabled) return;
        if (result?.busy) {
          // No inference began. Defer until quiet, without displacing newer turns.
          if (useModel) book.attempts.pop();
          book.activeUntil = 0;
          const newer = book.batches.find(x => x.session === session);
          if (!newer && book.batches.length < 8) book.batches.push({ ...batch, due: Date.now() + 60_000 });
          return;
        }
        const defense = await tx.draft(protections, person);
        const atlas = await tx.draft(atlases, person);
        if (result?.usage) {
          atlas.inputTokens += result.usage.input;
          atlas.outputTokens += result.usage.output;
          atlas.costMicros += result.usage.costMicros;
          atlas.metered++;
        }
        const { english } = await tx.draft(languages, person);
        let incomplete = false;
        const checked = result && { ...result, findings: result.findings.filter(f => {
          if (!turns.some(t => t.id === f.turn) || atlas.archived.some(n => equivalent(n.text, f.text))) return false;
          const decision = screen(f.text, defense.policy);
          // Dreaming needs literal evidence. Never promote or re-send a redacted fragment.
          if (decision.action !== "allow") audit(defense, "dream", { ...decision, action: "block" }, Date.now());
          return decision.action === "allow";
        }).flatMap(f => {
          if (!english) return [f];
          const text = prepared.get(f.text);
          if (!text || !validEnglish(text, defense.policy)) { incomplete = true; return []; }
          return !atlas.archived.some(n => equivalent(n.text, text))
            ? [{ ...f, text }] : [];
        }) };
        library.graph = consolidate(library.graph, book, checked, Date.now(), (id, entries) => {
          let fresh = 0;
          for (const entry of entries) {
            const key = session + "/" + entry;
            if (atlas.confirmations.some(e => e.id === id && e.key === key)) continue;
            fresh++;
            atlas.confirmations.push({ id, key, at: turns.find(t => t.id === entry)!.at });
          }
          if (atlas.confirmations.length > 4096) atlas.confirmations = atlas.confirmations.slice(-4096);
          return fresh;
        }, incomplete);
        atlas.last = Date.now();
        catalog.clear(person);
      }, ctx);
    }

    // One cancellable alarm for the whole server. Rebuild deadlines from references on restart.
    self.onLive(async ctx => {
      // A claim from a previous server lifetime is terminal, never a new attempt.
      for await (const key of books.keys(ctx)) {
        if ((await books.get(key, ctx))?.activeUntil) {
          await books.change(key, b => { b.activeUntil = 0; b.outcome = "skipped"; }, ctx);
        }
      }
      while (!ctx.abortSignal?.aborted) {
        const wait = withCancel(ctx);
        wake = () => wait.cancel();
        let due = Infinity, person: string | undefined;
        for await (const key of books.keys(ctx)) {
          const book = await books.get(key, ctx);
          if (!book?.on) continue;
          for (const batch of book.batches) {
            const at = Math.max(batch.due, book.activeUntil);
            if (at < due) { due = at; person = key; }
          }
        }
        if (person && due <= Date.now()) {
          wait.cancel();
          await run(person, ctx);
        } else {
          try { await sleep(Math.min(DAY, Math.max(0, due - Date.now())), wait.context); }
          catch (error) { if (!wait.context.abortSignal?.aborted) throw error; }
          finally { wait.cancel(); }
        }
      }
    });
    function notify(person: string, action: string) {
      if (["pause", "forget", "edit", "defense_set", "retire", "supersede", "purge"].includes(action)) analyzing.get(person)?.abort();
      if (["edit", "forget", "pause", "defense_set"].includes(action) || Object.hasOwn(mutations, action)) catalog.clear(person);
      if (["dream_off", "pause", "forget", "edit", "retire", "supersede", "purge"].includes(action)) running.get(person)?.abort();
      if (action.startsWith("dream_") || action === "pause") wake();
    }
    return {
      atlases, libraries, books, protections, reminders, anchors,
      anchorNote: ({ person, id, revision }, ctx) => self.tx(async tx => {
        const { graph } = await tx.draft(libraries, person);
        if (revision !== graph.revision) return false;
        if (id !== null) {
          const note = graph.nodes.find(n => n.id === id && n.status === "approved");
          const defense = await tx.draft(protections, person);
          if (!note || screen(note.text, defense.policy).action !== "allow") return false;
        }
        const anchor = await tx.draft(anchors, person);
        if (anchor.id !== id) { anchor.id = id; graph.revision++; }
        return true;
      }, ctx),
      sweep: async ({ author, session: origin, revision, deep }, ctx) => {
        const { person } = author;
        const principal = { kind: "person", ...author } as const;
        const stale = { ok: false, message: "Memory or access changed. No historical drafts saved." };
        const before = Date.now();
        const current = await libraries.get(person, ctx);
        if (!current?.graph.enabled || current.graph.revision !== revision) return stale;
        const after = barrier(current.graph, await books.get(person, ctx) ?? emptyBook(), current.since);
        const policy = (await protections.get(person, ctx) ?? defaults()).policy;
        const { host } = runtime.value;
        return host.root(async scope => {
          const places = await scope.get(RolePlaces, {
            under: PI_WORKSPACE, kind: SessionWorkspace.name, containers: false, makes: "", activity: false,
          });
          const followed = await places.list.watch(scope);
          const sessions = followed.value.rows.map(row => sessionOf(row.workspace));
          await followed.stop();
          const access = (session: SessionId) => scope.get(SessionAccess, { session, callerKey: callerKey(principal) });
          const caller = await access(origin);
          const valid = () => caller.state.value.kind === "live" && caller.answer.value?.ticks.includes("read") &&
            caller.answer.value.ticks.includes("send");
          const rows: { result: Harvest; readable: () => boolean; ref: typeof caller }[] = [];
          // Hold access (not workers) through commit. Release each worker before opening the next one.
          for (const session of sessions) {
            scope.abortSignal?.throwIfAborted();
            if (!valid() || (await libraries.get(person, scope))?.graph.revision !== revision) return stale;
            try {
              const ref = await access(session);
              const readable = () => ref.state.value.kind === "live" && !!ref.answer.value?.ticks.includes("read");
              if (!readable()) continue;
              const call = withAbortSignal(AbortSignal.any([AbortSignal.timeout(45_000),
                ...(scope.abortSignal ? [scope.abortSignal] : [])]), scope);
              const result = await host.root(async root => {
                const worker = await root.get(Historical, { session });
                return readable() && valid() ? worker.scan({ person, after, before, policy, deep: !!deep }, root) : null;
              }, call);
              if (result && readable()) rows.push({ result, readable, ref });
            } catch { scope.abortSignal?.throwIfAborted(); } // Missing workers count as skipped; no transcript logs.
          }
          let proposals: string[] | null = null, reviewed = 0;
          let deepDetails: string[] = [];
          let response: DeepResult | null = null;
          const allReadable = () => valid() && rows.every(r => r.readable());
          if (deep) {
            if (!allReadable() || analyzing.has(person)) return stale;
            const selected = sample(rows.map(row => row.result), policy);
            reviewed = selected.length;
            if (reviewed < 2) return { ok: false, message: "Too few screened messages for comparison. No model call." };
            const stop = new AbortController();
            analyzing.set(person, stop);
            try {
              const signal = AbortSignal.any([stop.signal, AbortSignal.timeout(70000),
                ...(scope.abortSignal ? [scope.abortSignal] : [])]);
              const call = withAbortSignal(signal, scope);
              const cancel = () => stop.abort();
              void until(caller.answer, () => !valid(), call).then(cancel, cancel);
              for (const row of rows) void until(row.ref.answer, () => !row.readable(), call).then(cancel, cancel);
              response = await host.root(async root => {
                const worker = await root.get(Analysis, { session: origin });
                const latest = await libraries.get(person, call);
                if (signal.aborted || !allReadable() || !latest?.graph.enabled || latest.graph.revision !== revision) return null;
                return worker.analyze({ deep, rows: selected }, root);
              }, call);
              if (!response || signal.aborted || !allReadable()) return { ok: false, message: "Model analysis unavailable. No drafts. Do not retry." };
              proposals = grounded(response.json, selected, policy);
              if (proposals) deepDetails = selected.flatMap(text => detailCandidates(text, policy));
            } catch { return { ok: false, message: "Model analysis interrupted. No drafts. Do not retry." }; }
            finally { stop.abort(); analyzing.delete(person); }
          }
          const usage = response?.usage;
          const ready = rows.filter(r => r.readable());
          const scans = ready.map(r => r.result);
          const topics = [...current.graph.nodes.map(n => n.text), ...(proposals ?? [])];
          const details = matchDetails(topics, deep ? deepDetails : scans.flatMap(s => s.details ?? []));
          const batch: Harvest[] = proposals ? [{ inputs: reviewed, candidates: proposals, omitted: 0 }] : [...scans];
          batch.push({ inputs: 0, candidates: details, omitted: 0 });
          const prepared = await prepare(person, batch.flatMap(b => b.candidates), scope);
          return self.tx<Result>(async tx => {
            const store = await tx.draft(libraries, person);
            const atlas = await tx.draft(atlases, person);
            const defense = await tx.draft(protections, person);
            const book = await tx.draft(books, person);
            if (!valid() || !store.graph.enabled || store.graph.revision !== revision ||
                barrier(store.graph, book, store.since) !== after) return stale;
            if ((deep && !allReadable()) || !ready.every(r => r.readable())) return stale;
            if (usage) {
              atlas.inputTokens += usage.input;
              atlas.outputTokens += usage.output;
              atlas.costMicros += usage.costMicros;
              atlas.metered++;
            }
            if (deep && !proposals) return { ok: false, message: "Invalid model response. No drafts. Do not retry." };
            const { english } = await tx.draft(languages, person);
            const stored = !english ? batch : batch.map(b => {
              const candidates = b.candidates.flatMap(original => {
                const text = prepared.get(original);
                return text && validEnglish(original, defense.policy) && validEnglish(text, defense.policy) ? [text] : [];
              });
              return { ...b, candidates, omitted: b.omitted + b.candidates.length - candidates.length };
            });
            const { graph, added, duplicates, omitted } = importDrafts(store.graph, atlas, defense.policy, stored, Date.now(), deep ? 12 : 100);
            if (added) {
              store.graph = graph;
              if (book.notes.length) conflicts(graph, book);
              catalog.clear(person);
            }
            const inputs = scans.reduce((n, scan) => n + scan.inputs, 0);
            return { ok: scans.length > 0, revision: graph.revision, total: graph.nodes.length,
              pending: graph.nodes.filter(n => n.status === "pending").length,
              message: `Main chats scanned: ${scans.length}/${sessions.length} live sessions. Eligible own text inputs: ${inputs}. New drafts: ${added}. Duplicates: ${duplicates}. Other candidates omitted: ${omitted}.` +
                (deep ? ` One AI request: ${reviewed} distinct filtered messages; ${proposals!.length} grounded patterns.` : "") +
                (details.length ? ` Matched context candidates: ${details.length}.` : "") +
                (after ? " A privacy cutoff excluded older messages." : "") };
          }, scope);
        }, ctx, { principal });
      },
      completed: async (input, ctx) => {
        const person = input.author.person;
        if (!(await books.get(person, ctx))?.on) return null;
        await self.tx(async tx => {
          const library = await tx.draft(libraries, person);
          if (!library.graph.enabled || !library.receipts.some(row => row.key === input.session + "/" + input.turn.id)) return;
          const book = await tx.draft(books, person);
          enqueue(book, input, Date.now());
        }, ctx);
        wake();
        return null;
      },
      remove: async ({ person }, ctx) => {
        await anchors.retire(person, ctx);
        await languages.retire(person, ctx);
        analyzing.get(person)?.abort();
        running.get(person)?.abort();
        catalog.clear(person);
        await atlases.retire(person, ctx);
        await reminders.retire(person, ctx);
        await protections.retire(person, ctx);
        await books.retire(person, ctx);
        await libraries.retire(person, ctx);
        return null;
      },
      suggest: ({ person, session, cue }, ctx) => self.tx(async tx => {
        const store = await tx.draft(libraries, person);
        if (!store.graph.enabled || !store.receipts.some(row => row.key === session + "/" + cue.last)) return null;
        const recalled = new Set(store.receipts.filter(row => row.key.startsWith(session + "/")).flatMap(row => row.ids));
        const pinned = (await tx.draft(anchors, person)).id;
        if (pinned) recalled.add(pinned);
        const state = await tx.draft(reminders, person);
        const defense = await tx.draft(protections, person);
        const a = await tx.draft(atlases, person);
        const quote = suggest(store.graph, state, session, cue, defense.policy, recalled, Date.now());
        if (state.on) { a.checks++; if (quote) a.selected++; a.last = Date.now(); }
        return quote;
      }, ctx),
      agent: async ({ person, session, input }, ctx) => {
        const language = input.action === "english_on" || input.action === "english_off";
        const migrate = input.action === "english_on";
        if (language && (!session || input.revision === undefined ||
            Object.keys(input).some(k => k !== "action" && k !== "revision")))
          return { ok: false, message: "Confirm the language change in chat." };
        let texts = writes(input);
        if (migrate) {
          const library = await libraries.get(person, ctx);
          if (!library?.graph.enabled || library.graph.revision !== input.revision)
            return { ok: false, message: "Memory changed. Nothing translated." };
          const archive = (await atlases.get(person, ctx))?.archived ?? [];
          texts = [...library.graph.nodes, ...archive].map(n => n.text);
          texts.push("English translation is available.");
        }
        const prepared = await prepare(person, texts, ctx, migrate);
        const answer = await self.tx<Result>(async tx => {
          const store = await tx.draft(libraries, person);
          const now = Date.now();
          const defense = await tx.draft(protections, person);
          const atlas = await tx.draft(atlases, person);
          // The app may curate privately while paused. The worker always supplies a session.
          if (features.some(f => f === input.action)) {
            if (session && !store.graph.enabled) return { ok: false, message: "Learning paused." };
            const thoughts = await tx.draft(reminders, person);
            if (!Object.hasOwn(mutations, input.action)) {
              const view = explore(store.graph, atlas, defense, thoughts, input, now,
                () => catalog.get(person, store.graph, atlas, defense.policy, now, input.asOf));
              if (view.ok && input.action === "reflect") atlas.reviewed++;
              return JSON.parse(JSON.stringify(view)) as Result;
            }
            const result = curate(store.graph, atlas, defense, input, now, !session);
            if (result.ok && ["retire", "supersede", "purge", "restore"].includes(input.action)) {
              const book = await tx.draft(books, person);
              reset(book, now, book.on, input.id);
              conflicts(store.graph, book);
              thoughts.items = thoughts.items.filter(i => i.id !== input.id);
              const anchor = await tx.draft(anchors, person);
              if (anchor.id === input.id) anchor.id = null;
              for (const row of store.receipts) row.ids = row.ids.filter(id => id !== input.id);
            }
            return result;
          }
          if (!store.graph.enabled && !["status", "enable", "pause"].includes(input.action))
            return { ok: false, message: "Auto-Learn is off. No agent access to notes." };
          const mode = await tx.draft(languages, person);
          if (language) {
            if (!store.graph.enabled || store.graph.revision !== input.revision || mode.english === migrate)
              return { ok: false, message: "Storage setting or memory changed. No changes made." };
            if (migrate) {
              if (!prepared.has("English translation is available.") || !migrateEnglish(store.graph, atlas, defense, prepared))
                return { ok: false, message: "Translation unavailable, unsafe, too long or conflicting. No changes made." };
              conflicts(store.graph, await tx.draft(books, person));
            } else store.graph.revision++;
            mode.english = migrate;
            return { ok: true, english: migrate, revision: store.graph.revision, total: store.graph.nodes.length,
              message: migrate ? "Memory notes translated and English storage enabled." : "Automatic translation stopped." };
          }
          const screenedInput = screened(store.graph, defense, input, "agent", now);
          if (!screenedInput) return { ok: false, message: "Memory Defense blocked this write. Do not retry the same content." };
          const safe = inLanguage(screenedInput, mode.english, prepared, defense);
          if (!safe) return { ok: false, message: "Could not safely store an English note. No change." };
          const { result, snapshot } = command(store.graph, safe, now);
          if (!result.ok) return result;
          const thoughts = await tx.draft(reminders, person);
          if (input.action === "thoughts_on" || input.action === "thoughts_off") {
            const on = input.action === "thoughts_on";
            if (thoughts.on !== on) {
              thoughts.on = on;
              thoughts.since = now;
              thoughts.items = [];
              result.revision = ++store.graph.revision;
            }
          }
          if (input.action === "verdict") {
            const row = thoughts.items.find(item => item.session === session && item.id === input.id);
            if (!thoughts.on || !row || row.verdict) return { ok: false, message: "No open reminder for that note in this session." };
            row.verdict = input.verdict!;
            result.message = "Verdict recorded for this session. No note changed.";
          }
          if (input.action.startsWith("thoughts") || input.action === "status") {
            result.thoughts = { on: thoughts.on, since: thoughts.since,
              items: input.action === "thoughts" ? thoughts.items.filter(i => i.session === session).map(i => ({ ...i })) : [] };
          }
          if (input.action === "status") result.english = mode.english;
          if (screenedInput.text !== input.text) result.message += " Sensitive values were redacted.";
          if (input.action === "defense" || input.action === "defense_set") {
            if (input.action === "defense_set") {
              if (!input.policy || !validPolicy(input.policy)) return { ok: false, message: "Invalid policy." };
              defense.policy = input.policy;
              store.graph.revision++;
              result.revision = store.graph.revision;
            }
            // Chord draft proxies cannot escape a settled transaction.
            result.protection = JSON.parse(JSON.stringify(defense)) as Defense;
            return result;
          }
          const book = await tx.draft(books, person);
          if (input.action === "dream_on" || input.action === "dream_off" || input.action === "dream_now") {
            if (!control(store.graph, book, input.action, now)) return { ok: false, message: "Dreaming off or no turns queued." };
            result.message = input.action === "dream_now" ? "Queued for immediate review." : book.on ? "Dreaming on." : "Dreaming off.";
            result.revision = store.graph.revision;
          } else if (snapshot.revision !== store.graph.revision) {
            scrubThoughts(thoughts, input);
            replace(atlas, store, book, snapshot, input, now, await tx.draft(anchors, person));
          }
          if (input.action === "status" || input.action.startsWith("dream_") || (result.notes && input.event === undefined)) {
            const state = report(book, now);
            result.dreaming = { ...state, notes: state.notes.filter(n => result.notes?.some(x => x.id === n.id)) };
          }
          // Legacy reads contain note, event and edge proxies, including nested arrays.
          return JSON.parse(JSON.stringify(result)) as Result;
        }, ctx);
        if (answer.ok && language) catalog.clear(person);
        if (answer.ok) notify(person, input.action);
        return answer;
      },
      change: async ({ person, input }, ctx) => {
        const prepared = await prepare(person, writes(input), ctx, false, true);
        const ok = await self.tx(async tx => {
          const store = await tx.draft(libraries, person);
          const now = Date.now();
          const defense = await tx.draft(protections, person);
          const screenedInput = screened(store.graph, defense, input, "app", now);
          const safe = screenedInput && inLanguage(screenedInput, (await tx.draft(languages, person)).english, prepared, defense);
          if (!safe) return false;
          const next = change(store.graph, safe, now);
          if (!next) return false;
          scrubThoughts(await tx.draft(reminders, person), input);
          replace(await tx.draft(atlases, person), store, await tx.draft(books, person), next, input, now, await tx.draft(anchors, person));
          return true;
        }, ctx);
        if (ok) notify(person, input.action);
        return ok;
      },
      process: async ({ person, key, at, text }, ctx) => {
        const line = text.trimStart(), prefix = marker.exec(line)?.[0];
        const current = prefix && await libraries.get(person, ctx);
        const prepared = current && at >= current.since && !current.receipts.some(row => row.key === key)
          ? await prepare(person, [line.slice(prefix!.length)], ctx) : new Map<string, string>();
        return self.tx(async tx => {
          const library = await tx.draft(libraries, person);
          if (library.graph.enabled && !library.receipts.some(row => row.key === key)) {
            // Even a question that can't become a memory breaks the quiet interval.
            const book = await tx.draft(books, person);
            const batch = book.batches.find(x => key.startsWith(x.session + "/"));
            if (batch && batch.due > Date.now()) batch.due = Date.now() + IDLE;
          }
          return processTurn(catalog, person, await tx.draft(atlases, person), library, await tx.draft(protections, person), await tx.draft(reminders, person), (await tx.draft(anchors, person)).id, key, text, at,
            !!prefix && (await tx.draft(languages, person)).english, prepared);
        }, ctx);
      },
    };
  });

  contribute(host, learn.id("cleanup"), self => {
    const store = self.get(Store, {});
    self.contribute(PersonsRemoved, async (persons, ctx) => {
      for (const person of persons) await store.remove({ person }, ctx);
    });
  });
  host.serve(Brain, (_params, _principal, { person }, self) => {
    const store = self.get(Store, {});
    const mine = store.libraries.at(person);
    return {
      anchor: () => store.anchors.at(person),
      anchorNote: (input, ctx) => store.anchorNote({ ...input, person }, ctx),
      explore: (input, ctx) => features.some(f => f === input.action)
        ? store.agent({ person, input }, ctx) : Promise.resolve({ ok: false, message: "Unsupported atlas action." }),
      thoughts: () => store.reminders.at(person),
      think: async ({ on, revision }, ctx) => (await store.agent({ person, input: { revision, action: on ? "thoughts_on" : "thoughts_off" } }, ctx)).ok,
      protection: () => store.protections.at(person),
      configure: async (input, ctx) => (await store.agent({ person, input: { action: "defense_set", ...input } }, ctx)).ok,
      dreaming: () => self.derive([store.books.at(person)], ([value]) => report(value, Date.now())),
      dream: async (input, ctx) => (await store.agent({ person, input }, ctx)).ok,
      snapshot: () => self.derive([mine], ([value]) => value.graph),
      change: (input, ctx) => store.change({ person, input }, ctx),
    };
  }, {
    admit: (_params, principal) => constant(principal.kind === "person"
      ? allow({ person: principal.person, granted: ["review"] }) : deny("Auto-Learn is personal")),
  });

  host.serve(Turn, ({ session }, _worker, _admitted, self) => {
    const runtime = self.registry(ServerRuntime);
    const store = self.get(Store, {});
    // The worker gets the author only from the committed input, never a tool argument.
    async function asAuthor<T>(author: PresentPerson, ctx: Context, refused: T, perform: (ctx: Context) => Promise<T>) {
      const principal = { kind: "person", ...author } as const;
      return runtime.value.host.root(async root => {
        const access = await root.get(SessionAccess, { session, callerKey: callerKey(principal) });
        const allowed = () => {
          const ticks = access.answer.value?.ticks;
          return ticks?.includes("read") && ticks.includes("send");
        };
        if (!allowed()) return refused;
        const answer = await perform(root);
        return allowed() ? answer : refused;
      }, ctx, { principal });
    }
    return {
      suggest: ({ author, cue }, ctx) => asAuthor<Quote | null>(author, ctx, null,
        root => store.suggest({ person: author.person, session, cue }, root)),
      deep: ({ author, deep, revision }, ctx) =>
        asAuthor<Result>(author, ctx, { ok: false, message: "No access to this session." },
          root => store.sweep({ author, session, revision, deep }, root)),
      agent: ({ author, command: input }, ctx) =>
        asAuthor<Result>(author, ctx, { ok: false, message: "No access to this session." },
          root => input.action === "sweep" && input.revision !== undefined
            ? store.sweep({ author, session, revision: input.revision }, root)
            : store.agent({ person: author.person, session, input }, root)),
      completed: (input, ctx) => asAuthor(input.author, ctx, null, root => store.completed({ session, ...input }, root)),
      eligible: async ({ person, at }, ctx) => {
        const value = await store.libraries.get(person, ctx);
        return !!value?.graph.enabled && at >= value.since;
      },
      process: ({ author, text, turn, at }, ctx) =>
        asAuthor<Recall>(author, ctx, skipped, root =>
          store.process({ person: author.person, key: session + "/" + turn, at, text }, root)),
    };
  }, {
    admit: ({ session }, principal) => constant(principal.kind === "worker" && principal.session === session
      ? allow({}) : deny("Only the session's own worker can report inputs")),
  });
});
