import {
  allow,
  constant,
  contribute,
  defineFacet,
  deny,
  keyed,
  Locate,
  method,
  NOT_ASKED,
  obj,
  PersonId,
  str,
  type Static,
} from "@earendil-works/pi-roam/v1";
import { callerKey, PersonsRemoved, ServerRuntime, SessionAccess } from "@earendil-works/pi-roam/v1/server";
import { Choice, Command, Library, Outcome, Personal, Result, Turn } from "./contract.ts";
import { Legacy, serveLegacy } from "./legacy.ts";
import { agent, change, eligible, empty } from "./library.ts";
import { learn } from "./plugin.ts";

const Books = learn.document("books", {
  schema: Library,
  version: 1,
  keyed: true,
  persist: true,
  checkpointWhen: () => true,
  initial: empty,
});
const Store = learn.local("store", {
  version: 1,
  params: {},
  members: {
    books: keyed(Library),
    remove: method(obj({ person: PersonId })),
    review: method(obj({ person: PersonId, choice: Choice }), Outcome),
    command: method(obj({ person: PersonId, scope: str(), workspace: str(), input: Command }), Result),
  },
});
const denied: Static<typeof Result> = { status: "denied" };

export default defineFacet((host) => {
  serveLegacy(host);
  host.serve(Store, (_params, self) => {
    const books = self.document(Books);
    const prior = self.get(Legacy, {});
    return {
      books,
      async remove({ person }, ctx) {
        await books.retire(person, ctx);
        return null;
      },
      async review({ person, choice }, ctx) {
        const notes = choice.action === "import" ? (await prior.libraries.get(person, ctx))?.graph.nodes : undefined;
        return self.tx(async (tx) => change(await tx.draft(books, person), choice, Date.now(), notes), ctx);
      },
      async command({ person, scope, workspace, input }, ctx) {
        const book = await books.get(person, ctx);
        if (!book || book.mode === "off") return { status: "off" as const };
        const place = { scope, workspace };
        if (input.action !== "save") return agent(book, place, input, Date.now());
        return self.tx(async (tx) => agent(await tx.draft(books, person), place, input, Date.now()), ctx);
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
    (_params, _principal, { person }, self) => {
      const store = self.get(Store, {});
      const legacy = self.get(Legacy, {});
      return {
        library: () => store.books.at(person),
        legacy: () =>
          self.derive(
            [legacy.libraries.at(person), store.books.at(person)],
            ([value, book]) => eligible(value.graph.nodes, book).length,
          ),
        change: (choice, ctx) => store.review({ person, choice }, ctx),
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
        async apply({ author, input }, ctx) {
          const { person } = author;
          const book = await store.books.get(person, ctx);
          if (!book || book.mode === "off") return { status: "off" as const };
          const principal = { kind: "person", ...author } as const;
          return runtime.value.host.root(
            async (root) => {
              const access = await root.get(SessionAccess, { session, callerKey: callerKey(principal) });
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
                { person, input, scope: `place:${here.workspace}`, workspace: here.name },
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
    { admit: ({ session }, p) => constant(p.kind === "worker" && p.session === session ? allow({}) : deny("worker")) },
  );
});
