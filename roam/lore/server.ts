import {
  allow,
  bool,
  constant,
  contribute,
  defineFacet,
  deny,
  keyed,
  Locate,
  method,
  NOT_ASKED,
  obj,
  opt,
  PersonId,
  str,
  type Static,
} from "@earendil-works/pi-roam/v1";
import {
  callerKey,
  OwnerAccess,
  PersonsRemoved,
  ServerRuntime,
  SessionAccess,
} from "@earendil-works/pi-roam/v1/server";
import { Choice, Command, Focus, Library, Outcome, Personal, PromptResult, Result, Turn } from "./contract.ts";
import { Legacy, serveLegacy } from "./legacy.ts";
import { agent, change, eligible, empty } from "./library.ts";
import { installed, LocalEncoder } from "./encoder.ts";
import { SemanticIndex } from "./semantic.ts";
import { RecallIndex } from "./recall.ts";
import { learn } from "./plugin.ts";

const Books = learn.document("books", {
  schema: Library,
  version: 2,
  // V2 only adds optional fields. Preserve names, choices, drafts and versions.
  migrate: (old, from) => {
    if (from !== 1) throw new Error("Unsupported Lore document version");
    return old as Library;
  },
  keyed: true,
  persist: true,
  checkpointWhen: () => true,
  initial: empty,
});
const Store = learn.local("store", {
  version: 4,
  params: {},
  members: {
    books: keyed(Library),
    remove: method(obj({ person: PersonId })),
    review: method(obj({ person: PersonId, owner: bool(), choice: Choice }), Outcome),
    command: method(
      obj({
        person: PersonId,
        owner: bool(),
        scope: str(),
        workspace: str(),
        input: Command,
        focus: opt(Focus),
        query: opt(str({ max: 512 })),
        known: opt(str()),
        project: bool(),
      }),
      PromptResult,
    ),
  },
});
const denied: Static<typeof Result> = { status: "denied" };

// Only revision zero has no personal choice yet. Resolve the default using the
// server's owner flag, never a tool argument. Reading the index makes no writes.
function effective(book: Library, owner: boolean): Library {
  return owner && book.revision === 0 ? { ...book, mode: "auto" } : book;
}

function edit<T>(book: Library, owner: boolean, update: (draft: Library) => T): T {
  const initialMode = book.mode;
  if (book.revision === 0) book.mode = effective(book, owner).mode;
  const result = update(book);
  if (book.revision === 0) book.mode = initialMode;
  return result;
}

