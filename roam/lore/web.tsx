import { Button, ButtonLink, Card, Container, Heading, Stack, Text } from "@earendil-works/elanor-react";
import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import {
  appView,
  DownloadIcon,
  ErrorLine,
  type Held,
  homePath,
  MenuBookIcon,
  useAction,
  useHeld,
  useMessages,
} from "@earendil-works/pi-roam/v1/web";
import { homePart, type HomeTileProps, type PixelGlyph } from "@earendil-works/pi-roam/v1/web/home";
import { toolCard } from "@earendil-works/pi-roam/v1/web/transcript";
import { useLayoutEffect, useState } from "react";
import { type Choice, type Lesson, type Mode, type Outcome, Personal } from "./contract.ts";
import css from "./library.module.css";
import { markdown } from "./markdown.ts";
import { messages } from "./messages.ts";
import { learn } from "./plugin.ts";

const app = learn.app("app");
const read = ["library", "legacy"] as const;
const glyph: PixelGlyph = {
  columns: 7,
  cells: [
    [0, 0, "blue"],
    [0, 1, "blue"],
    [0, 5, "coral"],
    [0, 6, "coral"],
    [1, 0, "blue"],
    [1, 2, "cyan"],
    [1, 4, "yellow"],
    [1, 6, "coral"],
    [2, 0, "blue"],
    [2, 3, "cyan"],
    [2, 6, "coral"],
    [3, 0, "blue"],
    [3, 1, "blue"],
    [3, 3, "cyan"],
    [3, 5, "coral"],
    [3, 6, "coral"],
    [4, 2, "cyan"],
    [4, 3, "cyan"],
    [4, 4, "yellow"],
  ],
};

export default defineFacet((_host, self) => {
  self.contribute(Translations, messages.translations);
  const title = messages.message("title");
  appView(self, { id: app, title, icon: MenuBookIcon, component: App });
  homePart(self, { slot: "tile", part: learn.id("tile"), component: Tile });
  toolCard(self, "lore", {
    describe: () => ({ kind: "tool", verb: messages.message("used") }),
    running: () => ({ kind: "tool", verb: messages.message("using") }),
    summary: (count) => ({ message: title, count }),
  });
});

function Tile({ onTile }: HomeTileProps) {
  const title = useMessages(messages).t("title");
  useLayoutEffect(() => onTile({ title, glyph, path: homePath([], app) }), [onTile, title]);
  return null;
}

function App() {
  const hold = useHeld(Personal, {}, read);
  const { t } = useMessages(messages);
  return (
    <div className={css.page} data-lore="app">
      <Container>
        {hold.kind === "failed" ? (
          <ErrorLine text={hold.error} />
        ) : hold.kind === "loading" ? (
          <Text>{t("loading")}</Text>
        ) : hold.kind === "unavailable" || !hold.held.can.review ? (
          <Text>{t("denied")}</Text>
        ) : (
          <Library held={hold.held} />
        )}
      </Container>
    </div>
  );
}

type Controls = { pending: boolean; change: (choice: Omit<Choice, "revision">) => void };
const errors = {
  conflict: "conflict",
  invalid: "invalid",
  limit: "limit",
  blocked: "blocked",
  off: "disabled",
  denied: "denied",
} as const satisfies Partial<Record<Outcome, string>>;

