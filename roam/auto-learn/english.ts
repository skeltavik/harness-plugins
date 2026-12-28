import { spawn } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Atlas, Defense, Memory, Policy, Snapshot } from "./contract.ts";
import { asked, englishLabel, topicOf } from "./context.ts";
import { screen } from "./defense.ts";
import { connections, duplicate, marker, MAX_TEXT, relation, unsafe } from "./engine.ts";
import { terms } from "./words.ts";

// Server only. Fixed code, bounded JSON on stdin/stdout, no shell, user-supplied
// paths, transcript logging, files, downloads, cloud fallback or API credentials.
const swift = String.raw`
import Foundation
import NaturalLanguage
import Translation
guard #available(macOS 26, *), let line = readLine(),
      let texts = try? JSONDecoder().decode([String].self, from: Data(line.utf8)) else { exit(1) }
let available = LanguageAvailability()
let en = Locale.Language(identifier: "en")
let nl = Locale.Language(identifier: "nl")
guard await available.status(from: nl, to: en) == .installed else { exit(1) }
let detector = NLLanguageRecognizer()
func language(_ text: String) -> String {
  detector.reset()
  detector.processString(text)
  let scores = detector.languageHypotheses(withMaximum: 5)
  if let top = detector.dominantLanguage, let value = scores[top] {
    if value >= 0.45 || top == .english || top == .dutch { return top.rawValue }
    if (scores[.english] ?? 0) > 0.18 { return "en" }
  }
  return ""
}
var results = [String?]()
var sessions = [String: TranslationSession]()
for text in texts {
  let lang = language(text)
  if lang == "en" { results.append(text); continue }
  if lang.isEmpty { results.append(nil); continue }
  let source = Locale.Language(identifier: lang)
  guard await available.status(from: source, to: en) == .installed else { results.append(nil); continue }
  if sessions[lang] == nil { sessions[lang] = TranslationSession(installedSource: source, target: en) }
  guard let response = try? await sessions[lang]!.translate(text) else { results.append(nil); continue }
  let result = response.targetText.trimmingCharacters(in: .whitespacesAndNewlines)
  results.append(language(result) == "en" ? result : nil)
}
if let data = try? JSONEncoder().encode(results) { print(String(decoding: data, as: UTF8.self)) }
`;

// Linux: opt-in, isolated interpreter and local OPUS-MT weights. Load the
// model even on English-only batches so the activation probe checks both.
const linux = String.raw`
import json, re, sys
from pathlib import Path
import ctranslate2
import sentencepiece
from lingua import Language as L, LanguageDetectorBuilder

root = Path(sys.prefix).parent / "translate-nl_en-1_8"
sp = sentencepiece.SentencePieceProcessor(model_file=str(root / "sentencepiece.model"))
model = ctranslate2.Translator(str(root / "model"), device="cpu", intra_threads=2)
detector = LanguageDetectorBuilder.from_languages(
    L.ENGLISH, L.DUTCH, L.GERMAN, L.FRENCH, L.SPANISH, L.ITALIAN
).with_minimum_relative_distance(0.06).build()

# Short technical sentences may score as English despite Dutch function
# words. Do not pass these through, including inside mixed-language notes.
dutch = re.compile(
    r"\b(ik|mijn|wij|jij|onze|het|een|niet|geen|ook|voor|omdat|zodat|gebruik|gebruiken|"
    r"voorkeur|liever|wil|willen|moet|moeten|graag|altijd|nooit|hebben|gekozen|voortaan|"
    r"werken|geef|besloten|opgelost|oplossing|antwoorden|verkies|kies|mocht|zonder)\b", re.I)

def language(text):
    # Product names can dominate short statements. Check the surrounding
    # prose without changing the model input or the stored product name.
    words = text.split()
    prose = " ".join(w for i, w in enumerate(words) if not i or not w[0].isupper())
    if len(prose.split()) >= 2 and prose != text:
        lang = detector.detect_language_of(prose)
        if lang in (L.DUTCH, L.ENGLISH):
            return lang
    return detector.detect_language_of(text)

def english(text):
    return not dutch.search(text) and language(text) == L.ENGLISH

def convert(text):
    parts = []
    for part in re.split(r"(?<=[.!;])\s+|[\r\n]+", text.strip()):
        if english(part):
            parts.append(part)
            continue
        if language(part) != L.DUTCH:
            return None
        tokens = sp.encode(part, out_type=str)
        result = model.translate_batch([tokens], beam_size=4, max_decoding_length=256)[0].hypotheses[0]
        # The source tokenizer's vocabulary does not cover target pieces.
        out = "".join(result).replace("▁", " ").strip()
        if len(result) >= 256 or "<unk>" in out or not english(out):
            return None
        parts.append(out)
    return " ".join(parts)

print(json.dumps([convert(text) for text in json.load(sys.stdin)]))
`;

