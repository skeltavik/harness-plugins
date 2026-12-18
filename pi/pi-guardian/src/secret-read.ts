import { basename } from "node:path";

// Positive evidence only: recognize literal file operands of a few readers. An
// unrecognized command still goes through normal review; this is not a shell parser.
type Word = { value: string; literal: boolean };
const FILE_READERS = new Set(["cat", "head", "tail", "strings", "xxd", "od", "hexdump", "base64", "base64url", "jq", "tr", "rev", "openssl", "less", "more"]);
const SEARCH_FLAGS = new Set([
	"--fixed-strings", "--ignore-case", "--smart-case", "--line-number", "--no-line-number", "--no-heading",
	"--heading", "--no-filename", "--with-filename", "--only-matching", "--text", "--hidden", "--no-ignore",
	"--quiet", "--count", "--count-matches", "--files-with-matches", "--files-without-match", "--word-regexp",
	"--line-regexp", "--invert-match", "--no-config", "--recursive", "--dereference-recursive", "--json",
]);
const SEARCH_VALUE = new Set(["--max-count", "--after-context", "--before-context", "--context", "--type", "--type-not", "--glob", "--iglob", "--color", "--colors", "--binary-files", "--include", "--exclude", "--exclude-dir"]);

function segments(command: string): Array<{ words: Word[]; stdin: Word[] }> {
	const parts: Array<{ words: Word[]; stdin: Word[] }> = [];
	let words: Word[] = [], stdin: Word[] = [];
	let quote = "", value = "", literal = true, started = false, redirect = "";
	const flushWord = () => {
		if (started) {
			const word = { value, literal };
			if (redirect === "<") stdin.push(word);
			else if (!redirect) words.push(word);
			redirect = "";
		}
		value = ""; literal = true; started = false;
	};
	const flushSegment = () => {
		flushWord();
		if (words.length || stdin.length) parts.push({ words, stdin });
		words = []; stdin = []; redirect = "";
	};
	for (let i = 0; i < command.length; i++) {
		const c = command[i]!;
		if (c === "\\" && quote !== "'") {
			const next = command[++i];
			if (next === "\n") continue;
			if (next === undefined) return parts;
			if (quote === '"' && !'$`"\\'.includes(next)) value += "\\";
			value += next; started = true;
		} else if (quote) {
			if (c === quote) quote = "";
			else {
				if (quote === '"') {
					if (c === "`" || (c === "$" && ["(", "{"].includes(command[i + 1] ?? ""))) return parts;
					if (c === "$" && /[\w?$!@*#-]/.test(command[i + 1] ?? "")) literal = false;
				}
				value += c;
			}
		} else if (c === "'" || c === '"') {
			quote = c; started = true;
		} else if (c === "#" && !started) {
			flushSegment();
			const newline = command.indexOf("\n", i);
			if (newline < 0) break;
			i = newline;
		} else if (c === "|" || c === ";" || c === "&" || c === "\n") {
			flushSegment();
		} else if (c === "<" || c === ">") {
			if (started && /^[0-9]+$/.test(value)) { value = ""; started = false; }
			flushWord();
			const next = command[i + 1];
			if (c === "<" && next === "<") return parts; // Here-document body is not shell syntax.
			if (next === ">" || next === "&" || next === "|") i++;
			redirect = next === "&" ? "dup" : c;
		} else if (c === " " || c === "\t") {
			flushWord();
		} else {
			if ("$`(){}".includes(c)) return parts;
			if ("*?[]".includes(c)) literal = false;
			value += c; started = true;
		}
	}
	if (!quote) flushSegment();
	return parts;
}

function searchReads(args: Word[], sensitive: (word: Word) => boolean): boolean {
	let options = true, patternOption = false, filesMode = false;
	const operands: Word[] = [];
	for (let i = 0; i < args.length; i++) {
		const word = args[i]!;
		const arg = word.value;
		if (options && arg === "--") { options = false; continue; }
		if (!options || arg === "-" || !arg.startsWith("-")) { operands.push(word); continue; }
		if (arg === "--files") { filesMode = true; continue; }
		if (arg.startsWith("--")) {
			const equal = arg.indexOf("=");
			const flag = equal < 0 ? arg : arg.slice(0, equal);
			if (flag === "--regexp" || flag === "--file" || SEARCH_VALUE.has(flag)) {
				const val = equal < 0 ? args[++i] : { value: arg.slice(equal + 1), literal: word.literal };
				if (!val) return false;
				if (flag === "--file" && sensitive(val)) return true;
				patternOption ||= flag === "--regexp" || flag === "--file";
			} else if (!SEARCH_FLAGS.has(flag) || equal >= 0) return false;
		} else {
			for (let j = 1; j < arg.length; j++) {
				const flag = arg[j]!;
				if ("efmABCgtT".includes(flag)) {
					const val = j + 1 < arg.length ? { value: arg.slice(j + 1), literal: word.literal } : args[++i];
					if (!val) return false;
					if (flag === "f" && sensitive(val)) return true;
					patternOption ||= flag === "e" || flag === "f";
					break;
				}
				if (!"niSFaHhIolLcwvsqruUxbzEPGNR".includes(flag)) return false;
			}
		}
	}
	return !filesMode && operands.slice(patternOption ? 0 : 1).some(sensitive);
}

export function seesDirectSensitiveRead(
	toolName: string,
	input: Record<string, unknown>,
	cwd: string,
	isSensitive: (path: string, cwd: string) => boolean,
): boolean {
	if (toolName === "read") {
		if (typeof input.path !== "string") return false;
		// Pi normalizes a leading @ and unusual Unicode spaces, and can try
		// alternate spellings when a path doesn't exist. Treat a sensitive
		// candidate as evidence for confirmation, never as evidence to allow.
		const plain = input.path.replace(/^@/, "").replace(/[\u00a0\u2000-\u200a\u202f\u205f\u3000]/gu, " ");
		return [input.path, plain, plain.normalize("NFD"), plain.replace(/'/g, "’"), plain.normalize("NFD").replace(/'/g, "’"),
			plain.replace(/ (AM|PM)\./gi, "\u202f$1.")].some(path => isSensitive(path, cwd));
	}
	if (toolName !== "bash" || typeof input.command !== "string") return false;
	const sensitive = (word: Word) => word.literal && word.value.length > 0 && word.value !== "-" &&
		!/[\p{C}]/u.test(word.value) && isSensitive(word.value, cwd);
	for (const { words, stdin } of segments(input.command)) {
		if (stdin.some(sensitive)) return true;
		const first = words.shift();
		if (!first?.literal) continue;
		// Restrict this positive-evidence check to literal utility names, including
		// their absolute paths. Avoid treating the search term as a file operand.
		const command = basename(first.value);
		if (command === "rg" || command === "grep") {
			if (searchReads(words, sensitive)) return true;
		} else if (FILE_READERS.has(command)) {
			// Most reader options only change output length/format. A literal
			// sensitive path passed as an argument is enough to require review.
			if (words.some((word) => !word.value.startsWith("-") && sensitive(word))) return true;
		}
	}
	return false;
}