function Library({ held }: { held: Held<typeof Personal, typeof read> }) {
  const { t, locale } = useMessages(messages);
  const { library, legacy } = held.data;
  const { mode, active, drafts, history, revision } = library;
  const action = useAction(held);
  const [notice, setNotice] = useState<(typeof errors)[keyof typeof errors] | "imported" | "activated" | "noImport">();
  const change: Controls["change"] = async (choice) => {
    const review = held.can.review;
    if (!review) return;
    setNotice(undefined);
    const result = await action.run((ctx) => review.change({ ...choice, revision }, ctx));
    if (result.kind !== "done") return;
    const outcome = result.value;
    if (outcome === "saved" || outcome === "draft" || outcome === "ok" || outcome === "unchanged") {
      if (choice.action === "import")
        setNotice(outcome === "unchanged" ? "noImport" : outcome === "saved" ? "activated" : "imported");
    } else setNotice(errors[outcome]);
  };
  const controls = { pending: action.pending, change };
  const imported = notice === "imported" || notice === "activated" || notice === "noImport";
  const error = notice && !imported ? t(notice) : action.error;
  return (
    <Stack className={css.library} gap="large" align="stretch">
      <Learning key={mode} mode={mode} {...controls} />
      {error && (
        <div role="alert" className={css.error}>
          <ErrorLine text={error} />
        </div>
      )}
      {legacy > 0 && (
        <Card>
          <Stack align="stretch" gap="small">
            <Text>{t("legacy", legacy.toLocaleString(locale))}</Text>
            <Text className={css.meta}>{t(mode === "auto" ? "migrationAuto" : "migration")}</Text>
            <Stack direction="row" wrap="wrap" align="center" gap="small">
              <Button
                data-lore="import"
                hierarchy="secondary"
                disabled={action.pending}
                onClick={() => change({ action: "import" })}
              >
                {t(mode === "auto" ? "importAuto" : "import")}
              </Button>
            </Stack>
          </Stack>
        </Card>
      )}
      {imported && <span role="status">{t(notice)}</span>}
      {drafts.length > 0 && (
        <Stack align="stretch" gap="small">
          <Heading level={2} size={4}>
            {t("drafts", drafts.length.toLocaleString(locale))}
          </Heading>
          {drafts.map((draft) => (
            <Entry key={draft.id} lesson={draft} draft {...controls} current={active.find((a) => a.id === draft.id)} />
          ))}
        </Stack>
      )}
      <Stack align="stretch" gap="small">
        <Heading level={2} size={4}>
          {t("active", active.length.toLocaleString(locale))}
        </Heading>
        {!active.length && (
          <Text className={css.meta}>{t(!drafts.length && mode === "off" ? "empty" : "emptyActive")}</Text>
        )}
        {active.map((lesson) => (
          <Entry
            key={lesson.id}
            lesson={lesson}
            {...controls}
            history={history.filter((h) => h.id === lesson.id)}
            hasDraft={drafts.some((d) => d.id === lesson.id || d.absorbed?.id === lesson.id)}
          />
        ))}
      </Stack>
    </Stack>
  );
}

function Learning({ mode, pending, change }: Controls & { mode: Mode }) {
  const { t } = useMessages(messages);
  const [enable, setEnable] = useState<"suggest" | "auto">();
  return (
    <Stack align="stretch" gap="small">
      <Stack direction="row" wrap="wrap" align="center" gap="auto">
        <Heading level={1} size={3}>
          {t("title")}
        </Heading>
        <Stack role="group" aria-label={t("mode")} direction="row" gap="xSmall" wrap="wrap">
          {(["off", "suggest", "auto"] as const).map((value) => (
            <Button
              key={value}
              data-mode={value}
              aria-pressed={mode === value}
              disabled={pending}
              hierarchy={mode === value ? "secondary" : "tertiary"}
              onClick={() => {
                if (value === mode) setEnable(undefined);
                else if (value === "off") change({ action: "mode", mode: value });
                else setEnable(value);
              }}
            >
              {t(value)}
            </Button>
          ))}
        </Stack>
      </Stack>
      <Text>{t(`${enable ?? mode}Hint`)}</Text>
      {(enable || mode !== "off") && <Text className={css.meta}>{t("consent")}</Text>}
      {enable && (
        <Stack direction="row" wrap="wrap" gap="small">
          <Button data-lore="enable" disabled={pending} onClick={() => change({ action: "mode", mode: enable })}>
            {t(enable === "auto" ? "enableAuto" : "enableSuggest")}
          </Button>
          <Button hierarchy="tertiary" disabled={pending} onClick={() => setEnable(undefined)}>
            {t("cancel")}
          </Button>
        </Stack>
      )}
    </Stack>
  );
}

