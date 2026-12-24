import { Tooltip } from "@earendil-works/elanor-react";
import type { SessionId } from "@earendil-works/pi-roam/v1";
import type {
  ConversationKey,
  Location,
} from "@earendil-works/pi-roam/v1/harness";
import {
  McpServerKind,
  messages as serverTexts,
} from "@earendil-works/pi-roam/v1/mcp";
import {
  Vcs,
  type Stack,
  messages as vcsTexts,
} from "@earendil-works/pi-roam/v1/vcs";
import {
  Popover,
  useAction,
  useHeld,
  useHeldEach,
  useMessages,
  usePopup,
  useThings,
} from "@earendil-works/pi-roam/v1/web";
import {
  useConversationLocation,
  useSessionAgent,
} from "@earendil-works/pi-roam/v1/web/sessions";
import { useSessionSide } from "@earendil-works/pi-roam/v1/web/transcript";
import { ChangesPaneToken } from "@earendil-works/pi-roam/v1/web/vcs";
import { useSessionFileServerNames } from "@earendil-works/pi-roam/v1/web/mcp";
import { useEffect, useMemo, useState } from "react";
import { mcpSummary } from "./mcp.ts";
import { messages } from "./messages.ts";
import { Glyph } from "./symbol.tsx";
import css from "./footer.module.css";

const STATUS = ["name", "status"] as const;
const CONVERSATIONS = ["conversations"] as const;
const NONE = [] as const;

