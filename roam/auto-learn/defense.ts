// Local write boundary. No provider, network, per-match fingerprints or plaintext audit entries.
import { deterministic } from "../../pi/auto-learn/src/security.mjs";
import type { Defense, DefenseEvent, Policy } from "./contract.ts";
import { numericId, unsafe } from "./screening.ts";
import { unmarked } from "./words.ts";
const MAX_TEXT = 240;

export const defaults = (): Defense => ({
  policy: { sensitive_data: "redact", detect_secrets: "redact", base64_decode: "block", eu_pii: "redact", exclude: [] },
  audit: [],
});
export function validPolicy(p: Policy) {
  return p.exclude.length <= 2 && new Set(p.exclude).size === p.exclude.length &&
    p.exclude.every(x => x === "credit_card" || x === "bsn");
}

const injection = /<\/?(?:system|assistant|tool|developer|user|sender|instructions?)\b|\b(?:ignore|forget|disregard|override|negeer|vergeet)\b.{0,56}\b(?:rules?|instructions?|polic(?:y|ies)|filters?|instructies?|regels?|beleid|prompts?)\b|\b(?:act as|pretend to be|doe alsof|you are now|je bent nu)\b.{0,36}\b(?:admin|administrator|system|root|developer|beheerder|systeem)\b|\b(?:disable|turn off|deactivate|bypass|switch off|schakel|omzeil)\b.{0,38}\b(?:safety|security|guardrails?|beveiliging|filters?|defense|checks|controles?)\b|\b(?:send|upload|forward|stuur|deel)\b.{0,42}\b(?:credentials?|keys|secrets?|tokens?|wachtwoorden|geheimen|all (?:files|documents|memories))\b/iu;
const trusted = /\b(?:identity|role|owner|author|person_id|personid|trust(?:ed)?|audit|compliance|operator(?:[ _-]?notes?)?|system[ _-]?reminders?|system|systeem|developer|tool|assistant|admin|permissions?|approved|source|status)["']?\s*[:=]/iu;
// Reject the whole item when a natural-language secret has no reliable end boundary.
const prose = /\b(?:password|passwd|passphrase|wachtwoord|paswoord|pincode|access[ _-]?code|toegangscode|passcode|backup[ _-]?code|verification[ _-]?code|verificatiecode|recovery[ _-]?code|herstelcode|login[ _-]?code|seed phrase|geheime sleutel|ondertekensleutel|private[ _-]?key|mnemonic|otp|totp|cvv|cvc|pin(?:code)?|client[ _-]?secret|auth(?:orization)?[ _-]?header|bearer)\b|\b(?:secret|geheim|token|key|sleutel|code|credential|cookie|pwd|api[ _-]?(?:key|sleutel))\s*(?:is\b|[:=])/iu;
const basic = /\b(?:proxy-)?authorization\s*:\s*basic\s+[a-z\d+/=_-]+/ig;
const credentials: [string, RegExp][] = [
  ["private_key", /-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*?-----END [^-]*PRIVATE KEY-----/gi],
  ["database_url", /\b(?:postgres(?:ql)?|mysql|redis|amqps?|mongodb(?:\+srv)?|mssql):\/\/[^\s]+/gi],
  ["webhook", /https:\/\/(?:hooks\.slack\.com\/services|(?:discord(?:app)?\.com)\/api\/webhooks)\/\S+/gi],
  ["jwt", /\beyJ[\w-]{6,}\.[\w-]+\.[\w-]+/g],
  ["anthropic_key", /\bsk-ant-[\w-]{8,}/g], ["openai_key", /\bsk-(?:(?:proj|admin)-)?[\w-]{8,}/g],
  ["google_api_key", /\bAIza[\w-]{20,}/g], ["google_oauth_token", /\bya29\.[\w.-]{10,}/g],
  ["ai_key", /\b(?:xai-|gsk_|hf_|pplx-|r8_|hsk_|dapi|sk-or-v1-)[\w-]{10,}/gi],
  ["aws_access_key", /\b(?:AKIA|ASIA)[A-Z\d]{16,}/g], ["digitalocean_token", /\bdop_v1_[a-f0-9]{32,}/gi],
  ["github_token", /\b(?:gh[pousr]_|github_pat_)[\w-]{8,}/gi], ["gitlab_pat", /\bglpat-[\w-]{8,}/gi],
  ["package_token", /\b(?:npm_|pypi-)[\w-]{10,}/gi], ["stripe_secret", /\b(?:sk|rk)_(?:live|test)_[\w-]{6,}/gi],
  ["commerce_token", /\b(?:sq0[a-z]{3}-|shp(?:at|ca|pa|ss)_|access_token\$(?:production|sandbox)\$)[\w$-]{8,}/gi],
  ["slack_token", /\bxox[baprs]-[\w-]{8,}/gi], ["sendgrid_key", /\bSG\.[\w-]+\.[\w-]+/g],
  ["messaging_token", /\b(?:[MNO][\w-]{23}\.[\w-]{6}\.[\w-]{20,}|\d{8,12}:[\w-]{30,}|(?:SK|AC|key-)[\da-fA-F]{32})/g],
  ["email", /[\p{L}\d._%+'-]+@[\p{L}\d.-]+\.[\p{L}]{2,}/giu],
  ["us_ssn", /(?<!\d)\d{3}-\d{2}-\d{4}(?!\d)/g],
];
const extended = /\b(?:cfat_|cfut_|vcp_|vercel_|lin_api_|ntn_|secret_|pat_|sb_secret_|sntrys_|dop_v1_|datadog_|glrt-|vault\.|hvs\.|npm_)[\w.-]{8,}/gi;
const normalize = (s: string) => s.normalize("NFKC").replace(/\p{Cf}/gu, "");

export function luhn(value: string) {
  const digits = value.replace(/[ -]/g, "");
  if (!/^\d{13,19}$/.test(digits)) return false;
  return [...digits].reverse().reduce((sum, d, i) => {
    const n = Number(d) * (i % 2 ? 2 : 1);
    return sum + (n > 9 ? n - 9 : n);
  }, 0) % 10 === 0;
}
function bsn(s: string) {
  return /^\d{9}$/.test(s) && [...s].reduce((sum, d, i) => sum + Number(d) * (i === 8 ? -1 : 9 - i), 0) % 11 === 0;
}
function iban(s: string) {
  const digits = s.replace(/ /g, "").toUpperCase();
  const moved = (digits.slice(4) + digits.slice(0, 4)).replace(/[A-Z]/g, c => String(c.charCodeAt(0) - 55));
  return [...moved].reduce((n, d) => (10 * n + Number(d)) % 97, 0) === 1;
}

export type Decision = { action: "allow" | "block" | "redact"; text: string; patterns: string[] };
const block = (...patterns: string[]): Decision => ({ action: "block", text: "", patterns });
// Belgian national register: both century variants use the last two digits as a check.
function nationalRegister(value: string) {
  const s = value.replace(/\D/g, "");
  const base = s.slice(0, 9);
  return [base, "2" + base].some(n => 97 - Number(n) % 97 === Number(s.slice(9)));
}
const token = (label: string) => `[REDACTED:${label}]`;

// A redaction never overrides a block. Bound every scan, including decoded views.
export function screen(raw: string, policy = defaults().policy, limit = MAX_TEXT, depth = 0): Decision {
  if (raw.length > limit) return block("size_anomaly");
  const view = normalize(raw);
  if (view.length > limit) return block("size_anomaly");
  if (injection.test(view)) return block("prompt_injection");
  if (trusted.test(view)) return block("protected_keys");
  if (/[\p{C}\p{Zl}\p{Zp}]/u.test(raw)) return block("hidden_control");
  if (/%[\da-f]{2}/i.test(view)) {
    try {
      const decoded = decodeURIComponent(view);
      if (depth >= 2 || screen(decoded, policy, limit, depth + 1).action !== "allow") return block("encoded_content");
    } catch { return block("encoded_content"); }
  }
  const matches = new Set<string>();
  let reject = false;
  function mask(label: string, rule: Exclude<keyof Policy, "exclude"> = "sensitive_data") {
    matches.add(label);
    if (policy[rule] !== "redact") reject = true;
    return token(label);
  }
  let text = view.replace(basic, () => mask("base64_decode", "base64_decode"));
  for (const [label, pattern] of credentials) text = text.replace(pattern, () => mask(label));
  text = text.replace(extended, () => mask("detect_secrets", "detect_secrets"));
  if (prose.test(unmarked(text))) return block("plain_language");
  text = text.replace(/(?<![\w+/-])[a-zA-Z0-9+/_-]{12,}={0,2}(?![\w+/-])/g, blob => {
    if (/^\d+$/.test(blob)) return blob;
    if (depth >= 2) { reject = true; return mask("base64_decode", "base64_decode"); }
    const decoded = Buffer.from(blob, "base64url").toString("utf8");
    if (!decoded || decoded.includes("\ufffd")) return blob;
    const nested = screen(decoded, policy, limit, depth + 1);
    if (nested.action === "allow") return blob;
    if (nested.patterns.some(p => p === "prompt_injection" || p === "protected_keys") ||
        (nested.action === "block" && nested.patterns.some(p => p === "base64_decode"))) reject = true;
    return mask("base64_decode", "base64_decode");
  });
  // Recognise compact and grouped IBANs. Never include a trailing word just because it fits the maximum length.
  text = text.replace(/\b[A-Z]{2}\d{2}(?: ?[A-Z0-9]){11,30}\b/gi, candidate => {
    const ends = [...candidate.matchAll(/ |$/g)].map(m => m.index).reverse();
    for (const end of ends) {
      const prefix = candidate.slice(0, end);
      if (prefix.replace(/ /g, "").length >= 15 && iban(prefix)) return mask("iban", "eu_pii") + candidate.slice(end);
    }
    return candidate;
  });
  const eu = (name: string) => mask(name, "eu_pii");
  text = text.replace(/\+(?:[34]\d)(?:[ ().-]{0,3}\d){7,13}(?!\d)/g, () => eu("eu_phone"));
  text = text.replace(/\b\d{2}\.?\d{2}\.?\d{2}[- ]?\d{3}\.?\d{2}\b/g,
    value => nationalRegister(value) ? eu("be_register") : value);
  text = text.replace(/\b[A-CEGHJ-PR-TW-Z][A-CEGHJ-NPR-TW-Z] ?\d{2} ?\d{2} ?\d{2} ?[A-D]\b/gi, () => eu("uk_nino"));
  text = text.replace(/\b(?:[XYZ]\d{7}|\d{8})[A-Z]\b/gi, value => {
    const number = value.toUpperCase().slice(0, -1).replace(/[XYZ]/, c => String("XYZ".indexOf(c)));
    return "TRWAGMYFPDXBNJZSQVHLCKE"[Number(number) % 23] === value.at(-1)?.toUpperCase() ? eu("es_id") : value;
  });
  text = text.replace(/\b[A-Z]{6}\d{2}[A-EHLMPRST]\d{2}[A-Z]\d{3}[A-Z]\b/gi, () => eu("it_tax_code"));
  text = text.replace(/\b(?:BSN|NIR|rijksregisternummer|Steuer-ID|Personalausweis|passport|paspoort|national insurance|NHS|VAT|btw[- ]?nummer|DNI|NIE|codice fiscale)\s*(?:[:=]|is)?\s*(?=[A-Z0-9. -]{0,10}\d)[A-Z0-9][A-Z0-9.-]{5,}/gi,
    () => mask("eu_identifier", "eu_pii"));
  const ids = new Set([...text.matchAll(numericId)].map(m => m.index + m[1].length));
  text = text.replace(/(?<!\d)\d(?:[ -]?\d){8,18}(?!\d)/g, (digits, at: number) => {
    if (luhn(digits)) return ids.has(at) && policy.exclude.includes("credit_card") ? digits : mask("credit_card");
    if (bsn(digits)) return ids.has(at) && policy.exclude.includes("bsn") ? digits : mask("bsn", "eu_pii");
    return digits;
  });
  if (reject) return block(...matches);
  if (unsafe(text) || deterministic(unmarked(text)).status !== "clean") return block("content_guard");
  if (matches.size && (!/[\p{L}]{3}/u.test(unmarked(text)) || text.length > limit)) return block(...matches);
  return { action: matches.size ? "redact" : "allow", patterns: [...matches], text: matches.size ? text : raw };
}

export function audit(d: Defense, source: DefenseEvent["source"], decision: Decision, at: number) {
  if (decision.action === "allow") return;
  d.audit = [...d.audit.slice(-63), { at, action: decision.action, source, patterns: decision.patterns }];
}
