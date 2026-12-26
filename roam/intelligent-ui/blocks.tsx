// biome-ignore-all lint/suspicious/noArrayIndexKey: Positions are stable identities within an immutable revision. The whole tree remounts on version change.
import { useMessages } from "@earendil-works/pi-roam/v1/web";
import { useState } from "react";
import { type Block, type Control, calculate, type Program, type Values, valid } from "./language.ts";
import { messages } from "./messages.ts";
import css from "./panel.module.css";

const basic = new Intl.NumberFormat(undefined, { maximumFractionDigits: 4 });
function display(n: number, unit = "") {
	if (!Number.isFinite(n)) return "—";
	if (/^(EUR|USD|GBP|JPY|CAD|AUD|CHF|INR)$/.test(unit))
		return new Intl.NumberFormat(undefined, { style: "currency", currency: unit }).format(n);
	return (n !== 0 && Math.abs(n) < 0.0001 ? n.toExponential(3) : basic.format(n)) + (unit ? ` ${unit}` : "");
}
type Change = (id: string, v: number) => void;
function Input({ c, v, set }: { c: Control; v: number; set: Change }) {
	const { t } = useMessages(messages);
	const [raw, edit] = useState<string>();
	const change = (value: number) => {
		if (valid(c, value)) set(c.id, value);
	};
	if (c.kind === "Select")
		return (
			<label className={css.pair}>
				{c.label}
				<select value={v} onChange={(e) => change(Number(e.target.value))}>
					{c.options.map((label, i) => (
						<option key={i} value={i}>
							{label}
						</option>
					))}
				</select>
			</label>
		);
	if (c.kind === "Check")
		return (
			<label className={css.check}>
				<input type="checkbox" checked={!!v} onChange={(e) => change(Number(e.target.checked))} />
				{c.label}
			</label>
		);
	const limits = { min: c.min, max: c.max, step: c.step };
	const bad = raw !== undefined && (raw === "" || !valid(c, Number(raw)));
	return (
		<div>
			<label className={css.pair}>
				{c.label}
				<input
					type="number"
					{...limits}
					value={raw ?? v}
					aria-invalid={bad}
					onBlur={() => edit(undefined)}
					onChange={(e) => {
						edit(e.target.value);
						change(e.target.valueAsNumber);
					}}
				/>
			</label>
			{bad && (
				<small role="alert">
					{t("invalid")} {c.min} – {c.max} ({c.step})
				</small>
			)}
			{c.kind === "Slider" && (
				<input
					aria-label={c.label}
					type="range"
					{...limits}
					value={v}
					onChange={(e) => change(e.target.valueAsNumber)}
				/>
			)}
		</div>
	);
}
type Series = Extract<Block, { kind: "Bars" | "Line" }>;
function Chart({ b, state }: { b: Series; state: Values }) {
	const { t } = useMessages(messages);
	const numbers = b.values.map((x) => calculate(x, state));
	const [selected, pick] = useState(numbers.length - 1);
	const index = Math.min(numbers.length - 1, selected);
	if (!numbers.every(Number.isFinite))
		return (
			<div>
				{b.label}: {t("undefined")}
			</div>
		);
	const peak = Math.max(1e-100, ...numbers.map(Math.abs));
	const ratios = numbers.map((n) => n / peak);
	const lo = Math.min(0, ...ratios),
		hi = Math.max(0, ...ratios);
	const ratio = (n: number) => (n - lo) / (hi - lo || 1);
	const zero = ratio(0);
	if (b.kind === "Bars")
		return (
			<figure>
				<figcaption>{b.label}</figcaption>
				{numbers.map((n, i) => (
					<div key={i} className={css.bar}>
						<span>{b.labels[i]}</span>
						<div className={css.track}>
							<div
								style={{
									marginInlineStart: `${Math.min(zero, ratio(ratios[i]!)) * 100}%`,
									inlineSize: `${Math.abs(ratio(ratios[i]!) - zero) * 100}%`,
								}}
							/>
						</div>
						<span>{display(n, b.unit)}</span>
					</div>
				))}
			</figure>
		);
	const x = (i: number) => 10 + (i * 480) / (numbers.length - 1),
		y = (i: number) => 120 - 110 * ratio(ratios[i]!);
	return (
		<figure>
			<figcaption className={css.pair}>
				{b.label}
				<span>
					{b.labels[index]}: {display(numbers[index]!, b.unit)}
				</span>
			</figcaption>
			<svg
				role="img"
				aria-label={b.label}
				viewBox="0 0 500 135"
				className={css.line}
				onPointerMove={(e) => {
					const box = e.currentTarget.getBoundingClientRect();
					const fraction = (((e.clientX - box.left) / box.width) * 500 - 10) / 480;
					pick(Math.max(0, Math.min(numbers.length - 1, Math.round(fraction * (numbers.length - 1)))));
				}}
			>
				<title>{b.label}</title>
				{[10, 65, 120].map((h) => (
					<path key={h} className={css.grid} d={`M10 ${h} H490`} />
				))}
				<polyline
					fill="none"
					stroke="currentColor"
					strokeWidth="3"
					points={numbers.map((_, i) => `${x(i)},${y(i)}`).join(" ")}
				/>
				<circle cx={x(index)} cy={y(index)} r="6" fill="currentColor" />
			</svg>
			<input
				type="range"
				aria-label={b.label}
				min={0}
				max={numbers.length - 1}
				value={index}
				aria-valuetext={`${b.labels[index]}: ${display(numbers[index]!, b.unit)}`}
				onChange={(e) => pick(e.target.valueAsNumber)}
			/>
			<div className={css.pair}>
				<small>{b.labels[0]}</small>
				<small>{b.labels.at(-1)}</small>
			</div>
			<details>
				<summary>{t("more")}</summary>
				{numbers.map((n, i) => (
					<div className={css.pair} key={i}>
						{b.labels[i]}
						<span>{display(n, b.unit)}</span>
					</div>
				))}
			</details>
		</figure>
	);
}
function Locator({ b }: { b: Extract<Block, { kind: "Map" }> }) {
	const { t } = useMessages(messages);
	const [selected, pick] = useState(0);
	const points = b.points;
	const mid = (Math.min(...points.map((p) => p.lat)) + Math.max(...points.map((p) => p.lat))) / 2;
	const xs = points.map((p) => p.lon * Math.cos((mid * Math.PI) / 180)),
		ys = points.map((p) => p.lat);
	const center = (v: number[]) => (Math.min(...v) + Math.max(...v)) / 2;
	const scale = Math.min(
		440 / Math.max(0.001, Math.max(...xs) - Math.min(...xs)),
		160 / Math.max(0.001, Math.max(...ys) - Math.min(...ys)),
	);
	const point = points[selected] ?? points[0]!;
	return (
		<figure>
			<figcaption>
				{point.name} ({point.lat}°, {point.lon}°)
			</figcaption>
			<svg role="img" aria-label={t("map")} viewBox="0 0 500 215" className={css.line}>
				<title>{t("map")}</title>
				{Array.from({ length: 9 }, (_, i) => (
					<path key={i} d={`M${50 + i * 50} 0 V215 M0 ${i * 50} H500`} className={css.grid} />
				))}
				{points.map((p, i) => (
					<g
						key={i}
						transform={`translate(${250 + (xs[i]! - center(xs)) * scale} ${108 - (p.lat - mid) * scale})`}
					>
						<circle r={i === selected ? 17 : 12} fill="currentColor" opacity={i === selected ? 1 : 0.65} />
						<text textAnchor="middle" y="5" className={css.marker}>
							{i + 1}
						</text>
					</g>
				))}
			</svg>
			<div className={css.actions}>
				{points.map((p, i) => (
					<button type="button" aria-pressed={i === selected} key={i} onClick={() => pick(i)}>
						{i + 1}. {p.name}
					</button>
				))}
			</div>
			<small>{t("map")}</small>
		</figure>
	);
}
export function Blocks({ program, state, set }: { program: Program; state: Values; set: Change }) {
	return (
		<div className={css.stack}>
			{program.blocks.map((b, i) => {
				switch (b.kind) {
					case "Heading":
						return <h4 key={i}>{b.text}</h4>;
					case "Text":
						return <p key={i}>{b.text}</p>;
					case "Metric":
						return (
							<div key={i} className={css.metric}>
								<span>{b.label}</span>
								<output>{display(calculate(b.value, state), b.unit)}</output>
							</div>
						);
					case "Table":
						return (
							<div className={css.scroll} key={i}>
								<table>
									<thead>
										<tr>
											{b.headers.map((x, j) => (
												<th key={j} scope="col">
													{x}
												</th>
											))}
										</tr>
									</thead>
									<tbody>
										{b.rows.map((row, j) => (
											<tr key={j}>
												{row.map((x, k) => (
													<td key={k}>{x.k === "Str" ? x.v : display(calculate(x, state))}</td>
												))}
											</tr>
										))}
									</tbody>
								</table>
							</div>
						);
					case "Line":
					case "Bars":
						return <Chart b={b} state={state} key={i} />;
					case "Flow":
						return (
							<ol className={css.flow} key={i}>
								{b.labels.map((x, j) => (
									<li key={j}>{x}</li>
								))}
							</ol>
						);
					case "Map":
						return <Locator b={b} key={i} />;
					case "Number":
					case "Check":
					case "Slider":
					case "Select":
						return <Input key={i} c={b} v={state[b.id] ?? b.initial} set={set} />;
					default:
						return null;
				}
			})}
		</div>
	);
}