type Translate = (texts: string[], signal?: AbortSignal) => Promise<(string | null)[] | null>;
export const localEnglish: Translate = async (texts, signal) => {
  if (signal?.aborted || texts.length > 128) return null;
  if (process.platform !== "darwin" && process.platform !== "linux") return null;
  const mac = process.platform === "darwin";
  const executable = mac ? "/usr/bin/swift" : join(homedir(), ".local/share/auto-learn/english/venv/bin/python");
  const args = mac ? ["-e", swift] : ["-I", "-B", "-X", "utf8", "-c", linux];
  try {
    return await new Promise(resolve => {
      const child = spawn(executable, args, {
        cwd: "/", stdio: ["pipe", "pipe", "ignore"], timeout: 45000,
        env: { PATH: "/usr/bin:/bin", HOME: process.env.HOME, TMPDIR: process.env.TMPDIR },
        ...(signal ? { signal } : {}),
      });
      let out = "";
      child.on("error", () => resolve(null));
      child.stdin.on("error", () => resolve(null));
      child.stdout.setEncoding("utf8").on("data", chunk => {
        if (out.length + chunk.length > 262144) { child.kill(); resolve(null); }
        else out += chunk;
      });
      child.once("close", code => {
        if (code !== 0 || signal?.aborted) return resolve(null);
        try {
          const values: unknown = JSON.parse(out);
          resolve(Array.isArray(values) && values.length === texts.length &&
            values.every(s => s === null || typeof s === "string") ? values : null);
        } catch { resolve(null); }
      });
      child.stdin.end(JSON.stringify(texts) + "\n");
    });
  } catch { return null; }
};

// Recheck under the live policy immediately before committing. A missing entry
// always means no write, never fall back to storing the source language.
export type Translations = ReadonlyMap<string, string>;
export function validEnglish(text: string, policy: Policy) {
  return !!text.trim() && text.length <= MAX_TEXT && !unsafe(text) && !marker.test(text) &&
    !/[?？]/u.test(text) && terms(text).size > 0 && screen(text, policy).action === "allow";
}

export async function translateNotes(texts: string[], policy: Policy, signal?: AbortSignal,
    translate: Translate = localEnglish): Promise<Translations> {
  const values = new Map<string, string>();
  const pending: { original: string; prefix: string; body: string }[] = [];
  for (const original of new Set(texts)) {
    if (!validEnglish(original, policy)) continue;
    const label = englishLabel(original.trim());
    const topic = topicOf(label);
    const prefix = topic ? label.slice(0, -topic.length) : label.startsWith(asked) ? asked : "";
    const body = label.slice(prefix.length);
    // Single technical identifiers and hyphenated product names have no prose.
    if (topic && /^[\p{L}\d]+(?:[.+#-][\p{L}\d+#-]+)+$/u.test(body)) values.set(original, label);
    else pending.push({ original, prefix, body });
  }
  for (let at = 0; at < pending.length; at += 128) {
    if (signal?.aborted) break;
    const batch = pending.slice(at, at + 128);
    const translated = await translate(batch.map(x => x.body), signal);
    if (!translated || translated.length !== batch.length) break;
    for (const [i, { original, prefix }] of batch.entries()) {
      const result = translated[i];
      if (!result) continue;
      const text = prefix + result.trim();
      if (topicOf(original) && !topicOf(text)) continue;
      if (validEnglish(text, policy)) values.set(original, text);
    }
  }
  return values;
}

// Migration changes wording, not identity, provenance, approvals, dates, usage,
// event history, links or the deletion cutoff. Publish only after every check.
export function migrateEnglish(graph: Snapshot, atlas: Atlas, defense: Defense, values: Translations) {
  const convert = (notes: Memory[]) => notes.map(n => {
    const text = values.get(n.text);
    return text && validEnglish(n.text, defense.policy) && validEnglish(text, defense.policy) ? { ...n, text } : null;
  });
  const all = convert([...graph.nodes, ...atlas.archived]);
  if (!all.every((n): n is Memory => n !== null)) return false;
  const nodes = all.slice(0, graph.nodes.length);
  for (let i = 0; i < nodes.length; i++) {
    const a = nodes[i];
    for (let j = 0; j < i; j++) {
      const b = nodes[j];
      if (duplicate(a.text, b.text) || (a.status === "approved" && b.status === "approved" &&
          relation(a.text, b.text) === "conflict")) return false;
    }
  }
  atlas.archived = all.slice(nodes.length);
  graph.nodes = nodes;
  graph.edges = connections(nodes, graph.events);
  graph.revision++;
  return true;
}
