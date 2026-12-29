import { partsOf, SizeLimit } from "./archive.ts";

export { maxBytes, SizeLimit } from "./archive.ts";
export type Cell = { text: string; number?: number; formula?: string };
export type Row = { id: number; cells: Map<number, Cell> };
export type Sheet = {
	rows: Row[];
	columns: number[];
	widths: Map<number, number>;
	header: boolean;
};
export type Book = {
	names: string[];
	read: (index: number, locale: string) => Sheet;
};

// Read only workbook XML. Do not fetch relationships, images or linked data.
function parse(bytes: Uint8Array) {
	if (!bytes) throw Error("Missing part");
	const s = new TextDecoder(bytes[0] === 255 || bytes[0] === 254 ? "utf-16" : "utf-8").decode(bytes);
	if (/<!DOCTYPE/i.test(s)) throw Error("DTD");
	const doc = new DOMParser().parseFromString(s, "application/xml");
	if (doc.querySelector("parsererror")) throw Error("XML");
	return doc.documentElement;
}
function all(node: Element, tag: string) {
	return Array.from(node.getElementsByTagNameNS("*", tag));
}
function words(node: Element) {
	return all(node, "t")
		.filter((x) => x.parentElement?.localName !== "rPh")
		.map((x) => x.textContent)
		.join("");
}
function col(s: string) {
	let n = 0;
	for (const c of s.toUpperCase()) n = n * 26 + c.charCodeAt(0) - 64;
	return n;
}
export function letter(n: number) {
	let s = "";
	while (n > 0) {
		n--;
		s = String.fromCharCode(65 + (n % 26)) + s;
		n = Math.floor(n / 26);
	}
	return s;
}
const builtin: Record<number, string> = {
	1: "0",
	2: "0.00",
	3: "#,##0",
	4: "#,##0.00",
	9: "0%",
	10: "0.00%",
	14: "m/d/yy",
	15: "d-mmm-yy",
	16: "d-mmm",
	17: "mmm-yy",
	18: "h:mm AM/PM",
	19: "h:mm:ss AM/PM",
	20: "h:mm",
	21: "h:mm:ss",
	22: "m/d/yy h:mm",
	45: "mm:ss",
	47: "mmss.0",
};
function styles(xml?: Uint8Array) {
	if (!xml) return [];
	const root = parse(xml),
		custom = new Map(
			all(root, "numFmt").map((el) => [Number(el.getAttribute("numFmtId")), el.getAttribute("formatCode") ?? ""]),
		);
	const xf = all(root, "cellXfs")[0];
	if (!xf) return [];
	return all(xf, "xf").map((el) => {
		const id = Number(el.getAttribute("numFmtId"));
		return custom.get(id) ?? builtin[id] ?? "";
	});
}
function formatter(locale: string, format: string, base1904: boolean) {
	const pattern = format
		.split(";")[0]
		.replace(/"[^"]*"|\\.|\[[^\]]*\]/g, "")
		.toLowerCase();
	const date = /[yd]/.test(pattern),
		clock = /[hs]/.test(pattern);
	if ((date || clock) && !format.includes("[h]")) {
		const fmt = new Intl.DateTimeFormat(locale, {
			timeZone: "UTC",
			dateStyle: date ? "short" : undefined,
			timeStyle: clock ? (pattern.includes("s") ? "medium" : "short") : undefined,
		});
		return (n: number) => {
			const d = new Date(
				Date.UTC(base1904 ? 1904 : 1899, base1904 ? 0 : 11, base1904 ? 1 : n < 60 ? 31 : 30) +
					Math.round(n * 86400000),
			);
			return Number.isNaN(d.getTime()) ? String(n) : fmt.format(d);
		};
	}
	const currency = format.includes("€")
		? "EUR"
		: format.includes("£")
			? "GBP"
			: format.includes("¥")
				? "JPY"
				: /\$(?!-)/.test(format)
					? "USD"
					: undefined;
	const fraction = pattern.match(/\.([0#]+)/)?.[1];
	const digits = fraction?.length ?? (pattern === "0" || pattern === "0%" || pattern === "#,##0" ? 0 : undefined);
	const common = {
		style: currency ? "currency" : pattern.includes("%") ? "percent" : "decimal",
		currency,
		useGrouping: pattern.includes(",") || !!currency,
	} as const;
	const fmt = new Intl.NumberFormat(locale, {
		...common,
		...(digits !== undefined
			? {
					maximumFractionDigits: Math.min(20, digits),
					minimumFractionDigits: Math.min(20, fraction?.replaceAll("#", "").length ?? 0),
				}
			: { maximumSignificantDigits: 15 }),
		minimumIntegerDigits: /^0+$/.test(pattern) ? Math.min(21, pattern.length) : 1,
	});
	return (n: number) => fmt.format(n);
}
function readSheet(xml: Uint8Array, shared: string[], formats: string[], base1904: boolean, locale: string): Sheet {
	const root = parse(xml),
		rows: Row[] = [],
		seen = new Set<number>(),
		widths = new Map<number, number>(),
		hidden = new Set<number>();
	const cache = new Map<number, (n: number) => string>();
	let count = 0,
		total = 0,
		lastRow = 0;
	for (const c of all(root, "col")) {
		const lo = Number(c.getAttribute("min")),
			hi = Number(c.getAttribute("max"));
		if (lo < 1 || hi > 16384 || hi < lo) continue;
		total += hi - lo + 1;
		if (total > 100000) throw new SizeLimit();
		for (let k = lo; k <= hi; k++) {
			if (c.getAttribute("hidden") === "1") hidden.add(k);
			const w = Number(c.getAttribute("width"));
			if (w > 0) widths.set(k, Math.max(92, Math.min(w * 7.5 + 14, 380)));
		}
	}
	const data = all(root, "sheetData")[0];
	if (!data) throw Error("Sheet");
	for (const row of data.children) {
		if (row.localName !== "row") continue;
		lastRow = Number(row.getAttribute("r")) || lastRow + 1;
		if (row.getAttribute("hidden") === "1") continue;
		const cells = new Map<number, Cell>();
		let k = 0;
		for (const c of row.children) {
			if (c.localName !== "c") continue;
			if (++count > 250000) throw new SizeLimit();
			const ref = c.getAttribute("r")?.match(/^[A-Za-z]{1,3}/)?.[0];
			k = ref ? col(ref) : k + 1;
			if (k > 16384 || hidden.has(k)) continue;
			const kind = c.getAttribute("t") ?? "n",
				v = all(c, "v")[0]?.textContent ?? "",
				formula = all(c, "f")[0]?.textContent || undefined;
			let text = v,
				num: number | undefined;
			if (kind === "inlineStr") text = words(c);
			else if (kind === "s" && v !== "") text = shared[Number(v)] ?? "";
			else if (kind === "b") text = v === "1" ? "☑" : "☐";
			else if (kind === "n" && v !== "" && Number.isFinite(Number(v))) {
				num = Number(v);
				const style = Number(c.getAttribute("s"));
				let fmt = cache.get(style);
				if (!fmt) {
					fmt = formatter(locale, formats[style] ?? "", base1904);
					cache.set(style, fmt);
				}
				text = fmt(num);
			}
			if (!text && formula) text = `=${formula}`;
			if (text) {
				cells.set(k, { text, number: num, formula });
				seen.add(k);
			}
		}
		if (cells.size) rows.push({ id: lastRow, cells });
	}
	const columns = Array.from(seen).sort((a, b) => a - b);
	// Keep actual row/column coordinates but skip completely empty ranges.
	const auto = all(root, "autoFilter")[0]?.getAttribute("ref")?.match(/\d+/)?.[0];
	const header =
		rows.length > 1 &&
		(auto
			? Number(auto) === rows[0].id
			: rows[0].cells.size === columns.length &&
				Array.from(rows[0].cells.values()).every((c) => c.number === undefined));
	return { columns, rows, widths, header };
}
export async function openBook(bytes: Uint8Array): Promise<Book> {
	const parts = await partsOf(bytes);
	const wb = parse(parts["xl/workbook.xml"]),
		rels = parse(parts["xl/_rels/workbook.xml.rels"]);
	const links = new Map<string, string>();
	for (const r of all(rels, "Relationship")) {
		if (r.getAttribute("TargetMode") === "External") continue;
		const path = r.getAttribute("Target") ?? "";
		links.set(r.getAttribute("Id") ?? "", path.startsWith("/") ? path.slice(1) : `xl/${path.replace(/^\.\//, "")}`);
	}
	const sheets = all(wb, "sheet")
		.filter((s) => !["hidden", "veryHidden"].includes(s.getAttribute("state") ?? ""))
		.map((s) => ({
			name: s.getAttribute("name") ?? "",
			path: links.get(Array.from(s.attributes).find((a) => a.localName === "id")?.value ?? ""),
		}))
		.filter((s) => s.path?.startsWith("xl/worksheets/"));
	if (!sheets.length) throw Error("No sheets");
	const shared = parts["xl/sharedStrings.xml"] ? all(parse(parts["xl/sharedStrings.xml"]), "si").map(words) : [];
	const formats = styles(parts["xl/styles.xml"]),
		base1904 = ["1", "true"].includes(all(wb, "workbookPr")[0]?.getAttribute("date1904") ?? "");
	return {
		names: sheets.map((s) => s.name),
		read: (i, locale) => readSheet(parts[sheets[i].path!], shared, formats, base1904, locale),
	};
}