export default defineFacet((host) => {
  serveLegacy(host);
  host.serve(Store, (_params, self) => {
    const books = self.document(Books);
    const prior = self.get(Legacy, {});
    // Bound retention across users; never share token maps or prompt data.
    const encoder = self.open(
      async () => new LocalEncoder(),
      (e) => e.close(),
    );
    const indexes = new Map<string, { lexical: RecallIndex; semantic: SemanticIndex }>();
    function index(person: string) {
      const cached = indexes.get(person) ?? { lexical: new RecallIndex(), semantic: new SemanticIndex() };
      indexes.delete(person);
      if (indexes.size >= 8) indexes.delete(indexes.keys().next().value!);
      indexes.set(person, cached);
      return cached;
    }
    return {
      books,
      async remove({ person }, ctx) {
        await books.retire(person, ctx);
        indexes.delete(person);
        return null;
      },
      async review({ person, owner, choice }, ctx) {
        const notes = choice.action === "import" ? (await prior.libraries.get(person, ctx))?.graph.nodes : undefined;
        const result = await self.tx(
          async (tx) => edit(await tx.draft(books, person), owner, (book) => change(book, choice, Date.now(), notes)),
          ctx,
        );
        if (choice.action === "forget" || choice.action === "undo" || choice.action === "mode") indexes.delete(person);
        return result;
      },
      async command({ person, owner, scope, workspace, input, focus, query, known, project }, ctx) {
        const place = { scope, workspace, project };
        if (input.action !== "save" && input.action !== "merge") {
          // get() has no row yet before the very first write or app visit.
          const book = (await books.get(person, ctx)) ?? empty();
          // An explicit list has no focus field. Prompt requests always supply
          // one (including []); return only their bounded head over Chord.
          const current = effective(book, owner);
          const cache = current.mode !== "off" && input.action === "list" && focus ? index(person) : undefined;
          if (cache && current.active.length && focus?.length && query && installed()) {
            const similarity = await cache.semantic
              .search(current, scope, project, query, encoder.value.encode, ctx.abortSignal)
              .catch(() => undefined);
            // Forget, Off, removal or a revision change during inference must
            // never return a result from the old book.
            if ((await books.get(person, ctx))?.revision !== current.revision || indexes.get(person) !== cache)
              return denied;
            return {
              status: "ok" as const,
              ...cache.lexical.prompt(current, scope, project, focus, known, similarity),
            };
          }
          return agent(current, place, input, Date.now(), focus, cache?.lexical, known);
        }
        return self.tx(
          async (tx) => edit(await tx.draft(books, person), owner, (draft) => agent(draft, place, input, Date.now())),
          ctx,
        );
      },
    };
  });
  contribute(host, learn.id("cleanup"), (self) => {
    const store = self.get(Store, {});
    self.contribute(PersonsRemoved, async (persons, ctx) => {
      for (const person of persons) await store.remove({ person }, ctx);
    });
  });
  host.serve(
    Personal,
    (_params, principal, { person }, self) => {
      const store = self.get(Store, {});
      const legacy = self.get(Legacy, {});
      const { owner } = self.get(OwnerAccess, { callerKey: callerKey(principal) });
      return {
        library: () => self.derive([store.books.at(person), owner], ([book, isOwner]) => effective(book, isOwner)),
        legacy: () =>
          self.derive(
            [legacy.libraries.at(person), store.books.at(person)],
            ([value, book]) => eligible(value.graph.nodes, book).length,
          ),
        change: (choice, ctx) => store.review({ person, owner: owner.value, choice }, ctx),
      };
    },
    {
      admit: (_params, p) =>
        constant(p.kind === "person" ? allow({ person: p.person, granted: ["review"] }) : deny("person")),
    },
  );

  host.serve(
    Turn,
    ({ session }, _worker, _admitted, self) => {
      const runtime = self.registry(ServerRuntime);
      const store = self.get(Store, {});
      return {
        semantic: constant(installed()),
        async apply({ author, input, focus, query, known, project }, ctx) {
          const { person } = author;
          const principal = { kind: "person", ...author } as const;
          return runtime.value.host.root(
            async (root) => {
              const key = callerKey(principal);
              const { owner } = await root.get(OwnerAccess, { callerKey: key });
              const access = await root.get(SessionAccess, { session, callerKey: key });
              const place = await root.get(Locate, { ...NOT_ASKED, workspace: session });
              const parent = () => {
                const ticks = access.answer.value?.ticks;
                const current = place.located.value;
                if (!ticks?.includes("read") || !ticks.includes("send") || current.kind !== "ready") return;
                return current.path.at(-2);
              };
              const here = parent();
              if (!here?.present) return denied;
              const value = await store.command(
                {
                  person,
                  owner: owner.value,
                  input,
                  project,
                  ...(known ? { known } : {}),
                  ...(focus ? { focus } : {}),
                  ...(query ? { query } : {}),
                  scope: `place:${here.workspace}`,
                  workspace: here.name,
                },
                root,
              );
              return parent()?.workspace === here.workspace ? value : denied;
            },
            ctx,
            { principal },
          );
        },
      };
    },
    {
      untraced: true,
      admit: ({ session }, p) => constant(p.kind === "worker" && p.session === session ? allow({}) : deny("worker")),
    },
  );
});