export function Mcp({ session }: { session: SessionId }) {
  const popup = usePopup();
  const { t } = useMessages(serverTexts);
  const { t: label } = useMessages(messages);
  const list = useThings(session, { kind: McpServerKind });
  const params = useMemo(
    () =>
      list.kind === "ready"
        ? list.rows
            .filter((r) => r.letIn && !r.hidden)
            .map((r) => ({ workspace: session, thing: r.thing }))
        : [],
    [session, list],
  );
  const holds = useHeldEach(McpServerKind.contract, params, STATUS);
  const names = useSessionFileServerNames(session);
  const servers = holds.flatMap((h) =>
    h.kind === "ready" ? [h.held.data] : [],
  );
  const { files, count, tone, trigger } = mcpSummary(servers, names);
  if (!count) return null;
  return (
    <Popover.Root popup={popup}>
      <Popover.Trigger
        className={css.extra}
        openOnHover
        delay={180}
        closeDelay={100}
        data-tone={tone}
        aria-label={`${label("mcpStatus")}: ${count}`}
      >
        <span className={css.pair}>
          <Glyph name="plug" />
          {trigger}
        </span>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner side="top" align="end" sideOffset={4}>
          <Popover.Popup>
            <section className={css.mcpPanel}>
              <header className={css.mcpHeader}>
                <Popover.Title>{label("mcpStatus")}</Popover.Title>
                <span className={css.mcpCount}>{count}</span>
              </header>
              <dl className={css.mcpRows}>
                {servers.map(({ name, status }, i) => (
                  <ServerRow
                    key={`managed:${i}`}
                    name={name}
                    state={status.kind}
                    detail={t(status.kind)}
                  />
                ))}
                {files.map((name) => (
                  <ServerRow
                    key={`file:${name}`}
                    name={name}
                    state="file"
                    detail="mcp.json"
                  />
                ))}
              </dl>
            </section>
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}

function ServerRow({
  name,
  state,
  detail,
}: {
  name: string;
  state: string;
  detail: string;
}) {
  const title =
    name === "rea" ? "REA" : name === "cloudflare" ? "Cloudflare" : name;
  return (
    <div data-state={state}>
      <dt title={name}>{title}</dt>
      <dd>{detail}</dd>
    </div>
  );
}

export function Branch({
  session,
  conversation,
}: {
  session: SessionId;
  conversation?: ConversationKey;
}) {
  const where = useConversationLocation(session, conversation);
  if (where.kind !== "ready" || !where.chosen) return null;
  return (
    <Repo
      key={JSON.stringify([session, where.key, where.chosen])}
      at={where.chosen}
      session={session}
      conversation={where.key}
    />
  );
}
function Repo({
  session,
  conversation,
  at,
}: {
  session: SessionId;
  conversation: ConversationKey;
  at: Location;
}) {
  const side = useSessionSide();
  const { t } = useMessages(vcsTexts);
  const hold = useHeld(Vcs, { session }, NONE);
  const api = hold.kind === "ready" ? hold.held.plain : undefined;
  const { overlap } = useAction(hold.kind === "ready" ? hold.held : undefined);
  const agent = useSessionAgent(session, CONVERSATIONS);
  const busy =
    agent.kind === "ready" &&
    agent.held.data.conversations.rows.find(
      (r) => r.conversation === conversation,
    )?.run.kind === "busy";
  const [stack, setStack] = useState<Stack>();
  // Check at rest, on return to the tab and at the end of a run; never per streamed token.
  useEffect(() => {
    if (!api || busy) return;
    let current = true,
      pending = false;
    async function load() {
      if (document.hidden || !api || pending) return;
      pending = true;
      const r = await overlap((ctx) => api.stack({ at }, ctx));
      pending = false;
      if (current)
        setStack(
          r.kind === "done" && r.value.kind === "repository"
            ? r.value.stack
            : undefined,
        );
    }
    void load();
    document.addEventListener("visibilitychange", load);
    return () => {
      current = false;
      document.removeEventListener("visibilitychange", load);
    };
  }, [busy, api, overlap, at]);
  if (!api || !stack || !side) return null;
  const name = stack.branch || t("detached");
  const dirty =
    stack.revisions[0]?.kind === "working"
      ? stack.revisions[0].revision
      : undefined;
  return (
    <Tooltip.Root>
      <Tooltip.Trigger
        render={
          <button
            type="button"
            className={css.extra}
            aria-label={t("title") + ": " + name}
            data-tone={dirty ? "warn" : "ok"}
            onClick={() => side.open(ChangesPaneToken, conversation)}
          />
        }
      >
        <span className={css.pair}>
          <Glyph name="branch" />
          <span className={css.branch}>{name}</span>
          {dirty ? "*" : ""}
        </span>
      </Tooltip.Trigger>
      <Tooltip.Portal>
        <Tooltip.Positioner side="top">
          <Tooltip.Popup>
            <div className={css.files}>
              <strong>{name}</strong>
              <span>{stack.root}</span>
              {dirty && (
                <Files key={dirty} session={session} at={at} revision={dirty} />
              )}
            </div>
          </Tooltip.Popup>
        </Tooltip.Positioner>
      </Tooltip.Portal>
    </Tooltip.Root>
  );
}

// Load the file list only while the tooltip is mounted. No filesystem access outside Roam's Changes API.
function Files({
  session,
  at,
  revision,
}: {
  session: SessionId;
  at: Location;
  revision: string;
}) {
  const { t } = useMessages(vcsTexts);
  const hold = useHeld(Vcs, { session }, NONE);
  const api = hold.kind === "ready" ? hold.held.plain : undefined;
  const { overlap } = useAction(hold.kind === "ready" ? hold.held : undefined);
  const [paths, setPaths] = useState<string[]>();
  useEffect(() => {
    if (!api) return;
    let current = true;
    void overlap((ctx) =>
      api.files({ at, range: { from: revision, to: revision } }, ctx),
    ).then((r) => {
      if (!current || r.kind !== "done") return;
      const all = [
        ...r.value.files.map((f) => f.path),
        ...r.value.folders.map((f) => f.path + "/"),
      ];
      setPaths([
        ...all.slice(0, 6),
        ...(all.length > 6 || r.value.cut ? ["…"] : []),
      ]);
    });
    return () => {
      current = false;
    };
  }, [api, overlap, at, revision]);
  return (
    <>
      <strong>{t("uncommitted")}</strong>
      {paths?.map((p, i) => (
        <span key={i}>{p}</span>
      ))}
    </>
  );
}
