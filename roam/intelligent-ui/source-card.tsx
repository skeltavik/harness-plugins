import type { SessionId } from "@earendil-works/pi-roam/v1";
import { useHeld, useMessages } from "@earendil-works/pi-roam/v1/web";
import { TerminalsPane } from "@earendil-works/pi-roam/v1/web/terminals";
import { type ItemCall, useSessionSide } from "@earendil-works/pi-roam/v1/web/transcript";
import { useState } from "react";
import { type CloudData, Connected, type SceneData, type Snapshot, type TerminalData } from "./connected.ts";
import { messages } from "./messages.ts";
import css from "./panel.module.css";

type Draft = (session: SessionId, message: string) => boolean;
export function ConnectedCard({ call, draft }: { call: ItemCall; draft: Draft }) {
	const ref = call.subject ?? call.details;
	const key =
		ref && typeof ref === "object" && !Array.isArray(ref) && typeof ref.key === "number" ? ref.key : undefined;
	const state = useHeld(Connected, key ? { key, session: call.session } : undefined, ["snapshot"]);
	const data = state.kind === "ready" ? state.held.data.snapshot : null;
	const { t } = useMessages(messages);
	if (!key || !data) return <small>{key && state.kind === "loading" ? t("loading") : t("error")}</small>;
	return (
		<SourceBody
			snapshot={data.snapshot}
			revision={data.revision}
			insert={(message) => draft(call.session, message)}
			target={key}
		/>
	);
}
export function SourceBody({
	snapshot,
	revision,
	insert,
	target,
}: {
	snapshot: Snapshot;
	revision: number;
	insert: (message: string) => boolean;
	target: number;
}) {
	const { t } = useMessages(messages);
	const [manual, set] = useState(false);
	const heading =
		snapshot.kind === "cloudflare" ? t("workers") : snapshot.kind === "terminal" ? t("terminal") : t("viewport");
	const message = `${t("connectedDraft")} ${JSON.stringify({ provider: snapshot.kind, refresh: target })}`;
	return (
		<section className={css.panel} aria-label={heading}>
			<div className={css.header}>
				<h3>{heading}</h3>
				<small>
					{t("versions")} {revision}
				</small>
			</div>
			<div className={css.body}>
				{snapshot.kind === "cloudflare" ? (
					<Workers data={snapshot} />
				) : snapshot.kind === "blender" ? (
					<Scene data={snapshot} />
				) : (
					<Windows data={snapshot} />
				)}
				{manual && <textarea readOnly value={message} aria-label={t("copy")} />}
			</div>
			<div className={css.footer}>
				<small>
					{t("updated")}: {new Date(snapshot.at).toLocaleString()}
				</small>
				<button type="button" onClick={() => set(!insert(message))}>
					{t("renew")}
				</button>
			</div>
		</section>
	);
}
function Workers({ data }: { data: CloudData }) {
	const { t } = useMessages(messages);
	const [sort, order] = useState<"requests" | "errors" | "cpu">("requests");
	const [filter, find] = useState("");
	const rows = data.workers
		.filter((w) => w.name.toLowerCase().includes(filter.toLowerCase()))
		.sort((a, b) => (b[sort] ?? -1) - (a[sort] ?? -1));
	const highest = Math.max(1, ...rows.map((r) => r[sort] ?? 0));
	const number = (n: number | null) => (n === null ? "—" : n.toLocaleString());
	const controls = { requests: t("traffic"), errors: t("errors"), cpu: t("cpu") };
	return (
		<>
			<div className={css.pair}>
				<small>
					{new Date(data.since).toLocaleString()} – {new Date(data.at).toLocaleString()}
				</small>
				<input
					type="search"
					aria-label={t("filter")}
					placeholder={t("filter")}
					value={filter}
					onChange={(e) => find(e.target.value)}
				/>
			</div>
			<div className={css.actions}>
				{(["requests", "errors", "cpu"] as const).map((key) => (
					<button type="button" key={key} aria-pressed={key === sort} onClick={() => order(key)}>
						{controls[key]}
					</button>
				))}
			</div>
			<figure>
				{rows.length === 0 && <small>{t("empty")}</small>}
				{rows.map((w) => (
					<div key={w.name} className={css.bar}>
						<span>{w.name}</span>
						<div className={css.track}>
							<div style={{ inlineSize: `${((w[sort] ?? 0) / highest) * 100}%` }} />
						</div>
						<span>{number(w[sort])}</span>
					</div>
				))}
			</figure>
			<div className={css.scroll}>
				<table>
					<thead>
						<tr>
							<th>Worker</th>
							<th>{t("traffic")}</th>
							<th>{t("errors")}</th>
							<th>{t("rate")}</th>
							<th>{t("cpu")}</th>
						</tr>
					</thead>
					<tbody>
						{rows.map((w) => (
							<tr key={w.name}>
								<td>{w.name}</td>
								<td>{number(w.requests)}</td>
								<td>{number(w.errors)}</td>
								<td>
									{w.requests && w.errors !== null ? `${((w.errors / w.requests) * 100).toFixed(2)}%` : "—"}
								</td>
								<td>{number(w.cpu)}</td>
							</tr>
						))}
					</tbody>
				</table>
			</div>
			<small>{t("missing")}</small>
		</>
	);
}
function Scene({ data }: { data: SceneData }) {
	const { t } = useMessages(messages);
	const [filter, find] = useState("");
	const [zoom, set] = useState(false);
	const rows = data.objects.filter((x) => x.toLowerCase().includes(filter.toLowerCase()));
	return (
		<>
			<p>{data.scene}</p>
			<div className={css.scroll}>
				<button
					className={css.picture}
					type="button"
					aria-pressed={zoom}
					aria-label={zoom ? t("fit") : t("zoom")}
					onClick={() => set(!zoom)}
				>
					<img alt={t("viewport")} src={`data:image/png;base64,${data.png}`} />
				</button>
			</div>
			<div className={css.pair}>
				<h4>
					{t("inventory")} ({rows.length})
				</h4>
				<input
					type="search"
					aria-label={t("filter")}
					placeholder={t("filter")}
					value={filter}
					onChange={(e) => find(e.target.value)}
				/>
			</div>
			<div className={css.scroll}>
				{rows.length === 0 && <small>{t("empty")}</small>}
				{rows.map((row) => {
					const [name, ...info] = row.split(" | ");
					return (
						<details key={row}>
							<summary>
								{name} ({info[0]})
							</summary>
							<p>{info.slice(1).join("\n")}</p>
						</details>
					);
				})}
			</div>
		</>
	);
}
function Windows({ data }: { data: TerminalData }) {
	const side = useSessionSide();
	const { t } = useMessages(messages);
	return (
		<>
			{!data.windows.length && <p>{t("empty")}</p>}
			{data.windows.map((w) => (
				<div key={w.terminal} className={css.pair}>
					<div>
						<strong>
							#{w.window} {w.name}
						</strong>
						<br />
						<small>
							{w.running ? t("running") : t("ended")} {w.exit ?? ""}
						</small>
					</div>
					<button type="button" disabled={!side} onClick={() => side?.open(TerminalsPane, w.terminal)}>
						{t("live")}
					</button>
				</div>
			))}
			<small>{t("access")}</small>
		</>
	);
}
