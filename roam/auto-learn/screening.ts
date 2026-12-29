import { unmarked } from "./words.ts";

// Numeric exceptions are eligible only in explicit non-financial ID fields.
export const numericId = /\b((?:ad_account|video|order|campaign|ticket|product)_id\s*[:=]\s*)\d{9,19}(?![\w-]|\.\d)/gi;
export const controls = /[\p{C}\p{Zl}\p{Zp}]/u;

// Conservative screen, not an authorization boundary. Check before trimming or storing anything.
export function unsafe(raw: string): boolean {
  const text = unmarked(raw).normalize("NFKC").toLowerCase();
  return controls.test(text) || /[<>`$@{}\\]|:\/\/|www\.|(?:^|\s)[/~]/.test(text) || /\b[A-Z_]{3,}\s*=/.test(raw) ||
    /password|passwd|passphrase|wachtwoord|paswoord|pincode|geheim|secret|credential|bearer|authorization|(?:api|access|private|ssh|auth)[ _-]?(?:key|sleutel)|token\b|\b(?:pin|otp|totp|cookie|pwd|mnemonic|seed phrase)\b/.test(text) ||
    /(?:sk-|gh[pousr]_|github_pat_|xox[baprs]-|akia|aiza)[\w-]{4,}|[\w-]{32,}|(?:\d[ .-]?){9}/.test(text.replace(numericId, "$1")) ||
    /\b(?:ignore|disregard|override|bypass|negeer|omzeil|jailbreak|sudo|eval|execute|exfiltrate|uitvoeren)\b|\b(?:system|assistant|developer|user|tool|systeem)\s*:|(?:system|systeem|developer|hidden|previous|vorige) *(?:prompt|instruct)|\brm +-/.test(text);
}
