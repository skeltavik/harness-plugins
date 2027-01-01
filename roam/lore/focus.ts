import { terms } from "../auto-learn/words.ts";

// Only explicit, topic-free continuations. A new subject, even in a short
// message, must stand on its own. Never fall back for an unscreened input.
const followUp =
  /^(?:(?:ja|yes|ok|okay)\s+)?(?:doe (?:dat|dit)(?: maar)?|ga (?:maar )?verder|pas (?:dat|dit)(?: maar)? toe|voer (?:dit|dat)(?: maar)? uit|do (?:it|that)|go ahead|carry on|continue|apply (?:it|that)|proceed)(?: please)?$/u;

type Topic = { person: string; conversation: string; at: number; words: string[] };

export function focus(text: string | undefined, person: string, conversation: string, now: number, previous?: Topic) {
  const topic = { person, conversation, at: now };
  if (!text) return { ...topic, words: [] };
  if (
    text.length <= 80 &&
    followUp.test(
      text
        .toLowerCase()
        .replace(/[,!.?]+/gu, " ")
        .trim()
        .replace(/\s+/gu, " "),
    )
  ) {
    if (
      previous?.person === person &&
      previous.conversation === conversation &&
      now >= previous.at &&
      now - previous.at < 15 * 60_000
    )
      return previous;
    return { ...topic, words: [] };
  }
  return { ...topic, words: [...terms(text)].filter((word) => word.length <= 48).slice(-32) };
}
