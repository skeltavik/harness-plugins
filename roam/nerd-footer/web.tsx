import { Button, Meter as UsageMeter } from "@earendil-works/elanor-react";
import { messages } from "./messages.ts";
import {
  defineFacet,
  Translations,
  type Context,
  type SessionId,
} from "@earendil-works/pi-roam/v1";
import type { ModelChoice } from "@earendil-works/pi-roam/v1/harness";
import {
  BUILT_IN_PROVIDERS,
  builtInKindOf,
  type ProviderId,
  type ProviderRows,
} from "@earendil-works/pi-roam/v1/providers";
import { ProviderMark } from "@earendil-works/pi-roam/v1/web/providers";
import {
  Components,
  ConfirmPopover,
  componentOf,
  Popover,
  useAction,
  useHeld,
  useMe,
  usePopup,
  useMessages,
} from "@earendil-works/pi-roam/v1/web";
import {
  ComposerFooterView,
  type ComposerFooterViewProps,
} from "@earendil-works/pi-roam/v1/web/transcript";
import {
  isValidElement,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import {
  Diagnostics, type Report, AccountLimits,
  type Meter,
  type Redemption,
  type Snapshot,
} from "./contract.ts";
import { Glyph } from "./symbol.tsx";
import { FooterOptions, PreviousDisplay, defaults, type Options } from "./options.ts";
import { preferenceSection } from "@earendil-works/pi-roam/v1/web/preferences";
import { MyPreferences, readPreferenceValue } from "@earendil-works/pi-roam/v1/preferences";
import { RowList, SwitchRow, ErrorLine } from "@earendil-works/pi-roam/v1/web";
import { Mcp, Branch } from "./extras.tsx";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import css from "./footer.module.css";

export default defineFacet((_host, self) => {
  preferenceSection(self, {
    name: "nerd-footer",
    title: messages.message("brand"),
    icon: () => <Glyph name="speed" />,
    component: Settings,
  });
  self.contribute(Translations, messages.translations);
  self.contribute(Components, [
    componentOf(ComposerFooterView, Footer, { replaces: true }),
  ]);
});

type Picker = {
  session: SessionId;
  value: ModelChoice | null;
  models?: readonly ProviderRows[];
};
const NONE = [] as const;

// Read through the person's own Roam preferences. Copy on the first edit,
// not on mount: opening another tab must never overwrite a newer choice.
function useDisplay() {
  const current = useHeld(MyPreferences, { key: FooterOptions.name }, ["current"]);
  const row = current.kind === "ready" ? current.held.data.current : undefined;
  const saved = row?.version === FooterOptions.version
    ? readPreferenceValue(FooterOptions, row) : undefined;
  const previous = useHeld(
    MyPreferences, saved === null ? { key: PreviousDisplay.name } : undefined, ["current"],
  );
  const prior = previous.kind === "ready" ? previous.held.data.current : undefined;
  const stored = saved ?? (prior?.version === PreviousDisplay.version
    ? readPreferenceValue(PreviousDisplay, prior) : undefined);
  const opts = stored && {
    ...defaults,
    ...stored,
    ...(stored.layoutMigrated === true ? {} : { compact: true, layoutMigrated: true }),
  };
  const write = current.kind === "ready" ? current.held.plain.set : undefined;
  return { opts, write };
}

function Footer(props: ComposerFooterViewProps) {
  const { BuiltIn, figures, pickers } = props;
  const me = useMe();
  const { opts } = useDisplay();
  if (!opts) return <BuiltIn {...props} />;
  const place = isValidElement<{ conversation?: ConversationKey }>(
    props.location,
  )
    ? props.location.props
    : undefined;
  // Read the same optimistic choice the picker displays, including subagent conversations.
  const picker = isValidElement<Picker>(pickers) ? pickers.props : undefined;
  const provider = picker?.value?.provider;
  const row = picker?.models?.find((r) => r.provider === provider);
  const providerType = row &&
    BUILT_IN_PROVIDERS.find(
      (builtIn) =>
        builtIn.name === row.providerName || builtIn.name === row.name,
    )?.providerType;
  const providerKind = providerType && builtInKindOf(providerType)?.name;
  const title =
    row?.providerName === "OpenAI Codex"
      ? "Codex"
      : row?.providerName === "OpenCode Go"
        ? "OpenCode Go"
        : undefined;
  const limits =
    opts.accountLimits &&
    me?.kind === "person" &&
    me.owner &&
    picker?.session &&
    provider &&
    title ? (
      <Limits
        key={picker.session + ":" + provider}
        session={picker.session}
        provider={provider}
        title={title}
      />
    ) : null;
  return (
    <BuiltIn
      {...props}
      pickers={
        <div
          className={css.pickers}
          data-provider-icon={providerKind ? "" : undefined}
          data-hide-goal={!opts.goalStatus || undefined}
          data-compact={opts.compact || undefined}
          data-thinking={
            opts.thinkingColor ? picker?.value?.thinking : undefined
          }
        >
          {providerKind && row && (
            <span className={css.providerIcon} aria-hidden="true">
              <ProviderMark
                kind={providerKind}
                name={row.providerName}
                size="1.15em"
              />
            </span>
          )}
          {pickers}
          {picker?.session && <Inspect key={picker.session} session={picker.session} />}
        </div>
      }
      location={
        <>
          {opts.gitBranch && picker?.session && (
            <Branch
              session={picker.session}
              conversation={place?.conversation}
            />
          )}
          {props.location}
          {opts.mcpStatus && picker?.session && (
            <Mcp session={picker.session} />
          )}
        </>
      }
      figures={<Figures figures={figures} limits={limits} opts={opts} />}
    />
  );
}

// Keep Roam's cache control, accessible name, click target, popover and narrow-layout rules.
// Mirror only its value. Never change the text node React owns. Unknown markup stays native.
function Figures({
  opts,
  figures,
  limits,
}: {
  opts: Options;
  figures: React.ReactNode;
  limits: React.ReactNode;
}) {
  const meta = isValidElement<{ size?: number }>(figures)
    ? figures.props
    : undefined;
  const { locale } = useMessages(messages);
  const lang = locale ?? "en";
  const size = meta?.size;
  const [context, setContext] = useState<{
    button: HTMLElement;
    pct: number;
  }>();
  const root = useRef<HTMLDivElement>(null);
  const [cache, setCache] = useState<{ button: HTMLElement; text: string }>();
  useLayoutEffect(() => {
    if (!opts.contextBar && !opts.cacheIcon) return;
    const node = root.current!;
    function sync() {
      const trigger = node.querySelector<HTMLElement>(
        '[data-figure="context"]',
      );
      const meter = trigger?.querySelector('[role="meter"]');
      const value = trigger
        ?.querySelector("[data-figure-value]")
        ?.textContent?.trim();
      const rawPct = meter?.getAttribute("aria-valuenow");
      const pct = rawPct ? Number(rawPct) : NaN;
      setContext((prev) =>
        trigger && value && /^\p{N}/u.test(value) && Number.isFinite(pct)
          ? prev?.button === trigger && prev.pct === pct
            ? prev
            : { button: trigger, pct }
          : undefined,
      );
      const button = node.querySelector<HTMLElement>('[data-figure="cache"]');
      const raw =
        button?.querySelector("[data-figure-value]")?.textContent?.trim() ?? "";
      const text = raw.replace(/^[^\d\p{N}–—%-]+\s*/u, "").trim();
      setCache((prev) =>
        button && text
          ? prev?.button === button && prev.text === text
            ? prev
            : { button, text }
          : undefined,
      );
    }
    const observer = new MutationObserver(sync);
    observer.observe(node, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
      attributeFilter: ["aria-valuenow"],
    });
    sync();
    return () => observer.disconnect();
  }, [opts.contextBar, opts.cacheIcon]);
  // Preserve the host's localized value. The cache trigger retains its own accessible label.
  const rate = Number(cache?.text.match(/\d+/)?.[0] ?? NaN);
  const windowSize = useMemo(() =>
    opts.contextBar && size && size > 0
      ? new Intl.NumberFormat(lang, { notation: "compact", maximumFractionDigits: 1 }).format(size)
      : null, [lang, opts.contextBar, size]);
  const percent = useMemo(() => new Intl.NumberFormat(lang, { style: "percent" }), [lang]);
  const pressure = context
    ? context.pct > 90
      ? "low"
      : context.pct > 70
        ? "warn"
        : "ok"
    : undefined;
  return (
    <div
      className={css.figures}
      ref={root}
      data-compact={opts.compact ? "" : undefined}
      data-pressure={opts.contextBar ? pressure : undefined}
    >
      {figures}
      {opts.contextBar &&
        context &&
        windowSize &&
        createPortal(
          <span aria-hidden className={css.contextText} data-nerd-context="">
            {percent.format(context.pct / 100)}
            <span className={css.capacity}>/{windowSize}</span>
          </span>,
          context.button,
        )}
      {opts.cacheIcon &&
        cache &&
        createPortal(
          <span
            aria-hidden
            className={css.pair}
            data-cache-bolt=""
            data-hit={rate >= 70 ? "high" : rate >= 30 ? "mid" : "low"}
          >
            <Glyph name="bolt" />
            {cache.text}
          </span>,
          cache.button,
        )}
      {limits}
    </div>
  );
}

