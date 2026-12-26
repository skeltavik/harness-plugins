// Extracted from @openuidev/lang-core 1.4.2 (MIT); see LICENSE and extract.mjs.
const BUILTIN_CALLS = new Set(["Count","First","Last","Sum","Avg","Min","Max","Sort","Filter","Round","Abs","Floor","Ceil","Each","Run","ToAssistant","OpenUrl","Set","Reset","Action"]);
function isBuiltin(name) {
	return BUILTIN_CALLS.has(name);
}
function walkAST(node, visit) {
	const walk = (current) => {
		visit(current);
		switch (current.k) {
			case "Comp":
				current.args.forEach(walk);
				Object.values(current.mappedProps ?? {}).forEach(walk);
				break;
			case "Arr":
				current.els.forEach(walk);
				break;
			case "Obj":
				current.entries.forEach(([, value]) => walk(value));
				break;
			case "BinOp":
				walk(current.left);
				walk(current.right);
				break;
			case "UnaryOp":
				walk(current.operand);
				break;
			case "Ternary":
				walk(current.cond);
				walk(current.then);
				walk(current.else);
				break;
			case "Member":
				walk(current.obj);
				break;
			case "Index":
				walk(current.obj);
				walk(current.index);
				break;
			case "Assign":
				walk(current.value);
				break;
		}
	};
	walk(node);
}
//#region src/parser/expressions.ts
const PREC_TERNARY = 1;
const PREC_OR = 2;
const PREC_AND = 3;
const PREC_EQ = 4;
const PREC_CMP = 5;
const PREC_ADD = 6;
const PREC_MUL = 7;
const PREC_UNARY = 8;
const PREC_MEMBER = 9;
/**
* Parse a token array into an AST node using a Pratt (top-down operator
* precedence) parser.
*/
function parseExpression(tokens) {
	let pos = 0;
	const cur = () => tokens[pos] ?? { t: 13 };
	const adv = () => {
		const tok = cur();
		pos++;
		return tok;
	};
	const eat = (kind) => {
		if (cur().t === kind) pos++;
	};
	function getInfixPrec(tok) {
		switch (tok.t) {
			case 34: return PREC_TERNARY;
			case 32: return PREC_OR;
			case 31: return PREC_AND;
			case 25:
			case 26: return PREC_EQ;
			case 27:
			case 28:
			case 29:
			case 30: return PREC_CMP;
			case 20:
			case 21: return PREC_ADD;
			case 22:
			case 23:
			case 24: return PREC_MUL;
			case 19:
			case 3: return PREC_MEMBER;
			default: return 0;
		}
	}
	function parseExpr(minPrec = 0) {
		let left = parsePrefix();
		while (getInfixPrec(cur()) > minPrec) left = parseInfix(left);
		return left;
	}
	function parsePrefix() {
		const tok = cur();
		if (tok.t === 14) {
			adv();
			return {
				k: "Str",
				v: tok.v
			};
		}
		if (tok.t === 15) {
			adv();
			return {
				k: "Num",
				v: tok.v
			};
		}
		if (tok.t === 10) {
			adv();
			return {
				k: "Bool",
				v: true
			};
		}
		if (tok.t === 11) {
			adv();
			return {
				k: "Bool",
				v: false
			};
		}
		if (tok.t === 12) {
			adv();
			return { k: "Null" };
		}
		if (tok.t === 3) return parseArr();
		if (tok.t === 5) return parseObj();
		if (tok.t === 18) {
			const name = tok.v;
			adv();
			if (cur().t === 9) {
				adv();
				return {
					k: "Assign",
					target: name,
					value: parseExpr(0)
				};
			}
			return {
				k: "StateRef",
				n: name
			};
		}
		if (tok.t === 17) {
			const name = tok.v;
			if (tokens[pos + 1]?.t === 1 && (!isBuiltin(name) || name === "Action")) return parseComp();
			adv();
			return {
				k: "Ref",
				n: name
			};
		}
		if (tok.t === 35) {
			if (tokens[pos + 1]?.t === 1) {
				const call = parseComp();
				if (call.k === "Comp" && !isBuiltin(call.name)) call.fn = true;
				return call;
			}
			adv();
			return {
				k: "Ref",
				n: tok.v
			};
		}
		if (tok.t === 16) {
			adv();
			return {
				k: "Ref",
				n: tok.v
			};
		}
		if (tok.t === 33) {
			adv();
			return {
				k: "UnaryOp",
				op: "!",
				operand: parseExpr(PREC_UNARY)
			};
		}
		if (tok.t === 21) {
			adv();
			return {
				k: "UnaryOp",
				op: "-",
				operand: parseExpr(PREC_UNARY)
			};
		}
		if (tok.t === 1) {
			adv();
			const inner = parseExpr(0);
			eat(2);
			return inner;
		}
		adv();
		return { k: "Null" };
	}
	function parseInfix(left) {
		const tok = cur();
		if (tok.t === 20) {
			adv();
			return {
				k: "BinOp",
				op: "+",
				left,
				right: parseExpr(PREC_ADD)
			};
		}
		if (tok.t === 21) {
			adv();
			return {
				k: "BinOp",
				op: "-",
				left,
				right: parseExpr(PREC_ADD)
			};
		}
		if (tok.t === 22) {
			adv();
			return {
				k: "BinOp",
				op: "*",
				left,
				right: parseExpr(PREC_MUL)
			};
		}
		if (tok.t === 23) {
			adv();
			return {
				k: "BinOp",
				op: "/",
				left,
				right: parseExpr(PREC_MUL)
			};
		}
		if (tok.t === 24) {
			adv();
			return {
				k: "BinOp",
				op: "%",
				left,
				right: parseExpr(PREC_MUL)
			};
		}
		if (tok.t === 25) {
			adv();
			return {
				k: "BinOp",
				op: "==",
				left,
				right: parseExpr(PREC_EQ)
			};
		}
		if (tok.t === 26) {
			adv();
			return {
				k: "BinOp",
				op: "!=",
				left,
				right: parseExpr(PREC_EQ)
			};
		}
		if (tok.t === 27) {
			adv();
			return {
				k: "BinOp",
				op: ">",
				left,
				right: parseExpr(PREC_CMP)
			};
		}
		if (tok.t === 28) {
			adv();
			return {
				k: "BinOp",
				op: "<",
				left,
				right: parseExpr(PREC_CMP)
			};
		}
		if (tok.t === 29) {
			adv();
			return {
				k: "BinOp",
				op: ">=",
				left,
				right: parseExpr(PREC_CMP)
			};
		}
		if (tok.t === 30) {
			adv();
			return {
				k: "BinOp",
				op: "<=",
				left,
				right: parseExpr(PREC_CMP)
			};
		}
		if (tok.t === 31) {
			adv();
			return {
				k: "BinOp",
				op: "&&",
				left,
				right: parseExpr(PREC_AND)
			};
		}
		if (tok.t === 32) {
			adv();
			return {
				k: "BinOp",
				op: "||",
				left,
				right: parseExpr(PREC_OR)
			};
		}
		if (tok.t === 34) {
			adv();
			const then = parseExpr(0);
			eat(8);
			return {
				k: "Ternary",
				cond: left,
				then,
				else: parseExpr(0)
			};
		}
		if (tok.t === 19) {
			adv();
			const fieldTok = cur();
			return {
				k: "Member",
				obj: left,
				field: fieldTok.t === 16 || fieldTok.t === 17 || fieldTok.t === 14 || fieldTok.t === 15 ? (adv(), String(fieldTok.v)) : fieldTok.t === 18 ? (adv(), fieldTok.v.replace(/^\$/, "")) : (adv(), "?")
			};
		}
		if (tok.t === 3) {
			adv();
			const index = parseExpr(0);
			eat(4);
			return {
				k: "Index",
				obj: left,
				index
			};
		}
		return left;
	}
	/** Parse `TypeName(arg1, arg2, ...)` */
	function parseComp() {
		const name = cur().v;
		adv();
		eat(1);
		const args = [];
		while (cur().t !== 2 && cur().t !== 13) {
			args.push(parseExpr(0));
			if (cur().t === 7) adv();
		}
		eat(2);
		return {
			k: "Comp",
			name,
			args
		};
	}
	/** Parse `[elem1, elem2, ...]` */
	function parseArr() {
		adv();
		const els = [];
		while (cur().t !== 4 && cur().t !== 13) {
			els.push(parseExpr(0));
			if (cur().t === 7) adv();
		}
		eat(4);
		return {
			k: "Arr",
			els
		};
	}
	/** Parse `{ key: value, ... }` */
	function parseObj() {
		adv();
		const entries = [];
		while (cur().t !== 6 && cur().t !== 13) {
			const kt = cur();
			const key = kt.t === 16 || kt.t === 14 || kt.t === 17 || kt.t === 15 ? (adv(), String(kt.v)) : kt.t === 18 ? (adv(), kt.v.replace(/^\$/, "")) : (adv(), "?");
			eat(8);
			entries.push([key, parseExpr(0)]);
			if (cur().t === 7) adv();
		}
		eat(6);
		return {
			k: "Obj",
			entries
		};
	}
	return parseExpr(0);
}
//#endregion
//#region src/parser/lexer.ts
/**
* Tokenize an openui-lang source string into a flat token array.
*
* Handles all token types: identifiers, literals, operators,
* state variables ($name), dot access, ternary.
*/
function tokenize(src) {
	const tokens = [];
	let i = 0;
	const n = src.length;
	while (i < n) {
		while (i < n && (src[i] === " " || src[i] === "	" || src[i] === "\r")) i++;
		if (i >= n) break;
		const c = src[i];
		if (c === "\n") {
			tokens.push({
				t: 0,
				start: i
			});
			i++;
			continue;
		}
		if (c === "(") {
			tokens.push({ t: 1 });
			i++;
			continue;
		}
		if (c === ")") {
			tokens.push({ t: 2 });
			i++;
			continue;
		}
		if (c === "[") {
			tokens.push({ t: 3 });
			i++;
			continue;
		}
		if (c === "]") {
			tokens.push({ t: 4 });
			i++;
			continue;
		}
		if (c === "{") {
			tokens.push({ t: 5 });
			i++;
			continue;
		}
		if (c === "}") {
			tokens.push({ t: 6 });
			i++;
			continue;
		}
		if (c === ",") {
			tokens.push({ t: 7 });
			i++;
			continue;
		}
		if (c === ":") {
			tokens.push({ t: 8 });
			i++;
			continue;
		}
		if (c === "=") {
			if (i + 1 < n && src[i + 1] === "=") {
				tokens.push({ t: 25 });
				i += 2;
			} else {
				tokens.push({ t: 9 });
				i++;
			}
			continue;
		}
		if (c === "!") {
			if (i + 1 < n && src[i + 1] === "=") {
				tokens.push({ t: 26 });
				i += 2;
			} else {
				tokens.push({ t: 33 });
				i++;
			}
			continue;
		}
		if (c === ">") {
			if (i + 1 < n && src[i + 1] === "=") {
				tokens.push({ t: 29 });
				i += 2;
			} else {
				tokens.push({ t: 27 });
				i++;
			}
			continue;
		}
		if (c === "<") {
			if (i + 1 < n && src[i + 1] === "=") {
				tokens.push({ t: 30 });
				i += 2;
			} else {
				tokens.push({ t: 28 });
				i++;
			}
			continue;
		}
		if (c === "&") {
			if (i + 1 < n && src[i + 1] === "&") {
				tokens.push({ t: 31 });
				i += 2;
			} else {
				tokens.push({ t: 31 });
				i++;
			}
			continue;
		}
		if (c === "|") {
			if (i + 1 < n && src[i + 1] === "|") {
				tokens.push({ t: 32 });
				i += 2;
			} else {
				tokens.push({ t: 32 });
				i++;
			}
			continue;
		}
		if (c === ".") {
			tokens.push({ t: 19 });
			i++;
			continue;
		}
		if (c === "?") {
			tokens.push({ t: 34 });
			i++;
			continue;
		}
		if (c === "+") {
			tokens.push({ t: 20 });
			i++;
			continue;
		}
		if (c === "*") {
			tokens.push({ t: 22 });
			i++;
			continue;
		}
		if (c === "#" || c === "/" && src[i + 1] === "/") {
			while (i < n && src[i] !== "\n") i++;
			continue;
		}
		if (c === "/") {
			tokens.push({ t: 23 });
			i++;
			continue;
		}
		if (c === "%") {
			tokens.push({ t: 24 });
			i++;
			continue;
		}
		if (c === "\"") {
			const start = i;
			i++;
			let isClosed = false;
			while (i < n) if (src[i] === "\\") i += 2;
			else if (src[i] === "\"") {
				i++;
				isClosed = true;
				break;
			} else i++;
			const rawString = src.slice(start, i);
			try {
				const validJsonString = isClosed ? rawString : rawString + "\"";
				tokens.push({
					t: 14,
					v: JSON.parse(validJsonString)
				});
			} catch {
				const stripped = rawString.replace(/^"|"$/g, "");
				tokens.push({
					t: 14,
					v: stripped
				});
			}
			continue;
		}
		if (c === "'") {
			i++;
			let result = "";
			while (i < n) if (src[i] === "\\") {
				i++;
				if (i < n) {
					const esc = src[i];
					if (esc === "'") result += "'";
					else if (esc === "\\") result += "\\";
					else if (esc === "n") result += "\n";
					else if (esc === "t") result += "	";
					else result += esc;
					i++;
				}
			} else if (src[i] === "'") {
				i++;
				break;
			} else {
				result += src[i];
				i++;
			}
			tokens.push({
				t: 14,
				v: result
			});
			continue;
		}
		if (c === "-") {
			const prev = tokens.length > 0 ? tokens[tokens.length - 1] : null;
			if (!(prev != null && (prev.t === 15 || prev.t === 14 || prev.t === 16 || prev.t === 17 || prev.t === 2 || prev.t === 4 || prev.t === 10 || prev.t === 11 || prev.t === 12 || prev.t === 18 || prev.t === 35)) && i + 1 < n && src[i + 1] >= "0" && src[i + 1] <= "9") {} else {
				tokens.push({ t: 21 });
				i++;
				continue;
			}
		}
		const isDigit = c >= "0" && c <= "9";
		const isNegDigit = c === "-" && i + 1 < n && src[i + 1] >= "0" && src[i + 1] <= "9";
		if (isDigit || isNegDigit) {
			const start = i;
			if (src[i] === "-") i++;
			while (i < n && src[i] >= "0" && src[i] <= "9") i++;
			if (i < n && src[i] === "." && i + 1 < n && src[i + 1] >= "0" && src[i + 1] <= "9") {
				i++;
				while (i < n && src[i] >= "0" && src[i] <= "9") i++;
			}
			if (i < n && (src[i] === "e" || src[i] === "E")) {
				i++;
				if (i < n && (src[i] === "+" || src[i] === "-")) i++;
				while (i < n && src[i] >= "0" && src[i] <= "9") i++;
			}
			tokens.push({
				t: 15,
				v: +src.slice(start, i)
			});
			continue;
		}
		if (c === "$" && i + 1 < n && (src[i + 1] >= "a" && src[i + 1] <= "z" || src[i + 1] >= "A" && src[i + 1] <= "Z" || src[i + 1] === "_")) {
			const start = i;
			i++;
			while (i < n && (src[i] >= "a" && src[i] <= "z" || src[i] >= "A" && src[i] <= "Z" || src[i] >= "0" && src[i] <= "9" || src[i] === "_")) i++;
			tokens.push({
				t: 18,
				v: src.slice(start, i),
				start
			});
			continue;
		}
		if (c >= "a" && c <= "z" || c >= "A" && c <= "Z" || c === "_") {
			const start = i;
			while (i < n && (src[i] >= "a" && src[i] <= "z" || src[i] >= "A" && src[i] <= "Z" || src[i] >= "0" && src[i] <= "9" || src[i] === "_")) i++;
			const word = src.slice(start, i);
			if (word === "true") {
				tokens.push({ t: 10 });
				continue;
			}
			if (word === "false") {
				tokens.push({ t: 11 });
				continue;
			}
			if (word === "null") {
				tokens.push({ t: 12 });
				continue;
			}
			const kind = c >= "A" && c <= "Z" ? 17 : 16;
			tokens.push({
				t: kind,
				v: word,
				start
			});
			continue;
		}
		if (c === "@" && i + 1 < n && (src[i + 1] >= "a" && src[i + 1] <= "z" || src[i + 1] >= "A" && src[i + 1] <= "Z" || src[i + 1] === "_")) {
			i++;
			const start = i;
			while (i < n && (src[i] >= "a" && src[i] <= "z" || src[i] >= "A" && src[i] <= "Z" || src[i] >= "0" && src[i] <= "9" || src[i] === "_")) i++;
			tokens.push({
				t: 35,
				v: src.slice(start, i)
			});
			continue;
		}
		i++;
	}
	tokens.push({
		t: 13,
		start: n
	});
	return tokens;
}
//#endregion
export { parseExpression, tokenize, walkAST };
