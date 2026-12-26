import {
  allow, arr, bool, constant, contribute, defineFacet, deny, int, keyed, method,
  obj, type Context, PersonId, SessionId, type Static, str, sleep, until, withAbortSignal, withCancel,
} from "@earendil-works/pi-roam/v1";
import { PersonsRemoved, ServerRuntime, SessionAccess, callerKey } from "@earendil-works/pi-roam/v1/server";
import { deterministic } from "../../pi/auto-learn/src/security.mjs";
import { ConversationChoice, PresentPerson } from "@earendil-works/pi-roam/v1/sessions";
import { command } from "./commands.ts";
import { ConversationKey, ModelChoice } from "@earendil-works/pi-roam/v1/harness";
import { Book, conflicts, consolidate, control, DAY, emptyBook, enqueue, IDLE, report, reset, take } from "./dream.ts";
import { Brain, Change, Command, DreamTurn, Recall, Reflection, type Review, Result, Snapshot, Turn } from "./contract.ts";
import { change, initial, processInput } from "./engine.ts";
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
const Store = learn.local("store", {
  version: 2, params: {}, members: {
    libraries: keyed(Library), books: keyed(Book),
    completed: method(obj({ session: SessionId, author: PresentPerson, conversation: ConversationKey, model: ModelChoice, turn: DreamTurn })),
    remove: method(obj({ person: PersonId })),
    agent: method(obj({ person: PersonId, input: Command }), Result),
    change: method(obj({ person: PersonId, input: Change }), bool()),
    process: method(obj({ person: PersonId, key: str(), at: int(), text: str() }), Recall),
  },
});

const skipped: Recall = { facts: [], drafted: false };

// Never cache question or answer text. Resolve an already counted hit against
// the current library on retries and later tool rounds, respecting edits.
function processTurn(store: Library, key: string, text: string, at: number): Recall {
  if (!store.graph.enabled || at < store.since) return skipped;
  const seen = store.receipts.find(row => row.key === key);
  if (seen) {
    const facts = seen.ids.flatMap(id => {
      const node = store.graph.nodes.find(n => n.id === id && n.status === "approved");
      return node ? [node.text] : [];
    });
    return { facts, drafted: seen.drafted };
  }
  const result = processInput(store.graph, text, Date.now());
  const drafted = result.snapshot.nodes.length > store.graph.nodes.length;
  store.graph = result.snapshot;
  const ids = result.facts.map(text => store.graph.nodes.find(n => n.text === text)!.id);
  store.receipts = [...store.receipts.slice(-127), { key, ids, drafted }];
  return { facts: result.facts, drafted };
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
        const checked = result && { ...result, findings: result.findings.filter(f => turns.some(t => t.id === f.turn)) };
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
      libraries, books,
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
        await books.retire(person, ctx);
        await libraries.retire(person, ctx);
        return null;
      },
      agent: async ({ person, input }, ctx) => {
        const answer = await self.tx<Result>(async tx => {
          if (input.text && deterministic(input.text).status !== "clean")
            return { ok: false, message: "Note rejected by the content screen." };
          const store = await tx.draft(libraries, person);
          const now = Date.now();
          const { result, snapshot } = command(store.graph, input, now);
          if (!result.ok) return result;
          const book = await tx.draft(books, person);
          if (input.action === "dream_on" || input.action === "dream_off" || input.action === "dream_now") {
            if (!control(store.graph, book, input.action, now)) return { ok: false, message: "Dreaming off or no turns queued." };
            result.message = input.action === "dream_now" ? "Queued for immediate review." : book.on ? "Dreaming on." : "Dreaming off.";
            result.revision = store.graph.revision;
          } else if (snapshot.revision !== store.graph.revision) replace(store, book, snapshot, input, now);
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
          if (input.text && deterministic(input.text).status !== "clean") return false;
          const store = await tx.draft(libraries, person);
          const now = Date.now();
          const next = change(store.graph, input, now);
          if (!next) return false;
          replace(store, await tx.draft(books, person), next, input, now);
          return true;
        }, ctx);
        if (ok) notify(person, input.action);
        return ok;
      },
      process: ({ person, key, at, text }, ctx) => self.tx(async tx => {
        if (deterministic(text).status !== "clean") return skipped;
        const library = await tx.draft(libraries, person);
        if (library.graph.enabled && !library.receipts.some(row => row.key === key)) {
          // Even a question that can't become a memory breaks the quiet interval.
          const book = await tx.draft(books, person);
          const batch = book.batches.find(x => key.startsWith(x.session + "/"));
          if (batch && batch.due > Date.now()) batch.due = Date.now() + IDLE;
        }
        return processTurn(library, key, text, at);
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
      agent: ({ author, command: input }, ctx) =>
        asAuthor<Result>(author, ctx, { ok: false, message: "No access to this session." },
          root => store.agent({ person: author.person, input }, root)),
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
