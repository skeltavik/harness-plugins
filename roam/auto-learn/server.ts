import {
  allow, arr, bool, constant, contribute, defineFacet, deny, int, keyed, method,
  obj, type Context, PersonId, type Static, str,
} from "@earendil-works/pi-roam/v1";
import { PersonsRemoved, ServerRuntime, SessionAccess, callerKey } from "@earendil-works/pi-roam/v1/server";
import { deterministic } from "../../pi/auto-learn/src/security.mjs";
import type { PresentPerson } from "@earendil-works/pi-roam/v1/sessions";
import { command } from "./commands.ts";
import { Brain, Change, Command, Recall, Result, Snapshot, Turn } from "./contract.ts";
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
const Store = learn.local("store", {
  version: 1, params: {}, members: {
    libraries: keyed(Library),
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

function replace(store: Library, next: Snapshot, input: Change | Command, now: number) {
  if (next.enabled && !store.graph.enabled) store.since = now;
  if (input.action === "edit" || input.action === "forget") {
    for (const receipt of store.receipts) receipt.ids = receipt.ids.filter(id => id !== input.id);
  }
  store.graph = next;
}

export default defineFacet(host => {
  host.serve(Store, (_params, self) => {
    const libraries = self.document(Libraries);
    return {
      libraries,
      remove: async ({ person }, ctx) => {
        await libraries.retire(person, ctx);
        return null;
      },
      agent: ({ person, input }, ctx) => self.tx(async tx => {
        if (input.text && deterministic(input.text).status !== "clean")
          return { ok: false, message: "Note rejected by the content screen." };
        const store = await tx.draft(libraries, person);
        const now = Date.now();
        const { result, snapshot } = command(store.graph, input, now);
        if (result.ok && snapshot.revision !== store.graph.revision) replace(store, snapshot, input, now);
        return result;
      }, ctx),
      change: ({ person, input }, ctx) => self.tx(async tx => {
        if (input.text && deterministic(input.text).status !== "clean") return false;
        const store = await tx.draft(libraries, person);
        const now = Date.now();
        const next = change(store.graph, input, now);
        if (!next) return false;
        replace(store, next, input, now);
        return true;
      }, ctx),
      process: ({ person, key, at, text }, ctx) => self.tx(async tx => {
        if (deterministic(text).status !== "clean") return skipped;
        return processTurn(await tx.draft(libraries, person), key, text, at);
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