function Entry({
  lesson,
  draft,
  current,
  history,
  ...controls
}: Controls & {
  lesson: Lesson;
  draft?: boolean;
  current?: Lesson;
  history?: Lesson[];
  hasDraft?: boolean;
}) {
  const { t } = useMessages(messages);
  const { pending, change } = controls;
  const { id, kind, workspace, name } = lesson;
  return (
    <details className={css.entry} data-lore={draft ? "draft" : "active"}>
      <summary>
        <strong>
          <bdi>{name}</bdi>
        </strong>
        <span className={css.meta}>{t(kind)}</span>
        <span className={css.meta}>{kind === "memory" ? t("personal") : t("workspace", workspace || t("global"))}</span>
      </summary>
      <Stack gap="medium" align="stretch">
        <div className={css.compare}>
          {current && <Version lesson={current} label="current" />}
          {draft && lesson.absorbed && <Version lesson={lesson.absorbed} label="source" />}
          <Version lesson={lesson} label={draft ? "proposed" : undefined} />
        </div>
        {!!history?.length && (
          <details data-lore="history">
            <summary>{t("history")}</summary>
            {history.map((previous) => (
              <div className={css.compare} key={previous.version}>
                <Version lesson={previous} />
                {previous.absorbed && <Version lesson={previous.absorbed} label="source" />}
              </div>
            ))}
          </details>
        )}
        {draft ? (
          <Stack direction="row" gap="small" wrap="wrap">
            <Button data-lore="accept" disabled={pending} onClick={() => change({ action: "accept", id })}>
              {t("accept")}
            </Button>
            <Button
              data-lore="dismiss"
              hierarchy="secondary"
              disabled={pending}
              onClick={() => change({ action: "dismiss", id })}
            >
              {t("dismiss")}
            </Button>
          </Stack>
        ) : (
          <Manage
            key={`${lesson.version}:${controls.hasDraft}:${!!history?.length}`}
            id={id}
            merged={history?.[0]?.absorbed?.name}
            original={lesson.original}
            previous={!!history?.length}
            {...controls}
          />
        )}
      </Stack>
    </details>
  );
}

function Version({ lesson, label }: { lesson: Lesson; label?: "current" | "proposed" | "source" }) {
  const { t, locale } = useMessages(messages);
  const { version, at, description, reason, content, kind, name } = lesson;
  const skill = kind === "skill";
  return (
    <Stack align="stretch" gap="small" className={css.version} data-version={label ?? version}>
      {label && <strong>{label === "source" ? t("source", name) : t(label)}</strong>}
      {!!lesson.aliases?.length && (
        <span className={css.meta}>{t("aliases", new Intl.ListFormat(locale).format(lesson.aliases))}</span>
      )}
      <span className={css.meta}>
        {label === "proposed"
          ? new Date(at).toLocaleString(locale)
          : t("version", version.toLocaleString(locale), new Date(at).toLocaleString(locale))}
      </span>
      {description && <span dir="auto">{description}</span>}
      {reason && <span className={css.meta}>{t("reason", reason)}</span>}
      <div dir="auto" className={css.content}>
        {content}
      </div>
      <Stack direction="row">
        <ButtonLink
          hierarchy="tertiary"
          iconStart={<DownloadIcon />}
          download={skill ? "SKILL.md" : `${name}.md`}
          href={`data:text/markdown;charset=utf-8,${encodeURIComponent(markdown(lesson))}`}
        >
          {t(skill ? "downloadSkill" : "download")}
        </ButtonLink>
      </Stack>
    </Stack>
  );
}

function Manage({
  id,
  previous,
  merged,
  original,
  hasDraft,
  pending,
  change,
}: Controls & { id: string; merged?: string; original: boolean; previous: boolean; hasDraft?: boolean }) {
  const { t } = useMessages(messages);
  const [confirm, setConfirm] = useState<"forget" | "undo">();
  return (
    <Stack direction="row" align="center" gap="small" wrap="wrap">
      {confirm ? (
        <>
          <Text>
            {confirm === "undo" && merged
              ? t("undoMerge", merged)
              : t(confirm === "forget" ? "confirmForget" : previous ? "confirmUndo" : "confirmCreation")}
          </Text>
          <Button
            data-lore="confirm"
            semantic={confirm === "forget" || !previous ? "negative" : "neutral"}
            disabled={pending}
            onClick={() => {
              change({ action: confirm, id });
              setConfirm(undefined);
            }}
          >
            {t(confirm)}
          </Button>
          <Button hierarchy="tertiary" disabled={pending} onClick={() => setConfirm(undefined)}>
            {t("cancel")}
          </Button>
        </>
      ) : (
        <>
          {hasDraft || (!previous && !original) ? (
            <span className={css.meta}>{t(hasDraft ? "reviewFirst" : "expired")}</span>
          ) : (
            <Button data-lore="undo" hierarchy="secondary" disabled={pending} onClick={() => setConfirm("undo")}>
              {t("undo")}
            </Button>
          )}
          <Button
            data-lore="forget"
            hierarchy="tertiary"
            semantic="negative"
            disabled={pending}
            onClick={() => setConfirm("forget")}
          >
            {t("forget")}
          </Button>
        </>
      )}
    </Stack>
  );
}