function icon(m: Meter) {
  return m.period === "week" || m.period === "long"
    ? "week"
    : m.period === "month"
      ? "month"
      : "clock";
}
const tone = (left: number) =>
  left <= 10 ? "low" : left <= 25 ? "warn" : "ok";
function Limits({
  session,
  provider,
  title,
}: {
  session: SessionId;
  provider: ProviderId;
  title: string;
}) {
  const { t, locale } = useMessages(messages);
  const lang = locale ?? "en";
  const { clock, reset, fmt } = useMemo(() => ({
    clock: new Intl.DateTimeFormat(lang, { hour: "numeric", minute: "2-digit" }),
    reset: new Intl.DateTimeFormat(lang, {
      weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit",
    }),
    fmt: new Intl.NumberFormat(lang, { style: "percent" }),
  }), [lang]);
  const percent = (left: number) => fmt.format(left / 100);
  function label(m: Meter) {
    if (m.period === "week" || m.period === "month") return t(m.period);
    const s = m.seconds;
    if (!s) return t(m.period === "long" ? "long" : "short");
    const [unit, scale] =
      s % 86400 === 0
        ? (["day", 86400] as const)
        : s % 3600 === 0
          ? (["hour", 3600] as const)
          : (["minute", 60] as const);
    return new Intl.NumberFormat(lang, {
      style: "unit",
      unit,
      unitDisplay: "long",
    }).format(Math.round(s / scale));
  }
  const hold = useHeld(AccountLimits, { session }, NONE);
  const held = hold.kind === "ready" ? hold.held : undefined;
  const api = held?.plain;
  const { overlap } = useAction(held);
  const [result, setResult] = useState<Snapshot>();
  const [notice, setNotice] = useState<Redemption>();
  const [busy, setBusy] = useState(false);
  const submitting = useRef(false);
  const [revision, refreshUsage] = useState(0);
  async function submit(id: string, ctx: Context) {
    if (
      !api ||
      submitting.current ||
      result?.offer?.id !== id ||
      ctx.abortSignal?.aborted
    )
      return;
    submitting.current = true;
    setBusy(true);
    setNotice(undefined);
    try {
      const answer = await api.redeem({ provider, id }, ctx);
      if (!ctx.abortSignal?.aborted) setNotice(answer);
    } catch {
      if (!ctx.abortSignal?.aborted) setNotice("uncertain");
    } finally {
      setResult(undefined);
      refreshUsage((n) => n + 1);
      submitting.current = false;
      setBusy(false);
    }
  }
  useEffect(() => {
    if (!api || busy) return;
    let disposed = false,
      running = false,
      timer: number | undefined,
      retries = 0;
    async function refresh() {
      if (running || disposed || document.hidden || !api) return;
      running = true;
      window.clearTimeout(timer);
      const answer = await overlap((ctx) => api.read({ provider }, ctx));
      running = false;
      if (disposed) return;
      const snapshot: Snapshot =
        answer.kind === "done"
          ? answer.value
          : { status: "unavailable", meters: [], at: Date.now() };
      setResult(snapshot);
      let delay = 60000;
      if (snapshot.status === "waiting" && retries++ < 4) delay = 1800;
      for (const m of snapshot.meters)
        if (m.reset)
          delay = Math.min(delay, Math.max(1500, m.reset - Date.now() + 1000));
      if (snapshot.offer?.expires)
        delay = Math.min(
          delay,
          Math.max(1500, snapshot.offer.expires - Date.now() + 500),
        );
      timer = window.setTimeout(refresh, delay);
    }
    void refresh();
    document.addEventListener("visibilitychange", refresh);
    return () => {
      disposed = true;
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [api, provider, overlap, busy, revision]);
  const data = api ? result : undefined;
  const offer = title === "Codex" ? data?.offer : undefined;
  const items = data?.meters ?? [];
  const status =
    data?.status ??
    (hold.kind === "loading" || api ? "waiting" : "unavailable");
  const hint = t(
    status === "signed-out"
      ? "login"
      : status === "waiting"
        ? "loading"
        : "unavailable",
  );
  const summary = items
    .map((m) => label(m) + ": " + t("left", percent(m.left)))
    .join(", ");
  const popup = usePopup();
  useEffect(() => {
    if (!popup.open) {
      setNotice(undefined);
    }
  }, [popup.open]);
  return (
    <Popover.Root popup={popup}>
      <Popover.Trigger
        data-nerd-quota=""
        className={css.quota}
        openOnHover
        delay={180}
        closeDelay={140}
        aria-label={title + " · " + (summary || hint)}
      >
        {items.length ? (
          items.map((m, i) => (
            <span key={i} className={css.pair} data-tone={tone(m.left)}>
              <Glyph name={icon(m)} />
              {percent(m.left)}
            </span>
          ))
        ) : (
          <span className={css.pair}>
            <Glyph name="clock" />
            {status === "waiting" ? "…" : "–"}
          </span>
        )}
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner align="end" side="top" sideOffset={4}>
          <Popover.Popup>
            <div className={css.detail}>
              <Popover.Title>{t("title", title)}</Popover.Title>
              {!items.length && !busy && (
                <span className={css.note}>{hint}</span>
              )}
              {items.map((m, i) => (
                <div className={css.window} key={i} data-tone={tone(m.left)}>
                  <div className={css.row}>
                    <span className={css.pair}>
                      <Glyph name={icon(m)} />
                      {label(m)}
                    </span>
                    <strong>{t("left", percent(m.left))}</strong>
                  </div>
                  <UsageMeter.Root
                    value={m.left}
                    aria-label={label(m)}
                    aria-valuetext={t("left", percent(m.left))}
                    semantic={
                      tone(m.left) === "low"
                        ? "negative"
                        : tone(m.left) === "warn"
                          ? "warning"
                          : "neutral"
                    }
                  >
                    <UsageMeter.Track className={css.track}>
                      <UsageMeter.Indicator
                        className={
                          tone(m.left) === "ok" ? css.neutral : undefined
                        }
                      />
                    </UsageMeter.Track>
                  </UsageMeter.Root>
                  <div className={css.note}>
                    {t("used", percent(100 - m.left))}
                    {m.reset ? " · " + t("reset", reset.format(m.reset)) : ""}
                  </div>
                </div>
              ))}
              {(busy || notice) && (
                <div role="status" className={css.note}>
                  {busy ? t("redeeming") : notice && t(notice)}
                </div>
              )}
              {!!items.length && data && (
                <div className={css.stamp}>
                  <span>{t("updated", clock.format(data.at))}</span>
                  {offer && (
                    <ConfirmPopover
                      key={offer.id}
                      title={t("resetUsage")}
                      act={t("useOne")}
                      text={
                        <>
                          {t("confirmUsage")}
                          {offer.expires && (
                            <>
                              <br />
                              {t("expiry")} {reset.format(offer.expires)}
                            </>
                          )}
                        </>
                      }
                      trigger={
                        <Button hierarchy="secondary" data-nerd-reset="">
                          {t("resetUsage")} ({offer.available})
                        </Button>
                      }
                      onConfirm={(ctx) => submit(offer.id, ctx)}
                    />
                  )}
                </div>
              )}
            </div>
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}

function Settings() {
  const { opts, write } = useDisplay();
  const { t } = useMessages(messages);
  const action = useAction();
  if (!opts || !write) return null;
  return (
    <>
      <RowList>
        {(Object.keys(defaults) as (keyof Options)[]).map((name) => (
          <SwitchRow
            key={name}
            label={t(name)}
            checked={opts[name]}
            disabled={action.pending}
            onChange={(value) =>
              void action.run((ctx) => write({
                version: FooterOptions.version,
                value: { ...opts, [name]: value },
              }, ctx))
            }
          />
        ))}
      </RowList>
      {action.error && <ErrorLine text={action.error} />}
    </>
  );
}

function Inspect({session}:{session:SessionId}) {
  const popup=usePopup();
  const {locale}=useMessages(messages);
  const title=locale==="nl"?"Sessiediagnose":"Session diagnostics";
  return <Popover.Root popup={popup}>
    <Popover.Trigger data-diagnostics="" className={css.extra} aria-label={title} title={title}>
      <Glyph name="speed"/>
    </Popover.Trigger>
    <Popover.Portal><Popover.Positioner side="top" align="end" sideOffset={4}>
      <Popover.Popup>
        <section className={css.diagnostics}>
          <Popover.Title>{title}</Popover.Title>
          {popup.open && <DiagnosticSnapshot session={session} nl={locale==="nl"}/>}
        </section>
      </Popover.Popup>
    </Popover.Positioner></Popover.Portal>
  </Popover.Root>;
}

function DiagnosticSnapshot({session,nl}:{session:SessionId;nl:boolean}){
  const hold=useHeld(Diagnostics,{session},[]);
  const reader=hold.kind==="ready"?hold.held.can.read:undefined;
  const {overlap}=useAction(reader);
  const [report,set]=useState<Report|null>();
  useEffect(()=>{
    if(!reader)return;
    let live=true;
    void overlap(ctx=>reader.inspect({},ctx)).then(result=>{
      if(live)set(result.kind==="done"?result.value:null);
    });
    return ()=>{live=false};
  },[reader,overlap]);
  const unavailable=nl?"Niet beschikbaar":"Unavailable";
  if(!report)return <p role="status">{report===null||hold.kind==="ready"&&!reader?unavailable:"…"}</p>;
  const labels=nl?{disabled:"Uitgeschakeld",empty:"Nog geen metingen",unavailable,partial:"Gedeeltelijk",ready:"Beschikbaar"}:
    {disabled:"Disabled",empty:"No samples yet",unavailable,partial:"Partial",ready:"Available"};
  const bytes=report.tools.reduce((sum,t)=>sum+t.bytes,0);
  return <div data-diagnostics-state={report.state}>
    <p role="status">{labels[report.state]}{report.dropped>0 && " · "+report.dropped+" "+(nl?"vervallen":"dropped")}</p>
    {report.tools.length>0 && <details>
      <summary>{report.tools.length} {nl?"toolgroepen":"tool groups"} · {bytes.toLocaleString()} B</summary>
      {report.tools.map(t=><div key={t.name}>{t.name} · {t.bytes} B</div>)}
      <small>{report.sections} {nl?"promptsecties, inhoud niet gemeten":"prompt sections, content not measured"}</small>
    </details>}
    {report.groups.length>0 && <details>
      <summary>{nl?"Metingen":"Samples"} · {report.groups.reduce((n,g)=>n+g.samples,0)}</summary>
      {report.groups.map(g=><div key={g.operation}>
        <strong>{g.operation}</strong> × {g.samples} · p50 {g.median} ms · p95 {g.p95} ms
        <div>{nl?"Time-outs / afgebroken / fout / terugval":"Timeout / cancelled / failed / fallback"}: {g.timeouts} / {g.cancelled} / {g.failed} / {g.fallback}</div>
        {(g.operation.startsWith("model.")||g.operation==="compact.maintenance") &&
          <div>{g.tokens} tokens · {g.micros/1e6} USD · {nl?"zonder meting / prijs":"missing usage / price"}: {g.missing} / {g.unpriced}</div>}
      </div>)}
    </details>}
    <small>{nl?"Hoofdagent · lokale momentopname, geen totaalbudget":"Main agent · local snapshot, not a total budget"}</small>
    <div><a download="diagnostics-v1.json" href={"data:application/json;charset=utf-8,"+encodeURIComponent(JSON.stringify(report))}>
      {nl?"Exporteer samenvatting":"Export summary"} (JSON)</a></div>
  </div>;
}
