import { defineFacet, Translations, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import { ROOT_MAIN } from "@earendil-works/pi-roam/v1/sessions";
import {
	ErrorLine,
	type MakeProps,
	OpenInFullIcon,
	type ThingViewProps,
	thingPage,
	useAction,
	useMakeState,
	useMessages,
	useThing,
	ViewAgendaIcon,
} from "@earendil-works/pi-roam/v1/web";
import { thingMention } from "@earendil-works/pi-roam/v1/web/mentions";
import {
	type ComposerButtonProps,
	composerPart,
	type ItemCall,
	toolCard,
	useSessionSide,
} from "@earendil-works/pi-roam/v1/web/transcript";
import { Component, type ReactNode, useEffect, useMemo, useState } from "react";
import { Blocks } from "./blocks.tsx";
import { type Content, Panel, type PanelId, PanelView, type Revision } from "./contract.ts";
import { compile, inputs, type Values } from "./language.ts";
import { messages } from "./messages.ts";
import css from "./panel.module.css";
import { intelligentUiPlugin as plugin } from "./plugin.ts";
import { LivePreview } from "./preview.tsx";
import { ConnectedCard } from "./source-card.tsx";

const read = ["history"] as const;
type Props = ThingViewProps<typeof Panel, typeof read>;
export default defineFacet((_host, self) => {
	const title = messages.message("kindTitle");
	thingPage(self, Panel, {
		title,
		icon: ViewAgendaIcon,
		make: { component: Make },
		views: [
			{ id: PanelView, title: messages.message("view"), area: "main", component: Screen, read, keepMounted: true },
		],
	});
	thingMention(self, Panel, { title, icon: ViewAgendaIcon });
	self.contribute(Translations, messages.translations);
	composerPart(self, { slot: "below", part: plugin.id("draft"), component: Bridge });
	toolCard(self, "show_connected_ui", {
		describe: () => ({ kind: "tool", verb: messages.message("connected") }),
		standalone: (args) => args.kind === "cut" || !args.value.refresh,
		item: ({ call }) => <ConnectedCard call={call} draft={requestDraft} />,
	});
	toolCard(self, "render_ui", {
		describe: (call) => ({
			kind: "tool",
			verb: messages.message(call.args.kind === "object" && call.args.value.panel ? "update" : "show"),
		}),
		standalone: (args) => args.kind === "cut" || !args.value.panel,
		item: Inline,
	});
});

function Make({ onState, prefill }: MakeProps<Content>) {
	const { t } = useMessages(messages);
	const [title, name] = useState(prefill?.title ?? t("kindTitle"));
	const [source, edit] = useState(prefill?.source ?? 'Slider($n,"N",1,100,1,5)\nMetric("N²",$n * $n)');
	useMakeState(onState, () => {
		try {
			compile(source);
			if (!title.trim()) throw new Error(t("kindTitle"));
			return { kind: "ready", name: title, input: { title, source, values: "{}" } };
		} catch (error) {
			return { kind: "missing", line: error instanceof Error ? error.message : t("invalid") };
		}
	}, [source, title, t]);
	return (
		<div className={css.stack}>
			<input aria-label={t("kindTitle")} maxLength={150} value={title} onChange={(e) => name(e.target.value)} />
			<textarea rows={9} aria-label={t("blank")} value={source} onChange={(e) => edit(e.target.value)} />
		</div>
	);
}

function Inline({ call }: { call: ItemCall }) {
	const value = call.subject ?? call.details;
	const id =
		value && typeof value === "object" && !Array.isArray(value) && typeof value.panel === "string"
			? (value.panel as PanelId)
			: undefined;
	const hold = useThing(Panel, call.session, id, read);
	const side = useSessionSide();
	const { t } = useMessages(messages);
	if (!id || hold.kind !== "ready") return <small>{id && hold.kind === "loading" ? t("loading") : t("error")}</small>;
	return (
		<Card
			held={hold.held}
			workspace={call.session}
			thing={id}
			open={side ? () => side.open(id, { pending: false }) : undefined}
		/>
	);
}
function Screen({ held, thing, workspace }: Props) {
	return (
		<div className={css.full}>
			<Card held={held} thing={thing} workspace={workspace} open={undefined} />
		</div>
	);
}
class Boundary extends Component<{ children: ReactNode; fallback: string }, { failed: boolean }> {
	override state = { failed: false };
	static getDerivedStateFromError() {
		return { failed: true };
	}
	override render() {
		return this.state.failed ? <p role="alert">{this.props.fallback}</p> : this.props.children;
	}
}
type Frame = Pick<Props, "held" | "workspace" | "thing"> & { open: (() => void) | undefined };
function Card(props: Frame) {
	const { t } = useMessages(messages);
	const history = props.held.data.history;
	const newest = history.at(-1);
	const [historic, choose] = useState<number>();
	const [draft, setDraft] = useState<{ base: Revision; values: Values }>();
	if (!newest) return <p>{t("loading")}</p>;
	const shown = draft?.base ?? history.find((r) => r.rev === historic) ?? newest;
	const older = shown.rev !== newest.rev;
	const stale = !!draft && older;
	const reset = () => {
		setDraft(undefined);
		choose(undefined);
	};
	return (
		<section className={css.panel} data-panel-version={shown.rev} aria-label={shown.content.title}>
			<div className={css.header}>
				<h3>{shown.content.title}</h3>
				{history.length > 1 && (
					<select
						aria-label={t("versions")}
						disabled={!!draft}
						value={shown.rev}
						onChange={(e) => choose(+e.target.value === newest.rev ? undefined : +e.target.value)}
					>
						{[...history].reverse().map((v) => (
							<option key={v.rev} value={v.rev}>
								{t("versions")} {v.rev}
								{v.rev === newest.rev ? ` (${t("latest")})` : ""}
							</option>
						))}
					</select>
				)}
				{props.open && (
					<button type="button" aria-label={t("open")} title={t("open")} onClick={props.open}>
						<OpenInFullIcon />
					</button>
				)}
			</div>
			<Boundary key={shown.rev} fallback={t("error")}>
				<Editor
					{...props}
					shown={shown}
					latest={newest.rev}
					draft={draft?.values}
					change={(values) => setDraft({ base: shown, values })}
					reset={reset}
					stale={stale}
				/>
			</Boundary>
		</section>
	);
}
function Editor({
	shown,
	latest,
	draft,
	change,
	reset,
	stale,
	held,
	workspace,
	thing,
}: Frame & {
	shown: Revision;
	latest: number;
	draft: Values | undefined;
	change: (v: Values) => void;
	reset: () => void;
	stale: boolean;
}) {
	const { t } = useMessages(messages);
	const edit = held.can.write;
	const action = useAction(held);
	const { content } = shown;
	const program = useMemo(() => compile(content.source), [content.source]);
	const values = draft ?? inputs(program, content.values);
	const [ask, toggle] = useState(false);
	const [source, modify] = useState<string>();
	const sourceChanged = source !== undefined && source !== content.source;
	const older = shown.rev !== latest;
	const save = async () => {
		if (!edit || stale) return;
		const data = {
			...content,
			source: source ?? content.source,
			values: sourceChanged ? "{}" : JSON.stringify(values),
		};
		const result = await action.run((ctx) => edit.save({ base: latest, content: data }, ctx));
		if (result.kind === "done") {
			modify(undefined);
			reset();
		}
	};
	return (
		<>
			<div className={css.body}>
				<Blocks
					program={program}
					state={values}
					set={(key, v) => {
						if (!action.pending && !sourceChanged) change({ ...values, [key]: v });
					}}
				/>
				{source !== undefined && (
					<label>
						{t("blank")}
						<textarea
							value={source}
							rows={8}
							onChange={(e) => {
								modify(e.target.value);
								if (!draft) change(values);
							}}
						/>
					</label>
				)}
				{stale && <small role="alert">{t("stale")}</small>}
				{ask && <FollowUp workspace={workspace} panel={thing} rev={shown.rev} values={values} />}
				<ErrorLine text={action.error} />
			</div>
			<div className={css.footer}>
				<div className={css.actions}>
					<button type="button" aria-expanded={ask} onClick={() => toggle(!ask)}>
						{t("ask")}
					</button>
					{edit && !draft && !older && (
						<button
							type="button"
							aria-pressed={source !== undefined}
							onClick={() => modify(source === undefined ? content.source : undefined)}
						>
							{t("source")}
						</button>
					)}
				</div>
				<div className={css.actions}>
					{draft && !stale && <small>{t("local")}</small>}
					{(draft || older) && (
						<button
							type="button"
							disabled={action.pending}
							onClick={() => {
								modify(undefined);
								reset();
							}}
						>
							{stale || older ? t("reload") : t("reset")}
						</button>
					)}
					{edit && !stale && (draft || older) && (
						<button type="button" className={css.primary} disabled={action.pending} onClick={save}>
							{older ? t("restore") : t("share")}
						</button>
					)}
				</div>
			</div>
		</>
	);
}

// Only insert after an explicit click. Never send or execute an agent request.
const composers = new Map<WorkspaceId, Set<ComposerButtonProps>>();
function requestDraft(workspace: WorkspaceId, message: string) {
	const set = composers.get(workspace);
	const target = set?.size === 1 ? [...set][0] : undefined;
	if (!target) return false;
	target.insert(`\n${message}\n`);
	target.focus();
	return true;
}
function Bridge(props: ComposerButtonProps) {
	useEffect(() => {
		const { session, conversation } = props.where;
		if (!session || conversation !== ROOT_MAIN) return;
		const set = composers.get(session) ?? new Set<ComposerButtonProps>();
		set.add(props);
		composers.set(session, set);
		return () => {
			set.delete(props);
			if (!set.size) composers.delete(session);
		};
	}, [props]);
	const { session, conversation } = props.where;
	return session && conversation ? (
		<LivePreview key={`${session}/${conversation}`} session={session} conversation={conversation} />
	) : null;
}
function FollowUp({
	workspace,
	panel,
	rev,
	values,
}: {
	workspace: WorkspaceId;
	panel: PanelId;
	rev: number;
	values: Values;
}) {
	const { t } = useMessages(messages);
	const [intent, set] = useState(t("prompt"));
	const [copied, mark] = useState(false);
	const message = `${intent}\n${JSON.stringify({ panel, rev, values })}`;
	const [manual, show] = useState(false);
	const insert = async () => {
		const set = composers.get(workspace);
		const target = set?.size === 1 ? [...set][0] : undefined;
		if (target) {
			target.insert(`\n${message}\n`);
			target.focus();
			return;
		}
		try {
			await navigator.clipboard.writeText(message);
			mark(true);
		} catch {
			show(true);
		}
	};
	return (
		<div className={css.stack}>
			<div className={css.actions}>
				{(["prompt", "adjust", "refresh"] as const).map((k) => (
					<button
						type="button"
						key={k}
						onClick={() => {
							set(t(k));
							mark(false);
						}}
					>
						{t(k)}
					</button>
				))}
			</div>
			<textarea
				aria-label={t("ask")}
				value={intent}
				onChange={(e) => {
					mark(false);
					set(e.target.value);
				}}
			/>
			<small>{t("review")}</small>
			<code>{JSON.stringify({ panel, rev, values })}</code>
			{manual && <textarea readOnly value={message} aria-label={t("copy")} />}
			<button type="button" onClick={insert} disabled={!intent.trim()}>
				{copied ? t("copied") : composers.get(workspace)?.size === 1 ? t("draft") : t("copy")}
			</button>
		</div>
	);
}
