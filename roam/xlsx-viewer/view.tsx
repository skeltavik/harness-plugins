import { Button, Checkbox, Dropdown, IconButton, Search, Stack, Table, Tabs, Text } from "@earendil-works/elanor-react";
import {
	ArrowDownwardIcon,
	ArrowUpwardIcon,
	ChevronLeftIcon,
	ChevronRightIcon,
	CloseIcon,
	MenuIcon,
	RestartAltIcon,
	useMessages,
} from "@earendil-works/pi-roam/v1/web";
import { useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { messages } from "./messages.ts";
import css from "./view.module.css";
import { type Book, type Cell, letter, type Row, type Sheet, SizeLimit } from "./workbook.ts";

function Picker({
	label,
	value,
	items,
	choose,
	compact = false,
}: {
	label: string;
	value: number;
	items: { value: number; label: string }[];
	choose: (n: number) => void;
	compact?: boolean;
}) {
	return (
		<Dropdown.Root<number>
			items={items}
			value={value}
			onValueChange={(n) => {
				if (n != null) choose(n);
			}}
		>
			<Dropdown.Trigger
				aria-label={label}
				title={label}
				density="compact"
				variant={compact ? "ghost" : "default"}
				className={compact ? css.picker : css.column}
			>
				{compact ? (
					<MenuIcon />
				) : (
					<>
						<Dropdown.Value className={css.clip} />
						<Dropdown.Icon />
					</>
				)}
			</Dropdown.Trigger>
			<Dropdown.Portal>
				<Dropdown.Positioner>
					<Dropdown.Popup>
						<Dropdown.List>
							{items.map((item) => (
								<Dropdown.Item key={item.value} value={item.value}>
									<Dropdown.ItemText>{item.label}</Dropdown.ItemText>
									<Dropdown.ItemIndicator />
								</Dropdown.Item>
							))}
						</Dropdown.List>
					</Dropdown.Popup>
				</Dropdown.Positioner>
			</Dropdown.Portal>
		</Dropdown.Root>
	);
}

export function Workbook({ book }: { book: Book }) {
	const { locale, t } = useMessages(messages),
		[index, setIndex] = useState(0);
	const body = useRef<HTMLDivElement>(null),
		tabs = useRef<HTMLDivElement>(null);
	const sheet = useMemo(() => {
		try {
			return book.read(index, locale ?? navigator.language);
		} catch (e) {
			return e instanceof SizeLimit ? ("large" as const) : ("bad" as const);
		}
	}, [book, index, locale]);
	useLayoutEffect(() => {
		const node = body.current,
			host = node?.closest<HTMLElement>("[data-files-shown]");
		if (!node || !host) return;
		const resize = () => {
			const size = host.clientHeight;
			if (size) node.style.blockSize = `${Math.max(240, size - 2)}px`;
		};
		const observer = new ResizeObserver(resize);
		observer.observe(host);
		resize();
		return () => observer.disconnect();
	}, []);
	useLayoutEffect(() => {
		tabs.current?.querySelectorAll('[role="tab"]')[index]?.scrollIntoView({ block: "nearest", inline: "nearest" });
	}, [index]);
	return (
		<div ref={body} className={css.book}>
			<Stack direction="row" align="center" gap="xSmall" className={css.top}>
				<Picker
					compact
					label={t("choose")}
					value={index}
					items={book.names.map((label, value) => ({ label, value }))}
					choose={setIndex}
				/>
				<Tabs.Root ref={tabs} className={css.tabs} value={index} onValueChange={(v) => setIndex(Number(v))}>
					<Tabs.List aria-label={t("sheets")}>
						{book.names.map((name, i) => (
							<Tabs.Tab key={name} value={i}>
								{name}
							</Tabs.Tab>
						))}
						<Tabs.Indicator />
					</Tabs.List>
				</Tabs.Root>
			</Stack>
			{typeof sheet === "string" ? (
				<div role="alert" className={css.note}>
					{t(sheet)}
				</div>
			) : !sheet.rows.length ? (
				<div className={css.note}>{t("empty")}</div>
			) : (
				<Grid key={index} sheet={sheet} name={book.names[index]} />
			)}
		</div>
	);
}

type Selection = { address: string; cell: Cell };
type Sort = { column: number; direction: 1 | -1 };
function Grid({ sheet, name }: { sheet: Sheet; name: string }) {
	const headerId = useId();
	const { t, locale } = useMessages(messages),
		[header, setHeader] = useState(sheet.header),
		[sort, setSort] = useState<Sort>(),
		[page, setPage] = useState(0);
	const [query, setQuery] = useState(""),
		[column, setColumn] = useState(0),
		[detail, setDetail] = useState<Selection>();
	const table = useRef<HTMLDivElement>(null);
	const { columns, rows, widths } = sheet;
	const nf = useMemo(() => new Intl.NumberFormat(locale), [locale]),
		fmt = nf.format;
	const heading = (c: number) => (header ? rows[0].cells.get(c)?.text : undefined);
	const label = (c: number) => (heading(c) ? `${letter(c)} · ${heading(c)}` : letter(c));
	const limit = Math.max(1, Math.min(100, Math.floor(2400 / columns.length)));
	const filtered = useMemo(() => {
		const needle = query.trim().toLocaleLowerCase(locale);
		const matches = (value?: Cell) => value?.text.toLocaleLowerCase(locale).includes(needle);
		const shown = rows
			.slice(header ? 1 : 0)
			.filter(
				(r) => !needle || (column ? matches(r.cells.get(column)) : Array.from(r.cells.values()).some(matches)),
			);
		if (sort) {
			const collator = new Intl.Collator(locale, {
				numeric: true,
				sensitivity: "base",
			});
			shown.sort((a: Row, b: Row) => {
				const x = a.cells.get(sort.column),
					y = b.cells.get(sort.column);
				if (!x || !y) return Number(!x) - Number(!y);
				return (
					sort.direction *
					(x.number !== undefined && y.number !== undefined
						? x.number - y.number
						: collator.compare(x.text, y.text))
				);
			});
		}
		return shown;
	}, [rows, column, sort, query, header, locale]);
	const count = filtered.length,
		offset = page * limit,
		subset = filtered.slice(offset, offset + limit);
	function jump(p = 0) {
		setPage(p);
		setDetail(undefined);
		if (table.current) table.current.scrollTop = 0;
	}
	function order(c: number) {
		setSort(
			sort?.column !== c
				? { column: c, direction: 1 }
				: sort.direction === 1
					? { column: c, direction: -1 }
					: undefined,
		);
		jump();
	}
	function reset() {
		setQuery("");
		setColumn(0);
		setHeader(sheet.header);
		setSort(undefined);
		jump();
	}
	const dirty = !!(sort || query || column || header !== sheet.header);
	return (
		<>
			<Stack direction="row" wrap="wrap" align="center" gap="small" className={css.bar}>
				<Search
					rootClassName={css.search}
					density="compact"
					value={query}
					aria-label={t("search")}
					placeholder={t("search")}
					onValueChange={(value) => {
						setQuery(value);
						jump();
					}}
				/>
				<Picker
					label={t("column")}
					value={column}
					items={[{ value: 0, label: t("all") }, ...columns.map((c) => ({ value: c, label: label(c) }))]}
					choose={(c) => {
						setColumn(c);
						jump();
					}}
				/>
				<label htmlFor={headerId} className={css.check}>
					<Checkbox.Root
						id={headerId}
						checked={header}
						onCheckedChange={(v) => {
							setHeader(v);
							jump();
						}}
					>
						<Checkbox.Indicator />
					</Checkbox.Root>
					{t("header")}
				</label>
				<IconButton
					hierarchy="tertiary"
					density="compact"
					aria-label={t("reset")}
					title={t("reset")}
					disabled={!dirty}
					onClick={reset}
				>
					<RestartAltIcon />
				</IconButton>
			</Stack>
			<Table.Container ref={table} className={css.scroller}>
				<Table.Root aria-label={name} className={css.table}>
					<Table.Head>
						<Table.Row>
							<Table.HeaderCell scope="col" className={css.index}>
								{t("row")}
							</Table.HeaderCell>
							{columns.map((c) => {
								const width =
									widths.get(c) ??
									Math.min(
										310,
										Math.max(
											114,
											...rows.slice(0, 40).map((r) => (r.cells.get(c)?.text.length ?? 0) * 7 + 38),
										),
									);
								return (
									<Table.HeaderCell
										scope="col"
										style={{ minInlineSize: width, maxInlineSize: width }}
										key={c}
										aria-sort={
											sort?.column === c ? (sort.direction === 1 ? "ascending" : "descending") : "none"
										}
									>
										<Button
											hierarchy="tertiary"
											density="compact"
											className={css.heading}
											title={label(c)}
											aria-label={t("sort", label(c))}
											onClick={() => order(c)}
											iconEnd={
												sort?.column === c ? (
													sort.direction === 1 ? (
														<ArrowUpwardIcon />
													) : (
														<ArrowDownwardIcon />
													)
												) : undefined
											}
										>
											<span className={css.letter}>{letter(c)}</span>
											<span className={css.clip}>{heading(c)}</span>
										</Button>
									</Table.HeaderCell>
								);
							})}
						</Table.Row>
					</Table.Head>
					<Table.Body>
						{subset.map((r) => (
							<Table.Row key={r.id}>
								<Table.HeaderCell scope="row" className={css.index}>
									{fmt(r.id)}
								</Table.HeaderCell>
								{columns.map((c) => {
									const cell = r.cells.get(c),
										address = letter(c) + r.id;
									return (
										<Table.Cell key={c} data-number={cell?.number !== undefined || undefined}>
											{cell && (
												<Button
													hierarchy="tertiary"
													density="compact"
													className={css.cell}
													dir="auto"
													type="button"
													title={cell.text}
													aria-pressed={detail?.address === address}
													onClick={() =>
														setDetail(detail?.address === address ? undefined : { address, cell })
													}
												>
													<span className={css.clip}>{cell.text}</span>
												</Button>
											)}
										</Table.Cell>
									);
								})}
							</Table.Row>
						))}
					</Table.Body>
				</Table.Root>
				{!count && <div className={css.note}>{t("none")}</div>}
			</Table.Container>
			{detail && (
				<section aria-label={t("detail")} className={css.detail}>
					<b>{detail.address}</b>
					<div dir="auto">
						{detail.cell.text}
						{detail.cell.formula && detail.cell.text !== `=${detail.cell.formula}` && (
							<div>
								<b>{t("formula")}</b> <code>={detail.cell.formula}</code>
							</div>
						)}
					</div>
					<IconButton
						hierarchy="tertiary"
						density="compact"
						aria-label={t("close")}
						onClick={() => setDetail(undefined)}
					>
						<CloseIcon />
					</IconButton>
				</section>
			)}
			<Stack direction="row" align="center" gap="xSmall" wrap="wrap" className={css.foot}>
				<Text className={css.meta}>
					{query ? t("result", fmt(count), fmt(rows.length - Number(header))) : t("read")}
				</Text>
				<IconButton
					className={css.direction}
					hierarchy="tertiary"
					density="compact"
					aria-label={t("previous")}
					disabled={!page}
					onClick={() => jump(page - 1)}
				>
					<ChevronLeftIcon />
				</IconButton>
				<output>{t("range", fmt(count ? offset + 1 : 0), fmt(offset + subset.length), fmt(count))}</output>
				<IconButton
					className={css.direction}
					hierarchy="tertiary"
					density="compact"
					aria-label={t("next")}
					disabled={offset + limit >= count}
					onClick={() => jump(page + 1)}
				>
					<ChevronRightIcon />
				</IconButton>
			</Stack>
		</>
	);
}
