import {
  allow, arr, bool, constant, contribute, defineFacet, deny, int, keyed, method,
  obj, nul, union, opt, type Context, PersonId, SessionId, type Static, str, sleep, until, withAbortSignal, withCancel,
} from "@earendil-works/pi-roam/v1";
import { PersonsRemoved, ServerRuntime, SessionAccess, callerKey } from "@earendil-works/pi-roam/v1/server";
import { audit, defaults, screen, validPolicy } from "./defense.ts";
import { ConversationChoice, PresentPerson } from "@earendil-works/pi-roam/v1/sessions";
import { command } from "./commands.ts";
import { ConversationKey, ModelChoice } from "@earendil-works/pi-roam/v1/harness";
import { Book, conflicts, consolidate, control, DAY, emptyBook, enqueue, IDLE, report, reset, take } from "./dream.ts";
import { Brain, Change, Command, Cue, Defense, DreamTurn, Quote, Thoughts, Recall, Reflection, type Review, Result, Snapshot, Turn } from "./contract.ts";
import { change, initial, marker, MAX_TEXT, processInput } from "./engine.ts";
import { silent, suggest } from "./thoughts.ts";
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
const Store = learn.local("store", {
  version: 3, params: {}, members: {
    libraries: keyed(Library), books: keyed(Book), protections: keyed(Defense), reminders: keyed(Thoughts),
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
function processTurn(store: Library, d: Defense, thoughts: Thoughts, key: string, text: string, at: number): Recall {
  if (!store.graph.enabled || at < store.since) return skipped;
  const outdated = new Set(thoughts.items.filter(row => row.verdict === "outdated" && key.startsWith(row.session + "/")).map(row => row.id));
  const allowed = (note: Snapshot["nodes"][number]) => !outdated.has(note.id) && screen(note.text, d.policy).action === "allow";
  const proactive = thoughts.on && at > thoughts.since;
  const seen = store.receipts.find(row => row.key === key);
  if (seen) {
    const facts = seen.ids.flatMap(id => {
      const node = store.graph.nodes.find(n => n.id === id && n.status === "approved");
      return node && allowed(node) ? [node.text] : [];
    });
    return { facts, drafted: seen.drafted, proactive };
  }
  const line = text.trimStart();
  const prefix = marker.exec(line)?.[0];
  const body = prefix ? line.slice(prefix.length) : text;
  const decision = screen(body, d.policy, prefix ? MAX_TEXT : 2048);
  if (prefix) audit(d, "capture", decision, Date.now());
  const safe = decision.action === "allow" || (prefix && decision.action === "redact");
  const result = safe ? processInput(store.graph, text.slice(0, text.length - body.length) + decision.text, Date.now(), allowed)
    : { snapshot: store.graph, facts: [] };
  const drafted = result.snapshot.nodes.length > store.graph.nodes.length;
  store.graph = result.snapshot;
  const ids = result.facts.map(text => store.graph.nodes.find(n => n.text === text)!.id);
  store.receipts = [...store.receipts.slice(-127), { key, ids, drafted }];
  return { facts: result.facts, drafted, proactive };
}

function scrubThoughts(thoughts: Thoughts, input: Change | Command) {
  if (input.action === "pause") Object.assign(thoughts, silent());
  if (input.action === "edit" || input.action === "forget") thoughts.items = thoughts.items.filter(i => i.id !== input.id);
}

function replace(store: Library, book: Book, next: Snapshot, input: Change | Command, now: number) {
  if (next.enabled && !store.graph.enabled) store.since = now;
  if (input.action === "edit" || input.action === "forget") {
    for (const receipt of store.receipts) receipt.ids = receipt.ids.filter(id => id !== input.id);
  }
  if (input.action === "pause" || input.action === "edit" || input.action === "forget")
    reset(book, now, next.enabled && book.on, input.id);
  if (book.notes.length && input.action !== "pause" && input.action !== "enable") conflicts(next, book);
  store.graph = next;
}

export default defineFacet(host => {
  host.serve(Store, (_params, self) => {
    const libraries = self.document(Libraries);
    const books = self.document(Books);
    const protections = self.document(Protections);
    const reminders = self.document(Reminders);
    const runtime = self.registry(ServerRuntime);
    let wake = () => {};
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
        const checked = result && { ...result, findings: result.findings.filter(f => {
          if (!turns.some(t => t.id === f.turn)) return false;
          const decision = screen(f.text, defense.policy);
          // Dreaming needs literal evidence. Never promote or re-send a redacted fragment.
          if (decision.action !== "allow") audit(defense, "dream", { ...decision, action: "block" }, Date.now());
          return decision.action === "allow";
        }) };
        library.graph = consolidate(library.graph, book, checked, Date.now());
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
      if (["dream_off", "pause", "forget", "edit"].includes(action)) running.get(person)?.abort();
      if (action.startsWith("dream_") || action === "pause") wake();
    }
    return {
      libraries, books, protections, reminders,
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
        running.get(person)?.abort();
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
        const state = await tx.draft(reminders, person);
        const defense = await tx.draft(protections, person);
        return suggest(store.graph, state, session, cue, defense.policy, recalled, Date.now());
      }, ctx),
      agent: async ({ person, session, input }, ctx) => {
        const answer = await self.tx<Result>(async tx => {
          const store = await tx.draft(libraries, person);
          const now = Date.now();
          const defense = await tx.draft(protections, person);
          if (!store.graph.enabled && !["status", "enable", "pause"].includes(input.action))
            return { ok: false, message: "Auto-Learn is off. No agent access to notes." };
          const safe = screened(store.graph, defense, input, "agent", now);
          if (!safe) return { ok: false, message: "Memory Defense blocked this write. Do not retry the same content." };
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
          if (safe.text !== input.text) result.message += " Sensitive values were redacted.";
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
            replace(store, book, snapshot, input, now);
          }
          if (input.action === "status" || input.action.startsWith("dream_") || (result.notes && input.event === undefined)) {
            const state = report(book, now);
            result.dreaming = { ...state, notes: state.notes.filter(n => result.notes?.some(x => x.id === n.id)) };
          }
          return result;
        }, ctx);
        if (answer.ok) notify(person, input.action);
        return answer;
      },
      change: async ({ person, input }, ctx) => {
        const ok = await self.tx(async tx => {
          const store = await tx.draft(libraries, person);
          const now = Date.now();
          const safe = screened(store.graph, await tx.draft(protections, person), input, "app", now);
          if (!safe) return false;
          const next = change(store.graph, safe, now);
          if (!next) return false;
          scrubThoughts(await tx.draft(reminders, person), input);
          replace(store, await tx.draft(books, person), next, input, now);
          return true;
        }, ctx);
        if (ok) notify(person, input.action);
        return ok;
      },
      process: ({ person, key, at, text }, ctx) => self.tx(async tx => {
        const library = await tx.draft(libraries, person);
        if (library.graph.enabled && !library.receipts.some(row => row.key === key)) {
          // Even a question that can't become a memory breaks the quiet interval.
          const book = await tx.draft(books, person);
          const batch = book.batches.find(x => key.startsWith(x.session + "/"));
          if (batch && batch.due > Date.now()) batch.due = Date.now() + IDLE;
        }
        return processTurn(library, await tx.draft(protections, person), await tx.draft(reminders, person), key, text, at);
      }, ctx),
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
      agent: ({ author, command: input }, ctx) =>
        asAuthor<Result>(author, ctx, { ok: false, message: "No access to this session." },
          root => store.agent({ person: author.person, session, input }, root)),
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
