import { readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import type { JsonObject, JsonValue } from "@earendil-works/pi-ai";
import type { ToolResultEvent } from "@earendil-works/pi-coding-agent";
import { seesDirectSensitiveRead } from "./secret-read.ts";
import { getAgentDir } from "./shared.ts";
import { isReadSensitivePath } from "./paths.ts";

export const MAX_REDACT_WALK_DEPTH = 128;
export const REDACT_WALK_DEPTH_MARKER = "[redacted: nesting limit]";
export const REDACTION_UNAVAILABLE = "[redaction-unavailable]";

/**
 * Known vendor-prefix credential patterns (inspired by Hermes `agent/redact.py`).
 * Every pattern starts with a literal prefix listed in `VENDOR_PREFIX_LITERALS` so a
 * cheap substring pre-gate skips the regex completely on normal text.
 */
export const VENDOR_PREFIX_LITERALS = [
	"ghp_",
	"gho_",
	"ghu_",
	"ghs_",
	"ghr_",
	"github_pat_",
	"sk-",
	"sk_live_",
	"sk_test_",
	"rk_live_",
	"AKIA",
	"ASIA",
	"tid=",
	"AccountKey=",
	"accountkey=",
	"SharedAccessKey=",
	"sharedaccesskey=",
	"sig=",
	"AIza",
	"xox",
	"xapp-",
	"glpat-",
	"gloas-",
	"gldt-",
	"glrt-",
	"npm_",
	"pypi-",
	"hf_",
	"SG.",
	"dop_v1_",
	"doo_v1_",
	"gsk_",
	"xai-",
	"ntn_",
	"tvly-",
	"pplx-",
] as const;

export const VENDOR_PREFIX_RE =
	/(?<![A-Za-z0-9_])(?:gh[pousr]_[A-Za-z0-9_]{16,}|github_pat_[A-Za-z0-9_]{20,}|sk-[A-Za-z0-9_-](?:\.?[A-Za-z0-9_-]){14,}|sk_(?:live|test)_[A-Za-z0-9]{12,}|rk_live_[A-Za-z0-9]{12,}|AKIA[0-9A-Z]{16}|ASIA[0-9A-Z]{16}|tid=[A-Za-z0-9_-]{8,}(?:;[A-Za-z0-9_]+=[^\s"',;]+)+|(?:AccountKey|accountkey|SharedAccessKey|sharedaccesskey)=[A-Za-z0-9+/=]{16,}|sig=[A-Za-z0-9%+/=_-]{16,}|AIza[0-9A-Za-z_-]{30,}|xox[baprs]-[A-Za-z0-9-]{10,}|xapp-\d+-[A-Za-z0-9-]{10,}|gl(?:pat|oas|dt|rt)-[A-Za-z0-9_.-]{12,}|npm_[A-Za-z0-9]{16,}|pypi-[A-Za-z0-9_-]{16,}|hf_[A-Za-z0-9]{16,}|SG\.[A-Za-z0-9_-]{16,}|do[po]_v1_[A-Za-z0-9]{16,}|gsk_[A-Za-z0-9]{16,}|xai-[A-Za-z0-9]{20,}|ntn_[A-Za-z0-9]{16,}|tvly-[A-Za-z0-9]{16,}|pplx-[A-Za-z0-9]{16,})/g;

export const JWT_RE = /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{8,}\b/g;
export const PEM_PRIVATE_KEY_RE =
	/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g;
export const BEARER_AUTH_RE = /\b(Bearer|Basic|Token)\s+([A-Za-z0-9._~+/-]{16,}=*)/gi;
export const URL_CRED_RE = /(https?:\/\/[^:\s/@]+:)([^@\s/]+)(@)/gi;

export const SECRET_KEY_WORD_RE =
	/(?:api|auth|access|refresh|session|client|private|secret)[ _.-]?(?:key|token|secret)|token|secret|passwd|password|pass|pw|credential|auth|key/gi;

export const SAFE_ASSIGNMENT_VALUE_RE =
	/^(?:true|false|null|undefined|none|unknown|disabled|enabled|required|optional|readonly|read_only|default|\d+(?:\.\d+)?|\$\{?[\w.-]+\}?|process\.env\.[\w.]+|os\.(?:getenv|environ)\b.*|\{[^}]+\}|<redacted[^>]*>)$/i;

export const ENV_DUMP_CMDS = new Set(["env", "printenv", "set", "export", "declare"]);
export const FILE_READ_CMDS = new Set([
	"cat",
	"head",
	"tail",
	"bat",
	"less",
	"more",
	"nl",
	"tac",
	"grep",
	"egrep",
	"fgrep",
	"rg",
	"awk",
	"sed",
	"base64", "base64url", "xxd", "od", "hexdump", "strings", "jq", "tr", "rev", "openssl",
]);
export const PATTERN_FIRST_READ_CMDS = new Set(["grep", "egrep", "fgrep", "rg", "awk", "sed"]);

export function isWordStartInKey(key: string, idx: number): boolean {
	if (idx === 0) return true;
	const prev = key[idx - 1];
	const cur = key[idx];
	if (!/[A-Za-z]/.test(prev)) return true;
	if (cur >= "A" && cur <= "Z" && prev >= "a" && prev <= "z") return true;
	if (
		cur >= "A" &&
		cur <= "Z" &&
		prev >= "A" &&
		prev <= "Z" &&
		idx + 1 < key.length &&
		key[idx + 1] >= "a" &&
		key[idx + 1] <= "z"
	) {
		return true;
	}
	return false;
}

export function isWordEndInKey(key: string, end: number, allowPlural = true): boolean {
	if (end >= key.length) return true;
	const cur = key[end];
	const prev = key[end - 1];
	if (!/[A-Za-z]/.test(cur)) return true;
	if (cur >= "A" && cur <= "Z" && prev >= "a" && prev <= "z") return true;
	if (allowPlural && (cur === "s" || cur === "S")) {
		return isWordEndInKey(key, end + 1, false);
	}
	return false;
}

/**
 * Word-boundary validator for secret key names (Hermes pattern):
 * accepts `API_KEY`, `clientSecret`, `db_password`, `authToken`,
 * rejects prose/identifier false positives like `Secretary`, `tokenizer`, `KEYBOARD`, `author`.
 */
export function keyHasSecretKeyword(key: string): boolean {
	const cleaned = key.replace(/^["'`]|["'`]$/g, "").trim();
	if (!cleaned) return false;
	SECRET_KEY_WORD_RE.lastIndex = 0;
	let m: RegExpExecArray | null;
	while ((m = SECRET_KEY_WORD_RE.exec(cleaned)) !== null) {
		if (isWordStartInKey(cleaned, m.index) && isWordEndInKey(cleaned, m.index + m[0].length)) {
			return true;
		}
	}
	return false;
}

/**
 * Build an ANSI/control/zero-width-stripped view of `text` along with a 1:1 index map back
 * into `text`, so secrets split with ESC sequences or zero-width chars cannot bypass scrubbing.
 */
export function stripEvasionCharsWithMap(text: string): { stripped: string; indexMap: number[]; hadEvasionChars: boolean } {
	let stripped = "";
	const indexMap: number[] = [];
	let hadEvasionChars = false;
	let i = 0;

	while (i < text.length) {
		const code = text.charCodeAt(i);
		// ANSI CSI escape sequence: ESC [ ... letter
		if (code === 0x1b && text[i + 1] === "[") {
			hadEvasionChars = true;
			let j = i + 2;
			while (j < text.length && !((text.charCodeAt(j) >= 0x40 && text.charCodeAt(j) <= 0x7e))) {
				j++;
			}
			i = j < text.length ? j + 1 : text.length;
			continue;
		}
		// Non-whitespace C0/DEL control chars and Unicode zero-width/bidi formatters
		const isControl = (code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d) || code === 0x7f;
		const isZeroWidth =
			(code >= 0x200b && code <= 0x200f) ||
			(code >= 0x202a && code <= 0x202e) ||
			code === 0x2060 ||
			code === 0xfeff;
		if (isControl || isZeroWidth) {
			hadEvasionChars = true;
			i++;
			continue;
		}
		stripped += text[i];
		indexMap.push(i);
		i++;
	}

	return { stripped, indexMap, hadEvasionChars };
}

/**
 * Collect matches against the original text (or its control-stripped projection),
 * then emit replacements once. Replacement labels are never scanned for exact matches.
 */
// Encoded credential projections are deliberately separate from serializable
// secret entries. Weak keys bind their lifetime to the stat-cached entries.
type EncodedProjection = { value: string; compact: string; lead: number; trail: number; base64: boolean };
const encodedProjectionCache = new WeakMap<LocalSecret, { secret: string; variants: EncodedProjection[] }>();
const MAX_ENCODED_SECRET_BYTES = 64 * 1024;
const MAX_ENCODED_PROJECTIONS = 4096;
const MAX_ENCODED_PROJECTION_CHARS = 4 * 1024 * 1024;
const MAX_ENCODED_SCAN_CHARS = 2 * 1024 * 1024;
const MAX_ENCODED_SCAN_WORK = 128 * 1024 * 1024;

function encodedProjections(entry: LocalSecret): EncodedProjection[] {
	const { secret } = entry;
	if (secret.length < 16) return [];
	const cached = encodedProjectionCache.get(entry);
	if (cached?.secret === secret) return cached.variants;
	const bytes = Buffer.from(secret, "utf8");
	if (bytes.length > MAX_ENCODED_SECRET_BYTES) throw new Error("encoded projection limit");
	const variants: EncodedProjection[] = [];
	const add = (value: string, lead = 0, trail = 0, base64 = false) => {
		if (value.length < 16 || value === secret) return;
		if (!variants.some(v => v.value === value && v.lead === lead && v.trail === trail && v.base64 === base64)) {
			variants.push({ value, compact: value.replace(/[ \t\r\n]/g, ""), lead, trail, base64 });
		}
	};
	const addBase64 = (value: string, lead = 0, trail = 0) => {
		const trimmed = value.replace(/=+$/u, "");
		add(trimmed, lead, trail, true);
		add(trimmed.replace(/\+/g, "-").replace(/\//g, "_"), lead, trail, true);
	};
	addBase64(bytes.toString("base64"));
	// Whole-file encoding may begin the secret at any byte alignment.
	// Encode only complete interior 3-byte quanta. Expand the matched span
	// by the adjacent quanta when they contain partial secret bytes.
	for (let offset = 0; offset < 3; offset++) {
		const length = Math.floor((bytes.length - offset) / 3) * 3;
		if (length < 12) continue;
		addBase64(bytes.subarray(offset, offset + length).toString("base64"),
			offset ? 4 : 0, bytes.length > offset + length ? 4 : 0);
	}
	const hex = bytes.toString("hex");
	add(hex);
	add(hex.toUpperCase());
	add(encodeURIComponent(secret));
	if (secret.length >= 20) add(Array.from(secret).reverse().join(""));
	encodedProjectionCache.set(entry, { secret, variants });
	return variants;
}

function appendEncodedSpans(
	text: string,
	stripped: string,
	indexMap: number[],
	knownSecrets: LocalSecret[],
	spans: Array<{ start: number; end: number; replacement: string }>,
	spanLimit: number,
): boolean {
	if (stripped.length < 16 || !knownSecrets.some(e => e.secret.length >= 16)) return true;
	// Bound work before constructing another potentially large projection.
	// A limit violation must not leave the original output visible.
	if (text.length > MAX_ENCODED_SCAN_CHARS) return false;
	const candidates: Array<{ variant: EncodedProjection; entry: LocalSecret }> = [];
	let chars = 0;
	for (const entry of knownSecrets) {
		for (const variant of encodedProjections(entry)) {
			chars += variant.value.length;
			if (candidates.length >= MAX_ENCODED_PROJECTIONS || chars > MAX_ENCODED_PROJECTION_CHARS) return false;
			candidates.push({ variant, entry });
		}
	}
	if (!candidates.length) return true;
	if (candidates.length * text.length * 3 > MAX_ENCODED_SCAN_WORK) return false;
	const isBase64Char = (c: string | undefined) => c !== undefined && /[A-Za-z0-9+/_-]/u.test(c);
	const scan = (view: string, map: (() => number[]) | undefined, compact: boolean) => {
		for (const { variant, entry } of candidates) {
			const needle = compact ? variant.compact : variant.value;
			if (needle.length < 16 || needle.length > view.length) continue;
			for (let idx = view.indexOf(needle); idx >= 0; idx = view.indexOf(needle, idx + 1)) {
				let start = idx, end = idx + needle.length;
				if (variant.base64) {
					// A complete encoding already covers this interior match. Do not
					// extend across a nearby separator into unrelated text.
					if ((variant.lead || variant.trail) && encodedProjections(entry).some(full =>
						full.base64 && !full.lead && !full.trail && [0, 1, 2, 3, 4].some(delta =>
							idx >= delta && idx - delta + full.value.length >= end && view.startsWith(full.value, idx - delta)))) continue;
					for (let n = 0; n < variant.lead && start > 0 && isBase64Char(view[start - 1]); n++) start--;
					for (let n = 0; n < variant.trail && end < view.length && isBase64Char(view[end]); n++) end++;
					// A trimmed full encoding may also match a prefix of a final
					// quantum inside a larger base64 file. Consume its remaining
					// contiguous characters as well as any padding. Do not cross
					// a separator into an unrelated word after standalone output.
					if (!variant.lead && !variant.trail) {
						const remaining = (4 - needle.length % 4) % 4;
						const indices = map?.();
						for (let n = 0; n < remaining && end < view.length; n++) {
							if (view[end] === "=" || (isBase64Char(view[end]) &&
								(!indices || indices[end] === indices[end - 1]! + 1))) end++;
							else break;
						}
					}
					// Include any padded final quantum.
					for (let n = 0; n < 2 && view[end] === "="; n++) end++;
				}
				const indices = map?.();
				const origStart = indices ? indices[start]! : start;
				const origEnd = indices ? indices[end - 1]! + 1 : end;
				if (compact && origEnd - origStart === end - start && needle === variant.value) continue;
				if (spans.length >= spanLimit) return false;
				spans.push({ start: origStart, end: origEnd, replacement: "<redacted:encoded:" + entry.label + ">" });
			}
		}
		return true;
	};
	// stripped already handles ANSI/control and zero-width evasion, so its
	// original-index map also covers encoded strings split by those characters.
	if (!scan(text, undefined, false)) return false;
	if (stripped !== text && !scan(stripped, () => indexMap, false)) return false;
	if (!/[ \t\r\n]/u.test(stripped)) return true;
	// Avoid building the whitespace map for ordinary short/non-encoding
	// fragments. This does not require a fixed line length or chunk size.
	if (!/(?:[A-Za-z0-9+/_=%-][ \t\r\n]*){16}/u.test(stripped) &&
		!candidates.some(({variant}) => !variant.base64 && /[^A-Za-z0-9+/_=%-]/u.test(variant.value))) return true;
	const compact = stripped.replace(/[ \t\r\n]/g, "");
	let compactMap: number[] | undefined;
	// Ordinary text pays only the native string projection/search; construct
	// the index map lazily when an encoded match actually needs replacement.
	const getCompactMap = () => {
		if (compactMap) return compactMap;
		compactMap = [];
		for (let i = 0; i < stripped.length; i++) {
			const c = stripped[i]!;
			if (c === " " || c === "\t" || c === "\n" || c === "\r") continue;
			compactMap.push(indexMap[i]!);
		}
		return compactMap;
	};
	return scan(compact, getCompactMap, true);
}

export function scrubExactAndControlSplitSecrets(
	text: string,
	knownSecrets: Array<{ secret: string; label: string }>,
): { text: string; scrubbedCount: number } {
	if (text.length > MAX_ENCODED_SCAN_CHARS && knownSecrets.some(entry => entry.secret.length >= 16)) {
		return { text: REDACTION_UNAVAILABLE, scrubbedCount: 1 };
	}
	const { stripped, indexMap, hadEvasionChars } = stripEvasionCharsWithMap(text);
	const spans: Array<{ start: number; end: number; replacement: string }> = [];
	const spanLimit = 8192;
	const tooManyMatches = { text: REDACTION_UNAVAILABLE, scrubbedCount: 1 };

	for (const { secret, label } of knownSecrets) {
		if (!secret) continue;
		const replacement = `<redacted:${label}>`;
		for (let idx = text.indexOf(secret); idx >= 0; idx = text.indexOf(secret, idx + 1)) {
			if (spans.length === spanLimit) return tooManyMatches;
			spans.push({ start: idx, end: idx + secret.length, replacement });
		}
		if (hadEvasionChars && stripped) {
			for (let idx = stripped.indexOf(secret); idx >= 0; idx = stripped.indexOf(secret, idx + 1)) {
				const start = indexMap[idx];
				const end = indexMap[idx + secret.length - 1] + 1;
				if (end - start === secret.length) continue; // already matched literally
				if (spans.length === spanLimit) return tooManyMatches;
				spans.push({ start, end, replacement });
			}
		}
	}

	if (hadEvasionChars && VENDOR_PREFIX_LITERALS.some((p) => stripped.includes(p))) {
		VENDOR_PREFIX_RE.lastIndex = 0;
		let m: RegExpExecArray | null;
		while ((m = VENDOR_PREFIX_RE.exec(stripped)) !== null) {
			if (spans.length === spanLimit) return tooManyMatches;
			const origStart = indexMap[m.index];
			const origEnd = indexMap[m.index + m[0].length - 1] + 1;
			spans.push({ start: origStart, end: origEnd, replacement: "<redacted>" });
		}
	}

	if (!appendEncodedSpans(text, stripped, indexMap, knownSecrets, spans, spanLimit)) return tooManyMatches;

	if (spans.length === 0) return { text, scrubbedCount: 0 };

	// Merge overlapping spans (keep earliest start, largest end)
	spans.sort((a, b) => a.start - b.start || b.end - a.end);
	const merged: typeof spans = [];
	for (const sp of spans) {
		const prev = merged.at(-1);
		if (prev && sp.start < prev.end) {
			if (sp.end > prev.end) prev.end = sp.end;
		} else {
			merged.push({ ...sp });
		}
	}

	let out = "";
	let cursor = 0;
	for (const sp of merged) {
		out += text.slice(cursor, sp.start) + sp.replacement;
		cursor = sp.end;
	}
	out += text.slice(cursor);
	return { text: out, scrubbedCount: merged.length };
}

/**
 * Redact key=value / "key": "value" / key: value credential assignments using word-boundary
 * validation on the key name and safe-value exclusions (skips `process.env.X`, `os.getenv`,
 * `$VAR`, booleans/numbers, and code-template placeholders).
 */
export interface CredentialRedactionSpan { start: number; end: number; replacement: string }

export function scanCredentialAssignments(text: string): CredentialRedactionSpan[] {
	// Scan keys independently: a benign wrapper may contain secret assignments.
	// Keep quoted regions in the original input, not in the redacted output.
	const assignments = /(["']?[A-Za-z0-9_.-]{2,64}["']?)(\s*[:=]\s*)/g;
	const values = /(?:"((?:\\.|[^"\\\r\n])*)"|'((?:\\.|[^'\\\r\n])*)'|([^\s"',;}{&]+))/y;
	const escapedQuotes = /(\\["'])([^\r\n]*?)\1/y;
	const nextAssignment = /(["']?[A-Za-z0-9_.-]{2,64}["']?)\s*[:=]\s*/y;
	const regions: Array<{ end: number; delimiter: string }> = [];
	const spans: CredentialRedactionSpan[] = [];
	let scanned = 0;

	const advanceQuotes = (limit: number) => {
		while (scanned < limit) {
			const region = regions.at(-1);
			if (region) {
				if (scanned < region.end) {
					scanned = Math.min(limit, region.end);
				} else {
					scanned = region.end + region.delimiter.length;
					regions.pop();
				}
				continue;
			}
			const ch = text[scanned]!;
			if (ch === "\\") { scanned += 2; continue; }
			// A prose apostrophe is not an opening quote. At other quotes,
			// recognize only a paired delimiter on the same line.
			if ((ch === '"' || ch === "'") &&
				!(ch === "'" && /[\p{L}\p{N}]/u.test(text[scanned - 1] ?? ""))) {
				values.lastIndex = scanned;
				const quoted = values.exec(text);
				if (quoted && (quoted[1] !== undefined || quoted[2] !== undefined)) {
					regions.push({ end: scanned + quoted[0].length - 1, delimiter: ch });
				}
			}
			scanned++;
		}
	};

	let assignment: RegExpExecArray | null;
	while ((assignment = assignments.exec(text)) !== null) {
		const valueStart = assignments.lastIndex;
		advanceQuotes(valueStart);
		const enclosing = regions.at(-1);
		if (enclosing && valueStart >= enclosing.end) continue;
		values.lastIndex = valueStart;
		escapedQuotes.lastIndex = valueStart;
		const escaped = escapedQuotes.exec(text);
		const match = escaped ?? values.exec(text);
		if (!match) continue;
		const valueEnd = valueStart + match[0].length;
		if (enclosing && valueEnd > enclosing.end) continue;
		const quote = escaped ? escaped[1]! : match[1] !== undefined ? '"' : match[2] !== undefined ? "'" : "";
		const raw = escaped ? escaped[2]! : match[1] ?? match[2] ?? match[3] ?? "";
		const val = quote ? raw : raw.replace(/[.!?…:]+$/u, "");

		// If a secret value starts with an unquoted prefix immediately followed
		// by a quoted fragment, the prefix alone is not the whole value. Scan the
		// entire attached fragment before consuming the prefix. This applies to
		// credential-shaped prefixes and arbitrary shell-style concatenation.
		if (!quote && keyHasSecretKeyword(assignment[1]!) && !/\s$/u.test(assignment[2]!)) {
			let end = valueEnd;
			const limit = enclosing?.end ?? text.length;
			// A bare match can include the backslash of an attached escaped
			// quote. Start at its delimiter, not the quote after that slash.
			if (text[end - 1] === "\\" && (text[end] === '"' || text[end] === "'")) end--;
			while (end < limit && /^(?:["']|\\["'])/.test(text.slice(end, end + 2))) {
				escapedQuotes.lastIndex = end;
				values.lastIndex = end;
				const attached = escapedQuotes.exec(text) ?? values.exec(text);
				if (!attached || end + attached[0].length > limit) {
					// An incomplete attached quoted fragment has no reliable
					// value boundary. Withhold the remainder of this line/region.
					const newline = text.slice(end, limit).search(/[\r\n]/u);
					end = newline === -1 ? limit : end + newline;
					break;
				}
				end += attached[0].length;
				// Concatenated bare suffixes are still part of the same value.
				while (end < limit && !/[\s"',;}{&\\]/u.test(text[end]!)) end++;
			}
			if (end > valueEnd) {
				spans.push({ start: valueStart, end, replacement: "<redacted>" });
				scanned = end;
				assignments.lastIndex = end;
				continue;
			}
		}

		if (!keyHasSecretKeyword(assignment[1]!) || val.length < 8 ||
			SAFE_ASSIGNMENT_VALUE_RE.test(val) || /^https?:\/\/[^:@\s]+$/i.test(val)) {
			// Recognize nested quoted assignments, including escaped quotes
			// inside an outer command string. Their contents remain searchable.
			if (quote) {
				regions.push({ end: valueEnd - quote.length, delimiter: quote });
				scanned = valueStart + quote.length;
			}
			continue;
		}

		// Whitespace after an empty assignment may lead to another key.
		// Let that key be scanned independently rather than consuming its name.
		// Without separating whitespace, token=abc123 is the credential
		// value itself, not another assignment. Redact the entire value.
		// Check the following assignment even when the candidate value is a
		// quoted key immediately adjacent to the outer delimiter. A following
		// delimiter beyond the candidate value proves that the key is not the
		// complete value. Never consume a key and expose its following secret.
		nextAssignment.lastIndex = valueStart;
		const following = nextAssignment.exec(text);
		const followingValueStart = nextAssignment.lastIndex;
		if (following && keyHasSecretKeyword(following[1]!) &&
			(followingValueStart > valueEnd ||
				(/\s$/u.test(assignment[2]!) &&
					/^(?:["']|\\["'])/.test(text.slice(followingValueStart, followingValueStart + 2))))) continue;

		spans.push({ start: valueStart, end: valueEnd, replacement: quote + "<redacted>" + quote + raw.slice(val.length) });
		scanned = valueEnd;
		// Skip only a value we actually redacted. Never scan inserted markers.
		assignments.lastIndex = valueEnd;
	}
	return spans;
}

export function redactCredentialAssignments(text: string): string {
	const spans = scanCredentialAssignments(text);
	if (!spans.length) return text;
	let cursor = 0;
	let out = "";
	for (const span of spans) {
		out += text.slice(cursor, span.start) + span.replacement;
		cursor = span.end;
	}
	return out + text.slice(cursor);
}

/**
 * Redact inline tokens, private keys, passwords, and API keys.
 * - `codeFile: false` (default for audit/memory summaries and secret sources): also redacts
 *   word-bounded `KEY=value` / `key: value` assignments.
 * - `codeFile: true` (for ordinary source/command tool outputs): redacts vendor-prefix keys,
 *   PEM private keys, JWTs, Bearer/Basic auth headers, and literal URL credentials without
 *   mangling ordinary source code like `MAX_TOKENS=100000`, `tokenizer: cl100k_base`, or
 *   `api_key = process.env.API_KEY`.
 */
export function redactSecrets(text: string, options?: { codeFile?: boolean }): string {
	if (!text) return text;
	const codeFile = options?.codeFile ?? false;
	let out = text;

	if (out.includes("BEGIN") && out.includes("-----")) {
		out = out.replace(PEM_PRIVATE_KEY_RE, "<redacted:private-key>");
	}

	if (/\b(?:bearer|basic|token)\s+/i.test(out)) {
		out = out.replace(BEARER_AUTH_RE, "$1 <redacted>");
	}

	if (VENDOR_PREFIX_LITERALS.some((prefix) => out.includes(prefix))) {
		out = out.replace(VENDOR_PREFIX_RE, "<redacted>");
	}

	if (out.includes("eyJ")) {
		out = out.replace(JWT_RE, "<redacted>");
	}

	if (out.includes("://") && out.includes("@")) {
		out = out.replace(URL_CRED_RE, (full, prefix: string, pass: string, at: string) => {
			if (codeFile && (/^\{[^}]+\}$/.test(pass) || /^\$\{?[\w.-]+\}?$/.test(pass))) {
				return full;
			}
			return `${prefix}<redacted>${at}`;
		});
	}

	if (!codeFile) {
		out = redactCredentialAssignments(out);
	}

	return out;
}

export function splitUnquotedShellSegments(command: string): string[] {
	const segments: string[] = [];
	let buf = "";
	let quote: "'" | '"' | null = null;
	for (let i = 0; i < command.length; i++) {
		const ch = command[i];
		if (quote) {
			buf += ch;
			if (ch === quote) quote = null;
			continue;
		}
		if (ch === "'" || ch === '"') {
			quote = ch;
			buf += ch;
			continue;
		}
		if (ch === "|" || ch === ";" || ch === "&" || ch === "\n") {
			const trimmed = buf.trim();
			if (trimmed) segments.push(trimmed);
			buf = "";
			continue;
		}
		buf += ch;
	}
	const trimmed = buf.trim();
	if (trimmed) segments.push(trimmed);
	return segments;
}

/**
 * Classify whether a `tool_result` came from a secret-bearing source (env dump or reading a
 * read-sensitive secret file like `.env`, `auth.json`, `mcp.json`, `.npmrc`, shell rc).
 * When true, generic `KEY=value` assignment redaction is enabled; otherwise `codeFile: true`
 * preserves ordinary source code & fixtures while still scrubbing all known secrets & vendor tokens.
 */
export function isSecretBearingToolResult(event: ToolResultEvent, cwd: string): boolean {
	if (event.toolName === "read" && typeof event.input?.path === "string") {
		return seesDirectSensitiveRead("read", event.input, cwd, isReadSensitivePath);
	}
	if (event.toolName === "bash" && typeof event.input?.command === "string") {
		// Substitutions can evaluate nested shell commands; do not rely on
		// the outer verb to decide whether assignment redaction is needed.
		if (/\$\(|\x60/.test(event.input.command) ||
			seesDirectSensitiveRead("bash", event.input, cwd, isReadSensitivePath)) return true;
		const segments = splitUnquotedShellSegments(event.input.command);
		for (const seg of segments) {
			const tokens = seg.match(/(?:[^\s"\x27]+|"[^"]*"|\x27[^\x27]*\x27)+/g) ?? [];
			while (tokens[0] && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[0])) tokens.shift();
			if (tokens.length === 0) continue;
			// A redirect can attach to the filename without whitespace.
			for (const match of seg.matchAll(/<\s*(?:"([^"]+)"|'([^']+)'|([^\s<>|;&]+))/g)) {
				const target = match[1] ?? match[2] ?? match[3] ?? "";
				if (target && isReadSensitivePath(target, cwd)) return true;
			}
			const cmd = basename(tokens[0]!).toLowerCase();
			if (ENV_DUMP_CMDS.has(cmd)) return true;
			if (FILE_READ_CMDS.has(cmd)) {
				let positionals = tokens.slice(1).filter((t) => !t.startsWith("-"));
				if (PATTERN_FIRST_READ_CMDS.has(cmd)) {
					positionals = positionals.slice(1);
				}
				for (const rawArg of positionals) {
					const arg = rawArg.replace(/^["']|["']$/g, "");
					if (isReadSensitivePath(arg, cwd) || /(?:^|\/)\.(?:bashrc|zshrc|profile|bash_profile|zprofile)$/i.test(arg)) {
						return true;
					}
				}
			}
		}
	}
	return false;
}

/**
 * Known sensitive secret-key names inside local JSON credential stores (`auth.json`, `mcp.json`).
 * Extracted values are kept strictly in-memory for exact literal scrubbing of `tool_result` outputs
 * before they enter the LLM context — NEVER logged, persisted, or exposed.
 */
export const SECRET_JSON_KEY_RE =
	/(?:token|secret|password|passwd|api[_-]?key|access|refresh|key|authorization|bearer|client[_-]?secret|private[_-]?key)/i;

export function collectJsonSecretStrings(
	node: unknown,
	label: string,
	out: Set<string>,
	parentKey = "",
	depth = 0,
): void {
	if (depth > 32) return;
	if (typeof node === "string") {
		const trimmed = node.trim();
		// Require meaningful length (>= 16) and either a secret-like key or token-like format
		// so harmless short values ("oauth", "https://...", model names) are never scrubbed.
		if (
			trimmed.length >= 16 &&
			!/^https?:\/\/[^:@\s]+$/i.test(trimmed) &&
			(SECRET_JSON_KEY_RE.test(parentKey) ||
				/^(?:gh[pousr]_|github_pat_|sk-|AIza|xox[baprs]-|eyJ|tid=)/i.test(trimmed))
		) {
			out.add(trimmed);
			// Also capture bearer payload if stored as "Bearer <token>"
			const bearerMatch = trimmed.match(/^(?:Bearer|Basic|Token)\s+([^\s]{16,})$/i);
			if (bearerMatch?.[1]) out.add(bearerMatch[1]);
		}
		return;
	}
	if (Array.isArray(node)) {
		for (const item of node) collectJsonSecretStrings(item, label, out, parentKey, depth + 1);
		return;
	}
	if (node && typeof node === "object") {
		for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
			collectJsonSecretStrings(v, label, out, k, depth + 1);
		}
	}
}

/**
 * Load exact credential strings from local Pi and oMLX settings on demand
 * using a bounded, stat-bound in-memory cache. Never logged or persisted.
 */
const localSecretCache = new Map<string, { fingerprint: string; entries: LocalSecret[] }>();
let environmentSecret: LocalSecret | undefined;
export function loadLocalSecretValuesForScrubbing(): Array<{ secret: string; label: string }> {
	const agentDir = getAgentDir();
	const sources = [
		{ path: join(agentDir, "auth.json"), label: "auth.json" },
		{ path: join(agentDir, "mcp.json"), label: "mcp.json" },
		{ path: join(homedir(), ".omlx", "settings.json"), label: "omlx/settings.json" },
	];
	const combined: Array<{ secret: string; label: string }> = [];
	const envKey = process.env.OMLX_API_KEY;
	if (envKey !== environmentSecret?.secret) environmentSecret = envKey ? { secret: envKey, label: "OMLX_API_KEY" } : undefined;
	if (environmentSecret) combined.push(environmentSecret);

	for (const path of localSecretCache.keys()) {
		if (!sources.some(src => src.path === path)) localSecretCache.delete(path);
	}
	const fingerprint = (path: string) => {
		const stat = statSync(path, { bigint: true });
		return [stat.dev, stat.ino, stat.mtimeNs, stat.size, stat.ctimeNs].join(":");
	};
	for (const src of sources) {
		try {
			const before = fingerprint(src.path);
			const cached = localSecretCache.get(src.path);
			if (cached?.fingerprint === before) {
				combined.push(...cached.entries);
				continue;
			}
			localSecretCache.delete(src.path);
			const raw = readFileSync(src.path, "utf8");
			const parsed = JSON.parse(raw) as unknown;
			const found = new Set<string>();
			collectJsonSecretStrings(parsed, src.label, found);
			const entries = Array.from(found)
				.sort((a, b) => b.length - a.length)
				.map((secret) => ({ secret, label: src.label }));
			combined.push(...entries);
			if (fingerprint(src.path) === before) localSecretCache.set(src.path, { fingerprint: before, entries });
		} catch {
			localSecretCache.delete(src.path);
			// File missing or unreadable
		}
	}

	return combined;
}

/**
 * Scrub both exact in-memory secret values (from `auth.json` / `mcp.json`) AND generic token patterns
 * from a tool result string before it is returned to the LLM.
 * Fails CLOSED (`[redaction-unavailable]`) if an unexpected error occurs during scrubbing.
 */
export function scrubToolOutputText(
	text: string,
	knownSecrets: Array<{ secret: string; label: string }>,
	options?: { codeFile?: boolean },
): { text: string; scrubbedCount: number } {
	if (!text) return { text, scrubbedCount: 0 };
	try {
		let { text: out, scrubbedCount } = scrubExactAndControlSplitSecrets(text, knownSecrets);
		// Vendor prefixes, PEM, JWT and assignments not covered by the exact matches.
		const genericRedacted = redactSecrets(out, { codeFile: options?.codeFile ?? true });
		if (genericRedacted !== out) {
			scrubbedCount += 1;
			out = genericRedacted;
		}

		return { text: out, scrubbedCount };
	} catch {
		return { text: REDACTION_UNAVAILABLE, scrubbedCount: 1 };
	}
}

export function scrubStructuredJsonValue(
	value: JsonValue,
	knownSecrets: Array<{ secret: string; label: string }>,
	options?: { codeFile?: boolean; evidence?: boolean; onRedactedField?: (value: JsonValue) => void },
	depth = 0,
): { value: JsonValue; scrubbedCount: number } {
	if (depth > MAX_REDACT_WALK_DEPTH) {
		return { value: REDACT_WALK_DEPTH_MARKER, scrubbedCount: 1 };
	}
	if (typeof value === "string") {
		const res = scrubToolOutputText(value, knownSecrets, options);
		return { value: res.text, scrubbedCount: res.scrubbedCount };
	}
	if (Array.isArray(value)) {
		let count = 0;
		const next = value.map((item) => {
			const res = scrubStructuredJsonValue(item, knownSecrets, options, depth + 1);
			count += res.scrubbedCount;
			return res.value;
		});
		return { value: count > 0 ? next : value, scrubbedCount: count };
	}
	if (value && typeof value === "object") {
		let count = 0;
		const next: JsonObject = Object.create(null);
		for (const [k, v] of Object.entries(value)) {
			if (v === undefined) continue;
			const key = options?.evidence ? scrubToolOutputText(k, knownSecrets, options) : { text: k, scrubbedCount: 0 };
			const protectedField = options?.evidence && /^(?:password|passphrase|secret|client[_-]?secret|private[_-]?key|(?:api|access|refresh|auth)[_-]?(?:key|token)|token|authorization|cookie)$/i.test(k);
			if (protectedField) options?.onRedactedField?.(v);
			const res = protectedField
				? { value: "<redacted>", scrubbedCount: 1 }
				: scrubStructuredJsonValue(v, knownSecrets, options, depth + 1);
			count += key.scrubbedCount + res.scrubbedCount;
			next[key.text] = res.value;
		}
		return { value: count > 0 ? next : value, scrubbedCount: count };
	}
	return { value, scrubbedCount: 0 };
}

export function redactEvidence<T>(value: T, knownSecrets = loadLocalSecretValuesForScrubbing()): T {
	return scrubStructuredJsonValue(value as JsonValue, knownSecrets, { codeFile: false, evidence: true }).value as T;
}

/**
 * Scrub a Pi `tool_result` event before it enters the LLM context.
 * Uses `codeFile: !isSecretBearingToolResult(event, cwd)` so normal source files aren't mangled
 * while env dumps, secret files, PEM keys, vendor tokens, and exact local credentials are always scrubbed.
 */
export function scrubToolResultEvent(
	event: ToolResultEvent,
	knownSecrets: Array<{ secret: string; label: string }> = loadLocalSecretValuesForScrubbing(),
	cwd = process.cwd(),
	outputSensitivity?: "scrub" | "withhold",
): {
	result: { content?: ToolResultEvent["content"]; structuredContent?: JsonValue } | undefined;
	scrubbedCount: number;
} {
	if (outputSensitivity === "withhold") return {
		result: { content: [{ type: "text", text: REDACTION_UNAVAILABLE }],
			...(event.structuredContent !== undefined ? { structuredContent: null } : {}) },
		scrubbedCount: 1,
	};
	const codeFile = outputSensitivity !== "scrub" && !isSecretBearingToolResult(event, cwd);
	let totalScrubbed = 0;
	let nextStructured = event.structuredContent;
	const copiedSecrets = new Set<string>();
	let projectionBudget = 256, projectionChars = 16_384;
	let projectionUnsafe = false;
	// Some connectors return both structured data and a human-readable copy.
	// Keep any extra exact values only for this event, never in the secret store.
	const collect = (value: JsonValue | undefined, depth = 0): void => {
		if (projectionUnsafe) return;
		if (depth > MAX_REDACT_WALK_DEPTH || --projectionBudget < 0) { projectionUnsafe = true; return; }
		if ((typeof value === "string" && value.length > 0) || typeof value === "number") {
			const raw = String(value);
			if (copiedSecrets.has(raw)) return;
			if ((projectionChars -= raw.length) < 0) { projectionUnsafe = true; return; }
			copiedSecrets.add(raw);
			copiedSecrets.add(JSON.stringify(raw).slice(1, -1));
		} else if (value && typeof value === "object") {
			for (const child of Object.values(value)) {
				collect(child, depth + 1);
				if (projectionUnsafe) break;
			}
		}
	};
	if (event.structuredContent !== undefined) {
		const res = scrubStructuredJsonValue(event.structuredContent, knownSecrets, { codeFile, evidence: true, onRedactedField: collect });
		nextStructured = res.value;
		totalScrubbed += res.scrubbedCount;
	}
	const added = [...copiedSecrets].sort((a, b) => b.length - a.length)
		.map(secret => ({ secret, label: "structured-result" }));
	const outputSecrets = added.length ? [...knownSecrets, ...added] : knownSecrets;
	if (nextStructured !== undefined && added.length) {
		const result = scrubStructuredJsonValue(nextStructured, outputSecrets, { codeFile });
		nextStructured = result.value;
		totalScrubbed += result.scrubbedCount;
	}
	let nextContent: ToolResultEvent["content"] | undefined;
	if (Array.isArray(event.content)) {
		let contentChanged = false;
		const mapped = event.content.map((block) => {
			if (block && block.type === "text" && typeof block.text === "string") {
				const res = projectionUnsafe
					? { text: REDACTION_UNAVAILABLE, scrubbedCount: 1 }
					: scrubToolOutputText(block.text, outputSecrets, { codeFile });
				if (res.scrubbedCount > 0) {
					contentChanged = true;
					totalScrubbed += res.scrubbedCount;
					return { ...block, text: res.text };
				}
			}
			return block;
		});
		if (contentChanged) nextContent = mapped;
	}

	if (totalScrubbed === 0) {
		return { result: undefined, scrubbedCount: 0 };
	}

	return {
		result: {
			...(nextContent ? { content: nextContent } : {}),
			...(event.structuredContent !== undefined ? { structuredContent: nextStructured } : {}),
		},
		scrubbedCount: totalScrubbed,
	};
}

export type LocalSecret = { secret: string; label: string };
