// Restricted OpenUI expressions. No runtime, HTML, external URLs, assignments or provider.
import { type ASTNode, parseExpression, tokenize, walkAST } from "./vendor/openui.mjs";

type Expr = ASTNode;
export type Values = Record<string, number>;
export type Control = {
	kind: "Slider" | "Number" | "Select" | "Check";
	id: string;
	label: string;
	min: number;
	max: number;
	step: number;
	options: string[];
	initial: number;
};
export type Block =
	| Control
	| { kind: "Text" | "Heading"; text: string }
	| { kind: "Metric"; label: string; value: Expr; unit: string }
	| { kind: "Bars" | "Line"; label: string; labels: string[]; values: Expr[]; unit: string }
	| { kind: "Table"; headers: string[]; rows: Expr[][] }
	| { kind: "Flow"; labels: string[] }
	| { kind: "Map"; points: { name: string; lat: number; lon: number }[] };
export type Program = { blocks: Block[]; defaults: Values; controls: Control[] };
function check(ok: unknown, reason: string): asserts ok {
	if (!ok) throw new Error(reason);
}
function literal(x?: Expr) {
	check(x?.k === "Str" && x.v.length <= 1500, "Expected a quoted string (max 1500 characters)");
	return x.v;
}
function numberOf(x?: Expr) {
	check(x?.k === "Num" && Number.isFinite(x.v) && Math.abs(x.v) <= 1e15, "Expected a finite number");
	return x.v;
}
function list(x?: Expr, limit = 120) {
	check(x?.k === "Arr" && x.els.length > 0 && x.els.length <= limit, `Expected a non-empty array, max ${limit}`);
	return x.els;
}
const operators: Record<string, (a: number, b: number) => number> = {
	"+": (a, b) => a + b,
	"-": (a, b) => a - b,
	"*": (a, b) => a * b,
	"/": (a, b) => a / b,
	"%": (a, b) => a % b,
	">": (a, b) => Number(a > b),
	"<": (a, b) => Number(a < b),
	">=": (a, b) => Number(a >= b),
	"<=": (a, b) => Number(a <= b),
	"==": (a, b) => Number(a === b),
	"!=": (a, b) => Number(a !== b),
};
const math: Record<string, (a: number, b: number) => number> = {
	Pow: Math.pow,
	Min: Math.min,
	Max: Math.max,
	Round: Math.round,
	Abs: Math.abs,
};
function verify(e: Expr | undefined, refs: Set<string>, depth = 0): asserts e is Expr {
	check(e && depth < 28, "Missing or deeply nested expression");
	const child = (x: Expr) => verify(x, refs, depth + 1);
	if (e.k === "Num") {
		numberOf(e);
		return;
	}
	if (e.k === "StateRef") {
		check(refs.has(e.n), `Declare ${e.n} before use`);
		return;
	}
	if (e.k === "BinOp" && Object.hasOwn(operators, e.op)) {
		child(e.left);
		child(e.right);
		return;
	}
	if (e.k === "UnaryOp" && e.op === "-") {
		child(e.operand);
		return;
	}
	if (e.k === "Ternary") {
		child(e.cond);
		child(e.then);
		child(e.else);
		return;
	}
	if (
		e.k === "Comp" &&
		!e.fn &&
		Object.hasOwn(math, e.name) &&
		e.args.length === (["Abs", "Round"].includes(e.name) ? 1 : 2)
	) {
		e.args.forEach(child);
		return;
	}
	throw new Error("Unsupported expression. Use declared numeric inputs and arithmetic.");
}
export function calculate(e: Expr, state: Values): number {
	const read = (x: Expr) => calculate(x, state);
	switch (e.k) {
		case "Num":
			return e.v;
		case "StateRef":
			return state[e.n] ?? Number.NaN;
		case "BinOp": {
			const a = read(e.left),
				b = read(e.right);
			return Number.isFinite(a) && Number.isFinite(b) ? operators[e.op]!(a, b) : Number.NaN;
		}
		case "UnaryOp":
			return -read(e.operand);
		case "Ternary": {
			const c = read(e.cond);
			return Number.isFinite(c) ? read(c ? e.then : e.else) : Number.NaN;
		}
		case "Comp": {
			const a = read(e.args[0]!),
				b = e.args[1] ? read(e.args[1]) : 0;
			return Number.isFinite(a) && Number.isFinite(b) ? math[e.name]!(a, b) : Number.NaN;
		}
		default:
			return Number.NaN;
	}
}
export function valid(c: Control, v: unknown): v is number {
	if (typeof v !== "number" || !Number.isFinite(v) || v < c.min || v > c.max) return false;
	const n = (v - c.min) / c.step;
	return Math.abs(n - Math.round(n)) < 0.00001;
}
// Reject incomplete input before the streaming-oriented parser can auto-close it.
function expression(line: string) {
	const rest = line.replace(/"(?:[^"\\]|\\.)*"/g, "S");
	check(
		/^[A-Za-z0-9_$ .,()[\]+*/%?:!=<>\t-]+$/.test(rest) && /^[A-Z]\w*\s*\(/.test(rest),
		"Use one component per line; strings need double quotes",
	);
	const stack: string[] = [];
	for (let i = 0; i < rest.length; i++) {
		const c = rest[i];
		if (c === "(" || c === "[") {
			stack.push(c);
			check(stack.length < 32, "Too many levels");
		}
		if (c === ")" || c === "]") {
			check(
				stack.pop() === (c === ")" ? "(" : "[") && (stack.length > 0 || i === rest.length - 1),
				"Unbalanced brackets or trailing input",
			);
		}
	}
	check(!stack.length && !/(?:,|[+*/%?:<>=-])\s*[,)\]]|[([]\s*,/.test(rest), "Incomplete expression");
	const tokens = tokenize(line);
	check(tokens.length < 2000, "Component is too large");
	// OpenUI reserves e.g. Min and Abs as built-in names. Namespace only
	// identifier tokens during parsing, never quoted labels or state refs.
	for (const token of tokens) {
		if (token.start !== undefined && typeof token.v === "string" && Object.hasOwn(math, token.v)) {
			token.v = `Pi${token.v}`;
		}
	}
	const tree = parseExpression(tokens);
	walkAST(tree, (node) => {
		if (node.k === "Comp" && node.name.startsWith("Pi") && Object.hasOwn(math, node.name.slice(2)))
			node.name = node.name.slice(2);
	});
	return tree;
}
export function compile(source: string): Program {
	check(source.length <= 24000, "Program over 24000 characters");
	const lines = source
		.split("\n")
		.map((x) => x.trim())
		.filter(Boolean);
	check(lines.length > 0 && lines.length <= 48, "Use 1–48 components");
	const defaults: Values = {},
		controls: Control[] = [],
		refs = new Set<string>();
	const blocks = lines.map((line, i): Block => {
		try {
			const e = expression(line);
			check(e.k === "Comp" && !e.fn, "Expected component");
			const { name: kind, args: a } = e;
			const count = (min: number, max = min) =>
				check(a.length >= min && a.length <= max, `Wrong argument count for ${kind}`);
			const numeric = (x: Expr | undefined) => {
				verify(x, refs);
				return x;
			};
			switch (kind) {
				case "Heading":
				case "Text":
					count(1);
					return { kind, text: literal(a[0]) };
				case "Number":
				case "Slider":
				case "Select":
				case "Check": {
					count(kind === "Select" ? 4 : kind === "Check" ? 3 : 6);
					const ref = a[0];
					check(
						ref?.k === "StateRef" && /^\$[a-zA-Z]\w{0,31}$/.test(ref.n) && !refs.has(ref.n),
						"Use a unique $input identifier",
					);
					const id = ref.n,
						label = literal(a[1]),
						options = kind === "Select" ? list(a[2], 32).map(literal) : [];
					const simple = kind === "Check" || kind === "Select";
					const min = simple ? 0 : numberOf(a[2]),
						max = simple ? (kind === "Check" ? 1 : options.length - 1) : numberOf(a[3]),
						step = simple ? 1 : numberOf(a[4]);
					const initial = numberOf(a.at(-1)),
						control: Control = { kind, id, label, options, min, max, step, initial };
					check(
						label.trim() && step > 0 && max > min && (max - min) / step <= 1e10 && valid(control, initial),
						`Invalid bounds, step, label or default for ${id}`,
					);
					defaults[id] = initial;
					refs.add(id);
					controls.push(control);
					return control;
				}
				case "Metric":
					count(2, 3);
					return { kind, label: literal(a[0]), value: numeric(a[1]), unit: a[2] ? literal(a[2]) : "" };
				case "Bars":
				case "Line": {
					count(3, 4);
					const labels = list(a[1]).map(literal),
						values = list(a[2]).map(numeric);
					check(
						labels.length === values.length && (kind !== "Line" || labels.length > 1),
						"Match labels with values; a line needs two points",
					);
					return { kind, label: literal(a[0]), labels, values, unit: a[3] ? literal(a[3]) : "" };
				}
				case "Table": {
					count(2);
					const headers = list(a[0], 12).map(literal);
					const rows = list(a[1]).map((row) => {
						const cells = list(row, 12);
						check(cells.length === headers.length, "Table column count mismatch");
						return cells.map((x) => {
							if (x.k === "Str") {
								literal(x);
								return x;
							}
							return numeric(x);
						});
					});
					return { kind, headers, rows };
				}
				case "Flow":
					count(1);
					return { kind, labels: list(a[0], 20).map(literal) };
				case "Map":
					count(1);
					return {
						kind,
						points: list(a[0], 40).map((x) => {
							const p = list(x, 3);
							const lat = numberOf(p[1]),
								lon = numberOf(p[2]);
							check(Math.abs(lat) <= 90 && Math.abs(lon) <= 180, "Invalid latitude or longitude");
							return { name: literal(p[0]), lat, lon };
						}),
					};
				default:
					throw new Error(`Unknown component: ${kind}`);
			}
		} catch (err) {
			throw new Error(`Line ${i + 1}: ${err instanceof Error ? err.message : "Invalid component"}`);
		}
	});
	return { blocks, defaults, controls };
}
export function inputs(program: Program, json: string): Values {
	const value: unknown = JSON.parse(json);
	check(value && typeof value === "object" && !Array.isArray(value), "Invalid input");
	const result = { ...program.defaults };
	for (const [key, v] of Object.entries(value)) {
		const field = program.controls.find((c) => c.id === key);
		check(field && valid(field, v), `Invalid value for ${key}`);
		result[key] = v;
	}
	return result;
}
